import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import { runtimeAssignmentTargetAstForExpression, runtimeAssignmentValueConverterChainForExpression } from '../expression/runtime-assignment.js';
import { SourceSpanRole } from '../kernel/address.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { ObservationProductDetails } from '../observation/product-details.js';
import { checkedElementValueSource } from '../observation/binding-value-channel-draft-support.js';
import {
  type RuntimeBindingDataFlow, type RuntimeBindingValueChannel,
  RuntimeBindingDataFlowDirection as Direction, RuntimeBindingDataFlowSourceAssignmentKind as Assignment,
  RuntimeBindingValueChannelAuthority as Authority, RuntimeBindingValueChannelKind as Channel,
  RuntimeBindingPrimitiveValueKind as Primitive,
  RuntimeBindingDataFlowSourceAssignmentReasonKind as AssignmentReason,
} from '../observation/runtime-binding-observation.js';
import { RuntimeOperationReachability } from '../runtime-expression/runtime-operation.js';
import { bindingExpressionAstForProduct } from '../template/expression-parse-product.js';
import { readVisibleTemplateResourceDefinition } from '../template/compiler-resource-lookup.js';
import { HtmlAttribute, HtmlElement, HtmlNamespaceKind } from '../template/html-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { PropertyBinding, InterpolationBinding, RuntimeBindingTargetAccessStrategy as Strategy, RuntimeBindingTargetKind } from '../template/runtime-binding.js';
import { ResourceLocalBindings } from '../template/runtime-resource-ownership.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { isRuntimeArrayInstanceType, namedTypeSymbolName } from '../type-system/checker-collection-types.js';
import { readCheckerTypeShape } from '../type-system/checker-type-shape-access.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { checkerTypeShapeHasUnresolvedBase } from '../type-system/checker-related-types.js';
import { RuntimeValueConverterWritebackStageState } from '../type-system/value-converter-writeback.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import type { SemanticFormWrite } from './contracts.js';
import { describeAddress, semanticExactSourceReference, sourceReferenceForProjectTsNode, type SemanticSourceReference } from './source-reference.js';

type Write = SemanticFormWrite;
type Facts = Omit<Write, 'summary' | 'detail'>;

function inside(source: SemanticSourceReference | null, offset: number): boolean {
  return source?.start != null && source.end != null && source.start <= offset && offset < source.end;
}

function directPath(expression: ExpressionAstNode): boolean {
  let node = expression;
  while (node.$kind === 'AccessMember') node = node.object;
  return node.$kind === 'AccessScope' || node.$kind === 'AccessThis';
}

/** Join the actual rendered binding to the authored attribute. No proximity,
 * cursor-row pagination, or reverse lookup by view-model property name. */
