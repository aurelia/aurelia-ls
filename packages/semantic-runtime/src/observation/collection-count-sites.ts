import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import {
  RuntimeBindingExpressionAccessContextKind, type RuntimeBindingExpressionAccessResolution,
} from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import {
  RuntimeExpressionAccessForm, RuntimeExpressionAccessOrigin, RuntimeExpressionAccessPhase, RuntimeExpressionAccessRole,
  RuntimeExpressionAccessTargetResolution, RuntimeExpressionAccessTracking, RuntimeExpressionExecutionQualifierKind,
} from '../runtime-expression/runtime-expression-access-use.js';
import { RuntimeOperationRealization, runtimeOperationMayBeReached } from '../runtime-expression/runtime-operation.js';
import { HydrateTemplateControllerInstruction, TemplateBindingMode } from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { RuntimeControllerCreationKind, type RuntimeControllerFrame } from '../template/runtime-controller.js';
import { ResourceLocalBindings } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { BuiltInTemplateControllerName, frameworkTemplateControllerSemanticsForInstruction } from '../template/template-controller-semantics.js';
import { templateControllerCaseHasExactMatchDomain, templateControllerValuePropertyBinding } from '../template/template-controller-value.js';
import { readCheckerTypeShapeByProductHandle } from '../type-system/checker-type-shape-access.js';
import { countCollection } from './collection-count.js';
import { ComputedObservationDependencyMode } from './computed-observation.js';
import { ComputedObserverSourceTriggerKind, type ComputedObserverSourceProjectResult } from './computed-observer-source.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';

type Store = KernelStoreReadView & ProductDetailReadView;
type ReceiverIndex = Map<ExpressionAstNode, RuntimeBindingExpressionAccessResolution>;

// The declaration of Array.length is shared by unrelated arrays. Compare
// the complete path from the binding context, not the terminal symbol.
function receiverPath(index: ReceiverIndex, node: ExpressionAstNode): readonly IdentityHandle[] | null {
  const path: IdentityHandle[] = [];
  while (node.$kind === 'AccessScope' || node.$kind === 'AccessMember') {
    const identity = index.get(node)?.targetLinks[0]?.targetIdentityHandle;
    if (identity == null) return null;
    path.push(identity);
    if (node.$kind === 'AccessScope') return path;
    node = node.object;
  }
  return null;
}

// An accessor can mediate the subscription. Admit only an exact, unguarded
// proxy read of this.field.length/size. Two independent reads, explicit
// dependencies, method results and mapped collections are not that proof.
function getterCount(store: Store, computed: ComputedObserverSourceProjectResult, identity: IdentityHandle) {
  const getter = computed.readComputedObserverForMember(identity);
  if (!getter || getter.triggerKind !== ComputedObserverSourceTriggerKind.AccessorDescriptor
    || getter.dependencyMode !== ComputedObservationDependencyMode.ProxyAutoTrack
    || getter.observedDependencies.length !== 2) return null;
  const [field, count] = getter.observedDependencies.map(d => d.occurrence);
  if (!field || !count || field.sourceRootName !== 'this' || field.spanStart == null
    || field.spanStart !== count.spanStart || field.spanEnd == null || count.memberNameSpanStart == null
    || field.spanEnd >= count.memberNameSpanStart || !count.memberName) return null;
  const target = (occurrence: typeof field) => {
    if (occurrence.dependencyKind !== RuntimeObservedDependencyKind.ProxyPropertyRead) return null;
    const use = getter.accessUses.find(u => u.productHandle === occurrence.accessUseProductHandle);
    return use?.accessForm === RuntimeExpressionAccessForm.Member && use.role === RuntimeExpressionAccessRole.Read
      && use.origin === RuntimeExpressionAccessOrigin.Authored && !use.executionQualifiers.length
      && use.targetResolution === RuntimeExpressionAccessTargetResolution.Exact ? use.targetLinks[0] : null;
  };
  const receiver = target(field)?.targetIdentityHandle;
  const carrier = readCheckerTypeShapeByProductHandle(store, target(count)?.authorityProductHandle)?.carrier;
  const collection = carrier && countCollection(carrier.type, carrier.checker, count.memberName);
  return receiver && collection ? { path: [receiver], collection, property: count.memberName } : null;
}

// A controller's condition belongs to its parent, not the view it creates.
// Only cross the synthetic boundary of a real, re-evaluable Aurelia if.
function conditionalOwner(store: Store, frame: RuntimeControllerFrame): RuntimeControllerFrame | null {
  const parent = frame.parent;
  if (frame.creationKind !== RuntimeControllerCreationKind.SyntheticView || parent?.instructionProductHandle == null
    || parent.instructionProductHandle !== frame.syntheticOwnerInstructionProductHandle) return null;
  const instruction = store.readProductDetail(TemplateProductDetails.Instruction, parent.instructionProductHandle);
  if (!(instruction instanceof HydrateTemplateControllerInstruction)
    || frameworkTemplateControllerSemanticsForInstruction(store, instruction)?.controllerName !== BuiltInTemplateControllerName.If
    || templateControllerCaseHasExactMatchDomain(store, instruction)) return null;
  const mode = templateControllerValuePropertyBinding(store, instruction)?.bindingMode;
  return mode === TemplateBindingMode.ToView || mode === TemplateBindingMode.TwoWay ? parent.parent : null;
}

