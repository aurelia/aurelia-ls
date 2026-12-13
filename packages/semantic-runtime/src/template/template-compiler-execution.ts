import type { ClaimEndpointHandle } from '../kernel/claim.js';
import type {
  AddressHandle,
  IdentityHandle,
  OpenSeamHandle,
  ProductHandle,
} from '../kernel/handles.js';
import {
  TemplateCompilerContainerlessReplacementPlacement,
  TemplateCompilerMarkerTargetPlacement,
  type TemplateCompilerTargetContextPlan,
  type TemplateCompilerTargetPlan,
  type TemplateCompilerTargetRowPlan,
} from './compiler-target-plan.js';
import type { TemplateCompilerHookSet } from './compiler-hook-world.js';
import {
  BrowserTemplateDraftNodeKind,
  type BrowserTemplateFragmentDraft,
  type BrowserTemplateNodeDraft,
} from './browser-template-draft.js';
import type {
  parseBrowserTemplateContextualFragmentDraft,
  serializeBrowserTemplateInnerHtml,
} from './browser-template-parser.js';
import type { queryTemplateCompilerDescendantElements } from './template-compiler-dom-selectors.js';
import type { TemplateCompilerContextFamilyTargetPlanPreparation } from './template-compiler-context-family-target-plan.js';
import {
  buildTemplateCompilerContextFamilyOperationSchedule,
  TemplateCompilerFamilyAttributeOperationScheduleEntry,
  TemplateCompilerFamilyGeneratedContextOperationScheduleEntry,
  TemplateCompilerFamilyOrdinaryTargetOperationScheduleEntry,
  TemplateCompilerFamilyProjectionOperationScheduleEntry,
  TemplateCompilerFamilySurrogateAttributeOperationScheduleEntry,
  TemplateCompilerFamilyTemplateControllerRehomingOperationScheduleEntry,
  TemplateCompilerFamilyTemplateControllerRowOperationScheduleEntry,
  TemplateCompilerFamilyTextOperationScheduleEntry,
  type TemplateCompilerContextFamilyOperationSchedule,
  type TemplateCompilerFamilyOperationScheduleEntry,
} from './template-compiler-context-family-operation-schedule.js';
import type {
  TemplateCompilerContextFamilyStructuralSchedulePreparation,
} from './template-compiler-context-family-structural-schedule.js';
import type { TemplateCompilerHookBootstrapResult } from './template-compiler-hook-bootstrap.js';
import type {
  TemplateCompilerProjectionLogicalExtractionPreparation,
  TemplateCompilerProjectionSlotConsumptionReceipt,
} from './template-compiler-projection-logical-extraction.js';
import { HydrateElementProjectionContributorDisposition } from './instruction-ir.js';
import { TemplateCompilerOperationKind } from './template-compiler-operation.js';
import { HtmlCommentSemanticKind, HtmlIrNodeKind, HtmlNamespaceKind } from './html-ir.js';
import type { TemplateContentOwnerDocument } from './template-structure.js';
import {
  TemplateCompilerTextExpansionOutputKind,
  type TemplateCompilerOccurrenceTargetRowDraft,
  type TemplateCompilerTextExpansionDraft,
} from './template-compiler-occurrence-row-assembly.js';
import type {
  TemplateCompilerExtractedLocalTemplate,
  TemplateCompilerLocalExtractionResult,
} from './template-compiler-local-extraction.js';
import {
  type TemplateCompilerLiveAllocationSnapshot,
} from './template-compiler-live-allocation.js';
import {
  TemplateCompilerGeneratedOccurrenceRole,
  TemplateCompilerOccurrenceEdgeKind,
  isTemplateCompilerHookGeneratedNode,
  type TemplateCompilerAttributeOccurrence,
  TemplateCompilerCommentOccurrence,
  TemplateCompilerElementOccurrence,
  TemplateCompilerFragmentOccurrence,
  type TemplateCompilerNodeOccurrence,
  type TemplateCompilerNodeDocumentChange,
  type TemplateCompilerOccurrenceGeneration,
  type TemplateCompilerOccurrenceForest,
  type TemplateCompilerParentOccurrence,
  TemplateCompilerTextOccurrence,
} from './template-compiler-occurrence.js';
import {
  TemplateCompilerStructuralExecutionSession,
  type TemplateCompilerConsumedNodeDisposition,
  type TemplateCompilerConsumedAttributeDisposition,
  type TemplateCompilerInputNodeTransfer,
  TemplateCompilerTargetGeometryKind,
  type TemplateCompilerInputTextExpansion,
} from './template-compiler-structural-execution.js';
import {
  TemplateCompilerForestMutationAuthority,
  type TemplateCompilerPendingMutationBatch,
} from './template-compiler-mutation-authority.js';

export { TemplateCompilerOperationKind } from './template-compiler-operation.js';

const compilerExecutionForests = new WeakSet<TemplateCompilerOccurrenceForest>();
const compilerExecutionStructuralFamilies = new WeakSet<TemplateCompilerStructuralExecutionSession>();
const siteExecutionEndpointAuthority = {};
const contextFamilyTargetAttachmentPreparationAuthority = {};
const contextFamilyTargetAttachmentAuthority = {};
const contextFamilyTargetExecutionClosureAuthority = {};

/** Current executable phase of one compiler invocation lane. */
export const enum TemplateCompilerInvocationPhase {
  CompilerHooks = 'compiler-hooks',
  LocalTemplateExtraction = 'local-template-extraction',
  BootstrapClosed = 'bootstrap-closed',
  SiteExecution = 'site-execution',
  TargetExecution = 'target-execution',
  TargetClosed = 'target-closed',
}

/** Mechanism through which execution of one reached compiler operation was attempted. */
export const enum TemplateCompilerOperationExecutionMechanism {
  BuiltIn = 'built-in',
  StaticCallable = 'static-callable',
  AuthorizedHost = 'authorized-host',
  /** The operation was observed but no mechanism was admitted to execute it. */
  NotAttempted = 'not-attempted',
}

/** Completion posture of one reached compiler operation. */
export const enum TemplateCompilerOperationCompletionKind {
  Complete = 'complete',
  /** The operation ran and explicitly declined its optional transformation, such as `processContent` returning false. */
  Declined = 'declined',
  Open = 'open',
  /** Invocation reached an operation/input outside the admitted compile-time surface; tentative effects are discarded. */
  Unsupported = 'unsupported',
  /** Execution was refused before attempting the operation. */
  Refused = 'refused',
  Abrupt = 'abrupt',
}

/** Completion details whose shape is independent of the operation family. */
export class TemplateCompilerOperationCompletion {
  readonly completionKind: TemplateCompilerOperationCompletionKind;
  readonly openSeamHandles: readonly OpenSeamHandle[];
  readonly detail: string | null;

  constructor(
    completionKind: TemplateCompilerOperationCompletionKind,
    openSeamHandles: readonly OpenSeamHandle[] = [],
    /** Human-readable refusal or abrupt-completion fact; policy diagnostics remain a later projection. */
    detail: string | null = null,
  ) {
    if (new Set(openSeamHandles).size !== openSeamHandles.length) {
      throw new Error('Compiler operation completion repeats an open-seam handle.');
    }
    switch (completionKind) {
      case TemplateCompilerOperationCompletionKind.Complete:
      case TemplateCompilerOperationCompletionKind.Declined:
        if (openSeamHandles.length > 0 || detail != null) {
          throw new Error(`Compiler operation completion '${completionKind}' cannot carry open or failure details.`);
        }
        break;
      case TemplateCompilerOperationCompletionKind.Open:
        if (openSeamHandles.length === 0) {
          throw new Error('Open compiler operation completion requires at least one open seam.');
        }
        if (detail != null) {
          throw new Error('Open compiler operation completion takes its explanation from open seams.');
        }
        break;
      case TemplateCompilerOperationCompletionKind.Refused:
      case TemplateCompilerOperationCompletionKind.Unsupported:
      case TemplateCompilerOperationCompletionKind.Abrupt:
        if (detail == null || detail.length === 0) {
          throw new Error(`Compiler operation completion '${completionKind}' requires a detail.`);
        }
        break;
    }
    this.completionKind = completionKind;
    this.openSeamHandles = [...openSeamHandles];
    this.detail = detail;
  }
}

export const enum TemplateCompilerMutationBatchState {
  Committed = 'committed',
  Discarded = 'discarded',
}

/** One scalar DOM write preserving the exact attribute occurrence identity. */
export class TemplateCompilerAttributeValueMutation {
  constructor(
    readonly attribute: TemplateCompilerAttributeOccurrence,
    readonly previousValue: string,
    readonly nextValue: string,
  ) {
    if (previousValue === nextValue) {
      throw new Error(`Compiler attribute '${attribute.occurrenceKey}' mutation has no scalar change.`);
    }
  }
}

/** A source hook changed character data; equal endpoints still record intervening writes. */
export class TemplateCompilerCharacterDataMutation {
  constructor(
    readonly node: TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence,
    readonly previousValue: string,
    readonly nextValue: string,
  ) {}
}

/** Exact live node edge removed by one compiler operation. */
export class TemplateCompilerNodeDetachmentMutation {
  constructor(
    readonly eventOrdinal: number,
    readonly node: TemplateCompilerNodeOccurrence,
    readonly previousParent: TemplateCompilerParentOccurrence | null,
    readonly previousEdgeKind: Exclude<
      TemplateCompilerOccurrenceEdgeKind,
      TemplateCompilerOccurrenceEdgeKind.Detached
    >,
    readonly previousOrdinal: number,
  ) {
    if (
      !Number.isSafeInteger(eventOrdinal)
      || eventOrdinal < 0
      || !Number.isSafeInteger(previousOrdinal)
      || previousOrdinal < 0
    ) {
      throw new Error(`Compiler node '${node.occurrenceKey}' detachment has an invalid prior ordinal.`);
    }
    if (
      (previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Root) !== (previousParent == null)
      || (previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.TemplateContent && previousOrdinal !== 0)
    ) {
      throw new Error(`Compiler node '${node.occurrenceKey}' detachment has an incoherent prior edge.`);
    }
  }
}

/** One source hook relocation, including temporary detachments and later reinsertion of the same node. */
export class TemplateCompilerNodePlacementMutation {
  constructor(
    readonly eventOrdinal: number,
    readonly node: TemplateCompilerNodeOccurrence,
    readonly previousParent: TemplateCompilerParentOccurrence | null,
    readonly previousEdgeKind: TemplateCompilerOccurrenceEdgeKind.Child | TemplateCompilerOccurrenceEdgeKind.Detached,
    readonly previousOrdinal: number | null,
    readonly nextParent: TemplateCompilerParentOccurrence | null,
    readonly nextOrdinal: number | null,
  ) {
    if (!Number.isSafeInteger(eventOrdinal) || eventOrdinal < 0
      || (previousParent == null) !== (previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Detached)
      || (previousParent == null) !== (previousOrdinal == null)
      || (nextParent == null) !== (nextOrdinal == null)
      || (previousOrdinal != null && (!Number.isSafeInteger(previousOrdinal) || previousOrdinal < 0))
      || (nextOrdinal != null && (!Number.isSafeInteger(nextOrdinal) || nextOrdinal < 0))
      || (previousParent == null && nextParent == null)) {
      throw new Error(`Source hook node '${node.occurrenceKey}' has an incoherent placement event.`);
    }
  }

  get forestMutationDelta(): number {
    return (this.previousParent == null ? 0 : 1) + (this.nextParent == null ? 0 : 1);
  }
}

/** Exact live attribute owner slot removed by one compiler operation. */
export class TemplateCompilerAttributeDetachmentMutation {
  constructor(
    readonly eventOrdinal: number,
    readonly attribute: TemplateCompilerAttributeOccurrence,
    readonly previousOwner: TemplateCompilerElementOccurrence,
    readonly previousOrdinal: number,
  ) {
    if (
      !Number.isSafeInteger(eventOrdinal)
      || eventOrdinal < 0
      || !Number.isSafeInteger(previousOrdinal)
      || previousOrdinal < 0
    ) {
      throw new Error(`Compiler attribute '${attribute.occurrenceKey}' detachment has an invalid prior ordinal.`);
    }
  }
}

/** A newly generated attribute attached by one source hook at its exact live owner ordinal. */
export class TemplateCompilerAttributeInsertionMutation {
  constructor(
    readonly eventOrdinal: number,
    readonly attribute: TemplateCompilerAttributeOccurrence,
    readonly owner: TemplateCompilerElementOccurrence,
    readonly ordinal: number,
    /** Copy lineage is independent of the fresh attribute's browser-input ownership. */
    readonly sourceAttribute: TemplateCompilerAttributeOccurrence | null = null,
  ) {}
}

/** One source factory output, including the implicit content fragment of an HTML template. */
export class TemplateCompilerNodeCreationMutation {
  constructor(
    readonly eventOrdinal: number,
    readonly node: TemplateCompilerNodeOccurrence,
    readonly document: TemplateContentOwnerDocument,
    /** Only template-content creation starts attached; every explicit factory output starts detached. */
    readonly templateOwner: TemplateCompilerElementOccurrence | null = null,
    /** Copy lineage is independent of the fresh node's browser-input ownership. */
    readonly sourceNode: TemplateCompilerNodeOccurrence | null = null,
  ) {}

  get forestMutationDelta(): number {
    return this.templateOwner == null ? 1 : 2;
  }
}

export type TemplateCompilerTopologyMutation =
  | TemplateCompilerNodeDetachmentMutation
  | TemplateCompilerNodePlacementMutation
  | TemplateCompilerNodeCreationMutation
  | TemplateCompilerAttributeDetachmentMutation
  | TemplateCompilerAttributeInsertionMutation;

/** Normalized mutations attempted by one compiler operation. */
export class TemplateCompilerOperationMutationBatch {
  constructor(
    readonly state: TemplateCompilerMutationBatchState,
    readonly attributeValueMutations: readonly TemplateCompilerAttributeValueMutation[],
    readonly occurrenceGenerationReservations: readonly TemplateCompilerOccurrenceGeneration[] = [],
    readonly topologyMutations: readonly TemplateCompilerTopologyMutation[] = [],
    readonly nodeDocumentMutations: readonly TemplateCompilerNodeDocumentChange[] = [],
    readonly characterDataMutations: readonly TemplateCompilerCharacterDataMutation[] = [],
  ) {
    const nodeDetachmentMutations = this.nodeDetachmentMutations;
    const attributeDetachmentMutations = this.attributeDetachmentMutations;
    if (
      topologyMutations.some((mutation, index) => mutation.eventOrdinal !== index)
      || new Set(nodeDetachmentMutations.map((mutation) => mutation.node)).size
        !== nodeDetachmentMutations.length
      || new Set(attributeDetachmentMutations.map((mutation) => mutation.attribute)).size
        !== attributeDetachmentMutations.length
    ) {
      throw new Error('Compiler mutation batch repeats a topology detachment occurrence.');
    }
    if (nodeDocumentMutations.some(mutation => mutation.previousDocument === mutation.nextDocument)) {
      throw new Error('Compiler document adoption records an unchanged node document.');
    }
  }

  get nodeDetachmentMutations(): readonly TemplateCompilerNodeDetachmentMutation[] {
    return this.topologyMutations.filter((mutation): mutation is TemplateCompilerNodeDetachmentMutation =>
      mutation instanceof TemplateCompilerNodeDetachmentMutation
    );
  }

  get scalarMutationCount(): number {
    return this.attributeValueMutations.length + this.characterDataMutations.length;
  }

  get attributeDetachmentMutations(): readonly TemplateCompilerAttributeDetachmentMutation[] {
    return this.topologyMutations.filter((mutation): mutation is TemplateCompilerAttributeDetachmentMutation =>
      mutation instanceof TemplateCompilerAttributeDetachmentMutation
    );
  }

  get nodePlacementMutations(): readonly TemplateCompilerNodePlacementMutation[] {
    return this.topologyMutations.filter((mutation): mutation is TemplateCompilerNodePlacementMutation =>
      mutation instanceof TemplateCompilerNodePlacementMutation
    );
  }

  get attributeInsertionMutations(): readonly TemplateCompilerAttributeInsertionMutation[] {
    return this.topologyMutations.filter((mutation): mutation is TemplateCompilerAttributeInsertionMutation =>
      mutation instanceof TemplateCompilerAttributeInsertionMutation
    );
  }

  get nodeCreationMutations(): readonly TemplateCompilerNodeCreationMutation[] {
    return this.topologyMutations.filter((mutation): mutation is TemplateCompilerNodeCreationMutation =>
      mutation instanceof TemplateCompilerNodeCreationMutation
    );
  }

  /** Site hooks create+attach each new attribute; scalar writes remain staged until completion. */
  get siteTopologyMutationDelta(): number {
    return this.topologyMutations.reduce((total, mutation) =>
      total + (mutation instanceof TemplateCompilerAttributeInsertionMutation ? 2
        : mutation instanceof TemplateCompilerNodePlacementMutation || mutation instanceof TemplateCompilerNodeCreationMutation
          ? mutation.forestMutationDelta : 1), 0);
  }

  isSourceHookTopology(): boolean {
    const creations = this.topologyMutations.filter(mutation =>
      mutation instanceof TemplateCompilerAttributeInsertionMutation || mutation instanceof TemplateCompilerNodeCreationMutation);
    return this.nodeDetachmentMutations.every(mutation =>
      mutation.previousParent != null && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
    ) && this.occurrenceGenerationReservations.length === creations.length
      && creations.every((mutation, ordinal) => {
        const occurrence = mutation instanceof TemplateCompilerAttributeInsertionMutation ? mutation.attribute : mutation.node;
        if (occurrence.generation !== this.occurrenceGenerationReservations[ordinal] || occurrence.inputReference != null) return false;
        if (mutation instanceof TemplateCompilerAttributeInsertionMutation) {
          return occurrence.generation?.role === TemplateCompilerGeneratedOccurrenceRole.HookAttribute;
        }
        return isTemplateCompilerHookGeneratedNode(mutation.node)
          && (mutation.templateOwner == null || (mutation.node.nodeKind === HtmlIrNodeKind.Fragment
            && mutation.templateOwner.namespace === HtmlNamespaceKind.Html && mutation.templateOwner.tagName === 'template'
            && mutation.document === 'template-contents'));
      });
  }
}

class TemplateCompilerPendingMutationOverlay {
  private readonly characterDataMutations = new Map<
    TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence,
    TemplateCompilerCharacterDataMutation
  >();
  private readonly attributeValueMutations = new Map<
    TemplateCompilerAttributeOccurrence,
    TemplateCompilerAttributeValueMutation
  >();
  private readonly topologyMutations: TemplateCompilerTopologyMutation[] = [];
  private readonly nodeDocumentMutations: TemplateCompilerNodeDocumentChange[] = [];
  private readonly detachedNodes = new Set<TemplateCompilerNodeOccurrence>();
  private readonly detachedAttributes = new Set<TemplateCompilerAttributeOccurrence>();
  private readonly createdNodes = new Set<TemplateCompilerNodeOccurrence>();

  readAttributeValue(attribute: TemplateCompilerAttributeOccurrence): string {
    return this.attributeValueMutations.get(attribute)?.nextValue ?? attribute.value;
  }

  readCharacterData(node: TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence): string {
    return this.characterDataMutations.get(node)?.nextValue ?? node.text;
  }

  rewriteCharacterData(node: TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence, value: string): void {
    const existing = this.characterDataMutations.get(node);
    if (existing == null && node.text === value) return;
    // A→B→A is still compiler-authored text, not restored authority for an authored expression span.
    this.characterDataMutations.set(node,
      new TemplateCompilerCharacterDataMutation(node, existing?.previousValue ?? node.text, value));
  }

  containsDetachedNode(node: TemplateCompilerNodeOccurrence): boolean {
    return this.detachedNodes.has(node);
  }

  containsDetachedAttribute(attribute: TemplateCompilerAttributeOccurrence): boolean {
    return this.detachedAttributes.has(attribute);
  }

  containsCreatedNode(node: TemplateCompilerNodeOccurrence): boolean {
    return this.createdNodes.has(node);
  }

  rewriteAttributeValue(attribute: TemplateCompilerAttributeOccurrence, value: string): void {
    const existing = this.attributeValueMutations.get(attribute) ?? null;
    const previousValue = existing?.previousValue ?? attribute.value;
    if (previousValue === value) {
      this.attributeValueMutations.delete(attribute);
      return;
    }
    this.attributeValueMutations.set(
      attribute,
      new TemplateCompilerAttributeValueMutation(attribute, previousValue, value),
    );
  }

  recordNodeDetachment(mutation: TemplateCompilerNodeDetachmentMutation): void {
    if (this.detachedNodes.has(mutation.node)) {
      throw new Error(`Compiler node '${mutation.node.occurrenceKey}' is already detached by this operation.`);
    }
    if (mutation.eventOrdinal !== this.topologyMutations.length) {
      throw new Error('Compiler node detachment lost global topology mutation order.');
    }
    this.detachedNodes.add(mutation.node);
    this.topologyMutations.push(mutation);
  }

  recordAttributeDetachment(mutation: TemplateCompilerAttributeDetachmentMutation): void {
    if (this.detachedAttributes.has(mutation.attribute)) {
      throw new Error(
        `Compiler attribute '${mutation.attribute.occurrenceKey}' is already detached by this operation.`,
      );
    }
    if (mutation.eventOrdinal !== this.topologyMutations.length) {
      throw new Error('Compiler attribute detachment lost global topology mutation order.');
    }
    this.detachedAttributes.add(mutation.attribute);
    this.topologyMutations.push(mutation);
  }

  recordAttributeInsertion(mutation: TemplateCompilerAttributeInsertionMutation): void {
    this.topologyMutations.push(mutation);
  }

  recordNodePlacement(mutation: TemplateCompilerNodePlacementMutation): void {
    if (mutation.eventOrdinal !== this.topologyMutations.length) {
      throw new Error('Source hook placement lost global topology mutation order.');
    }
    if (mutation.nextParent == null) this.detachedNodes.add(mutation.node);
    this.topologyMutations.push(mutation);
  }

  recordNodeCreation(mutation: TemplateCompilerNodeCreationMutation): void {
    if (mutation.eventOrdinal !== this.topologyMutations.length || this.createdNodes.has(mutation.node)) {
      throw new Error('Source hook creation lost global topology mutation order or repeated its output.');
    }
    this.createdNodes.add(mutation.node);
    this.topologyMutations.push(mutation);
  }

  recordNodeDocumentChanges(changes: readonly TemplateCompilerNodeDocumentChange[]): void {
    this.nodeDocumentMutations.push(...changes);
  }

  get nextTopologyMutationOrdinal(): number {
    return this.topologyMutations.length;
  }

  finish(
    state: TemplateCompilerMutationBatchState,
    occurrenceGenerationReservations: readonly TemplateCompilerOccurrenceGeneration[],
  ): TemplateCompilerOperationMutationBatch {
    return new TemplateCompilerOperationMutationBatch(
      state,
      [...this.attributeValueMutations.values()],
      [...occurrenceGenerationReservations],
      [...this.topologyMutations],
      [...this.nodeDocumentMutations],
      [...this.characterDataMutations.values()],
    );
  }
}

export const enum TemplateCompilerOperationTargetKind {
  Occurrence = 'occurrence',
  Resource = 'resource',
  Instruction = 'instruction',
  CallableEffect = 'callable-effect',
  CompilerHook = 'compiler-hook',
}

/** Exact run-local node or attribute occurrence acted upon by a compiler operation. */
export class TemplateCompilerOccurrenceOperationTarget {
  readonly targetKind = TemplateCompilerOperationTargetKind.Occurrence;
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly context: TemplateCompilerOperationContextReference,
    readonly occurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** Exact materialized resource definition acted upon by a compiler operation. */
export class TemplateCompilerResourceOperationTarget {
  readonly targetKind = TemplateCompilerOperationTargetKind.Resource;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
  ) {}
}

/** Exact instruction acted upon by a compiler operation. */
export class TemplateCompilerInstructionOperationTarget {
  readonly targetKind = TemplateCompilerOperationTargetKind.Instruction;

  constructor(
    readonly productHandle: ProductHandle,
    readonly identityHandle: IdentityHandle,
  ) {}
}

