import type { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { StaticCallableCompletionKind } from '../evaluation/function-execution.js';
import type { AddressHandle, ProductHandle } from '../kernel/handles.js';
import type { ClaimEndpointHandle } from '../kernel/claim.js';
import { localKeyPart } from '../kernel/local-key.js';
import { ExpressionParseResultKind, type ExpressionParseResult } from '../expression/parse-result-algebra.js';
import type { SourceSpan } from '../expression/source-span.js';
import {
  TemplateCompilerScopeClosureState,
} from './compiler-read-view.js';
import type {
  TemplateCompilerObservedValue,
  TemplateCompilerReadObservation,
  TemplateCompilerReadView,
} from './compiler-read-view.js';
import type { TemplateResolvedResource } from './compiler-world.js';
import {
  assembleTemplateCompilerLiveAttributeOwner,
  TemplateCompilerLiveAttributeCompletion,
  TemplateCompilerLiveAttributeOpenReasonKind,
  TemplateCompilerLiveAttributeSourceKind,
  type TemplateCompilerLiveAttributeContribution,
  type TemplateCompilerLiveAttributeOwnerResult,
} from './template-compiler-live-attribute-assembly.js';
import {
  TemplateCompilerElementInstructionStagingState,
  TemplateCompilerStaticAttributePolicy,
} from './template-compiler-instruction-staging.js';
import {
  TemplateCompilerAttributeOccurrence,
  isTemplateCompilerHookGeneratedNode,
  TemplateCompilerGeneratedOccurrenceRole,
  TemplateCompilerCommentOccurrence,
  TemplateCompilerDoctypeOccurrence,
  TemplateCompilerElementOccurrence,
  TemplateCompilerFragmentOccurrence,
  type TemplateCompilerNodeOccurrence,
  type TemplateCompilerParentOccurrence,
  TemplateCompilerTextOccurrence,
} from './template-compiler-occurrence.js';
import {
  TemplateCompilerPreWalkRemainderAuthority,
  TemplateCompilerPreWalkBrowserOriginState,
} from './template-compiler-prewalk-remainder.js';
import {
  type TemplateCompilerSiteInvocationBinding,
} from './template-compiler-site-invocation.js';
import {
  type TemplateCompilerNormalizedSiteBundle,
  type TemplateCompilerOccurrenceOnlyRow,
  type TemplateCompilerSiteSpend,
  TemplateCompilerSiteSpendCompletion,
  TemplateCompilerSiteSpendConflict,
  TemplateCompilerSiteSpendDisposition,
  TemplateCompilerSiteSpendLedger,
  type TemplateCompilerSiteSpendLedgerResult,
  TemplateCompilerOccurrenceOnlyDisposition,
} from './template-compiler-site-spend-ledger.js';
import type { TemplateCompilerAuthoredSiteRemainderEvidence } from './template-compiler-site-spend-ledger.js';
import { HtmlAttributeReference, HtmlNodeReference, type HtmlElement, type HtmlText } from './html-ir.js';
import {
  TemplateInstructionKind,
  type TemplateInstruction,
  type TextBindingInstruction,
} from './instruction-ir.js';
import type {
  TemplateCompilerSiteExecutionDriverReference,
  TemplateCompilerSiteExecutionEndpointReceipt,
  TemplateCompilerOperation,
} from './template-compiler-execution.js';
import {
  executeTemplateCompilerProcessContent,
  planTemplateCompilerProcessContent,
  TemplateCompilerProcessContentPlanState,
  TemplateCompilerProcessContentFailure,
  type TemplateCompilerProcessContentResult,
} from './template-compiler-process-content.js';
import {
  isRuntimeLetElement,
  runtimeElementLookupName,
  runtimeElementResourceName,
} from './runtime-dom-name.js';
import { TemplateCompilerNativeSlotDecisionKind } from './native-slot-compiler-semantics.js';
import {
  TemplateCompilerBrowserOriginRouteKind,
} from './template-compiler-authored-origin-index.js';
import type { TemplateCompilerNormalizedTextSite } from './template-compiler-normalized-site-index.js';
import { TemplateExpressionParseState, TemplateValueSiteKind } from './value-site.js';
import { decideTemplateCompilerSurrogateValidation } from './surrogate-compiler-semantics.js';
import {
  TemplateCompilerSiteCursorAttributeEvent,
  TemplateCompilerSiteCursorContainerlessPlacementEvent,
  TemplateCompilerSiteCursorDocumentAdoptionEvent,
  TemplateCompilerSiteCursorElementEvent,
  type TemplateCompilerSiteCursorEvent,
  TemplateCompilerSiteCursorFrontier,
  TemplateCompilerSiteCursorFrontierKind,
  TemplateCompilerSiteCursorIgnoredNodeEvent,
  TemplateCompilerSiteCursorLetElementEvent,
  TemplateCompilerSiteCursorSiteOutcome,
  TemplateCompilerSiteCursorPhaseEvent,
  TemplateCompilerSiteCursorPhaseKind,
  TemplateCompilerSiteCursorProcessContentEvent,
  TemplateCompilerSiteCursorProjectionEntrantBandStaging,
  TemplateCompilerSiteCursorProjectionExtractionEvent,
  TemplateCompilerSiteCursorSubtreeExclusionEvent,
  TemplateCompilerSiteCursorSurrogateClassificationEvent,
  TemplateCompilerSiteCursorSurrogateValidationEvent,
  TemplateCompilerSiteCursorSurrogateValidationOutcome,
  TemplateCompilerSiteCursorTemplateControllerTransitionEvent,
  TemplateCompilerSiteCursorTextEvent,
} from './template-compiler-site-cursor-event.js';

export * from './template-compiler-site-cursor-event.js';
export * from './template-compiler-site-cursor-task.js';
export * from './template-compiler-template-controller-transition.js';
import {
  TemplateCompilerSiteCursorSemanticResolver,
} from './template-compiler-site-cursor-semantics.js';
import {
  createNativeTextContentInstruction,
  targetsNativeTextContent,
  TemplateCompilerTextHoleSourceRange,
  TemplateCompilerTextInstructionAllocation,
  type TemplateCompilerTextInstructionAllocationRequest,
  type TemplateCompilerTextInstructionStagingAuthority,
  TemplateCompilerTextInstructionStagingRequest,
  stageTemplateCompilerTextInstructions,
} from './template-compiler-text-instruction-staging.js';
import {
  isTemplateCompilerProcessContentSettledForHost,
  TemplateCompilerHydrateElementProjectionState,
  TemplateCompilerHydrateElementProcessContentState,
  TemplateCompilerHydrateElementStagingState,
  type TemplateCompilerHydrateElementStagingResult,
  stageTemplateCompilerHydrateElementEnvelope,
} from './template-compiler-hydrate-element-staging.js';
import {
  TemplateCompilerLiveAllocationNamespace,
  TemplateCompilerLiveSourceAllocationRole,
  type TemplateCompilerLiveAllocationLedger,
  type TemplateCompilerLiveAllocationSnapshot,
} from './template-compiler-live-allocation.js';
import {
  stageTemplateCompilerLetElement,
  TemplateCompilerLetElementStagingReasonKind,
  type TemplateCompilerLetElementStagingState,
  TemplateCompilerLetReachedAttribute,
} from './template-compiler-let-element-staging.js';
import {
  stageTemplateCompilerSurrogate,
  TemplateCompilerSurrogateStagingReasonKind,
  TemplateCompilerSurrogateStagingState,
} from './template-compiler-surrogate-staging.js';
import {
  TemplateCompilerRootCompilationAccumulator,
  type TemplateCompilerRootCompilationState,
} from './template-compiler-root-state.js';
import {
  prepareTemplateCompilerProjectionLogicalExtraction,
  realizeTemplateCompilerProjectionLogicalExtraction,
  type TemplateCompilerProjectionLogicalExtractionPreparation,
  type TemplateCompilerProjectionLogicalExtractionRealization,
  type TemplateCompilerProjectionRealizedEntrantBand,
} from './template-compiler-projection-logical-extraction.js';
import {
  prepareTemplateCompilerTemplateControllerTransition,
  realizeTemplateCompilerTemplateControllerTransition,
  type TemplateCompilerTemplateControllerTransitionRealization,
} from './template-compiler-template-controller-transition.js';
import {
  completeTemplateCompilerOrdinaryRoot,
  type TemplateCompilerOrdinaryRootCompletionResult,
} from './template-compiler-root-completion.js';
import {
  TemplateCompilerSiteCursorContextKind,
  type TemplateCompilerSiteCursorContextReference,
  type TemplateCompilerSiteCursorReachedSelectionEventAttestation,
  TemplateCompilerSiteCursorSelectionKind,
  TemplateCompilerSiteCursorStagedElementContinuationWork,
  TemplateCompilerSiteCursorTaskSession,
  type TemplateCompilerSiteCursorTaskSelection,
  type TemplateCompilerSiteCursorTaskSessionSnapshot,
} from './template-compiler-site-cursor-task.js';

const siteCursorConstructionAuthority = {};

/** Cursor-owned proof that one generic task/event binding is the reached element event used for semantic staging. */
export class TemplateCompilerSiteCursorReachedElement {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly reachedSelectionEvent: TemplateCompilerSiteCursorReachedSelectionEventAttestation,
    readonly elementEvent: TemplateCompilerSiteCursorElementEvent,
  ) {
    const selection = reachedSelectionEvent.selection;
    const visit = selection.visit;
    if (
      authority !== siteCursorConstructionAuthority
      || !reachedSelectionEvent.isModuleConstructed()
      || !elementEvent.isOwnedBy(authority)
      || reachedSelectionEvent.event !== elementEvent
      || reachedSelectionEvent.binding.event !== elementEvent
      || reachedSelectionEvent.binding.visit !== visit
      || !(visit.node instanceof TemplateCompilerElementOccurrence)
      || elementEvent.element !== visit.node
      || elementEvent.parent !== visit.parent
      || elementEvent.parentOrdinal !== visit.parentOrdinal
      || elementEvent.capturedSuccessor !== visit.capturedSuccessor
      || !reachedSelectionEvent.session.reachedSelectionEventIsCurrent(reachedSelectionEvent)
    ) {
      throw new Error('Compiler cursor reached element lost its exact cursor-owned event and task selection.');
    }
    this.#authority = authority;
  }

  isModuleConstructed(): boolean {
    return this.#authority === siteCursorConstructionAuthority;
  }

  isCurrent(): boolean {
    return this.isModuleConstructed()
      && this.elementEvent.isOwnedBy(siteCursorConstructionAuthority)
      && this.reachedSelectionEvent.session.reachedSelectionEventIsCurrent(this.reachedSelectionEvent);
  }
}

export const enum TemplateCompilerSiteCursorAdmissionReasonKind {
  ForeignBinding = 'foreign-binding',
  ForeignPreWalkAuthority = 'foreign-pre-walk-authority',
  CompilerReadWorldMismatch = 'compiler-read-world-mismatch',
  BrowserPublicationUnavailable = 'browser-publication-unavailable',
  InvocationNoLongerCurrent = 'invocation-no-longer-current',
}

export class TemplateCompilerSiteCursorAdmissionReason {
  constructor(
    readonly reasonKind: TemplateCompilerSiteCursorAdmissionReasonKind,
    readonly summary: string,
  ) {}
}

export class TemplateCompilerSiteCursorTranscript {
  readonly #authority: object;

  constructor(
    authority: object,
    readonly binding: TemplateCompilerSiteInvocationBinding,
    readonly compilerReads: TemplateCompilerReadView,
    readonly preWalkAuthority: TemplateCompilerPreWalkRemainderAuthority,
    readonly traversalMode: TemplateCompilerSiteCursorTraversalMode,
    readonly events: readonly TemplateCompilerSiteCursorEvent[],
    readonly taskSnapshot: TemplateCompilerSiteCursorTaskSessionSnapshot,
    readonly attributeOwners: readonly TemplateCompilerLiveAttributeOwnerResult[],
    readonly hydrateElementEnvelopes: readonly TemplateCompilerHydrateElementStagingResult[],
    readonly rootState: TemplateCompilerRootCompilationState,
    readonly allocationSnapshot: TemplateCompilerLiveAllocationSnapshot,
    readonly ledger: TemplateCompilerSiteSpendLedgerResult,
    readonly frontier: TemplateCompilerSiteCursorFrontier | null,
    readonly startForestMutationRevision: number,
    readonly endForestMutationRevision: number,
    readonly startGlobalOperationCount: number,
    readonly endGlobalOperationCount: number,
    readonly startLaneOperationCount: number,
    readonly endLaneOperationCount: number,
    readonly expectedEndForestMutationRevision: number,
    readonly expectedEndGlobalOperationCount: number,
    readonly expectedEndLaneOperationCount: number,
    readonly nextTranscriptOrdinal: number,
    readonly nextSiteEventOrdinal: number,
  ) {
    const expectedFrontierKind = frontier?.frontierKind ?? null;
    const frontierIsCurrentnessLoss = frontier?.frontierKind
      === TemplateCompilerSiteCursorFrontierKind.CurrentnessLost;
    const currentnessActuallyChanged = expectedEndForestMutationRevision !== endForestMutationRevision
      || expectedEndGlobalOperationCount !== endGlobalOperationCount
      || expectedEndLaneOperationCount !== endLaneOperationCount;
    if (
      authority !== siteCursorConstructionAuthority
      || (
        traversalMode !== TemplateCompilerSiteCursorTraversalMode.CompatibilityStop
        && traversalMode !== TemplateCompilerSiteCursorTraversalMode.ClosedContextFamily
      )
      || !binding.isModuleConstructed()
      || preWalkAuthority.binding !== binding
      || preWalkAuthority.index !== binding.index
      || compilerReads.world !== binding.compilerWorld
      || !taskSnapshot.isModuleConstructed()
      || taskSnapshot.rootContext.localKey !== `${binding.lane.localKey}:cursor-context:root`
      || taskSnapshot.frontier !== frontier
      || !sameObjects(taskSnapshot.events, events)
      || events.some((event) => taskSnapshot.contextForEvent(event) == null)
      || events.some((event) =>
        rootOwnedCursorEvent(event)
        && taskSnapshot.contextForEvent(event) !== taskSnapshot.rootContext
      )
      || events.some((event) =>
        event instanceof TemplateCompilerSiteCursorTemplateControllerTransitionEvent
        && !templateControllerTransitionEventBindingIsCoherent(taskSnapshot, event)
      )
      || events.some((event, ordinal) =>
        !event.isOwnedBy(siteCursorConstructionAuthority)
        || event.ordinal !== ordinal
        || (event instanceof TemplateCompilerSiteCursorProcessContentEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorLetElementEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorSurrogateValidationEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorSurrogateClassificationEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorAttributeEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorTemplateControllerTransitionEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorProjectionExtractionEvent && !event.isCoherent())
        || (event instanceof TemplateCompilerSiteCursorTextEvent && !event.isCoherent())
      )
      || !liveAttributeOwnersAreCoherent(binding, events, attributeOwners)
      || !hydrateElementEnvelopesAreCoherent(
        binding,
        compilerReads,
        events,
        taskSnapshot,
        attributeOwners,
        hydrateElementEnvelopes,
      )
      || !rootStateIsCoherent(binding, events, rootState)
      || !allocationSnapshot.isModuleConstructed()
      || allocationSnapshot.ledger.rootSiteKey !== binding.lane.localKey
      || allocationSnapshot.ledger.namespace.authority !== binding.browserEmission.publication
      || !liveAllocationSnapshotIsCoherent(events, attributeOwners, allocationSnapshot)
      || nextTranscriptOrdinal !== events.length
      || (frontier == null
        ? events.some((event) => event instanceof TemplateCompilerSiteCursorFrontier)
        : events[events.length - 1] !== frontier)
      || ledger.completion.frontierKind !== expectedFrontierKind
      || ledger.completion.nextSiteEventOrdinal !== nextSiteEventOrdinal
      || nextSiteEventOrdinal < 0
      || frontierIsCurrentnessLoss !== currentnessActuallyChanged
    ) {
      throw new Error('Template compiler site cursor transcript lost nominal ownership, order, or completion authority.');
    }
    this.#authority = authority;
  }

