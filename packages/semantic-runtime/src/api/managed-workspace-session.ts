import type {
  SemanticRuntimeAnalysisBasis,
  SemanticRuntimeAnswer,
  SemanticRuntimeOptions,
  SemanticRuntimeSourceCursorInput,
  SemanticRuntimeSessionAnalysisCacheClearResult,
  SemanticRuntimeSessionAnalysisCacheClearRequest,
  SemanticRuntimeSessionAnalysisCacheOverviewRequest,
  SemanticRuntimeSessionAnalysisCacheOverviewResult,
} from './contracts.js';
import type {
  SemanticRuntimeAnalysisReceipt,
  SemanticRuntimeAnalysisReceiptBuilder,
  SemanticRuntimeAnalysisReceiptValidation,
  SemanticRuntimeAnswerLoan,
} from './analysis-receipt.js';
import {
  semanticRuntimeAnswerLoanFor,
  semanticRuntimeAnalysisReceiptFor,
} from './analysis-receipt.js';
import { SemanticRuntime } from './runtime.js';
import { observeSemanticRuntimePhase } from '../telemetry/phase.js';
import { ManagedSemanticWorkspaceOperationScope, prepareEditorCursor } from './managed-operation-scope.js';
import { presentEditorCursor, type CursorPresentation } from './editor-cursor.js';
import {
  semanticRuntimeOptionsForWorkspaceDescriptor,
  semanticWorkspaceDescriptorForRuntimeOptions,
  type SemanticWorkspaceDescriptor,
} from './workspace-descriptor.js';
import {
  SemanticSourceWorldCurrentnessKind,
  resolveSemanticSourceWorld,
  type ResolvedSemanticSourceWorld,
  type EquivalentSemanticSourceWorldResult,
  type FreshBootRequiredSemanticSourceWorldResult,
  type SemanticSourceWorldCurrentnessResult,
} from '../boot/source-world.js';
import { hasReceiptRead, SemanticRuntimeProjectInputAuthority } from '../kernel/project-input.js';
import {
  isSemanticRuntimeAnalysisCurrentnessError,
  semanticRuntimeAnalysisCurrentnessFailure,
  type SemanticRuntimeAnalysisCurrentnessError,
  type SemanticRuntimeAnalysisCurrentnessFailure,
} from '../kernel/analysis-currentness.js';

/** Runtime options whose store namespace is owned privately by the managed session. */
export type ManagedSemanticWorkspaceSessionOptions = Omit<SemanticRuntimeOptions, 'storeKey'> & {
  /** @internal A live editor may veto repeating prior diagnostic work. Never a source or ownership authority. */
  readonly activeTemplateIdentity?: (absolutePath: string) => object | null;
};

/** Explicit transport-facing runtime answer surface borrowed for one managed operation. */
export type ManagedSemanticWorkspaceRuntimeReadFacade = Pick<
  SemanticRuntime,
  | 'summary'
  | 'projectCandidates'
  | 'authoredSourceOwnership'
  | 'buildProfile'
  | 'frameworkReport'
  | 'routerMigration'
  | 'routerMigrationSites'
  | 'routerMigrationEdit'
  | 'nativeProjectConfigurations'
  | 'projectConfigurationDiagnostics'
  | 'appQueryCatalog'
  | 'appBuilderQueryCatalog'
  | 'answerAppBuilderQuery'
  | 'answerAppQuery'
  | 'answerAppQueries'
  | 'templateCompletions'
  | 'templateCursorInfo'
  | 'templateHover'
  | 'templateDiagnostics'
>;

/** Callback-scoped access to one pinned runtime and composition of every semantic answer used by the result. */
export interface ManagedSemanticWorkspaceOperationContext {
  /** Portable resolved semantic-plan revision pinned for this complete consumer operation. */
  readonly sourceWorldRevision: string;
  /** Exact membership in this operation's admission, not file ownership or an app selection. */
  hasProject(projectKey: string): boolean;
  /** Root for interpreting admitted project-relative paths; not file membership or edit authority. */
  projectRoot(projectKey: string): string | undefined;
  /**
   * Facade calls auto-compose their answer receipts and any still-pending promise is drained before egress.
   * Answer proofs are borrowed only for this callback and revoked at its close; retained envelopes keep portable data.
   */
  readonly runtime: ManagedSemanticWorkspaceRuntimeReadFacade;
  /** Compose an answer obtained outside this facade; do not re-absorb a facade answer. */
  absorb<TValue>(answer: SemanticRuntimeAnswer<TValue>): SemanticRuntimeAnswer<TValue>;
  /** Read exact host text as part of this operation's final analysis receipt. Absolute paths only. */
  readSourceText(fileName: string): string | undefined;
  /** Reuse one retained completed-operation proof when it is still exact for this pinned source world. */
  tryAbsorbReceipt(receipt: ManagedSemanticWorkspaceOperationReceipt): boolean;
}

/** One complete consumer operation, including projection into its transport or presentation result. */
export type ManagedSemanticWorkspaceOperation<TResult> = (
  context: ManagedSemanticWorkspaceOperationContext,
) => TResult | PromiseLike<TResult>;

/** Projection of one shared, source-world-pinned analysis-cache overview. */
export type ManagedSemanticWorkspaceAnalysisCacheOverviewProjector<TResult> = (
  answer: SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheOverviewResult>,
) => TResult | PromiseLike<TResult>;

/** Source-world observation immediately after one exclusive analysis-cache clear. */
export interface ManagedSemanticWorkspaceAnalysisCacheClearOutcome {
  readonly status: 'current' | 'reconciliation-pending';
  readonly clearedSourceWorldRevision: string;
  readonly nextSourceWorldRevision: string;
  readonly currentnessKind: ChangedSemanticSourceWorldResult['kind'] | null;
}

/** Projection of the answer produced by one already-applied, never-replayed exclusive cache clear. */
export type ManagedSemanticWorkspaceAnalysisCacheClearProjector<TResult> = (
  answer: SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheClearResult>,
  outcome: ManagedSemanticWorkspaceAnalysisCacheClearOutcome,
) => TResult | PromiseLike<TResult>;

/** A completed managed operation plus its caller-owned exact proof. */
export interface ManagedSemanticWorkspaceOperationResult<TResult> {
  readonly value: TResult;
  readonly receipt: ManagedSemanticWorkspaceOperationReceipt;
}

const managedSemanticWorkspaceAnalysisReceipts = new WeakMap<
  ManagedSemanticWorkspaceOperationReceipt,
  SemanticRuntimeAnalysisReceipt
>();

