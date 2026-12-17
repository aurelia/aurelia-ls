import path from 'node:path';
import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import type { SemanticFrameworkObservation, SemanticFrameworkRule, SemanticFrameworkSelection } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { readTemplateExpressionParse } from '../template/expression-parse-product.js';
import {
  HydrateTemplateControllerInstruction, IterateBindingInstruction, IteratorBindingInstruction, MultiAttrInstruction,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { IteratorBindingScopeEffect, RuntimeBindingKind } from '../template/runtime-binding.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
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

/** These are changes to the declaration an authored call consumes. A type-only import
 * can establish that contract; it does not prove service registration or invocation. */
export function collectPluginSites(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
  framework: SemanticFrameworkSelection,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const packages = framework.packages.filter(edge => edge.name === '@aurelia/dialog' || edge.name === '@aurelia/validation');
  if (packages.length === 0) return rows;
  for (const source of project.sourceFiles) {
    if (source.role !== SourceFileRole.AppSource) continue;
    const filePath = path.resolve(project.rootDir, source.path);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileByProjectPath(source.path);
    if (file == null || file.isDeclarationFile) continue;
    function inspect(call: ts.CallExpression): void {
      const target = call.expression;
      if (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) return;
      const member = ts.isPropertyAccessExpression(target) ? target.name
        : ts.isStringLiteralLike(target.argumentExpression) ? target.argumentExpression : null;
      if (member == null || !declarationMethods.has(member.text)) return;
      const receiver = owner.readProgramTypeAtLocation(target.expression);
      if (receiver == null || owner.checker.getNonNullableType(receiver).isUnionOrIntersection()) return;
      const method = owner.readProgramResolvedSignature(call)?.getDeclaration();
      if (method == null || !(ts.isMethodDeclaration(method) || ts.isMethodSignature(method))
        || !ts.isIdentifier(method.name) || method.name.text !== member.text) return;
      const parent = method.parent;
      if (!ts.isClassDeclaration(parent) && !ts.isInterfaceDeclaration(parent)) return;
      const api = parent.name?.text;
      const pkg = api === 'DialogOpenPromise' ? '@aurelia/dialog' : '@aurelia/validation';
      const declaration = canonicalTypeSystemPath(method.getSourceFile().fileName);
      if (!packages.some(edge => edge.name === pkg && edge.manifest != null
        && isTypeSystemPathAtOrUnder(declaration, canonicalTypeSystemPath(path.dirname(edge.manifest))))) return;
      const location = { filePath, start: member.getStart(), end: member.end };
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
      ts.forEachChild(node, visit);
    }
    visit(file);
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