  isModuleConstructed(): boolean {
    return this.#authority === siteCursorConstructionAuthority;
  }
}

export const enum TemplateCompilerSiteCursorResultState {
  Transcript = 'transcript',
  Mismatch = 'mismatch',
}

export class TemplateCompilerSiteCursorResult {
  readonly state: TemplateCompilerSiteCursorResultState;

  constructor(
    readonly transcript: TemplateCompilerSiteCursorTranscript | null,
    readonly reasons: readonly TemplateCompilerSiteCursorAdmissionReason[],
    readonly siteEndpoint: TemplateCompilerSiteExecutionEndpointReceipt | null,
    readonly completion: TemplateCompilerOrdinaryRootCompletionResult | null,
  ) {
    this.state = transcript == null
      ? TemplateCompilerSiteCursorResultState.Mismatch
      : TemplateCompilerSiteCursorResultState.Transcript;
    if ((transcript == null) !== (completion == null) || (transcript == null && siteEndpoint != null)) {
      throw new Error('Template compiler cursor result lost transcript, endpoint, or completion ownership.');
    }
  }
}

export const enum TemplateCompilerSiteCursorTraversalMode {
  CompatibilityStop = 'compatibility-stop',
  ClosedContextFamily = 'closed-context-family',
}

export interface TemplateCompilerRootSiteCursorRequest {
  readonly binding: TemplateCompilerSiteInvocationBinding;
  readonly compilerReads: TemplateCompilerReadView;
  readonly preWalkAuthority: TemplateCompilerPreWalkRemainderAuthority;
  readonly traversalMode?: TemplateCompilerSiteCursorTraversalMode;
}

interface TemplateCompilerSiteCursorChildFrame {
  readonly parent: TemplateCompilerParentOccurrence;
  readonly children: readonly TemplateCompilerNodeOccurrence[];
}

const enum TemplateCompilerClosedElementContinuationPhase {
  EnterTemplateControllerLeaf = 'enter-template-controller-leaf',
  EnterTemplateControllerLeafWithProjection = 'enter-template-controller-leaf-with-projection',
  AfterProjection = 'after-projection',
}

class TemplateCompilerClosedElementContinuation {
  constructor(
    readonly phase: TemplateCompilerClosedElementContinuationPhase,
    readonly reachedElement: TemplateCompilerSiteCursorReachedElement,
    readonly hydrateElement: TemplateCompilerHydrateElementStagingResult,
    readonly terminalContext: TemplateCompilerSiteCursorContextReference,
    readonly hasTemplateControllers: boolean,
    readonly templateControllerRealization: TemplateCompilerTemplateControllerTransitionRealization | null,
    readonly templateControllerEvent: TemplateCompilerSiteCursorTemplateControllerTransitionEvent | null,
    readonly preparation: TemplateCompilerProjectionLogicalExtractionPreparation | null,
    readonly realization: TemplateCompilerProjectionLogicalExtractionRealization | null,
    readonly projectionEvent: TemplateCompilerSiteCursorProjectionExtractionEvent | null,
    readonly projectionContexts: readonly TemplateCompilerSiteCursorContextReference[],
  ) {}
}

/**
 * Execute one product-free no-local root prefix without admitting a target plan.
 * Forest mutation is admitted only through exact cursor-owned built-in site operations.
 */
export function executeTemplateCompilerRootSiteCursor(
  request: TemplateCompilerRootSiteCursorRequest,
): TemplateCompilerSiteCursorResult {
  const reasons = cursorAdmissionReasons(request);
  if (reasons.length > 0) return new TemplateCompilerSiteCursorResult(null, reasons, null, null);
  const transcript = new TemplateCompilerRootSiteCursor(request).execute();
  const siteEndpoint = transcript.frontier?.frontierKind === TemplateCompilerSiteCursorFrontierKind.CurrentnessLost
    ? null
    : request.binding.execution.captureSiteExecutionEndpoint(request.binding.bootstrapClosure);
  return new TemplateCompilerSiteCursorResult(
    transcript,
    [],
    siteEndpoint,
    completeTemplateCompilerOrdinaryRoot(transcript, siteEndpoint),
  );
}

function cursorAdmissionReasons(
  request: TemplateCompilerRootSiteCursorRequest,
): readonly TemplateCompilerSiteCursorAdmissionReason[] {
  const reasons: TemplateCompilerSiteCursorAdmissionReason[] = [];
  const binding = request.binding;
  if (!binding.isModuleConstructed()) {
    reasons.push(new TemplateCompilerSiteCursorAdmissionReason(
      TemplateCompilerSiteCursorAdmissionReasonKind.ForeignBinding,
      'Root cursor requires one module-constructed site invocation binding.',
    ));
    return reasons;
  }
  if (
    !(request.preWalkAuthority instanceof TemplateCompilerPreWalkRemainderAuthority)
    || request.preWalkAuthority.binding !== binding
    || request.preWalkAuthority.index !== binding.index
  ) {
    reasons.push(new TemplateCompilerSiteCursorAdmissionReason(
      TemplateCompilerSiteCursorAdmissionReasonKind.ForeignPreWalkAuthority,
      'Root cursor requires the exact pre-walk authority captured for this binding object.',
    ));
  }
  if (request.compilerReads.world !== binding.compilerWorld) {
    reasons.push(new TemplateCompilerSiteCursorAdmissionReason(
      TemplateCompilerSiteCursorAdmissionReasonKind.CompilerReadWorldMismatch,
      'Root cursor compiler reads belong to another compiler-world object.',
    ));
  }
  if (!binding.browserEmission.publication.isCurrent()) {
    reasons.push(new TemplateCompilerSiteCursorAdmissionReason(
      TemplateCompilerSiteCursorAdmissionReasonKind.BrowserPublicationUnavailable,
      'Root cursor browser-effective publication authority is no longer current.',
    ));
  }
  if (
    !binding.isCurrent()
    || binding.execution.forest.mutationRevision !== binding.bootstrapClosure.forestMutationRevision
  ) {
    reasons.push(new TemplateCompilerSiteCursorAdmissionReason(
      TemplateCompilerSiteCursorAdmissionReasonKind.InvocationNoLongerCurrent,
      'Root cursor binding no longer owns the exact pre-target bootstrap frontier.',
    ));
  }
  return reasons;
}

class TemplateCompilerRootSiteCursor {
  private readonly binding: TemplateCompilerSiteInvocationBinding;
  private readonly compilerReads: TemplateCompilerReadView;
  private readonly preWalk: TemplateCompilerPreWalkRemainderAuthority;
  private readonly ledger: TemplateCompilerSiteSpendLedger;
  private readonly semantics: TemplateCompilerSiteCursorSemanticResolver;
  private readonly taskSession: TemplateCompilerSiteCursorTaskSession;
  private readonly attributeOwners: TemplateCompilerLiveAttributeOwnerResult[] = [];
  private readonly hydrateElementEnvelopes: TemplateCompilerHydrateElementStagingResult[] = [];
  private readonly nativeTextTargets = new Map<TemplateCompilerTextOccurrence, HtmlNodeReference>();
  private readonly rootState: TemplateCompilerRootCompilationAccumulator;
  private readonly allocations: TemplateCompilerLiveAllocationLedger;
  private readonly allocationNamespace: TemplateCompilerLiveAllocationNamespace;
  private readonly traversalMode: TemplateCompilerSiteCursorTraversalMode;
  private readonly closedElementContinuations = new Map<
    TemplateCompilerSiteCursorStagedElementContinuationWork,
    TemplateCompilerClosedElementContinuation
  >();
  private readonly pendingProjectionAdoptions = new Map<TemplateCompilerSiteCursorContextReference, {
    readonly band: TemplateCompilerProjectionRealizedEntrantBand;
    readonly preparation: TemplateCompilerProjectionLogicalExtractionPreparation;
  }>();
  private readonly startForestMutationRevision: number;
  private readonly startGlobalOperationCount: number;
  private readonly startLaneOperationCount: number;
  private transcriptOrdinal = 0;
  private phaseKind = TemplateCompilerSiteCursorPhaseKind.PreWalkRemainders;
  private frontier: TemplateCompilerSiteCursorFrontier | null = null;
  private siteDriver: TemplateCompilerSiteExecutionDriverReference | null = null;

  constructor(readonly request: TemplateCompilerRootSiteCursorRequest) {
    this.binding = request.binding;
    this.compilerReads = request.compilerReads;
    this.preWalk = request.preWalkAuthority;
    this.traversalMode = request.traversalMode ?? TemplateCompilerSiteCursorTraversalMode.CompatibilityStop;
    this.ledger = new TemplateCompilerSiteSpendLedger(this.binding.index, this.binding.siteBundles);
    this.startForestMutationRevision = this.binding.forest.mutationRevision;
    this.startGlobalOperationCount = this.binding.execution.sequence.readOperations().length;
    this.startLaneOperationCount = this.binding.execution.sequence.readLaneOperations(this.binding.lane).length;
    this.rootState = new TemplateCompilerRootCompilationAccumulator(this.binding.definition);
    this.allocationNamespace = new TemplateCompilerLiveAllocationNamespace(this.binding.browserEmission.publication);
    this.allocations = this.allocationNamespace.beginPhase(this.binding.lane.localKey);
    this.taskSession = TemplateCompilerSiteCursorTaskSession.createRoot(this.binding.lane.localKey);
    this.semantics = new TemplateCompilerSiteCursorSemanticResolver(
      this.binding,
      this.compilerReads,
      this.preWalk,
    );
  }

  execute(): TemplateCompilerSiteCursorTranscript {
    const root = this.binding.lane.compilerContent;
    this.taskSession.startRoot(root, root.readChildren());
    this.primePreWalkRemainders();
    if (this.frontier == null) this.walkContent();
    if (this.frontier == null) this.validateSurrogate();
    this.ensureCurrentness();
    const taskSnapshot = this.taskSession.finish(this.frontier);
    const events = taskSnapshot.events;

    const completion = this.frontier == null
      ? TemplateCompilerSiteSpendCompletion.complete(this.ledger.nextSiteEventOrdinal)
      : TemplateCompilerSiteSpendCompletion.blocked(
          this.frontier.frontierKind,
          this.ledger.nextSiteEventOrdinal,
        );
    const ledger = this.ledger.finish(completion);
    const endForestMutationRevision = this.binding.forest.mutationRevision;
    const endGlobalOperationCount = this.binding.execution.sequence.readOperations().length;
    const endLaneOperationCount = this.binding.execution.sequence.readLaneOperations(this.binding.lane).length;
    const expectedEndForestMutationRevision = this.siteDriver?.expectedForestMutationRevision
      ?? this.startForestMutationRevision;
    const expectedEndGlobalOperationCount = this.siteDriver?.expectedGlobalOperationCount
      ?? this.startGlobalOperationCount;
    const expectedEndLaneOperationCount = this.siteDriver?.expectedLaneOperationCount
      ?? this.startLaneOperationCount;
    const transcript = new TemplateCompilerSiteCursorTranscript(
      siteCursorConstructionAuthority,
      this.binding,
      this.compilerReads,
      this.preWalk,
      this.traversalMode,
      events,
      taskSnapshot,
      this.attributeOwners,
      this.hydrateElementEnvelopes,
      this.rootState.finish(),
      this.allocations.finish(),
      ledger,
      this.frontier,
      this.startForestMutationRevision,
      endForestMutationRevision,
      this.startGlobalOperationCount,
      endGlobalOperationCount,
      this.startLaneOperationCount,
      endLaneOperationCount,
      expectedEndForestMutationRevision,
      expectedEndGlobalOperationCount,
      expectedEndLaneOperationCount,
      this.transcriptOrdinal,
      this.ledger.nextSiteEventOrdinal,
    );
    if (
      this.siteDriver != null
      && this.frontier?.frontierKind !== TemplateCompilerSiteCursorFrontierKind.CurrentnessLost
    ) {
      this.binding.execution.finishSiteExecutionDriver(this.siteDriver);
    }
    return transcript;
  }