/**
 * Opaque process-private proof retained by a consumer cache.
 *
 * Compose via `ManagedSemanticWorkspaceOperationContext.tryAbsorbReceipt` within a new operation. An unchanged
 * result can instead be rechecked by its issuing session for immediate delivery. The capability is not portable.
 */
export class ManagedSemanticWorkspaceOperationReceipt {
  private constructor(readonly analysisBasis: SemanticRuntimeAnalysisBasis) {}

  /** Whether this sealed operation consumed an exact input, including presentation-only mapping reads. */
  observesProjectInput(readKey: string): boolean {
    const reads = managedSemanticWorkspaceAnalysisReceipts.get(this)?.projectInputReads;
    return reads != null && hasReceiptRead(reads, readKey);
  }

  dispose(): void {
    const receipt = managedSemanticWorkspaceAnalysisReceipts.get(this);
    if (receipt == null) {
      return;
    }
    managedSemanticWorkspaceAnalysisReceipts.delete(this);
    receipt.dispose();
  }
}

type ChangedSemanticSourceWorldResult =
  | EquivalentSemanticSourceWorldResult
  | FreshBootRequiredSemanticSourceWorldResult;

interface ManagedSemanticWorkspaceIncarnation {
  readonly runtime: SemanticRuntime;
  sourceWorld: ResolvedSemanticSourceWorld;
  activeOperationCount: number;
  invalidation: ChangedSemanticSourceWorldResult | null;
  // Only a retained cache needs a final clear. A failed clear is terminal, even for an equivalent world.
  cache: 'retained' | 'cleared' | 'poisoned';
  // Writers are serialized: at most the head of the queue can be waiting on these readers.
  resolveDrain: (() => void) | null;
}

type ManagedSemanticWorkspaceOperationAction =
  | 'run'
  | 'analysis-cache-overview'
  | 'clear-analysis-cache'
  | 'dispose';

type ManagedSemanticWorkspaceTransitionKind = 'reconcile' | 'clear-analysis-cache' | 'dispose';

let nextManagedSessionSequence = 0n;

/** Raised when a completed callback no longer describes the source world pinned at its ingress. */
export class ManagedSemanticWorkspaceOperationStaleError extends Error {
  readonly code = 'SEMANTIC_RUNTIME_OPERATION_STALE' as const;
  readonly reason: 'source-world-changed' | 'analysis-basis-changed' | 'analysis-currentness-changed';
  readonly currentnessKind: ChangedSemanticSourceWorldResult['kind'] | null;
  readonly previousSourceWorldRevision: string;
  readonly nextSourceWorldRevision: string;
  readonly analysisBasisRevision: string | null;
  readonly changedReadKeys: readonly string[];
  readonly changedFacets: readonly string[];
  readonly changedSemanticFactKeys: readonly string[];
  readonly analysisCurrentness: SemanticRuntimeAnalysisCurrentnessFailure | null;

  constructor(input: ManagedSemanticWorkspaceOperationStaleErrorInput) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause });
    this.name = 'ManagedSemanticWorkspaceOperationStaleError';
    this.reason = input.reason;
    this.currentnessKind = input.currentnessKind;
    this.previousSourceWorldRevision = input.previousSourceWorldRevision;
    this.nextSourceWorldRevision = input.nextSourceWorldRevision;
    this.analysisBasisRevision = input.analysisBasisRevision;
    this.changedReadKeys = Object.freeze([...input.changedReadKeys]);
    this.changedFacets = Object.freeze([...input.changedFacets]);
    this.changedSemanticFactKeys = Object.freeze([...input.changedSemanticFactKeys]);
    this.analysisCurrentness = input.analysisCurrentness == null
      ? null
      : snapshotAnalysisCurrentnessFailure(input.analysisCurrentness);
  }

}

interface ManagedSemanticWorkspaceOperationStaleErrorInput {
  readonly message: string;
  readonly cause?: unknown;
  readonly reason: ManagedSemanticWorkspaceOperationStaleError['reason'];
  readonly currentnessKind: ManagedSemanticWorkspaceOperationStaleError['currentnessKind'];
  readonly previousSourceWorldRevision: string;
  readonly nextSourceWorldRevision: string;
  readonly analysisBasisRevision: string | null;
  readonly changedReadKeys: readonly string[];
  readonly changedFacets: readonly string[];
  readonly changedSemanticFactKeys: readonly string[];
  readonly analysisCurrentness?: SemanticRuntimeAnalysisCurrentnessFailure | null;
}

/** Raised when an operation is requested after managed workspace disposal has begun. */
export class ManagedSemanticWorkspaceDisposedError extends Error {
  readonly code = 'SEMANTIC_RUNTIME_WORKSPACE_DISPOSED' as const;

  constructor() {
    super('Cannot run a semantic workspace operation after its managed session has begun disposal.');
    this.name = 'ManagedSemanticWorkspaceDisposedError';
  }
}

/** Raised instead of waiting on an operation lease owned by the calling async context itself. */
export class ManagedSemanticWorkspaceReentrantOperationError extends Error {
  readonly code = 'SEMANTIC_RUNTIME_WORKSPACE_REENTRANT_OPERATION' as const;

  constructor(readonly action: ManagedSemanticWorkspaceOperationAction) {
    super(
      `Cannot ${managedOperationActionSummary(action)} `
      + 'from one of its active operation callbacks.',
    );
    this.name = 'ManagedSemanticWorkspaceReentrantOperationError';
  }
}

/**
 * Owns one long-lived semantic workspace across current, equivalent, and fresh source-world observations.
 *
 * The callback is the complete consumer operation, including DTO/presentation mapping. The runtime is borrowed only
 * for that callback: consumers must not retain it or return it as a durable session handle. Facade answer envelopes
 * remain portable after egress, but their process-private proofs do not; `runWithReceipt` is the explicit bounded proof
 * transfer. A changed source world at egress rejects the operation instead of replaying consumer code with a replacement
 * runtime.
 */
export class ManagedSemanticWorkspaceSession {
  // A diagnostic cache can outlive an equivalent-plan rebind. Its portable
  // revision is not sufficient to recover the exact issuing source world.
  private readonly deliveryWorlds = new WeakMap<ManagedSemanticWorkspaceOperationReceipt, WeakRef<ResolvedSemanticSourceWorld>>();
  private checkingDelivery = false;
  private readonly activeTemplateIdentity: ManagedSemanticWorkspaceSessionOptions['activeTemplateIdentity'];
  private readonly descriptor: SemanticWorkspaceDescriptor;
  private readonly inputs: ReturnType<typeof SemanticRuntimeProjectInputAuthority.forManagedSession>;
  private readonly sessionSequence = allocateManagedSessionSequence();
  private nextIncarnationSequence = 0n;
  private activeIncarnation: ManagedSemanticWorkspaceIncarnation | null = null;
  private transitionTail: Promise<void> = Promise.resolve();
  private queuedTransitionCount = 0;
  private reconciliation: Promise<void> | null = null;
  private disposal: Promise<void> | null = null;
  private isClosing = false;

