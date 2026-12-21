import type { KernelStore } from '../kernel/store.js';
import { ObservationProductDetails } from '../observation/product-details.js';
import {
  type RuntimeBindingDataFlow as Flow,
  RuntimeBindingDataFlowSourceAssignmentReasonKind as Reason,
  RuntimeBindingPrimitiveValueKind as Primitive,
  RuntimeBindingValueChannelAuthority as Authority,
  RuntimeBindingValueChannelKind as Channel,
} from '../observation/runtime-binding-observation.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { HtmlIrNodeKind } from '../template/html-ir.js';
import { describeAddress } from './source-reference.js';
import type { SemanticDiagnosticRelatedInformation } from './contracts.js';
import type { ReverseConverterMethod } from './reverse-converter.js';

/** Present the direction and value already proved by the binding analysis.
 * The property used to display a value need not be what the model receives. */
export function bindingWriteDiagnostic(
  store: KernelStore,
  flow: Flow,
  reasons: readonly Reason[],
  reverse: ReverseConverterMethod,
): { summary: string; relatedInformation?: readonly SemanticDiagnosticRelatedInformation[] } {
  const field = flow.sourceName ? `'${flow.sourceName}'` : 'this expression';
  const problem = writeProblem(field, reasons);
  if (!reasons.includes(Reason.TargetToSourceTypeMismatch)) {
    return { summary: problem ?? `Check that ${field} is writable before binding changes back to it.` };
  }
  const incoming = flow.targetToSourceValueType?.display;
  const expected = flow.sourceAssignmentTargetType?.display;
  const kind = flow.valueChannel?.channelKind;
  const converted = reverse != null && reverse.state !== 'absent';
  const handle = flow.valueChannel?.productHandle;
  const channel = !converted && handle != null
    ? store.readProductDetail(ObservationProductDetails.RuntimeBindingValueChannel, handle) : null;
  const option = kind === Channel.SelectSingleOptionValue ? channel?.soleOptionBinding : null;
  if (kind === Channel.CheckedDynamicModelValue && !converted) {
    return { summary: `When ${field} isn't a collection, this checkbox can write true or false. ${field} expects ${typeLabel(expected)}.` };
  }
  const source = option && describeAddress(store, option.expressionSourceAddressHandle);
  const relatedInformation = source ? [{
    source,
    message: option.target === 'value'
      ? 'This option supplies text through its value property.'
      : 'This option supplies its model value without converting it to text.',
  }] : undefined;

  // A concrete counterexample is more useful than the whole union. Only
  // name an incompatible primitive we actually saw. Never extract a value
  // from a checker display or substitute an option for a converter result.
  const number = expected === 'string' && channel && channel.authority !== Authority.Open
    ? channel.primitiveValueDomain.find(v => v.kind === Primitive.Number) : null;
  const text = option?.target === 'value' || incoming === 'string'
    || (kind === Channel.SelectSingleOptionValue && channel?.authority === Authority.StaticTemplate && channel.valueDomain.length > 0);
  const supplied = number?.kind === Primitive.Number ? `the number ${number.value}`
    : text ? 'text' : typeLabel(incoming);
  const control = writer(store, flow);
  const issue = `${control} can write ${supplied} to ${field}, which expects ${typeLabel(expected)}.`;
  const advice = reverse?.state === 'absent' ? `'${reverse.name}' has no fromView to convert it.`
    : reverse?.state === 'present' ? "Check the converter's fromView result."
    : reverse?.state === 'unknown' ? 'Check whether the converters produce the expected type on writeback.'
    : writeAdvice(kind, expected, option?.target, text);
  return { summary: [problem, issue, advice].filter(Boolean).join(' '), relatedInformation };
}

function writeAdvice(
  kind: Channel | undefined,
  expected: string | null | undefined,
  option: 'model' | 'value' | undefined,
  text: boolean,
): string | null {
  if (kind === Channel.ValueAttributeObserverProperty && expected === 'number' && text) {
    return 'Convert the text to a number before storing it.';
  }
  if (kind !== Channel.SelectSingleOptionValue) return null;
  if (expected === 'string') return 'Check the option values or convert the selection to text.';
  if (expected !== 'number') return null;
  if (option === 'model') return 'Check that model.bind supplies a number.';
  if (option === 'value') return 'Use model.bind if the option source is numeric. Otherwise convert the text.';
  return text ? 'Use model.bind for a number, not a plain model attribute, or convert the text.' : null;
}