  private primePreWalkRemainders(): void {
    const receipts = this.preWalk.readAll();
    const evidence: TemplateCompilerAuthoredSiteRemainderEvidence[] = [];
    let accountingConflict: TemplateCompilerNormalizedSiteBundle | null = null;
    for (const receipt of receipts) {
      const result = this.ledger.recordAuthorizedAuthoredRemainder(this.preWalk, receipt);
      if (result instanceof TemplateCompilerSiteSpendConflict) {
        accountingConflict = receipt.bundle;
        break;
      }
      evidence.push(result);
    }
    this.appendEvent(new TemplateCompilerSiteCursorPhaseEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      TemplateCompilerSiteCursorPhaseKind.PreWalkRemainders,
      receipts,
      evidence,
    ));
    if (accountingConflict != null) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
        null,
        null,
        accountingConflict,
        null,
        'Pre-walk remainder authority conflicted with the root site ledger.',
      );
    }
  }

  private walkContent(): void {
    this.phaseKind = TemplateCompilerSiteCursorPhaseKind.ContentStart;
    this.phase(TemplateCompilerSiteCursorPhaseKind.ContentStart);
    while (this.frontier == null) {
      const selection = this.taskSession.next();
      if (selection == null) break;
      const adoption = this.pendingProjectionAdoptions.get(selection.context);
      if (adoption != null) {
        this.pendingProjectionAdoptions.delete(selection.context);
        // JIT aggregates and adopts a single group's nodes immediately before compiling that group.
        this.adoptDocuments(adoption.band.entrants.map(entrant => entrant.node),
          [adoption.preparation.request.envelope.definition.productHandle!],
          adoption.preparation.request.envelope.source.sourceAddressHandle);
      }
      const childFrame = this.visitNode(selection);
      if (childFrame != null) {
        this.taskSession.pushContextFrame(selection.context, childFrame.parent, childFrame.children);
      }
    }
    if (this.frontier == null) {
      this.phaseKind = TemplateCompilerSiteCursorPhaseKind.ContentEnd;
      this.phase(TemplateCompilerSiteCursorPhaseKind.ContentEnd);
    }
  }

  private visitNode(
    selection: TemplateCompilerSiteCursorTaskSelection,
  ): TemplateCompilerSiteCursorChildFrame | null {
    if (selection.selectionKind === TemplateCompilerSiteCursorSelectionKind.StagedElementContinuation) {
      return this.continueClosedElement(selection);
    }
    const { node, parent, parentOrdinal, capturedSuccessor: successor } = selection.visit;
    if (node instanceof TemplateCompilerElementOccurrence) {
      return this.visitElement(selection, node, parent, parentOrdinal, successor);
    }
    if (node instanceof TemplateCompilerTextOccurrence) {
      this.visitText(node, parent, parentOrdinal, successor);
      return null;
    }
    if (node instanceof TemplateCompilerCommentOccurrence || node instanceof TemplateCompilerDoctypeOccurrence) {
      this.visitIgnored(node, parent, parentOrdinal, successor);
      return null;
    }
    if (node instanceof TemplateCompilerFragmentOccurrence) {
      return { parent: node, children: node.readChildren() };
    }
    return null;
  }

  private visitElement(
    selection: TemplateCompilerSiteCursorTaskSelection,
    element: TemplateCompilerElementOccurrence,
    parent: TemplateCompilerParentOccurrence,
    parentOrdinal: number,
    successor: TemplateCompilerNodeOccurrence | null,
  ): TemplateCompilerSiteCursorChildFrame | null {
    const origin = this.semantics.originRoute(element);
    const originState = this.semantics.originState(element);
    const authoredElement = origin?.routeKind === TemplateCompilerBrowserOriginRouteKind.Singular
      ? this.binding.index.elementForProduct(origin.exactOrigin!.authored.productHandle)
      : null;
    let elementOccurrenceRow: TemplateCompilerOccurrenceOnlyRow | null = null;

    if (element.generation != null && element.generation.role !== TemplateCompilerGeneratedOccurrenceRole.HookElement) {
      const row = this.recordOccurrenceOnly(
        element,
        TemplateCompilerOccurrenceOnlyDisposition.GeneratedSiteNeedsLowering,
      );
      this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        parent,
        parentOrdinal,
        successor,
        authoredElement,
        originState,
        row,
        runtimeElementResourceName(element.tagName, element.namespace),
        null,
        null,
        null,
      ));
      this.stop(
        row == null
          ? TemplateCompilerSiteCursorFrontierKind.AccountingMismatch
          : TemplateCompilerSiteCursorFrontierKind.GeneratedSiteNeedsLowering,
        element,
        null,
        null,
        successor,
        row == null
          ? 'Generated element accounting conflicted with the site ledger.'
          : 'Compiler-generated element requires live semantic lowering.',
      );
      return null;
    }
    if (element.generation?.role === TemplateCompilerGeneratedOccurrenceRole.HookElement) {
      this.binding.execution.mutationAuthority.assertRegisteredGeneration(element.generation);
      elementOccurrenceRow = this.recordOccurrenceOnly(element, TemplateCompilerOccurrenceOnlyDisposition.LiveElementAssembled);
      if (elementOccurrenceRow == null) {
        this.stop(TemplateCompilerSiteCursorFrontierKind.AccountingMismatch, element, null, null, successor,
          'Hook-created element accounting conflicted with the site ledger.');
        return null;
      }
    }
    if (originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular) {
      elementOccurrenceRow = this.recordOccurrenceOnly(
        element,
        TemplateCompilerOccurrenceOnlyDisposition.NonSingularBrowserOrigin,
      );
      if (elementOccurrenceRow == null) {
        this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          element,
          parent,
          parentOrdinal,
          successor,
          authoredElement,
          originState,
          null,
          runtimeElementResourceName(element.tagName, element.namespace),
          null,
          null,
          null,
        ));
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          element,
          null,
          null,
          successor,
          'Non-singular element accounting conflicted with the site ledger.',
        );
        return null;
      }
    }
    if (originState === TemplateCompilerPreWalkBrowserOriginState.CorrespondenceOpen) {
      elementOccurrenceRow = this.recordOccurrenceOnly(
        element,
        TemplateCompilerOccurrenceOnlyDisposition.LiveElementAssembled,
      );
      if (elementOccurrenceRow == null) {
        this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          element,
          parent,
          parentOrdinal,
          successor,
          authoredElement,
          originState,
          null,
          runtimeElementResourceName(element.tagName, element.namespace),
          null,
          null,
          null,
        ));
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          element,
          null,
          null,
          successor,
          'Correspondence-open element accounting conflicted with the site ledger.',
        );
        return null;
      }
    }
    if (originState === TemplateCompilerPreWalkBrowserOriginState.Unknown) {
      this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        parent,
        parentOrdinal,
        successor,
        authoredElement,
        originState,
        null,
        runtimeElementResourceName(element.tagName, element.namespace),
        null,
        null,
        null,
      ));
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
        element,
        null,
        null,
        successor,
        'Element authored/browser correspondence is unavailable.',
      );
      return null;
    }
    if (
      originState === TemplateCompilerPreWalkBrowserOriginState.Absent && element.generation == null
    ) {
      elementOccurrenceRow = this.recordOccurrenceOnly(
        element,
        TemplateCompilerOccurrenceOnlyDisposition.BrowserImpliedElementPassThrough,
      );
      if (elementOccurrenceRow == null) {
        this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          element,
          parent,
          parentOrdinal,
          successor,
          authoredElement,
          originState,
          null,
          runtimeElementResourceName(element.tagName, element.namespace),
          null,
          null,
          null,
        ));
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          element,
          null,
          null,
          successor,
          'Implied-element accounting conflicted with the site ledger.',
        );
        return null;
      }
    } else if (
      originState === TemplateCompilerPreWalkBrowserOriginState.Singular
      && authoredElement == null
    ) {
      this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        parent,
        parentOrdinal,
        successor,
        null,
        originState,
        elementOccurrenceRow,
        runtimeElementResourceName(element.tagName, element.namespace),
        null,
        null,
        null,
      ));
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
        element,
        null,
        null,
        successor,
        'Singular element origin is absent from the GraphExact authored element index.',
      );
      return null;
    }

    if (isRuntimeLetElement(element.tagName, element.namespace)) {
      const elementEvent = new TemplateCompilerSiteCursorElementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        parent,
        parentOrdinal,
        successor,
        authoredElement,
        originState,
        elementOccurrenceRow,
        'let',
        null,
        null,
        null,
      );
      this.appendEvent(elementEvent);
      if (element.readChildren().length > 0) {
        this.excludeSubtree(
          element,
          element,
          TemplateCompilerSiteSpendDisposition.LetContentSuppressed,
          element.readChildren(),
        );
      }
      if (authoredElement == null && !isTemplateCompilerHookGeneratedNode(element)) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
          element,
          null,
          null,
          successor,
          'Reached let element has no singular authored node reference for instruction staging.',
        );
        return null;
      }
      const letResult = this.stageLetElement(element, authoredElement);
      if (letResult?.staging != null) {
        this.appendEvent(new TemplateCompilerSiteCursorLetElementEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          elementEvent,
          letResult.staging,
          letResult.spends,
          letResult.occurrenceOnlyRows,
        ));
      } else if (this.frontier == null) {
        this.stop(
          letResult?.reasonKind === TemplateCompilerLetElementStagingReasonKind.InvalidCommand
            ? TemplateCompilerSiteCursorFrontierKind.InvalidLetCommand
            : letResult?.reasonKind === TemplateCompilerLetElementStagingReasonKind.UnknownBindingCommand
              ? TemplateCompilerSiteCursorFrontierKind.UnknownLetBindingCommand
            : letResult?.reasonKind === TemplateCompilerLetElementStagingReasonKind.ExpressionParseInvalid
                ? TemplateCompilerSiteCursorFrontierKind.InvalidLetExpression
                : TemplateCompilerSiteCursorFrontierKind.LetElementOpen,
          element,
          letResult?.attribute ?? null,
          null,
          successor,
          letResult?.summary ?? 'Reached <let> lowering remained open.',
        );
      }
      return null;
    }

    const asElement = this.semantics.readAsElementScalar(element);
    if (asElement?.scalar != null && !asElement.scalar.isExact()) {
      this.appendEvent(new TemplateCompilerSiteCursorElementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        parent,
        parentOrdinal,
        successor,
        authoredElement,
        originState,
        elementOccurrenceRow,
        '',
        asElement.scalar,
        null,
        null,
      ));
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AsElementScalarOpen,
        element,
        asElement.attribute,
        null,
        successor,
        'Live as-element scalar is not fully explained by committed compiler writes.',
      );
      return null;
    }
    const lookupName = runtimeElementLookupName(
      element.tagName,
      element.namespace,
      asElement?.scalar.currentValue ?? null,
    );
    const elementRead = this.semantics.readElement(lookupName);
    const elementDefinition = this.semantics.closedElementDefinition(elementRead);
    const elementEvent = new TemplateCompilerSiteCursorElementEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      element,
      parent,
      parentOrdinal,
      successor,
      authoredElement,
      originState,
      elementOccurrenceRow,
      lookupName,
      asElement?.scalar ?? null,
      elementRead,
      elementDefinition,
    );
    this.appendEvent(elementEvent);
    if (!this.semantics.elementReadIsClosed(elementRead)) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.ElementResolutionOpen,
        element,
        asElement?.attribute ?? null,
        null,
        successor,
        `Element resource lookup '${lookupName}' is not one closed absence or full definition.`,
      );
      return null;
    }
    const nativeSlot = this.rootState.reachElement(element, lookupName);
    if (nativeSlot.decisionKind !== TemplateCompilerNativeSlotDecisionKind.NotApplicable) {
      if (nativeSlot.decisionKind === TemplateCompilerNativeSlotDecisionKind.Open) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.NativeSlotRootOpen,
          element,
          asElement?.attribute ?? null,
          null,
          successor,
          'Reached native slot has no exact root custom-element definition.',
        );
        return null;
      }
      if (nativeSlot.decisionKind === TemplateCompilerNativeSlotDecisionKind.Invalid) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.NativeSlotWithoutShadowDomInvalid,
          element,
          asElement?.attribute ?? null,
          null,
          successor,
          `Native <slot> requires Shadow DOM on root custom element '${this.binding.definition.name}'.`,
        );
        return null;
      }
    }
    const reachedSelectionEvent = this.taskSession.attestReachedSelectionEvent(selection, elementEvent);
    const reachedElement = new TemplateCompilerSiteCursorReachedElement(
      siteCursorConstructionAuthority,
      reachedSelectionEvent,
      elementEvent,
    );
    let processContent: TemplateCompilerProcessContentResult | null = null;
    if (elementDefinition?.processContent != null) {
      const plan = planTemplateCompilerProcessContent({
        execution: this.binding.execution,
        siteAuthority: this.siteDriver ?? this.binding.bootstrapClosure,
        compilerReads: this.compilerReads,
        elementRead,
        host: element,
      });
      if (plan.state !== TemplateCompilerProcessContentPlanState.Exact) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.BeforeProcessContent,
          element,
          null,
          null,
          successor,
          plan.openReason?.summary
            ?? `Custom element '${elementDefinition.name}' has an open processContent effect.`,
        );
        return null;
      }
      if (this.siteDriver == null) {
        this.siteDriver = this.binding.execution.beginSiteExecutionDriver(plan.frontier);
        this.semantics.useSiteDriver(this.siteDriver);
      }
      const invocation = executeTemplateCompilerProcessContent({ plan, driver: this.siteDriver });
      if (invocation instanceof TemplateCompilerProcessContentFailure) {
        this.stop(
          invocation.kind === StaticCallableCompletionKind.Abrupt
            ? TemplateCompilerSiteCursorFrontierKind.ProcessContentAbrupt
            : TemplateCompilerSiteCursorFrontierKind.ProcessContentUnsupported,
          element, null, null, successor, invocation.reason,
          elementDefinition.processContent.addressHandle ?? elementDefinition.sourceAddressHandle,
          invocation.operation,
        );
        return null;
      }
      processContent = invocation;
      const removedSpends: TemplateCompilerSiteSpend[] = [];
      this.appendEvent(new TemplateCompilerSiteCursorProcessContentEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        plan,
        processContent,
        removedSpends,
      ));
      this.accountProcessContentRemovals(processContent, removedSpends);
      if (this.frontier != null) return null;
    }

    return this.visitElementAttributesAndChildren(
      reachedElement,
      element,
      authoredElement,
      elementDefinition,
      elementRead,
      lookupName,
      parent,
      parentOrdinal,
      successor,
      processContent,
    );
  }

  private visitElementAttributesAndChildren(
    reachedElement: TemplateCompilerSiteCursorReachedElement,
    element: TemplateCompilerElementOccurrence,
    authoredElement: HtmlElement | null,
    elementDefinition: CustomElementDefinition | null,
    elementRead: TemplateCompilerObservedValue<TemplateResolvedResource | null>,
    lookupName: string,
    parent: TemplateCompilerParentOccurrence,
    parentOrdinal: number,
    successor: TemplateCompilerNodeOccurrence | null,
    processContent: TemplateCompilerProcessContentResult | null,
  ): TemplateCompilerSiteCursorChildFrame | null {
    const assembly = assembleTemplateCompilerLiveAttributeOwner({
      localKey: `${this.binding.lane.localKey}:live-attributes:${element.occurrenceKey}`,
      execution: this.binding.execution,
      bootstrapClosure: this.binding.bootstrapClosure,
      siteDriver: this.siteDriver,
      compilerReads: this.compilerReads,
      preWalk: this.preWalk,
      element,
      lookupName,
      allocations: this.allocations,
    });
    this.attributeOwners.push(assembly);
    const receipts = new Map(assembly.contributions.map((contribution) => [
      contribution.frame.attribute,
      contribution.frame.scalar,
    ]));
    const relation = this.semantics.elementOwnerRelation(element, authoredElement, receipts);

    for (const contribution of assembly.contributions) {
      const frame = contribution.frame;
      const attribute = frame.attribute;
      const bundle = this.semantics.singularAttributeBundle(attribute);
      let spend: TemplateCompilerSiteSpend | null = null;
      let row: TemplateCompilerOccurrenceOnlyRow | null = null;
      if (bundle != null) {
        const compatible = this.semantics.attributeIsCompatible(
          element,
          authoredElement,
          bundle,
          attribute,
          frame.scalar,
          frame.liveSite,
          relation,
        );
        spend = this.bindSpend(
          bundle,
          attribute,
          compatible
            ? TemplateCompilerSiteSpendDisposition.BrowserCompatible
            : TemplateCompilerSiteSpendDisposition.BrowserReloweringRequired,
        );
      } else {
        row = this.recordOccurrenceOnly(
          attribute,
          contribution.frame.source.sourceKind === TemplateCompilerLiveAttributeSourceKind.AuthoredNonSingular
            ? TemplateCompilerOccurrenceOnlyDisposition.NonSingularBrowserOrigin
            : TemplateCompilerOccurrenceOnlyDisposition.LiveAttributeAssembled,
        );
      }
      if ((bundle != null && spend == null) || (bundle == null && row == null)) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          element,
          attribute,
          bundle,
          successor,
          'Live attribute contribution conflicted with the site ledger.',
        );
        break;
      }

      const outcome = liveAttributeOutcome(contribution);
      this.appendEvent(new TemplateCompilerSiteCursorAttributeEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        attribute,
        frame.liveSite.originalForestOrdinal,
        frame.liveSite.simulatedLiveOrdinal,
        frame.scalar,
        frame.source.originState,
        bundle,
        spend,
        row,
        outcome,
        bundle?.ownerProgressionSite ?? null,
        frame.liveSite,
        contribution,
      ));
      if (contribution.completion !== TemplateCompilerLiveAttributeCompletion.Complete) {
        this.stop(
          liveAttributeFrontier(contribution),
          element,
          attribute,
          bundle,
          successor,
          contribution.reason?.summary ?? 'Reached live attribute semantics did not complete.',
        );
        break;
      }
    }
    if (this.frontier != null) return null;
    if (assembly.completion !== TemplateCompilerLiveAttributeCompletion.Complete) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.ReachedLiveAttributeOpen,
        element,
        null,
        null,
        successor,
        assembly.reason?.summary ?? 'Live attribute owner assembly remained open.',
      );
      return null;
    }

    const resolveResourcesRead = elementDefinition == null
      ? null
      : this.compilerReads.readResolveResources();
    const globalOperationCount = this.binding.execution.sequence.readOperations().length;
    const laneOperationCount = this.binding.execution.sequence.readLaneOperations(this.binding.lane).length;
    const hydrateElementEnvelope = stageTemplateCompilerHydrateElementEnvelope({
      familyOwnerKey: String(this.binding.currentFamily.ownerHandle),
      compilerReads: this.compilerReads,
      element,
      reachedElement,
      lookupName,
      elementRead,
      resolveResourcesRead,
      owner: assembly,
      processContent,
      postProcessChildren: [...element.readChildren()],
      forestMutationRevision: this.binding.forest.mutationRevision,
      expectedForestMutationRevision: this.siteDriver?.expectedForestMutationRevision
        ?? this.startForestMutationRevision,
      globalOperationCount,
      expectedGlobalOperationCount: this.siteDriver?.expectedGlobalOperationCount
        ?? this.startGlobalOperationCount,
      laneOperationCount,
      expectedLaneOperationCount: this.siteDriver?.expectedLaneOperationCount
        ?? this.binding.bootstrapClosure.laneOperationCount,
    });
    this.hydrateElementEnvelopes.push(hydrateElementEnvelope);
    if (
      hydrateElementEnvelope.state === TemplateCompilerHydrateElementStagingState.Open
      || hydrateElementEnvelope.state === TemplateCompilerHydrateElementStagingState.Invalid
    ) {
      this.stop(
        hydrateElementEnvelope.state === TemplateCompilerHydrateElementStagingState.Invalid
          ? TemplateCompilerSiteCursorFrontierKind.HydrateElementEnvelopeInvalid
          : TemplateCompilerSiteCursorFrontierKind.HydrateElementEnvelopeOpen,
        element,
        null,
        null,
        successor,
        hydrateElementEnvelope.blockers.map((blocker) => blocker.summary).join(' ')
          || 'HydrateElement envelope staging did not close.',
      );
      return null;
    }

    const hydrateElementDraft = hydrateElementEnvelope.draft;
    if (targetsNativeTextContent(this.compilerReads.world.compilerTarget, element, elementDefinition != null)) {
      const children = element.readChildren();
      if (children.length === 1 && children[0] instanceof TemplateCompilerTextOccurrence) {
        this.nativeTextTargets.set(children[0], authoredElement?.toReference()
          ?? new HtmlNodeReference(element.nodeKind, null, null, null));
      } else if (children.length !== 0) {
        // Hooks can synthesize non-RCDATA structures. Per-child lowering cannot represent aggregate textContent.
        this.stop(TemplateCompilerSiteCursorFrontierKind.TextReloweringRequired, element, null, null, successor,
          'Native textarea/title content after compilation hooks requires a single text source.');
        return null;
      }
    }
    const hasTemplateController = assembly.instructionStaging.templateControllers.length > 0;
    const hasClosedProjection = hydrateElementDraft?.projection.state
      === TemplateCompilerHydrateElementProjectionState.PendingExtraction;

    if (processContent?.returnedFalse === true && element.readChildren().length > 0) {
      // Returning false skips projection, but the framework still replaces a containerless host.
      // Do not certify loss of remaining content as an exact compilation. Inspect the *post-hook*
      // children before both ordinary placement and any template-controller transition.
      if (hydrateElementDraft?.containerless.effective === true
        && hydrateElementDraft.projection.postProcessChildren.some(child => !(child instanceof TemplateCompilerCommentOccurrence)
          && (!(child instanceof TemplateCompilerTextOccurrence) || /[^\t\n\f\r ]/u.test(child.text)))) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AfterAttributesBeforeContainerless,
          element, null, null, successor,
          `processContent returned false for containerless '${lookupName}'. Replacing the host would discard `
            + 'its uncompiled children. Keep the host, consume the children in the hook, or allow projection.',
          authoredElement?.tagNameAddressHandle ?? elementDefinition?.processContent?.addressHandle,
        );
        return null;
      }
      this.excludeSubtree(element, element, TemplateCompilerSiteSpendDisposition.ProcessContentSuppressed, element.readChildren());
      if (this.frontier != null) return null;
    }

    if (
      this.traversalMode === TemplateCompilerSiteCursorTraversalMode.ClosedContextFamily
      && (hasTemplateController || hasClosedProjection)
    ) {
      return this.enterClosedGeneratedContexts(
        reachedElement,
        hydrateElementEnvelope,
        hasTemplateController,
      );
    }

    if (hasTemplateController) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AfterAttributesBeforeTemplateController,
        element,
        null,
        null,
        successor,
        'Template-controller wrapping changes the following structural context and target order.',
      );
      return null;
    }
    if (
      hasClosedProjection
      || (elementDefinition == null && this.semantics.hasProjectionOnNativeElement(element))
    ) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AfterAttributesBeforeProjection,
        element,
        null,
        null,
        successor,
        'Projection extraction changes child ownership before ordinary traversal.',
      );
      return null;
    }
    if (hydrateElementDraft?.containerless.effective === true) {
      if (
        !(
          hydrateElementDraft.processContent.state === TemplateCompilerHydrateElementProcessContentState.Absent
          || (
            this.traversalMode === TemplateCompilerSiteCursorTraversalMode.ClosedContextFamily
            && isTemplateCompilerProcessContentSettledForHost(element, hydrateElementDraft.processContent)
          )
        )
        || (processContent?.returnedFalse !== true && element.readChildren().length > 0)
      ) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AfterAttributesBeforeContainerless,
          element,
          null,
          null,
          successor,
          'Containerless replacement still has processContent or child-ownership continuation.',
        );
        return null;
      }
      this.appendEvent(new TemplateCompilerSiteCursorContainerlessPlacementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        parent,
        parentOrdinal,
        successor,
        hydrateElementDraft,
      ));
      return null;
    }
    if (processContent?.returnedFalse === true) return null;
    if (element.templateContent != null) {
      this.excludeSubtree(
        element,
        element.templateContent,
        TemplateCompilerSiteSpendDisposition.InertTemplateContent,
        [element.templateContent],
      );
      return null;
    }
    return element.readChildren().length === 0
      ? null
      : { parent: element, children: element.readChildren() };
  }

  private enterClosedGeneratedContexts(
    reachedElement: TemplateCompilerSiteCursorReachedElement,
    hydrateElement: TemplateCompilerHydrateElementStagingResult,
    hasTemplateControllers: boolean,
  ): TemplateCompilerSiteCursorChildFrame | null {
    const elementEvent = reachedElement.elementEvent;
    const element = elementEvent.element;
    const sourceSelection = reachedElement.reachedSelectionEvent.selection;
    const sourceContext = sourceSelection.context;
    const templateControllerPreparation = hasTemplateControllers
      ? prepareTemplateCompilerTemplateControllerTransition({
          reachedElement,
          owner: hydrateElement.owner,
          hydrateElement,
        })
      : null;
    const projectionPending = hydrateElement.draft?.projection.state
      === TemplateCompilerHydrateElementProjectionState.PendingExtraction;
    const preparation = projectionPending
      ? prepareTemplateCompilerProjectionLogicalExtraction({
          forest: this.binding.forest,
          preWalk: this.preWalk,
          envelope: hydrateElement.draft,
        })
      : null;
    const slotAccounting = preparation == null
      ? null
      : this.accountProjectionSlotConsumptions(preparation);
    if (preparation != null && slotAccounting == null) return null;

    const templateControllers = hasTemplateControllers
      ? hydrateElement.owner.instructionStaging.templateControllers
      : [];
    const templateControllerContexts: TemplateCompilerSiteCursorContextReference[] = [];
    let terminalContext = sourceContext;
    for (const [ordinal, draft] of templateControllers.entries()) {
      terminalContext = this.taskSession.createChildContext(
        terminalContext,
        `${sourceContext.localKey}:element:${element.occurrenceKey}:template-controller:${ordinal}:${draft.controllerName}`,
        TemplateCompilerSiteCursorContextKind.TemplateController,
      );
      templateControllerContexts.push(terminalContext);
    }

    const projectionContextInputs = preparation?.plannedEntrantBands.map((band) => ({
      group: band.group,
      context: this.taskSession.createChildContext(
        terminalContext,
        `${terminalContext.localKey}:element:${localKeyPart(element.occurrenceKey)}:projection:${localKeyPart(band.group.slotName)}`,
        TemplateCompilerSiteCursorContextKind.Projection,
      ),
    })) ?? [];
    const continuationPayload: object = preparation ?? reachedElement;
    const continuation = this.taskSession.pushStagedElementContinuation(
      terminalContext,
      sourceSelection.visit,
      continuationPayload,
    );

    let realization: TemplateCompilerProjectionLogicalExtractionRealization | null = null;
    const entrantBandStagings: TemplateCompilerSiteCursorProjectionEntrantBandStaging[] = [];
    let projectionEvent: TemplateCompilerSiteCursorProjectionExtractionEvent | null = null;
    if (preparation != null) {
      realization = realizeTemplateCompilerProjectionLogicalExtraction({
        preparation,
        continuation,
        contexts: projectionContextInputs,
      });
      for (const band of realization.entrantBands) {
        if (band.entrants.length > 0) this.pendingProjectionAdoptions.set(band.context, { band, preparation });
        const works = this.taskSession.stageContextLogicalEntrantBand(band.context, band.entrantInputs);
        entrantBandStagings.push(new TemplateCompilerSiteCursorProjectionEntrantBandStaging(band, works));
        for (const [ordinal, entrant] of band.entrants.entries()) {
          const work = works[ordinal]!;
          if (work.entrantAuthority !== entrant) {
            throw new Error('Projection cursor staging replaced its realized entrant authority.');
          }
        }
      }
    }

    const templateControllerRealization = templateControllerPreparation == null
      ? null
      : realizeTemplateCompilerTemplateControllerTransition({
          preparation: templateControllerPreparation,
          contexts: templateControllerContexts,
          terminalLeafContinuation: continuation,
          projectionRealization: realization,
        });
    const templateControllerEvent = templateControllerRealization == null
      ? null
      : new TemplateCompilerSiteCursorTemplateControllerTransitionEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          element,
          templateControllerPreparation!,
          templateControllerRealization,
        );
    if (templateControllerEvent != null) this.appendEvent(templateControllerEvent);

    if (preparation != null && realization != null) {
      let slotOperation: TemplateCompilerOperation | null = null;
      if (preparation.slotConsumptions.length > 0) {
        if (this.siteDriver == null) {
          this.siteDriver = this.binding.execution.beginSiteExecutionDriver(
            this.binding.execution.captureSiteExecutionFrontier(this.binding.bootstrapClosure),
          );
          this.semantics.useSiteDriver(this.siteDriver);
        }
        slotOperation = this.binding.execution.consumeProjectionSlots(this.siteDriver, preparation);
      }
      projectionEvent = new TemplateCompilerSiteCursorProjectionExtractionEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        preparation,
        realization,
        entrantBandStagings,
        slotAccounting!.authoredSpends,
        slotAccounting!.occurrenceRows,
        slotOperation,
      );
      this.appendEvent(projectionEvent);
    }

    if (templateControllerPreparation != null && element.templateContent == null) {
      // Slot removal and document adoption commute here: both precede all projected/ordinary child hooks.
      // Keep the prepared slot snapshot intact until its attribute-only prefix has committed.
      this.adoptDocuments([element], [this.binding.currentFamily.ownerHandle],
        templateControllers[0]!.sourceAddressHandle);
    }

    const state = new TemplateCompilerClosedElementContinuation(
      hasTemplateControllers
        ? preparation == null
          ? TemplateCompilerClosedElementContinuationPhase.EnterTemplateControllerLeaf
          : TemplateCompilerClosedElementContinuationPhase.EnterTemplateControllerLeafWithProjection
        : TemplateCompilerClosedElementContinuationPhase.AfterProjection,
      reachedElement,
      hydrateElement,
      terminalContext,
      hasTemplateControllers,
      templateControllerRealization,
      templateControllerEvent,
      preparation,
      realization,
      projectionEvent,
      projectionContextInputs.map((input) => input.context),
    );
    this.closedElementContinuations.set(continuation, state);

    if (hasTemplateControllers) {
      this.taskSession.scheduleContextChain(sourceContext, templateControllerContexts);
    } else {
      this.taskSession.scheduleChildContexts(sourceContext, state.projectionContexts);
    }
    return null;
  }

  private adoptDocuments(
    nodes: readonly TemplateCompilerNodeOccurrence[],
    causes: readonly ClaimEndpointHandle[],
    sourceAddress: AddressHandle | null,
  ): void {
    if (nodes.every(node => this.binding.forest.ownerDocumentFor(node) === 'platform')) return;
    if (this.siteDriver == null) {
      this.siteDriver = this.binding.execution.beginSiteExecutionDriver(
        this.binding.execution.captureSiteExecutionFrontier(this.binding.bootstrapClosure),
      );
      this.semantics.useSiteDriver(this.siteDriver);
    }
    const operation = this.binding.execution.adoptSiteNodeDocuments(this.siteDriver, nodes, causes, sourceAddress);
    if (operation != null) this.appendEvent(new TemplateCompilerSiteCursorDocumentAdoptionEvent(
      siteCursorConstructionAuthority, this.transcriptOrdinal++, operation,
    ));
  }

  private accountProjectionSlotConsumptions(
    preparation: TemplateCompilerProjectionLogicalExtractionPreparation,
  ): {
    readonly authoredSpends: readonly TemplateCompilerSiteSpend[];
    readonly occurrenceRows: readonly TemplateCompilerOccurrenceOnlyRow[];
  } | null {
    const authoredSpends: TemplateCompilerSiteSpend[] = [];
    const occurrenceRows: TemplateCompilerOccurrenceOnlyRow[] = [];
    for (const consumption of preparation.slotConsumptions) {
      const attribute = consumption.attribute;
      const bundle = this.semantics.singularAttributeBundle(attribute);
      if (bundle != null) {
        const result = this.ledger.excludeProjectionSlotAttribute(bundle, attribute, consumption);
        if (result instanceof TemplateCompilerSiteSpendConflict) {
          this.stop(
            TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
            preparation.elementEvent.element,
            attribute,
            bundle,
            preparation.elementEvent.capturedSuccessor,
            'Projection slot attribute conflicted with authored site accounting.',
          );
          return null;
        }
        authoredSpends.push(result);
      } else {
        const result = this.ledger.excludeProjectionSlotOccurrence(attribute, consumption);
        if (result instanceof TemplateCompilerSiteSpendConflict) {
          this.stop(
            TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
            preparation.elementEvent.element,
            attribute,
            null,
            preparation.elementEvent.capturedSuccessor,
            'Projection slot attribute conflicted with occurrence-only accounting.',
          );
          return null;
        }
        occurrenceRows.push(result);
      }
    }
    return { authoredSpends, occurrenceRows };
  }

  private continueClosedElement(
    selection: TemplateCompilerSiteCursorTaskSelection,
  ): TemplateCompilerSiteCursorChildFrame | null {
    const work = selection.work;
    if (!(work instanceof TemplateCompilerSiteCursorStagedElementContinuationWork)) {
      throw new Error('Closed compiler context selected a non-continuation work item.');
    }
    const state = this.closedElementContinuations.get(work) ?? null;
    if (state == null || state.terminalContext !== selection.context) {
      throw new Error('Closed compiler element continuation lost its terminal context state.');
    }
    this.closedElementContinuations.delete(work);

    if (state.phase === TemplateCompilerClosedElementContinuationPhase.EnterTemplateControllerLeafWithProjection) {
      if (state.preparation == null) {
        throw new Error('Template-controller projection continuation lost its extraction preparation.');
      }
      const postProjection = this.taskSession.pushStagedElementContinuation(
        state.terminalContext,
        selection.visit,
        state.preparation,
      );
      this.closedElementContinuations.set(postProjection, new TemplateCompilerClosedElementContinuation(
        TemplateCompilerClosedElementContinuationPhase.AfterProjection,
        state.reachedElement,
        state.hydrateElement,
        state.terminalContext,
        state.hasTemplateControllers,
        state.templateControllerRealization,
        state.templateControllerEvent,
        state.preparation,
        state.realization,
        state.projectionEvent,
        state.projectionContexts,
      ));
      this.taskSession.scheduleChildContexts(state.terminalContext, state.projectionContexts);
      return null;
    }
    return this.finishClosedElement(state);
  }

  private finishClosedElement(
    state: TemplateCompilerClosedElementContinuation,
  ): TemplateCompilerSiteCursorChildFrame | null {
    const event = state.reachedElement.elementEvent;
    const element = event.element;
    const draft = state.hydrateElement.draft;
    if (
      draft == null
      && state.projectionEvent == null
      && this.semantics.hasProjectionOnNativeElement(element)
    ) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AfterAttributesBeforeProjection,
        element,
        null,
        null,
        event.capturedSuccessor,
        'Native template-controller host retains projection syntax that cannot enter ordinary leaf traversal.',
      );
      return null;
    }
    if (draft?.containerless.effective === true) {
      const hasUnsupportedChildren = draft.processContent.result?.returnedFalse !== true && (state.projectionEvent == null
        ? element.readChildren().length > 0
        : state.projectionEvent.preparation.residuals.length > 0);
      if (
        !(
          draft.processContent.state === TemplateCompilerHydrateElementProcessContentState.Absent
          || (
            this.traversalMode === TemplateCompilerSiteCursorTraversalMode.ClosedContextFamily
            && isTemplateCompilerProcessContentSettledForHost(element, draft.processContent)
          )
        )
        || hasUnsupportedChildren
      ) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AfterAttributesBeforeContainerless,
          element,
          null,
          null,
          event.capturedSuccessor,
          'Containerless replacement still has processContent or child-ownership continuation.',
        );
        return null;
      }
      this.appendEvent(new TemplateCompilerSiteCursorContainerlessPlacementEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        element,
        event.parent,
        event.parentOrdinal,
        event.capturedSuccessor,
        draft,
        state.projectionEvent,
      ));
      return null;
    }
    if (draft?.processContent.result?.returnedFalse === true) return null;
    if (state.realization != null) {
      this.taskSession.pushContextLogicalChildBand(state.terminalContext, state.realization.residualInputs);
      return null;
    }
    if (!state.hasTemplateControllers) {
      throw new Error('Closed compiler continuation has neither projection nor template-controller work.');
    }
    if (element.templateContent != null) {
      return {
        parent: element.templateContent,
        children: element.templateContent.readChildren(),
      };
    }
    return element.readChildren().length === 0
      ? null
      : { parent: element, children: element.readChildren() };
  }

  private visitText(
    text: TemplateCompilerTextOccurrence,
    parent: TemplateCompilerParentOccurrence,
    parentOrdinal: number,
    successor: TemplateCompilerNodeOccurrence | null,
  ): void {
    const originState = this.semantics.originState(text);
    const route = this.semantics.originRoute(text);
    const authoredText = route?.exactOrigin == null
      ? null
      : this.binding.index.textForProduct(route.exactOrigin.authored.productHandle);
    const bundle = route?.routeKind === TemplateCompilerBrowserOriginRouteKind.Singular
      ? this.binding.index.siteForText(route.exactOrigin!.authored.productHandle)
      : null;
    if (text.generation?.role === TemplateCompilerGeneratedOccurrenceRole.HookText) {
      this.binding.execution.mutationAuthority.assertRegisteredGeneration(text.generation);
      this.visitLiveText(text, parent, parentOrdinal, successor);
      return;
    }
    if (text.scalarWriteRevision > 0 && originState === TemplateCompilerPreWalkBrowserOriginState.Singular) {
      this.visitLiveText(text, parent, parentOrdinal, successor, bundle, authoredText, originState);
      return;
    }
    if (text.generation != null || originState === TemplateCompilerPreWalkBrowserOriginState.Absent) {
      const row = this.recordOccurrenceOnly(text, TemplateCompilerOccurrenceOnlyDisposition.GeneratedSiteNeedsLowering);
      this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        text,
        parent,
        parentOrdinal,
        successor,
        originState,
        authoredText,
        null,
        null,
        row,
        TemplateCompilerSiteCursorSiteOutcome.ReloweringRequired,
      ));
      this.stop(
        row == null
          ? TemplateCompilerSiteCursorFrontierKind.AccountingMismatch
          : TemplateCompilerSiteCursorFrontierKind.GeneratedSiteNeedsLowering,
        text,
        null,
        null,
        successor,
        'Generated text requires live interpolation selection and lowering.',
      );
      return;
    }
    if (originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular) {
      const row = this.recordOccurrenceOnly(text, TemplateCompilerOccurrenceOnlyDisposition.NonSingularBrowserOrigin);
      this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        text,
        parent,
        parentOrdinal,
        successor,
        originState,
        authoredText,
        null,
        null,
        row,
        TemplateCompilerSiteCursorSiteOutcome.ReloweringRequired,
      ));
      this.stop(
        row == null
          ? TemplateCompilerSiteCursorFrontierKind.AccountingMismatch
          : TemplateCompilerSiteCursorFrontierKind.NonSingularBrowserOrigin,
        text,
        null,
        null,
        successor,
        'Text has no singular closed authored/browser origin.',
      );
      return;
    }
    if (originState !== TemplateCompilerPreWalkBrowserOriginState.Singular) {
      this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        text,
        parent,
        parentOrdinal,
        successor,
        originState,
        authoredText,
        null,
        null,
        null,
        TemplateCompilerSiteCursorSiteOutcome.ReloweringRequired,
      ));
      const blocked = text.inputReference == null
        ? null
        : this.preWalk.blockedTextForBrowserProduct(text.inputReference.productHandle);
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
        text,
        null,
        null,
        successor,
        blocked == null
          ? 'Text authored/browser correspondence remains open or unavailable.'
          : `${blocked.summary} Move the affected interpolation into a single valid text container.`,
        blocked?.sourceAddressHandle,
      );
      return;
    }
    if (bundle == null) {
      if (authoredText == null || authoredText.data !== text.text) {
        this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          text,
          parent,
          parentOrdinal,
          successor,
          originState,
          authoredText,
          null,
          null,
          null,
          TemplateCompilerSiteCursorSiteOutcome.ReloweringRequired,
        ));
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.TextReloweringRequired,
          text,
          null,
          null,
          successor,
          'Static browser text does not match one exact authored text product.',
        );
        return;
      }
      const row = this.recordOccurrenceOnly(text, TemplateCompilerOccurrenceOnlyDisposition.StaticTextPassThrough);
      if (row == null) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          text,
          null,
          null,
          successor,
          'Static-text accounting conflicted with the site ledger.',
        );
        return;
      }
      this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        text,
        parent,
        parentOrdinal,
        successor,
        originState,
        authoredText,
        null,
        null,
        row,
        TemplateCompilerSiteCursorSiteOutcome.NotApplicable,
      ));
      return;
    }
    const compatible = text.text === bundle.text.data
      && bundle.valueSite.rawValue === bundle.text.data
      && bundle.valueSite.siteKind === TemplateValueSiteKind.TextInterpolation
      && bundle.valueSite.entryFamily === 'Interpolation'
      && bundle.valueSite.syntax == null
      && bundle.valueSite.classification == null
      && bundle.valueSite.attribute == null
      && bundle.expressionParse.site.productHandle === bundle.valueSite.productHandle;
    const spend = this.bindSpend(
      bundle,
      text,
      compatible
        ? TemplateCompilerSiteSpendDisposition.BrowserCompatible
        : TemplateCompilerSiteSpendDisposition.BrowserReloweringRequired,
    );
    const siteOutcome = !compatible
      ? TemplateCompilerSiteCursorSiteOutcome.ReloweringRequired
      : bundle.expressionParse.state === TemplateExpressionParseState.Error
        ? TemplateCompilerSiteCursorSiteOutcome.Invalid
        : bundle.expressionParse.state === TemplateExpressionParseState.Complete
          ? TemplateCompilerSiteCursorSiteOutcome.Complete
          : TemplateCompilerSiteCursorSiteOutcome.Open;
    const instructionStaging = compatible
      && spend != null
      && siteOutcome === TemplateCompilerSiteCursorSiteOutcome.Complete
      ? this.stageTextInstructions(text, bundle)
      : null;
    this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      text,
      parent,
      parentOrdinal,
      successor,
      originState,
      authoredText,
      bundle,
      spend,
      null,
      siteOutcome,
      instructionStaging,
    ));
    if (spend == null) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
        text,
        null,
        bundle,
        successor,
        'Text bundle conflicted with the site ledger.',
      );
    } else if (!compatible) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.TextReloweringRequired,
        text,
        null,
        bundle,
        successor,
        'Browser-effective text scalar differs from authored interpolation precedent.',
      );
    } else if (siteOutcome !== TemplateCompilerSiteCursorSiteOutcome.Complete) {
      this.stop(
        siteOutcome === TemplateCompilerSiteCursorSiteOutcome.Invalid
          ? TemplateCompilerSiteCursorFrontierKind.ReachedNormalizedInvalid
          : TemplateCompilerSiteCursorFrontierKind.ReachedNormalizedOpen,
        text,
        null,
        bundle,
        successor,
        'Reached text interpolation parse is not Complete.',
      );
    }
  }

  private visitLiveText(
    text: TemplateCompilerTextOccurrence,
    parent: TemplateCompilerParentOccurrence,
    parentOrdinal: number,
    successor: TemplateCompilerNodeOccurrence | null,
    bundle: TemplateCompilerNormalizedTextSite | null = null,
    authoredText: HtmlText | null = null,
    originState = TemplateCompilerPreWalkBrowserOriginState.Absent,
  ): void {
    const read = this.compilerReads.readParsedExpression(text.text, 'Interpolation');
    const result = read.value;
    const closed = read.observation.closure.state === TemplateCompilerScopeClosureState.Closed
      && read.observation.validate().isCurrent;
    const staticText = closed && result.kind === ExpressionParseResultKind.InterpolationAbsent;
    const interpolated = closed && result.kind === ExpressionParseResultKind.InterpolationSuccess;
    const spend = bundle == null ? null : this.bindSpend(bundle, text,
      TemplateCompilerSiteSpendDisposition.BrowserReloweringRequired);
    const row = bundle != null ? null : this.recordOccurrenceOnly(text, staticText
      ? TemplateCompilerOccurrenceOnlyDisposition.StaticTextPassThrough
      : TemplateCompilerOccurrenceOnlyDisposition.LiveTextAssembled);
    if (bundle == null ? row == null : spend == null) {
      this.stop(TemplateCompilerSiteCursorFrontierKind.AccountingMismatch, text, null, null, successor,
        'Live text accounting conflicted with the site ledger.');
      return;
    }
    let staging: TemplateCompilerSiteCursorTextEvent['instructionStaging'] = null;
    let liveParse: TemplateCompilerSiteCursorTextEvent['liveParse'] = null;
    if (interpolated) {
      const siteKey = `${this.binding.lane.localKey}:live-text:${text.occurrenceKey}`;
      const allocation = this.allocations.allocateExpression(siteKey, `${siteKey}:expression`, 'Interpolation', text.text, 0);
      this.allocations.bindExpression(allocation.productHandle, read.observation, result, null);
      liveParse = { expressionProductHandle: allocation.productHandle, read };
      staging = this.stageTextTarget(text, new TemplateCompilerTextInstructionStagingRequest(
        new CursorTextInstructionStagingAuthority(this.allocations),
        siteKey,
        text.occurrenceKey,
        new HtmlNodeReference(text.nodeKind, null, null, null),
        allocation.productHandle,
        result,
        result.ast.expressions.map((expression, ordinal) =>
          new TemplateCompilerTextHoleSourceRange(ordinal, expression.span, null, null)),
      ));
    }
    const outcome = staticText ? TemplateCompilerSiteCursorSiteOutcome.NotApplicable
      : interpolated ? TemplateCompilerSiteCursorSiteOutcome.Complete
      : result.kind === ExpressionParseResultKind.CompleteInputParseError ? TemplateCompilerSiteCursorSiteOutcome.Invalid
      : TemplateCompilerSiteCursorSiteOutcome.Open;
    this.appendEvent(new TemplateCompilerSiteCursorTextEvent(
      siteCursorConstructionAuthority, this.transcriptOrdinal++, text, parent, parentOrdinal, successor,
      originState, authoredText, bundle, spend, row, outcome, staging, liveParse,
    ));
    if (!staticText && !interpolated) {
      this.stop(outcome === TemplateCompilerSiteCursorSiteOutcome.Invalid
        ? TemplateCompilerSiteCursorFrontierKind.ReachedNormalizedInvalid
        : TemplateCompilerSiteCursorFrontierKind.ReachedNormalizedOpen,
      text, null, null, successor, 'Live text interpolation has no closed completed parse.');
    }
  }

  private stageTextInstructions(
    text: TemplateCompilerTextOccurrence,
    bundle: TemplateCompilerNormalizedTextSite,
  ): TemplateCompilerSiteCursorTextEvent['instructionStaging'] {
    const parseResult = bundle.expressionParse.result;
    if (parseResult.kind !== ExpressionParseResultKind.InterpolationSuccess) return null;
    const siteKey = `${this.binding.lane.localKey}:live-text:${text.occurrenceKey}`;
    const sources = parseResult.ast.expressions.map((expression, expressionChainIndex) => {
      const sourceAllocation = this.allocations.allocateSource(
        siteKey,
        `${siteKey}:hole:${expressionChainIndex}:source:${expression.span.start}:${expression.span.end}`,
        TemplateCompilerLiveSourceAllocationRole.TextInterpolationHole,
        expressionChainIndex,
        expression.span,
        bundle.expressionParse.sourceAddressHandle,
      );
      const source = new TemplateCompilerTextHoleSourceRange(
        expressionChainIndex,
        expression.span,
        bundle.expressionParse.sourceAddressHandle,
        sourceAllocation.addressHandle,
      );
      this.allocations.bindSource(source);
      return source;
    });
    return this.stageTextTarget(text, new TemplateCompilerTextInstructionStagingRequest(
      new CursorTextInstructionStagingAuthority(this.allocations),
      siteKey,
      text.occurrenceKey,
      bundle.text.toReference(),
      bundle.expressionParse.productHandle,
      parseResult,
      sources,
    ));
  }

  private stageTextTarget(
    text: TemplateCompilerTextOccurrence,
    request: TemplateCompilerTextInstructionStagingRequest,
  ): TemplateCompilerSiteCursorTextEvent['instructionStaging'] {
    const element = this.nativeTextTargets.get(text);
    if (element == null) return stageTemplateCompilerTextInstructions(request);
    if (request.parseResult.kind !== ExpressionParseResultKind.InterpolationSuccess) return null;
    const allocation = this.allocations.allocateInstruction(
      request.siteKey, 'text-content', TemplateInstructionKind.Interpolation,
      request.sources[0]!.carrierSourceAddressHandle, `${request.siteKey}:text-content`,
    );
    const instruction = createNativeTextContentInstruction(
      allocation, element, request.expressionProductHandle, request.sources,
    );
    this.allocations.bindInstruction(instruction);
    return stageTemplateCompilerTextInstructions(request, instruction);
  }

  private stageLetElement(
    element: TemplateCompilerElementOccurrence,
    authoredElement: HtmlElement | null,
  ): {
    readonly state: TemplateCompilerLetElementStagingState;
    readonly staging: ReturnType<typeof stageTemplateCompilerLetElement>['staging'];
    readonly spends: readonly TemplateCompilerSiteSpend[];
    readonly occurrenceOnlyRows: readonly TemplateCompilerOccurrenceOnlyRow[];
    readonly attribute: TemplateCompilerAttributeOccurrence | null;
    readonly reasonKind: TemplateCompilerLetElementStagingReasonKind | null;
    readonly summary: string | null;
  } | null {
    const spends: TemplateCompilerSiteSpend[] = [];
    const occurrenceOnlyRows: TemplateCompilerOccurrenceOnlyRow[] = [];
    const attributes = element.readAttributes();
    const scalars = attributes.map((attribute, ordinal) =>
      this.semantics.captureReachedAttributeScalar(element, attribute, ordinal)
    );
    const relation = this.semantics.elementOwnerRelation(
      element,
      authoredElement,
      new Map(attributes.map((attribute, ordinal) => [attribute, scalars[ordinal]!] as const)),
    );
    const reachAttribute = (ordinal: number): TemplateCompilerLetReachedAttribute | null => {
      const attribute = attributes[ordinal] ?? null;
      if (attribute == null) return null;
      const scalar = scalars[ordinal]!;
      const bundle = this.semantics.singularAttributeBundle(attribute);
      if (bundle == null) {
        const route = this.semantics.originRoute(attribute);
        const row = this.recordOccurrenceOnly(
          attribute,
          route?.routeKind === TemplateCompilerBrowserOriginRouteKind.NonSingular
            ? TemplateCompilerOccurrenceOnlyDisposition.NonSingularBrowserOrigin
            : TemplateCompilerOccurrenceOnlyDisposition.LiveAttributeAssembled,
        );
        if (row == null) {
          this.stop(
            TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
            element,
            attribute,
            null,
            null,
            'Reached live let attribute conflicted with the occurrence accounting ledger.',
          );
          return null;
        }
        occurrenceOnlyRows.push(row);
        const reached = new TemplateCompilerLetReachedAttribute(
          attribute,
          null,
          scalar,
          new HtmlAttributeReference(null, null, scalar.qualifiedName),
          scalar.inputReference?.addressHandle ?? null,
          null,
        );
        return reached;
      }
      const compatible = authoredElement != null && this.semantics.letAttributeIsCompatible(
        element,
        authoredElement,
        bundle,
        attribute,
        scalar,
        ordinal,
        relation,
      );
      const spend = this.bindSpend(
        bundle,
        attribute,
        compatible
          ? TemplateCompilerSiteSpendDisposition.BrowserCompatible
          : TemplateCompilerSiteSpendDisposition.BrowserReloweringRequired,
      );
      if (spend == null) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          element,
          attribute,
          bundle,
          null,
          'Reached let attribute conflicted with the site ledger.',
        );
        return null;
      }
      spends.push(spend);
      const reached = new TemplateCompilerLetReachedAttribute(
        attribute,
        bundle,
        scalar,
        bundle.attribute.toReference(),
        bundle.attribute.valueAddressHandle ?? bundle.attribute.sourceAddressHandle,
        bundle.syntax.targetSourceAddressHandle,
      );
      return reached;
    };
    const result = stageTemplateCompilerLetElement({
      siteKey: `${this.binding.lane.localKey}:live-let:${element.occurrenceKey}`,
      element,
      authoredElement,
      attributeCount: attributes.length,
      reachAttribute,
      compilerReads: this.compilerReads,
      allocations: this.allocations,
    });
    return {
      state: result.state,
      staging: result.staging,
      spends,
      occurrenceOnlyRows,
      attribute: result.reasons[0]?.attribute ?? null,
      reasonKind: result.reasons[0]?.reasonKind ?? null,
      summary: result.reasons[0]?.summary ?? null,
    };
  }

  private visitIgnored(
    node: TemplateCompilerCommentOccurrence | TemplateCompilerDoctypeOccurrence,
    parent: TemplateCompilerParentOccurrence,
    parentOrdinal: number,
    successor: TemplateCompilerNodeOccurrence | null,
  ): void {
    if (node.generation != null && node.generation.role !== TemplateCompilerGeneratedOccurrenceRole.HookComment) {
      const row = this.recordOccurrenceOnly(node, TemplateCompilerOccurrenceOnlyDisposition.GeneratedSiteNeedsLowering);
      if (row != null) {
        this.appendEvent(new TemplateCompilerSiteCursorIgnoredNodeEvent(
          siteCursorConstructionAuthority,
          this.transcriptOrdinal++,
          node,
          parent,
          parentOrdinal,
          successor,
          row,
        ));
      }
      this.stop(
        row == null
          ? TemplateCompilerSiteCursorFrontierKind.AccountingMismatch
          : TemplateCompilerSiteCursorFrontierKind.GeneratedSiteNeedsLowering,
        node,
        null,
        null,
        successor,
        'Compiler-generated comment or doctype requires generated-site accounting.',
      );
      return;
    }
    if (node.generation != null) this.binding.execution.mutationAuthority.assertRegisteredGeneration(node.generation);
    const row = this.recordOccurrenceOnly(
      node,
      node instanceof TemplateCompilerCommentOccurrence
        ? TemplateCompilerOccurrenceOnlyDisposition.IgnoredComment
        : TemplateCompilerOccurrenceOnlyDisposition.IgnoredDoctype,
    );
    if (row == null) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
        node,
        null,
        null,
        successor,
        'Ignored-node accounting conflicted with the site ledger.',
      );
      return;
    }
    this.appendEvent(new TemplateCompilerSiteCursorIgnoredNodeEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      node,
      parent,
      parentOrdinal,
      successor,
      row,
    ));
    if (node instanceof TemplateCompilerCommentOccurrence && node.text === 'au') {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AuthoredCompilerMarkerReserved,
        node,
        null,
        null,
        successor,
        `${node.generation == null ? 'Authored' : 'Hook-created'} <!--au--> collides with the compiler-reserved hydration marker spelling.`,
      );
    }
  }

  private excludeSubtree(
    owner: TemplateCompilerElementOccurrence,
    root: TemplateCompilerFragmentOccurrence | TemplateCompilerNodeOccurrence,
    disposition:
      | TemplateCompilerSiteSpendDisposition.InertTemplateContent
      | TemplateCompilerSiteSpendDisposition.LetContentSuppressed
      | TemplateCompilerSiteSpendDisposition.ProcessContentSuppressed,
    roots: readonly TemplateCompilerNodeOccurrence[],
  ): void {
    const spends: TemplateCompilerSiteSpend[] = [];
    this.appendEvent(new TemplateCompilerSiteCursorSubtreeExclusionEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      owner,
      root,
      disposition,
      spends,
    ));
    const pending = [...roots].reverse();
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (node.generation != null && !isTemplateCompilerHookGeneratedNode(node)) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.GeneratedSiteNeedsLowering,
          node,
          null,
          null,
          null,
          'Excluded subtree contains a generated occurrence without authored bundle authority.',
        );
        break;
      }
      if (node.generation != null) this.binding.execution.mutationAuthority.assertRegisteredGeneration(node.generation);
      if (node instanceof TemplateCompilerTextOccurrence) {
        const originState = this.semantics.originState(node);
        if (
          originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular
          || originState === TemplateCompilerPreWalkBrowserOriginState.CorrespondenceOpen
          || originState === TemplateCompilerPreWalkBrowserOriginState.Unknown
        ) {
          this.stop(
            originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular
              ? TemplateCompilerSiteCursorFrontierKind.NonSingularBrowserOrigin
              : TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
            node,
            null,
            null,
            null,
            'Excluded text has no singular closed authored/browser bundle authority.',
          );
          break;
        }
        const bundle = this.semantics.singularTextBundle(node);
        if (bundle != null && this.preWalk.receiptFor(bundle) == null) {
          const spend = this.excludeSpend(bundle, node, disposition);
          if (spend == null) {
            this.stop(
              TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
              node,
              null,
              bundle,
              null,
              'Excluded text bundle conflicted with the site ledger.',
            );
            break;
          }
          spends.push(spend);
        }
      }
      if (node instanceof TemplateCompilerElementOccurrence) {
        for (const attribute of node.readAttributes()) {
          if (attribute.generation?.role === TemplateCompilerGeneratedOccurrenceRole.HookAttribute) {
            this.binding.execution.mutationAuthority.assertRegisteredGeneration(attribute.generation);
            continue;
          }
          const originState = this.semantics.originState(attribute);
          if (
            attribute.generation != null
            || originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular
            || originState === TemplateCompilerPreWalkBrowserOriginState.CorrespondenceOpen
            || originState === TemplateCompilerPreWalkBrowserOriginState.Unknown
          ) {
            this.stop(
              attribute.generation != null
                ? TemplateCompilerSiteCursorFrontierKind.GeneratedSiteNeedsLowering
                : originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular
                  ? TemplateCompilerSiteCursorFrontierKind.NonSingularBrowserOrigin
                  : TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
              node,
              attribute,
              null,
              null,
              'Excluded attribute has no singular closed authored/browser bundle authority.',
            );
            break;
          }
          const bundle = this.semantics.singularAttributeBundle(attribute);
          if (bundle != null && this.preWalk.receiptFor(bundle) == null) {
            const spend = this.excludeSpend(bundle, attribute, disposition);
            if (spend == null) {
              this.stop(
                TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
                node,
                attribute,
                bundle,
                null,
                'Excluded attribute bundle conflicted with the site ledger.',
              );
              break;
            }
            spends.push(spend);
          }
        }
        if (this.frontier != null) break;
        if (node.templateContent != null) pending.push(node.templateContent);
      }
      for (let index = node.readChildren().length - 1; index >= 0; index--) {
        pending.push(node.readChildren()[index]!);
      }
    }
  }

  private accountProcessContentRemovals(
    result: TemplateCompilerProcessContentResult,
    spends: TemplateCompilerSiteSpend[],
  ): void {
    for (const occurrence of result.removedSiteOccurrences) {
      if (occurrence instanceof TemplateCompilerAttributeOccurrence
        && occurrence.generation?.role === TemplateCompilerGeneratedOccurrenceRole.HookAttribute) {
        this.binding.execution.mutationAuthority.assertRegisteredGeneration(occurrence.generation);
        continue;
      }
      const originState = this.semantics.originState(occurrence);
      const node = occurrence instanceof TemplateCompilerAttributeOccurrence
        ? occurrence.owner
        : occurrence;
      if (
        occurrence.generation != null
        || originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular
        || originState === TemplateCompilerPreWalkBrowserOriginState.CorrespondenceOpen
        || originState === TemplateCompilerPreWalkBrowserOriginState.Unknown
      ) {
        this.stop(
          occurrence.generation != null
            ? TemplateCompilerSiteCursorFrontierKind.GeneratedSiteNeedsLowering
            : originState === TemplateCompilerPreWalkBrowserOriginState.NonSingular
              ? TemplateCompilerSiteCursorFrontierKind.NonSingularBrowserOrigin
              : TemplateCompilerSiteCursorFrontierKind.AuthoredPrecedentMismatch,
          node,
          occurrence instanceof TemplateCompilerAttributeOccurrence ? occurrence : null,
          null,
          null,
          'processContent removed a site without singular closed authored/browser bundle authority.',
        );
        break;
      }
      const bundle = occurrence instanceof TemplateCompilerAttributeOccurrence
        ? this.semantics.singularAttributeBundle(occurrence)
        : this.semantics.singularTextBundle(occurrence);
      if (bundle == null || this.preWalk.receiptFor(bundle) != null) continue;
      const attempt = this.ledger.excludeProcessContentRemoved(bundle, occurrence, result);
      if (attempt instanceof TemplateCompilerSiteSpendConflict) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
          node,
          occurrence instanceof TemplateCompilerAttributeOccurrence ? occurrence : null,
          bundle,
          null,
          'processContent removal bundle conflicted with the site ledger.',
        );
        break;
      }
      spends.push(attempt);
    }
  }

  private validateSurrogate(): void {
    const carrier = this.binding.lane.compilerCarrier;
    const attributes = carrier.readAttributes();
    this.phaseKind = TemplateCompilerSiteCursorPhaseKind.SurrogateValidationStart;
    this.phase(TemplateCompilerSiteCursorPhaseKind.SurrogateValidationStart);
    for (const [ordinal, attribute] of attributes.entries()) {
      const scalar = this.semantics.captureReachedAttributeScalar(
        carrier,
        attribute,
        ordinal,
      );
      const parsed = this.compilerReads.readParsedAttribute(scalar.qualifiedName, scalar.currentValue);
      const parserWasCurrent = parsed.observation.validate().isCurrent;
      const parserClosureWasClosed = parsed.observation.closure.state === TemplateCompilerScopeClosureState.Closed;
      const outcome = decideTemplateCompilerSurrogateValidation(
        scalar.isExact(),
        parserWasCurrent,
        parserClosureWasClosed,
        parsed.value.execution.syntaxKind,
        parsed.value.execution.target,
      );
      this.appendEvent(new TemplateCompilerSiteCursorSurrogateValidationEvent(
        siteCursorConstructionAuthority,
        this.transcriptOrdinal++,
        carrier,
        attribute,
        ordinal,
        scalar,
        parsed,
        parserWasCurrent,
        parserClosureWasClosed,
        outcome,
      ));
      if (outcome === TemplateCompilerSiteCursorSurrogateValidationOutcome.Open) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.SurrogateValidationOpen,
          carrier,
          attribute,
          this.semantics.singularAttributeBundle(attribute),
          null,
          'Surrogate validation parser or scalar authority remains open.',
        );
        return;
      }
      if (outcome === TemplateCompilerSiteCursorSurrogateValidationOutcome.Refused) {
        this.stop(
          TemplateCompilerSiteCursorFrontierKind.InvalidSurrogateAttribute,
          carrier,
          attribute,
          this.semantics.singularAttributeBundle(attribute),
          null,
          `Surrogate attribute '${scalar.qualifiedName}' targets invalid '${parsed.value.execution.target}'.`,
        );
        return;
      }
    }
    this.phaseKind = TemplateCompilerSiteCursorPhaseKind.SurrogateValidationEnd;
    this.phase(TemplateCompilerSiteCursorPhaseKind.SurrogateValidationEnd);
    if (attributes.length > 0) {
      this.stageSurrogate(carrier);
      if (this.frontier != null) return;
    }
    this.phaseKind = TemplateCompilerSiteCursorPhaseKind.SurrogateEnd;
    this.phase(TemplateCompilerSiteCursorPhaseKind.SurrogateEnd);
  }

  private stageSurrogate(carrier: TemplateCompilerElementOccurrence): void {
    const owner = assembleTemplateCompilerLiveAttributeOwner({
      localKey: `${this.binding.lane.localKey}:live-surrogate`,
      execution: this.binding.execution,
      bootstrapClosure: this.binding.bootstrapClosure,
      siteDriver: this.siteDriver,
      compilerReads: this.compilerReads,
      preWalk: this.preWalk,
      element: carrier,
      lookupName: runtimeElementResourceName(carrier.tagName, carrier.namespace),
      allocations: this.allocations,
      elementDefinitionEligible: false,
      staticAttributePolicy: TemplateCompilerStaticAttributePolicy.Transfer,
    });
    const relation = this.semantics.elementOwnerRelation(
      carrier,
      owner.authoredElement,
      new Map(owner.contributions.map((contribution) => [
        contribution.frame.attribute,
        contribution.frame.scalar,
      ] as const)),
    );
    const spends: TemplateCompilerSiteSpend[] = [];
    const occurrenceOnlyRows: TemplateCompilerOccurrenceOnlyRow[] = [];
    let accountingFailure: TemplateCompilerLiveAttributeContribution | null = null;
    for (const contribution of owner.contributions) {
      const frame = contribution.frame;
      const attribute = frame.attribute;
      const bundle = this.semantics.singularAttributeBundle(attribute);
      if (bundle == null) {
        const row = this.recordOccurrenceOnly(
          attribute,
          frame.source.sourceKind === TemplateCompilerLiveAttributeSourceKind.AuthoredNonSingular
            ? TemplateCompilerOccurrenceOnlyDisposition.NonSingularBrowserOrigin
            : TemplateCompilerOccurrenceOnlyDisposition.LiveAttributeAssembled,
        );
        if (row == null) {
          accountingFailure = contribution;
          break;
        }
        occurrenceOnlyRows.push(row);
        continue;
      }
      const compatible = this.semantics.surrogateAttributeIsCompatible(
        carrier,
        owner.authoredElement,
        bundle,
        attribute,
        frame.scalar,
        frame.liveSite,
        relation,
      );
      const spend = this.bindSpend(
        bundle,
        attribute,
        compatible
          ? TemplateCompilerSiteSpendDisposition.BrowserCompatible
          : TemplateCompilerSiteSpendDisposition.BrowserReloweringRequired,
      );
      if (spend == null) {
        accountingFailure = contribution;
        break;
      }
      spends.push(spend);
    }
    const result = stageTemplateCompilerSurrogate(owner);
    this.appendEvent(new TemplateCompilerSiteCursorSurrogateClassificationEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      carrier,
      result,
      spends,
      occurrenceOnlyRows,
      accountingFailure == null,
    ));
    if (accountingFailure != null) {
      this.stop(
        TemplateCompilerSiteCursorFrontierKind.AccountingMismatch,
        carrier,
        accountingFailure.frame.attribute,
        this.semantics.singularAttributeBundle(accountingFailure.frame.attribute),
        null,
        'Reached surrogate attribute conflicted with the site accounting ledger.',
      );
      return;
    }
    if (result.state === TemplateCompilerSurrogateStagingState.Exact) return;
    const reason = result.reasons[0];
    const attribute = reason?.contribution?.frame.attribute ?? null;
    this.stop(
      reason?.reasonKind === TemplateCompilerSurrogateStagingReasonKind.TemplateControllerInvalid
        ? TemplateCompilerSiteCursorFrontierKind.InvalidSurrogateTemplateController
        : result.state === TemplateCompilerSurrogateStagingState.Invalid
          ? TemplateCompilerSiteCursorFrontierKind.SurrogateClassificationInvalid
          : result.state === TemplateCompilerSurrogateStagingState.Pending
            ? TemplateCompilerSiteCursorFrontierKind.SurrogateStructuralMutationPending
            : TemplateCompilerSiteCursorFrontierKind.SurrogateClassificationOpen,
      carrier,
      attribute,
      attribute == null ? null : this.semantics.singularAttributeBundle(attribute),
      null,
      reason?.summary ?? 'Surrogate live classification remained unavailable.',
    );
  }

  private bindSpend(
    bundle: TemplateCompilerNormalizedSiteBundle,
    occurrence: TemplateCompilerAttributeOccurrence | TemplateCompilerTextOccurrence,
    disposition:
      | TemplateCompilerSiteSpendDisposition.BrowserCompatible
      | TemplateCompilerSiteSpendDisposition.BrowserReloweringRequired,
  ): TemplateCompilerSiteSpend | null {
    const result = this.ledger.bind(bundle, occurrence, disposition, this.ledger.nextSiteEventOrdinal);
    return result instanceof TemplateCompilerSiteSpendConflict ? null : result;
  }

  private excludeSpend(
    bundle: TemplateCompilerNormalizedSiteBundle,
    occurrence: TemplateCompilerAttributeOccurrence | TemplateCompilerTextOccurrence,
    disposition:
      | TemplateCompilerSiteSpendDisposition.InertTemplateContent
      | TemplateCompilerSiteSpendDisposition.LetContentSuppressed
      | TemplateCompilerSiteSpendDisposition.ProcessContentSuppressed,
  ): TemplateCompilerSiteSpend | null {
    const result = this.ledger.exclude(bundle, occurrence, disposition);
    return result instanceof TemplateCompilerSiteSpendConflict ? null : result;
  }

  private recordOccurrenceOnly(
    occurrence: TemplateCompilerNodeOccurrence | TemplateCompilerAttributeOccurrence,
    disposition: TemplateCompilerOccurrenceOnlyDisposition,
  ): TemplateCompilerOccurrenceOnlyRow | null {
    const result = this.ledger.recordOccurrenceOnly(
      occurrence,
      disposition,
      this.ledger.nextSiteEventOrdinal,
    );
    return result instanceof TemplateCompilerSiteSpendConflict ? null : result;
  }

  private phase(phaseKind: TemplateCompilerSiteCursorPhaseKind): void {
    this.appendEvent(new TemplateCompilerSiteCursorPhaseEvent(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      phaseKind,
    ));
  }

  private appendEvent(event: TemplateCompilerSiteCursorEvent): void {
    this.taskSession.appendEvent(event);
  }

  private stop(
    frontierKind: TemplateCompilerSiteCursorFrontierKind,
    node: TemplateCompilerNodeOccurrence | null,
    attribute: TemplateCompilerAttributeOccurrence | null,
    bundle: TemplateCompilerNormalizedSiteBundle | null,
    capturedSuccessor: TemplateCompilerNodeOccurrence | null,
    summary: string,
    sourceAddressHandle: AddressHandle | null = null,
    terminalOperation: TemplateCompilerOperation | null = null,
  ): void {
    if (this.frontier != null) return;
    const frontier = new TemplateCompilerSiteCursorFrontier(
      siteCursorConstructionAuthority,
      this.transcriptOrdinal++,
      this.phaseKind,
      frontierKind,
      node,
      attribute,
      bundle,
      capturedSuccessor,
      this.ledger.nextSiteEventOrdinal,
      this.binding.forest.mutationRevision,
      this.binding.execution.sequence.readOperations().length,
      summary,
      sourceAddressHandle
        ?? (attribute == null ? null : this.semantics.originRoute(attribute)?.exactOrigin?.authored.addressHandle)
        ?? (node == null ? null : this.semantics.originRoute(node)?.exactOrigin?.authored.addressHandle)
        ?? null,
      terminalOperation,
    );
    this.frontier = frontier;
    this.appendEvent(frontier);
  }

  private ensureCurrentness(): void {
    const expectedForestMutationRevision = this.siteDriver?.expectedForestMutationRevision
      ?? this.startForestMutationRevision;
    const expectedGlobalOperationCount = this.siteDriver?.expectedGlobalOperationCount
      ?? this.startGlobalOperationCount;
    if (
      this.binding.forest.mutationRevision !== expectedForestMutationRevision
      || this.binding.execution.sequence.readOperations().length !== expectedGlobalOperationCount
    ) {
      const replaced = this.frontier;
      const frontier = new TemplateCompilerSiteCursorFrontier(
        siteCursorConstructionAuthority,
        replaced?.ordinal ?? this.transcriptOrdinal++,
        this.phaseKind,
        TemplateCompilerSiteCursorFrontierKind.CurrentnessLost,
        null,
        null,
        null,
        null,
        this.ledger.nextSiteEventOrdinal,
        this.binding.forest.mutationRevision,
        this.binding.execution.sequence.readOperations().length,
        'Compiler forest or operation frontier diverged from cursor-owned execution currentness.',
      );
      this.frontier = frontier;
      if (replaced == null) this.appendEvent(frontier);
      else this.taskSession.replaceTerminalEvent(replaced, frontier);
    }
  }
}