  constructor(options: ManagedSemanticWorkspaceSessionOptions) {
    if ((options as SemanticRuntimeOptions).storeKey !== undefined) {
      throw new Error('Managed semantic workspace sessions own their private store namespace; do not supply storeKey.');
    }
    this.activeTemplateIdentity = options.activeTemplateIdentity;
    this.descriptor = semanticWorkspaceDescriptorForRuntimeOptions(options);
    this.inputs = SemanticRuntimeProjectInputAuthority.forManagedSession(options.projectInputAuthority);
  }

  /** A value-only change can affect an authored file or a dependency consumed by the retained workspace. */
  mayDependOnFileContent(fileName: string): boolean {
    const runtime = this.idleRuntime();
    if (runtime == null) return true;
    // A broad event drops the generation tables, but the pinned plan can still consume an exact input
    // (for example an external tsconfig base) before the next answer acquires a new project generation.
    const key = this.inputs.authority.fileContentReadKey(fileName);
    return this.inputs.hasCapturedRead(key) || hasReceiptRead(runtime.workspace.sourceWorld.receipt.reads, key)
      || runtime.workspace.projects.some(project => project.sourceOwnership.admissionForHostPath(fileName) != null);
  }

  /**
   * Run one operation against a pinned runtime and validate its source-world basis before releasing the result.
   * Consumer callbacks are invoked at most once.
   */
  async run<TResult>(operation: ManagedSemanticWorkspaceOperation<TResult>): Promise<TResult> {
    this.assertNotReentrant('run');
    if (typeof operation !== 'function') {
      throw new TypeError('Managed semantic workspace operation must be a function.');
    }
    const completed = await this.runManagedOperation(
      'run',
      true,
      (_runtime, context) => operation(context),
    );
    try {
      return completed.value;
    } finally {
      completed.receipt.dispose();
    }
  }

  /**
   * Run one complete consumer operation and transfer its exact validated proof to the caller.
   * The caller must dispose the receipt when its bounded cache entry is replaced or retired.
   */
  runWithReceipt<TResult>(
    operation: ManagedSemanticWorkspaceOperation<TResult>,
  ): Promise<ManagedSemanticWorkspaceOperationResult<TResult>> {
    this.assertNotReentrant('run');
    if (typeof operation !== 'function') {
      return Promise.reject(new TypeError('Managed semantic workspace operation must be a function.'));
    }
    return this.runManagedOperation(
      'run',
      true,
      (_runtime, context) => operation(context),
    );
  }

  /**
   * Recheck an unchanged, already mapped answer for immediate synchronous
   * delivery. No new reader, boot, reconciliation, or transfer of ownership.
   * False means take the ordinary path. True is not authority for another
   * turn or for applying an edit. The cache owner still disposes the receipt.
   */
  isCurrentForDelivery(receipt: ManagedSemanticWorkspaceOperationReceipt): boolean {
    if (this.checkingDelivery) return false;
    const incarnation = this.admittedIncarnation();
    const world = this.deliveryWorlds.get(receipt)?.deref();
    const analysis = managedSemanticWorkspaceAnalysisReceipts.get(receipt);
    if (!world || incarnation?.sourceWorld !== world || !analysis?.isRuntimeIncarnationCurrent()) return false;
    const { authority } = this.inputs;
    const sequence = authority.currentEventSequence;
    this.checkingDelivery = true;
    try {
      this.assertNotReentrant('run');
      const current = observeSemanticRuntimePhase('operation-validation', () => {
        let worldCurrent = false;
        const validation = analysis.validate(() => { worldCurrent = world.receipt.validate().isCurrent; });
        return validation.isCurrent && worldCurrent;
      });
      // Both host reads and completion observers can reenter the session.
      return current && analysis.isRuntimeIncarnationCurrent()
        && this.admittedIncarnation() === incarnation && incarnation.sourceWorld === world
        && authority.currentEventSequence === sequence;
    } catch {
      return false;
    } finally {
      this.checkingDelivery = false;
    }
  }

  /** Inspect analysis-cache retention through an ordinary shared managed read and project before source-world egress. */
  async analysisCacheOverview<TResult>(
    request: SemanticRuntimeSessionAnalysisCacheOverviewRequest,
    project: ManagedSemanticWorkspaceAnalysisCacheOverviewProjector<TResult>,
  ): Promise<TResult> {
    this.assertNotReentrant('analysis-cache-overview');
    if (typeof project !== 'function') {
      throw new TypeError('Managed semantic workspace analysis-cache overview projector must be a function.');
    }
    const submitted = { ...request };
    const completed = await this.runManagedOperation(
      'analysis-cache-overview',
      false,
      (runtime) => project(runtime.sessionAnalysisCacheOverview(submitted)),
    );
    try {
      return completed.value;
    } finally {
      completed.receipt.dispose();
    }
  }

  /**
   * Read the already-published incarnation without acquiring, reconciling, or booting a source world.
   *
   * This deliberately weaker detached view is for bounded crash/support inspection. A null result means there is no
   * safely published incumbent right now. The projector must remain synchronous and must not retain the runtime answer.
   */
  tryAnalysisCacheOverview<TResult>(
    request: SemanticRuntimeSessionAnalysisCacheOverviewRequest,
    project: (answer: SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheOverviewResult>) => TResult,
  ): TResult | null {
    this.assertNotReentrant('analysis-cache-overview');
    if (typeof project !== 'function') {
      throw new TypeError('Managed semantic workspace analysis-cache overview projector must be a function.');
    }
    const runtime = this.idleRuntime();
    return runtime == null ? null : project(runtime.sessionAnalysisCacheOverview(request));
  }

  /** @internal Bounded hosts call this synchronously after their last reader exits.
   * Never revoke a borrowed generation or interfere with a queued transition. */
  trimIdleAppEpochs(limit: number): void {
    this.idleRuntime()?.trimIdleAppEpochs(limit);
  }

  /** One admission predicate, sampled again after any reentrant host callbacks. Queued writers close it
   * immediately; a failed clear cannot reopen it even when the final writer fails. */
  private admittedIncarnation(): ManagedSemanticWorkspaceIncarnation | null {
    const current = this.activeIncarnation;
    return !this.isClosing && this.queuedTransitionCount === 0 && current != null
      && current.invalidation == null && current.cache !== 'poisoned' ? current : null;
  }

