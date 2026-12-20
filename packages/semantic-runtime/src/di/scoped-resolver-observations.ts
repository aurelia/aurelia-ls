import ts from 'typescript';

import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { serviceProviderContradicted } from '../framework/service-provider.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle, sourceSpanAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { runtimeOperationMayBeReached } from '../runtime-expression/runtime-operation.js';
import { CompiledTemplateState } from '../template/compiled-template.js';
import { bindingExpressionAstForProduct, readTemplateExpressionParse } from '../template/expression-parse-product.js';
import {
  HydrateTemplateControllerInstruction, PropertyBindingInstruction, SetPropertyInstruction,
  TemplateBindingMode, templateInstructionSemanticTarget,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { IteratorBindingScopeEffect } from '../template/runtime-binding.js';
import { RuntimeControllerCreationKind, type RuntimeControllerFrame } from '../template/runtime-controller.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { BuiltInTemplateControllerName, frameworkTemplateControllerSemanticsForInstruction } from '../template/template-controller-semantics.js';
import { templateControllerCaseHasExactMatchDomain, templateControllerValuePropertyBinding } from '../template/template-controller-value.js';
import { checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { ContainerLookupKeyKind } from './container-key.js';
import type { DiResolveCallSite } from './resolve-call-recognition.js';
import { containerLookupKeyKindForExpression } from './source-key-expression.js';

type Store = KernelStoreReadView & ProductDetailReadView;
const modules = new Set(['aurelia', '@aurelia/kernel']);

// Join the existing activation sites to the exact declaration of each rendered
// element. A service, nested class or method with the same spelling is not it.
function scopedActivations(typeSystem: TypeSystemProject, framework: SemanticFrameworkSelection, calls: readonly DiResolveCallSite[]) {
  const scopes = new Map<string, 'known' | 'unknown'>();
  const explicit = framework.rules.find(rule => rule.id === 'di-scoped-disposal')?.basis === 'explicit';
  for (const site of calls) {
    if (site.executionContextKind !== 'class-instance-activation' || site.argumentCount !== 1
      || site.keyWrapperKind !== 'newInstanceForScope') continue;
    const owner = typeSystem.forSourceFile(site.sourceNode.getSourceFile().fileName);
    const call = owner.readProgramNode(site.sourceNode);
    if (!call) continue;
    const argument = unwrapExpression(call.arguments[0]!);
    if (!ts.isCallExpression(argument)) continue;
    if (checkerValueImportName(argument.expression, owner.checker, modules) !== 'newInstanceForScope') continue;
    const member = ts.findAncestor(call, ts.isClassElement);
    const activation = member && (ts.isPropertyDeclaration(member) ? member.initializer
      : ts.isConstructorDeclaration(member) ? member.body : null);
    if (!member || !activation || activation.pos > call.pos || activation.end < call.end || !ts.isClassLike(member.parent)) continue;
    const id = JSON.stringify([site.sourceFileAddressHandle, member.parent.getStart(), member.parent.end]);
    const key = containerLookupKeyKindForExpression(owner, site.keyExpression);
    const verified = !argument.arguments.some(ts.isSpreadElement)
      && (key === ContainerLookupKeyKind.Interface || key === ContainerLookupKeyKind.Constructable)
      && (explicit || !serviceProviderContradicted(call, owner.checker, framework, '@aurelia/kernel'));
    if (scopes.get(id) !== 'known') scopes.set(id, verified ? 'known' : 'unknown');
  }
  return scopes;
}

// A plain if normally reuses its branch. Require both a changeable condition
// and an uncached branch, not merely an attribute named "if".
function branchCache(store: Store, instruction: HydrateTemplateControllerInstruction): boolean | null {
  const mode = templateControllerValuePropertyBinding(store, instruction)?.bindingMode;
  if ((mode !== TemplateBindingMode.ToView && mode !== TemplateBindingMode.TwoWay)
    || templateControllerCaseHasExactMatchDomain(store, instruction)) return true;
  let cache: boolean | undefined;
  for (const handle of instruction.bindingInstructionProductHandles) {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (!binding || templateInstructionSemanticTarget(binding) !== 'cache') continue;
    if (cache != null) return null;
    // If.cache treats the empty string as true, unlike a generic boolean attribute.
    if (binding instanceof SetPropertyInstruction) cache = binding.value !== 'false';
    else if (binding instanceof PropertyBindingInstruction) {
      if (binding.bindingMode === TemplateBindingMode.FromView) return null;
      const ast = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
      if (ast?.$kind !== 'PrimitiveLiteral' || typeof ast.value !== 'boolean') return null;
      cache = ast.value;
    } else return null;
  }
  return cache ?? true;
}

/** A disposal policy at an actual factory site, not a prediction that a
 * particular constructor runs or a row disappears. In the published RCs,
 * ordinary removal can skip disposal: do not claim it loses the owner scope. */
export function collectScopedResolverObservations(
  store: Store,
  typeSystem: TypeSystemProject,
  framework: SemanticFrameworkSelection,
  resources: readonly TemplateResourceRuntimeAnalysisEmission[],
  calls: readonly DiResolveCallSite[],
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const scopes = scopedActivations(typeSystem, framework, calls);
  if (!scopes.size) return rows;
  function scope(frame: RuntimeControllerFrame) {
    const span = sourceSpanAddressForAddress(store, frame.viewModel?.declarationSourceAddressHandle ?? null);
    return span && scopes.get(JSON.stringify([span.fileHandle, span.start, span.end]));
  }
  for (const resource of resources) {
    const rule = resource.compilation.compilerWorld.frameworkRules?.find(row => row.id === 'di-scoped-disposal');
    if (!rule || resource.compilation.compiledTemplate.compiledTemplate.state === CompiledTemplateState.Invalid) continue;
    const rendering = resource.runtimeAnalysis.runtimeRendering;
    const owner = scope(rendering.rootController);
    for (const controller of rendering.rootController.readChildren()) {
      if (controller.creationKind !== RuntimeControllerCreationKind.TemplateController || controller.instructionProductHandle == null
        || !runtimeOperationMayBeReached(controller.readBindReachability())) continue;
      const instruction = store.readProductDetail(TemplateProductDetails.Instruction, controller.instructionProductHandle);
      if (!(instruction instanceof HydrateTemplateControllerInstruction)) continue;
      const name = frameworkTemplateControllerSemanticsForInstruction(store, instruction)?.controllerName;
      if (name !== BuiltInTemplateControllerName.Repeat && name !== BuiltInTemplateControllerName.If) continue;
      const repeat = name === BuiltInTemplateControllerName.Repeat;
      if (repeat && !rendering.readScopeEffectsForOwner(instruction.productHandle).some(effect =>
        effect instanceof IteratorBindingScopeEffect && readTemplateExpressionParse(store, effect.iterableExpressionProductHandle)
          ?.result.kind === ExpressionParseResultKind.IteratorSuccess)) continue;
      const cache = repeat ? false : branchCache(store, instruction);
      if (cache) continue;
      const view = rendering.readSyntheticControllerForOwnerInstructionUnderController(instruction.productHandle, controller);
      if (!view) continue;
      const children = view.readChildren().filter(child => child.creationKind === RuntimeControllerCreationKind.CustomElement)
        .map(scope).filter(Boolean);
      if (!owner && !children.length) continue;
      const source = authoredSourceAddressForAnchorHandle(store, instruction.sourceAddressHandle);
      if (!source?.sourceFile || !source.sourceSpan) continue;
      const where = owner && children.length ? 'owner and child' : owner ? 'owner' : 'child';
      const open = rule.state === 'unknown' ? rule.explanation
        : cache == null ? 'Check whether this if actually disables branch caching.'
        : owner === 'unknown' || children.includes('unknown') ? 'Check the scoped DI import and key.' : null;
      rows.push({
        rule: rule.id, filePath: sourceFileAddressHostPath(typeSystem.project.workspaceRootDir, source.sourceFile),
        start: source.sourceSpan.start, end: source.sourceSpan.end, state: open ? 'unknown' : 'known',
        value: open ? 'unknown' : [name, where, rule.state].join(':'),
        message: 'newInstanceForScope in ' + where + '. ' + (open ?? (rule.state === 'enabled'
          ? (repeat ? 'An uncached removed row' : 'An uncached branch') + ' releases child-scoped registrations on disposal, not the owner’s.'
          : (repeat ? 'Row removal' : 'An uncached branch swap') + ' can skip child disposal. Explicit view disposal also clears borrowed registrations.')),
      });
    }
  }
  return rows;
}