function liveAttributeOwnersAreCoherent(
  binding: TemplateCompilerSiteInvocationBinding,
  events: readonly TemplateCompilerSiteCursorEvent[],
  owners: readonly TemplateCompilerLiveAttributeOwnerResult[],
): boolean {
  const eventsByContribution = new Map<
    TemplateCompilerLiveAttributeContribution,
    TemplateCompilerSiteCursorAttributeEvent[]
  >();
  for (const event of events) {
    if (!(event instanceof TemplateCompilerSiteCursorAttributeEvent) || event.liveContribution == null) continue;
    const bucket = eventsByContribution.get(event.liveContribution);
    if (bucket == null) eventsByContribution.set(event.liveContribution, [event]);
    else bucket.push(event);
  }
  const seenElements = new Set<TemplateCompilerElementOccurrence>();
  const seenContributions = new Set<TemplateCompilerLiveAttributeContribution>();
  for (const owner of owners) {
    if (
      seenElements.has(owner.element)
      || binding.forest.nodeForOccurrenceKey(owner.element.occurrenceKey) !== owner.element
      || owner.ownerInput.forest !== binding.forest
      || owner.ownerInput.element !== owner.element
      || owner.progression.ownerInput !== owner.ownerInput
      || owner.progression.element !== owner.element
      || owner.instructionStaging.finalOwnerView !== owner.finalOwnerView
      || owner.instructionStaging.state !== instructionStagingStateFor(owner.completion)
      || owner.progression.readSites().length !== owner.contributions.length
    ) return false;
    seenElements.add(owner.element);
    for (const [ordinal, contribution] of owner.contributions.entries()) {
      if (
        seenContributions.has(contribution)
        || contribution.frame.attribute.owner !== owner.element
        || contribution.frame.liveSite !== owner.progression.readSites()[ordinal]
        || eventsByContribution.get(contribution)?.length !== 1
      ) return false;
      seenContributions.add(contribution);
    }
  }
  return seenContributions.size === eventsByContribution.size;
}