  private idleRuntime(): SemanticRuntime | null {
    const current = this.admittedIncarnation();
    return current?.activeOperationCount === 0 ? current.runtime : null;
  }

  /**
   * @internal Terminal projection for the built-in cursor presenters only.
   * No managed callback or query may consume the provisional cursor. Both
   * adapters must be synchronous and effect-free: an unissued presentation
   * can be discarded. Only the combined receipt authorizes a result.
   */
  [presentEditorCursor]<T>(
    kind: CursorPresentation['kind'],
    file: string,
    locate: (text: string) => SemanticRuntimeSourceCursorInput,
    present: (cursor: CursorPresentation) => T,
    assertCurrent: () => void,
    includeRelated = false,
  ): { readonly value: T } | undefined {
    const incarnation = this.admittedIncarnation();
    if (!incarnation || incarnation.activeOperationCount || this.checkingDelivery
      || incarnation.cache !== 'retained' || !this.activeTemplateIdentity) return;
    this.assertNotReentrant('run');
    const { runtime, sourceWorld } = incarnation;
    const scope = new ManagedSemanticWorkspaceOperationScope(this, runtime.workspace.store);
    this.checkingDelivery = true;
    incarnation.activeOperationCount++;
    try {
      return scope.runImmediate(() => {
        const identity = this.activeTemplateIdentity!(file);
        if (!identity) return;
        const sequence = this.inputs.authority.currentEventSequence;
        const candidate = runtime[prepareEditorCursor](kind, file, locate, runtime.createAnalysisReceiptBuilder(), includeRelated);
        if (!candidate) return;
        const { receipt } = candidate;
        try {
          assertCurrent();
          const value = present(candidate.cursor);
          if (isPromiseLike(value)) throw new TypeError('An immediate cursor projection cannot suspend.');
          assertCurrent();
          observeSemanticRuntimePhase('operation-validation', () => this.validateOperationEgress(incarnation, receipt));
          // A completion observer may invalidate the otherwise successful proof.
          assertCurrent();
          if (this.activeTemplateIdentity!(file) !== identity || incarnation.sourceWorld !== sourceWorld
            || this.admittedIncarnation() !== incarnation || !receipt.isRuntimeIncarnationCurrent()
            || sequence !== this.inputs.authority.currentEventSequence) return;
          if (value !== undefined && !candidate.accept()) return;
          return { value };
        } finally {
          receipt.dispose();
        }
      });
    } finally {
      scope.close();
      this.checkingDelivery = false;
      this.releaseIncarnation(incarnation);
    }
  }

  /**
   * Stop admission, drain every shared reader, clear the FIFO-selected incumbent exactly once, and project the result.
   * A topology change observed while draining queues reconciliation but never stale-rejects or replays the applied clear.
   */
  clearAnalysisCache<TResult>(
    request: SemanticRuntimeSessionAnalysisCacheClearRequest,
    project: ManagedSemanticWorkspaceAnalysisCacheClearProjector<TResult>,
  ): Promise<TResult> {
    this.assertNotReentrant('clear-analysis-cache');
    if (typeof project !== 'function') {
      throw new TypeError('Managed semantic workspace analysis-cache clear projector must be a function.');
    }
    return this.enqueueTransition(
      'clear-analysis-cache',
      () => this.clearSelectedIncarnation(request, project),
    );
  }

  /** Stop admitting operations, cancel queued work, drain active work, and retire the remaining session cache. */
  dispose(): Promise<void> {
    this.assertNotReentrant('dispose');
    if (this.disposal != null) {
      return this.disposal;
    }
    this.isClosing = true;
    const disposal = this.enqueueTransition(
      'dispose',
      () => this.retireIncumbent(),
    );
    this.disposal = disposal;
    return disposal;
  }

  private async runManagedOperation<TResult>(
    action: 'run' | 'analysis-cache-overview',
    mayPopulateAnalysisCache: boolean,
    operation: (
      runtime: SemanticRuntime,
      context: ManagedSemanticWorkspaceOperationContext,
    ) => TResult | PromiseLike<TResult>,
  ): Promise<ManagedSemanticWorkspaceOperationResult<TResult>> {
    this.assertNotReentrant(action);
    const incarnation = await this.acquireIncarnation(mayPopulateAnalysisCache);
    // The reader is already pinned. Setup failures must let a queued writer drain too.
    try {
      const receiptBuilder = incarnation.runtime.createAnalysisReceiptBuilder();
      const operationScope = new ManagedSemanticWorkspaceOperationScope(this, incarnation.runtime.workspace.store, () => {
        const stale = this.observeIncarnationCurrentness(incarnation);
        if (stale != null) throw sourceWorldStaleError(stale);
      });
      const context = new ManagedSemanticWorkspaceOperationContextScope(
        incarnation.runtime,
        receiptBuilder,
        incarnation.sourceWorld.sourceWorldRevision,
        operationScope,
      );
      let result!: TResult;
      try {
        try {
          let callbackFailure: unknown;
          let callbackFailed = false;
          try {
            result = await operationScope.run(() => operation(incarnation.runtime, context));
          } catch (error) {
            callbackFailed = true;
            callbackFailure = error;
          }
          context.close();
          const runtimeCallOutcome = await context.settleRuntimeCalls();
          if (callbackFailed) {
            rethrowConsumerFailure(callbackFailure);
          }
          if (!runtimeCallOutcome.succeeded) {
            rethrowConsumerFailure(runtimeCallOutcome.error);
          }
        } finally {
          operationScope.close();
        }
      } catch (error) {
        context.close();
        let staleSourceWorld: ChangedSemanticSourceWorldResult | null = null;
        try {
          staleSourceWorld = this.observeIncarnationCurrentness(incarnation);
        } catch {
          throw error;
        }
        if (staleSourceWorld != null) {
          throw sourceWorldStaleError(staleSourceWorld, error);
        }
        if (isSemanticRuntimeAnalysisCurrentnessError(error)) {
          throw analysisCurrentnessStaleError(incarnation, error);
        }
        throw error;
      }
      const { authority } = this.inputs;
      const { receipt: analysisReceipt, validatedAt } = observeSemanticRuntimePhase('operation-validation', () => {
        if (incarnation.invalidation != null) throw sourceWorldStaleError(incarnation.invalidation);
        const receipt = receiptBuilder.seal();
        this.validateOperationEgress(incarnation, receipt);
        return { receipt, validatedAt: authority.currentEventSequence };
      });
      // A synchronous completion observer may itself publish an input change.
      // Recheck the sealed proof in that case, never re-run the consumer or
      // call the observer again. Ordinary delivery pays no second sweep.
      if (authority.currentEventSequence !== validatedAt) {
        this.validateOperationEgress(incarnation, analysisReceipt);
      }
      const receipt = managedSemanticWorkspaceOperationReceipt(analysisReceipt);
      this.deliveryWorlds.set(receipt, new WeakRef(incarnation.sourceWorld));
      return Object.freeze({ value: result, receipt });
    } finally {
      this.releaseIncarnation(incarnation);
    }
  }