export function formWriteAtCursor(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, resource: TemplateResourceRuntimeAnalysisEmission,
  attribute: ProductHandle, offset: number,
): Write | undefined {
  const attr = store.readProductDetail(TemplateProductDetails.HtmlAttribute, attribute);
  if (!attr) return;
  const bindingSource = semanticExactSourceReference(describeAddress(store, attr.nameAddressHandle));
  if (!bindingSource?.path) return;
  const rendering = resource.runtimeAnalysis.runtimeRendering;
  const local = new ResourceLocalBindings(store, resource);
  const flows = local.dataFlows();
  const hits = flows.filter(flow => {
    const binding = flow.binding.productHandle && rendering.readBinding(flow.binding.productHandle);
    return binding instanceof PropertyBinding && binding.attribute?.productHandle === attribute
      && flow.targetAccess?.targetKind === RuntimeBindingTargetKind.Node;
  });
  const flow = hits.length === 1 ? hits[0] : null;
  if (!flow?.targetAccess?.productHandle || !flow.valueChannel?.productHandle || !flow.binding.productHandle) return;
  const target = store.readProductDetail(TemplateProductDetails.RuntimeBindingTargetAccess, flow.targetAccess.productHandle);
  const channel = store.readProductDetail(ObservationProductDetails.RuntimeBindingValueChannel, flow.valueChannel.productHandle);
  const node = target?.targetNode?.productHandle && store.readProductDetail(TemplateProductDetails.HtmlNode, target.targetNode.productHandle);
  if (!channel || !target || !(node instanceof HtmlElement) || node.namespace !== HtmlNamespaceKind.Html) return;
  const attrs = node.attributes.flatMap(a => a.productHandle
    ? store.readProductDetail(TemplateProductDetails.HtmlAttribute, a.productHandle) ?? [] : []);
  const attrNamed = (name: string) => attrs.find(a => a.rawName.toLowerCase() === name);
  if (attrNamed('is')) return;
  const tag = node.tagName.toLowerCase();
  const checked = tag === 'input' && target.targetProperty === 'checked' && target.strategy === Strategy.CheckedObserver;
  if (rendering.bindings.some(b => (b instanceof PropertyBinding || b instanceof InterpolationBinding)
    && b.node.productHandle === node.productHandle && (b.target === 'type' || (b.target === target.targetProperty
      && b.productHandle !== flow.binding.productHandle)))) return;
  const type = attrNamed('type')?.value.toLowerCase();
  let control: Write['control'];
  if (checked && (type === 'checkbox' || type === 'radio')) control = type;
  else if (tag === 'select' && target.targetProperty === 'value' && target.strategy === Strategy.SelectValueObserver) control = tag;
  else if ((tag === 'input' || tag === 'textarea') && (target.targetProperty === 'value' || target.targetProperty === 'valueAsNumber')
    && target.strategy === Strategy.ValueAttributeObserver) control = tag;
  else return;

  const ast = bindingExpressionAstForProduct(store, flow.expressionProductHandle);
  if (!ast) return;
  const receiver = runtimeAssignmentTargetAstForExpression(ast);
  if ((receiver.$kind !== 'AccessScope' && receiver.$kind !== 'AccessMember') || !directPath(receiver)) return;
  const accesses = local.accessResolutions().filter(r =>
    r.bindingProductHandle === flow.binding.productHandle && r.occurrence.expression === receiver);
  const access = accesses[0];
  const token = semanticExactSourceReference(describeAddress(store, access?.nameSourceAddressHandle ?? null));
  const expressionSource = attr.rawValue !== '' && token?.role !== SourceSpanRole.SyntheticAnchor ? token : null;
  if (!inside(bindingSource, offset) && !inside(expressionSource, offset)) return;
  const link = access?.targetLinks.length === 1 ? access.targetLinks[0] : null;
  const exact = link && accesses.every(r => r.targetLinks.length === 1
    && r.targetLinks[0]?.declarationSourceAddressHandle === link.declarationSourceAddressHandle);
  const member = exact && link.targetTypeMemberHandle
    ? store.readHotDetail(TypeSystemHotDetails.TypeMember, link.targetTypeMemberHandle) : null;
  const declarations = member?.carrier?.declarations ?? [];
  const setter = declarations.find(ts.isSetAccessorDeclaration);
  const getter = declarations.find(ts.isGetAccessorDeclaration);
  const getterSource = getter && sourceReferenceForProjectTsNode(emission.project, getter.name);
  const setterSource = setter && sourceReferenceForProjectTsNode(emission.project, setter.name);
  const declarationSource = setterSource ?? (exact ? semanticExactSourceReference(describeAddress(store, link.declarationSourceAddressHandle)) : null);
  const chain = runtimeAssignmentValueConverterChainForExpression(ast);
  const converters = chain.map(c => c.name.name).reverse();
  const direction = flow.direction === Direction.SourceRead ? 'open' : flow.direction;
  const companion = (name: string) => flows.find(row => {
    if (row.targetAccess?.targetKind !== RuntimeBindingTargetKind.Node || row.targetAccess.targetProperty !== name) return false;
    const binding = row.binding.productHandle && rendering.readBinding(row.binding.productHandle);
    return binding instanceof PropertyBinding && binding.node.productHandle === node.productHandle;
  });
  const matcher = companion('matcher');
  const matcherType = matcher && readCheckerTypeShape(store, matcher.sourceType)?.carrier?.type;
  const matcherKind = !channel.usesCustomMatcher ? 'default'
    : matcher && matcher.direction !== Direction.TargetToSource && matcherType?.getCallSignatures().length
      && matcher.sourceToTargetAssignable === true ? 'custom' : 'unknown';
  const supplier = (binding: PropertyBinding | InterpolationBinding | HtmlAttribute | null | undefined) => {
    if (binding instanceof HtmlAttribute) return {source: semanticExactSourceReference(describeAddress(store, binding.valueAddressHandle))};
    if (!binding?.attribute?.productHandle) return;
    const input = store.readProductDetail(TemplateProductDetails.HtmlAttribute, binding.attribute.productHandle);
    if (!input?.rawValue) return;
    const source = semanticExactSourceReference(describeAddress(store, input.valueAddressHandle));
    const value = binding instanceof PropertyBinding && bindingExpressionAstForProduct(store, binding.expressionProductHandle);
    const row = flows.find(f => f.binding.productHandle === binding.productHandle);
    if (source && value && (value.$kind === 'AccessScope' || value.$kind === 'AccessMember')
      && directPath(value) && row?.sourceName && row.sourceType && row.sourceTypeOpenReason == null && !row.openReason
      && value.span.start === source.start && value.span.end === source.end) return {source, name:row.sourceName};
    return {source};
  };
  const projected = writeEffect(store, flow, channel);
  const effect = matcherKind === 'unknown' && projected !== 'none' ? 'unknown' : projected;
  const compares = effect !== 'none' && (control === 'radio' || control === 'select'
    || control === 'checkbox' && channel.channelKind !== Channel.CheckedBoolean);
  const item = effect !== 'none' && (control === 'radio' || control === 'checkbox' && channel.channelKind !== Channel.CheckedBoolean);
  const selected = item && checked
    ? checkedElementValueSource(node, attrs, rendering, resource.runtimeAnalysis.expressionResourcePlan) : null;
  const option = channel.soleOptionBinding?.binding.productHandle;
  const optionBinding = option && rendering.readBinding(option);
  const supplied = supplier(control === 'select' && effect !== 'none' && optionBinding instanceof PropertyBinding
    ? optionBinding : selected);
  const matcherBinding = matcher?.binding.productHandle && rendering.readBinding(matcher.binding.productHandle);
  const comparison = compares && matcherBinding instanceof PropertyBinding ? supplier(matcherBinding) : null;
  const applications = resource.runtimeAnalysis.expressionResourcePlan.converterEntries.filter(entry =>
    entry.binding.productHandle === flow.binding.productHandle && entry.expressionProductHandle === flow.expressionProductHandle);
  const converter = chain.length === 1 && applications.length === 1 && applications[0]!.expression === chain[0]
    ? readVisibleTemplateResourceDefinition(store, applications[0]!.resource) : null;
  const converterSource = semanticExactSourceReference(describeAddress(store, converter?.target.addressHandle ?? null));
  const converterShape = readCheckerTypeShape(store, converter?.target.targetType);
  const converterType = converterShape?.carrier;
  const method = converterType && checkerPropertySymbol(converterType.checker, converterType.type, 'fromView');
  const declaration = method?.declarations?.find(d => ts.isMethodDeclaration(d) && !!d.body);
  const fromViewSource = effect === 'assignment' && converterSource && declaration && ts.isMethodDeclaration(declaration)
    ? sourceReferenceForProjectTsNode(emission.project, declaration.name) : null;
  const stage = flow.valueConverterWritebackStages.length === 1 ? flow.valueConverterWritebackStages[0] : null;
  // An equal input/output type does not imply a missing method. A generic
  // identity method also preserves it. Only trust pass-through on a closed
  // class, with the actual projector stage and no corresponding member.
  const absent = !method && converterSource && converterType?.type.isClass()
    && !checkerTypeShapeHasUnresolvedBase(converterShape)
    && stage?.projectionState === RuntimeValueConverterWritebackStageState.Type
    && stage.inputType?.productHandle != null && stage.inputType.productHandle === stage.outputType?.productHandle
    && converterType.type.symbol?.declarations?.some(d => ts.isClassDeclaration(d) && !d.getSourceFile().isDeclarationFile
      && !d.members.some(m => ts.isConstructorDeclaration(m) || (m.name && ts.isComputedPropertyName(m.name))));
  const fromView = !converters.length ? null : effect === 'unknown' ? 'unknown' : effect !== 'assignment' ? 'bypassed'
    : fromViewSource ? 'present' : absent ? 'absent' : 'unknown';
  const destination = effect === 'assignment' && exact ? flow.sourceAssignmentTargetType?.display : null;
  const write = effect === 'assignment' ? flow.targetToSourceValueType : null;
  const preservesInput = flow.valueConverterWritebackStages.every(s =>
    s.projectionState === RuntimeValueConverterWritebackStageState.Type && s.inputType?.productHandle != null
    && s.inputType.productHandle === s.outputType?.productHandle);
  const facts: Facts = {
    control, direction, effect,
    setter: effect === 'unknown' ? 'unknown' : effect === 'assignment' ? 'possible' : 'bypassed',
    matcher: compares ? matcherKind : 'unused',
    sourceName: flow.sourceName, sourceType: flow.sourceType?.display ?? null,
    valueType: effect === 'unknown' || effect === 'none' ? null : channel.runtimeValueType?.display ?? null,
    converters, bindingSource, expressionSource, declarationSource,
    valueSource: item ? supplied?.source ?? null
      : control === 'select' && effect !== 'none' ? describeAddress(store, channel.soleOptionBinding?.expressionSourceAddressHandle ?? null) : null,
    matcherSource: comparison?.source ?? null,
    ...(supplied?.name ? {valueName:supplied.name} : {}),
    ...(comparison?.name ? {matcherName:comparison.name} : {}),
    ...(getterSource ? {getterSource} : {}),
    ...(setterSource ? {setterSource} : {}),
    ...(converterSource ? {converterSource} : {}),
    ...(fromViewSource ? {fromViewSource} : {}),
    ...(fromView ? {fromView} : {}),
    ...(effect === 'assignment' && flow.sourceAssignmentReasonKinds.includes(AssignmentReason.TargetToSourceTypeMismatch)
      ? {mismatch:true} : {}),
    ...(destination ? {destinationType:destination} : {}),
    ...(write?.display ? {writeType:write.display} : {}),
    ...(write && isText(store, write, preservesInput ? channel : null) ? {textWrite:true} : {}),
    ...(write && isText(store, channel.runtimeValueType, channel) ? {controlText:true} : {}),
  };
  return explain(facts, flow, !!getter, !!setter, !!matcher,
    selected instanceof PropertyBinding && selected.target === 'model');
}