function hydrateElementEnvelopesAreCoherent(
  binding: TemplateCompilerSiteInvocationBinding,
  compilerReads: TemplateCompilerReadView,
  events: readonly TemplateCompilerSiteCursorEvent[],
  taskSnapshot: TemplateCompilerSiteCursorTaskSessionSnapshot,
  owners: readonly TemplateCompilerLiveAttributeOwnerResult[],
  envelopes: readonly TemplateCompilerHydrateElementStagingResult[],
): boolean {
  const expectedOwners = owners.filter((owner) =>
    owner.completion === TemplateCompilerLiveAttributeCompletion.Complete
  );
  if (envelopes.length !== expectedOwners.length) return false;
  const elementEvents = events.filter((event): event is TemplateCompilerSiteCursorElementEvent =>
    event instanceof TemplateCompilerSiteCursorElementEvent
  );
  const processEvents = events.filter((event): event is TemplateCompilerSiteCursorProcessContentEvent =>
    event instanceof TemplateCompilerSiteCursorProcessContentEvent
  );
  const seen = new Set<TemplateCompilerElementOccurrence>();
  return envelopes.every((envelope, index) => {
    const owner = expectedOwners[index];
    const elementEvent = elementEvents.find((event) => event.element === envelope.element) ?? null;
    const processEvent = processEvents.find((event) => event.host === envelope.element) ?? null;
    const draft = envelope.draft;
    if (
      owner == null
      || seen.has(envelope.element)
      || !envelope.isModuleConstructed()
      || envelope.owner !== owner
      || owner.element !== envelope.element
      || owner.lookupName !== elementEvent?.lookupName
      || owner.authoredElement !== elementEvent?.authoredElement
      || binding.forest.nodeForOccurrenceKey(envelope.element.occurrenceKey) !== envelope.element
      || elementEvent?.elementRead == null
      || envelope.compilerReads.some((read) => !compilerReads.readAll().includes(read))
      || ((
        envelope.state === TemplateCompilerHydrateElementStagingState.Exact
        || envelope.state === TemplateCompilerHydrateElementStagingState.Pending
      ) && draft == null)
      || ((
        envelope.state === TemplateCompilerHydrateElementStagingState.NotApplicable
        || envelope.state === TemplateCompilerHydrateElementStagingState.Open
      ) && draft != null)
      || (draft != null && (
        !draft.isModuleConstructed()
        || !draft.reachedElement.isModuleConstructed()
        || draft.reachedElement.elementEvent !== elementEvent
        || draft.reachedElement.reachedSelectionEvent.selection.visit.node !== envelope.element
        || draft.reachedElement.reachedSelectionEvent.binding !== taskSnapshot.bindingForEvent(elementEvent)
        || draft.owner !== owner
        || draft.elementRead !== elementEvent.elementRead
        || draft.definition !== elementEvent.elementDefinition
        || draft.resourceLookupName !== elementEvent.lookupName
        || draft.source.authoredElement !== elementEvent.authoredElement
        || owner.compilerReads().some((read) => !envelope.compilerReads.includes(read))
        || draft.processContent.result !== (processEvent?.result ?? null)
      ))
    ) return false;
    seen.add(envelope.element);
    return true;
  });
}