  private async acquireIncarnation(
    mayPopulateAnalysisCache: boolean,
  ): Promise<ManagedSemanticWorkspaceIncarnation> {
    for (;;) {
      this.assertOpen();
      const incarnation = this.admittedIncarnation();
      if (incarnation != null && this.observeIncarnationCurrentness(incarnation) == null
        && this.admittedIncarnation() === incarnation) {
        incarnation.activeOperationCount += 1;
        if (mayPopulateAnalysisCache) incarnation.cache = 'retained';
        return incarnation;
      }
      if (this.reconciliation != null) {
        await this.reconciliation;
        continue;
      }
      if (this.queuedTransitionCount > 0) {
        await this.transitionTail;
        continue;
      }
      await this.startReconciliation();
    }
  }

  private validateOperationEgress(
    incarnation: ManagedSemanticWorkspaceIncarnation,
    receipt: SemanticRuntimeAnalysisReceipt,
  ): void {
    try {
      const validation = receipt.validate(() => {
        const staleSourceWorld = this.observeIncarnationCurrentness(incarnation);
        if (staleSourceWorld != null) throw sourceWorldStaleError(staleSourceWorld);
      });
      if (!validation.isCurrent) throw analysisBasisStaleError(receipt, validation);
    } catch (error) {
      receipt.dispose();
      throw error;
    }
  }

  private startReconciliation(candidate?: ResolvedSemanticSourceWorld): Promise<void> {
    if (this.reconciliation != null) {
      return this.reconciliation;
    }
    const reconciliation = this.enqueueTransition(
      'reconcile',
      () => this.reconcileSourceWorld(candidate),
    );
    this.reconciliation = reconciliation;
    const release = () => {
      if (this.reconciliation === reconciliation) this.reconciliation = null;
    };
    void reconciliation.then(release, release);
    return reconciliation;
  }

  private async reconcileSourceWorld(initialCandidate?: ResolvedSemanticSourceWorld): Promise<void> {
    const incumbent = this.activeIncarnation;
    if (this.isClosing) {
      return;
    }

    let candidate = await stabilizeSourceWorld(
      initialCandidate ?? (incumbent == null
        ? this.resolveSourceWorld()
        : changedSourceWorld(incumbent.sourceWorld.resolveCurrent())),
      () => this.isClosing,
    );
    if (candidate == null) {
      return;
    }

    for (;;) {
      if (this.isClosing) {
        return;
      }
      if (
        incumbent != null
        && incumbent.cache !== 'poisoned'
        && candidate.sourceWorldRevision === incumbent.sourceWorld.sourceWorldRevision
      ) {
        incumbent.runtime.rebindEquivalentSourceWorld(candidate);
        incumbent.sourceWorld = candidate;
        incumbent.invalidation = null;
        return;
      }

      const runtime = await SemanticRuntime.openResolvedSourceWorld(candidate, this.allocateStoreKey(), this.activeTemplateIdentity);
      // The unpublished runtime is ours until the handoff. Final validation
      // and equivalent-world rebinding can both fail after construction.
      try {
        let world = candidate;
        while (!this.isClosing) {
          const currentness = world.resolveCurrent();
          if (currentness.kind === SemanticSourceWorldCurrentnessKind.Current) {
            const replacement = createIncarnation(runtime, world);
            this.retireIncumbent();
            this.activeIncarnation = replacement;
            return;
          }
          const next = await stabilizeSourceWorld(currentness.sourceWorld, () => this.isClosing);
          if (next == null) break;
          if (next.sourceWorldRevision !== world.sourceWorldRevision) {
            candidate = next;
            break;
          }
          runtime.rebindEquivalentSourceWorld(next);
          world = next;
        }
      } catch (error) {
        try {
          retireRuntime(runtime);
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Failed to publish and retire a replacement semantic runtime.');
        }
        throw error;
      }
      retireRuntime(runtime);
    }
  }

  private resolveSourceWorld(): ResolvedSemanticSourceWorld {
    // Initial workspace discovery precedes the first compiler phase and
    // can itself occupy the Worker synchronously on a large workspace.
    return observeSemanticRuntimePhase('workspace-discovery', () => resolveSemanticSourceWorld(
      semanticRuntimeOptionsForWorkspaceDescriptor(this.descriptor, {
        projectInputAuthority: this.inputs.authority,
      }),
    ));
  }

  private allocateStoreKey(): string {
    this.nextIncarnationSequence += 1n;
    return `semantic-runtime-managed:${this.sessionSequence.toString(36)}:incarnation:${this.nextIncarnationSequence.toString(36)}`;
  }

  private enqueueTransition<TResult>(
    kind: ManagedSemanticWorkspaceTransitionKind,
    transition: () => TResult | PromiseLike<TResult>,
  ): Promise<TResult> {
    this.queuedTransitionCount += 1;
    const predecessor = this.transitionTail;
    const result = predecessor.then(async () => {
      if (kind !== 'dispose') {
        this.assertOpen();
      }
      const incumbent = this.activeIncarnation;
      if (incumbent != null) {
        await waitForIncarnationDrain(incumbent);
      }
      if (kind !== 'dispose') {
        this.assertOpen();
      }
      return transition();
    });
    const settled = result.finally(() => {
      this.queuedTransitionCount -= 1;
      if (this.queuedTransitionCount < 0) {
        throw new Error(`Managed semantic workspace transition '${kind}' settled more than once.`);
      }
      // Pull-only hosts can lose or rename a project without an explicit event. Keep only the selected
      // admission after readers drain, including on an unsuccessful boot, failed retirement or disposal.
      if (this.queuedTransitionCount === 0) this.inputs.retain(this.activeIncarnation?.sourceWorld ?? null);
    });
    this.transitionTail = settled.then(
      () => undefined,
      () => undefined,
    );
    return settled;
  }