export function bindingReadDiagnostic(flow: Flow, nullish: boolean, property: string): string {
  const name = flow.sourceName ?? 'This value';
  const source = flow.sourceType?.display ?? 'unknown';
  const target = flow.targetValueType?.display ?? flow.targetPropertyType?.display;
  if (nullish) return `${name} may be null or undefined, but '${property}' expects ${target ?? 'a value'}.`;
  switch (flow.valueChannel?.channelKind) {
    case Channel.SelectMultipleOptionValues:
      return `The option values (${target ?? 'unknown'}) do not match the items in '${name}' (${source}).`;
    case Channel.CheckedCollectionMembership:
      return `The checkbox value (${target ?? 'unknown'}) does not match the items in '${name}' (${source}).`;
    case Channel.CheckedDynamicModelValue:
      return `When '${name}' is a collection, the checkbox value (${target ?? 'unknown'}) doesn't fit its items or keys (${source}).`;
    case Channel.CheckedMapKeyedBoolean:
      return `The checkbox value (${target ?? 'unknown'}) does not match the keys in '${name}' (${source}).`;
    default:
      return `${name} has type ${source}, but '${property}' expects ${target ?? 'a different type'}.`;
  }
}

function typeLabel(display: string | null | undefined): string {
  switch (display) {
    case 'string': return 'a string';
    case 'number': return 'a number';
    case 'boolean': return 'a boolean';
    default: return display ? `a value of type ${display}` : 'a different type of value';
  }
}

function writer(store: KernelStore, flow: Flow): string {
  switch (flow.valueChannel?.channelKind) {
    case Channel.SelectSingleOptionValue:
    case Channel.SelectDynamicOptionValue: return 'This select';
    case Channel.CheckedBoolean: return 'This checkbox';
    case Channel.CheckedRadioValue: return 'This radio button';
    case Channel.ValueAttributeObserverProperty: {
      const handle = flow.targetAccess?.productHandle;
      const node = handle && store.readProductDetail(TemplateProductDetails.RuntimeBindingTargetAccess, handle)?.targetNode;
      const element = node?.productHandle && store.readProductDetail(TemplateProductDetails.HtmlNode, node.productHandle);
      if (element?.nodeKind === HtmlIrNodeKind.Element) {
        switch (element.tagName.toLowerCase()) {
          case 'input': return 'This input';
          case 'textarea': return 'This text area';
        }
      }
    }
  }
  const property = flow.targetAccess?.targetProperty;
  return property ? `The binding on '${property}'` : 'This binding';
}

function writeProblem(field: string, reasons: readonly Reason[]) {
  switch (reasons[0]) {
    case Reason.TargetToSourceTypeMismatch: return null;
    case Reason.SourceMemberReadonly: return `TypeScript marks ${field} as read-only, but this binding writes to it.`;
    case Reason.SourceMemberGetterWithoutSetter: return `${field} has a getter but no setter. Bind changes to a writable property instead.`;
    case Reason.ScopeSlotFrameworkManaged: return `Aurelia manages ${field}. Bind changes to your own property instead.`;
    case Reason.HostAccessScopeAssignment: return "Aurelia cannot write to '$host'. Bind changes to a writable property instead.";
    case Reason.NullishAssignment: return `Cannot write to ${field} on a missing object. Initialize it before binding.`;
    case Reason.RuntimeExpressionUnassignable:
    case Reason.SourceMemberRuntimeUnassignable: return `Changes cannot be written back to ${field}. Bind to a writable property instead.`;
    case Reason.ScopeSlotMissingTypeCheckerMember:
    case Reason.OwnerMemberNotProjected:
    case Reason.SourceMemberDeclarationMissing: return `This binding writes to ${field}, but no matching property was found. Check the spelling or declare the property.`;
    default: return `Could not verify that this binding can write to ${field}. Check that the property is writable.`;
  }
}