function rootStateIsCoherent(
  binding: TemplateCompilerSiteInvocationBinding,
  events: readonly TemplateCompilerSiteCursorEvent[],
  rootState: TemplateCompilerRootCompilationState,
): boolean {
  if (!rootState.isModuleConstructed() || rootState.rootDefinition !== binding.definition) return false;
  const elementEvents = events.filter((event): event is TemplateCompilerSiteCursorElementEvent =>
    event instanceof TemplateCompilerSiteCursorElementEvent
  );
  const nativeSlotEvents = elementEvents.filter((event) => event.lookupName === 'slot');
  return nativeSlotEvents.length === rootState.nativeSlots.length
    && rootState.nativeSlots.every((slot, index) => {
      const event = nativeSlotEvents[index];
      return event?.element === slot.element
        && event.lookupName === slot.decision.lookupName
        && slot.decision.rootDefinition === binding.definition;
    });
}

function liveAllocationSnapshotIsCoherent(
  events: readonly TemplateCompilerSiteCursorEvent[],
  owners: readonly TemplateCompilerLiveAttributeOwnerResult[],
  snapshot: TemplateCompilerLiveAllocationSnapshot,
): boolean {
  const expectedInstructions = new Map<ProductHandle, TemplateInstruction>();
  const expectedExpressions = new Map<ProductHandle, {
    readonly read: TemplateCompilerReadObservation;
    readonly result: ExpressionParseResult;
    readonly sourceSpan: SourceSpan | null;
  }>();
  const expectedSources = new Map<AddressHandle, TemplateCompilerTextHoleSourceRange>();
  const retainExpression = (
    productHandle: ProductHandle,
    read: TemplateCompilerReadObservation,
    result: ExpressionParseResult,
    sourceSpan: SourceSpan | null,
  ): void => {
    expectedExpressions.set(productHandle, { read, result, sourceSpan });
  };
  const retainCommand = (command: TemplateCompilerLiveAttributeContribution['command']): void => {
    for (const parse of command?.expressionParses ?? []) {
      retainExpression(
        parse.expressionProductHandle,
        parse.compilerRead,
        parse.result,
        parse.sourceSpan,
      );
    }
  };

  const allocationOwners = [
    ...owners,
    ...events.flatMap((event) => event instanceof TemplateCompilerSiteCursorSurrogateClassificationEvent
      ? [event.result.owner]
      : []),
  ];
  for (const owner of allocationOwners) {
    for (const instruction of owner.instructionStaging.instructions) {
      expectedInstructions.set(instruction.productHandle, instruction);
    }
    for (const contribution of owner.contributions) {
      for (const instruction of contribution.instructions) {
        expectedInstructions.set(instruction.productHandle, instruction);
      }
      for (const instruction of contribution.command?.instructions ?? []) {
        expectedInstructions.set(instruction.productHandle, instruction);
      }
      for (const instruction of contribution.multiBinding?.stagedInstructions ?? []) {
        expectedInstructions.set(instruction.productHandle, instruction);
      }
      const valueParse = contribution.valueParse;
      if (valueParse != null) {
        retainExpression(
          valueParse.expressionProductHandle,
          valueParse.read.observation,
          valueParse.read.value,
          null,
        );
      }
      retainCommand(contribution.command);
      for (const segment of contribution.multiBinding?.segments ?? []) {
        const segmentParse = segment.valueParse;
        if (segmentParse != null) {
          retainExpression(
            segmentParse.expressionProductHandle,
            segmentParse.read.observation,
            segmentParse.read.value,
            segmentParse.sourceSpan,
          );
        }
        retainCommand(segment.command);
      }
    }
  }
  for (const event of events) {
    if (event instanceof TemplateCompilerSiteCursorTextEvent) {
      if (event.liveParse != null) {
        retainExpression(event.liveParse.expressionProductHandle, event.liveParse.read.observation,
          event.liveParse.read.value, null);
      }
      const staging = event.instructionStaging;
      if (staging == null) continue;
      for (const instruction of staging.instructions) {
        expectedInstructions.set(instruction.productHandle, instruction);
      }
      for (const source of staging.sources) {
        if (source.sourceAddressHandle != null) expectedSources.set(source.sourceAddressHandle, source);
      }
    } else if (event instanceof TemplateCompilerSiteCursorLetElementEvent) {
      expectedInstructions.set(event.staging.instruction.productHandle, event.staging.instruction);
      for (const binding of event.staging.bindings) {
        expectedInstructions.set(binding.instruction.productHandle, binding.instruction);
        if (
          binding.instruction.expressionProductHandle != null
          && binding.expressionRead != null
          && binding.expressionResult != null
        ) {
          retainExpression(
            binding.instruction.expressionProductHandle,
            binding.expressionRead,
            binding.expressionResult,
            null,
          );
        }
      }
    }
  }

  const boundInstructions = snapshot.instructionAllocations.filter((allocation) => allocation.instruction != null);
  const boundExpressions = snapshot.expressionAllocations.filter((allocation) =>
    allocation.compilerRead != null && allocation.result != null
  );
  const boundSources = snapshot.sourceAllocations.filter((allocation) => allocation.source != null);
  return boundInstructions.length === expectedInstructions.size
    && boundExpressions.length === expectedExpressions.size
    && boundSources.length === expectedSources.size
    && snapshot.productReservations.length === 0
    && snapshot.instructionAllocations.every((allocation) =>
      allocation.instruction == null
        || allocation.instruction === expectedInstructions.get(allocation.productHandle)
    )
    && snapshot.expressionAllocations.every((allocation) => {
      if (allocation.compilerRead == null || allocation.result == null) return true;
      const expected = expectedExpressions.get(allocation.productHandle) ?? null;
      return expected != null
        && allocation.compilerRead === expected.read
        && allocation.result === expected.result
        && sameSourceSpan(allocation.sourceSpan, expected.sourceSpan);
    })
    && snapshot.sourceAllocations.every((allocation) =>
      allocation.source == null
        || allocation.source === expectedSources.get(allocation.addressHandle)
    );
}