  private async clearSelectedIncarnation<TResult>(
    request: SemanticRuntimeSessionAnalysisCacheClearRequest,
    project: ManagedSemanticWorkspaceAnalysisCacheClearProjector<TResult>,
  ): Promise<TResult> {
    if (this.activeIncarnation == null || this.activeIncarnation.cache === 'poisoned') {
      // A prior partially failed clear terminally poisoned its incumbent. Recover inside this writer so a clear that
      // was already queued ahead of the recovery transition cannot touch that incarnation a second time.
      await this.reconcileSourceWorld();
    }
    this.assertOpen();
    const incarnation = this.activeIncarnation;
    if (incarnation == null) {
      throw new Error('Managed semantic workspace clear completed boot without an active runtime incarnation.');
    }
    let answer: SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheClearResult>;
    try {
      // Process-owned retention is controlled once through the process authority, never once per workspace session.
      answer = incarnation.runtime.sessionAnalysisCacheClear(request);
      incarnation.cache = 'cleared';
    } catch (error) {
      // Raw clear advances the runtime lifetime before its first mutation. Once it throws, the incarnation has an
      // unknown partial cache state and must never reopen or be cleared a second time during retirement.
      incarnation.cache = 'poisoned';
      void this.startReconciliation();
      throw error;
    }

    const currentnessAfterClear = this.observeIncarnationCurrentness(incarnation);
    const outcome = analysisCacheClearOutcome(incarnation, currentnessAfterClear);
    const operationScope = new ManagedSemanticWorkspaceOperationScope(this);
    try {
      return await operationScope.run(() => project(answer, outcome));
    } finally {
      operationScope.close();
      this.observeIncarnationCurrentness(incarnation);
    }
  }

  private observeIncarnationCurrentness(
    incarnation: ManagedSemanticWorkspaceIncarnation,
  ): ChangedSemanticSourceWorldResult | null {
    if (incarnation.invalidation != null) {
      return incarnation.invalidation;
    }
    const currentness = incarnation.sourceWorld.resolveCurrent();
    // A nested host callback can already have invalidated this reader. The first observation wins.
    if (incarnation.invalidation != null) return incarnation.invalidation;
    if (currentness.kind === SemanticSourceWorldCurrentnessKind.Current) {
      return null;
    }
    incarnation.invalidation = currentness;
    if (!this.isClosing && incarnation === this.activeIncarnation) {
      void this.startReconciliation(currentness.sourceWorld);
    }
    return currentness;
  }

  private releaseIncarnation(incarnation: ManagedSemanticWorkspaceIncarnation): void {
    incarnation.activeOperationCount -= 1;
    if (incarnation.activeOperationCount < 0) {
      throw new Error('Managed semantic workspace operation lease was released more than once.');
    }
    if (incarnation.activeOperationCount === 0 && incarnation.resolveDrain != null) {
      const resolveDrain = incarnation.resolveDrain;
      incarnation.resolveDrain = null;
      resolveDrain();
    }
  }

  private retireIncumbent(): void {
    const incumbent = this.activeIncarnation;
    if (incumbent == null) return;
    // Unpublish before fallible cleanup. A partially cleared runtime cannot be re-entered or retired twice.
    this.activeIncarnation = null;
    retireRuntime(incumbent.runtime, incumbent.cache);
  }

  private assertOpen(): void {
    if (this.isClosing) {
      throw new ManagedSemanticWorkspaceDisposedError();
    }
  }

  private assertNotReentrant(action: ManagedSemanticWorkspaceOperationAction): void {
    for (
      let scope = ManagedSemanticWorkspaceOperationScope.current();
      scope != null;
      scope = scope.parent
    ) {
      if (scope.active && scope.session === this) {
        throw new ManagedSemanticWorkspaceReentrantOperationError(action);
      }
    }
  }
}

class ManagedSemanticWorkspaceOperationContextScope implements ManagedSemanticWorkspaceOperationContext {
  private isOpen = true;
  private readonly pendingRuntimeCalls = new Set<ManagedPendingRuntimeCall>();
  private readonly autoObservedReceipts = new WeakSet<SemanticRuntimeAnalysisReceipt>();
  private readonly borrowedLoans = new Set<SemanticRuntimeAnswerLoan>();
  readonly runtime: ManagedSemanticWorkspaceRuntimeReadFacade;
  readonly hasProject: (projectKey: string) => boolean;
  readonly projectRoot: (projectKey: string) => string | undefined;

  constructor(
    runtime: SemanticRuntime,
    private readonly receiptBuilder: SemanticRuntimeAnalysisReceiptBuilder,
    readonly sourceWorldRevision: string,
    private readonly operationScope: ManagedSemanticWorkspaceOperationScope,
  ) {
    const projects = runtime.workspace.projects;
    this.projectRoot = projectKey => {
      this.requireOpen('check project membership');
      return projects.find(project => project.projectKey === projectKey)?.rootDir;
    };
    this.hasProject = projectKey => this.projectRoot(projectKey) != null;
    this.runtime = managedSemanticWorkspaceRuntimeReadFacade(
      runtime,
      operationScope,
      (action) => this.requireOpen(action),
      (result) => this.observeRuntimeCallResult(result),
    );
  }

  readonly absorb = <TValue>(answer: SemanticRuntimeAnswer<TValue>): SemanticRuntimeAnswer<TValue> => {
    this.requireOpen('absorb a semantic answer');
    const receipt = semanticRuntimeAnalysisReceiptFor(answer);
    if (receipt == null) {
      throw new Error('Cannot absorb a semantic answer that does not carry an exact semantic-runtime analysis receipt.');
    }
    if (this.autoObservedReceipts.has(receipt)) {
      throw new Error(
        'Cannot explicitly absorb an answer returned by the managed runtime facade; facade answers are auto-composed.',
      );
    }
    this.receiptBuilder.observeReceipt(receipt);
    this.operationScope.composedEarlierAnswer();
    return answer;
  };

  readonly readSourceText = (fileName: string): string | undefined => {
    this.requireOpen('read source text');
    return this.receiptBuilder.readSourceText(fileName);
  };

  readonly tryAbsorbReceipt = (receipt: ManagedSemanticWorkspaceOperationReceipt): boolean => {
    this.requireOpen('absorb a retained operation receipt');
    const analysisReceipt = managedSemanticWorkspaceAnalysisReceipts.get(receipt);
    if (analysisReceipt == null || !this.receiptBuilder.tryObserveReceipt(analysisReceipt)) return false;
    this.operationScope.composedEarlierAnswer();
    return true;
  };

  close(): void {
    if (!this.isOpen) {
      return;
    }
    this.isOpen = false;
    for (const loan of this.borrowedLoans) loan.revoke();
    this.borrowedLoans.clear();
  }