/** Exact callable authority retained independently from the structure on which it acts. */
export class TemplateCompilerCallableReference {
  constructor(
    readonly productHandle: ProductHandle | null,
    readonly identityHandle: IdentityHandle | null,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {
    if (productHandle == null && identityHandle == null && sourceAddressHandle == null) {
      throw new Error('Compiler callable reference requires a product, identity, or source address.');
    }
  }
}

/** `processContent` target retaining both the callable and exact acted-on structure. */
export class TemplateCompilerCallableEffectOperationTarget {
  readonly targetKind = TemplateCompilerOperationTargetKind.CallableEffect;
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly callable: TemplateCompilerCallableReference,
    readonly actedOn: TemplateCompilerOccurrenceOperationTarget,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

export const enum TemplateCompilerHookOperationStage {
  HookSetResolution = 'hook-set-resolution',
  ProviderResolution = 'provider-resolution',
  CallableInspection = 'callable-inspection',
  Invocation = 'invocation',
}

/** Hook-set resolution/member boundary paired with the pre-plan compiler carrier it can affect. */
export class TemplateCompilerHookOperationTarget {
  readonly targetKind = TemplateCompilerOperationTargetKind.CompilerHook;
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly hookSet: TemplateCompilerHookSet,
    readonly operationStage: TemplateCompilerHookOperationStage,
    /** Null addresses whole-set membership/provider resolution; otherwise the exact ordered member boundary. */
    readonly entryOrdinal: number | null,
    /** Present only when the selected member retained an exact callable identity. */
    readonly callable: TemplateCompilerCallableReference | null,
    readonly actedOn: TemplateCompilerOccurrenceOperationTarget,
  ) {
    this.#familyAuthority = familyAuthority;
    if (
      entryOrdinal != null
      && (!Number.isSafeInteger(entryOrdinal) || entryOrdinal < 0 || entryOrdinal >= hookSet.entries.length)
    ) {
      throw new Error(`Compiler hook entry ordinal '${entryOrdinal}' is outside the retained hook set.`);
    }
    switch (operationStage) {
      case TemplateCompilerHookOperationStage.HookSetResolution:
        if (entryOrdinal != null || callable != null) {
          throw new Error('Whole-set compiler hook resolution cannot carry a member or callable.');
        }
        break;
      case TemplateCompilerHookOperationStage.ProviderResolution:
      case TemplateCompilerHookOperationStage.CallableInspection:
        if (entryOrdinal == null || callable != null) {
          throw new Error(`Compiler hook stage '${operationStage}' requires one member without a callable.`);
        }
        break;
      case TemplateCompilerHookOperationStage.Invocation:
        if (entryOrdinal == null || callable == null) {
          throw new Error('Compiler hook invocation requires one exact member and callable.');
        }
        break;
    }
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

export type TemplateCompilerOperationTarget =
  | TemplateCompilerOccurrenceOperationTarget
  | TemplateCompilerResourceOperationTarget
  | TemplateCompilerInstructionOperationTarget
  | TemplateCompilerCallableEffectOperationTarget
  | TemplateCompilerHookOperationTarget;

/** Family-owned compiler invocation lane, admitted before its eventual target plan exists. */
export class TemplateCompilerExecutionLaneReference {
  readonly #familyAuthority: object;
  #targetPlan: TemplateCompilerTargetPlan | null = null;

  constructor(
    familyAuthority: object,
    readonly localKey: string,
    /** Exact carrier/content pair passed to this compiler invocation. */
    readonly compilerCarrier: TemplateCompilerElementOccurrence,
    readonly compilerContent: TemplateCompilerFragmentOccurrence,
    readonly ordinal: number,
  ) {
    this.#familyAuthority = familyAuthority;
    if (localKey.length === 0) {
      throw new Error('Compiler invocation lane requires a non-empty key.');
    }
  }

  get targetPlan(): TemplateCompilerTargetPlan | null {
    return this.#targetPlan;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }

  bindTargetPlan(familyAuthority: object, targetPlan: TemplateCompilerTargetPlan): void {
    if (!this.isOwnedBy(familyAuthority)) {
      throw new Error(`Compiler execution lane '${this.localKey}' belongs to another family.`);
    }
    if (this.#targetPlan != null && this.#targetPlan !== targetPlan) {
      throw new Error(`Compiler execution lane '${this.localKey}' already owns another target plan.`);
    }
    if (targetPlan.localKey !== this.localKey) {
      throw new Error(
        `Compiler execution lane '${this.localKey}' cannot attach target plan '${targetPlan.localKey}'.`,
      );
    }
    this.#targetPlan = targetPlan;
  }
}

/** Pre-plan context whose authority is the exact carrier subtree of one compiler invocation. */
export class TemplateCompilerBootstrapContextReference {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly ordinal: number,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  get localKey(): string {
    return `${this.lane.localKey}:bootstrap`;
  }

  get compilerCarrier(): TemplateCompilerElementOccurrence {
    return this.lane.compilerCarrier;
  }

  get compilerContent(): TemplateCompilerFragmentOccurrence {
    return this.lane.compilerContent;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** Canonical pre-plan context admitted lazily when one invocation first executes a reached browser site. */
export class TemplateCompilerSiteExecutionContextReference {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly bootstrapClosure: TemplateCompilerInvocationBootstrapClosure,
    readonly ordinal: number,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  get localKey(): string {
    return `${this.lane.localKey}:site`;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** Canonical family-local reference to one exact structural target context. */
export class TemplateCompilerExecutionContextReference {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly targetContext: TemplateCompilerTargetContextPlan,
    readonly ordinal: number,
    readonly laneOrdinal: number,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  get localKey(): string {
    return this.targetContext.localKey;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

export type TemplateCompilerOperationContextReference =
  | TemplateCompilerBootstrapContextReference
  | TemplateCompilerSiteExecutionContextReference
  | TemplateCompilerExecutionContextReference;

/** Event-time authority retained while one semantic compiler boundary performs its mechanical work. */
export class TemplateCompilerPendingOperationAttempt {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly operationKey: string,
    readonly executionOrdinal: number,
    readonly context: TemplateCompilerOperationContextReference,
    readonly operationKind: TemplateCompilerOperationKind,
    readonly executionMechanism: TemplateCompilerOperationExecutionMechanism,
    readonly target: TemplateCompilerOperationTarget,
    readonly causeHandles: readonly ClaimEndpointHandle[],
    readonly producedProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly startForestMutationRevision: number,
    readonly laneOperationOrdinal: number,
    readonly siteExecutionDriver: TemplateCompilerSiteExecutionDriverReference | null,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  get lane(): TemplateCompilerExecutionLaneReference {
    return this.context.lane;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** One reached semantic compiler boundary in exact family execution order. */
export class TemplateCompilerOperation {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly operationKey: string,
    readonly executionOrdinal: number,
    readonly context: TemplateCompilerOperationContextReference,
    readonly operationKind: TemplateCompilerOperationKind,
    readonly executionMechanism: TemplateCompilerOperationExecutionMechanism,
    readonly target: TemplateCompilerOperationTarget,
    readonly completion: TemplateCompilerOperationCompletion,
    readonly mutationBatch: TemplateCompilerOperationMutationBatch,
    readonly causeHandles: readonly ClaimEndpointHandle[],
    readonly producedProductHandles: readonly ProductHandle[],
    readonly sourceAddressHandle: AddressHandle | null,
    readonly startForestMutationRevision: number,
    readonly endForestMutationRevision: number,
    readonly laneOperationOrdinal: number,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  get lane(): TemplateCompilerExecutionLaneReference {
    return this.context.lane;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** One committed scalar transition paired with its exact family-global operation boundary. */
export class TemplateCompilerAttributeValueTransition {
  constructor(
    readonly operation: TemplateCompilerOperation,
    readonly mutation: TemplateCompilerAttributeValueMutation,
  ) {}
}

export const enum TemplateCompilerBootstrapDriverKind {
  CompilerHooks = 'compiler-hooks',
  LocalTemplateExtraction = 'local-template-extraction',
}

/** Nominal capability held while one bootstrap driver owns all same-lane operation admission. */
export class TemplateCompilerBootstrapDriverReference {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly driverKind: TemplateCompilerBootstrapDriverKind,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** Input retained before one semantic compiler boundary begins mechanical execution. */
export interface TemplateCompilerOperationAttemptRequest {
  readonly operationKey: string;
  readonly context: TemplateCompilerOperationContextReference;
  readonly operationKind: TemplateCompilerOperationKind;
  readonly executionMechanism: TemplateCompilerOperationExecutionMechanism;
  readonly target: TemplateCompilerOperationTarget;
  readonly causeHandles: readonly ClaimEndpointHandle[];
  readonly producedProductHandles?: readonly ProductHandle[];
  readonly sourceAddressHandle?: AddressHandle | null;
  /** Exact same-lane bootstrap driver, when hook/local orchestration currently owns admission. */
  readonly bootstrapDriver?: TemplateCompilerBootstrapDriverReference;
  /** Exact family-exclusive site driver, when browser-site orchestration owns pre-plan admission. */
  readonly siteExecutionDriver?: TemplateCompilerSiteExecutionDriverReference;
}

/** Read-only view over the run-local execution topology owned by one compiler family session. */
export class TemplateCompilerExecutionSequence {
  constructor(
    private readonly familyAuthority: object,
    readonly familyKey: string,
    private readonly lanes: TemplateCompilerExecutionLaneReference[],
    private readonly bootstrapContexts: TemplateCompilerBootstrapContextReference[],
    private readonly siteContexts: TemplateCompilerSiteExecutionContextReference[],
    private readonly contexts: TemplateCompilerExecutionContextReference[],
    private readonly operations: TemplateCompilerOperation[],
    private readonly operationsByLane: Map<TemplateCompilerExecutionLaneReference, TemplateCompilerOperation[]>,
    private readonly operationsByContext: Map<TemplateCompilerOperationContextReference, TemplateCompilerOperation[]>,
  ) {}

  readLanes(): readonly TemplateCompilerExecutionLaneReference[] {
    return this.lanes;
  }

  readContexts(): readonly TemplateCompilerExecutionContextReference[] {
    return this.contexts;
  }

  readBootstrapContexts(): readonly TemplateCompilerBootstrapContextReference[] {
    return this.bootstrapContexts;
  }

  readSiteContexts(): readonly TemplateCompilerSiteExecutionContextReference[] {
    return this.siteContexts;
  }

  readOperations(): readonly TemplateCompilerOperation[] {
    return this.operations;
  }

  readLaneOperations(lane: TemplateCompilerExecutionLaneReference): readonly TemplateCompilerOperation[] {
    if (!lane.isOwnedBy(this.familyAuthority) || !this.operationsByLane.has(lane)) {
      throw new Error(`Compiler execution lane '${lane.localKey}' belongs to another family sequence.`);
    }
    return this.operationsByLane.get(lane)!;
  }

  readContextOperations(context: TemplateCompilerOperationContextReference): readonly TemplateCompilerOperation[] {
    if (!context.isOwnedBy(this.familyAuthority) || !this.operationsByContext.has(context)) {
      throw new Error(`Compiler execution context '${context.localKey}' belongs to another family sequence.`);
    }
    return this.operationsByContext.get(context)!;
  }
}

/** Exact transfer of one fully extracted local carrier from its parent bootstrap into a fresh child lane. */
export class TemplateCompilerExtractedInvocationTransfer {
  constructor(
    readonly extraction: TemplateCompilerExtractedLocalTemplate,
    readonly childLane: TemplateCompilerExecutionLaneReference,
  ) {}
}

/**
 * Session-owned capability proving that one invocation completed hooks and local discovery against a precise epoch.
 *
 * The forest epoch is event-time authority only. Later sibling or child work may legitimately advance the shared
 * forest, while this lane remains closed against further bootstrap operations.
 */
export class TemplateCompilerInvocationBootstrapClosure {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly hookBootstrap: TemplateCompilerHookBootstrapResult,
    readonly localExtraction: TemplateCompilerLocalExtractionResult,
    readonly forestMutationRevision: number,
    readonly laneOperationCount: number,
    readonly childLaneTransfers: readonly TemplateCompilerExtractedInvocationTransfer[],
  ) {
    this.#familyAuthority = familyAuthority;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/**
 * Immutable temporal authority for beginning one pre-plan site walk.
 *
 * Capturing a frontier is intentionally side-effect free: an observational cursor may reuse it while the retained
 * forest and operation frontiers remain unchanged. Only executable driver admission advances the invocation phase.
 */
export class TemplateCompilerSiteExecutionFrontier {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly bootstrapClosure: TemplateCompilerInvocationBootstrapClosure,
    readonly forestMutationRevision: number,
    readonly globalOperationCount: number,
    readonly laneOperationCount: number,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** Family-exclusive capability that advances currentness through one live pre-plan site walk. */
export class TemplateCompilerSiteExecutionDriverReference {
  readonly #familyAuthority: object;
  #expectedForestMutationRevision: number;
  #expectedGlobalOperationCount: number;
  #expectedLaneOperationCount: number;

  constructor(
    familyAuthority: object,
    readonly frontier: TemplateCompilerSiteExecutionFrontier,
    readonly context: TemplateCompilerSiteExecutionContextReference,
  ) {
    this.#familyAuthority = familyAuthority;
    this.#expectedForestMutationRevision = frontier.forestMutationRevision;
    this.#expectedGlobalOperationCount = frontier.globalOperationCount;
    this.#expectedLaneOperationCount = frontier.laneOperationCount;
  }

  get lane(): TemplateCompilerExecutionLaneReference {
    return this.context.lane;
  }

  get expectedForestMutationRevision(): number {
    return this.#expectedForestMutationRevision;
  }

  get expectedGlobalOperationCount(): number {
    return this.#expectedGlobalOperationCount;
  }

  get expectedLaneOperationCount(): number {
    return this.#expectedLaneOperationCount;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }

  advance(
    familyAuthority: object,
    forestMutationRevision: number,
    globalOperationCount: number,
    laneOperationCount: number,
  ): void {
    if (!this.isOwnedBy(familyAuthority)) {
      throw new Error(`Compiler site driver for '${this.lane.localKey}' belongs to another family.`);
    }
    if (
      forestMutationRevision < this.#expectedForestMutationRevision
      || globalOperationCount !== this.#expectedGlobalOperationCount + 1
      || laneOperationCount !== this.#expectedLaneOperationCount + 1
    ) {
      throw new Error(`Compiler site driver for '${this.lane.localKey}' cannot advance across an incoherent operation.`);
    }
    this.#expectedForestMutationRevision = forestMutationRevision;
    this.#expectedGlobalOperationCount = globalOperationCount;
    this.#expectedLaneOperationCount = laneOperationCount;
  }
}

/** Session-owned immutable endpoint of one released pre-plan site-operation prefix. */
export class TemplateCompilerSiteExecutionEndpointReceipt {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly execution: TemplateCompilerExecutionSession,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly bootstrapClosure: TemplateCompilerInvocationBootstrapClosure,
    readonly siteContext: TemplateCompilerSiteExecutionContextReference | null,
    readonly forestMutationRevision: number,
    readonly globalOperationCount: number,
    readonly laneOperationCount: number,
    readonly siteOperations: readonly TemplateCompilerOperation[],
  ) {
    if (
      authority !== siteExecutionEndpointAuthority
      || bootstrapClosure.lane !== lane
      || (siteContext != null && (
        siteContext.lane !== lane
        || siteContext.bootstrapClosure !== bootstrapClosure
      ))
      || siteOperations.length !== laneOperationCount - bootstrapClosure.laneOperationCount
      || siteOperations.some((operation) =>
        operation.lane !== lane
        || operation.context !== siteContext
      )
    ) {
      throw new Error('Template compiler site endpoint lost lane, context, or operation-prefix authority.');
    }
    this.#authority = authority;
  }

  isOwnedBy(
    execution: TemplateCompilerExecutionSession,
    lane: TemplateCompilerExecutionLaneReference,
  ): boolean {
    return this.#authority === siteExecutionEndpointAuthority
      && this.execution === execution
      && this.lane === lane;
  }
}

/** Fully validated family attachment while allocation handles and structural ownership remain uncommitted. */
export class TemplateCompilerContextFamilyTargetAttachmentPreparation {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly execution: TemplateCompilerExecutionSession,
    readonly target: TemplateCompilerContextFamilyTargetPlanPreparation,
    readonly schedule: TemplateCompilerContextFamilyStructuralSchedulePreparation,
    readonly structuralExecution: TemplateCompilerStructuralExecutionSession,
    readonly contexts: readonly TemplateCompilerExecutionContextReference[],
    readonly operationSchedule: TemplateCompilerContextFamilyOperationSchedule,
    readonly adoptedProcessContent: readonly (TemplateCompilerConsumedNodeDisposition | TemplateCompilerConsumedAttributeDisposition)[],
    readonly forestMutationRevision: number,
    readonly globalOperationCount: number,
    readonly laneOperationCount: number,
  ) {
    const rows = target.allocation.rows;
    const lane = rows.receipt.endpoint.lane;
    const targetContexts = target.targetPlan.readContexts();
    const globalContextBase = contexts[0]?.ordinal ?? execution.sequence.readContexts().length;
    const scheduledProcessRemovals = schedule.processContentExecutionOrder;
    if (
      authority !== contextFamilyTargetAttachmentPreparationAuthority
      || schedule.target !== target
      || structuralExecution.forest !== execution.forest
      || structuralExecution.mutationAuthority !== execution.mutationAuthority
      || !structuralExecution.readTargetPlans().includes(target.targetPlan)
      || globalContextBase < execution.sequence.readContexts().length
      || contexts.length !== targetContexts.length
      || contexts.some((context, ordinal) =>
        context.lane !== lane
        || context.targetContext !== targetContexts[ordinal]
        || context.ordinal !== globalContextBase + ordinal
        || context.laneOrdinal !== ordinal
      )
      || adoptedProcessContent.length !== scheduledProcessRemovals.length
      || adoptedProcessContent.some((disposition, ordinal) => {
        const entry = scheduledProcessRemovals[ordinal];
        return entry == null || ('node' in disposition ? disposition.node : disposition.attribute)
          !== (entry.removal instanceof TemplateCompilerAttributeDetachmentMutation ? entry.removal.attribute : entry.removal.occurrence)
          || disposition.context !== entry.contextMapping.targetContext;
      })
      || !operationSchedule.isModuleConstructed()
      || operationSchedule.structural !== schedule
      || !sameOccurrences(operationSchedule.contexts, contexts)
      || forestMutationRevision !== execution.forest.mutationRevision
      || globalOperationCount !== execution.sequence.readOperations().length
      || laneOperationCount !== execution.sequence.readLaneOperations(lane).length
    ) {
      throw new Error('Prepared family target attachment lost schedule, structure, context, or frontier authority.');
    }
    this.#authority = authority;
  }

  isModuleConstructed(): boolean {
    return this.#authority === contextFamilyTargetAttachmentPreparationAuthority;
  }

  isCurrent(): boolean {
    return this.isModuleConstructed()
      && this.execution.contextFamilyTargetAttachmentPreparationIsCurrent(this);
  }
}

/** Installed family target/structural ownership backed by the atomically committed allocation snapshot. */
export class TemplateCompilerContextFamilyTargetAttachment {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly preparation: TemplateCompilerContextFamilyTargetAttachmentPreparation,
    readonly committedAllocation: TemplateCompilerLiveAllocationSnapshot,
  ) {
    this.#authority = authority;
  }

  isModuleConstructed(): boolean {
    return this.#authority === contextFamilyTargetAttachmentAuthority;
  }

  isCurrent(): boolean {
    return this.isModuleConstructed()
      && this.preparation.execution.contextFamilyTargetAttachmentIsCurrent(this);
  }

  get execution(): TemplateCompilerExecutionSession {
    return this.preparation.execution;
  }

  get target(): TemplateCompilerContextFamilyTargetPlanPreparation {
    return this.preparation.target;
  }

  get schedule(): TemplateCompilerContextFamilyStructuralSchedulePreparation {
    return this.preparation.schedule;
  }

  get structuralExecution(): TemplateCompilerStructuralExecutionSession {
    return this.preparation.structuralExecution;
  }

  get contexts(): readonly TemplateCompilerExecutionContextReference[] {
    return this.preparation.contexts;
  }

  get operationSchedule(): TemplateCompilerContextFamilyOperationSchedule {
    return this.preparation.operationSchedule;
  }
}

/** Terminal proof that one attached context family realized its complete normalized structural schedule. */
export class TemplateCompilerContextFamilyTargetExecutionClosure {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly attachment: TemplateCompilerContextFamilyTargetAttachment,
    readonly forestMutationRevision: number,
    readonly globalOperationCount: number,
    readonly laneOperationCount: number,
  ) {
    if (authority !== contextFamilyTargetExecutionClosureAuthority) {
      throw new Error('Context-family target-execution closures are module-constructed capabilities.');
    }
    this.#authority = authority;
  }

  isModuleConstructed(): boolean {
    return this.#authority === contextFamilyTargetExecutionClosureAuthority;
  }
}

/** Whether a reached attribute's current scalar is fully explained by the committed execution ledger. */
export const enum TemplateCompilerReachedAttributeScalarState {
  Exact = 'exact',
  /** Forest writes outnumber the committed scalar transitions retained for this occurrence. */
  UnledgeredScalarWriteRevision = 'unledgered-scalar-write-revision',
  /** The live forest value differs from the last value explained by committed compiler operations. */
  UnledgeredCurrentValue = 'unledgered-current-value',
  /** One indexed transition does not continue the preceding browser/generated or compiler value. */
  IncoherentTransitionHistory = 'incoherent-transition-history',
}

/**
 * Family-owned immutable event-time scalar receipt for one attribute reached after exact invocation bootstrap.
 *
 * Input and generation are independent axes: a seeded input has only input authority, a pure generated attribute has
 * only generation authority, and a generated clone may carry both. Owner and ordinal identify the capture event; later
 * live placement or topology requires a separate cursor proof.
 */
export class TemplateCompilerReachedAttributeScalarReceipt {
  readonly #familyAuthority: object;

  constructor(
    familyAuthority: object,
    readonly state: TemplateCompilerReachedAttributeScalarState,
    readonly lane: TemplateCompilerExecutionLaneReference,
    readonly bootstrapClosure: TemplateCompilerInvocationBootstrapClosure,
    readonly siteExecutionContext: TemplateCompilerSiteExecutionContextReference | null,
    readonly owner: TemplateCompilerElementOccurrence,
    readonly attribute: TemplateCompilerAttributeOccurrence,
    readonly liveOrdinal: number,
    readonly qualifiedName: string,
    readonly namespaceUri: string | null,
    readonly prefix: string | null,
    readonly inputIdentityKey: IdentityHandle | null,
    readonly inputReference: TemplateCompilerAttributeOccurrence['inputReference'],
    readonly generation: TemplateCompilerOccurrenceGeneration | null,
    readonly initialValue: string,
    readonly replayedValue: string,
    readonly currentValue: string,
    readonly scalarWriteRevision: number,
    readonly transitions: readonly TemplateCompilerAttributeValueTransition[],
    readonly forestMutationRevision: number,
    readonly globalOperationCount: number,
    readonly laneOperationCount: number,
  ) {
    this.#familyAuthority = familyAuthority;
  }

  isExact(): boolean {
    return this.state === TemplateCompilerReachedAttributeScalarState.Exact;
  }

  isOwnedBy(familyAuthority: object): boolean {
    return this.#familyAuthority === familyAuthority;
  }
}

/** Run-local parsing/query services supplied by the opt-in browser compiler boundary. */
export interface TemplateCompilerDomServices {
  readonly parse: typeof parseBrowserTemplateContextualFragmentDraft;
  readonly serialize: typeof serializeBrowserTemplateInnerHtml;
  readonly query: typeof queryTemplateCompilerDescendantElements;
}

/**
 * Product-free forest-first owner for one exact compiler family/cohort invocation.
 *
 * Invocation lanes and bootstrap effects exist before target plans. Sealed plans and structural contexts attach only
 * after the hook/local pre-walk phase closes. Lanes may interleave in one global order, while open, refused, and abrupt
 * boundaries terminate only the affected exact lane.
 */
export class TemplateCompilerExecutionSession {
  // Source hooks can branch or copy data from a value that survives unchanged. Such an input
  // cannot safely be substituted after compilation. The evidence dies with this execution.
  private readonly observedAttributes = new WeakSet<TemplateCompilerAttributeOccurrence>();

  observeHookAttribute(attribute: TemplateCompilerAttributeOccurrence): void {
    this.observedAttributes.add(attribute);
  }

  wasObservedByHook(attribute: TemplateCompilerAttributeOccurrence): boolean {
    return this.observedAttributes.has(attribute);
  }

  private readonly projectionSlotConsumptions = new Map<TemplateCompilerProjectionSlotConsumptionReceipt, {
    readonly operation: TemplateCompilerOperation;
    readonly mutation: TemplateCompilerAttributeDetachmentMutation;
  }>();
  /** Compatibility entry for already-planned structural replay. New compiler execution starts with `createForForest`. */
  static create(
    familyKey: string,
    structuralExecution: TemplateCompilerStructuralExecutionSession,
  ): TemplateCompilerExecutionSession {
    if (compilerExecutionForests.has(structuralExecution.forest)) {
      throw new Error('Compiler occurrence forest already owns an ordered execution session.');
    }
    const session = new TemplateCompilerExecutionSession(
      familyKey,
      structuralExecution.forest,
      structuralExecution.mutationAuthority,
      true,
    );
    compilerExecutionForests.add(structuralExecution.forest);
    session.attachStructuralExecution(structuralExecution);
    return session;
  }

  static createForForest(
    familyKey: string,
    forest: TemplateCompilerOccurrenceForest,
    domServices: TemplateCompilerDomServices | null = null,
  ): TemplateCompilerExecutionSession {
    if (compilerExecutionForests.has(forest)) {
      throw new Error('Compiler occurrence forest already owns an ordered execution session.');
    }
    const session = new TemplateCompilerExecutionSession(familyKey, forest, null, false, domServices);
    compilerExecutionForests.add(forest);
    return session;
  }

  readonly sequence: TemplateCompilerExecutionSequence;
  private readonly familyAuthority = {};
  private readonly lanes: TemplateCompilerExecutionLaneReference[] = [];
  private readonly lanesByTargetPlan = new Map<TemplateCompilerTargetPlan, TemplateCompilerExecutionLaneReference>();
  private readonly lanesByLocalKey = new Map<string, TemplateCompilerExecutionLaneReference>();
  private readonly lanesByCompilerCarrier = new Map<
    TemplateCompilerElementOccurrence,
    TemplateCompilerExecutionLaneReference
  >();
  private readonly lanesByCompilerContent = new Map<
    TemplateCompilerFragmentOccurrence,
    TemplateCompilerExecutionLaneReference
  >();
  private readonly extractedLanesByOperation = new Map<
    TemplateCompilerOperation,
    TemplateCompilerExecutionLaneReference
  >();
  private readonly bootstrapContexts: TemplateCompilerBootstrapContextReference[] = [];
  private readonly bootstrapContextsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerBootstrapContextReference
  >();
  private readonly invocationPhases = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerInvocationPhase
  >();
  private readonly preparedContextFamilyAttachments = new WeakMap<
    TemplateCompilerContextFamilyTargetPlanPreparation,
    TemplateCompilerContextFamilyTargetAttachmentPreparation
  >();
  private readonly preparedContextFamilyAttachmentsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerContextFamilyTargetAttachmentPreparation
  >();
  private readonly contextFamilyAttachments = new WeakMap<
    TemplateCompilerContextFamilyTargetPlanPreparation,
    TemplateCompilerContextFamilyTargetAttachment
  >();
  private readonly contextFamilyAttachmentsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerContextFamilyTargetAttachment
  >();
  private readonly contextFamilyTargetClosuresByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerContextFamilyTargetExecutionClosure
  >();
  private readonly bootstrapClosuresByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerInvocationBootstrapClosure
  >();
  private readonly activeBootstrapDriversByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerBootstrapDriverReference
  >();
  private readonly siteContexts: TemplateCompilerSiteExecutionContextReference[] = [];
  private readonly siteContextsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerSiteExecutionContextReference
  >();
  private activeSiteExecutionDriver: TemplateCompilerSiteExecutionDriverReference | null = null;
  private readonly contexts: TemplateCompilerExecutionContextReference[] = [];
  private readonly contextsByTargetContext = new Map<
    TemplateCompilerTargetContextPlan,
    TemplateCompilerExecutionContextReference
  >();
  private readonly contextsByLocalKey = new Map<string, TemplateCompilerExecutionContextReference>();
  private readonly contextsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerExecutionContextReference[]
  >();
  private readonly operations: TemplateCompilerOperation[] = [];
  private readonly operationsByKey = new Map<string, TemplateCompilerOperation>();
  private readonly operationsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerOperation[]
  >();
  private readonly operationsByContext = new Map<
    TemplateCompilerOperationContextReference,
    TemplateCompilerOperation[]
  >();
  private readonly attributeValueTransitionsByAttribute = new Map<
    TemplateCompilerAttributeOccurrence,
    TemplateCompilerAttributeValueTransition[]
  >();
  private attributeValueTransitionCount = 0;
  private readonly producedProducts = new Map<ProductHandle, TemplateCompilerOperation>();
  private readonly terminalOperationsByLane = new Map<
    TemplateCompilerExecutionLaneReference,
    TemplateCompilerOperation
  >();
  private structuralFamily: TemplateCompilerStructuralExecutionSession | null = null;
  private pendingAttempt: TemplateCompilerPendingOperationAttempt | null = null;
  private pendingMutationOverlay: TemplateCompilerPendingMutationOverlay | null = null;
  private pendingAuthorityBatch: TemplateCompilerPendingMutationBatch | null = null;
  private sealed = false;

  private constructor(
    readonly familyKey: string,
    readonly forest: TemplateCompilerOccurrenceForest,
    mutationAuthority: TemplateCompilerForestMutationAuthority | null,
    private readonly legacyStructuralCompatibility: boolean,
    readonly domServices: TemplateCompilerDomServices | null = null,
  ) {
    if (familyKey.length === 0) {
      throw new Error('Compiler execution family requires a non-empty key.');
    }
    this.mutationAuthority = mutationAuthority
      ?? TemplateCompilerForestMutationAuthority.createForExecution(forest, this.familyAuthority);
    this.mutationAuthority.claimExecutionOwner(this.familyAuthority);
    this.sequence = new TemplateCompilerExecutionSequence(
      this.familyAuthority,
      familyKey,
      this.lanes,
      this.bootstrapContexts,
      this.siteContexts,
      this.contexts,
      this.operations,
      this.operationsByLane,
      this.operationsByContext,
    );
  }

  /** Forest-first mutation/generation authority later borrowed by structural replay. */
  readonly mutationAuthority: TemplateCompilerForestMutationAuthority;

  get structuralExecution(): TemplateCompilerStructuralExecutionSession | null {
    return this.structuralFamily;
  }

  /** Attach the first structural target plan to this already-owned forest authority. */
  createStructuralExecution(
    targetPlan: TemplateCompilerTargetPlan,
  ): TemplateCompilerStructuralExecutionSession {
    this.requireMutable();
    this.requireNoPendingAttempt('create structural execution');
    this.requireNoActiveSiteExecutionDriver('create structural execution');
    this.requireLegacyStructuralCompatibility('create structural execution');
    if (this.structuralFamily != null) {
      throw new Error('Compiler execution family already owns structural execution.');
    }
    const structuralExecution = TemplateCompilerStructuralExecutionSession.createBorrowing(
      this.forest,
      targetPlan,
      this.mutationAuthority,
    );
    this.attachStructuralExecution(structuralExecution);
    return structuralExecution;
  }

  attachStructuralExecution(structuralExecution: TemplateCompilerStructuralExecutionSession): void {
    this.requireMutable();
    this.requireNoPendingAttempt('attach structural execution');
    this.requireNoActiveSiteExecutionDriver('attach structural execution');
    this.requireLegacyStructuralCompatibility('attach structural execution');
    if (this.structuralFamily === structuralExecution) return;
    if (this.structuralFamily != null) {
      throw new Error('Compiler execution family already owns another structural execution session.');
    }
    if (compilerExecutionStructuralFamilies.has(structuralExecution)) {
      throw new Error('Compiler structural execution family already owns an ordered execution session.');
    }
    if (structuralExecution.forest !== this.forest) {
      throw new Error('Compiler structural execution belongs to another occurrence forest.');
    }
    if (structuralExecution.mutationAuthority !== this.mutationAuthority) {
      throw new Error('Compiler structural execution borrowed another forest mutation authority.');
    }
    this.structuralFamily = structuralExecution;
    compilerExecutionStructuralFamilies.add(structuralExecution);
  }

  /** Prepare a family target/schedule attachment without exposing allocation handles or claiming structural state. */
  prepareContextFamilyTargetAttachment(
    target: TemplateCompilerContextFamilyTargetPlanPreparation,
    schedule: TemplateCompilerContextFamilyStructuralSchedulePreparation,
  ): TemplateCompilerContextFamilyTargetAttachmentPreparation {
    const existing = this.preparedContextFamilyAttachments.get(target) ?? null;
    if (existing != null) return existing;
    this.requireMutable();
    this.requireNoPendingAttempt('prepare a context-family target attachment');
    this.requireNoActiveSiteExecutionDriver('prepare a context-family target attachment');
    const rows = target.allocation.rows;
    const receipt = rows.receipt;
    const lane = receipt.endpoint.lane;
    const targetPlan = target.targetPlan;
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (
      !target.isModuleConstructed()
      || !target.isCurrent()
      || !schedule.isModuleConstructed()
      || !schedule.isCurrent()
      || schedule.target !== target
      || receipt.traversal.audit.transcript.binding.execution !== this
      || receipt.traversal.audit.transcript.binding.lane !== lane
      || !this.siteExecutionEndpointIsCurrent(receipt.endpoint)
      || this.structuralFamily != null
      || lane.targetPlan != null
      || targetPlan.localKey !== lane.localKey
      || !targetPlan.isSealed
      || this.lanesByTargetPlan.has(targetPlan)
      || this.preparedContextFamilyAttachmentsByLane.has(lane)
      || this.contextFamilyAttachmentsByLane.has(lane)
      || (this.contextsByLane.get(lane)?.length ?? 0) !== 0
      || targetPlan.readContexts().some((context) =>
        this.contextsByLocalKey.has(context.localKey)
        || this.contextsByTargetContext.has(context)
      )
    ) {
      throw new Error(`Context-family target plan '${targetPlan.localKey}' cannot prepare attachment.`);
    }
    targetPlan.assertCoherent();
    const structuralExecution = TemplateCompilerStructuralExecutionSession.prepareBorrowing(
      this.forest,
      targetPlan,
      this.mutationAuthority,
      receipt.traversal.contexts.flatMap((context) => context.exclusions),
      this.sequence.readLaneOperations(lane),
      targetPlan.sourceNodes,
    );
    structuralExecution.admitCompilerExtractedDetachedNodes(
      receipt.traversal.audit.transcript.binding.bootstrapClosure.localExtraction.operations.flatMap((operation) =>
        operation.mutationBatch.nodeDetachmentMutations.map((mutation) => mutation.node)
      ),
    );
    structuralExecution.admitCompilerExtractedDetachedAttributes(
      receipt.traversal.audit.transcript.binding.bootstrapClosure.localExtraction.operations.flatMap((operation) =>
        operation.mutationBatch.attributeDetachmentMutations.map((mutation) => mutation.attribute)
      ),
    );
    const adoptedProcessContent = this.adoptCommittedSiteMutations(structuralExecution, schedule);
    const globalContextBase = this.contexts.length;
    const contexts = targetPlan.readContexts().map((targetContext, ordinal) =>
      new TemplateCompilerExecutionContextReference(
        this.familyAuthority,
        lane,
        targetContext,
        globalContextBase + ordinal,
        ordinal,
      )
    );
    const operationSchedule = buildTemplateCompilerContextFamilyOperationSchedule(schedule, contexts);
    const preparation = new TemplateCompilerContextFamilyTargetAttachmentPreparation(
      contextFamilyTargetAttachmentPreparationAuthority,
      this,
      target,
      schedule,
      structuralExecution,
      contexts,
      operationSchedule,
      adoptedProcessContent,
      this.forest.mutationRevision,
      this.operations.length,
      this.operationsByLane.get(lane)!.length,
    );
    this.preparedContextFamilyAttachments.set(target, preparation);
    this.preparedContextFamilyAttachmentsByLane.set(lane, preparation);
    return preparation;
  }

  /** Final fallible allocation commit followed by no-new-semantics installation of the prepared family attachment. */
  commitPreparedContextFamilyTargetAttachment(
    preparation: TemplateCompilerContextFamilyTargetAttachmentPreparation,
  ): TemplateCompilerContextFamilyTargetAttachment {
    const target = preparation.target;
    const existing = this.contextFamilyAttachments.get(target) ?? null;
    if (existing != null) return existing;
    if (!this.contextFamilyTargetAttachmentPreparationIsCurrent(preparation)) {
      throw new Error('Context-family target attachment preparation is foreign or stale.');
    }
    const allocation = target.allocation;
    const committedAllocation = allocation.preparedAllocation.ledger.commitPrepared(
      allocation.preparedAllocation,
    );
    const attachment = new TemplateCompilerContextFamilyTargetAttachment(
      contextFamilyTargetAttachmentAuthority,
      preparation,
      committedAllocation,
    );

    // Allocation commit above is the final fallible gate. Everything below installs prevalidated object identity.
    TemplateCompilerStructuralExecutionSession.commitPreparedBorrowing(preparation.structuralExecution);
    this.structuralFamily = preparation.structuralExecution;
    compilerExecutionStructuralFamilies.add(preparation.structuralExecution);
    const lane = allocation.rows.receipt.endpoint.lane;
    lane.bindTargetPlan(this.familyAuthority, target.targetPlan);
    this.lanesByTargetPlan.set(target.targetPlan, lane);
    const laneContexts = this.contextsByLane.get(lane)!;
    for (const context of preparation.contexts) {
      this.contexts.push(context);
      laneContexts.push(context);
      this.contextsByTargetContext.set(context.targetContext, context);
      this.contextsByLocalKey.set(context.localKey, context);
      this.operationsByContext.set(context, []);
    }
    this.invocationPhases.set(lane, TemplateCompilerInvocationPhase.TargetExecution);
    this.preparedContextFamilyAttachments.delete(target);
    this.preparedContextFamilyAttachmentsByLane.delete(lane);
    this.contextFamilyAttachments.set(target, attachment);
    this.contextFamilyAttachmentsByLane.set(lane, attachment);
    return attachment;
  }

  /** Commit one later extracted-lane family into the existing shared structural execution. */
  commitAdditionalContextFamilyTargetAttachment(
    target: TemplateCompilerContextFamilyTargetPlanPreparation,
    schedule: TemplateCompilerContextFamilyStructuralSchedulePreparation,
  ): TemplateCompilerContextFamilyTargetAttachment {
    const existing = this.contextFamilyAttachments.get(target) ?? null;
    if (existing != null) return existing;
    this.requireMutable();
    this.requireNoPendingAttempt('commit an additional context-family target attachment');
    this.requireNoActiveSiteExecutionDriver('commit an additional context-family target attachment');
    const structuralExecution = this.structuralFamily;
    const rows = target.allocation.rows;
    const receipt = rows.receipt;
    const lane = receipt.endpoint.lane;
    const targetPlan = target.targetPlan;
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (
      structuralExecution == null
      || !target.isModuleConstructed()
      || !target.isCurrent()
      || !schedule.isModuleConstructed()
      || !schedule.isCurrent()
      || schedule.target !== target
      || receipt.traversal.audit.transcript.binding.execution !== this
      || receipt.traversal.audit.transcript.binding.lane !== lane
      || !this.siteExecutionEndpointIsCurrent(receipt.endpoint)
      || lane.ordinal === 0
      || lane.targetPlan != null
      || targetPlan.localKey !== lane.localKey
      || !targetPlan.isSealed
      || this.lanesByTargetPlan.has(targetPlan)
      || this.contextFamilyAttachmentsByLane.has(lane)
      || (this.contextsByLane.get(lane)?.length ?? 0) !== 0
      || targetPlan.readContexts().some((context) =>
        this.contextsByLocalKey.has(context.localKey)
        || this.contextsByTargetContext.has(context)
      )
    ) {
      throw new Error(`Additional context-family target plan '${targetPlan.localKey}' cannot attach.`);
    }
    targetPlan.assertCoherent();
    structuralExecution.admitSubtreeExclusions(receipt.traversal.contexts.flatMap((context) => context.exclusions));
    structuralExecution.admitCompilerExtractedDetachedNodes(
      receipt.traversal.audit.transcript.binding.bootstrapClosure.localExtraction.operations.flatMap((operation) =>
        operation.mutationBatch.nodeDetachmentMutations.map((mutation) => mutation.node)
      ),
    );
    structuralExecution.admitCompilerExtractedDetachedAttributes(
      receipt.traversal.audit.transcript.binding.bootstrapClosure.localExtraction.operations.flatMap((operation) =>
        operation.mutationBatch.attributeDetachmentMutations.map((mutation) => mutation.attribute)
      ),
    );
    structuralExecution.admitCompilerSourceOperations(this.sequence.readLaneOperations(lane), targetPlan.sourceNodes);
    structuralExecution.assertCanAdmitTargetPlan(targetPlan);
    structuralExecution.assertCanAdoptExtractedInvocationContextStructure(
      targetPlan.root,
      lane.compilerCarrier,
      lane.compilerContent,
      [targetPlan.root.owner.productHandle],
    );
    const globalContextBase = this.contexts.length;
    const contexts = targetPlan.readContexts().map((targetContext, ordinal) =>
      new TemplateCompilerExecutionContextReference(
        this.familyAuthority,
        lane,
        targetContext,
        globalContextBase + ordinal,
        ordinal,
      )
    );
    const operationSchedule = buildTemplateCompilerContextFamilyOperationSchedule(schedule, contexts);

    // The prepared allocation is the final fallible boundary. Remaining installation spends prevalidated identities.
    const allocation = target.allocation;
    const committedAllocation = allocation.preparedAllocation.ledger.commitPrepared(
      allocation.preparedAllocation,
    );
    structuralExecution.admitTargetPlan(targetPlan);
    const adoptedProcessContent = this.adoptCommittedSiteMutations(structuralExecution, schedule);
    structuralExecution.adoptExtractedInvocationContextStructure(
      targetPlan.root,
      lane.compilerCarrier,
      lane.compilerContent,
      [targetPlan.root.owner.productHandle],
    );
    const preparation = new TemplateCompilerContextFamilyTargetAttachmentPreparation(
      contextFamilyTargetAttachmentPreparationAuthority,
      this,
      target,
      schedule,
      structuralExecution,
      contexts,
      operationSchedule,
      adoptedProcessContent,
      this.forest.mutationRevision,
      this.operations.length,
      this.operationsByLane.get(lane)!.length,
    );
    const attachment = new TemplateCompilerContextFamilyTargetAttachment(
      contextFamilyTargetAttachmentAuthority,
      preparation,
      committedAllocation,
    );
    lane.bindTargetPlan(this.familyAuthority, targetPlan);
    this.lanesByTargetPlan.set(targetPlan, lane);
    const laneContexts = this.contextsByLane.get(lane)!;
    for (const context of contexts) {
      this.contexts.push(context);
      laneContexts.push(context);
      this.contextsByTargetContext.set(context.targetContext, context);
      this.contextsByLocalKey.set(context.localKey, context);
      this.operationsByContext.set(context, []);
    }
    this.invocationPhases.set(lane, TemplateCompilerInvocationPhase.TargetExecution);
    this.contextFamilyAttachments.set(target, attachment);
    this.contextFamilyAttachmentsByLane.set(lane, attachment);
    return attachment;
  }

  private adoptCommittedSiteMutations(
    structural: TemplateCompilerStructuralExecutionSession,
    schedule: TemplateCompilerContextFamilyStructuralSchedulePreparation,
  ): (TemplateCompilerConsumedNodeDisposition | TemplateCompilerConsumedAttributeDisposition)[] {
    const hooks: (TemplateCompilerConsumedNodeDisposition | TemplateCompilerConsumedAttributeDisposition)[] = [];
    const adoptions: { operationOrdinal: number; mutationOrdinal: number; apply(): void }[] = [];
    schedule.processContentExecutionOrder.forEach((entry, index) => {
      const mutation = entry.removal instanceof TemplateCompilerAttributeDetachmentMutation
        ? entry.removal : entry.removal.mutation;
      adoptions.push({
        operationOrdinal: entry.result.operation.executionOrdinal,
        mutationOrdinal: mutation.eventOrdinal,
        apply: () => {
          hooks[index] = entry.removal instanceof TemplateCompilerAttributeDetachmentMutation
            ? structural.adoptCommittedProcessContentAttributeRemoval(
                entry.contextMapping.targetContext, entry.hydrateElement.instruction, entry.result, entry.removal,
              )
            : structural.adoptCommittedProcessContentRemoval(
                entry.contextMapping.targetContext, entry.hydrateElement.instruction, entry.result, entry.removal, entry.removalOrdinal,
              );
        },
      });
    });
    for (const projection of schedule.projectionExecutionOrder) {
      for (const consumption of projection.event.preparation.slotConsumptions) {
        const committed = this.readProjectionSlotConsumption(consumption);
        if (committed == null || committed.operation !== projection.event.slotOperation) {
          throw new Error('Projection slot has no matching committed site operation.');
        }
        adoptions.push({
          operationOrdinal: committed.operation.executionOrdinal,
          mutationOrdinal: committed.mutation.eventOrdinal,
          apply: () => {
            structural.adoptCommittedProjectionSlotConsumption(
              projection.ownerContext.targetContext, projection.hydrateElement.instruction,
              consumption, committed.operation, committed.mutation,
            );
          },
        });
      }
    }
    adoptions.sort((left, right) => left.operationOrdinal - right.operationOrdinal || left.mutationOrdinal - right.mutationOrdinal);
    for (const adoption of adoptions) adoption.apply();
    return hooks;
  }

  contextFamilyTargetAttachmentPreparationIsCurrent(
    preparation: TemplateCompilerContextFamilyTargetAttachmentPreparation,
  ): boolean {
    const target = preparation.target;
    const allocation = target.allocation;
    const rows = allocation.rows;
    const lane = rows.receipt.endpoint.lane;
    const counts = allocation.preparedAllocation.ledger.namespace.readReservationCounts();
    const expectedCounts = allocation.namespaceCountsBefore;
    return preparation.isModuleConstructed()
      && preparation.execution === this
      && !this.sealed
      && this.pendingAttempt == null
      && this.activeSiteExecutionDriver == null
      && this.preparedContextFamilyAttachments.get(target) === preparation
      && this.preparedContextFamilyAttachmentsByLane.get(lane) === preparation
      && !this.contextFamilyAttachmentsByLane.has(lane)
      && target.isCurrent()
      && preparation.schedule.isCurrent()
      && TemplateCompilerStructuralExecutionSession.preparedBorrowingIsCurrent(
        preparation.structuralExecution,
      )
      && this.structuralFamily == null
      && lane.targetPlan == null
      && this.siteExecutionEndpointIsCurrent(rows.receipt.endpoint)
      && this.forest.mutationRevision === preparation.forestMutationRevision
      && this.operations.length === preparation.globalOperationCount
      && this.operationsByLane.get(lane)?.length === preparation.laneOperationCount
      && counts.semanticSlots === expectedCounts.semanticSlots
      && counts.productHandles === expectedCounts.productHandles
      && counts.identityHandles === expectedCounts.identityHandles
      && counts.addressHandles === expectedCounts.addressHandles;
  }

  contextFamilyTargetAttachmentIsCurrent(
    attachment: TemplateCompilerContextFamilyTargetAttachment,
  ): boolean {
    const target = attachment.target;
    const rows = target.allocation.rows;
    const lane = rows.receipt.endpoint.lane;
    return attachment.isModuleConstructed()
      && attachment.execution === this
      && !this.sealed
      && this.pendingAttempt == null
      && this.activeSiteExecutionDriver == null
      && this.contextFamilyAttachments.get(target) === attachment
      && this.contextFamilyAttachmentsByLane.get(lane) === attachment
      && this.structuralFamily === attachment.structuralExecution
      && lane.targetPlan === target.targetPlan
      && this.invocationPhases.get(lane) === TemplateCompilerInvocationPhase.TargetExecution
      && this.forest.mutationRevision === attachment.preparation.forestMutationRevision
      && this.operations.length === attachment.preparation.globalOperationCount
      && this.operationsByLane.get(lane)?.length === attachment.preparation.laneOperationCount
      && attachment.committedAllocation.prepared === target.allocation.preparedAllocation
      && attachment.committedAllocation.isCurrent()
      && rows.receipt.compilerReads.every((read) => read.validate().isCurrent);
  }

  /** Close one attached context family only after its complete normalized structural schedule is exact. */
  closeContextFamilyTargetExecution(
    attachment: TemplateCompilerContextFamilyTargetAttachment,
  ): TemplateCompilerContextFamilyTargetExecutionClosure {
    const lane = attachment.target.allocation.rows.receipt.endpoint.lane;
    const existing = this.contextFamilyTargetClosuresByLane.get(lane) ?? null;
    if (existing != null) {
      if (existing.attachment !== attachment) {
        throw new Error(`Compiler invocation lane '${lane.localKey}' already closed another context family.`);
      }
      return existing;
    }
    this.requireMutable();
    this.requireNoPendingAttempt('close context-family target execution');
    this.requireNoActiveSiteExecutionDriver('close context-family target execution');
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (
      !attachment.isModuleConstructed()
      || attachment.execution !== this
      || this.contextFamilyAttachmentsByLane.get(lane) !== attachment
      || this.structuralFamily !== attachment.structuralExecution
      || lane.targetPlan !== attachment.target.targetPlan
      || this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.TargetExecution
    ) {
      throw new Error(`Context-family target attachment '${lane.localKey}' is foreign or no longer executable.`);
    }
    this.assertContextFamilyTargetExecutionComplete(attachment);
    const closure = new TemplateCompilerContextFamilyTargetExecutionClosure(
      contextFamilyTargetExecutionClosureAuthority,
      attachment,
      this.forest.mutationRevision,
      this.operations.length,
      this.operationsByLane.get(lane)!.length,
    );
    this.contextFamilyTargetClosuresByLane.set(lane, closure);
    this.invocationPhases.set(lane, TemplateCompilerInvocationPhase.TargetClosed);
    return closure;
  }

  get isSealed(): boolean {
    return this.sealed;
  }

  readPendingAttempt(): TemplateCompilerPendingOperationAttempt | null {
    return this.pendingAttempt;
  }

  /** Apply the document adoption performed when JIT moves a reached subtree into generated template content. */
  adoptSiteNodeDocuments(
    driver: TemplateCompilerSiteExecutionDriverReference,
    nodes: readonly TemplateCompilerNodeOccurrence[],
    causeHandles: readonly ClaimEndpointHandle[],
    sourceAddressHandle: AddressHandle | null,
  ): TemplateCompilerOperation | null {
    this.assertCurrentSiteExecutionDriver(driver);
    for (const node of nodes) this.requireOccurrenceContext(driver.context, node);
    const target = nodes.find(node => this.forest.ownerDocumentFor(node) !== 'platform');
    if (target == null) return null;
    const attempt = this.beginOperation({
      operationKey: `${driver.lane.localKey}:document-adoption:${target.occurrenceKey}:${driver.expectedLaneOperationCount}`,
      context: driver.context,
      operationKind: TemplateCompilerOperationKind.DocumentAdoption,
      executionMechanism: TemplateCompilerOperationExecutionMechanism.BuiltIn,
      target: this.occurrenceTarget(driver.context, target),
      causeHandles,
      sourceAddressHandle,
      siteExecutionDriver: driver,
    });
    const overlay = this.requirePendingMutationOverlay(attempt);
    for (const node of nodes) {
      overlay.recordNodeDocumentChanges(this.forest.adoptNodeDocument(node, 'platform'));
    }
    return this.completeOperation(attempt,
      new TemplateCompilerOperationCompletion(TemplateCompilerOperationCompletionKind.Complete));
  }

  /** Apply the original slot-attribute removals before any projection group can invoke a source hook. */
  consumeProjectionSlots(
    driver: TemplateCompilerSiteExecutionDriverReference,
    preparation: TemplateCompilerProjectionLogicalExtractionPreparation,
  ): TemplateCompilerOperation | null {
    this.assertCurrentSiteExecutionDriver(driver);
    if (!preparation.isModuleConstructed() || !preparation.isCurrent() || preparation.request.forest !== this.forest) {
      throw new Error('Projection slot consumption requires the current extraction preparation.');
    }
    const consumptions = preparation.slotConsumptions;
    if (consumptions.length === 0) return null;
    if (consumptions.some(consumption => this.projectionSlotConsumptions.has(consumption))) {
      throw new Error('Projection slot consumption was already executed.');
    }
    const envelope = preparation.request.envelope;
    const cause = envelope.definition.productHandle;
    if (cause == null) throw new Error('Projection extraction has no owning resource definition.');
    const attempt = this.beginOperation({
      operationKey: `${driver.lane.localKey}:projection-slots:${envelope.element.occurrenceKey}:${driver.expectedLaneOperationCount}`,
      context: driver.context,
      operationKind: TemplateCompilerOperationKind.ProjectionSlotConsumption,
      executionMechanism: TemplateCompilerOperationExecutionMechanism.BuiltIn,
      target: this.occurrenceTarget(driver.context, envelope.element),
      causeHandles: [cause],
      sourceAddressHandle: envelope.source.sourceAddressHandle,
      siteExecutionDriver: driver,
    });
    const overlay = this.requirePendingMutationOverlay(attempt);
    for (const consumption of consumptions) {
      const { attribute, element, physicalOrdinal } = consumption;
      if (!consumption.isModuleConstructed() || consumption.forest !== this.forest
        || attribute.owner !== element || element.readAttributes()[physicalOrdinal] !== attribute) {
        throw new Error('Projection slot consumption lost its original attribute occurrence.');
      }
      const mutation = new TemplateCompilerAttributeDetachmentMutation(
        overlay.nextTopologyMutationOrdinal, attribute, element, physicalOrdinal,
      );
      this.forest.detachAttribute(attribute);
      overlay.recordAttributeDetachment(mutation);
    }
    const operation = this.completeOperation(attempt,
      new TemplateCompilerOperationCompletion(TemplateCompilerOperationCompletionKind.Complete));
    const mutations = operation.mutationBatch.attributeDetachmentMutations;
    consumptions.forEach((consumption, index) => this.projectionSlotConsumptions.set(consumption, {
      operation, mutation: mutations[index]!,
    }));
    return operation;
  }

  readProjectionSlotConsumption(consumption: TemplateCompilerProjectionSlotConsumptionReceipt): {
    readonly operation: TemplateCompilerOperation;
    readonly mutation: TemplateCompilerAttributeDetachmentMutation;
  } | null {
    return this.projectionSlotConsumptions.get(consumption) ?? null;
  }

  readAttributeValue(
    attempt: TemplateCompilerPendingOperationAttempt,
    attribute: TemplateCompilerAttributeOccurrence,
  ): string {
    const overlay = this.requirePendingMutationOverlay(attempt);
    this.requirePendingAttributeContext(attempt, attribute);
    this.observeHookAttribute(attribute);
    return overlay.readAttributeValue(attribute);
  }

  readCharacterData(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence,
  ): string {
    this.requireOwnedProcessContentNode(attempt, node, true);
    return this.requirePendingMutationOverlay(attempt).readCharacterData(node);
  }

  rewriteProcessContentCharacterData(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence,
    value: string,
  ): void {
    this.requireOwnedProcessContentNode(attempt, node, true);
    this.requirePendingMutationOverlay(attempt).rewriteCharacterData(node, value);
  }

  rewriteAttributeValue(
    attempt: TemplateCompilerPendingOperationAttempt,
    attribute: TemplateCompilerAttributeOccurrence,
    value: string,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      attempt.operationKind !== TemplateCompilerOperationKind.CompilerHook
      && attempt.operationKind !== TemplateCompilerOperationKind.ProcessContent
    ) {
      throw new Error(
        `Compiler operation '${attempt.operationKey}' cannot perform extension-owned scalar DOM rewrites.`,
      );
    }
    this.requirePendingAttributeContext(attempt, attribute);
    overlay.rewriteAttributeValue(attribute, value);
  }

  private requirePendingAttributeContext(
    attempt: TemplateCompilerPendingOperationAttempt,
    attribute: TemplateCompilerAttributeOccurrence,
  ): void {
    if (attempt.operationKind === TemplateCompilerOperationKind.ProcessContent
      && attempt.executionMechanism === TemplateCompilerOperationExecutionMechanism.StaticCallable
      && this.forest.attributeForOccurrenceKey(attribute.occurrenceKey) === attribute) {
      const overlay = this.requirePendingMutationOverlay(attempt);
      if (overlay.containsDetachedAttribute(attribute)) return;
      let node: TemplateCompilerNodeOccurrence | null = attribute.owner;
      while (node != null) {
        // This attempt proved ownership before detaching the ancestor. Retained references still address that subtree.
        if (overlay.containsDetachedNode(node) || overlay.containsCreatedNode(node)) return;
        node = node.parent;
      }
    }
    this.requireOccurrenceContext(attempt.context, attribute);
  }

  setProcessContentAttribute(
    attempt: TemplateCompilerPendingOperationAttempt,
    element: TemplateCompilerElementOccurrence,
    descriptor: { readonly name: string; readonly namespaceUri: string | null; readonly prefix: string | null },
    value: string,
    sourceAttribute: TemplateCompilerAttributeOccurrence | null = null,
  ): TemplateCompilerAttributeOccurrence {
    this.requireOwnedProcessContentElement(attempt, element);
    const existing = element.readAttributes().find(attribute =>
      attribute.name === descriptor.name && attribute.namespaceUri === descriptor.namespaceUri
    );
    if (existing != null) {
      // DOM setAttributeNS updates the existing value without changing its prefix or Attr identity.
      this.rewriteAttributeValue(attempt, existing, value);
      return existing;
    }
    const overlay = this.requirePendingMutationOverlay(attempt);
    const eventOrdinal = overlay.nextTopologyMutationOrdinal;
    const generation = this.createGeneration(attempt, TemplateCompilerGeneratedOccurrenceRole.HookAttribute, eventOrdinal);
    const attribute = this.forest.createGeneratedAttribute(
      generation, descriptor.name, value, descriptor.namespaceUri, descriptor.prefix,
    );
    const ordinal = element.readAttributes().length;
    this.forest.insertDetachedAttribute(attribute, element, ordinal);
    overlay.recordAttributeInsertion(new TemplateCompilerAttributeInsertionMutation(eventOrdinal, attribute, element, ordinal, sourceAttribute));
    return attribute;
  }

  createProcessContentElement(
    attempt: TemplateCompilerPendingOperationAttempt,
    tagName: string,
    namespace: HtmlNamespaceKind,
    namespaceUri: string,
    customElementIs: string | null,
    document: TemplateContentOwnerDocument,
    sourceNode: TemplateCompilerElementOccurrence | null = null,
    /** Fresh parser creation state is independent from copied-node lineage. */
    creation: { readonly parserInertScript: boolean } | null = null,
  ): TemplateCompilerElementOccurrence {
    this.requireSourceProcessContentAttempt(attempt);
    const overlay = this.requirePendingMutationOverlay(attempt);
    const generation = this.createGeneration(attempt, TemplateCompilerGeneratedOccurrenceRole.HookElement,
      overlay.nextTopologyMutationOrdinal);
    const element = this.forest.createGeneratedElement(generation, tagName, namespace, namespaceUri, customElementIs,
      sourceNode?.parserInertScript ?? creation?.parserInertScript ?? false, null, document);
    overlay.recordNodeCreation(new TemplateCompilerNodeCreationMutation(overlay.nextTopologyMutationOrdinal, element, document, null, sourceNode));
    if (namespace === HtmlNamespaceKind.Html && tagName === 'template') {
      this.createProcessContentFragment(attempt, 'template-contents', element, sourceNode?.templateContent ?? null);
    }
    return element;
  }

  createProcessContentText(
    attempt: TemplateCompilerPendingOperationAttempt,
    text: string,
    document: TemplateContentOwnerDocument,
    sourceNode: TemplateCompilerTextOccurrence | null = null,
  ): TemplateCompilerTextOccurrence {
    this.requireSourceProcessContentAttempt(attempt);
    const overlay = this.requirePendingMutationOverlay(attempt);
    const generation = this.createGeneration(attempt, TemplateCompilerGeneratedOccurrenceRole.HookText,
      overlay.nextTopologyMutationOrdinal);
    const node = this.forest.createGeneratedText(generation, text, null, document);
    overlay.recordNodeCreation(new TemplateCompilerNodeCreationMutation(overlay.nextTopologyMutationOrdinal, node, document, null, sourceNode));
    return node;
  }

  createProcessContentComment(
    attempt: TemplateCompilerPendingOperationAttempt,
    text: string,
    document: TemplateContentOwnerDocument,
    sourceNode: TemplateCompilerCommentOccurrence | null = null,
  ): TemplateCompilerCommentOccurrence {
    this.requireSourceProcessContentAttempt(attempt);
    const overlay = this.requirePendingMutationOverlay(attempt);
    const generation = this.createGeneration(attempt, TemplateCompilerGeneratedOccurrenceRole.HookComment,
      overlay.nextTopologyMutationOrdinal);
    const node = this.forest.createGeneratedComment(generation, text, HtmlCommentSemanticKind.Plain, null, document);
    overlay.recordNodeCreation(new TemplateCompilerNodeCreationMutation(overlay.nextTopologyMutationOrdinal, node, document, null, sourceNode));
    return node;
  }

  createProcessContentFragment(
    attempt: TemplateCompilerPendingOperationAttempt,
    document: TemplateContentOwnerDocument,
    templateOwner: TemplateCompilerElementOccurrence | null = null,
    sourceNode: TemplateCompilerFragmentOccurrence | null = null,
  ): TemplateCompilerFragmentOccurrence {
    this.requireSourceProcessContentAttempt(attempt);
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (templateOwner != null && (!overlay.containsCreatedNode(templateOwner)
      || templateOwner.namespace !== HtmlNamespaceKind.Html || templateOwner.tagName !== 'template'
      || templateOwner.templateContent != null || document !== 'template-contents')) {
      throw new Error('Source factory template content requires its newly created HTML template owner.');
    }
    const generation = this.createGeneration(attempt, TemplateCompilerGeneratedOccurrenceRole.HookFragment,
      overlay.nextTopologyMutationOrdinal);
    const node = this.forest.createGeneratedFragment(generation, null, document);
    if (templateOwner != null) {
      this.forest.insertDetachedNode(node, templateOwner, TemplateCompilerOccurrenceEdgeKind.TemplateContent, 0);
    }
    overlay.recordNodeCreation(new TemplateCompilerNodeCreationMutation(overlay.nextTopologyMutationOrdinal, node, document, templateOwner, sourceNode));
    return node;
  }

  /** Ingest a product-free fragment parse as fresh source-hook outputs, not copies of browser-input products. */
  createProcessContentParsedFragment(
    attempt: TemplateCompilerPendingOperationAttempt,
    draft: BrowserTemplateFragmentDraft,
    document: TemplateContentOwnerDocument,
  ): TemplateCompilerFragmentOccurrence {
    const fragment = this.createProcessContentFragment(attempt, document);
    this.appendProcessContentParsedChildren(attempt, draft.children, fragment, document);
    return fragment;
  }

  private appendProcessContentParsedChildren(
    attempt: TemplateCompilerPendingOperationAttempt,
    children: readonly BrowserTemplateNodeDraft[],
    parent: TemplateCompilerParentOccurrence,
    document: TemplateContentOwnerDocument,
  ): void {
    for (const draft of children) {
      let node: TemplateCompilerNodeOccurrence;
      switch (draft.nodeKind) {
        case BrowserTemplateDraftNodeKind.Element: {
          const isHtml = draft.namespace === HtmlNamespaceKind.Html;
          const customElementIs = isHtml
            ? draft.attributes.find(attribute => attribute.namespaceUri == null && attribute.name === 'is')?.value ?? null
            : null;
          const element = this.createProcessContentElement(attempt, draft.tagName, draft.namespace, draft.namespaceUri,
            customElementIs, document, null, { parserInertScript: isHtml && draft.tagName === 'script' });
          for (const attribute of draft.attributes) {
            this.setProcessContentAttribute(attempt, element, attribute, attribute.value);
          }
          this.appendProcessContentParsedChildren(attempt, draft.children, element, document);
          if (draft.templateContent != null) {
            this.appendProcessContentParsedChildren(attempt, draft.templateContent.children,
              element.templateContent!, 'template-contents');
          }
          node = element;
          break;
        }
        case BrowserTemplateDraftNodeKind.Text:
          node = this.createProcessContentText(attempt, draft.text, document);
          break;
        case BrowserTemplateDraftNodeKind.Comment:
          node = this.createProcessContentComment(attempt, draft.text, document);
          break;
        case BrowserTemplateDraftNodeKind.Doctype:
          throw new Error('Source-hook fragment parsing cannot create a document type.');
      }
      this.placeProcessContentNode(attempt, node, parent, parent.readChildren().length);
    }
  }

  /** Copy the current owned subtree; new Hook* identities retain source lineage, never input ownership. */
  cloneProcessContentNode(
    attempt: TemplateCompilerPendingOperationAttempt,
    source: TemplateCompilerNodeOccurrence,
    deep: boolean,
    document: TemplateContentOwnerDocument,
  ): TemplateCompilerNodeOccurrence {
    this.requireOwnedProcessContentNode(attempt, source, true);
    let copy: TemplateCompilerParentOccurrence;
    if (source instanceof TemplateCompilerElementOccurrence) {
      const element = this.createProcessContentElement(attempt, source.tagName, source.namespace, source.namespaceUri,
        source.customElementIs, document, source);
      for (const attribute of source.readAttributes()) {
        this.setProcessContentAttribute(attempt, element, attribute, this.readAttributeValue(attempt, attribute), attribute);
      }
      if (deep && source.templateContent != null) {
        for (const child of source.templateContent.readChildren()) {
          const cloned = this.cloneProcessContentNode(attempt, child, true, 'template-contents');
          this.placeProcessContentNode(attempt, cloned, element.templateContent!, element.templateContent!.readChildren().length);
        }
      }
      copy = element;
    } else if (source instanceof TemplateCompilerTextOccurrence) {
      return this.createProcessContentText(attempt, this.readCharacterData(attempt, source), document, source);
    } else if (source instanceof TemplateCompilerCommentOccurrence) {
      return this.createProcessContentComment(attempt, this.readCharacterData(attempt, source), document, source);
    } else if (source instanceof TemplateCompilerFragmentOccurrence) {
      copy = this.createProcessContentFragment(attempt, document, null, source);
    } else {
      throw new Error('Source hook copying requires an owned element, text, comment or fragment.');
    }
    if (deep) {
      for (const child of source.readChildren()) {
        const cloned = this.cloneProcessContentNode(attempt, child, true, document);
        this.placeProcessContentNode(attempt, cloned, copy, copy.readChildren().length);
      }
    }
    return copy;
  }

  removeProcessContentAttribute(
    attempt: TemplateCompilerPendingOperationAttempt,
    attribute: TemplateCompilerAttributeOccurrence,
  ): void {
    const owner = attribute.owner;
    if (owner == null) throw new Error('Source hook attribute removal requires a live attribute.');
    this.requireOwnedProcessContentElement(attempt, owner);
    const overlay = this.requirePendingMutationOverlay(attempt);
    const mutation = new TemplateCompilerAttributeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal, attribute, owner, attribute.readOwnerOrdinal()!,
    );
    this.forest.detachAttribute(attribute);
    overlay.recordAttributeDetachment(mutation);
  }

  private requireOwnedProcessContentElement(
    attempt: TemplateCompilerPendingOperationAttempt,
    element: TemplateCompilerElementOccurrence,
  ): void {
    this.requireOwnedProcessContentNode(attempt, element, true);
  }

  /** Detach one live node during local-template extraction while retaining its exact event-time edge. */
  detachNode(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerNodeOccurrence,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    this.requireLocalExtractionTopologyAttempt(attempt);
    this.requireOccurrenceContext(attempt.context, node);
    const previousEdgeKind = node.parentEdgeKind;
    const previousOrdinal = node.readParentOrdinal();
    if (previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Detached || previousOrdinal == null) {
      throw new Error(`Compiler node '${node.occurrenceKey}' has no live edge to detach.`);
    }
    const mutation = new TemplateCompilerNodeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      node,
      node.parent,
      previousEdgeKind,
      previousOrdinal,
    );
    this.forest.detachNode(node);
    overlay.recordNodeDetachment(mutation);
  }

  /** Detach one caller-proven direct child during a built-in pre-plan processContent operation. */
  detachDirectChild(
    attempt: TemplateCompilerPendingOperationAttempt,
    parent: TemplateCompilerParentOccurrence,
    ordinal: number,
    node: TemplateCompilerNodeOccurrence,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerSiteExecutionContextReference)
      || attempt.operationKind !== TemplateCompilerOperationKind.ProcessContent
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
      || attempt.siteExecutionDriver == null
      || this.activeSiteExecutionDriver !== attempt.siteExecutionDriver
      || attempt.siteExecutionDriver.context !== attempt.context
    ) {
      throw new Error(
        `Compiler operation '${attempt.operationKey}' cannot perform built-in site direct-child detachment.`,
      );
    }
    if (
      !(attempt.target instanceof TemplateCompilerCallableEffectOperationTarget)
      || attempt.target.actedOn.occurrence !== parent
    ) {
      throw new Error(
        `Compiler operation '${attempt.operationKey}' can detach children only from its exact processContent host.`,
      );
    }
    this.requireOccurrenceContext(attempt.context, parent);
    this.requireOccurrenceContext(attempt.context, node);
    if (
      !Number.isSafeInteger(ordinal)
      || ordinal < 0
      || node.parent !== parent
      || node.parentEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
      || parent.readChildren()[ordinal] !== node
    ) {
      throw new Error(
        `Compiler node '${node.occurrenceKey}' is not the current direct child at ordinal ${ordinal}.`,
      );
    }
    const mutation = new TemplateCompilerNodeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      node,
      parent,
      TemplateCompilerOccurrenceEdgeKind.Child,
      ordinal,
    );
    this.forest.detachDirectChild(parent, ordinal, node);
    overlay.recordNodeDetachment(mutation);
  }

  /** Remove an owned descendant during source processContent without changing its occurrence identity. */
  detachProcessContentNode(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerNodeOccurrence,
  ): void {
    this.requireOwnedProcessContentNode(attempt, node, false);
    const overlay = this.requirePendingMutationOverlay(attempt);
    const parent = node.parent;
    if (parent == null || node.parentEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child) {
      throw new Error('Source hook removal requires one live child edge.');
    }
    const ordinal = node.readParentOrdinal()!;
    const mutation = new TemplateCompilerNodePlacementMutation(
      overlay.nextTopologyMutationOrdinal, node, parent, TemplateCompilerOccurrenceEdgeKind.Child, ordinal, null, null,
    );
    this.forest.detachDirectChild(parent, ordinal, node);
    overlay.recordNodePlacement(mutation);
  }

  /** Place one owned node at its post-removal destination index, preserving its input or hook generation origin. */
  placeProcessContentNode(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerNodeOccurrence,
    parent: TemplateCompilerParentOccurrence,
    ordinal: number,
  ): void {
    this.requireOwnedProcessContentNode(attempt, node, false);
    this.requireOwnedProcessContentNode(attempt, parent, true);
    const overlay = this.requirePendingMutationOverlay(attempt);
    const previousEdgeKind = node.parentEdgeKind;
    if (previousEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
      && previousEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Detached) {
      throw new Error('Source hook placement requires an ordinary child or detached node.');
    }
    const mutation = new TemplateCompilerNodePlacementMutation(
      overlay.nextTopologyMutationOrdinal, node, node.parent, previousEdgeKind, node.readParentOrdinal(), parent, ordinal,
    );
    this.forest.moveNode(node, parent, TemplateCompilerOccurrenceEdgeKind.Child, ordinal);
    overlay.recordNodePlacement(mutation);
  }

  private requireOwnedProcessContentNode(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerNodeOccurrence,
    allowHost: boolean,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    const root = this.requireSourceProcessContentAttempt(attempt);
    const generation = node.generation;
    const isHookOutput = generation != null && isTemplateCompilerHookGeneratedNode(node)
      && (overlay.containsCreatedNode(node) || this.mutationAuthority.completedBatchForGeneration(generation) != null);
    if (this.forest.nodeForOccurrenceKey(node.occurrenceKey) !== node
      || (generation == null ? this.forest.seededNodePlacement(node) == null : !isHookOutput)
      || (node === root && !allowHost)) {
      throw new Error('Source hook placement requires an owned browser or hook-created node, not its host.');
    }
    let ancestor: TemplateCompilerNodeOccurrence | null = node;
    while (ancestor != null) {
      if (ancestor === root || overlay.containsDetachedNode(ancestor) || overlay.containsCreatedNode(ancestor)) return;
      ancestor = ancestor.parent;
    }
    throw new Error('Source hook placement is outside its owned subtree.');
  }

  private requireSourceProcessContentAttempt(
    attempt: TemplateCompilerPendingOperationAttempt,
  ): TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence {
    this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerSiteExecutionContextReference)
      || attempt.operationKind !== TemplateCompilerOperationKind.ProcessContent
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.StaticCallable
      || !(attempt.target instanceof TemplateCompilerCallableEffectOperationTarget)
      || attempt.siteExecutionDriver == null
      || this.activeSiteExecutionDriver !== attempt.siteExecutionDriver
    ) {
      throw new Error('Owned DOM placement requires the active source processContent invocation.');
    }
    return attempt.target.actedOn.occurrence;
  }

  /** Detach one live attribute during local-template extraction while retaining its exact owner slot. */
  detachAttribute(
    attempt: TemplateCompilerPendingOperationAttempt,
    attribute: TemplateCompilerAttributeOccurrence,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    this.requireLocalExtractionTopologyAttempt(attempt);
    this.requireOccurrenceContext(attempt.context, attribute);
    const previousOwner = attribute.owner;
    const previousOrdinal = attribute.readOwnerOrdinal();
    if (previousOwner == null || previousOrdinal == null) {
      throw new Error(`Compiler attribute '${attribute.occurrenceKey}' has no live owner to detach.`);
    }
    const mutation = new TemplateCompilerAttributeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      attribute,
      previousOwner,
      previousOrdinal,
    );
    this.forest.detachAttribute(attribute);
    overlay.recordAttributeDetachment(mutation);
  }

  /** Detach the exact text input owned by one expansion or native content operation. */
  detachTargetText(
    attempt: TemplateCompilerPendingOperationAttempt,
    text: TemplateCompilerTextOccurrence,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerExecutionContextReference)
      || (attempt.operationKind !== TemplateCompilerOperationKind.TextInterpolationExpansion
        && attempt.operationKind !== TemplateCompilerOperationKind.TextContentConsumption)
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
      || !(attempt.target instanceof TemplateCompilerOccurrenceOperationTarget)
      || attempt.target.occurrence !== text
    ) {
      throw new Error(`Compiler operation '${attempt.operationKey}' cannot detach a target text input.`);
    }
    this.requireOccurrenceContext(attempt.context, text);
    const previousParent = text.parent;
    const previousOrdinal = text.readParentOrdinal();
    if (
      previousParent == null
      || previousOrdinal == null
      || text.parentEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
    ) {
      throw new Error(`Compiler text '${text.occurrenceKey}' has no ordinary live edge to detach.`);
    }
    const mutation = new TemplateCompilerNodeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      text,
      previousParent,
      TemplateCompilerOccurrenceEdgeKind.Child,
      previousOrdinal,
    );
    this.forest.detachNode(text);
    overlay.recordNodeDetachment(mutation);
  }

  /** Detach the exact element replaced by one target-execution containerless operation. */
  detachContainerlessTarget(
    attempt: TemplateCompilerPendingOperationAttempt,
    element: TemplateCompilerElementOccurrence,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerExecutionContextReference)
      || attempt.operationKind !== TemplateCompilerOperationKind.ContainerlessReplacement
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
      || !(attempt.target instanceof TemplateCompilerOccurrenceOperationTarget)
      || attempt.target.occurrence !== element
    ) {
      throw new Error(`Compiler operation '${attempt.operationKey}' cannot detach a containerless target.`);
    }
    this.requireOccurrenceContext(attempt.context, element);
    const previousParent = element.parent;
    const previousOrdinal = element.readParentOrdinal();
    if (
      previousParent == null
      || previousOrdinal == null
      || element.parentEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
    ) {
      throw new Error(`Compiler element '${element.occurrenceKey}' has no ordinary live edge to replace.`);
    }
    const mutation = new TemplateCompilerNodeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      element,
      previousParent,
      TemplateCompilerOccurrenceEdgeKind.Child,
      previousOrdinal,
    );
    this.forest.detachNode(element);
    overlay.recordNodeDetachment(mutation);
  }

  /** Detach the exact source element replaced by one template-controller wrapping row. */
  detachTemplateControllerTarget(
    attempt: TemplateCompilerPendingOperationAttempt,
    element: TemplateCompilerElementOccurrence,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerExecutionContextReference)
      || attempt.operationKind !== TemplateCompilerOperationKind.TemplateControllerWrapping
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
      || !(attempt.target instanceof TemplateCompilerOccurrenceOperationTarget)
      || attempt.target.occurrence !== element
    ) {
      throw new Error(`Compiler operation '${attempt.operationKey}' cannot detach a template-controller target.`);
    }
    this.requireOccurrenceContext(attempt.context, element);
    this.detachTargetNode(overlay, element, 'template-controller target');
  }

  /** Detach one projection-owned input while retaining its exact source edge in the enclosing HE operation. */
  detachProjectionInput(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerNodeOccurrence,
  ): void {
    const overlay = this.requireProjectionMutationOverlay(attempt);
    this.detachTargetNode(overlay, node, 'projection input');
  }

  /** Transfer one projection entrant and retain the exact source edge removed by the enclosing HE operation. */
  moveProjectionInput(
    attempt: TemplateCompilerPendingOperationAttempt,
    node: TemplateCompilerNodeOccurrence,
    destinationParent: TemplateCompilerParentOccurrence,
    destinationOrdinal: number,
  ): void {
    const overlay = this.requireProjectionMutationOverlay(attempt);
    const previousParent = node.parent;
    const previousOrdinal = node.readParentOrdinal();
    if (
      this.forest.nodeForOccurrenceKey(node.occurrenceKey) !== node
      || this.forest.nodeForOccurrenceKey(destinationParent.occurrenceKey) !== destinationParent
      || previousParent == null
      || previousOrdinal == null
      || node.parentEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
      || !Number.isSafeInteger(destinationOrdinal)
      || destinationOrdinal < 0
    ) {
      throw new Error(`Compiler projection input '${node.occurrenceKey}' has no ordinary live transfer edge.`);
    }
    const mutation = new TemplateCompilerNodeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      node,
      previousParent,
      TemplateCompilerOccurrenceEdgeKind.Child,
      previousOrdinal,
    );
    this.forest.moveNode(
      node,
      destinationParent,
      TemplateCompilerOccurrenceEdgeKind.Child,
      destinationOrdinal,
    );
    overlay.recordNodeDetachment(mutation);
  }

  /** Detach the exact attribute owned by one target-execution disposition operation. */
  detachTargetAttribute(
    attempt: TemplateCompilerPendingOperationAttempt,
    attribute: TemplateCompilerAttributeOccurrence,
    previousOrdinal: number,
  ): void {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerExecutionContextReference)
      || attempt.operationKind !== TemplateCompilerOperationKind.AttributeDisposition
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
      || !(attempt.target instanceof TemplateCompilerOccurrenceOperationTarget)
      || attempt.target.occurrence !== attribute
    ) {
      throw new Error(`Compiler operation '${attempt.operationKey}' cannot detach a target attribute.`);
    }
    this.requireOccurrenceContext(attempt.context, attribute);
    const previousOwner = attribute.owner;
    if (previousOwner == null) {
      throw new Error(`Compiler attribute '${attribute.occurrenceKey}' has no live owner to detach.`);
    }
    const mutation = new TemplateCompilerAttributeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      attribute,
      previousOwner,
      previousOrdinal,
    );
    this.forest.detachAttribute(attribute, previousOrdinal);
    overlay.recordAttributeDetachment(mutation);
  }

  /** Admit the root compiler invocation before hooks or local-template discovery. */
  admitRootInvocation(localKey: string): TemplateCompilerExecutionLaneReference {
    this.requireNoActiveSiteExecutionDriver('admit a root compiler invocation');
    if (this.lanes.length > 0) {
      throw new Error('Compiler execution family root invocation must be admitted first.');
    }
    return this.admitInvocation(localKey, this.forest.compilerCarrier, this.forest.compilerContent);
  }

  /** Admit a detached local-template invocation only after its parent extraction operation completed exactly. */
  admitExtractedInvocation(
    localKey: string,
    compilerCarrier: TemplateCompilerElementOccurrence,
    compilerContent: TemplateCompilerFragmentOccurrence,
    extraction: TemplateCompilerOperation,
  ): TemplateCompilerExecutionLaneReference {
    this.requireNoActiveSiteExecutionDriver('admit an extracted compiler invocation');
    const detachment = extraction.mutationBatch.nodeDetachmentMutations;
    if (
      !extraction.isOwnedBy(this.familyAuthority)
      || extraction.operationKind !== TemplateCompilerOperationKind.LocalTemplateExtraction
      || extraction.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
      || extraction.mutationBatch.state !== TemplateCompilerMutationBatchState.Committed
      || extraction.mutationBatch.scalarMutationCount !== 0
      || extraction.mutationBatch.occurrenceGenerationReservations.length !== 0
      || extraction.mutationBatch.topologyMutations.length !== 1
      || !(extraction.target instanceof TemplateCompilerOccurrenceOperationTarget)
      || extraction.target.occurrence !== compilerCarrier
      || detachment.length !== 1
      || detachment[0]?.node !== compilerCarrier
      || detachment[0].previousParent !== extraction.lane.compilerContent
      || detachment[0].previousEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
    ) {
      throw new Error('Local compiler invocation requires its exact completed carrier-extraction operation.');
    }
    if (this.extractedLanesByOperation.has(extraction)) {
      throw new Error(`Local carrier-extraction operation '${extraction.operationKey}' is already transferred.`);
    }
    const lane = this.admitInvocation(localKey, compilerCarrier, compilerContent);
    this.extractedLanesByOperation.set(extraction, lane);
    return lane;
  }

  bootstrapContext(
    lane: TemplateCompilerExecutionLaneReference,
  ): TemplateCompilerBootstrapContextReference {
    this.requireLane(lane);
    return this.bootstrapContextsByLane.get(lane)!;
  }

  invocationPhase(lane: TemplateCompilerExecutionLaneReference): TemplateCompilerInvocationPhase {
    this.requireLane(lane);
    return this.invocationPhases.get(lane)!;
  }

  /** Reserve same-lane operation admission for the exact hook-bootstrap driver. */
  beginHookBootstrapDriver(
    lane: TemplateCompilerExecutionLaneReference,
  ): TemplateCompilerBootstrapDriverReference {
    this.requireNoActiveSiteExecutionDriver('begin a hook bootstrap driver');
    if (this.sequence.readLaneOperations(lane).length !== 0) {
      throw new Error(`Compiler hook bootstrap for '${lane.localKey}' does not start at the lane frontier.`);
    }
    return this.beginBootstrapDriver(lane, TemplateCompilerBootstrapDriverKind.CompilerHooks);
  }

  /** Reserve same-lane operation admission only after the exact hook result owns the whole lane frontier. */
  beginLocalTemplateExtractionDriver(
    lane: TemplateCompilerExecutionLaneReference,
    hookOperations: readonly TemplateCompilerOperation[],
  ): TemplateCompilerBootstrapDriverReference {
    this.requireNoActiveSiteExecutionDriver('begin a local-template extraction driver');
    const laneOperations = this.sequence.readLaneOperations(lane);
    if (
      !sameOccurrences(laneOperations, hookOperations)
      || hookOperations.some((operation) =>
        operation.lane !== lane
        || operation.operationKind !== TemplateCompilerOperationKind.CompilerHook
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
      )
    ) {
      throw new Error(`Local-template extraction for '${lane.localKey}' does not own the exact hook frontier.`);
    }
    return this.beginBootstrapDriver(lane, TemplateCompilerBootstrapDriverKind.LocalTemplateExtraction);
  }

  /** Release a bootstrap driver after its synchronous phase returns one exact result. */
  finishBootstrapDriver(driver: TemplateCompilerBootstrapDriverReference): void {
    this.requireNoActiveSiteExecutionDriver('finish a bootstrap driver');
    if (
      !driver.isOwnedBy(this.familyAuthority)
      || this.activeBootstrapDriversByLane.get(driver.lane) !== driver
    ) {
      throw new Error(`Compiler bootstrap driver for '${driver.lane.localKey}' is not active in this family.`);
    }
    this.requireNoPendingAttempt('finish bootstrap driver');
    this.activeBootstrapDriversByLane.delete(driver.lane);
  }

  /** Atomically close hook execution and local discovery before browser-site scheduling starts. */
  closeInvocationBootstrap(
    hookBootstrap: TemplateCompilerHookBootstrapResult,
    localExtraction: TemplateCompilerLocalExtractionResult,
  ): TemplateCompilerInvocationBootstrapClosure {
    this.requireMutable();
    this.requireNoPendingAttempt('close invocation bootstrap');
    this.requireNoActiveSiteExecutionDriver('close invocation bootstrap');
    const lane = hookBootstrap.lane;
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (this.activeBootstrapDriversByLane.has(lane)) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' bootstrap driver is still active.`);
    }
    if (this.bootstrapClosuresByLane.has(lane)) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' bootstrap is already closed.`);
    }
    if (
      lane.targetPlan != null
      || (this.contextsByLane.get(lane)?.length ?? 0) > 0
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' cannot close bootstrap after target admission.`);
    }
    if (!hookBootstrap.isExact() || localExtraction.lane !== lane) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' requires exact hook and local bootstrap results.`);
    }
    if (!localExtraction.isExact()) {
      throw new Error(
        `Compiler invocation lane '${lane.localKey}' cannot close bootstrap from '${localExtraction.state}'.`,
      );
    }
    if (
      localExtraction.failure != null
      || localExtraction.forestMutationRevision !== this.forest.mutationRevision
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' local bootstrap result is not current and exact.`);
    }

    const expectedOperations = [...hookBootstrap.operations, ...localExtraction.operations];
    const laneOperations = this.sequence.readLaneOperations(lane);
    if (
      !sameOccurrences(laneOperations, expectedOperations)
      || hookBootstrap.operations.some((operation) =>
        operation.lane !== lane
        || operation.operationKind !== TemplateCompilerOperationKind.CompilerHook
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
      )
      || localExtraction.operations.some((operation) =>
        operation.lane !== lane
        || operation.operationKind !== TemplateCompilerOperationKind.LocalTemplateExtraction
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
      )
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' bootstrap operation frontier is incoherent.`);
    }

    const childLaneTransfers = localExtraction.hasExtractedTemplates()
      ? this.closeExtractedLocalBootstrap(lane, localExtraction)
      : this.closeNoLocalBootstrap(lane, localExtraction);
    const closure = new TemplateCompilerInvocationBootstrapClosure(
      this.familyAuthority,
      lane,
      hookBootstrap,
      localExtraction,
      localExtraction.forestMutationRevision,
      laneOperations.length,
      childLaneTransfers,
    );
    this.bootstrapClosuresByLane.set(lane, closure);
    this.invocationPhases.set(lane, TemplateCompilerInvocationPhase.BootstrapClosed);
    return closure;
  }

  bootstrapClosure(
    lane: TemplateCompilerExecutionLaneReference,
  ): TemplateCompilerInvocationBootstrapClosure | null {
    this.requireLane(lane);
    return this.bootstrapClosuresByLane.get(lane) ?? null;
  }

  /** Capture a repeatable, side-effect-free temporal frontier for a post-bootstrap site cursor. */
  captureSiteExecutionFrontier(
    bootstrapClosure: TemplateCompilerInvocationBootstrapClosure,
  ): TemplateCompilerSiteExecutionFrontier {
    this.requireMutable();
    this.requireNoPendingAttempt('capture a site execution frontier');
    this.requireNoActiveSiteExecutionDriver('capture a site execution frontier');
    const lane = bootstrapClosure.lane;
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (
      !bootstrapClosure.isOwnedBy(this.familyAuthority)
      || this.bootstrapClosuresByLane.get(lane) !== bootstrapClosure
      || this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.BootstrapClosed
      || lane.targetPlan != null
      || this.siteContextsByLane.has(lane)
      || (this.contextsByLane.get(lane)?.length ?? 0) > 0
      || this.sequence.readLaneOperations(lane).length !== bootstrapClosure.laneOperationCount
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' has no repeatable post-bootstrap site frontier.`);
    }
    return new TemplateCompilerSiteExecutionFrontier(
      this.familyAuthority,
      lane,
      bootstrapClosure,
      this.forest.mutationRevision,
      this.operations.length,
      this.operationsByLane.get(lane)!.length,
    );
  }

  /** Lazily admit the one pre-plan site context when the cursor reaches its first executable effect. */
  beginSiteExecutionDriver(
    frontier: TemplateCompilerSiteExecutionFrontier,
  ): TemplateCompilerSiteExecutionDriverReference {
    this.requireMutable();
    this.requireNoPendingAttempt('begin site execution');
    this.requireNoActiveSiteExecutionDriver('begin site execution');
    if (this.activeBootstrapDriversByLane.size > 0) {
      throw new Error('Cannot begin site execution while a compiler bootstrap driver is active.');
    }
    this.requireCurrentSiteExecutionFrontier(frontier);
    const lane = frontier.lane;
    const context = new TemplateCompilerSiteExecutionContextReference(
      this.familyAuthority,
      lane,
      frontier.bootstrapClosure,
      this.siteContexts.length,
    );
    const driver = new TemplateCompilerSiteExecutionDriverReference(
      this.familyAuthority,
      frontier,
      context,
    );
    this.siteContexts.push(context);
    this.siteContextsByLane.set(lane, context);
    this.operationsByContext.set(context, []);
    this.invocationPhases.set(lane, TemplateCompilerInvocationPhase.SiteExecution);
    this.activeSiteExecutionDriver = driver;
    return driver;
  }

  /** Release the current driver after a completed or terminal site attempt without claiming traversal completion. */
  finishSiteExecutionDriver(
    driver: TemplateCompilerSiteExecutionDriverReference,
  ): void {
    this.requireMutable();
    this.requireNoPendingAttempt('finish site execution driver');
    this.requireCurrentSiteExecutionDriver(driver);
    const lane = driver.lane;
    const operations = this.operationsByContext.get(driver.context) ?? [];
    if (operations.length === 0) {
      throw new Error(
        `Compiler site driver for '${lane.localKey}' cannot finish before one exact operation.`,
      );
    }
    this.activeSiteExecutionDriver = null;
  }

  siteExecutionContext(
    lane: TemplateCompilerExecutionLaneReference,
  ): TemplateCompilerSiteExecutionContextReference | null {
    this.requireLane(lane);
    return this.siteContextsByLane.get(lane) ?? null;
  }

  /** Snapshot the exact released pre-plan endpoint; this is temporal evidence, not traversal completion authority. */
  captureSiteExecutionEndpoint(
    bootstrapClosure: TemplateCompilerInvocationBootstrapClosure,
  ): TemplateCompilerSiteExecutionEndpointReceipt {
    this.requireMutable();
    this.requireNoPendingAttempt('capture a site execution endpoint');
    this.requireNoActiveSiteExecutionDriver('capture a site execution endpoint');
    const lane = bootstrapClosure.lane;
    this.requireLane(lane);
    const laneOperations = this.sequence.readLaneOperations(lane);
    const siteContext = this.siteContextsByLane.get(lane) ?? null;
    const phase = this.invocationPhases.get(lane);
    const siteOperations = laneOperations.slice(bootstrapClosure.laneOperationCount);
    if (
      !bootstrapClosure.isOwnedBy(this.familyAuthority)
      || this.bootstrapClosuresByLane.get(lane) !== bootstrapClosure
      || lane.targetPlan != null
      || (this.contextsByLane.get(lane)?.length ?? 0) > 0
      || (siteContext == null) !== (siteOperations.length === 0)
      || (siteContext == null
        ? phase !== TemplateCompilerInvocationPhase.BootstrapClosed
        : phase !== TemplateCompilerInvocationPhase.SiteExecution)
      || (siteContext != null && !sameOccurrences(
        this.sequence.readContextOperations(siteContext),
        siteOperations,
      ))
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' has no exact released site endpoint.`);
    }
    return new TemplateCompilerSiteExecutionEndpointReceipt(
      siteExecutionEndpointAuthority,
      this,
      lane,
      bootstrapClosure,
      siteContext,
      this.forest.mutationRevision,
      this.operations.length,
      laneOperations.length,
      siteOperations,
    );
  }

  siteExecutionEndpointIsCurrent(endpoint: TemplateCompilerSiteExecutionEndpointReceipt): boolean {
    if (!endpoint.isOwnedBy(this, endpoint.lane)) return false;
    const lane = endpoint.lane;
    const currentLaneOperations = this.sequence.readLaneOperations(lane);
    const phase = this.invocationPhases.get(lane);
    return this.pendingAttempt == null
      && this.activeSiteExecutionDriver == null
      && this.bootstrapClosuresByLane.get(lane) === endpoint.bootstrapClosure
      && (this.siteContextsByLane.get(lane) ?? null) === endpoint.siteContext
      && (endpoint.siteContext == null
        ? phase === TemplateCompilerInvocationPhase.BootstrapClosed
        : phase === TemplateCompilerInvocationPhase.SiteExecution)
      && lane.targetPlan == null
      && (this.contextsByLane.get(lane)?.length ?? 0) === 0
      && this.forest.mutationRevision === endpoint.forestMutationRevision
      && this.operations.length === endpoint.globalOperationCount
      && currentLaneOperations.length === endpoint.laneOperationCount
      && sameOccurrences(
        currentLaneOperations.slice(endpoint.bootstrapClosure.laneOperationCount),
        endpoint.siteOperations,
      );
  }

  /** Assert that one read-only caller still holds this family's exact currently-active site driver. */
  assertCurrentSiteExecutionDriver(
    driver: TemplateCompilerSiteExecutionDriverReference,
  ): void {
    this.requireNoPendingAttempt('assert current site execution driver');
    this.requireCurrentSiteExecutionDriver(driver);
  }

  /** Capture immutable event-time scalar authority; live placement remains owned by the reached walker/cursor. */
  captureReachedAttributeScalar(
    authority: TemplateCompilerInvocationBootstrapClosure | TemplateCompilerSiteExecutionDriverReference,
    owner: TemplateCompilerElementOccurrence,
    attribute: TemplateCompilerAttributeOccurrence,
    liveOrdinal: number,
  ): TemplateCompilerReachedAttributeScalarReceipt {
    this.requireMutable();
    this.requireNoPendingAttempt('capture a reached attribute scalar');
    const siteDriver = authority instanceof TemplateCompilerSiteExecutionDriverReference
      ? authority
      : null;
    const closure = siteDriver?.frontier.bootstrapClosure ?? authority;
    const lane = closure.lane;
    this.requireLane(lane);
    if (
      !closure.isOwnedBy(this.familyAuthority)
      || this.bootstrapClosuresByLane.get(lane) !== closure
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' has no exact stored bootstrap closure.`);
    }
    if (lane.targetPlan != null || (this.contextsByLane.get(lane)?.length ?? 0) > 0) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' scalar capture cannot run after target admission.`);
    }
    const laneOperations = this.operationsByLane.get(lane)!;
    const siteContext = siteDriver?.context ?? null;
    if (siteDriver == null) {
      if (
        this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.BootstrapClosed
        || this.siteContextsByLane.has(lane)
        || laneOperations.length !== closure.laneOperationCount
      ) {
        throw new Error(`Compiler invocation lane '${lane.localKey}' bootstrap closure no longer owns its lane frontier.`);
      }
    } else {
      this.requireCurrentSiteExecutionDriver(siteDriver);
    }
    if (!Number.isSafeInteger(liveOrdinal) || liveOrdinal < 0) {
      throw new Error(`Compiler attribute '${attribute.occurrenceKey}' has invalid live ordinal ${liveOrdinal}.`);
    }
    if (
      this.forest.nodeForOccurrenceKey(owner.occurrenceKey) !== owner
      || this.forest.attributeForOccurrenceKey(attribute.occurrenceKey) !== attribute
      || attribute.owner !== owner
      || owner.readAttributes()[liveOrdinal] !== attribute
    ) {
      throw new Error(
        `Compiler attribute '${attribute.occurrenceKey}' is not live at owner '${owner.occurrenceKey}' ordinal ${liveOrdinal}.`,
      );
    }
    this.requireOccurrenceContext(
      siteContext ?? this.bootstrapContextsByLane.get(lane)!,
      attribute,
    );
    if ((attribute.inputIdentityKey == null) !== (attribute.inputReference == null)) {
      throw new Error(`Compiler attribute '${attribute.occurrenceKey}' has partial input authority.`);
    }

    const transitions = this.attributeValueTransitionsByAttribute.get(attribute) ?? [];
    let replayedValue = attribute.initialValue;
    let state = TemplateCompilerReachedAttributeScalarState.Exact;
    for (const transition of transitions) {
      if (transition.mutation.previousValue !== replayedValue) {
        state = TemplateCompilerReachedAttributeScalarState.IncoherentTransitionHistory;
        break;
      }
      replayedValue = transition.mutation.nextValue;
    }
    if (
      state === TemplateCompilerReachedAttributeScalarState.Exact
      && attribute.scalarWriteRevision !== transitions.length
    ) {
      state = TemplateCompilerReachedAttributeScalarState.UnledgeredScalarWriteRevision;
    }
    if (
      state === TemplateCompilerReachedAttributeScalarState.Exact
      && replayedValue !== attribute.value
    ) {
      state = TemplateCompilerReachedAttributeScalarState.UnledgeredCurrentValue;
    }

    return new TemplateCompilerReachedAttributeScalarReceipt(
      this.familyAuthority,
      state,
      lane,
      closure,
      siteContext,
      owner,
      attribute,
      liveOrdinal,
      qualifiedCompilerAttributeName(attribute),
      attribute.namespaceUri,
      attribute.prefix,
      attribute.inputIdentityKey,
      attribute.inputReference,
      attribute.generation,
      attribute.initialValue,
      replayedValue,
      attribute.value,
      attribute.scalarWriteRevision,
      [...transitions],
      this.forest.mutationRevision,
      this.operations.length,
      laneOperations.length,
    );
  }

  admitTargetPlan(targetPlan: TemplateCompilerTargetPlan): TemplateCompilerExecutionLaneReference {
    this.requireMutable();
    this.requireNoPendingAttempt('admit a target plan');
    this.requireNoActiveSiteExecutionDriver('admit a target plan');
    this.requireLegacyStructuralCompatibility('admit a target plan');
    const structuralExecution = this.requireStructuralExecution();
    if (!structuralExecution.readTargetPlans().includes(targetPlan)) {
      throw new Error(`Compiler target plan '${targetPlan.localKey}' belongs to another structural family.`);
    }
    const existing = this.lanesByTargetPlan.get(targetPlan);
    if (existing != null) return existing;
    let lane = this.lanesByLocalKey.get(targetPlan.localKey) ?? null;
    if (lane == null) {
      const structure = structuralExecution.readContextStructure(targetPlan.root);
      if (structure == null) {
        throw new Error(`Compiler target plan '${targetPlan.localKey}' has no attached root carrier structure.`);
      }
      lane = this.admitInvocation(
        targetPlan.localKey,
        structure.compilerCarrier,
        structure.compilerContent,
      );
    } else if (lane.targetPlan != null) {
      throw new Error(`Compiler execution lane key '${targetPlan.localKey}' collides with another target plan.`);
    }
    return this.attachTargetPlan(lane, targetPlan);
  }

  /** Compatibility path available only to sessions born from already-planned structural replay. */
  attachTargetPlan(
    lane: TemplateCompilerExecutionLaneReference,
    targetPlan: TemplateCompilerTargetPlan,
  ): TemplateCompilerExecutionLaneReference {
    this.requireMutable();
    this.requireNoPendingAttempt('attach a target plan');
    this.requireNoActiveSiteExecutionDriver('attach a target plan');
    this.requireLegacyStructuralCompatibility('attach a target plan');
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (!targetPlan.isSealed) {
      throw new Error(`Compiler target plan '${targetPlan.localKey}' must be sealed before invocation attachment.`);
    }
    const structuralExecution = this.requireStructuralExecution();
    if (!structuralExecution.readTargetPlans().includes(targetPlan)) {
      throw new Error(`Compiler target plan '${targetPlan.localKey}' belongs to another structural family.`);
    }
    const structure = structuralExecution.readContextStructure(targetPlan.root);
    if (
      structure == null
      || structure.compilerCarrier !== lane.compilerCarrier
      || structure.compilerContent !== lane.compilerContent
    ) {
      throw new Error(`Compiler target plan '${targetPlan.localKey}' does not own invocation lane '${lane.localKey}'.`);
    }
    const existing = this.lanesByTargetPlan.get(targetPlan) ?? null;
    if (existing != null && existing !== lane) {
      throw new Error(`Compiler target plan '${targetPlan.localKey}' already belongs to another invocation lane.`);
    }
    lane.bindTargetPlan(this.familyAuthority, targetPlan);
    this.lanesByTargetPlan.set(targetPlan, lane);
    return lane;
  }

  admitContext(
    lane: TemplateCompilerExecutionLaneReference,
    targetContext: TemplateCompilerTargetContextPlan,
  ): TemplateCompilerExecutionContextReference {
    this.requireMutable();
    this.requireNoPendingAttempt('admit a target context');
    this.requireNoActiveSiteExecutionDriver('admit a target context');
    this.requireLane(lane);
    this.requireOpenLane(lane);
    const targetPlan = lane.targetPlan;
    const structuralExecution = this.requireStructuralExecution();
    if (
      targetPlan == null
      || targetPlan.contextForLocalKey(targetContext.localKey) !== targetContext
      || structuralExecution.contextForLocalKey(targetContext.localKey) !== targetContext
    ) {
      throw new Error(`Compiler target context '${targetContext.localKey}' belongs to another structural family lane.`);
    }
    const existing = this.contextsByTargetContext.get(targetContext);
    if (existing != null) {
      if (existing.lane !== lane) {
        throw new Error(`Compiler target context '${targetContext.localKey}' belongs to another execution lane.`);
      }
      return existing;
    }
    if (this.contextsByLocalKey.has(targetContext.localKey)) {
      throw new Error(`Compiler target context key '${targetContext.localKey}' collides in the execution family.`);
    }
    const laneContexts = this.contextsByLane.get(lane)!;
    const context = new TemplateCompilerExecutionContextReference(
      this.familyAuthority,
      lane,
      targetContext,
      this.contexts.length,
      laneContexts.length,
    );
    this.contexts.push(context);
    laneContexts.push(context);
    this.contextsByTargetContext.set(targetContext, context);
    this.contextsByLocalKey.set(targetContext.localKey, context);
    this.operationsByContext.set(context, []);
    return context;
  }

  private admitInvocation(
    localKey: string,
    compilerCarrier: TemplateCompilerElementOccurrence,
    compilerContent: TemplateCompilerFragmentOccurrence,
  ): TemplateCompilerExecutionLaneReference {
    this.requireMutable();
    this.requireNoPendingAttempt('admit a compiler invocation');
    this.requireNoActiveSiteExecutionDriver('admit a compiler invocation');
    if (this.lanesByLocalKey.has(localKey)) {
      throw new Error(`Compiler execution lane key '${localKey}' is already admitted.`);
    }
    const carrierLane = this.lanesByCompilerCarrier.get(compilerCarrier) ?? null;
    const contentLane = this.lanesByCompilerContent.get(compilerContent) ?? null;
    if (carrierLane != null || contentLane != null) {
      throw new Error(
        `Compiler invocation '${localKey}' reuses the carrier/content of '${(carrierLane ?? contentLane)!.localKey}'.`,
      );
    }
    if (this.lanes.length === 0 && compilerCarrier !== this.forest.compilerCarrier) {
      throw new Error(`Compiler invocation '${localKey}' cannot precede the root compiler carrier.`);
    }
    if (
      this.forest.nodeForOccurrenceKey(compilerCarrier.occurrenceKey) !== compilerCarrier
      || this.forest.nodeForOccurrenceKey(compilerContent.occurrenceKey) !== compilerContent
      || compilerCarrier.templateContent !== compilerContent
      || compilerContent.parent !== compilerCarrier
    ) {
      throw new Error(`Compiler invocation '${localKey}' does not own one exact carrier/content pair in this forest.`);
    }
    const lane = new TemplateCompilerExecutionLaneReference(
      this.familyAuthority,
      localKey,
      compilerCarrier,
      compilerContent,
      this.lanes.length,
    );
    const bootstrapContext = new TemplateCompilerBootstrapContextReference(
      this.familyAuthority,
      lane,
      this.bootstrapContexts.length,
    );
    this.lanes.push(lane);
    this.lanesByLocalKey.set(localKey, lane);
    this.lanesByCompilerCarrier.set(compilerCarrier, lane);
    this.lanesByCompilerContent.set(compilerContent, lane);
    this.bootstrapContexts.push(bootstrapContext);
    this.bootstrapContextsByLane.set(lane, bootstrapContext);
    this.invocationPhases.set(lane, TemplateCompilerInvocationPhase.CompilerHooks);
    this.contextsByLane.set(lane, []);
    this.operationsByLane.set(lane, []);
    this.operationsByContext.set(bootstrapContext, []);
    return lane;
  }

  occurrenceTarget(
    context: TemplateCompilerOperationContextReference,
    occurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
  ): TemplateCompilerOccurrenceOperationTarget {
    this.requireContext(context);
    this.requireOccurrenceContext(context, occurrence);
    return new TemplateCompilerOccurrenceOperationTarget(
      this.familyAuthority,
      context,
      occurrence,
    );
  }

  callableEffectTarget(
    context: TemplateCompilerOperationContextReference,
    callable: TemplateCompilerCallableReference,
    actedOnOccurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
  ): TemplateCompilerCallableEffectOperationTarget {
    const actedOn = this.occurrenceTarget(context, actedOnOccurrence);
    return new TemplateCompilerCallableEffectOperationTarget(
      this.familyAuthority,
      callable,
      actedOn,
    );
  }

  compilerHookTarget(
    context: TemplateCompilerBootstrapContextReference,
    hookSet: TemplateCompilerHookSet,
    operationStage: TemplateCompilerHookOperationStage,
    entryOrdinal: number | null,
    callable: TemplateCompilerCallableReference | null = null,
  ): TemplateCompilerHookOperationTarget {
    const actedOn = this.occurrenceTarget(context, context.compilerCarrier);
    return new TemplateCompilerHookOperationTarget(
      this.familyAuthority,
      hookSet,
      operationStage,
      entryOrdinal,
      callable,
      actedOn,
    );
  }

  beginOperation(request: TemplateCompilerOperationAttemptRequest): TemplateCompilerPendingOperationAttempt {
    this.requireMutable();
    this.requireNoPendingAttempt('begin another operation');
    this.requireContext(request.context);
    this.requireOpenLane(request.context.lane);
    this.requireSiteExecutionDriver(
      request.context,
      request.operationKind,
      request.siteExecutionDriver ?? null,
    );
    this.requireBootstrapDriver(
      request.context,
      request.operationKind,
      request.bootstrapDriver ?? null,
    );
    if (request.operationKey.length === 0) {
      throw new Error('Compiler operation requires a non-empty key.');
    }
    if (this.operationsByKey.has(request.operationKey)) {
      throw new Error(`Compiler operation '${request.operationKey}' already exists.`);
    }
    if (request.causeHandles.length === 0) {
      throw new Error(`Compiler operation '${request.operationKey}' requires at least one semantic cause.`);
    }
    this.requireCurrentTarget(request.context, request.operationKind, request.target);
    const producedProductHandles = request.producedProductHandles ?? [];
    this.assertProducedProductsAvailable(request.operationKey, producedProductHandles);
    this.advanceInvocationPhase(request.context, request.operationKind);

    // Attempt data crosses the driver/session boundary before mechanical execution. This snapshot is the event-time
    // authority that remains valid when the operation intentionally moves or consumes its target occurrence.
    const attempt = new TemplateCompilerPendingOperationAttempt(
      this.familyAuthority,
      request.operationKey,
      this.operations.length,
      request.context,
      request.operationKind,
      request.executionMechanism,
      request.target,
      [...request.causeHandles],
      [...producedProductHandles],
      request.sourceAddressHandle ?? null,
      this.forest.mutationRevision,
      this.operationsByLane.get(request.context.lane)!.length,
      request.siteExecutionDriver ?? null,
    );
    const mutationOverlay = new TemplateCompilerPendingMutationOverlay();
    const authorityBatch = this.mutationAuthority.beginExecutionBatch(
      this.familyAuthority,
      attempt.context.localKey,
      attempt.operationKey,
      attempt.causeHandles,
      mutationOverlay,
    );
    this.pendingAttempt = attempt;
    this.pendingMutationOverlay = mutationOverlay;
    this.pendingAuthorityBatch = authorityBatch;
    return attempt;
  }

  completeOperation(
    attempt: TemplateCompilerPendingOperationAttempt,
    completion: TemplateCompilerOperationCompletion,
  ): TemplateCompilerOperation {
    this.requireMutable();
    if (
      this.pendingAttempt !== attempt
      || !attempt.isOwnedBy(this.familyAuthority)
    ) {
      throw new Error(`Compiler operation attempt '${attempt.operationKey}' is not the pending family attempt.`);
    }
    this.assertMechanismCompletion(
      attempt.executionMechanism,
      completion,
      attempt.operationKey,
    );
    const authorityBatch = this.requirePendingAuthorityBatch(attempt);
    const batchState = mutationBatchStateForCompletion(completion.completionKind);
    const mutationBatch = this.requirePendingMutationOverlay(attempt).finish(
      batchState,
      this.mutationAuthority.readPendingGenerations(authorityBatch),
    );
    const isSiteExecution = attempt.context instanceof TemplateCompilerSiteExecutionContextReference;
    const isDocumentAdoption = attempt.operationKind === TemplateCompilerOperationKind.DocumentAdoption;
    const siteNodeDetachments = mutationBatch.nodeDetachmentMutations;
    const siteTopologyIsExact = attempt.operationKind === TemplateCompilerOperationKind.ProjectionSlotConsumption
      ? attempt.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && mutationBatch.topologyMutations.length === mutationBatch.attributeDetachmentMutations.length
        && mutationBatch.occurrenceGenerationReservations.length === 0 && mutationBatch.scalarMutationCount === 0
      : mutationBatch.isSourceHookTopology()
        && (attempt.executionMechanism === TemplateCompilerOperationExecutionMechanism.StaticCallable
          || (mutationBatch.topologyMutations.length === siteNodeDetachments.length
            && mutationBatch.occurrenceGenerationReservations.length === 0));
    const siteMutationsAreExact = isDocumentAdoption
      ? attempt.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && completion.completionKind === TemplateCompilerOperationCompletionKind.Complete
        && mutationBatch.nodeDocumentMutations.length > 0
        && mutationBatch.topologyMutations.length === 0
        && mutationBatch.occurrenceGenerationReservations.length === 0
        && mutationBatch.scalarMutationCount === 0
      : mutationBatch.nodeDocumentMutations.length === 0 && siteTopologyIsExact;
    const siteEagerMutationDelta = mutationBatch.siteTopologyMutationDelta + mutationBatch.nodeDocumentMutations.length;
    if (
      isSiteExecution
      && (
        this.forest.mutationRevision !== attempt.startForestMutationRevision + siteEagerMutationDelta
        || !siteMutationsAreExact
        || (siteNodeDetachments.length > 0
          && (
            attempt.operationKind !== TemplateCompilerOperationKind.ProcessContent
            || (attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
              && attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.StaticCallable)
          ))
      )
    ) {
      throw new Error(
        `Compiler site operation '${attempt.operationKey}' has an unledgered or unsupported forest mutation before scalar commit.`,
      );
    }
    this.mutationAuthority.finishExecutionBatch(
      this.familyAuthority,
      authorityBatch,
      batchState === TemplateCompilerMutationBatchState.Committed,
      mutationBatch,
    );
    if (mutationBatch.state === TemplateCompilerMutationBatchState.Committed) {
      for (const mutation of mutationBatch.attributeValueMutations) {
        this.forest.rewriteAttributeValue(mutation.attribute, mutation.nextValue);
      }
      for (const mutation of mutationBatch.characterDataMutations) {
        this.forest.rewriteCharacterData(mutation.node, mutation.nextValue);
      }
    }
    if (
      isSiteExecution
      && mutationBatch.state === TemplateCompilerMutationBatchState.Committed
      && this.forest.mutationRevision !== attempt.startForestMutationRevision + siteEagerMutationDelta
        + mutationBatch.scalarMutationCount
    ) {
      throw new Error(
        `Compiler site operation '${attempt.operationKey}' lost exact mutation currentness after scalar commit.`,
      );
    }

    // No current-occurrence lookup belongs here: successful structural execution may intentionally have moved or
    // consumed the target. The pending attempt already proved its exact context immediately before that work began.
    const operation = new TemplateCompilerOperation(
      this.familyAuthority,
      attempt.operationKey,
      attempt.executionOrdinal,
      attempt.context,
      attempt.operationKind,
      attempt.executionMechanism,
      attempt.target,
      completion,
      mutationBatch,
      attempt.causeHandles,
      attempt.producedProductHandles,
      attempt.sourceAddressHandle,
      attempt.startForestMutationRevision,
      this.forest.mutationRevision,
      attempt.laneOperationOrdinal,
    );
    this.operations.push(operation);
    this.operationsByKey.set(operation.operationKey, operation);
    this.operationsByLane.get(operation.lane)!.push(operation);
    this.operationsByContext.get(operation.context)!.push(operation);
    this.recordCommittedAttributeValueTransitions(operation);
    for (const productHandle of operation.producedProductHandles) {
      this.producedProducts.set(productHandle, operation);
    }
    if (isTerminalCompilerCompletion(operation.completion.completionKind)) {
      this.terminalOperationsByLane.set(operation.lane, operation);
    }
    if (attempt.siteExecutionDriver != null) {
      attempt.siteExecutionDriver.advance(
        this.familyAuthority,
        this.forest.mutationRevision,
        this.operations.length,
        this.operationsByLane.get(operation.lane)!.length,
      );
    }
    this.pendingAttempt = null;
    this.pendingMutationOverlay = null;
    this.pendingAuthorityBatch = null;
    return operation;
  }

  private recordCommittedAttributeValueTransitions(operation: TemplateCompilerOperation): void {
    if (operation.mutationBatch.state !== TemplateCompilerMutationBatchState.Committed) {
      return;
    }
    for (const mutation of operation.mutationBatch.attributeValueMutations) {
      const transitions = this.attributeValueTransitionsByAttribute.get(mutation.attribute);
      const transition = new TemplateCompilerAttributeValueTransition(operation, mutation);
      if (transitions == null) {
        this.attributeValueTransitionsByAttribute.set(mutation.attribute, [transition]);
      } else {
        transitions.push(transition);
      }
      this.attributeValueTransitionCount++;
    }
  }

  /** Reserve generation metadata during mechanical work inside the exact pending operation batch. */
  createGeneration(
    attempt: TemplateCompilerPendingOperationAttempt,
    role: TemplateCompilerGeneratedOccurrenceRole,
    outputOrdinal: number,
  ): TemplateCompilerOccurrenceGeneration {
    return this.createGenerationOutput(
      attempt,
      attempt.operationKey,
      attempt.causeHandles,
      role,
      outputOrdinal,
    );
  }

  /** Reserve one independently identified/caused output inside a wider pending compiler operation. */
  createGenerationOutput(
    attempt: TemplateCompilerPendingOperationAttempt,
    generationOperationKey: string,
    generationCauseHandles: readonly ClaimEndpointHandle[],
    role: TemplateCompilerGeneratedOccurrenceRole,
    outputOrdinal: number,
  ): TemplateCompilerOccurrenceGeneration {
    if (
      this.pendingAttempt !== attempt
      || !attempt.isOwnedBy(this.familyAuthority)
    ) {
      throw new Error(
        `Compiler generation '${attempt.operationKey}' requires its exact pending mutation batch.`,
      );
    }
    if (attempt.context instanceof TemplateCompilerSiteExecutionContextReference
      && !(attempt.operationKind === TemplateCompilerOperationKind.ProcessContent
        && attempt.executionMechanism === TemplateCompilerOperationExecutionMechanism.StaticCallable
        && (role === TemplateCompilerGeneratedOccurrenceRole.HookAttribute
          || role === TemplateCompilerGeneratedOccurrenceRole.HookElement
          || role === TemplateCompilerGeneratedOccurrenceRole.HookText
          || role === TemplateCompilerGeneratedOccurrenceRole.HookComment
          || role === TemplateCompilerGeneratedOccurrenceRole.HookFragment))) {
      throw new Error(
        `Compiler site operation '${attempt.operationKey}' does not admit generated structure before typed site topology exists.`,
      );
    }
    return this.mutationAuthority.reserveExecutionGeneration(
      this.familyAuthority,
      this.requirePendingAuthorityBatch(attempt),
      role,
      outputOrdinal,
      generationOperationKey,
      generationCauseHandles,
    );
  }

  private assertProducedProductsAvailable(
    operationKey: string,
    producedProductHandles: readonly ProductHandle[],
  ): void {
    const localProducts = new Set<ProductHandle>();
    for (const productHandle of producedProductHandles) {
      if (localProducts.has(productHandle)) {
        throw new Error(`Compiler operation '${operationKey}' repeats produced product '${productHandle}'.`);
      }
      const prior = this.producedProducts.get(productHandle);
      if (prior != null) {
        throw new Error(
          `Compiler product '${productHandle}' is produced by both '${prior.operationKey}' and '${operationKey}'.`,
        );
      }
      localProducts.add(productHandle);
    }
  }

  seal(): TemplateCompilerExecutionSequence {
    if (this.sealed) return this.sequence;
    this.requireNoPendingAttempt('seal the execution family');
    let lastContextFamilyForestRevision = -1;
    let lastContextFamilyGlobalOperationCount = -1;
    for (const [lane, attachment] of this.contextFamilyAttachmentsByLane) {
      const closure = this.contextFamilyTargetClosuresByLane.get(lane) ?? null;
      if (closure?.attachment !== attachment) {
        throw new Error(`Compiler invocation lane '${lane.localKey}' has not closed context-family target execution.`);
      }
      if (!attachment.committedAllocation.isCurrent()) {
        throw new Error(`Compiler invocation lane '${lane.localKey}' lost terminal family allocation authority.`);
      }
      lastContextFamilyForestRevision = Math.max(
        lastContextFamilyForestRevision,
        closure.forestMutationRevision,
      );
      lastContextFamilyGlobalOperationCount = Math.max(
        lastContextFamilyGlobalOperationCount,
        closure.globalOperationCount,
      );
    }
    if (
      this.contextFamilyAttachmentsByLane.size > 0
      && (
        lastContextFamilyForestRevision !== this.forest.mutationRevision
        || lastContextFamilyGlobalOperationCount !== this.operations.length
      )
    ) {
      throw new Error(`Compiler execution family '${this.familyKey}' advanced after context-family target closure.`);
    }
    if (this.contextFamilyAttachmentsByLane.size > 0) {
      this.requireStructuralExecution().assertCoherent();
    }
    this.assertCoherent();
    this.sealed = true;
    return this.sequence;
  }

  assertCoherent(): void {
    this.requireNoPendingAttempt('assert family coherence');
    if (this.activeBootstrapDriversByLane.size > 0) {
      throw new Error(`Compiler execution family '${this.familyKey}' still has an active bootstrap driver.`);
    }
    if (this.activeSiteExecutionDriver != null) {
      throw new Error(`Compiler execution family '${this.familyKey}' still has an active site driver.`);
    }
    this.mutationAuthority.assertGeneratedInventory();
    if (this.lanes.length === 0) {
      throw new Error(`Compiler execution family '${this.familyKey}' has no root invocation lane.`);
    }
    const structuralExecution = this.structuralFamily;
    const structuralTargetPlans = structuralExecution?.readTargetPlans() ?? [];
    const plannedLanes = this.lanes.filter((lane) => lane.targetPlan != null);
    if (
      structuralTargetPlans.length !== plannedLanes.length
      || structuralTargetPlans.some((targetPlan) => !this.lanesByTargetPlan.has(targetPlan))
      || this.lanesByLocalKey.size !== this.lanes.length
      || this.lanesByCompilerCarrier.size !== this.lanes.length
      || this.lanesByCompilerContent.size !== this.lanes.length
      || this.invocationPhases.size !== this.lanes.length
      || (structuralExecution == null && plannedLanes.length > 0)
    ) {
      throw new Error(`Compiler execution family '${this.familyKey}' has incomplete structural-plan coverage.`);
    }
    for (const [lane, attachment] of this.contextFamilyAttachmentsByLane) {
      const contexts = this.contextsByLane.get(lane) ?? [];
      const closure = this.contextFamilyTargetClosuresByLane.get(lane) ?? null;
      const laneOperations = this.operationsByLane.get(lane) ?? [];
      if (
        attachment.execution !== this
        || attachment.target.allocation.rows.receipt.endpoint.lane !== lane
        || attachment.structuralExecution !== structuralExecution
        || lane.targetPlan !== attachment.target.targetPlan
        || attachment.committedAllocation.prepared !== attachment.target.allocation.preparedAllocation
        || !attachment.committedAllocation.isCurrent()
        || (closure != null && (
          !closure.isModuleConstructed()
          || closure.attachment !== attachment
          || closure.forestMutationRevision > this.forest.mutationRevision
          || closure.globalOperationCount > this.operations.length
          || closure.laneOperationCount !== laneOperations.length
          || this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.TargetClosed
        ))
        || (closure == null
          && this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.TargetExecution)
        || contexts.length !== attachment.contexts.length
        || contexts.some((context, ordinal) => context !== attachment.contexts[ordinal])
      ) {
        throw new Error(`Compiler invocation lane '${lane.localKey}' has incoherent context-family target ownership.`);
      }
    }
    if ([...this.contextFamilyTargetClosuresByLane.keys()].some((lane) =>
      !this.contextFamilyAttachmentsByLane.has(lane)
    )) {
      throw new Error(`Compiler execution family '${this.familyKey}' has a closure without a family attachment.`);
    }
    const visitedBootstrapContexts = new Set<TemplateCompilerBootstrapContextReference>();
    const visitedSiteContexts = new Set<TemplateCompilerSiteExecutionContextReference>();
    const visitedContexts = new Set<TemplateCompilerExecutionContextReference>();
    for (const [laneOrdinal, lane] of this.lanes.entries()) {
      const targetPlan = lane.targetPlan;
      const bootstrapContext = this.bootstrapContextsByLane.get(lane) ?? null;
      const bootstrapClosure = this.bootstrapClosuresByLane.get(lane) ?? null;
      const siteContext = this.siteContextsByLane.get(lane) ?? null;
      const invocationPhase = this.invocationPhases.get(lane);
      if (targetPlan == null && !this.terminalOperationsByLane.has(lane)) {
        throw new Error(
          `Compiler execution lane '${lane.localKey}' has no target plan or terminal bootstrap outcome.`,
        );
      }
      if (
        !lane.isOwnedBy(this.familyAuthority)
        || lane.ordinal !== laneOrdinal
        || this.lanesByLocalKey.get(lane.localKey) !== lane
        || this.lanesByCompilerCarrier.get(lane.compilerCarrier) !== lane
        || this.lanesByCompilerContent.get(lane.compilerContent) !== lane
        || invocationPhase == null
        || bootstrapContext == null
        || !bootstrapContext.isOwnedBy(this.familyAuthority)
        || bootstrapContext.lane !== lane
        || bootstrapContext.ordinal !== laneOrdinal
        || this.bootstrapContexts[laneOrdinal] !== bootstrapContext
        || (targetPlan != null && this.lanesByTargetPlan.get(targetPlan) !== lane)
        || (invocationPhase === TemplateCompilerInvocationPhase.BootstrapClosed && bootstrapClosure == null)
        || (bootstrapClosure != null && (
          !bootstrapClosure.isOwnedBy(this.familyAuthority)
          || bootstrapClosure.lane !== lane
          || bootstrapClosure.hookBootstrap.lane !== lane
          || bootstrapClosure.localExtraction.lane !== lane
          || bootstrapClosure.forestMutationRevision > this.forest.mutationRevision
          || bootstrapClosure.laneOperationCount > this.sequence.readLaneOperations(lane).length
          || (
            invocationPhase !== TemplateCompilerInvocationPhase.BootstrapClosed
            && invocationPhase !== TemplateCompilerInvocationPhase.SiteExecution
            && invocationPhase !== TemplateCompilerInvocationPhase.TargetExecution
            && invocationPhase !== TemplateCompilerInvocationPhase.TargetClosed
          )
        ))
        || (invocationPhase === TemplateCompilerInvocationPhase.SiteExecution && (
          siteContext == null || targetPlan != null
        ))
        || (siteContext != null && (
          !siteContext.isOwnedBy(this.familyAuthority)
          || siteContext.lane !== lane
          || siteContext.bootstrapClosure !== bootstrapClosure
          || this.siteContexts[siteContext.ordinal] !== siteContext
        ))
      ) {
        throw new Error(`Compiler execution lane '${lane.localKey}' has incoherent family ownership.`);
      }
      visitedBootstrapContexts.add(bootstrapContext);
      if (siteContext != null) visitedSiteContexts.add(siteContext);
      const laneContexts = this.contextsByLane.get(lane);
      if (
        laneContexts == null
        || (targetPlan != null && laneContexts.length === 0)
        || (targetPlan == null && laneContexts.length > 0)
      ) {
        throw new Error(`Compiler execution lane '${lane.localKey}' has no target contexts.`);
      }
      for (const [laneContextOrdinal, context] of laneContexts.entries()) {
        if (
          targetPlan == null
          || structuralExecution == null
          || visitedContexts.has(context)
          || !context.isOwnedBy(this.familyAuthority)
          || context.lane !== lane
          || context.laneOrdinal !== laneContextOrdinal
          || this.contextsByTargetContext.get(context.targetContext) !== context
          || this.contextsByLocalKey.get(context.localKey) !== context
          || targetPlan.contextForLocalKey(context.localKey) !== context.targetContext
          || structuralExecution.contextForLocalKey(context.localKey) !== context.targetContext
        ) {
          throw new Error(`Compiler execution context '${context.localKey}' has incoherent structural ownership.`);
        }
        visitedContexts.add(context);
      }
    }
    for (const [operation, lane] of this.extractedLanesByOperation) {
      if (
        operation.operationKind !== TemplateCompilerOperationKind.LocalTemplateExtraction
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
        || !(operation.target instanceof TemplateCompilerOccurrenceOperationTarget)
        || operation.target.occurrence !== lane.compilerCarrier
        || this.lanesByCompilerCarrier.get(lane.compilerCarrier) !== lane
      ) {
        throw new Error(`Compiler extraction operation '${operation.operationKey}' has an incoherent child lane.`);
      }
    }
    const structuralContexts = structuralExecution?.readContexts() ?? [];
    if (
      visitedBootstrapContexts.size !== this.bootstrapContexts.length
      || visitedSiteContexts.size !== this.siteContexts.length
      || visitedContexts.size !== this.contexts.length
      || structuralContexts.length !== this.contexts.length
      || structuralContexts.some((context) => !this.contextsByTargetContext.has(context))
      || this.contexts.some((context, ordinal) => context.ordinal !== ordinal || !visitedContexts.has(context))
    ) {
      throw new Error(`Compiler execution family '${this.familyKey}' has incomplete structural-context coverage.`);
    }

    const operationKeys = new Set<string>();
    const producedProducts = new Map<ProductHandle, TemplateCompilerOperation>();
    const replayedAttributeValues = new Map<TemplateCompilerAttributeOccurrence, string>();
    const replayedCharacterData = new Map<TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence, string>();
    const characterDataWriteCounts = new Map<TemplateCompilerTextOccurrence | TemplateCompilerCommentOccurrence, number>();
    const expectedAttributeValueTransitionCounts = new Map<TemplateCompilerAttributeOccurrence, number>();
    let expectedAttributeValueTransitionCount = 0;
    const terminalOperations = new Map<TemplateCompilerExecutionLaneReference, TemplateCompilerOperation>();
    const expectedLaneOperations = new Map(
      this.lanes.map((lane) => [lane, [] as TemplateCompilerOperation[]]),
    );
    const expectedContextOperations = new Map(
      [...this.bootstrapContexts, ...this.siteContexts, ...this.contexts]
        .map((context) => [context, [] as TemplateCompilerOperation[]] as const),
    );
    const admittedOperationContexts = new Set<TemplateCompilerOperationContextReference>([
      ...this.bootstrapContexts,
      ...this.siteContexts,
      ...this.contexts,
    ]);
    for (const [executionOrdinal, operation] of this.operations.entries()) {
      const expectedLaneOperationOrdinal = expectedLaneOperations.get(operation.lane)?.length ?? -1;
      if (
        !operation.isOwnedBy(this.familyAuthority)
        || operation.executionOrdinal !== executionOrdinal
        || operation.laneOperationOrdinal !== expectedLaneOperationOrdinal
        || operation.startForestMutationRevision > operation.endForestMutationRevision
        || operation.endForestMutationRevision > this.forest.mutationRevision
        || operationKeys.has(operation.operationKey)
        || this.operationsByKey.get(operation.operationKey) !== operation
        || !admittedOperationContexts.has(operation.context)
        || (operation.context instanceof TemplateCompilerSiteExecutionContextReference
          && operation.operationKind !== TemplateCompilerOperationKind.ProcessContent
          && operation.operationKind !== TemplateCompilerOperationKind.DocumentAdoption
          && operation.operationKind !== TemplateCompilerOperationKind.ProjectionSlotConsumption)
      ) {
        throw new Error(`Compiler operation '${operation.operationKey}' has incoherent family order or ownership.`);
      }
      if (terminalOperations.has(operation.lane)) {
        throw new Error(`Compiler execution lane '${operation.lane.localKey}' continues after terminal completion.`);
      }
      if (operation.causeHandles.length === 0) {
        throw new Error(`Compiler operation '${operation.operationKey}' has no semantic cause.`);
      }
      this.assertMechanismCompletion(
        operation.executionMechanism,
        operation.completion,
        operation.operationKey,
      );
      if (operation.mutationBatch.state !== mutationBatchStateForCompletion(operation.completion.completionKind)) {
        throw new Error(`Compiler operation '${operation.operationKey}' has an incoherent mutation-batch outcome.`);
      }
      for (const generation of operation.mutationBatch.occurrenceGenerationReservations) {
        const completedBatch = this.mutationAuthority.completedBatchForGeneration(generation);
        if (
          operation.mutationBatch.state === TemplateCompilerMutationBatchState.Committed
            ? completedBatch?.sourceBatch !== operation.mutationBatch
            : completedBatch != null
        ) {
          throw new Error(
            `Compiler operation '${operation.operationKey}' has incoherent occurrence-generation authority.`,
          );
        }
      }
      const siteNodeDetachments = operation.mutationBatch.nodeDetachmentMutations;
      const siteTopologyIsExact = operation.mutationBatch.topologyMutations.length === siteNodeDetachments.length
        && siteNodeDetachments.every((mutation) =>
          mutation.previousParent != null
          && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
        );
      const isSiteProcessContent = operation.context instanceof TemplateCompilerSiteExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.ProcessContent;
      const isSiteProjectionSlots = operation.context instanceof TemplateCompilerSiteExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.ProjectionSlotConsumption;
      const isSiteDocumentAdoption = operation.context instanceof TemplateCompilerSiteExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.DocumentAdoption;
      if (isSiteDocumentAdoption && (
        operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
        || operation.mutationBatch.scalarMutationCount > 0
        || operation.mutationBatch.occurrenceGenerationReservations.length > 0
        || operation.mutationBatch.topologyMutations.length > 0
        || operation.mutationBatch.nodeDocumentMutations.length === 0
        || operation.endForestMutationRevision !== operation.startForestMutationRevision
          + operation.mutationBatch.nodeDocumentMutations.length
      )) throw new Error('Document adoption operation lost its exact document-change history.');
      if (operation.mutationBatch.nodeDocumentMutations.length > 0 && !isSiteDocumentAdoption) {
        throw new Error(`Compiler operation '${operation.operationKey}' owns unsupported document-change history.`);
      }
      for (const mutation of operation.mutationBatch.nodeDocumentMutations) {
        if (this.forest.nodeForOccurrenceKey(mutation.node.occurrenceKey) !== mutation.node) {
          throw new Error(`Compiler operation '${operation.operationKey}' adopted a node from another forest.`);
        }
      }
      if (isSiteProjectionSlots && (
        operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
        || operation.mutationBatch.scalarMutationCount > 0
        || operation.mutationBatch.occurrenceGenerationReservations.length > 0
        || operation.mutationBatch.topologyMutations.length !== operation.mutationBatch.attributeDetachmentMutations.length
        || operation.endForestMutationRevision !== operation.startForestMutationRevision + operation.mutationBatch.topologyMutations.length
      )) throw new Error('Projection slot operation lost its exact attribute-removal history.');
      const isTargetAttributeDisposition = operation.context instanceof TemplateCompilerExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.AttributeDisposition
        && operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && operation.mutationBatch.topologyMutations.length === 1
        && operation.mutationBatch.attributeDetachmentMutations.length === 1;
      const isTargetTextDisposition = operation.context instanceof TemplateCompilerExecutionContextReference
        && (operation.operationKind === TemplateCompilerOperationKind.TextInterpolationExpansion
          || operation.operationKind === TemplateCompilerOperationKind.TextContentConsumption)
        && operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && operation.mutationBatch.topologyMutations.length === 1
        && operation.mutationBatch.nodeDetachmentMutations.length === 1
        && siteTopologyIsExact;
      const isTargetContainerlessReplacement = operation.context instanceof TemplateCompilerExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.ContainerlessReplacement
        && operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && operation.mutationBatch.topologyMutations.length === 1
        && operation.mutationBatch.nodeDetachmentMutations.length === 1
        && siteTopologyIsExact;
      const isTargetTemplateControllerWrapping = operation.context instanceof TemplateCompilerExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.TemplateControllerWrapping
        && operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && operation.mutationBatch.topologyMutations.length === 1
        && operation.mutationBatch.nodeDetachmentMutations.length === 1
        && siteTopologyIsExact;
      const projectionTopology = operation.mutationBatch.topologyMutations;
      const isTargetProjectionExtraction = operation.context instanceof TemplateCompilerExecutionContextReference
        && operation.operationKind === TemplateCompilerOperationKind.ProjectionExtraction
        && operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
        && projectionTopology.length > 0
        && projectionTopology.every((mutation) =>
          mutation instanceof TemplateCompilerAttributeDetachmentMutation
          || (mutation instanceof TemplateCompilerNodeDetachmentMutation
            && mutation.previousParent != null
            && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
          )
        );
      if (
        isSiteProcessContent
        && (
          !operation.mutationBatch.isSourceHookTopology()
          || (operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.StaticCallable
            && (!siteTopologyIsExact || operation.mutationBatch.occurrenceGenerationReservations.length > 0))
          || (siteNodeDetachments.length > 0
            && operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
            && operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.StaticCallable)
          || operation.endForestMutationRevision !== operation.startForestMutationRevision
            + operation.mutationBatch.siteTopologyMutationDelta
            + (operation.mutationBatch.state === TemplateCompilerMutationBatchState.Committed
              ? operation.mutationBatch.scalarMutationCount
              : operation.mutationBatch.siteTopologyMutationDelta > 0 ? 1 : 0)
        )
      ) {
        throw new Error(`Compiler site operation '${operation.operationKey}' has incoherent mutation currentness.`);
      }
      const topologyIsAdmitted = operation.operationKind === TemplateCompilerOperationKind.LocalTemplateExtraction
        || isSiteProjectionSlots
        || isTargetAttributeDisposition
        || isTargetTextDisposition
        || isTargetContainerlessReplacement
        || isTargetTemplateControllerWrapping
        || isTargetProjectionExtraction
        || (isSiteProcessContent
          && (operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.BuiltIn
            || operation.executionMechanism === TemplateCompilerOperationExecutionMechanism.StaticCallable)
          && operation.mutationBatch.isSourceHookTopology());
      if (
        operation.mutationBatch.topologyMutations.length > 0
        && !topologyIsAdmitted
      ) {
        throw new Error(
          `Compiler operation '${operation.operationKey}' owns unsupported topology mutation history.`,
        );
      }
      for (const mutation of operation.mutationBatch.topologyMutations) {
        if (mutation instanceof TemplateCompilerNodeCreationMutation) {
          if (!isSiteProcessContent || operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.StaticCallable
            || mutation.node.generation == null
            || !operation.mutationBatch.occurrenceGenerationReservations.includes(mutation.node.generation)
            || (operation.mutationBatch.state === TemplateCompilerMutationBatchState.Committed
              && this.forest.nodeForOccurrenceKey(mutation.node.occurrenceKey) !== mutation.node)) {
            throw new Error(`Compiler operation '${operation.operationKey}' has a foreign source factory output.`);
          }
          continue;
        }
        if (operation.mutationBatch.state === TemplateCompilerMutationBatchState.Discarded
          && !(mutation instanceof TemplateCompilerNodeDetachmentMutation)
          && !(mutation instanceof TemplateCompilerNodePlacementMutation)
          && mutation.attribute.generation != null
          && operation.mutationBatch.occurrenceGenerationReservations.includes(mutation.attribute.generation)) continue;
        if (mutation instanceof TemplateCompilerNodeDetachmentMutation || mutation instanceof TemplateCompilerNodePlacementMutation) {
          if (operation.mutationBatch.state === TemplateCompilerMutationBatchState.Discarded
            && operation.mutationBatch.nodeCreationMutations.some(creation => creation.node === mutation.node)) continue;
          if (this.forest.nodeForOccurrenceKey(mutation.node.occurrenceKey) !== mutation.node) {
            throw new Error(
              `Compiler operation '${operation.operationKey}' detached a node from another forest.`,
            );
          }
        } else if (
          this.forest.attributeForOccurrenceKey(mutation.attribute.occurrenceKey) !== mutation.attribute
        ) {
          throw new Error(
            `Compiler operation '${operation.operationKey}' detached an attribute from another forest.`,
          );
        }
      }
      for (const mutation of operation.mutationBatch.attributeValueMutations) {
        const previousValue = replayedAttributeValues.get(mutation.attribute) ?? mutation.attribute.initialValue;
        if (mutation.previousValue !== previousValue) {
          throw new Error(
            `Compiler operation '${operation.operationKey}' rewrites attribute '${mutation.attribute.occurrenceKey}' from a stale value.`,
          );
        }
        if (operation.mutationBatch.state === TemplateCompilerMutationBatchState.Committed) {
          const transitionOrdinal = expectedAttributeValueTransitionCounts.get(mutation.attribute) ?? 0;
          const transition = this.attributeValueTransitionsByAttribute.get(mutation.attribute)?.[transitionOrdinal];
          if (
            transition?.operation !== operation
            || transition.mutation !== mutation
          ) {
            throw new Error(
              `Compiler attribute '${mutation.attribute.occurrenceKey}' lost its committed scalar transition index.`,
            );
          }
          expectedAttributeValueTransitionCounts.set(mutation.attribute, transitionOrdinal + 1);
          expectedAttributeValueTransitionCount++;
          replayedAttributeValues.set(mutation.attribute, mutation.nextValue);
        }
      }
      for (const mutation of operation.mutationBatch.characterDataMutations) {
        if (!isSiteProcessContent || operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.StaticCallable
          || mutation.previousValue !== (replayedCharacterData.get(mutation.node) ?? mutation.node.initialText)) {
          throw new Error(`Compiler operation '${operation.operationKey}' has incoherent character-data history.`);
        }
        if (operation.mutationBatch.state === TemplateCompilerMutationBatchState.Committed) {
          if (this.forest.nodeForOccurrenceKey(mutation.node.occurrenceKey) !== mutation.node) {
            throw new Error(`Compiler operation '${operation.operationKey}' rewrites a node from another forest.`);
          }
          replayedCharacterData.set(mutation.node, mutation.nextValue);
          characterDataWriteCounts.set(mutation.node, (characterDataWriteCounts.get(mutation.node) ?? 0) + 1);
        }
      }
      this.requireRecordedTarget(operation.context, operation.operationKind, operation.target);
      operationKeys.add(operation.operationKey);
      expectedLaneOperations.get(operation.lane)!.push(operation);
      expectedContextOperations.get(operation.context)!.push(operation);
      for (const productHandle of operation.producedProductHandles) {
        const prior = producedProducts.get(productHandle);
        if (prior != null) {
          throw new Error(
            `Compiler product '${productHandle}' is produced by both '${prior.operationKey}' and '${operation.operationKey}'.`,
          );
        }
        producedProducts.set(productHandle, operation);
      }
      if (isTerminalCompilerCompletion(operation.completion.completionKind)) {
        terminalOperations.set(operation.lane, operation);
      }
    }
    if (
      operationKeys.size !== this.operationsByKey.size
      || producedProducts.size !== this.producedProducts.size
      || [...producedProducts].some(([handle, operation]) => this.producedProducts.get(handle) !== operation)
      || terminalOperations.size !== this.terminalOperationsByLane.size
      || [...terminalOperations].some(([lane, operation]) => this.terminalOperationsByLane.get(lane) !== operation)
      || expectedAttributeValueTransitionCount !== this.attributeValueTransitionCount
      || expectedAttributeValueTransitionCounts.size !== this.attributeValueTransitionsByAttribute.size
      || [...expectedAttributeValueTransitionCounts].some(([attribute, count]) =>
        this.attributeValueTransitionsByAttribute.get(attribute)?.length !== count
      )
      || [...expectedLaneOperations].some(([lane, operations]) =>
        !sameOccurrences(this.operationsByLane.get(lane) ?? [], operations)
      )
      || [...expectedContextOperations].some(([context, operations]) =>
        !sameOccurrences(this.operationsByContext.get(context) ?? [], operations)
      )
    ) {
      throw new Error(`Compiler execution family '${this.familyKey}' has incoherent operation indexes.`);
    }
    for (const attribute of this.forest.readAttributes()) {
      const transitionCount = this.attributeValueTransitionsByAttribute.get(attribute)?.length ?? 0;
      if (attribute.scalarWriteRevision !== transitionCount) {
        throw new Error(
          `Compiler attribute '${attribute.occurrenceKey}' has an unledgered scalar-write revision.`,
        );
      }
      const replayedValue = replayedAttributeValues.get(attribute) ?? attribute.initialValue;
      if (attribute.value !== replayedValue) {
        throw new Error(
          `Compiler attribute '${attribute.occurrenceKey}' does not match its committed scalar mutation history.`,
        );
      }
    }
    for (const node of this.forest.readNodes()) {
      if (!(node instanceof TemplateCompilerTextOccurrence || node instanceof TemplateCompilerCommentOccurrence)) continue;
      if (node.scalarWriteRevision !== (characterDataWriteCounts.get(node) ?? 0)
        || node.text !== (replayedCharacterData.get(node) ?? node.initialText)) {
        throw new Error(`Compiler character data '${node.occurrenceKey}' does not match its committed scalar mutation history.`);
      }
    }
  }

  private closeNoLocalBootstrap(
    lane: TemplateCompilerExecutionLaneReference,
    localExtraction: TemplateCompilerLocalExtractionResult,
  ): readonly TemplateCompilerExtractedInvocationTransfer[] {
    if (
      this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.CompilerHooks
      || localExtraction.operations.length !== 0
      || localExtraction.completedExtractions.length !== 0
      || localExtraction.handoff != null
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' has an incoherent no-local bootstrap result.`);
    }
    return [];
  }

  private closeExtractedLocalBootstrap(
    lane: TemplateCompilerExecutionLaneReference,
    localExtraction: TemplateCompilerLocalExtractionResult,
  ): readonly TemplateCompilerExtractedInvocationTransfer[] {
    const handoff = localExtraction.handoff;
    if (
      this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.LocalTemplateExtraction
      || handoff == null
      || !handoff.isFullSuccessReceipt()
      || handoff.ownerLane !== lane
      || handoff.entries.length === 0
      || !sameOccurrences(handoff.entries, localExtraction.completedExtractions)
    ) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' has an incoherent extracted-local handoff.`);
    }

    const transfers: TemplateCompilerExtractedInvocationTransfer[] = [];
    const childLanes = new Set<TemplateCompilerExecutionLaneReference>();
    for (const extraction of handoff.entries) {
      const childLane = extraction.invocationLane;
      const operation = extraction.carrierDetachmentOperation;
      const carrierDetachments = operation.mutationBatch.nodeDetachmentMutations;
      if (childLane == null) {
        throw new Error(`Extracted local template '${extraction.name}' has no admitted child invocation lane.`);
      }
      this.requireLane(childLane);
      const childContext = this.bootstrapContextsByLane.get(childLane) ?? null;
      if (
        childLane === lane
        || childLanes.has(childLane)
        || childLane.localKey !== extraction.invocationKey
        || childLane.targetPlan != null
        || childLane.compilerCarrier !== extraction.carrier
        || childLane.compilerContent !== extraction.content
        || childContext?.compilerCarrier !== extraction.carrier
        || childContext.compilerContent !== extraction.content
        || this.invocationPhases.get(childLane) !== TemplateCompilerInvocationPhase.CompilerHooks
        || this.sequence.readLaneOperations(childLane).length !== 0
        || !localExtraction.operations.includes(operation)
        || this.extractedLanesByOperation.get(operation) !== childLane
        || operation.operationKind !== TemplateCompilerOperationKind.LocalTemplateExtraction
        || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
        || carrierDetachments.length !== 1
        || carrierDetachments[0]?.node !== extraction.carrier
        || carrierDetachments[0].previousParent !== lane.compilerContent
        || !(operation.target instanceof TemplateCompilerOccurrenceOperationTarget)
        || operation.target.occurrence !== extraction.carrier
      ) {
        throw new Error(`Extracted local template '${extraction.name}' has an incoherent child-lane transfer.`);
      }
      childLanes.add(childLane);
      transfers.push(new TemplateCompilerExtractedInvocationTransfer(extraction, childLane));
    }
    return transfers;
  }

  private beginBootstrapDriver(
    lane: TemplateCompilerExecutionLaneReference,
    driverKind: TemplateCompilerBootstrapDriverKind,
  ): TemplateCompilerBootstrapDriverReference {
    this.requireMutable();
    this.requireNoPendingAttempt('begin bootstrap driver');
    this.requireNoActiveSiteExecutionDriver('begin a bootstrap driver');
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (
      this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.CompilerHooks
      || lane.targetPlan != null
      || (this.contextsByLane.get(lane)?.length ?? 0) > 0
      || this.bootstrapClosuresByLane.has(lane)
    ) {
      throw new Error(`Compiler bootstrap driver for '${lane.localKey}' does not start before target admission.`);
    }
    if (this.activeBootstrapDriversByLane.has(lane)) {
      throw new Error(`Compiler invocation lane '${lane.localKey}' already has an active bootstrap driver.`);
    }
    const driver = new TemplateCompilerBootstrapDriverReference(
      this.familyAuthority,
      lane,
      driverKind,
    );
    this.activeBootstrapDriversByLane.set(lane, driver);
    return driver;
  }

  private requireMutable(): void {
    if (this.sealed) {
      throw new Error(`Compiler execution family '${this.familyKey}' is sealed.`);
    }
  }

  private requireNoActiveSiteExecutionDriver(action: string): void {
    if (this.activeSiteExecutionDriver != null) {
      throw new Error(
        `Cannot ${action} while compiler site driver for '${this.activeSiteExecutionDriver.lane.localKey}' is active.`,
      );
    }
  }

  private requireLegacyStructuralCompatibility(action: string): void {
    if (!this.legacyStructuralCompatibility) {
      throw new Error(
        `Cannot ${action} from a forest-first compiler execution before nominal site completion authority exists.`,
      );
    }
  }

  private requireCurrentSiteExecutionFrontier(frontier: TemplateCompilerSiteExecutionFrontier): void {
    const lane = frontier.lane;
    this.requireLane(lane);
    this.requireOpenLane(lane);
    if (
      !frontier.isOwnedBy(this.familyAuthority)
      || !frontier.bootstrapClosure.isOwnedBy(this.familyAuthority)
      || this.bootstrapClosuresByLane.get(lane) !== frontier.bootstrapClosure
      || this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.BootstrapClosed
      || lane.targetPlan != null
      || this.siteContextsByLane.has(lane)
      || (this.contextsByLane.get(lane)?.length ?? 0) > 0
      || this.forest.mutationRevision !== frontier.forestMutationRevision
      || this.operations.length !== frontier.globalOperationCount
      || this.operationsByLane.get(lane)!.length !== frontier.laneOperationCount
      || frontier.laneOperationCount !== frontier.bootstrapClosure.laneOperationCount
    ) {
      throw new Error(`Compiler site frontier for '${lane.localKey}' is foreign, stale, or no longer pre-plan.`);
    }
  }

  private requireCurrentSiteExecutionDriver(driver: TemplateCompilerSiteExecutionDriverReference): void {
    const lane = driver.lane;
    this.requireLane(lane);
    if (
      !driver.isOwnedBy(this.familyAuthority)
      || this.activeSiteExecutionDriver !== driver
      || !driver.frontier.isOwnedBy(this.familyAuthority)
      || driver.frontier.bootstrapClosure !== this.bootstrapClosuresByLane.get(lane)
      || !driver.context.isOwnedBy(this.familyAuthority)
      || driver.context.lane !== lane
      || driver.context.bootstrapClosure !== driver.frontier.bootstrapClosure
      || this.siteContextsByLane.get(lane) !== driver.context
      || this.siteContexts[driver.context.ordinal] !== driver.context
      || this.invocationPhases.get(lane) !== TemplateCompilerInvocationPhase.SiteExecution
      || lane.targetPlan != null
      || this.forest.mutationRevision !== driver.expectedForestMutationRevision
      || this.operations.length !== driver.expectedGlobalOperationCount
      || this.operationsByLane.get(lane)!.length !== driver.expectedLaneOperationCount
    ) {
      throw new Error(`Compiler site driver for '${lane.localKey}' is foreign, stale, or no longer active.`);
    }
  }

  private requireNoPendingAttempt(action: string): void {
    if (this.pendingAttempt != null) {
      throw new Error(
        `Cannot ${action} while compiler operation '${this.pendingAttempt.operationKey}' is pending.`,
      );
    }
    if (this.pendingMutationOverlay != null || this.pendingAuthorityBatch != null) {
      throw new Error(`Cannot ${action} while an ownerless compiler mutation batch remains active.`);
    }
  }

  private requirePendingMutationOverlay(
    attempt: TemplateCompilerPendingOperationAttempt,
  ): TemplateCompilerPendingMutationOverlay {
    if (
      this.pendingAttempt !== attempt
      || !attempt.isOwnedBy(this.familyAuthority)
      || this.pendingMutationOverlay == null
    ) {
      throw new Error(`Compiler operation attempt '${attempt.operationKey}' has no active mutation overlay.`);
    }
    return this.pendingMutationOverlay;
  }

  private requireProjectionMutationOverlay(
    attempt: TemplateCompilerPendingOperationAttempt,
  ): TemplateCompilerPendingMutationOverlay {
    const overlay = this.requirePendingMutationOverlay(attempt);
    if (
      !(attempt.context instanceof TemplateCompilerExecutionContextReference)
      || attempt.operationKind !== TemplateCompilerOperationKind.ProjectionExtraction
      || attempt.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
      || !(attempt.target instanceof TemplateCompilerInstructionOperationTarget)
    ) {
      throw new Error(`Compiler operation '${attempt.operationKey}' cannot mutate projection input topology.`);
    }
    return overlay;
  }

  private detachTargetNode(
    overlay: TemplateCompilerPendingMutationOverlay,
    node: TemplateCompilerNodeOccurrence,
    targetKind: string,
  ): void {
    const previousParent = node.parent;
    const previousOrdinal = node.readParentOrdinal();
    if (
      this.forest.nodeForOccurrenceKey(node.occurrenceKey) !== node
      || previousParent == null
      || previousOrdinal == null
      || node.parentEdgeKind !== TemplateCompilerOccurrenceEdgeKind.Child
    ) {
      throw new Error(`Compiler ${targetKind} '${node.occurrenceKey}' has no ordinary live edge to detach.`);
    }
    const mutation = new TemplateCompilerNodeDetachmentMutation(
      overlay.nextTopologyMutationOrdinal,
      node,
      previousParent,
      TemplateCompilerOccurrenceEdgeKind.Child,
      previousOrdinal,
    );
    this.forest.detachNode(node);
    overlay.recordNodeDetachment(mutation);
  }

  private requirePendingAuthorityBatch(
    attempt: TemplateCompilerPendingOperationAttempt,
  ): TemplateCompilerPendingMutationBatch {
    if (
      this.pendingAttempt !== attempt
      || !attempt.isOwnedBy(this.familyAuthority)
      || this.pendingAuthorityBatch == null
    ) {
      throw new Error(`Compiler operation attempt '${attempt.operationKey}' has no pending authority batch.`);
    }
    return this.pendingAuthorityBatch;
  }

  private requireLocalExtractionTopologyAttempt(
    attempt: TemplateCompilerPendingOperationAttempt,
  ): void {
    if (attempt.operationKind !== TemplateCompilerOperationKind.LocalTemplateExtraction) {
      throw new Error(
        `Compiler operation '${attempt.operationKey}' cannot perform local-extraction topology mutations.`,
      );
    }
  }

  private requireLane(lane: TemplateCompilerExecutionLaneReference): void {
    const targetPlan = lane.targetPlan;
    if (
      !lane.isOwnedBy(this.familyAuthority)
      || this.lanesByLocalKey.get(lane.localKey) !== lane
      || (targetPlan != null && this.lanesByTargetPlan.get(targetPlan) !== lane)
    ) {
      throw new Error(`Compiler execution lane '${lane.localKey}' belongs to another family.`);
    }
  }

  private requireOpenLane(lane: TemplateCompilerExecutionLaneReference): void {
    const terminal = this.terminalOperationsByLane.get(lane);
    if (terminal != null) {
      throw new Error(
        `Compiler execution lane '${lane.localKey}' ended with '${terminal.completion.completionKind}' at '${terminal.operationKey}'.`,
      );
    }
  }

  private requireContext(context: TemplateCompilerOperationContextReference): void {
    this.requireLane(context.lane);
    if (context instanceof TemplateCompilerBootstrapContextReference) {
      if (
        !context.isOwnedBy(this.familyAuthority)
        || this.bootstrapContextsByLane.get(context.lane) !== context
        || this.bootstrapContexts[context.ordinal] !== context
      ) {
        throw new Error(`Compiler bootstrap context '${context.localKey}' belongs to another family.`);
      }
      return;
    }
    if (context instanceof TemplateCompilerSiteExecutionContextReference) {
      if (
        !context.isOwnedBy(this.familyAuthority)
        || this.siteContextsByLane.get(context.lane) !== context
        || this.siteContexts[context.ordinal] !== context
        || context.bootstrapClosure !== this.bootstrapClosuresByLane.get(context.lane)
      ) {
        throw new Error(`Compiler site context '${context.localKey}' belongs to another family.`);
      }
      return;
    }
    if (
      !context.isOwnedBy(this.familyAuthority)
      || this.contextsByTargetContext.get(context.targetContext) !== context
      || this.contextsByLocalKey.get(context.localKey) !== context
    ) {
      throw new Error(`Compiler execution context '${context.localKey}' belongs to another family.`);
    }
  }

  private requireBootstrapDriver(
    context: TemplateCompilerOperationContextReference,
    operationKind: TemplateCompilerOperationKind,
    driver: TemplateCompilerBootstrapDriverReference | null,
  ): void {
    const active = this.activeBootstrapDriversByLane.get(context.lane) ?? null;
    if (active == null) {
      if (driver != null) {
        throw new Error(`Compiler bootstrap driver for '${context.lane.localKey}' is not active.`);
      }
      return;
    }
    const expectedKind = active.driverKind === TemplateCompilerBootstrapDriverKind.CompilerHooks
      ? TemplateCompilerOperationKind.CompilerHook
      : TemplateCompilerOperationKind.LocalTemplateExtraction;
    if (
      !(context instanceof TemplateCompilerBootstrapContextReference)
      || driver !== active
      || !active.isOwnedBy(this.familyAuthority)
      || operationKind !== expectedKind
    ) {
      throw new Error(
        `Compiler invocation lane '${context.lane.localKey}' operation is outside its active '${active.driverKind}' driver.`,
      );
    }
  }

  private requireSiteExecutionDriver(
    context: TemplateCompilerOperationContextReference,
    operationKind: TemplateCompilerOperationKind,
    driver: TemplateCompilerSiteExecutionDriverReference | null,
  ): void {
    const active = this.activeSiteExecutionDriver;
    if (context instanceof TemplateCompilerSiteExecutionContextReference) {
      if (
        driver == null
        || active !== driver
        || driver.context !== context
        || (operationKind !== TemplateCompilerOperationKind.ProcessContent
          && operationKind !== TemplateCompilerOperationKind.DocumentAdoption
          && operationKind !== TemplateCompilerOperationKind.ProjectionSlotConsumption)
      ) {
        throw new Error(
          `Compiler site context requires an admitted operation under its exact active driver.`,
        );
      }
      this.requireCurrentSiteExecutionDriver(driver);
      return;
    }
    if (driver != null) {
      throw new Error(`Compiler site driver cannot admit operation '${operationKind}' outside its site context.`);
    }
    if (active != null) {
      throw new Error(
        `Compiler operation '${operationKind}' cannot interleave with active site driver '${active.lane.localKey}'.`,
      );
    }
  }

  private requireOccurrenceContext(
    context: TemplateCompilerOperationContextReference,
    occurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
  ): void {
    if (context instanceof TemplateCompilerBootstrapContextReference) {
      const node = this.forest.nodeForOccurrenceKey(occurrence.occurrenceKey);
      const attribute = node == null
        ? this.forest.attributeForOccurrenceKey(occurrence.occurrenceKey)
        : null;
      if (
        (node !== occurrence && attribute !== occurrence)
        || !this.occurrenceBelongsToBootstrapContext(context, occurrence)
      ) {
        throw new Error(
          `Compiler occurrence '${occurrence.occurrenceKey}' does not belong to bootstrap context '${context.localKey}'.`,
        );
      }
      return;
    }
    if (context instanceof TemplateCompilerSiteExecutionContextReference) {
      const node = this.forest.nodeForOccurrenceKey(occurrence.occurrenceKey);
      const attribute = node == null
        ? this.forest.attributeForOccurrenceKey(occurrence.occurrenceKey)
        : null;
      if (
        (node !== occurrence && attribute !== occurrence)
        || !this.occurrenceBelongsToInvocationLane(context.lane, occurrence)
      ) {
        throw new Error(
          `Compiler occurrence '${occurrence.occurrenceKey}' does not belong to site context '${context.localKey}'.`,
        );
      }
      return;
    }
    const structuralContext = this.requireStructuralExecution().structuralContextForOccurrence(occurrence);
    if (structuralContext !== context.targetContext) {
      throw new Error(
        `Compiler occurrence '${occurrence.occurrenceKey}' does not belong to structural context '${context.localKey}'.`,
      );
    }
  }

  private requireCurrentTarget(
    context: TemplateCompilerOperationContextReference,
    operationKind: TemplateCompilerOperationKind,
    target: TemplateCompilerOperationTarget,
  ): void {
    this.requireRecordedTarget(context, operationKind, target);
    if (target instanceof TemplateCompilerOccurrenceOperationTarget) {
      this.requireOccurrenceContext(context, target.occurrence);
    } else if (target instanceof TemplateCompilerCallableEffectOperationTarget) {
      this.requireOccurrenceContext(context, target.actedOn.occurrence);
    }
  }

  private requireRecordedTarget(
    context: TemplateCompilerOperationContextReference,
    operationKind: TemplateCompilerOperationKind,
    target: TemplateCompilerOperationTarget,
  ): void {
    if (operationKind === TemplateCompilerOperationKind.DocumentAdoption
      && (!(context instanceof TemplateCompilerSiteExecutionContextReference)
        || !(target instanceof TemplateCompilerOccurrenceOperationTarget)
        || this.forest.nodeForOccurrenceKey(target.occurrence.occurrenceKey) !== target.occurrence)) {
      throw new Error('Compiler document adoption requires a site node target.');
    }
    const isBootstrap = context instanceof TemplateCompilerBootstrapContextReference;
    const requiresBootstrap = operationKind === TemplateCompilerOperationKind.CompilerHook
      || operationKind === TemplateCompilerOperationKind.LocalTemplateExtraction;
    if (requiresBootstrap !== isBootstrap) {
      throw new Error(
        `Compiler operation '${operationKind}' ${requiresBootstrap ? 'requires' : 'cannot use'} a bootstrap context.`,
      );
    }
    const isCompilerHook = target instanceof TemplateCompilerHookOperationTarget;
    if ((operationKind === TemplateCompilerOperationKind.CompilerHook) !== isCompilerHook) {
      throw new Error(
        `Compiler operation '${operationKind}' ${operationKind === TemplateCompilerOperationKind.CompilerHook ? 'requires' : 'cannot use'} a hook-set target.`,
      );
    }
    const isCallableEffect = target instanceof TemplateCompilerCallableEffectOperationTarget;
    const requiresCallableEffect = operationKind === TemplateCompilerOperationKind.ProcessContent;
    if (requiresCallableEffect !== isCallableEffect) {
      throw new Error(
        `Compiler operation '${operationKind}' ${requiresCallableEffect ? 'requires' : 'cannot use'} a callable-effect target.`,
      );
    }
    if (target instanceof TemplateCompilerOccurrenceOperationTarget) {
      if (!target.isOwnedBy(this.familyAuthority) || target.context !== context) {
        throw new Error('Compiler occurrence operation target belongs to another compiler family context.');
      }
      return;
    }
    if (target instanceof TemplateCompilerCallableEffectOperationTarget) {
      if (
        !target.isOwnedBy(this.familyAuthority)
        || !target.actedOn.isOwnedBy(this.familyAuthority)
        || target.actedOn.context !== context
      ) {
        throw new Error('Compiler callable-effect target belongs to another compiler family context.');
      }
      return;
    }
    if (target instanceof TemplateCompilerHookOperationTarget) {
      if (
        !target.isOwnedBy(this.familyAuthority)
        || !target.actedOn.isOwnedBy(this.familyAuthority)
        || target.actedOn.context !== context
        || target.actedOn.occurrence !== context.lane.compilerCarrier
      ) {
        throw new Error('Compiler hook-set target belongs to another compiler invocation carrier.');
      }
      return;
    }
    if (
      !(target instanceof TemplateCompilerResourceOperationTarget)
      && !(target instanceof TemplateCompilerInstructionOperationTarget)
    ) {
      throw new Error('Compiler operation target is not an exact supported target.');
    }
  }

  private assertMechanismCompletion(
    executionMechanism: TemplateCompilerOperationExecutionMechanism,
    completion: TemplateCompilerOperationCompletion,
    operationKey: string,
  ): void {
    if (!(completion instanceof TemplateCompilerOperationCompletion)) {
      throw new Error(`Compiler operation '${operationKey}' has no typed completion.`);
    }
    const wasAttempted = executionMechanism !== TemplateCompilerOperationExecutionMechanism.NotAttempted;
    const requiresAttempt = completion.completionKind === TemplateCompilerOperationCompletionKind.Complete
      || completion.completionKind === TemplateCompilerOperationCompletionKind.Declined
      || completion.completionKind === TemplateCompilerOperationCompletionKind.Unsupported
      || completion.completionKind === TemplateCompilerOperationCompletionKind.Abrupt;
    const forbidsAttempt = completion.completionKind === TemplateCompilerOperationCompletionKind.Refused;
    if ((requiresAttempt && !wasAttempted) || (forbidsAttempt && wasAttempted)) {
      throw new Error(
        `Compiler operation '${operationKey}' has incoherent execution mechanism '${executionMechanism}' and completion '${completion.completionKind}'.`,
      );
    }
  }

  private requireStructuralExecution(): TemplateCompilerStructuralExecutionSession {
    if (this.structuralFamily == null) {
      throw new Error(`Compiler execution family '${this.familyKey}' has no attached structural execution session.`);
    }
    return this.structuralFamily;
  }

  private assertContextFamilyTargetExecutionComplete(
    attachment: TemplateCompilerContextFamilyTargetAttachment,
  ): void {
    const expected = attachment.operationSchedule.entries;
    const actual = this.operations.slice(attachment.preparation.globalOperationCount);
    const lane = attachment.target.allocation.rows.receipt.endpoint.lane;
    if (
      actual.length !== expected.length
      || this.operationsByLane.get(lane)!.length
        !== attachment.preparation.laneOperationCount + expected.length
      || actual.some((operation, ordinal) => {
        const entry = expected[ordinal];
        const previousRevision = ordinal === 0
          ? attachment.preparation.forestMutationRevision
          : actual[ordinal - 1]!.endForestMutationRevision;
        return entry == null
          || operation.executionOrdinal !== attachment.preparation.globalOperationCount + ordinal
          || operation.laneOperationOrdinal !== attachment.preparation.laneOperationCount + ordinal
          || operation.startForestMutationRevision !== previousRevision
          || operation.operationKey !== entry.operationKey
          || operation.context !== entry.context
          || operation.operationKind !== entry.operationKind
          || operation.executionMechanism !== TemplateCompilerOperationExecutionMechanism.BuiltIn
          || operation.completion.completionKind !== TemplateCompilerOperationCompletionKind.Complete
          || operation.mutationBatch.state !== TemplateCompilerMutationBatchState.Committed
          || operation.mutationBatch.scalarMutationCount !== 0
          || operation.producedProductHandles.length !== 0
          || !sameOccurrences(operation.causeHandles, entry.causeHandles)
          || operation.sourceAddressHandle !== entry.sourceAddressHandle
          || !contextFamilyOperationTargetIsExact(entry, operation.target)
          || !this.contextFamilyOperationMutationIsExact(attachment, entry, operation);
      })
      || (actual.at(-1)?.endForestMutationRevision ?? attachment.preparation.forestMutationRevision)
        !== this.forest.mutationRevision
    ) {
      throw new Error('Context-family target execution diverged from its prepared operation schedule.');
    }
    attachment.structuralExecution.assertCoherent();
  }

  private targetAttributeOperationMutationIsExact(
    structural: TemplateCompilerStructuralExecutionSession,
    context: TemplateCompilerTargetContextPlan,
    attribute: TemplateCompilerAttributeOccurrence,
    operation: TemplateCompilerOperation,
  ): boolean {
    const batch = operation.mutationBatch;
    const disposition = structural.readConsumedAttributeDisposition(attribute);
    const mutation = batch.attributeDetachmentMutations.length === 1
      ? batch.attributeDetachmentMutations[0]!
      : null;
    return disposition?.context === context
      && sameOccurrences(disposition.causeHandles, operation.causeHandles)
      && batch.scalarMutationCount === 0
      && batch.topologyMutations.length === 1
      && batch.nodeDetachmentMutations.length === 0
      && batch.occurrenceGenerationReservations.length === 0
      && mutation?.eventOrdinal === 0
      && mutation.attribute === attribute
      && mutation.previousOwner === disposition.owner
      && mutation.previousOrdinal === disposition.ownerOrdinal
      && operation.endForestMutationRevision === operation.startForestMutationRevision + 1;
  }

  private ordinaryTargetOperationMutationIsExact(
    structural: TemplateCompilerStructuralExecutionSession,
    row: TemplateCompilerTargetRowPlan,
    occurrence: TemplateCompilerNodeOccurrence,
    operation: TemplateCompilerOperation,
  ): boolean {
    const batch = operation.mutationBatch;
    if (batch.scalarMutationCount !== 0) return false;
    const geometry = structural.readTargetGeometry(row);
    if (row.placement instanceof TemplateCompilerContainerlessReplacementPlacement) {
      if (geometry?.geometryKind !== TemplateCompilerTargetGeometryKind.RenderLocation) return false;
      const mutation = batch.nodeDetachmentMutations.length === 1
        ? batch.nodeDetachmentMutations[0]!
        : null;
      const generations = [geometry.marker.generation, geometry.start.generation, geometry.end.generation];
      return geometry.replacedNode === occurrence
        && generations.every((generation) => generation != null)
        && batch.topologyMutations.length === 1
        && batch.attributeDetachmentMutations.length === 0
        && mutation?.eventOrdinal === 0
        && mutation.node === geometry.replacedNode
        && mutation.previousParent === geometry.realizedParent
        && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
        && mutation.previousOrdinal === geometry.realizedOrdinal + 3
        && sameOccurrences(batch.occurrenceGenerationReservations, generations)
        && operation.endForestMutationRevision === operation.startForestMutationRevision + 7;
    }
    if (!(row.placement instanceof TemplateCompilerMarkerTargetPlacement)) return false;
    const generation = geometry?.marker.generation ?? null;
    return geometry?.geometryKind === TemplateCompilerTargetGeometryKind.Marker
      && geometry.logicalTarget === occurrence
      && batch.topologyMutations.length === 0
      && generation != null
      && batch.occurrenceGenerationReservations.length === 1
      && batch.occurrenceGenerationReservations[0] === generation
      && operation.endForestMutationRevision === operation.startForestMutationRevision + 2;
  }

  private textTargetOperationMutationIsExact(
    structural: TemplateCompilerStructuralExecutionSession,
    context: TemplateCompilerTargetContextPlan,
    input: TemplateCompilerTextOccurrence,
    rows: readonly TemplateCompilerTargetRowPlan[],
    operation: TemplateCompilerOperation,
  ): boolean {
    const batch = operation.mutationBatch;
    const expansion = structural.readInputTextExpansions(context)
      .find((candidate) => candidate.input === input) ?? null;
    if (
      expansion == null
      || !sameOccurrences(expansion.causeHandles, operation.causeHandles)
      || batch.scalarMutationCount !== 0
    ) return false;
    const markerGenerations = rows.map((row) =>
      structural.readTargetGeometry(row)?.marker.generation ?? null
    );
    const generations = [
      ...expansion.outputs.map((output) => output.generation),
      ...markerGenerations,
    ];
    const mutation = batch.nodeDetachmentMutations.length === 1
      ? batch.nodeDetachmentMutations[0]!
      : null;
    const expectedForestDelta = 1 + 2 * expansion.outputs.length + 2 * rows.length;
    return generations.every((generation) => generation != null)
      && batch.topologyMutations.length === 1
      && batch.attributeDetachmentMutations.length === 0
      && mutation?.eventOrdinal === 0
      && mutation.node === expansion.input
      && mutation.previousParent === expansion.sourceParent
      && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
      && mutation.previousOrdinal === expansion.sourceOrdinal
      && sameOccurrences(batch.occurrenceGenerationReservations, generations)
      && operation.endForestMutationRevision === operation.startForestMutationRevision + expectedForestDelta;
  }

  private contextFamilyOperationMutationIsExact(
    attachment: TemplateCompilerContextFamilyTargetAttachment,
    expected: TemplateCompilerFamilyOperationScheduleEntry,
    operation: TemplateCompilerOperation,
  ): boolean {
    const structural = attachment.structuralExecution;
    const batch = operation.mutationBatch;
    const forestDelta = operation.endForestMutationRevision - operation.startForestMutationRevision;
    if (batch.scalarMutationCount !== 0) return false;

    if (expected instanceof TemplateCompilerFamilyGeneratedContextOperationScheduleEntry) {
      const structure = structural.readContextStructure(expected.context.targetContext);
      const generations = [
        structure?.compilerCarrier.generation ?? null,
        structure?.compilerContent.generation ?? null,
      ];
      return structure != null
        && batch.topologyMutations.length === 0
        && generations.every((generation) => generation != null)
        && sameOccurrences(batch.occurrenceGenerationReservations, generations)
        && forestDelta === 4;
    }

    if (
      expected instanceof TemplateCompilerFamilyAttributeOperationScheduleEntry
      || expected instanceof TemplateCompilerFamilySurrogateAttributeOperationScheduleEntry
    ) {
      return this.targetAttributeOperationMutationIsExact(
        structural,
        expected.context.targetContext,
        expected.occurrence,
        operation,
      );
    }

    if (expected instanceof TemplateCompilerFamilyTemplateControllerRowOperationScheduleEntry) {
      const geometry = structural.readTargetGeometry(expected.mapping.row);
      if (geometry?.geometryKind !== TemplateCompilerTargetGeometryKind.RenderLocation) return false;
      const generations = [geometry.marker.generation, geometry.start.generation, geometry.end.generation];
      if (
        generations.some((generation) => generation == null)
        || !sameOccurrences(batch.occurrenceGenerationReservations, generations)
      ) return false;
      if (expected.occurrence == null) {
        return batch.topologyMutations.length === 0 && forestDelta === 6;
      }
      const mutation = batch.nodeDetachmentMutations.length === 1
        ? batch.nodeDetachmentMutations[0]!
        : null;
      return batch.topologyMutations.length === 1
        && batch.attributeDetachmentMutations.length === 0
        && mutation?.eventOrdinal === 0
        && mutation.node === expected.occurrence
        && mutation.previousParent === geometry.realizedParent
        && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
        && mutation.previousOrdinal === geometry.realizedOrdinal + 3
        && forestDelta === 7;
    }

    if (expected instanceof TemplateCompilerFamilyTemplateControllerRehomingOperationScheduleEntry) {
      const source = expected.transition.event.host;
      const structure = structural.readContextStructure(expected.context.targetContext);
      const transfer = structural.readInputNodeTransfers(expected.context.targetContext)
        .find((candidate) => candidate.node === source) ?? null;
      const destinationIsCarrier = transfer != null
        && transfer.destinationParent === null
        && transfer.destinationEdgeKind === TemplateCompilerOccurrenceEdgeKind.Root
        && structure?.compilerCarrier === source;
      const destinationIsContent = transfer != null
        && transfer.destinationParent === structure?.compilerContent
        && transfer.destinationEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child;
      return structure != null
        && transfer != null
        && transfer.sourceParent === null
        && transfer.sourceEdgeKind === TemplateCompilerOccurrenceEdgeKind.Detached
        && transfer.sourceOrdinal == null
        && transfer.startForestMutationRevision === operation.startForestMutationRevision
        && transfer.endForestMutationRevision === operation.endForestMutationRevision
        && sameOccurrences(transfer.causeHandles, operation.causeHandles)
        && (destinationIsCarrier || destinationIsContent)
        && batch.topologyMutations.length === 0
        && batch.occurrenceGenerationReservations.length === 0
        && forestDelta === 1;
    }

    if (expected instanceof TemplateCompilerFamilyProjectionOperationScheduleEntry) {
      const expectedTopology: Array<{
        readonly node: TemplateCompilerNodeOccurrence | null;
        readonly attribute: TemplateCompilerAttributeOccurrence | null;
        readonly previousParent: TemplateCompilerParentOccurrence | null;
        readonly previousOrdinal: number;
        readonly forestDelta: number;
        readonly transfer: TemplateCompilerInputNodeTransfer | null;
      }> = [];
      const scheduledContributors = new Map(expected.projection.groups.flatMap((group) =>
        group.contributors.map((contributor) => [contributor.receipt, group] as const)
      ));
      const discardedContributors = new Set(
        expected.projection.discardedContributors.map((contributor) => contributor.receipt),
      );
      for (const physicalContributor of expected.projection.physicalContributors) {
        const receipt = physicalContributor.receipt;
        if (discardedContributors.has(receipt)) {
          const disposition = structural.readConsumedNodeDispositions(expected.context.targetContext)
            .find((candidate) => candidate.node === receipt.source.node) ?? null;
          if (
            disposition == null
            || !sameOccurrences(disposition.causeHandles, operation.causeHandles)
          ) return false;
          expectedTopology.push({
            node: receipt.source.node,
            attribute: null,
            previousParent: disposition.owner,
            previousOrdinal: disposition.ownerOrdinal,
            forestDelta: 1,
            transfer: null,
          });
          continue;
        }
        const group = scheduledContributors.get(receipt) ?? null;
        if (group == null) return false;
        const targetContext = group.contextMapping.targetContext;
        const slotAttribute = receipt.slotConsumption?.attribute ?? null;
        if (slotAttribute != null) {
          const disposition = structural.readConsumedAttributeDisposition(slotAttribute);
          if (
            disposition == null
            || disposition.context !== expected.context.targetContext
            || !sameOccurrences(disposition.causeHandles, operation.causeHandles)
          ) return false;
          const committed = this.readProjectionSlotConsumption(receipt.slotConsumption!);
          if (committed == null || committed.operation.executionOrdinal >= operation.executionOrdinal
            || committed.mutation.attribute !== slotAttribute || slotAttribute.owner != null) return false;
        }
        if (receipt.contributor.disposition === HydrateElementProjectionContributorDisposition.RetainedNode) {
          const transfer = structural.readInputNodeTransfers(targetContext)
            .find((candidate) => candidate.node === receipt.source.node) ?? null;
          if (
            transfer?.sourceParent == null
            || transfer.sourceOrdinal == null
            || !sameOccurrences(transfer.causeHandles, operation.causeHandles)
          ) return false;
          expectedTopology.push({
            node: receipt.source.node,
            attribute: null,
            previousParent: transfer.sourceParent,
            previousOrdinal: transfer.sourceOrdinal,
            forestDelta: 2,
            transfer,
          });
          continue;
        }
        const wrapper = receipt.unwrappedWrapper;
        if (wrapper == null) return false;
        const disposition = structural.readConsumedNodeDispositions(targetContext)
          .find((candidate) => candidate.node === wrapper.wrapper) ?? null;
        if (
          disposition == null
          || !sameOccurrences(disposition.causeHandles, operation.causeHandles)
        ) return false;
        expectedTopology.push({
          node: wrapper.wrapper,
          attribute: null,
          previousParent: disposition.owner,
          previousOrdinal: disposition.ownerOrdinal,
          forestDelta: 1,
          transfer: null,
        });
        for (const child of wrapper.contentSource.children) {
          const transfer = structural.readInputNodeTransfers(targetContext)
            .find((candidate) => candidate.node === child) ?? null;
          if (
            transfer?.sourceParent == null
            || transfer.sourceOrdinal == null
            || !sameOccurrences(transfer.causeHandles, operation.causeHandles)
          ) return false;
          expectedTopology.push({
            node: child,
            attribute: null,
            previousParent: transfer.sourceParent,
            previousOrdinal: transfer.sourceOrdinal,
            forestDelta: 2,
            transfer,
          });
        }
      }
      let expectedRevision = operation.startForestMutationRevision;
      const topologyIsExact = batch.topologyMutations.length === expectedTopology.length
        && batch.topologyMutations.every((mutation, ordinal) => {
          const topology = expectedTopology[ordinal];
          if (topology == null || mutation.eventOrdinal !== ordinal) return false;
          const transferIntervalIsExact = topology.transfer == null
            || (
              topology.transfer.startForestMutationRevision === expectedRevision
              && topology.transfer.endForestMutationRevision === expectedRevision + topology.forestDelta
            );
          expectedRevision += topology.forestDelta;
          return transferIntervalIsExact && (topology.attribute == null
            ? mutation instanceof TemplateCompilerNodeDetachmentMutation
              && mutation.node === topology.node
              && mutation.previousParent === topology.previousParent
              && mutation.previousEdgeKind === TemplateCompilerOccurrenceEdgeKind.Child
              && mutation.previousOrdinal === topology.previousOrdinal
            : mutation instanceof TemplateCompilerAttributeDetachmentMutation
              && mutation.attribute === topology.attribute
              && mutation.previousOwner === topology.previousParent
              && mutation.previousOrdinal === topology.previousOrdinal);
        });
      return batch.occurrenceGenerationReservations.length === 0
        && topologyIsExact
        && expectedRevision === operation.endForestMutationRevision
        && forestDelta === expectedTopology.reduce((total, topology) => total + topology.forestDelta, 0);
    }

    if (expected instanceof TemplateCompilerFamilyOrdinaryTargetOperationScheduleEntry) {
      return this.ordinaryTargetOperationMutationIsExact(
        structural,
        expected.mapping.row,
        expected.occurrence,
        operation,
      );
    }

    if (expected instanceof TemplateCompilerFamilyTextOperationScheduleEntry) {
      const native = expected.schedule.nativeText;
      if (native != null) {
        const disposition = structural.readConsumedNodeDispositions(expected.context.targetContext)
          .find(candidate => candidate.node === native.text);
        const mutation = batch.nodeDetachmentMutations[0];
        return disposition?.owner === native.parent && native.parent.readChildren().length === 0
          && sameOccurrences(disposition.causeHandles, operation.causeHandles)
          && batch.topologyMutations.length === 1 && batch.occurrenceGenerationReservations.length === 0
          && mutation?.eventOrdinal === 0 && mutation.node === native.text
          && mutation.previousParent === native.parent && mutation.previousOrdinal === 0
          && forestDelta === 1;
      }
      const expansion = structural.readInputTextExpansions(expected.context.targetContext)
        .find((candidate) => candidate.input === expected.occurrence) ?? null;
      return expansion != null
        && this.targetTextExpansionIsExact(
          structural,
          expected.context,
          expected.schedule.expansion!,
          expected.schedule.rows,
          expansion,
        )
        && this.textTargetOperationMutationIsExact(
          structural,
          expected.context.targetContext,
          expected.occurrence,
          expected.schedule.rows.map((mapping) => mapping.row),
          operation,
        );
    }
    return false;
  }

  private targetTextExpansionIsExact(
    structural: TemplateCompilerStructuralExecutionSession,
    context: TemplateCompilerExecutionContextReference,
    draft: TemplateCompilerTextExpansionDraft,
    mappings: readonly {
      readonly draft: TemplateCompilerOccurrenceTargetRowDraft;
      readonly row: TemplateCompilerTargetRowPlan;
    }[],
    expansion: TemplateCompilerInputTextExpansion,
  ): boolean {
    if (
      expansion.input !== draft.site.event.text
      || expansion.outputs.length !== draft.outputs.length
    ) return false;
    const batchOperationKey = `${context.localKey}:${draft.stableSlotKey}`;
    const batchCauses = mappings.flatMap((mapping) =>
      mapping.row.instructions.map((instruction) => instruction.productHandle)
    );
    if (!sameOccurrences(expansion.causeHandles, batchCauses)) return false;
    let staticOrdinal = 0;
    return draft.outputs.every((output, ordinal) => {
      const actual = expansion.outputs[ordinal];
      const generation = actual?.generation ?? null;
      if (
        actual == null
        || actual.inputReference !== expansion.inputReference
        || generation == null
        || generation.contextKey !== context.localKey
        || generation.batchOperationKey !== batchOperationKey
      ) return false;
      if (output.outputKind === TemplateCompilerTextExpansionOutputKind.Static) {
        return actual.text === output.text
          && generation.role === TemplateCompilerGeneratedOccurrenceRole.StaticTextSegment
          && generation.operationKey === batchOperationKey
          && generation.outputOrdinal === staticOrdinal++
          && sameOccurrences(generation.causeHandles, batchCauses);
      }
      const mapping = mappings.find((candidate) => candidate.draft.textOutput === output) ?? null;
      const geometry = mapping == null ? null : structural.readTargetGeometry(mapping.row);
      const rowCauses = mapping?.row.instructions.map((instruction) => instruction.productHandle) ?? [];
      return mapping != null
        && actual.text === ' '
        && generation.role === TemplateCompilerGeneratedOccurrenceRole.BindingPlaceholder
        && generation.operationKey === mapping.row.localKey
        && generation.outputOrdinal === 0
        && sameOccurrences(generation.causeHandles, rowCauses)
        && geometry?.geometryKind === TemplateCompilerTargetGeometryKind.Marker
        && geometry.target === actual
        && geometry.marker.generation?.batchOperationKey === batchOperationKey
        && geometry.marker.generation.operationKey === mapping.row.localKey
        && geometry.marker.generation.outputOrdinal === 0
        && sameOccurrences(geometry.marker.generation.causeHandles, rowCauses);
    });
  }

  private advanceInvocationPhase(
    context: TemplateCompilerOperationContextReference,
    operationKind: TemplateCompilerOperationKind,
  ): void {
    const current = this.invocationPhases.get(context.lane)!;
    if (context instanceof TemplateCompilerBootstrapContextReference) {
      if (operationKind === TemplateCompilerOperationKind.CompilerHook) {
        if (current !== TemplateCompilerInvocationPhase.CompilerHooks) {
          throw new Error(
            `Compiler hook cannot run after lane '${context.lane.localKey}' entered '${current}'.`,
          );
        }
        return;
      }
      if (
        current === TemplateCompilerInvocationPhase.BootstrapClosed
        || current === TemplateCompilerInvocationPhase.TargetExecution
        || current === TemplateCompilerInvocationPhase.TargetClosed
      ) {
        throw new Error(
          `Local-template extraction cannot run after lane '${context.lane.localKey}' entered '${current}'.`,
        );
      }
      this.invocationPhases.set(context.lane, TemplateCompilerInvocationPhase.LocalTemplateExtraction);
      return;
    }
    if (context instanceof TemplateCompilerSiteExecutionContextReference) {
      if (current !== TemplateCompilerInvocationPhase.SiteExecution) {
        throw new Error(
          `Compiler site operation cannot run after lane '${context.lane.localKey}' entered '${current}'.`,
        );
      }
      return;
    }
    if (current === TemplateCompilerInvocationPhase.TargetClosed) {
      throw new Error(`Compiler target execution cannot run after lane '${context.lane.localKey}' closed.`);
    }
    this.invocationPhases.set(context.lane, TemplateCompilerInvocationPhase.TargetExecution);
  }

  private occurrenceBelongsToBootstrapContext(
    context: TemplateCompilerBootstrapContextReference,
    occurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
  ): boolean {
    return this.occurrenceBelongsToInvocationLane(context.lane, occurrence);
  }

  private occurrenceBelongsToInvocationLane(
    lane: TemplateCompilerExecutionLaneReference,
    occurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
  ): boolean {
    let node: TemplateCompilerNodeOccurrence | null = this.forest.nodeForOccurrenceKey(occurrence.occurrenceKey);
    if (node !== occurrence) {
      const attribute = this.forest.attributeForOccurrenceKey(occurrence.occurrenceKey);
      if (attribute !== occurrence || attribute.owner == null) return false;
      node = attribute.owner;
    }
    while (node != null) {
      if (node === lane.compilerCarrier) return true;
      node = node.parent;
    }
    return false;
  }
}


