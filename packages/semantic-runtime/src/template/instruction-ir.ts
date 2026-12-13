import { auLink } from '../kernel/au-link.js';
import type {
  AddressHandle,
  IdentityHandle,
  ProductHandle,
} from '../kernel/handles.js';
import type { FieldProvenance } from '../kernel/provenance.js';
import type { BindingCommandExecutableReference } from './binding-command-reference.js';
import type { TemplateVisibleResourceReference } from './compiler-world-reference.js';
import type { CompiledTemplateReference } from './compiled-template.js';
import type { HtmlAttributeReference, HtmlNodeReference } from './html-ir.js';

export const enum TemplateInstructionKind {
  HydrateElement = 'hydrate-element',
  HydrateAttribute = 'hydrate-attribute',
  HydrateTemplateController = 'hydrate-template-controller',
  PropertyBinding = 'property-binding',
  Interpolation = 'interpolation',
  ListenerBinding = 'listener-binding',
  IteratorBinding = 'iterator-binding',
  RefBinding = 'ref-binding',
  LetBinding = 'let-binding',
  TextBinding = 'text-binding',
  AttributeBinding = 'attribute-binding',
  MultiAttr = 'multi-attr',
  SetProperty = 'set-property',
  SetAttribute = 'set-attribute',
  SetClassAttribute = 'set-class-attribute',
  SetStyleAttribute = 'set-style-attribute',
  StylePropertyBinding = 'style-property-binding',
  HydrateLetElement = 'hydrate-let-element',
  SpreadTransferedBinding = 'spread-transfered-binding',
  SpreadElementPropBinding = 'spread-element-prop-binding',
  SpreadValueBinding = 'spread-value-binding',
  TranslationBinding = 'translation-binding',
  TranslationBindBinding = 'translation-bind-binding',
  TranslationParametersBinding = 'translation-parameters-binding',
  StateBinding = 'state-binding',
  DispatchBinding = 'dispatch-binding',
  Open = 'open',
}

export const enum TemplateBindingMode {
  OneTime = 'one-time',
  ToView = 'to-view',
  FromView = 'from-view',
  TwoWay = 'two-way',
  Default = 'default',
  Open = 'open',
}

export const enum TemplateListenerStrategy {
  Trigger = 'trigger',
  Capture = 'capture',
  Open = 'open',
}

export type TemplateInstructionField =
  | 'node'
  | 'attribute'
  | 'definition'
  | 'resource'
  | 'target'
  | 'attr'
  | 'from'
  | 'value'
  | 'command'
  | 'expression'
  | 'bindingMode'
  | 'listenerStrategy'
  | 'eventModifier'
  | 'spreadTarget'
  | 'storeName'
  | 'rawExpression'
  | 'children'
  | 'linked'
  | 'processContent'
  | 'processContentRemovedChildren'
  | 'captures'
  | 'instructions'
  | 'tailInstructions'
  | 'toBindingContext'
  | 'source';

/** Reference to a lowered template instruction without expanding the product. */
export class TemplateInstructionReference {
  constructor(
    /** Instruction kind represented by the referenced product. */
    readonly instructionKind: TemplateInstructionKind,
    /** Product handle for the instruction, when emitted. */
    readonly productHandle: ProductHandle | null,
    /** Identity for the instruction, when emitted. */
    readonly identityHandle: IdentityHandle | null,
    /** Source or generated address for the instruction site. */
    readonly addressHandle: AddressHandle | null,
  ) {}
}

