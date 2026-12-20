import path from 'node:path';
import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { readEffectiveObjectProperty, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { implementationContradicted } from '../framework/service-provider.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { runtimeOperationMayBeReached } from '../runtime-expression/runtime-operation.js';
import { bindingExpressionAstForProduct, readTemplateExpressionParse } from '../template/expression-parse-product.js';
import { HydrateTemplateControllerInstruction, PropertyBindingInstruction, TemplateBindingMode } from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { IteratorBindingScopeEffect } from '../template/runtime-binding.js';
import { RuntimeControllerCreationKind, type RuntimeControllerFrame } from '../template/runtime-controller.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { BuiltInTemplateControllerName, frameworkTemplateControllerSemanticsForInstruction } from '../template/template-controller-semantics.js';
import {
  staticTemplateControllerBooleanProperty, templateControllerCaseHasExactMatchDomain, templateControllerValuePropertyBinding,
} from '../template/template-controller-value.js';
import { checkerLocalSymbol, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { observeRule } from './release-observation.js';
import { declarationOwners } from './rc-declaration-owner.js';

const html = '@aurelia/runtime-html';
const modules = new Set([html, 'aurelia']);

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

/** Require a value import behind the actual instance. Neither a type annotation,
 * a method called hydrate nor a static Aurelia.hydrate proves that receiver. */
function hydrationImport(receiver: ts.Expression, checker: ts.TypeChecker): ts.StringLiteralLike | null {
  let value = unwrapExpression(receiver);
  if (ts.isIdentifier(value)) {
    const declaration = checkerLocalSymbol(checker, value)?.valueDeclaration;
    if (!declaration || !ts.isVariableDeclaration(declaration) || declaration.initializer == null
      || !(declaration.parent.flags & ts.NodeFlags.Const)) return null;
    value = unwrapExpression(declaration.initializer);
  }
  const registered = ts.isCallExpression(value);
  while (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)
    && value.expression.name.text === 'register') {
    value = unwrapExpression(value.expression.expression);
  }
  const api = ts.isNewExpression(value) ? unwrapExpression(value.expression) : value;
  const local = ts.isPropertyAccessExpression(api) ? unwrapExpression(api.expression) : api;
  if (!ts.isIdentifier(local)) return null;
  const declarations = checkerLocalSymbol(checker, local)?.declarations;
  if (declarations?.length !== 1) return null;
  const binding = declarations[0]!;
  const statement = ts.findAncestor(binding, ts.isImportDeclaration);
  if (!statement || !ts.isStringLiteralLike(statement.moduleSpecifier)) return null;
  const source = statement.moduleSpecifier;
  const exported = ts.isImportClause(binding) && !binding.isTypeOnly && local === api
    ? 'default' : checkerValueImportName(api, checker, modules);
  if (exported !== 'Aurelia' && !(exported === 'default' && source.text === 'aurelia')) return null;
  // Only the facade's static register() constructs an instance.
  return ts.isNewExpression(value) || (registered && source.text === 'aurelia') ? source : null;
}

// Do not borrow the package of a different application's .app() call.
function hasHydrationOwner(source: ts.StringLiteralLike, framework: SemanticFrameworkSelection): boolean {
  const file = canonicalTypeSystemPath(source.getSourceFile().fileName);
  const edges = framework.packages.filter(edge => edge.kind === 'value' && edge.specifier === source.text
    && canonicalTypeSystemPath(edge.importer) === file);
  const entry = edges[0];
  if (!entry || edges.length !== 1 || entry.status !== 'resolved' || !entry.runtimeFile
    || implementationContradicted(entry) || entry.viteAliasRisk) return false;
  const owners = entry.name === html ? edges : framework.packages.filter(edge => edge.kind === 'dependency'
    && edge.specifier === html && edge.importer === entry.runtimeFile);
  return owners.length > 0 && owners.every(owner => owner.status === 'resolved' && owner.runtimeFile
    && !implementationContradicted(owner) && !owner.viteAliasRisk && framework.packages.some(edge =>
      edge.role === 'compiler' && edge.name === html && edge.runtimeFile === owner.runtimeFile));
}

function mayHaveNestedViews(config: ts.Expression): boolean {
  const object = unwrapExpression(config);
  if (!ts.isObjectLiteralExpression(object)) return true;
  const scope = readEffectiveObjectProperty(object, 'ssrScope');
  if (scope === undefined || scope?.kind === ts.SyntaxKind.NullKeyword) return false;
  if (!scope || !ts.isObjectLiteralExpression(scope)) return true;
  const children = readEffectiveObjectProperty(scope, 'children');
  return !children || !ts.isArrayLiteralExpression(children) || children.elements.length !== 0;
}

export function collectHydrationSites(
  project: ProjectBootFrame, typeSystem: TypeSystemProject, framework: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const lifecycle = framework.rules.find(rule => rule.id === 'hydrate-lifecycle');
  const nested = framework.rules.find(rule => rule.id === 'hydration-nested-targets');
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const file = typeSystem.readProgramSourceFileByProjectPath(source.path);
    if (!file || file.isDeclarationFile || !file.statements.some(statement => ts.isImportDeclaration(statement)
      && ts.isStringLiteralLike(statement.moduleSpecifier) && modules.has(statement.moduleSpecifier.text))) continue;
    const checker = typeSystem.forSourceFile(file.fileName).checker;
    const filePath = path.resolve(project.rootDir, file.fileName);
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'hydrate') {
        const owner = hydrationImport(node.expression.expression, checker);
        if (owner) {
          const method = node.expression.name;
          const site = { filePath, start: method.getStart(), end: method.end };
          const open = lifecycle?.basis === 'installed' && !hasHydrationOwner(owner, framework)
            ? 'Check which runtime-html implementation provides this hydrate call.' : undefined;
          if (lifecycle) rows.push(observeRule(site, lifecycle,
            'hydrate activates the root outside start. Calling stop alone leaves it active; await root.deactivate() before root.dispose().',
            'hydrate runs through start and emits au-started. Use await au.stop(true) before au.dispose(); direct root teardown can leave the app running (AUR0771).', open));
          if (nested && mayHaveNestedViews(node.arguments[0]!)) rows.push(observeRule(site, nested,
            'If the adopted markup has nested views, a following binding can attach inside the nested view. Editing one input can update another field.',
            'When hydrating an outer view, the binding target scan skips nested views. Verify the values saved from each input independently.', open));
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

// Only the synthetic view directly owned by a re-evaluable built-in if.
// An intervening controller can have a different retention policy.
function owningIf(store: ProductDetailReadView, controller: RuntimeControllerFrame): HydrateTemplateControllerInstruction | null {
  const view = controller.parent;
  if (view?.creationKind !== RuntimeControllerCreationKind.SyntheticView || view.syntheticOwnerInstructionProductHandle == null
    || view.syntheticOwnerInstructionProductHandle !== view.parent?.instructionProductHandle) return null;
  const owner = store.readProductDetail(TemplateProductDetails.Instruction, view.syntheticOwnerInstructionProductHandle);
  if (!(owner instanceof HydrateTemplateControllerInstruction)
    || frameworkTemplateControllerSemanticsForInstruction(store, owner)?.controllerName !== BuiltInTemplateControllerName.If
    || !updatingValue(store, owner)) return null;
  return owner;
}

function cachePolicy(store: ProductDetailReadView, owner: HydrateTemplateControllerInstruction): boolean | null {
  const cache = staticTemplateControllerBooleanProperty(store, owner, 'cache', true);
  if (cache != null) return cache;
  // An explicit cache.bind: false is as conclusive as cache: false. Do not
  // infer a lasting setting from the initial value of a mutable expression.
  for (const handle of owner.bindingInstructionProductHandles) {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (!(binding instanceof PropertyBindingInstruction) || binding.targetProperty !== 'cache'
      || binding.bindingMode === TemplateBindingMode.FromView) continue;
    const expression = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
    if (expression?.$kind === 'PrimitiveLiteral' && typeof expression.value === 'boolean') return expression.value;
  }
  return null;
}

function hasLeavingCallback(store: ProductDetailReadView, controller: HydrateTemplateControllerInstruction): boolean {
  return controller.bindingInstructionProductHandles.some(handle => {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (!(binding instanceof PropertyBindingInstruction) || binding.bindingMode === TemplateBindingMode.FromView
      || (binding.targetProperty !== 'deactivating' && binding.targetProperty !== 'deactivated')) return false;
    let callback = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
    while (callback?.$kind === 'Paren') callback = callback.expression;
    return callback != null && callback.$kind !== 'PrimitiveLiteral';
  });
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
      if (rule && updatingValue(store, instruction) && hasLeavingCallback(store, instruction)) rows.push(observeRule(site, rule,
        'When the portal changes targets, deactivating and deactivated receive the destination.',
        'When the portal changes targets, deactivating and deactivated receive the element being left. Moves run one at a time.'));
      continue;
    }
    if (kind === BuiltInTemplateControllerName.If) {
      const rule = rules?.find(candidate => candidate.id === 'if-dispose-uncached');
      if (rule && cachePolicy(store, instruction) === false && updatingValue(store, instruction)) rows.push(observeRule(site, rule,
        'When this uncached branch closes, the old view can be discarded without disposing its children.',
        'When this uncached branch closes, the view is disposed after deactivation.'));
      continue;
    }
    const branches = controllers.map(controller => owningIf(store, controller));
    if (kind === BuiltInTemplateControllerName.Promise) {
      const rule = rules?.find(candidate => candidate.id === 'promise-after-detach');
      if (rule && branches.some(Boolean) && updatingValue(store, instruction)) rows.push(observeRule(site, rule,
        'If the promise settles after the view detaches, the old handlers can cause an unhandled rejection.',
        'The detached view ignores late settlements. Reopening the branch can still render the result.'));
      continue;
    }
    const cache = branches.map(owner => owner != null && cachePolicy(store, owner));
    if (cache.every(value => value === false)) continue;
    const open = cache.every(Boolean) ? undefined : 'Check whether this if actually retains its view when hidden.';
    if (kind === BuiltInTemplateControllerName.With) {
      const rule = rules?.find(candidate => candidate.id === 'with-view-reattach');
      if (rule && updatingValue(store, instruction)) rows.push(observeRule(site, rule,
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