  async settleRuntimeCalls(): Promise<ManagedRuntimeCallOutcome> {
    let result: ManagedRuntimeCallOutcome = { succeeded: true };
    const pendingAtCallbackCompletion = [...this.pendingRuntimeCalls].map((call) => call.outcome);
    for (const outcome of await Promise.all(pendingAtCallbackCompletion)) {
      if (!outcome.succeeded && result.succeeded) {
        result = outcome;
      }
    }
    return result;
  }

  private observeRuntimeCallResult(result: unknown): unknown {
    if (!isPromiseLike(result)) {
      this.observeRuntimeAnswer(result);
      return result;
    }
    const observed = Promise.resolve(result).then((value: unknown) => {
      this.observeRuntimeAnswer(value);
      return value;
    });
    const pending: ManagedPendingRuntimeCall = {
      outcome: Promise.resolve({ succeeded: true }),
    };
    pending.outcome = observed.then(
      (): ManagedRuntimeCallOutcome => {
        this.pendingRuntimeCalls.delete(pending);
        return { succeeded: true };
      },
      (error: unknown): ManagedRuntimeCallOutcome => {
        this.pendingRuntimeCalls.delete(pending);
        return { succeeded: false, error };
      },
    );
    this.pendingRuntimeCalls.add(pending);
    return observed;
  }

  private observeRuntimeAnswer(value: unknown): void {
    const loan = semanticRuntimeAnswerLoanFor(value);
    if (loan == null || this.autoObservedReceipts.has(loan.receipt)) return;
    try {
      // The aggregate already proves all nested answers. Track its issued
      // children for duplicate absorption, but compose only the root proof.
      loan.visitReceipts(receipt => this.autoObservedReceipts.add(receipt));
      this.receiptBuilder.observeReceipt(loan.receipt);
    } finally {
      if (this.isOpen) this.borrowedLoans.add(loan);
      else loan.revoke();
    }
  }

  private requireOpen(action: string): void {
    if (!this.isOpen) {
      throw new Error(`Cannot ${action} after its managed workspace operation has closed.`);
    }
  }
}

type ManagedRuntimeCallOutcome =
  | { readonly succeeded: true }
  | { readonly succeeded: false; readonly error: unknown };

interface ManagedPendingRuntimeCall {
  outcome: Promise<ManagedRuntimeCallOutcome>;
}

function managedSemanticWorkspaceOperationReceipt(
  analysisReceipt: SemanticRuntimeAnalysisReceipt,
): ManagedSemanticWorkspaceOperationReceipt {
  const receipt = Object.create(ManagedSemanticWorkspaceOperationReceipt.prototype) as
    ManagedSemanticWorkspaceOperationReceipt;
  Object.defineProperty(receipt, 'analysisBasis', {
    value: analysisReceipt.basis,
    enumerable: true,
    configurable: false,
    writable: false,
  });
  managedSemanticWorkspaceAnalysisReceipts.set(receipt, analysisReceipt);
  return Object.freeze(receipt);
}

function sourceWorldStaleError(
  currentness: ChangedSemanticSourceWorldResult,
  cause?: unknown,
): ManagedSemanticWorkspaceOperationStaleError {
  return new ManagedSemanticWorkspaceOperationStaleError({
    message:
      `Semantic workspace operation became stale while it was running: source world changed from `
      + `'${currentness.previousSourceWorld.sourceWorldRevision}' to `
      + `'${currentness.sourceWorld.sourceWorldRevision}' (${currentness.kind}).`,
    ...(cause === undefined ? {} : { cause }),
    reason: 'source-world-changed',
    currentnessKind: currentness.kind,
    previousSourceWorldRevision: currentness.previousSourceWorld.sourceWorldRevision,
    nextSourceWorldRevision: currentness.sourceWorld.sourceWorldRevision,
    analysisBasisRevision: null,
    changedReadKeys: currentness.receiptValidation.changedReadKeys,
    changedFacets: currentness.receiptValidation.changedFacets,
    changedSemanticFactKeys: [],
  });
}

function analysisBasisStaleError(
  receipt: SemanticRuntimeAnalysisReceipt,
  validation: SemanticRuntimeAnalysisReceiptValidation,
): ManagedSemanticWorkspaceOperationStaleError {
  return new ManagedSemanticWorkspaceOperationStaleError({
    message:
      `Semantic workspace operation became stale while it was running: exact analysis basis `
      + `'${receipt.basis.revision}' is no longer current.`,
    reason: 'analysis-basis-changed',
    currentnessKind: null,
    previousSourceWorldRevision: receipt.basis.sourceWorldRevision,
    nextSourceWorldRevision: receipt.basis.sourceWorldRevision,
    analysisBasisRevision: receipt.basis.revision,
    changedReadKeys: validation.changedReadKeys,
    changedFacets: validation.changedFacets,
    changedSemanticFactKeys: validation.changedSemanticFactKeys,
  });
}

function analysisCurrentnessStaleError(
  incarnation: ManagedSemanticWorkspaceIncarnation,
  cause: SemanticRuntimeAnalysisCurrentnessError,
): ManagedSemanticWorkspaceOperationStaleError {
  const currentness = semanticRuntimeAnalysisCurrentnessFailure(cause);
  const sourceWorldRevision = incarnation.sourceWorld.sourceWorldRevision;
  return new ManagedSemanticWorkspaceOperationStaleError({
    message:
      `Semantic workspace operation became stale while it was running: internal analysis currentness changed `
      + `(${currentness.reason}).`,
    cause,
    reason: 'analysis-currentness-changed',
    currentnessKind: null,
    previousSourceWorldRevision: sourceWorldRevision,
    nextSourceWorldRevision: sourceWorldRevision,
    analysisBasisRevision: null,
    changedReadKeys: currentness.changedReadKeys,
    changedFacets: currentness.changedFacets,
    changedSemanticFactKeys: currentness.changedSemanticFactKeys,
    analysisCurrentness: currentness,
  });
}

function snapshotAnalysisCurrentnessFailure(
  currentness: SemanticRuntimeAnalysisCurrentnessFailure,
): SemanticRuntimeAnalysisCurrentnessFailure {
  return Object.freeze({
    code: currentness.code,
    reason: currentness.reason,
    message: currentness.message,
    answerLeaseKind: currentness.answerLeaseKind,
    invalidGenerationKeys: normalizedManagedCurrentnessFacts(currentness.invalidGenerationKeys),
    changedReadKeys: normalizedManagedCurrentnessFacts(currentness.changedReadKeys),
    changedFacets: normalizedManagedCurrentnessFacts(currentness.changedFacets),
    changedSemanticFactKeys: normalizedManagedCurrentnessFacts(currentness.changedSemanticFactKeys),
  });
}