/** Ordered lowered instruction list for a template, fragment, or synthetic view. */
export class TemplateInstructionSequence {
  constructor(
    /** Product handle for the materialized-product envelope that represents this sequence. */
    readonly productHandle: ProductHandle,
    /** Identity for this instruction sequence. */
    readonly identityHandle: IdentityHandle,
    /** Template, fragment, or synthetic view product that owns this sequence. */
    readonly ownerProductHandle: ProductHandle,
    /** Lowered instructions in compiler order. */
    readonly instructions: readonly TemplateInstructionReference[],
    /** Source address for the template or fragment that produced this sequence. */
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Wire-facing output of runtime-html `AuSlot.processContent` stored in the hydrate-element instruction data field. */
export class AuSlotProcessContentInstructionData {
  constructor(
    /** Static outlet name selected by `AuSlot`; absence is lowered to the framework `default` name. */
    readonly name: string,
    /** Exact authored `name` value span, or null for a framework default or non-singular live source. */
    readonly nameSourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Structural outcome assigned to one direct custom-element projection input. */
export const enum HydrateElementProjectionContributorDisposition {
  RetainedNode = 'retained-node',
  UnwrappedTemplateContent = 'unwrapped-template-content',
  DiscardedWhitespace = 'discarded-whitespace',
}

/** One authored direct child considered by custom-element projection extraction. */
export class HydrateElementProjectionContributor {
  constructor(
    /** Authored direct child extracted from the custom-element host. */
    readonly node: HtmlNodeReference,
    /** Slot selected before the compiler removes `[au-slot]`. */
    readonly slotName: string,
    /** Exact authored `[au-slot]` attribute, or null for inferred default projection membership. */
    readonly slotAttribute: HtmlAttributeReference | null,
    /** Exact `[au-slot]` value span, or null for a valueless attribute or inferred membership. */
    readonly slotNameSourceAddressHandle: AddressHandle | null,
    readonly disposition: HydrateElementProjectionContributorDisposition,
  ) {}
}

/** Lowered custom-element hydration instruction. */
@auLink('template-compiler:HydrateElementInstruction')
export class HydrateElementInstruction {
  readonly instructionKind = TemplateInstructionKind.HydrateElement;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    /** Canonical custom-element definition name used by runtime controller identity. */
    readonly elementName: string,
    /** Effective compiler lookup name authored by the template, including aliases and `as-element`. */
    readonly resourceLookupName: string,
    /** Compiler-visible resource selected for this instruction, including header and full-definition identity. */
    readonly resource: TemplateVisibleResourceReference | null,
    readonly projections: readonly HydrateElementProjectionDefinition[],
    /** Extracted whitespace inputs removed from the host without producing a projection definition member. */
    readonly discardedProjectionContributors: readonly HydrateElementProjectionContributor[],
    /** Known framework `processContent` data; null for ordinary or open custom-element hooks. */
    readonly auSlotProcessContent: AuSlotProcessContentInstructionData | null,
    /** Authored direct-child references consumed by deterministic AuSlot audit/replay; never framework wire data. */
    readonly auSlotProcessContentRemovedChildNodes: readonly HtmlNodeReference[],
    readonly bindableInstructionProductHandles: readonly ProductHandle[],
    readonly captureSyntaxProductHandles: readonly ProductHandle[],
    readonly containerless: boolean,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}

  get definitionProductHandle(): ProductHandle | null {
    return this.resource?.definitionProductHandle ?? null;
  }
}

/** Projection definition compiled from child content of one custom-element usage. */
export class HydrateElementProjectionDefinition {
  constructor(
    /** Slot name on the receiving custom element; empty/default content uses `default`. */
    readonly slotName: string,
    /** Compiler-owned generated definition that contains the projection's exact target rows and static structure. */
    readonly compiledTemplate: CompiledTemplateReference,
    /** Retained or unwrapped authored direct children aggregated into this definition, in source order. */
    readonly contributors: readonly HydrateElementProjectionContributor[],
    /** Source address for the projected child content that produced the sequence. */
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

/** Lowered custom-attribute hydration instruction. */
@auLink('template-compiler:HydrateAttributeInstruction')
export class HydrateAttributeInstruction {
  readonly instructionKind = TemplateInstructionKind.HydrateAttribute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    /** Effective compiler lookup name authored by the template, including aliases. */
    readonly resourceLookupName: string,
    /** Canonical runtime resource name retained independently from resolved-resource representation. */
    readonly resourceName: string,
    /** Authored declared alias selected by the compiler, or null for the canonical/registration name. */
    readonly resourceAlias: string | null,
    /** Compiler-visible resource selected for this instruction, including header and full-definition identity. */
    readonly resource: TemplateVisibleResourceReference | null,
    readonly bindingInstructionProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {
    if (
      resourceLookupName.length === 0
      || resourceName.length === 0
      || (resourceAlias != null && resourceAlias !== resourceLookupName)
      || (resource != null && resource.name !== resourceName)
    ) {
      throw new Error('HydrateAttribute instruction lost canonical resource or alias authority.');
    }
  }

  get definitionProductHandle(): ProductHandle | null {
    return this.resource?.definitionProductHandle ?? null;
  }
}

/** Lowered template-controller instruction that owns a generated child definition. */
@auLink('template-compiler:HydrateTemplateController')
export class HydrateTemplateControllerInstruction {
  readonly instructionKind = TemplateInstructionKind.HydrateTemplateController;
  /** Presence, not a boolean default, is the compiler's positive same-element provenance. */
  declare readonly linked?: true;
  declare readonly linkTargetOpen?: true;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly controllerName: string,
    /** Compiler-visible resource selected for this instruction, including header and full-definition identity. */
    readonly resource: TemplateVisibleResourceReference | null,
    /** Compiler-owned generated definition assigned to the framework instruction's `def` field. */
    readonly childCompiledTemplate: CompiledTemplateReference | null,
    readonly bindingInstructionProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
    link?: true | 'open',
  ) {
    if (link === true) this.linked = true;
    if (link === 'open') this.linkTargetOpen = true;
  }

  get definitionProductHandle(): ProductHandle | null {
    return this.resource?.definitionProductHandle ?? null;
  }
}

/** Lowered property binding instruction produced by bindable or command lowering. */
@auLink('template-compiler:PropertyBindingInstruction')
export class PropertyBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.PropertyBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly targetProperty: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly bindingMode: TemplateBindingMode,
    readonly command: BindingCommandExecutableReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered interpolation binding instruction. */
@auLink('template-compiler:InterpolationInstruction')
export class InterpolationInstruction {
  readonly instructionKind = TemplateInstructionKind.Interpolation;
  declare readonly isTextContent?: true;
  /** One independently rendered content binding per hole, unlike ordinary textContent property interpolation. */
  declare readonly textContentSources?: readonly (AddressHandle | null)[];

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference | null,
    readonly target: string | null,
    readonly expressionProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
    textContentSources?: readonly (AddressHandle | null)[],
  ) {
    if (textContentSources != null) {
      this.isTextContent = true;
      this.textContentSources = textContentSources;
    }
  }
}

/** Lowered listener binding instruction. */
@auLink('template-compiler:ListenerBindingInstruction')
export class ListenerBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.ListenerBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly eventName: string,
    readonly eventNameSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly strategy: TemplateListenerStrategy,
    readonly eventModifier: string | null,
    readonly eventModifierSourceAddressHandle: AddressHandle | null,
    readonly command: BindingCommandExecutableReference | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered iterator binding instruction such as repeat.for. */
@auLink('template-compiler:IteratorBindingInstruction')
export class IteratorBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.IteratorBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly targetProperty: string,
    readonly localNames: readonly string[],
    /** Object-pattern source keys aligned with `localNames`; empty for non-object declarations. */
    readonly objectBindingSourceKeys: readonly (string | number)[],
    readonly iterableExpressionProductHandle: ProductHandle | null,
    readonly tailInstructionProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Plugin-owned type-200 iterator instruction, carried through the shared iterator semantic abstraction. */
@auLink('ui-virtualization:IterateBindingInstruction')
export class IterateBindingInstruction extends IteratorBindingInstruction {
  readonly frameworkInstructionType = 200 as const;
}

/** Lowered ref instruction. */
@auLink('template-compiler:RefBindingInstruction')
export class RefBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.RefBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly targetSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered let-binding instruction. */
@auLink('template-compiler:LetBindingInstruction')
export class LetBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.LetBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly expressionProductHandle: ProductHandle | null,
    /** Framework compiler `PrimitiveLiteralExpression` value when an unbound let attribute has no interpolation. */
    readonly literalValue: string | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly targetSourceAddressHandle: AddressHandle | null = null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered text-binding instruction. */
@auLink('template-compiler:TextBindingInstruction')
export class TextBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.TextBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly expressionProductHandle: ProductHandle | null,
    /** Exact runtime-evaluable hole, or null for an explicitly open aggregate compatibility instruction. */
    readonly expressionChainIndex: number | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered property-set instruction for static or mapped attributes. */
@auLink('template-compiler:SetPropertyInstruction')
export class SetPropertyInstruction {
  readonly instructionKind = TemplateInstructionKind.SetProperty;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly targetProperty: string,
    readonly value: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered attribute-set instruction for static attributes. */
@auLink('template-compiler:SetAttributeInstruction')
export class SetAttributeInstruction {
  readonly instructionKind = TemplateInstructionKind.SetAttribute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly targetAttribute: string,
    readonly value: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered class-attribute instruction. */
@auLink('template-compiler:SetClassAttributeInstruction')
export class SetClassAttributeInstruction {
  readonly instructionKind = TemplateInstructionKind.SetClassAttribute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly value: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered style-attribute instruction. */
@auLink('template-compiler:SetStyleAttributeInstruction')
export class SetStyleAttributeInstruction {
  readonly instructionKind = TemplateInstructionKind.SetStyleAttribute;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly value: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered style-property binding instruction. */
@auLink('template-compiler:StylePropertyBindingInstruction')
export class StylePropertyBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.StylePropertyBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly targetProperty: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered attribute binding instruction for attr/class/style binding commands. */
@auLink('template-compiler:AttributeBindingInstruction')
export class AttributeBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.AttributeBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly attr: string,
    readonly target: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered multi-attribute binding instruction carried by iterator props. */
@auLink('template-compiler:MultiAttrInstruction')
export class MultiAttrInstruction {
  readonly instructionKind = TemplateInstructionKind.MultiAttr;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: string,
    readonly command: string | null,
    readonly value: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered hydrate-let-element instruction that owns let bindings. */
@auLink('template-compiler:HydrateLetElementInstruction')
export class HydrateLetElementInstruction {
  readonly instructionKind = TemplateInstructionKind.HydrateLetElement;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly instructionProductHandles: readonly ProductHandle[],
    readonly toBindingContext: boolean,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered marker for spread-transfered bindings. */
@auLink('template-compiler:SpreadTransferedBindingInstruction')
export class SpreadTransferedBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.SpreadTransferedBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered spread wrapper around a bindable-targeting instruction. */
@auLink('template-compiler:SpreadElementPropBindingInstruction')
export class SpreadElementPropBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.SpreadElementPropBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly instructionProductHandle: ProductHandle,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Lowered spread value binding instruction. */
@auLink('template-compiler:SpreadValueBindingInstruction')
export class SpreadValueBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.SpreadValueBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly target: '$bindables' | '$element',
    readonly value: string,
    readonly expressionProductHandle: ProductHandle | null,
    readonly targetSourceAddressHandle: AddressHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Extension instruction produced by i18n's `t` binding command. */
@auLink('i18n:TranslationBindingInstruction')
export class TranslationBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.TranslationBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly rawExpression: string,
    readonly target: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Extension instruction produced by i18n's `t.bind` binding command. */
@auLink('i18n:TranslationBindBindingInstruction')
export class TranslationBindBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.TranslationBindBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly expressionProductHandle: ProductHandle | null,
    readonly target: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Extension instruction produced by i18n's `t-params.bind` binding command. */
@auLink('i18n:TranslationParametersBindingInstruction')
export class TranslationParametersBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.TranslationParametersBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly expressionProductHandle: ProductHandle | null,
    readonly target: string,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Extension instruction produced by state plugin's `state` binding command. */
@auLink('state:StateBindingInstruction')
export class StateBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.StateBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly rawExpression: string,
    readonly target: string,
    readonly storeName: string | null,
    readonly storeNameSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

/** Extension instruction produced by state plugin's `dispatch` binding command. */
@auLink('state:DispatchBindingInstruction')
export class DispatchBindingInstruction {
  readonly instructionKind = TemplateInstructionKind.DispatchBinding;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
    readonly node: HtmlNodeReference,
    readonly attribute: HtmlAttributeReference,
    readonly eventName: string,
    readonly rawExpression: string,
    readonly storeName: string | null,
    readonly storeNameSourceAddressHandle: AddressHandle | null,
    readonly expressionProductHandle: ProductHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
    readonly fieldProvenance: readonly FieldProvenance<TemplateInstructionField>[] = [],
  ) {}
}

export type TemplateInstruction =
  | HydrateElementInstruction
  | HydrateAttributeInstruction
  | HydrateTemplateControllerInstruction
  | HydrateLetElementInstruction
  | PropertyBindingInstruction
  | InterpolationInstruction
  | ListenerBindingInstruction
  | IteratorBindingInstruction
  | RefBindingInstruction
  | LetBindingInstruction
  | TextBindingInstruction
  | SetPropertyInstruction
  | SetAttributeInstruction
  | SetClassAttributeInstruction
  | SetStyleAttributeInstruction
  | StylePropertyBindingInstruction
  | AttributeBindingInstruction
  | MultiAttrInstruction
  | SpreadTransferedBindingInstruction
  | SpreadElementPropBindingInstruction
  | SpreadValueBindingInstruction
  | TranslationBindingInstruction
  | TranslationBindBindingInstruction
  | TranslationParametersBindingInstruction
  | StateBindingInstruction
  | DispatchBindingInstruction;

/** Ordered runtime-facing references for one already-funded instruction row. */
export function instructionReferencesFor(
  instructions: readonly TemplateInstruction[],
): readonly TemplateInstructionReference[] {
  return instructions.map((instruction) => new TemplateInstructionReference(
    instruction.instructionKind,
    instruction.productHandle,
    instruction.identityHandle,
    instruction.sourceAddressHandle,
  ));
}

/** Explicit semantic signature for parity/digest projections; excludes allocation identity and source provenance. */
export function templateInstructionSemanticSignature(instruction: TemplateInstruction): readonly unknown[] {
  switch (instruction.instructionKind) {
    case TemplateInstructionKind.HydrateElement:
      return [
        instruction.instructionKind,
        instruction.elementName,
        instruction.resourceLookupName,
        instruction.resource?.name ?? null,
        instruction.projections.map((projection) => projection.slotName),
        instruction.discardedProjectionContributors.length,
        instruction.auSlotProcessContent?.name ?? null,
        instruction.auSlotProcessContentRemovedChildNodes.length,
        instruction.bindableInstructionProductHandles,
        instruction.captureSyntaxProductHandles,
        instruction.containerless,
      ];
    case TemplateInstructionKind.HydrateAttribute:
      return [
        instruction.instructionKind,
        instruction.resourceLookupName,
        instruction.resourceName,
        instruction.resourceAlias,
        instruction.resource?.name ?? null,
        instruction.bindingInstructionProductHandles,
      ];
    case TemplateInstructionKind.HydrateTemplateController:
      return [
        instruction.instructionKind,
        instruction.controllerName,
        instruction.resource?.name ?? null,
        instruction.linkTargetOpen ? 'open' : instruction.linked ?? null,
        instruction.childCompiledTemplate?.productHandle ?? null,
        instruction.bindingInstructionProductHandles,
      ];
    case TemplateInstructionKind.HydrateLetElement:
      return [instruction.instructionKind, instruction.instructionProductHandles, instruction.toBindingContext];
    case TemplateInstructionKind.PropertyBinding:
      return [
        instruction.instructionKind,
        instruction.targetProperty,
        instruction.expressionProductHandle,
        instruction.bindingMode,
        instruction.command?.name ?? null,
      ];
    case TemplateInstructionKind.Interpolation:
      return [
        instruction.instructionKind,
        instruction.target,
        instruction.expressionProductHandles,
        ...(instruction.isTextContent ? ['native-text-content'] : []),
      ];
    case TemplateInstructionKind.ListenerBinding:
      return [
        instruction.instructionKind,
        instruction.eventName,
        instruction.expressionProductHandle,
        instruction.strategy,
        instruction.eventModifier,
        instruction.command?.name ?? null,
      ];
    case TemplateInstructionKind.IteratorBinding:
      return [
        instruction.instructionKind,
        instruction.targetProperty,
        instruction.localNames,
        instruction.objectBindingSourceKeys,
        instruction.iterableExpressionProductHandle,
        instruction.tailInstructionProductHandles,
        'frameworkInstructionType' in instruction ? instruction.frameworkInstructionType : null,
      ];
    case TemplateInstructionKind.RefBinding:
      return [instruction.instructionKind, instruction.target, instruction.expressionProductHandle];
    case TemplateInstructionKind.LetBinding:
      return [instruction.instructionKind, instruction.target, instruction.expressionProductHandle, instruction.literalValue];
    case TemplateInstructionKind.TextBinding:
      return [instruction.instructionKind, instruction.expressionProductHandle, instruction.expressionChainIndex];
    case TemplateInstructionKind.SetProperty:
      return [instruction.instructionKind, instruction.targetProperty, instruction.value];
    case TemplateInstructionKind.SetAttribute:
      return [instruction.instructionKind, instruction.targetAttribute, instruction.value];
    case TemplateInstructionKind.SetClassAttribute:
    case TemplateInstructionKind.SetStyleAttribute:
      return [instruction.instructionKind, instruction.value];
    case TemplateInstructionKind.StylePropertyBinding:
      return [instruction.instructionKind, instruction.targetProperty, instruction.expressionProductHandle];
    case TemplateInstructionKind.AttributeBinding:
      return [instruction.instructionKind, instruction.attr, instruction.target, instruction.expressionProductHandle];
    case TemplateInstructionKind.MultiAttr:
      return [
        instruction.instructionKind,
        instruction.target,
        instruction.command,
        instruction.value,
        instruction.expressionProductHandle,
      ];
    case TemplateInstructionKind.SpreadTransferedBinding:
      return [instruction.instructionKind];
    case TemplateInstructionKind.SpreadElementPropBinding:
      return [instruction.instructionKind, instruction.instructionProductHandle];
    case TemplateInstructionKind.SpreadValueBinding:
      return [instruction.instructionKind, instruction.target, instruction.value, instruction.expressionProductHandle];
    case TemplateInstructionKind.TranslationBinding:
      return [instruction.instructionKind, instruction.rawExpression, instruction.target];
    case TemplateInstructionKind.TranslationBindBinding:
    case TemplateInstructionKind.TranslationParametersBinding:
      return [instruction.instructionKind, instruction.target, instruction.expressionProductHandle];
    case TemplateInstructionKind.StateBinding:
      return [
        instruction.instructionKind,
        instruction.rawExpression,
        instruction.target,
        instruction.storeName,
        instruction.expressionProductHandle,
      ];
    case TemplateInstructionKind.DispatchBinding:
      return [
        instruction.instructionKind,
        instruction.eventName,
        instruction.rawExpression,
        instruction.storeName,
        instruction.expressionProductHandle,
      ];
  }
}

/** Primary runtime target/resource/event selected by one instruction, when the family has one. */
export function templateInstructionSemanticTarget(instruction: TemplateInstruction): string | null {
  switch (instruction.instructionKind) {
    case TemplateInstructionKind.HydrateElement:
      return instruction.elementName;
    case TemplateInstructionKind.HydrateAttribute:
      return instruction.resourceLookupName;
    case TemplateInstructionKind.HydrateTemplateController:
      return instruction.controllerName;
    case TemplateInstructionKind.PropertyBinding:
    case TemplateInstructionKind.IteratorBinding:
    case TemplateInstructionKind.SetProperty:
    case TemplateInstructionKind.StylePropertyBinding:
      return instruction.targetProperty;
    case TemplateInstructionKind.Interpolation:
      return instruction.target;
    case TemplateInstructionKind.ListenerBinding:
    case TemplateInstructionKind.DispatchBinding:
      return instruction.eventName;
    case TemplateInstructionKind.RefBinding:
    case TemplateInstructionKind.LetBinding:
    case TemplateInstructionKind.AttributeBinding:
    case TemplateInstructionKind.MultiAttr:
    case TemplateInstructionKind.SpreadValueBinding:
    case TemplateInstructionKind.TranslationBinding:
    case TemplateInstructionKind.TranslationBindBinding:
    case TemplateInstructionKind.TranslationParametersBinding:
    case TemplateInstructionKind.StateBinding:
      return instruction.target;
    case TemplateInstructionKind.SetAttribute:
      return instruction.targetAttribute;
    case TemplateInstructionKind.HydrateLetElement:
    case TemplateInstructionKind.TextBinding:
    case TemplateInstructionKind.SetClassAttribute:
    case TemplateInstructionKind.SetStyleAttribute:
    case TemplateInstructionKind.SpreadTransferedBinding:
    case TemplateInstructionKind.SpreadElementPropBinding:
      return null;
  }
}

export function expressionProductHandlesForInstruction(
  instruction: TemplateInstruction,
): readonly ProductHandle[] {
  switch (instruction.instructionKind) {
    case TemplateInstructionKind.PropertyBinding:
    case TemplateInstructionKind.ListenerBinding:
    case TemplateInstructionKind.RefBinding:
    case TemplateInstructionKind.LetBinding:
    case TemplateInstructionKind.TextBinding:
    case TemplateInstructionKind.AttributeBinding:
    case TemplateInstructionKind.StylePropertyBinding:
    case TemplateInstructionKind.SpreadValueBinding:
    case TemplateInstructionKind.TranslationBindBinding:
    case TemplateInstructionKind.TranslationParametersBinding:
    case TemplateInstructionKind.StateBinding:
    case TemplateInstructionKind.DispatchBinding:
      return productHandleArray(instruction.expressionProductHandle);
    case TemplateInstructionKind.IteratorBinding:
      return productHandleArray(instruction.iterableExpressionProductHandle);
    case TemplateInstructionKind.MultiAttr:
      return productHandleArray(instruction.expressionProductHandle);
    case TemplateInstructionKind.Interpolation:
      return instruction.expressionProductHandles;
    case TemplateInstructionKind.HydrateElement:
    case TemplateInstructionKind.HydrateAttribute:
    case TemplateInstructionKind.HydrateTemplateController:
    case TemplateInstructionKind.SetProperty:
    case TemplateInstructionKind.SetAttribute:
    case TemplateInstructionKind.SetClassAttribute:
    case TemplateInstructionKind.SetStyleAttribute:
    case TemplateInstructionKind.HydrateLetElement:
    case TemplateInstructionKind.SpreadTransferedBinding:
    case TemplateInstructionKind.SpreadElementPropBinding:
    case TemplateInstructionKind.TranslationBinding:
      return [];
  }
}

/** Instruction products owned by another lowered instruction rather than dispatched as siblings. */
export function nestedInstructionProductHandlesForInstruction(
  instruction: TemplateInstruction,
): readonly ProductHandle[] {
  switch (instruction.instructionKind) {
    case TemplateInstructionKind.HydrateElement:
      return instruction.bindableInstructionProductHandles;
    case TemplateInstructionKind.HydrateAttribute:
    case TemplateInstructionKind.HydrateTemplateController:
      return instruction.bindingInstructionProductHandles;
    case TemplateInstructionKind.HydrateLetElement:
      return instruction.instructionProductHandles;
    case TemplateInstructionKind.IteratorBinding:
      return instruction.tailInstructionProductHandles;
    case TemplateInstructionKind.SpreadElementPropBinding:
      return [instruction.instructionProductHandle];
    case TemplateInstructionKind.PropertyBinding:
    case TemplateInstructionKind.Interpolation:
    case TemplateInstructionKind.ListenerBinding:
    case TemplateInstructionKind.RefBinding:
    case TemplateInstructionKind.LetBinding:
    case TemplateInstructionKind.TextBinding:
    case TemplateInstructionKind.SetProperty:
    case TemplateInstructionKind.SetAttribute:
    case TemplateInstructionKind.SetClassAttribute:
    case TemplateInstructionKind.SetStyleAttribute:
    case TemplateInstructionKind.StylePropertyBinding:
    case TemplateInstructionKind.AttributeBinding:
    case TemplateInstructionKind.MultiAttr:
    case TemplateInstructionKind.SpreadTransferedBinding:
    case TemplateInstructionKind.SpreadValueBinding:
    case TemplateInstructionKind.TranslationBinding:
    case TemplateInstructionKind.TranslationBindBinding:
    case TemplateInstructionKind.TranslationParametersBinding:
    case TemplateInstructionKind.StateBinding:
    case TemplateInstructionKind.DispatchBinding:
      return [];
  }
}

export function nestedInstructionProductHandlesForInstructions(
  instructions: readonly TemplateInstruction[],
): readonly ProductHandle[] {
  return instructions.flatMap(nestedInstructionProductHandlesForInstruction);
}

function productHandleArray(handle: ProductHandle | null): readonly ProductHandle[] {
  return handle == null ? [] : [handle];
}