function isText(store: KernelStore, value: RuntimeBindingDataFlow['targetToSourceValueType'], channel: RuntimeBindingValueChannel | null): boolean {
  const type = readCheckerTypeShape(store, value)?.carrier?.type;
  if (type) return (type.isUnion() ? type.types : [type]).every(t => (t.flags & ts.TypeFlags.StringLike) !== 0);
  // A synthetic, all-string literal domain has no hot checker type.
  // Static literals can be just one subset of a mixed domain, so never
  // let them override a checker-backed union or a converter result.
  return channel != null && channel.primitiveValueDomain.length > 0
    && channel.primitiveValueDomain.every(value => value.kind === Primitive.String);
}

function writeEffect(
  store: KernelStore, flow: RuntimeBindingDataFlow, channel: RuntimeBindingValueChannel,
): Write['effect'] {
  if (flow.sourceEvaluationReachability !== RuntimeOperationReachability.Reached || flow.frameworkErrorCode) return 'unknown';
  if (flow.direction === Direction.SourceToTarget) return 'none';
  if (flow.direction !== Direction.TargetToSource && flow.direction !== Direction.TwoWay) return 'unknown';
  if (channel.authority === Authority.Open) return 'unknown';
  switch (channel.channelKind) {
    case Channel.CheckedCollectionMembership: {
      const owner = readCheckerTypeShape(store, flow.sourceType)?.carrier;
      if (!owner) return 'unknown';
      if (isRuntimeArrayInstanceType(owner.checker, owner.type)) return 'array-membership';
      const parts = owner.type.isUnion() ? owner.type.types : [owner.type];
      return parts.every(part => namedTypeSymbolName(part) === 'Set') ? 'set-membership' : 'unknown';
    }
    case Channel.CheckedMapKeyedBoolean: return 'map-entry';
    case Channel.SelectMultipleOptionValues: return 'array-selection';
    case Channel.CheckedBoolean:
    case Channel.CheckedRadioValue:
    case Channel.SelectSingleOptionValue:
    case Channel.ValueAttributeObserverProperty:
      return flow.sourceAssignmentKind === Assignment.RuntimeAssignable
        || flow.sourceAssignmentKind === Assignment.RuntimeAssignableWithTypeScriptStrictness ? 'assignment' : 'unknown';
    default: return 'unknown';
  }
}

