import path from 'node:path';
import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { nullishExpressionKind } from '../evaluation/nullish-expression.js';
import { readEffectiveObjectProperty, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { unwrapExpressionAstNodeParens } from '../expression/parse-result-inspection.js';
import { runtimeAssignmentTargetAstForExpression } from '../expression/runtime-assignment.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { runtimeOperationMayBeReached } from '../runtime-expression/runtime-operation.js';
import { bindingExpressionAstForProduct, readTemplateExpressionParse } from '../template/expression-parse-product.js';
import { HydrateTemplateControllerInstruction, InterpolationInstruction, PropertyBindingInstruction, SetPropertyInstruction, TemplateBindingMode } from '../template/instruction-ir.js';
import { PortalBindableName } from '../template/portal-source.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { IteratorBindingScopeEffect } from '../template/runtime-binding.js';
import { RuntimeControllerCreationKind, type RuntimeControllerFrame } from '../template/runtime-controller.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { BuiltInTemplateControllerName, frameworkTemplateControllerSemanticsForInstruction } from '../template/template-controller-semantics.js';
import {
  templateControllerCaseHasExactMatchDomain, templateControllerStaticValue, templateControllerValuePropertyBinding,
} from '../template/template-controller-value.js';
import { checkerLocalSymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { aureliaInstanceImport, aureliaInstanceModules, hasRuntimeHtmlOwner } from './aurelia-instance.js';
import { observeRule } from './release-observation.js';
import { declarationOwners } from './rc-declaration-owner.js';

const html = '@aurelia/runtime-html';

/** The callback's first parameter narrowed, not the accepted portal target.
 * Follow the named or namespace type use to its owning declaration; the
 * umbrella does not re-export this type. This says nothing about a move. */
export function collectPortalCallbackTypeSites(
  typeSystem: TypeSystemProject, selection: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const owners = declarationOwners(selection, html, 'resources/template-controllers/portal');
  if (!owners.size) return [];
  const rows: SemanticFrameworkObservation[] = [];
  for (const source of typeSystem.project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(typeSystem.project.rootDir, source.path);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile) continue;
    const imports = new Set<ts.Declaration>();
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)
        || statement.moduleSpecifier.text !== html) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) imports.add(bindings);
      else for (const item of bindings.elements) {
        if ((item.propertyName ?? item.name).text === 'PortalLifecycleCallback') imports.add(item);
      }
    }
    if (!imports.size) continue;
    function inspect(reference: ts.EntityName): void {
      const binding = ts.isQualifiedName(reference) ? reference.left : reference;
      if (!ts.isIdentifier(binding)) return;
      const local = checkerLocalSymbol(owner.checker, binding)?.declarations;
      if (local?.length !== 1 || !imports.has(local[0]!)) return;
      const name = ts.isQualifiedName(reference) ? reference.right : reference;
      const symbol = owner.readProgramAliasedSymbolAtLocation(name);
      if (symbol?.name !== 'PortalLifecycleCallback' || symbol.declarations?.length !== 1) return;
      const declaration = symbol.declarations[0]!;
      if (!ts.isTypeAliasDeclaration(declaration)) return;
      const rule = owners.get(canonicalTypeSystemPath(declaration.getSourceFile().fileName))?.('portal-callback-types');
      if (!rule) return;
      const parameter = ts.isFunctionTypeNode(declaration.type) ? declaration.type.parameters[0]?.type : null;
      const expected = rule.state === 'enabled' ? 'Element' : 'PortalTarget';
      const matches = parameter && ts.isTypeReferenceNode(parameter) && ts.isIdentifier(parameter.typeName)
        && parameter.typeName.text === expected;
      rows.push(observeRule({ filePath, start: name.getStart(), end: name.end }, rule,
        'PortalLifecycleCallback declares its first parameter as PortalTarget, including selectors, null and undefined.',
        'PortalLifecycleCallback declares its first parameter as Element. The portal target input still accepts PortalTarget.',
        rule.basis === 'installed' && !matches ? 'Verify the resolved PortalLifecycleCallback declaration.' : undefined));
    }
    function visit(node: ts.Node): void {
      if (ts.isTypeReferenceNode(node)) inspect(node.typeName);
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}