/** A policy difference, not a prediction of which listener will be the last.
 * Open outer lifecycle reach still allows a conditional review. Blocked
 * operations, one-time reads and untyped collection lookalikes do not. */
export function collectCountSites(
  store: Store,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
  computed: ComputedObserverSourceProjectResult,
): SemanticFrameworkObservation[] {
  const rule = resource.compilation.compilerWorld.frameworkRules?.find(r => r.id === 'collection-count-resubscribe');
  if (!rule) return [];
  const local = new ResourceLocalBindings(store, resource);
  const resolutions = local.accessResolutions();
  const getters = computed.computedObservers.length > 0;
  if (!resolutions.some(({ occurrence: { expression }, targetLinks }) =>
    (expression.$kind === 'AccessMember' && (expression.name.name === 'length' || expression.name.name === 'size'))
    || (getters && expression.$kind === 'AccessScope' && targetLinks[0]?.targetIdentityHandle != null
      && computed.readComputedObserverForMember(targetLinks[0].targetIdentityHandle) != null))) return [];
  const uses = local.accessUses().filter(use => use.origin === RuntimeExpressionAccessOrigin.Authored
    && (use.accessForm === RuntimeExpressionAccessForm.Member || (getters && use.accessForm === RuntimeExpressionAccessForm.Scope))
    && use.role === RuntimeExpressionAccessRole.Read
    && use.phase === RuntimeExpressionAccessPhase.SourceEvaluation && use.tracking === RuntimeExpressionAccessTracking.Connectable
    && use.realization === RuntimeOperationRealization.Direct && runtimeOperationMayBeReached(use.reachability)
    && !use.lexicalLocal && use.targetResolution === RuntimeExpressionAccessTargetResolution.Exact);
  if (!uses.length) return [];
  const owners = new Map<ProductHandle, RuntimeControllerFrame>();
  for (const controller of resource.runtimeAnalysis.runtimeRendering.readControllers()) {
    for (const binding of controller.readBindingProductHandles() ?? []) owners.set(binding, controller);
  }
  const byDetail = new Map(resolutions.map(row => [row.detailHandle, row]));
  const receivers = new Map<ProductHandle, ReceiverIndex>();
  for (const row of resolutions) {
    if (row.contextKind !== RuntimeBindingExpressionAccessContextKind.SourceValue
      || row.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact) continue;
    let index = receivers.get(row.bindingProductHandle);
    if (!index) {
      index = new Map<ExpressionAstNode, RuntimeBindingExpressionAccessResolution>();
      receivers.set(row.bindingProductHandle, index);
    }
    index.set(row.occurrence.expression, row);
  }

  const persistent = new Set<string>();
  const sites: { key: string; row: SemanticFrameworkObservation }[] = [];
  for (const use of uses) {
    if (use.resolutionHandle == null) continue;
    const resolution = byDetail.get(use.resolutionHandle);
    const expression = resolution?.occurrence.expression;
    const frame = owners.get(use.ownerProductHandle);
    if (!frame || !resolution || resolution.contextKind !== RuntimeBindingExpressionAccessContextKind.SourceValue) continue;
    let path: readonly IdentityHandle[], property: string, subject: string;
    if (expression?.$kind === 'AccessMember') {
      property = expression.name.name;
      if (property !== 'length' && property !== 'size') continue;
      const carrier = readCheckerTypeShapeByProductHandle(store, use.targetLinks[0]?.authorityProductHandle)?.carrier;
      const collection = carrier && countCollection(carrier.type, carrier.checker, property);
      const index = receivers.get(use.ownerProductHandle);
      const ids = index && receiverPath(index, expression.object);
      if (!collection || !ids) continue;
      path = ids;
      subject = collection + '.' + property;
    } else if (expression?.$kind === 'AccessScope') {
      const identity = use.targetLinks[0]?.targetIdentityHandle;
      const count = identity && getterCount(store, computed, identity);
      if (!count) continue;
      path = count.path;
      property = count.property;
      subject = 'Getter observing ' + count.collection + '.' + property;
    } else continue;
    const branch = use.executionQualifiers.some(q => q.kind === RuntimeExpressionExecutionQualifierKind.ConditionalTrueArm
      || q.kind === RuntimeExpressionExecutionQualifierKind.ConditionalFalseArm
      || q.kind === RuntimeExpressionExecutionQualifierKind.ShortCircuitRightHandSide);
    const parent = conditionalOwner(store, frame);
    const key = JSON.stringify([(parent ?? frame).productHandle, property, path]);
    if (!branch && !parent) {
      if (use.executionQualifiers.every(q => q.kind === RuntimeExpressionExecutionQualifierKind.RuntimeReceiverGuard)) {
        persistent.add(key);
      }
      continue;
    }
    const source = authoredSourceAddressForAnchorHandle(store, resolution.occurrence.sourceAddressHandle);
    if (!source?.sourceFile || !source.sourceSpan) continue;
    const { start, end } = source.sourceSpan;
    const changed = rule.state === 'enabled';
    sites.push({ key, row: {
      rule: rule.id, filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end,
      state: rule.state === 'unknown' ? 'unknown' : 'known', value: rule.state,
      message: rule.state === 'unknown' ? rule.explanation
        : changed ? subject + ': if this is the last listener, a mutation while unobserved can leave the display stale on the first change back.'
          : subject + ': the observer stays subscribed after the last listener leaves and sees intervening mutations.',
    } });
  }
  return sites.filter(site => !persistent.has(site.key)).map(site => site.row);
}
