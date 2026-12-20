import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { HotDetailReadView } from '../kernel/hot-details.js';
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
import { isRuntimeArrayInstanceType } from '../type-system/checker-collection-types.js';
import { literalPropertyKeyForExpression } from '../type-system/expression-access-target.js';
import { readCheckerTypeShapeByProductHandle } from '../type-system/checker-type-shape-access.js';
import { countCollection } from './collection-count.js';
import { ComputedObservationDependencyMode } from './computed-observation.js';
import { ComputedObserverSourceTriggerKind, type ComputedObserverSource, type ComputedObserverSourceProjectResult } from './computed-observer-source.js';
import { proxyGetterSites } from './proxy-getter-sites.js';
import { observeRule } from './release-observation.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';

type Store = KernelStoreReadView & ProductDetailReadView & HotDetailReadView;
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
function getterCount(store: Store, getter: ComputedObserverSource) {
  if (getter.triggerKind !== ComputedObserverSourceTriggerKind.AccessorDescriptor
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

// The runtime treats canonical integer keys as indices. A dynamic key
// or a structural numeric index signature alone does not establish one.
function collectionProperty(expression: ExpressionAstNode): string | null {
  const name = expression.$kind === 'AccessMember' ? expression.name.name
    : expression.$kind === 'AccessKeyed' ? literalPropertyKeyForExpression(expression.key) : null;
  if (name === 'length' || name === 'size') return name;
  return name != null && /^(?:0|[1-9][0-9]*)$/u.test(name) && Number(name) <= 0x7fffffff ? name : null;
}

/** Separate assignment through astAssign from tracked reads. A conditional
 * read may lose its last listener. A write need not be conditional, but
 * its effect still depends on the array length when the assignment runs. */
export function collectCollectionSites(
  store: Store,
  resource: TemplateResourceRuntimeAnalysisEmission,
  workspaceRootDir: string,
  computed: ComputedObserverSourceProjectResult,
): SemanticFrameworkObservation[] {
  const rules = resource.compilation.compilerWorld.frameworkRules;
  const countRule = rules?.find(r => r.id === 'collection-count-resubscribe');
  const indexRule = rules?.find(r => r.id === 'array-index-resubscribe');
  const writeRule = rules?.find(r => r.id === 'array-assignment-growth');
  const local = new ResourceLocalBindings(store, resource);
  const resolutions = local.accessResolutions();
  const getters = computed.computedObservers.length > 0;
  if (!resolutions.some(({ occurrence: { expression }, targetLinks }) =>
    collectionProperty(expression) != null
    || (getters && expression.$kind === 'AccessScope' && targetLinks[0]?.targetIdentityHandle != null
      && computed.readComputedObserverForMember(targetLinks[0].targetIdentityHandle) != null))) return [];
  const uses = local.accessUses().filter(use => use.origin === RuntimeExpressionAccessOrigin.Authored
    && (use.accessForm === RuntimeExpressionAccessForm.Member || use.accessForm === RuntimeExpressionAccessForm.Keyed
      || (getters && use.accessForm === RuntimeExpressionAccessForm.Scope))
    && (use.role === RuntimeExpressionAccessRole.WriteTarget || use.role === RuntimeExpressionAccessRole.ReadWriteTarget
      || (use.role === RuntimeExpressionAccessRole.Read && use.phase === RuntimeExpressionAccessPhase.SourceEvaluation
        && use.tracking === RuntimeExpressionAccessTracking.Connectable))
    && use.realization === RuntimeOperationRealization.Direct && runtimeOperationMayBeReached(use.reachability)
    && !use.lexicalLocal && (use.targetResolution === RuntimeExpressionAccessTargetResolution.Exact
      || use.targetResolution === RuntimeExpressionAccessTargetResolution.IndexSignature));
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
  const projected = new Set<IdentityHandle>();
  const sites: { key: string | null; row: SemanticFrameworkObservation }[] = [];
  for (const use of uses) {
    if (use.resolutionHandle == null) continue;
    const resolution = byDetail.get(use.resolutionHandle);
    const expression = resolution?.occurrence.expression;
    const frame = owners.get(use.ownerProductHandle);
    if (!frame || !resolution || (resolution.contextKind !== RuntimeBindingExpressionAccessContextKind.SourceValue
      && resolution.contextKind !== RuntimeBindingExpressionAccessContextKind.SourceAssignment)) continue;
    const source = authoredSourceAddressForAnchorHandle(store, resolution.occurrence.sourceAddressHandle);
    if (!source?.sourceFile || !source.sourceSpan) continue;
    const { start, end } = source.sourceSpan;
    const site = { filePath: sourceFileAddressHostPath(workspaceRootDir, source.sourceFile), start, end };
    let path: readonly IdentityHandle[], property: string, subject: string;
    if (expression?.$kind === 'AccessMember' || expression?.$kind === 'AccessKeyed') {
      const key = collectionProperty(expression);
      if (key == null) continue;
      const carrier = readCheckerTypeShapeByProductHandle(store, use.targetLinks[0]?.authorityProductHandle)?.carrier;
      if (!carrier) continue;
      const count = key === 'length' || key === 'size';
      const collection = count ? countCollection(carrier.type, carrier.checker, key)
        : isRuntimeArrayInstanceType(carrier.checker, carrier.type) ? 'Array' : null;
      if (!collection) continue;
      if (use.role !== RuntimeExpressionAccessRole.Read) {
        // Even splice writes slot zero correctly when the array is empty.
        if (collection !== 'Array' || key === '0' || !writeRule) continue;
        sites.push({ key: null, row: key === 'length'
          ? observeRule(site, writeRule,
            'Assigning a larger length through Aurelia does not extend the array.',
            'Assigning a larger length through Aurelia adds undefined entries.')
          : observeRule(site, writeRule,
            'Writing past the end through Aurelia appends the value instead of filling the gap.',
            'Writing past the end through Aurelia fills the gap with undefined and writes the requested index.'),
        });
        continue;
      }
      const index = receivers.get(use.ownerProductHandle);
      const ids = index && receiverPath(index, expression.object);
      if (!ids) continue;
      path = ids;
      property = key;
      subject = count ? collection + '.' + property : 'Array index ' + property;
    } else if (expression?.$kind === 'AccessScope' && use.role === RuntimeExpressionAccessRole.Read) {
      const identity = use.targetLinks[0]?.targetIdentityHandle;
      const member = use.targetLinks[0]?.targetTypeMemberHandle;
      if (!identity) continue;
      const getter = computed.readComputedObserverForMember(identity);
      if (!getter) continue;
      if (member && !projected.has(identity)) {
        projected.add(identity);
        for (const row of proxyGetterSites(store, workspaceRootDir, rules, getter, member)) sites.push({ key: null, row });
      }
      const count = getterCount(store, getter);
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
    const indexed = property !== 'length' && property !== 'size';
    const rule = indexed ? indexRule : countRule;
    if (!rule) continue;
    sites.push({ key, row: indexed
      ? observeRule(site, rule,
        subject + ': after the last listener leaves, a restored item can be missed. The screen may show one item while an edit changes another.',
        subject + ': the first listener refreshes the comparison value on subscription. A second listener during a batch can still see an interim item.')
      : observeRule(site, rule,
        subject + ': after the last listener leaves and returns, the next change compares against the current count.',
        subject + ': if this is the last listener, a mutation while unobserved can leave the display stale on the first change back.'),
    });
  }
  return sites.filter(site => site.key == null || !persistent.has(site.key)).map(site => site.row);
}