function normalizedManagedCurrentnessFacts(facts: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(facts)].sort((left, right) => left.localeCompare(right)));
}

function allocateManagedSessionSequence(): bigint {
  nextManagedSessionSequence += 1n;
  return nextManagedSessionSequence;
}

function createIncarnation(
  runtime: SemanticRuntime,
  sourceWorld: ResolvedSemanticSourceWorld,
): ManagedSemanticWorkspaceIncarnation {
  return {
    runtime,
    sourceWorld,
    activeOperationCount: 0,
    invalidation: null,
    cache: 'retained',
    resolveDrain: null,
  };
}

function waitForIncarnationDrain(incarnation: ManagedSemanticWorkspaceIncarnation): Promise<void> {
  if (incarnation.activeOperationCount === 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    incarnation.resolveDrain = resolve;
  });
}

async function stabilizeSourceWorld(
  initial: ResolvedSemanticSourceWorld,
  shouldStop: () => boolean,
): Promise<ResolvedSemanticSourceWorld | null> {
  let candidate = initial;
  for (;;) {
    if (shouldStop()) {
      return null;
    }
    const currentness = candidate.resolveCurrent();
    if (currentness.kind === SemanticSourceWorldCurrentnessKind.Current) {
      return candidate;
    }
    candidate = currentness.sourceWorld;
    await yieldToSourceWorldChanges();
  }
}

function changedSourceWorld(currentness: SemanticSourceWorldCurrentnessResult): ResolvedSemanticSourceWorld {
  return currentness.sourceWorld;
}

function yieldToSourceWorldChanges(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function retireRuntime(runtime: SemanticRuntime, cache: ManagedSemanticWorkspaceIncarnation['cache'] = 'retained'): void {
  runtime.retireWorkspaceIncarnation();
  if (cache === 'retained') runtime.sessionAnalysisCacheClear();
}

function analysisCacheClearOutcome(
  incarnation: ManagedSemanticWorkspaceIncarnation,
  currentness: ChangedSemanticSourceWorldResult | null,
): ManagedSemanticWorkspaceAnalysisCacheClearOutcome {
  return Object.freeze({
    status: currentness == null ? 'current' : 'reconciliation-pending',
    clearedSourceWorldRevision: incarnation.sourceWorld.sourceWorldRevision,
    nextSourceWorldRevision:
      currentness?.sourceWorld.sourceWorldRevision ?? incarnation.sourceWorld.sourceWorldRevision,
    currentnessKind: currentness?.kind ?? null,
  });
}

const MANAGED_RUNTIME_READ_PROPERTIES = [
  'summary',
  'projectCandidates',
  'authoredSourceOwnership',
  'buildProfile',
  'frameworkReport',
  'routerMigration',
  'routerMigrationSites',
  'routerMigrationEdit',
  'nativeProjectConfigurations',
  'projectConfigurationDiagnostics',
  'appQueryCatalog',
  'appBuilderQueryCatalog',
  'answerAppBuilderQuery',
  'answerAppQuery',
  'answerAppQueries',
  'templateCompletions',
  'templateCursorInfo',
  'templateHover',
  'templateDiagnostics',
] as const satisfies readonly (keyof ManagedSemanticWorkspaceRuntimeReadFacade)[];

const managedRuntimeReadPropertySet = new Set<PropertyKey>(MANAGED_RUNTIME_READ_PROPERTIES);

function managedSemanticWorkspaceRuntimeReadFacade(
  runtime: SemanticRuntime,
  operationScope: ManagedSemanticWorkspaceOperationScope,
  requireOpen: (action: string) => void,
  observeResult: (result: unknown) => unknown,
): ManagedSemanticWorkspaceRuntimeReadFacade {
  const target = Object.create(null) as Record<PropertyKey, unknown>;
  for (const property of MANAGED_RUNTIME_READ_PROPERTIES) {
    const method = Reflect.get(runtime, property, runtime) as (...args: unknown[]) => unknown;
    Object.defineProperty(target, property, {
      value: (...args: unknown[]): unknown => {
        requireOpen(`call runtime method '${property}'`);
        const invoke = () => Reflect.apply(method, runtime, args);
        // The editor's boot-only ownership prelude has no app inputs or
        // app generation. Its own receipt remains in the operation proof.
        return observeResult(property === 'authoredSourceOwnership' ? invoke()
          : operationScope.invokeRead(property === 'answerAppQuery' || property === 'templateHover' ? args[0] : undefined, invoke));
      },
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
  Object.freeze(target);
  return new Proxy(target, {
    get(facade, property) {
      requireOpen('use its runtime facade');
      if (!managedRuntimeReadPropertySet.has(property)) {
        throw new Error(
          `Semantic runtime property '${String(property)}' is not available through a managed operation read facade.`,
        );
      }
      return Reflect.get(facade, property, facade);
    },
    set() {
      requireOpen('mutate its runtime facade');
      throw new Error('Managed semantic workspace runtime read facades are read-only.');
    },
    defineProperty() {
      requireOpen('define a property on its runtime facade');
      throw new Error('Managed semantic workspace runtime read facades are read-only.');
    },
    deleteProperty() {
      requireOpen('delete a property from its runtime facade');
      throw new Error('Managed semantic workspace runtime read facades are read-only.');
    },
    has(facade, property) {
      requireOpen('inspect its runtime facade');
      return managedRuntimeReadPropertySet.has(property) && Reflect.has(facade, property);
    },
    ownKeys(facade) {
      requireOpen('enumerate its runtime facade');
      return Reflect.ownKeys(facade);
    },
    getOwnPropertyDescriptor(facade, property) {
      requireOpen('inspect its runtime facade properties');
      return Reflect.getOwnPropertyDescriptor(facade, property);
    },
    getPrototypeOf() {
      requireOpen('inspect its runtime facade prototype');
      return null;
    },
  }) as ManagedSemanticWorkspaceRuntimeReadFacade;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' && value != null) || typeof value === 'function'
  ) && typeof Reflect.get(value, 'then') === 'function';
}

function rethrowConsumerFailure(error: unknown): never {
  // Consumer callbacks and facade promises are ordinary JavaScript boundaries; preserve even non-Error throws exactly.
  throw error;
}

function managedOperationActionSummary(action: ManagedSemanticWorkspaceOperationAction): string {
  switch (action) {
    case 'run':
      return 'start a nested operation';
    case 'analysis-cache-overview':
      return 'start a nested analysis-cache overview';
    case 'clear-analysis-cache':
      return 'clear the analysis cache';
    case 'dispose':
      return 'dispose the managed workspace';
  }
}