// An empty child list rules out nested controller ranges, but not a parent
// binding in the light DOM of a dashed Web Component. app() is also an
// adoption entry point, but only report it with an explicit scope option.
function hydrationTargets(config: ts.Expression, app: boolean, typeSystem: TypeSystemProject): 'none' | 'parent' | 'nested' {
  const object = unwrapExpression(config);
  if (!ts.isObjectLiteralExpression(object)) return app ? 'none' : 'nested';
  const property = readEffectiveObjectProperty(object, 'ssrScope');
  if (property === undefined) return 'none';
  if (property === null) return app ? 'none' : 'nested';
  if (nullishExpressionKind(property, typeSystem)) return 'none';
  const scope = unwrapExpression(property);
  if (!ts.isObjectLiteralExpression(scope)) return 'nested';
  const children = readEffectiveObjectProperty(scope, 'children');
  const list = children && unwrapExpression(children);
  return list && ts.isArrayLiteralExpression(list) && list.elements.length === 0 ? 'parent' : 'nested';
}

export function collectHydrationSites(
  project: ProjectBootFrame, typeSystem: TypeSystemProject, framework: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const lifecycle = framework.rules.find(rule => rule.id === 'hydrate-lifecycle');
  const nested = framework.rules.find(rule => rule.id === 'hydration-nested-targets');
  const child = framework.rules.find(rule => rule.id === 'hydration-child-view');
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const file = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile || !file.statements.some(statement => ts.isImportDeclaration(statement)
      && ts.isStringLiteralLike(statement.moduleSpecifier) && aureliaInstanceModules.has(statement.moduleSpecifier.text))) continue;
    const projectOwner = typeSystem.forSourceFile(file.fileName);
    const filePath = path.resolve(project.rootDir, file.fileName);
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression)
        && (node.expression.name.text === 'hydrate' || node.expression.name.text === 'app')) {
        const app = node.expression.name.text === 'app';
        const targets = hydrationTargets(node.arguments[0]!, app, projectOwner);
        const owner = app && targets === 'none' ? null : aureliaInstanceImport(node.expression.expression, projectOwner.checker, app);
        if (owner) {
          const method = node.expression.name;
          const site = { filePath, start: method.getStart(), end: method.end };
          const open = (lifecycle ?? child)?.basis === 'installed' && !hasRuntimeHtmlOwner(owner, framework)
            ? `Check which runtime-html implementation provides this ${method.text} call.` : undefined;
          if (!app && lifecycle) rows.push(observeRule(site, lifecycle,
            'hydrate activates the root outside start. Calling stop alone leaves it active; await root.deactivate() before root.dispose().',
            'hydrate runs through start and emits au-started. Use await au.stop(true) before au.dispose(); direct root teardown can leave the app running (AUR0771).', open));
          if (nested && targets === 'nested') rows.push(observeRule(site, nested,
            'If the adopted markup contains a nested template controller, a following binding can attach inside its view.',
            'The target scan skips nested controller marker ranges before binding the following field.', open));
          if (child && targets !== 'none') rows.push(observeRule(site, child,
            'When adopting server HTML, guessing from the tag name can skip a Web Component’s light DOM or attach the next field inside an as-element child.',
            'Hydration follows the compiled element boundary. Parent bindings can reach light DOM without consuming the child view’s targets.', open));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}

function updatingValue(store: ProductDetailReadView, instruction: HydrateTemplateControllerInstruction): boolean {
  const binding = templateControllerValuePropertyBinding(store, instruction);
  return binding != null && (binding.bindingMode === TemplateBindingMode.ToView || binding.bindingMode === TemplateBindingMode.TwoWay)
    && bindingExpressionAstForProduct(store, binding.expressionProductHandle) != null
    && !templateControllerCaseHasExactMatchDomain(store, instruction);
}

// Follow ownership, not markup ancestry. A linked Else borrows the If's
// cache policy. With forwards detachment but doesn't promise retention.
// The portal case needs both a changing scope here and the reuse rule below.
function owningIf(
  store: ProductDetailReadView,
  controller: RuntimeControllerFrame,
  resource: TemplateResourceRuntimeAnalysisEmission,
  edge: 'direct' | 'settlement' | 'portal',
): HydrateTemplateControllerInstruction | null {
  let throughWith = false;
  for (let view = controller.parent; view?.creationKind === RuntimeControllerCreationKind.SyntheticView;) {
    const handle = view.syntheticOwnerInstructionProductHandle;
    const parent = view.parent;
    if (!parent || !handle || handle !== parent.instructionProductHandle) return null;
    const owner = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (!(owner instanceof HydrateTemplateControllerInstruction)) return null;
    const name = frameworkTemplateControllerSemanticsForInstruction(store, owner)?.controllerName;
    if (name === BuiltInTemplateControllerName.With && edge !== 'direct') {
      if (edge === 'portal' && !hasAttachedInput(store, owner)) return null;
      throughWith = true;
      view = parent.parent;
      continue;
    }
    if (edge === 'portal' && !throughWith) return null;
    if (name === BuiltInTemplateControllerName.If) return updatingValue(store, owner) ? owner : null;
    if (name !== BuiltInTemplateControllerName.Else || owner.linkTargetOpen) return null;
    const link = resource.runtimeAnalysis.scopes.templateControllerLinks.find(item => item.sourceController === parent);
    const target = link?.targetController.instructionProductHandle;
    const gate = target && store.readProductDetail(TemplateProductDetails.Instruction, target);
    return gate instanceof HydrateTemplateControllerInstruction
      && frameworkTemplateControllerSemanticsForInstruction(store, gate)?.controllerName === BuiltInTemplateControllerName.If
      && updatingValue(store, gate) ? gate : null;
  }
  return null;
}

function cachePolicy(store: ProductDetailReadView, owner: HydrateTemplateControllerInstruction): boolean | null {
  let policy: boolean | undefined;
  for (const handle of owner.bindingInstructionProductHandles) {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (binding instanceof InterpolationInstruction && binding.target === 'cache') return null;
    if (!(binding instanceof SetPropertyInstruction || binding instanceof PropertyBindingInstruction)
      || binding.targetProperty !== 'cache') continue;
    // Competing writers don't establish a stable policy. If's own setter
    // treats the empty option specially, unlike Case's boolean coercion.
    if (policy !== undefined) return null;
    if (binding instanceof SetPropertyInstruction) {
      policy = binding.value !== 'false';
      continue;
    }
    if (binding.bindingMode === TemplateBindingMode.FromView) return null;
    const expression = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
    if (expression?.$kind !== 'PrimitiveLiteral') return null;
    const value = expression.value;
    policy = value === '' || (!!value && value !== 'false');
  }
  return policy ?? true;
}

// A one-time expression is read on binding. It can supply a new model
// after reattachment or a pending promise without ever changing in place.
function hasAttachedInput(store: ProductDetailReadView, owner: HydrateTemplateControllerInstruction): boolean {
  const binding = templateControllerValuePropertyBinding(store, owner);
  return binding != null && binding.bindingMode !== TemplateBindingMode.FromView
    && bindingExpressionAstForProduct(store, binding.expressionProductHandle) != null
    && !templateControllerCaseHasExactMatchDomain(store, owner);
}

// A position change can rerun callbacks without changing the target argument.
function portalCanMove(
  store: ProductDetailReadView, owner: HydrateTemplateControllerInstruction, effect: 'target' | 'callback',
): boolean {
  if (updatingValue(store, owner)) return true;
  const selector = templateControllerStaticValue(store, owner);
  const target = templateControllerValuePropertyBinding(store, owner);
  const canUseContext = !!selector || !!target && target.bindingMode !== TemplateBindingMode.FromView;
  const canMove = (property: string | null) => property === PortalBindableName.RenderContext && canUseContext
    || property === PortalBindableName.Position && effect === 'callback';
  return owner.bindingInstructionProductHandles.some(handle => {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (binding instanceof InterpolationInstruction
      && (binding.target === PortalBindableName.Target || canMove(binding.target))) {
      return binding.expressionProductHandles.some(expression => {
        const ast = bindingExpressionAstForProduct(store, expression);
        return ast != null && ast.$kind !== 'PrimitiveLiteral';
      });
    }
    if (!(binding instanceof PropertyBindingInstruction) || !canMove(binding.targetProperty)
      || (binding.bindingMode !== TemplateBindingMode.ToView && binding.bindingMode !== TemplateBindingMode.TwoWay)) return false;
    const ast = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
    return ast != null && unwrapExpressionAstNodeParens(ast).$kind !== 'PrimitiveLiteral';
  });
}

// A portal can publish a default through a binding without any callback.
// Conversely, an arrow can receive a different argument on a move but its
// lexical this cannot be changed by the portal's call receiver.
function portalCallbacks(store: ProductDetailReadView, controller: HydrateTemplateControllerInstruction) {
  // Instruction targets are open strings, not necessarily portal bindables.
  const callbackContext = String(PortalBindableName.CallbackContext);
  let leaving = false;
  let receivesContext = false;
  let leavesWithContext = false;
  let receiver: 'default' | 'explicit' | 'clearable' | 'write' = 'default';
  for (const handle of controller.bindingInstructionProductHandles) {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (binding instanceof InterpolationInstruction && binding.target === callbackContext
      || binding instanceof SetPropertyInstruction && binding.targetProperty === callbackContext) {
      receiver = 'explicit';
    }
    if (!(binding instanceof PropertyBindingInstruction)) continue;
    const property = binding.targetProperty;
    if (property === callbackContext) {
      const ast = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
      if (!ast || receiver !== 'default') {
        receiver = 'explicit'; // Neither malformed nor competing inputs establish an implicit receiver.
        continue;
      }
      const value = unwrapExpressionAstNodeParens(ast);
      if (binding.bindingMode === TemplateBindingMode.TwoWay || binding.bindingMode === TemplateBindingMode.FromView) {
        const target = runtimeAssignmentTargetAstForExpression(value);
        receiver = target.$kind === 'AccessScope' || target.$kind === 'AccessMember' || target.$kind === 'AccessKeyed'
          ? 'write' : 'explicit';
      } else {
        receiver = binding.bindingMode === TemplateBindingMode.ToView
          && value.$kind !== 'PrimitiveLiteral' && value.$kind !== 'AccessThis' && value.$kind !== 'AccessBoundary'
          ? 'clearable' : 'explicit';
      }
      continue;
    }
    const exit = property === String(PortalBindableName.Deactivating) || property === String(PortalBindableName.Deactivated);
    if (binding.bindingMode === TemplateBindingMode.FromView
      || (!exit && property !== String(PortalBindableName.Activating) && property !== String(PortalBindableName.Activated))) continue;
    const ast = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
    if (!ast) continue;
    const callback = unwrapExpressionAstNodeParens(ast);
    if (callback.$kind === 'PrimitiveLiteral') continue;
    leaving ||= exit;
    if (callback.$kind !== 'ArrowFunction') {
      receivesContext = true;
      leavesWithContext ||= exit;
    }
  }
  return { leaving, receivesContext, leavesWithContext, receiver };
}

export function collectLifecycleSites(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rules = resource.compilation.compilerWorld.frameworkRules;
  const { runtimeRendering } = resource.runtimeAnalysis;
  for (const instruction of resourceLocalTemplateInstructions(resource)) {
    if (!(instruction instanceof HydrateTemplateControllerInstruction)) continue;
    const kind = frameworkTemplateControllerSemanticsForInstruction(store, instruction)?.controllerName;
    if (kind !== BuiltInTemplateControllerName.With && kind !== BuiltInTemplateControllerName.Repeat
      && kind !== BuiltInTemplateControllerName.Portal && kind !== BuiltInTemplateControllerName.Promise
      && kind !== BuiltInTemplateControllerName.If) continue;
    const controllers = runtimeRendering.readControllersForInstruction(instruction.productHandle)
      .filter(controller => runtimeOperationMayBeReached(controller.readBindReachability()));
    if (!controllers.length) continue;
    const source = authoredSourceAddressForAnchorHandle(store, instruction.sourceAddressHandle);
    if (source?.sourceFile == null || source.sourceSpan == null) continue;
    const { start, end } = source.sourceSpan;
    const site = { filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end };
    if (kind === BuiltInTemplateControllerName.Portal) {
      const rule = rules?.find(candidate => candidate.id === 'portal-deactivation-target');
      const context = rules?.find(candidate => candidate.id === 'portal-callback-context');
      const callbacks = portalCallbacks(store, instruction);
      if (rule && callbacks.leaving && portalCanMove(store, instruction, 'target')) rows.push(observeRule(site, rule,
        'When the portal changes targets, deactivating and deactivated receive the destination.',
        'When the portal changes targets, deactivating and deactivated receive the element being left. Moves run one at a time.'));
      if (!context) continue;
      if (callbacks.receiver === 'write') {
        rows.push(observeRule(site, context,
          'At attachment, the portal fills an empty callbackContext with the binding context. This can write the default back to your model.',
          'The portal no longer writes a default to callbackContext or back to your model. Callbacks use the current scope when the override is null or undefined.'));
      } else if (callbacks.receiver === 'clearable' && callbacks.receivesContext
        && (callbacks.leavesWithContext || portalCanMove(store, instruction, 'callback'))) {
        rows.push(observeRule(site, context,
          'If you clear the override while attached, the next callback receives the cleared value as this. The default is set only at attachment.',
          'If you clear the override to null or undefined, the next callback uses the current binding context as this. An explicit service still wins.'));
      } else if (callbacks.receiver === 'default' && callbacks.receivesContext) {
        const cache = controllers.map(controller => {
          const owner = owningIf(store, controller, resource, 'portal');
          return owner != null && cachePolicy(store, owner);
        });
        if (cache.every(value => value === false)) continue;
        const reuse = rules?.find(candidate => candidate.id === 'with-view-reattach');
        const open = !cache.every(Boolean) || !reuse || reuse.state === 'unknown'
          ? 'Check whether reopening this if reuses the portal under with.' : undefined;
        // RCs recreate this view. Only reuse combined with a stored default
        // can leave callbacks on record A after the view switches to B.
        const fresh = reuse?.state === 'disabled';
        const row = observeRule(site, context,
          fresh ? 'Reopening creates a new portal inside with. The default callback receiver comes from the current record.'
            : 'Reopening reuses the portal inside with. After switching records, callbacks can still use the previous record as this.',
          'Reopening reuses the portal inside with. Callbacks use the current record as this.', open);
        rows.push(row.state === 'unknown' ? row : { ...row, value: fresh || context.state === 'enabled' ? 'current-record' : 'previous-record' });
      }
      continue;
    }
    if (kind === BuiltInTemplateControllerName.If) {
      const rule = rules?.find(candidate => candidate.id === 'if-dispose-uncached');
      if (rule && cachePolicy(store, instruction) === false && updatingValue(store, instruction)) rows.push(observeRule(site, rule,
        'When this uncached branch closes, the old view can be discarded without disposing its children.',
        'When this uncached branch closes, the view is disposed after deactivation.'));
      continue;
    }
    const edge = kind === BuiltInTemplateControllerName.Promise ? 'settlement' : 'direct';
    const branches = controllers.map(controller => owningIf(store, controller, resource, edge));
    if (kind === BuiltInTemplateControllerName.Promise) {
      const rule = rules?.find(candidate => candidate.id === 'promise-after-detach');
      if (rule && branches.some(Boolean) && hasAttachedInput(store, instruction)) rows.push(observeRule(site, rule,
        'If the promise settles after the view detaches, the old handlers can cause an unhandled rejection.',
        'The detached view ignores late settlements. Reopening the branch can still render the result.'));
      continue;
    }
    const cache = branches.map(owner => owner != null && cachePolicy(store, owner));
    if (cache.every(value => value === false)) continue;
    const open = cache.every(Boolean) ? undefined : 'Check whether this if actually retains its view when hidden.';
    if (kind === BuiltInTemplateControllerName.With) {
      const rule = rules?.find(candidate => candidate.id === 'with-view-reattach');
      if (rule && hasAttachedInput(store, instruction)) rows.push(observeRule(site, rule,
        'Reopening a cached if can create new children inside with and leave earlier subscriptions active.',
        'Reopening a cached if reuses the with view and binds the current model, even if replaced while hidden. This does not cover live replacement.', open));
    } else {
      const rule = rules?.find(candidate => candidate.id === 'repeat-row-reattach');
      if (rule && runtimeRendering.readScopeEffectsForOwner(instruction.productHandle).some(effect =>
        effect instanceof IteratorBindingScopeEffect
        && readTemplateExpressionParse(store, effect.iterableExpressionProductHandle)?.result.kind === ExpressionParseResultKind.IteratorSuccess)) {
        rows.push(observeRule(site, rule,
          'Reopening a cached if rebuilds the repeated rows, even for unchanged items.',
          'Reopening a cached if retains row state only for the identical item at the same position, not by key. Server-adopted rows are recreated.', open));
      }
    }
  }
  return rows;
}
