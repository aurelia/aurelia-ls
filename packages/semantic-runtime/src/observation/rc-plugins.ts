import path from 'node:path';
import ts from 'typescript';

import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { ConfigurationRecognitionProjectResult } from '../configuration/configuration-recognition-project-pass.js';
import { isImportedValue } from '../evaluation/import-bindings.js';
import { readEffectiveObjectProperty, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import type { SemanticFrameworkObservation, SemanticFrameworkRule, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { FrameworkRegistrationKind } from '../registration/registration-reference.js';
import { ValidationHtmlValidateBindingBehaviorResource } from '../resources/built-in-resources.js';
import { runtimeOperationMayBeReached } from '../runtime-expression/runtime-operation.js';
import { readTemplateExpressionParse } from '../template/expression-parse-product.js';
import {
  HydrateTemplateControllerInstruction, IterateBindingInstruction, IteratorBindingInstruction, MultiAttrInstruction,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { IteratorBindingScopeEffect, RuntimeBindingKind } from '../template/runtime-binding.js';
import { RuntimeBindingBehaviorApplicationPhase, type RuntimeBindingBehaviorApplication } from '../template/runtime-binding-behavior.js';
import { ResourceLocalBindings, resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import {
  BuiltInTemplateControllerName, frameworkTemplateControllerSemanticsForInstruction,
} from '../template/template-controller-semantics.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isTypeSystemPathAtOrUnder } from '../type-system/source-file-path.js';

type Location = Pick<SemanticFrameworkObservation, 'filePath' | 'start' | 'end'>;

function observation(
  location: Location,
  rules: readonly SemanticFrameworkRule[] | undefined,
  rule: string,
  previous: string,
  current: string,
  declaration?: boolean | null,
): SemanticFrameworkObservation {
  const selected = rules?.find(row => row.id === rule);
  const conflict = selected?.basis === 'installed' && selected.state !== 'unknown'
    && declaration !== undefined && declaration !== (selected.state === 'enabled');
  const known = selected != null && selected.state !== 'unknown' && !conflict;
  return {
    ...location, rule,
    state: known ? 'known' : 'unknown',
    value: known ? selected.state : 'unknown',
    message: conflict ? 'The resolved declaration does not confirm the advertised release. Check the installed types.'
      : !known ? selected?.explanation ?? 'The package implementing this rule is unresolved.'
      : selected.state === 'enabled' ? current : previous,
  };
}

const declarationMethods = new Set(['satisfies', 'on', 'ensure', 'ensureObject', 'ensureGroup', 'email', 'whenClosed']);
const bodyMethods = new Set(['post', 'put', 'patch', 'delete', 'fetch', 'buildRequest']);
const fetchModule = new Set(['@aurelia/fetch-client']);
const dialogModule = new Set(['@aurelia/dialog']);
const validationModule = new Set(['@aurelia/validation']);

// For Request inputs buildRequest ignores init. Do not infer the effective
// Content-Type from a type name, an opaque options object or explicit headers.
function formBody(call: ts.CallExpression, method: string, owner: TypeSystemProject): ts.Expression | null {
  const [input, second, third] = call.arguments;
  if (!input || !second || call.arguments.some(ts.isSpreadElement)) return null;
  const url = owner.readProgramTypeAtLocation(input);
  if (!url || !(url.flags & ts.TypeFlags.StringLike)) return null;
  const direct = method === 'fetch' || method === 'buildRequest';
  const options = direct ? second : third;
  const init = options && unwrapExpression(options);
  if (init && (!ts.isObjectLiteralExpression(init) || readEffectiveObjectProperty(init, 'headers') !== undefined)) return null;
  const body = direct && init ? readEffectiveObjectProperty(init, 'body') : second;
  if (!body) return null;
  const symbol = owner.readProgramTypeAtLocation(body)?.getSymbol();
  if (!symbol || (symbol.name !== 'FormData' && symbol.name !== 'URLSearchParams')) return null;
  return symbol.declarations?.some(decl => ts.isInterfaceDeclaration(decl)
    && owner.program.isSourceFileDefaultLibrary(decl.getSourceFile())) ? body : null;
}

function retry(location: Location, framework: SemanticFrameworkSelection): SemanticFrameworkObservation {
  return observation(location, framework.rules, 'fetch-retry',
    'The interceptor can attempt retries after abort and for POST or PATCH by default. It can lose the original Request.',
    'The interceptor skips aborted requests and keeps a Request for retries. Only GET, HEAD, OPTIONS, PUT and DELETE retry by default.');
}

// A JS entry can be identical across these packages' declaration changes.
// Check the selected overload rather than identifying a release from names.
function namedReference(node: ts.TypeNode | undefined, name: string): node is ts.TypeReferenceNode {
  return node != null && ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && node.typeName.text === name;
}

function typedValidationMethod(method: ts.MethodDeclaration | ts.MethodSignature): boolean | null {
  if (!ts.isIdentifier(method.name)) return null;
  const result = method.type;
  switch (method.name.text) {
    case 'satisfies': {
      const condition = method.parameters[0]?.type;
      return namedReference(condition, 'RuleCondition') ? condition.typeArguments?.length === 2 : null;
    }
    case 'ensure':
    case 'ensureObject':
      return namedReference(result, 'PropertyRule') ? !!result.typeArguments?.length : null;
    case 'ensureGroup':
    case 'on':
      if (result && ts.isThisTypeNode(result)) return false;
      return namedReference(result, 'IValidationRules') && result.typeArguments?.length === 1 ? true : null;
    default: return null;
  }
}

function typedCloseResult(method: ts.MethodDeclaration | ts.MethodSignature): boolean | null {
  const result = method.type;
  if (!namedReference(result, 'Promise')) return null;
  const inner = result.typeArguments?.[0];
  if (!inner) return null;
  if (!method.parameters.length && namedReference(inner, 'DialogCloseResult')) return true;
  const params = method.typeParameters;
  if (params?.length === 1 && namedReference(inner, params[0]!.name.text)) return true;
  if (params?.length === 2 && !params[1]!.default && ts.isUnionTypeNode(inner)
    && method.parameters.length === 2 && method.parameters.every(p => p.questionToken)) return false;
  return null;
}

const pluginTypeModules = new Set(['@aurelia/compat-v1', '@aurelia/state', '@aurelia/i18n', '@aurelia/ui-virtualization']);

// RC.0/.1 have no iterator interface. RC.2 requires an internal method on
// that interface but strips it from the class; the freeze strips both.
function consistentVirtualRepeat(owner: TypeSystemProject, name: ts.Node): boolean | null {
  const cls = owner.readProgramAliasedSymbolAtLocation(name)?.declarations?.find(ts.isClassDeclaration);
  const interfaces = cls?.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ImplementsKeyword)?.types;
  if (!interfaces?.some(node => ts.isIdentifier(node.expression) && node.expression.text === 'IVirtualRepeater')) return null;
  const target = interfaces.find(node => ts.isIdentifier(node.expression) && node.expression.text === 'IIterateBindingTarget');
  if (!target) return true;
  const type = owner.readProgramTypeFromTypeNode(target);
  if (!type?.getSymbol()?.declarations?.some(ts.isInterfaceDeclaration)) return null;
  return type.getProperty('handleItemsChangeChange') == null;
}

/** These contracts affect imports and inferred re-exports even without a call.
 * The JS renderer can exist while its named type re-export is broken. */
function pluginTypeSites(
  file: ts.SourceFile,
  owner: TypeSystemProject,
  framework: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const source = statement.moduleSpecifier;
    if (!source || !ts.isStringLiteralLike(source) || !pluginTypeModules.has(source.text)) continue;
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
    if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) continue;
    const filePath = path.resolve(file.fileName);
    const edge = framework.packages.find(pkg => pkg.name === source.text && pkg.specifier === source.text
      && canonicalTypeSystemPath(pkg.importer) === canonicalTypeSystemPath(filePath));
    if (!edge?.manifest) continue;
    const root = canonicalTypeSystemPath(path.dirname(edge.manifest));
    const barrel = owner.readProgramSymbolAtLocation(source)?.declarations?.find(ts.isSourceFile);
    if (!barrel) continue;
    const sameOwner = isTypeSystemPathAtOrUnder(canonicalTypeSystemPath(barrel.fileName), root);
    for (const item of bindings.elements) {
      const imported = item.propertyName ?? item.name;
      const name = imported.text;
      const location = { filePath, start: imported.getStart(), end: imported.end };
      if (source.text === '@aurelia/ui-virtualization' && name === 'VirtualRepeat') {
        rows.push(observation(location, framework.rules, 'virtual-repeat-types',
          'VirtualRepeat declares that it implements an interface whose required callback is missing from its declaration.',
          'The VirtualRepeat declaration has no unmet internal callback requirement.',
          sameOwner ? consistentVirtualRepeat(owner, item.name) : null));
        continue;
      }
      const compat = source.text === '@aurelia/compat-v1' && name === 'ListenerBindingRenderer';
      const translation = source.text === '@aurelia/i18n' && name === 'TranslationBindBindingRenderer';
      const state = source.text === '@aurelia/state'
        && (name === 'StateBindingInstructionRenderer' || name === 'DispatchBindingInstructionRenderer');
      if (!(compat || translation || state)) continue;
      const symbol = owner.readProgramAliasedSymbolAtLocation(item.name);
      const type = symbol && owner.readProgramTypeOfSymbolAtLocation(symbol, item.name);
      const renderer = type?.getConstructSignatures()[0]?.getReturnType();
      const target = renderer?.getProperty('target');
      const targetType = target && owner.readProgramTypeOfSymbolAtLocation(target, item.name);
      const literal = targetType?.isNumberLiteral() ? targetType.value : null;
      if (compat) {
        rows.push(observation(location, framework.rules, 'compat-listener-types',
          'The compatibility package re-exports ListenerBindingRenderer without a matching declaration in compat-event.',
          'The compatibility package declares the listener renderer with the delegate target and render signature.',
          !sameOwner ? null : literal === 141 ? true : type && (type.flags & ts.TypeFlags.Any) ? false : null));
      } else if (translation) {
        const readonly = target?.valueDeclaration
          && (ts.getCombinedModifierFlags(target.valueDeclaration) & ts.ModifierFlags.Readonly) !== 0;
        rows.push(observation(location, framework.rules, 'i18n-renderer-types',
          'TranslationBindBindingRenderer has a writable number target in the declaration.',
          'TranslationBindBindingRenderer declares a readonly target matching itTranslationBind.',
          !sameOwner ? null : literal === 101 && readonly ? true : targetType?.flags === ts.TypeFlags.Number && !readonly ? false : null));
      } else {
        const services = renderer?.getProperty('_stateContainer') && renderer.getProperty('_storeRegistry');
        const expected = name === 'StateBindingInstructionRenderer' ? 120 : 121;
        rows.push(observation(location, framework.rules, 'state-renderer-types',
          name + ' requires private injected service fields in addition to the target and render method.',
          name + ' exposes the target and render method without requiring private injected services.',
          !sameOwner || literal !== expected || !renderer?.getProperty('render') ? null : !services));
      }
    }
  }
  return rows;
}

/** A type-only import can establish a declaration contract, not service
 * registration. Runtime comparisons describe the package policy if used. */
export function collectPluginSites(
  configuration: ConfigurationRecognitionProjectResult,
  typeSystem: TypeSystemProject,
  framework: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const { project } = configuration;
  const packages = framework.packages.filter(edge => edge.name === '@aurelia/dialog' || edge.name === '@aurelia/validation'
    || edge.name === '@aurelia/validation-html' || edge.name === '@aurelia/fetch-client');
  const typeImports = framework.packages.some(edge => edge.name != null && pluginTypeModules.has(edge.name));
  if (packages.length === 0 && !typeImports) return rows;
  const hasFetch = packages.some(edge => edge.name === '@aurelia/fetch-client' && edge.kind !== 'type');
  const hasController = packages.some(edge => edge.name === '@aurelia/validation-html' && edge.kind !== 'type');
  const hasValidation = packages.some(edge => edge.name === '@aurelia/validation' && edge.kind !== 'type');
  function owns(node: ts.Node, name: string, typeOnly = false): boolean {
    const declaration = canonicalTypeSystemPath(node.getSourceFile().fileName);
    return packages.some(edge => edge.name === name && edge.manifest != null && (typeOnly || edge.kind !== 'type')
      && isTypeSystemPathAtOrUnder(declaration, canonicalTypeSystemPath(path.dirname(edge.manifest))));
  }
  // The registration kind is shared by Classic, Standard and custom
  // configurations. Only a direct Standard admission identifies the default.
  for (const sequence of configuration.readObservations()) {
    for (const step of sequence.steps) {
      if (step.executionOrdinal == null) continue;
      for (const { registeredValue, sourceNode: node } of step.registrationAdmissions) {
        if (registeredValue?.frameworkKind !== FrameworkRegistrationKind.DialogConfiguration) continue;
        const filePath = path.resolve(node.getSourceFile().fileName);
        if (ts.isExpression(node) && isImportedValue(node, typeSystem.forSourceFile(filePath), dialogModule, 'DialogConfigurationStandard')) {
          rows.push(observation({ filePath, start: node.getStart(), end: node.end }, framework.rules, 'dialog-cancel-target',
            'The standard renderer also requests dismissal for a bubbling cancel from a descendant.',
            'The standard renderer only requests dismissal for cancel events targeting the dialog itself.'));
        }
      }
    }
  }
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(project.rootDir, source.path);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (file == null || file.isDeclarationFile) continue;
    if (typeImports) rows.push(...pluginTypeSites(file, owner, framework));
    if (packages.length === 0) continue;
    function inspect(call: ts.CallExpression): void {
      const target = call.expression;
      if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
      const member = ts.isPropertyAccessExpression(target) ? target.name
        : ts.isStringLiteralLike(target.argumentExpression) ? target.argumentExpression : null;
      if (member == null || !(declarationMethods.has(member.text) || (hasController && member.text === 'validate')
        || (hasValidation && (member.text === 'serialize' || member.text === 'deserialize'))
        || (hasFetch && (member.text === 'withRetry' || bodyMethods.has(member.text))))) return;
      const receiver = owner.readProgramTypeAtLocation(target.expression);
      if (receiver == null || owner.checker.getNonNullableType(receiver).isUnionOrIntersection()) return;
      const method = owner.readProgramResolvedSignature(call)?.getDeclaration();
      if (method == null || !(ts.isMethodDeclaration(method) || ts.isMethodSignature(method))
        || !ts.isIdentifier(method.name) || method.name.text !== member.text) return;
      const parent = method.parent;
      if (!ts.isClassDeclaration(parent) && !ts.isInterfaceDeclaration(parent)) return;
      const api = parent.name?.text;
      const location = { filePath, start: member.getStart(), end: member.end };
      if (member.text === 'serialize' || member.text === 'deserialize') {
        // This is the validation codec's field policy, not proof the input
        // contains a guard or that a different process will round-trip it.
        const writing = member.text === 'serialize';
        if (api !== (writing ? 'Serializer' : 'Deserializer') || call.arguments.length === 0
          || !owns(method, '@aurelia/validation')
          || !isImportedValue(target.expression, owner, validationModule, api)) return;
        rows.push(observation(location, framework.rules, 'validation-scope-guards',
          writing ? 'The validation writer omits optional call and ancestor guards on named scope expressions.'
            : 'The validation reader ignores optional call and ancestor guards on named scope expressions.',
          writing ? 'The validation writer includes optional call and ancestor guards when present on named scope expressions.'
            : 'The validation reader forwards stored guards to the expression parser. It cannot restore missing fields.'));
        return;
      }
      if (member.text === 'validate') {
        if ((api === 'ValidationController' || api === 'IValidationController') && call.arguments.length === 0
          && owns(method, '@aurelia/validation-html')) {
          rows.push(observation(location, framework.rules, 'validation-object-results',
            'Validating all rows can discard later results with the same property and rule, even for different objects.',
            'Validating all rows keeps one result per object, property and rule.'));
        }
        return;
      }
      if (member.text === 'withRetry' || bodyMethods.has(member.text)) {
        if (!owns(method, '@aurelia/fetch-client')) return;
        if (api === 'HttpClientConfiguration' && member.text === 'withRetry') rows.push(retry(location, framework));
        if (api === 'HttpClient' && bodyMethods.has(member.text)) {
          const body = formBody(call, member.text, owner);
          if (body) rows.push(observation({ filePath, start: body.getStart(), end: body.end }, framework.rules, 'fetch-body-content-type',
            'A default Content-Type can override the browser’s header for FormData or URLSearchParams.',
            'For FormData or URLSearchParams, the browser’s header takes precedence over a client default.'));
        }
        return;
      }
      if (!owns(method, api === 'DialogOpenPromise' ? '@aurelia/dialog' : '@aurelia/validation', true)) return;
      if (api === 'DialogOpenPromise' && member.text === 'whenClosed') {
        // With two ordinary callbacks the earlier signature already preserved both results.
        if (call.typeArguments != null || call.arguments.length > 1) return;
        const callback = call.arguments[0];
        if (callback != null && (ts.isSpreadElement(callback)
          || !owner.readProgramTypeAtLocation(callback)?.getCallSignatures().length)) return;
        rows.push(observation(location, framework.rules, 'dialog-when-closed',
          'The generic whenClosed declaration can infer Promise<unknown> without both callbacks.',
          'The whenClosed overloads type the close result without a callback, or infer the fulfillment callback result.',
          typedCloseResult(method)));
      } else if (api === 'PropertyRule' && member.text === 'email') {
        rows.push(observation(location, framework.rules, 'validation-email-deprecated',
          'The email rule has no deprecation notice.',
          'The email rule is deprecated and warns in development. Its regular expression is unchanged.',
          ts.getJSDocDeprecatedTag(method) != null));
      } else if ((api === 'PropertyRule' && member.text === 'satisfies')
        || (api === 'ValidationRules' && ['on', 'ensure', 'ensureGroup', 'ensureObject'].includes(member.text))) {
        // IValidationRules.ensure/on were already generic before the concrete class caught up.
        rows.push(observation(location, framework.rules, 'validation-typed-rules',
          api + '.' + member.text + ' has a less specific declaration for the validation model or property.',
          api + '.' + member.text + ' carries model or property types through the validation chain.',
          typedValidationMethod(method)));
      }
    }
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) inspect(node);
      if (hasFetch && ts.isNewExpression(node) && isImportedValue(node.expression, owner, fetchModule, 'RetryInterceptor')) {
        rows.push(retry({ filePath, start: node.expression.getStart(), end: node.expression.end }, framework));
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isPropertyAccessExpression(node.left) && node.left.expression.kind === ts.SyntaxKind.ThisKeyword
        && node.left.name.text === '_messageKey') {
        const key = node.left.name;
        const property = owner.readProgramSymbolAtLocation(key)?.valueDeclaration;
        if (property && ts.isPropertyDeclaration(property) && ts.isClassDeclaration(property.parent)
          && (property.parent.name?.text === 'RuleWithDynamicMessage' || property.parent.name?.text === 'BaseValidationRule')
          && owns(property, '@aurelia/validation')) {
          rows.push(observation({ filePath, start: key.getStart(), end: key.end }, framework.rules, 'validation-message-key',
            'The production package can rename the protected field, so the subclass write misses the key read by the rule.',
            'The production package preserves _messageKey, so the subclass writes the same field as in development.'));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  return rows;
}

/** Only explicit hybrid triggers consume the first-validation state here.
 * A later static argument cannot stand in for a dynamic trigger. */
export function collectValidationTriggerSites(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rules = resource.compilation.compilerWorld.frameworkRules;
  const { expressionResourcePlan, bindingBehavior } = resource.runtimeAnalysis;
  let local: ReadonlySet<RuntimeBindingBehaviorApplication> | undefined;
  for (const entry of expressionResourcePlan.behaviorEntries) {
    if (!(entry.builtInResource instanceof ValidationHtmlValidateBindingBehaviorResource) || entry.issue != null) continue;
    const trigger = entry.occurrence.expression.args[0];
    if (trigger?.$kind !== 'PrimitiveLiteral' || (trigger.value !== 'changeOrBlur' && trigger.value !== 'changeOrFocusout')) continue;
    const bind = bindingBehavior.readApplicationsForPlanEntry(entry).find(app =>
      app.phase === RuntimeBindingBehaviorApplicationPhase.Bind && runtimeOperationMayBeReached(app.phaseReachability));
    if (!bind) continue;
    local ??= new Set(new ResourceLocalBindings(store, resource).behaviorApplications());
    if (!local.has(bind)) continue;
    const source = authoredSourceAddressForAnchorHandle(store, bind.sourceAddressHandle);
    if (source?.sourceFile == null || source.sourceSpan == null) continue;
    const { start, end } = source.sourceSpan;
    rows.push(observation({ filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end },
      rules, 'validation-object-trigger',
      'If bound, validating the same property on a different row can enable validation on change here.',
      'If bound, the first validation must match this object and property. Switching the source resets the trigger state.'));
  }
  return rows;
}

/** Require both framework resource identity and actual iterator lowering. A local
 * controller called virtual-repeat does not select the plugin's behavior. */
export function collectVirtualRepeatSites(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const rules = resource.compilation.compilerWorld.frameworkRules;
  for (const controller of resourceLocalTemplateInstructions(resource)) {
    if (!(controller instanceof HydrateTemplateControllerInstruction)
      || frameworkTemplateControllerSemanticsForInstruction(store, controller)?.controllerName !== BuiltInTemplateControllerName.VirtualRepeat) continue;
    const effects = resource.runtimeAnalysis.runtimeRendering.readScopeEffectsForOwner(controller.productHandle);
    for (const handle of controller.bindingInstructionProductHandles) {
      const instruction = store.readProductDetail(TemplateProductDetails.Instruction, handle);
      if (!(instruction instanceof IteratorBindingInstruction)) continue;
      const parse = readTemplateExpressionParse(store, instruction.iterableExpressionProductHandle);
      if (parse?.result.kind !== ExpressionParseResultKind.IteratorSuccess) continue;
      const source = authoredSourceAddressForAnchorHandle(store, parse.sourceAddressHandle);
      if (source?.sourceFile == null || source.sourceSpan == null) continue;
      const { start, end } = source.sourceSpan;
      const location = { filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end };
      const dedicated = instruction instanceof IterateBindingInstruction;
      const binding = dedicated ? RuntimeBindingKind.Iterate : RuntimeBindingKind.Property;
      const selected = rules?.find(rule => rule.id === 'virtual-repeat-observation');
      const observed = selected?.state === (dedicated ? 'enabled' : 'disabled')
        && effects.some(effect => effect instanceof IteratorBindingScopeEffect && effect.binding.bindingKind === binding
          && effect.iterableExpressionProductHandle === instruction.iterableExpressionProductHandle);
      const iterator = observation(location, rules, 'virtual-repeat-observation',
        'The ordinary for command uses a property binding. A converter returning a copy can miss source collection mutations.',
        'The dedicated forof command uses the virtual iterator renderer and observes the inner collection for wrapped iterables.');
      rows.push(observed || iterator.state === 'unknown' ? iterator : {
        ...iterator, state: 'unknown', value: 'unknown', message: 'Cannot verify the virtual iterator renderer for this declaration.',
      });
      rows.push(observation(location, rules, 'virtual-repeat-detach',
        'The virtual repeater can leave row views active after the list detaches.',
        'The virtual repeater deactivates rows on detach, retains them for reuse and disposes them on disposal.'));

      // The option is static, not a bindable or a CSS declaration. A later
      // numeric entry overrides an earlier one; zero is already the default.
      let gap = 0;
      for (const tailHandle of instruction.tailInstructionProductHandles) {
        const tail = store.readProductDetail(TemplateProductDetails.Instruction, tailHandle);
        if (!(tail instanceof MultiAttrInstruction) || tail.target !== 'gap' || tail.command != null) continue;
        const value = Number(tail.value);
        if (value >= 0) gap = value;
      }
      if (gap > 0 && Number.isFinite(gap)) {
        rows.push(observation(location, rules, 'virtual-repeat-gap',
          'The virtual repeater ignores the gap option.',
          'The virtual repeater includes the static gap of ' + gap + ' pixels in its size and scroll calculations.'));
      }
    }
  }
  return rows;
}