function sameSourceSpan(left: SourceSpan | null, right: SourceSpan | null): boolean {
  return left === right || (
    left != null
    && right != null
    && left.start === right.start
    && left.end === right.end
    && left.file?.id === right.file?.id
  );
}

function sameObjects<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function rootOwnedCursorEvent(event: TemplateCompilerSiteCursorEvent): boolean {
  return event instanceof TemplateCompilerSiteCursorPhaseEvent
    || event instanceof TemplateCompilerSiteCursorSurrogateValidationEvent
    || event instanceof TemplateCompilerSiteCursorSurrogateClassificationEvent;
}

function templateControllerTransitionEventBindingIsCoherent(
  tasks: TemplateCompilerSiteCursorTaskSessionSnapshot,
  event: TemplateCompilerSiteCursorTemplateControllerTransitionEvent,
): boolean {
  const binding = tasks.bindingForEvent(event);
  const selection = event.preparation.sourceSelection;
  return binding != null
    && binding.context === event.preparation.sourceContext
    && binding.context === selection.context
    && binding.visit === selection.visit
    && binding.work === selection.work;
}

function instructionStagingStateFor(
  completion: TemplateCompilerLiveAttributeCompletion,
): TemplateCompilerElementInstructionStagingState {
  switch (completion) {
    case TemplateCompilerLiveAttributeCompletion.Complete:
      return TemplateCompilerElementInstructionStagingState.Complete;
    case TemplateCompilerLiveAttributeCompletion.Invalid:
      return TemplateCompilerElementInstructionStagingState.Invalid;
    case TemplateCompilerLiveAttributeCompletion.Open:
      return TemplateCompilerElementInstructionStagingState.Open;
  }
}