function contextFamilyOperationTargetIsExact(
  entry: TemplateCompilerFamilyOperationScheduleEntry,
  target: TemplateCompilerOperationTarget,
): boolean {
  if (
    entry instanceof TemplateCompilerFamilyGeneratedContextOperationScheduleEntry
    || entry instanceof TemplateCompilerFamilyProjectionOperationScheduleEntry
    || entry instanceof TemplateCompilerFamilyTemplateControllerRehomingOperationScheduleEntry
  ) {
    return target instanceof TemplateCompilerInstructionOperationTarget
      && target.productHandle === entry.instruction.productHandle
      && target.identityHandle === entry.instruction.identityHandle;
  }
  if (entry instanceof TemplateCompilerFamilyTemplateControllerRowOperationScheduleEntry) {
    return entry.occurrence == null
      ? target instanceof TemplateCompilerInstructionOperationTarget
        && target.productHandle === entry.instruction.productHandle
        && target.identityHandle === entry.instruction.identityHandle
      : target instanceof TemplateCompilerOccurrenceOperationTarget
        && target.context === entry.context
        && target.occurrence === entry.occurrence;
  }
  const occurrence = entry instanceof TemplateCompilerFamilyAttributeOperationScheduleEntry
    || entry instanceof TemplateCompilerFamilySurrogateAttributeOperationScheduleEntry
    || entry instanceof TemplateCompilerFamilyOrdinaryTargetOperationScheduleEntry
    || entry instanceof TemplateCompilerFamilyTextOperationScheduleEntry
    ? entry.occurrence
    : null;
  return occurrence != null
    && target instanceof TemplateCompilerOccurrenceOperationTarget
    && target.context === entry.context
    && target.occurrence === occurrence;
}

function isTerminalCompilerCompletion(completionKind: TemplateCompilerOperationCompletionKind): boolean {
  return completionKind === TemplateCompilerOperationCompletionKind.Open
    || completionKind === TemplateCompilerOperationCompletionKind.Unsupported
    || completionKind === TemplateCompilerOperationCompletionKind.Refused
    || completionKind === TemplateCompilerOperationCompletionKind.Abrupt;
}

function mutationBatchStateForCompletion(
  completionKind: TemplateCompilerOperationCompletionKind,
): TemplateCompilerMutationBatchState {
  return completionKind === TemplateCompilerOperationCompletionKind.Complete
    || completionKind === TemplateCompilerOperationCompletionKind.Declined
    ? TemplateCompilerMutationBatchState.Committed
    : TemplateCompilerMutationBatchState.Discarded;
}

function sameOccurrences<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function qualifiedCompilerAttributeName(attribute: TemplateCompilerAttributeOccurrence): string {
  return attribute.prefix == null
    ? attribute.name
    : `${attribute.prefix}:${attribute.name}`;
}