function explain(facts: Facts, flow: RuntimeBindingDataFlow, getter: boolean, setter: boolean, hasMatcher: boolean, model: boolean): Write {
  const name = facts.sourceName ? `'${facts.sourceName}'` : 'the bound property';
  const converted = facts.converters.length > 0;
  const reverseOnly = flow.direction === Direction.TargetToSource;
  const parts: string[] = [];
  let summary: string;
  switch (facts.effect) {
    case 'none':
      summary = `Reads ${name}. Changes to this control don't write back through this binding.`;
      break;
    case 'unknown':
      if (facts.matcher === 'unknown') {
        summary = `Cannot verify how this control matches values for ${name}.`;
      } else if (reverseOnly && flow.valueChannel?.channelKind === Channel.SelectMultipleOptionValues) {
        summary = `This binding doesn't send ${name} to the select. Don't rely on it to update the array.`;
        parts.push('It can write undefined at startup. Without an existing array the select cannot synchronize membership.');
      } else if (flow.valueChannel?.channelKind === Channel.CheckedDynamicModelValue) {
        summary = 'The current value determines whether checking updates a collection or assigns a boolean.';
      } else {
        summary = `Cannot determine how this binding writes back to ${name}.`;
      }
      break;
    case 'array-membership':
    case 'set-membership':
    case 'array-selection':
    case 'map-entry': {
      const kind = facts.effect === 'set-membership' ? 'set' : facts.effect === 'map-entry' ? 'map' : 'array';
      const holder = converted ? `the ${kind} after '${facts.converters.at(-1)!}'`
        : getter ? `the ${kind} returned by ${name}` : `the ${kind} in ${name}`;
      summary = `Changes ${holder} in place. ${setter ? `Skips the setter for ${name}.` : `It doesn't reassign ${name}.`}`;
      if (converted) parts.push(`This may be a copy of ${name}. This change bypasses fromView.`);
      else if (getter) parts.push('If the getter returns a copy, the stored collection may not change.');
      if (facts.effect === 'array-selection') {
        parts.push('Adds missing selections and removes items with no selected match. A matching item can keep its identity.');
      } else if (facts.effect === 'map-entry') {
        parts.push('Sets the matching key to true or false. Without a match the key may be undefined.');
      } else {
        parts.push(`Checking adds the ${model ? 'model' : 'value'} if none matches. Unchecking removes the first match.`);
      }
      if (facts.matcher === 'custom') parts.push('Check what the matcher treats as equal.');
      if (facts.matcher === 'default') parts.push('Objects match by identity.');
      break;
    }
    case 'assignment': {
      const supplied = facts.control === 'checkbox' ? 'true or false'
        : facts.control === 'radio' ? model ? 'its model' : 'its value'
        : facts.control === 'select' ? 'the selected option value'
        : flow.targetAccess?.targetProperty === 'valueAsNumber' ? 'a number' : 'text';
      const input = facts.controlText && facts.control !== 'radio' ? 'text' : supplied;
      const through = facts.fromView === 'present' ? ` through '${facts.converters[0]!}.fromView'` : '';
      summary = facts.fromView === 'unknown'
        ? `Check how the converter chain writes back to ${name}.`
        : facts.control === 'radio'
          ? `Selecting this radio writes ${input}${through} to ${name}.`
          : `Writes ${input}${through} to ${name}.`;
      if (facts.fromView === 'absent') {
        summary = `'${facts.converters[0]!}' has no fromView. ${summary}`;
      }
      if (facts.mismatch && facts.destinationType) {
        parts.push(`The binding can write ${facts.textWrite ? 'text' : facts.writeType ?? 'an incompatible value'}; ${name} expects ${facts.destinationType}.`);
      }
      if (reverseOnly && (facts.control === 'checkbox' || facts.control === 'radio' || facts.control === 'select')) {
        parts.push(`This binding doesn't read ${name} first. It can write undefined at startup.`);
      }
      if (facts.fromViewSource && facts.writeType) parts.push(`fromView returns ${facts.writeType}.`);
      else if (facts.fromView === 'unknown') parts.push('Check the reverse methods. A converter without fromView passes its input through.');
      if (setter) parts.push('A changed value can reach the setter.');
      if (hasMatcher && facts.control === 'checkbox') parts.push('Boolean assignment does not use the matcher.');
      break;
    }
  }
  if (facts.matcher === 'custom' && facts.effect === 'assignment') parts.push('The control compares values with the bound matcher.');
  if (facts.matcher === 'unknown') parts.push('Check that the matcher is a function that compares both values.');
  return { ...facts, summary, detail: parts.length ? parts.join(' ') : null };
}