function liveAttributeOutcome(
  contribution: TemplateCompilerLiveAttributeContribution,
): TemplateCompilerSiteCursorSiteOutcome {
  switch (contribution.completion) {
    case TemplateCompilerLiveAttributeCompletion.Complete:
      return TemplateCompilerSiteCursorSiteOutcome.Complete;
    case TemplateCompilerLiveAttributeCompletion.Invalid:
      return TemplateCompilerSiteCursorSiteOutcome.Invalid;
    case TemplateCompilerLiveAttributeCompletion.Open:
      return contribution.reason?.reasonKind === TemplateCompilerLiveAttributeOpenReasonKind.SourceAuthorityOpen
        ? TemplateCompilerSiteCursorSiteOutcome.ReloweringRequired
        : TemplateCompilerSiteCursorSiteOutcome.Open;
  }
}

function liveAttributeFrontier(
  contribution: TemplateCompilerLiveAttributeContribution,
): TemplateCompilerSiteCursorFrontierKind {
  if (contribution.reason?.reasonKind === TemplateCompilerLiveAttributeOpenReasonKind.SourceAuthorityOpen) {
    return TemplateCompilerSiteCursorFrontierKind.AtLiveAttributeRelowering;
  }
  switch (contribution.completion) {
    case TemplateCompilerLiveAttributeCompletion.Complete:
      throw new Error('Complete live attribute contribution has no terminal frontier.');
    case TemplateCompilerLiveAttributeCompletion.Invalid:
      return TemplateCompilerSiteCursorFrontierKind.ReachedLiveAttributeInvalid;
    case TemplateCompilerLiveAttributeCompletion.Open:
      return TemplateCompilerSiteCursorFrontierKind.ReachedLiveAttributeOpen;
  }
}

class CursorTextInstructionStagingAuthority implements TemplateCompilerTextInstructionStagingAuthority {
  constructor(private readonly allocations: TemplateCompilerLiveAllocationLedger) {}

  create(
    request: TemplateCompilerTextInstructionAllocationRequest,
    factory: (allocation: TemplateCompilerTextInstructionAllocation) => TextBindingInstruction,
  ): TextBindingInstruction {
    const local = `${request.siteKey}:hole:${request.expressionChainIndex}:text-binding`;
    const retained = this.allocations.allocateInstruction(
      request.siteKey,
      `text-hole:${request.expressionChainIndex}`,
      TemplateInstructionKind.TextBinding,
      request.source.sourceAddressHandle,
      local,
    );
    const instruction = factory(new TemplateCompilerTextInstructionAllocation(
      retained.productHandle,
      retained.identityHandle,
      retained.instructionLocal,
    ));
    this.allocations.bindInstruction(instruction);
    return instruction;
  }
}
