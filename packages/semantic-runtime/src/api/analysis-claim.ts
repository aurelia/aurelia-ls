import type {
  QueryClaimAnswerBoundary,
  QueryClaimAnswerDisposalCollector,
  QueryClaimAnswerDisposalSummary,
  QueryClaimGraph,
  QueryClaimProvisionalAnswerHandle,
  QueryClaimRequestInput,
} from '../inquiry/query-claim-graph.js';
import { isSemanticRuntimeAnalysisCurrentnessError } from '../kernel/analysis-currentness.js';
import type { ComputationGenerationReference } from '../kernel/computation-lifecycle.js';
import type { SemanticRuntimeProjectInputGeneration, SemanticRuntimeProjectInputRead } from '../kernel/project-input.js';
import type { KernelStore } from '../kernel/store.js';
import { SemanticAnswerTransaction } from './analysis-answer-transaction.js';
import {
  SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND,
  requireAnalysisReceipt,
  type SemanticRuntimeAnalysisReceipt,
  type SemanticRuntimeAnalysisReceiptBuilder,
  withSemanticRuntimeAnalysisReceipt,
} from './analysis-receipt.js';
import type { SemanticRuntimeAnswer } from './contracts.js';
import type { SemanticRuntime } from './runtime.js';

export interface AnalysisClaimInputs {
  readonly planningReads?: readonly SemanticRuntimeProjectInputRead[];
  readonly projectInputGenerations?: readonly SemanticRuntimeProjectInputGeneration[];
  /** A query can acquire generations lazily, even on a branch that ultimately throws. */
  readonly readComputationGenerations?: () => readonly ComputationGenerationReference[];
  readonly additionalReads?: () => readonly SemanticRuntimeProjectInputRead[];
  readonly signal?: AbortSignal;
  /** Before a fresh root lease can validate, it must cover every provisional read. */
  readonly requireInputCoverage?: (receipt: SemanticRuntimeAnalysisReceipt) => void;
  readonly shouldReuseRetainedAnswer?: () => boolean;
  readonly disposeAnswerSideEffects?: (transaction: SemanticAnswerTransaction) => QueryClaimAnswerDisposalSummary | null;
}

type KernelPolicy = 'observe-only' | 'dispose-answer-local' | {
  readonly appOwner: object;
  readonly retainNavigableHandles: boolean;
};

interface AnalysisClaim extends AnalysisClaimInputs {
  readonly graph: QueryClaimGraph;
  readonly request: QueryClaimRequestInput;
  readonly kernel: KernelPolicy;
  readonly parent: SemanticAnswerTransaction | null;
}

/** A second failure while recording evidence cannot turn an ordinary fault into a retryable stale answer. */
export function failureWithEvidence(error: unknown, evidenceError: unknown, message: string): unknown {
  return isSemanticRuntimeAnalysisCurrentnessError(error) ? error : new AggregateError([error, evidenceError], message);
}

/**
 * The one synchronous publication protocol for runtime, routed, batch and direct app claims.
 * Each child owns its read set and savepoint; only the outermost call can publish the answers.
 * Kernel lifetime depends on the caller, but cannot change how the proof is sealed or delivered.
 */
export function answerAnalysisClaim<T>(
  runtime: SemanticRuntime,
  inputs: AnalysisClaim,
  materialize: (transaction: SemanticAnswerTransaction, builder: SemanticRuntimeAnalysisReceiptBuilder) => SemanticRuntimeAnswer<T>,
  project?: (answer: SemanticRuntimeAnswer<T>) => SemanticRuntimeAnswer<T>,
): SemanticRuntimeAnswer<T> {
  const { graph, request, kernel, parent } = inputs;
  const transaction = parent ?? new SemanticAnswerTransaction();
  const savepoint = transaction.savepoint();
  const builder = runtime.createAnalysisReceiptBuilder();
  const answerTransaction = transaction.boundaryFor(builder);
  const store = runtime.workspace.store;
  const frame = typeof kernel === 'object' ? new SemanticAppKernelAnswerFrame(store, kernel.appOwner) : null;
  const delivery: { receipt?: SemanticRuntimeAnalysisReceipt } = {};
  const seal = () => runtime.sealAnalysisReceipt(
    builder, inputs.readComputationGenerations?.() ?? [], inputs.additionalReads?.(),
  );
  const boundary: QueryClaimAnswerBoundary = {
    answerTransaction,
    requiredAnswerLeaseKind: SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND,
    // An optimistic first read has to seal its own root proof. Retained
    // answers use a different protocol that does not invoke sealAnswerLease.
    shouldReuseRetainedAnswer: inputs.requireInputCoverage ? () => false : inputs.shouldReuseRetainedAnswer,
    composeRetainedAnswerLease: lease => runtime.composeRetainedAnalysisReceipt(builder, requireAnalysisReceipt(lease)),
    sealAnswerLease: inputs.requireInputCoverage == null ? seal : () => {
      const receipt = seal();
      try {
        inputs.requireInputCoverage!(receipt);
        return receipt;
      } catch (error) {
        receipt.dispose();
        throw error;
      }
    },
    observeAnswerLease: lease => {
      delivery.receipt = transaction.observeReceipt(builder, requireAnalysisReceipt(lease));
    },
    readKernelSnapshot: () => store.readTelemetrySnapshot(),
    readKernelMarker: kernel === 'observe-only' ? undefined : () => store.markLifetime(),
    // Direct app handles must survive for follow-up navigation. A non-handle child may reclaim
    // only its own writes, not arbitrary records created since its enclosing query began.
    disposeKernelSince: kernel === 'dispose-answer-local'
      ? marker => store.disposeSince(marker)
      : frame && typeof kernel === 'object' && !kernel.retainNavigableHandles
        ? () => store.disposeAnswerLocalOwner(frame.owner)
        : undefined,
    disposeAnswerSideEffects: inputs.disposeAnswerSideEffects == null
      ? undefined
      : () => inputs.disposeAnswerSideEffects?.(transaction) ?? null,
  };
  const claim = () => graph.answer(request, () => runtime.materializeAnalysisAnswer(
    transaction, builder, inputs.projectInputGenerations ?? [], () => materialize(transaction, builder),
  ), boundary);
  const label = frame ? 'app' : 'runtime';
  try {
    builder.observeProjectInputReads(inputs.planningReads ?? []);
    if (frame) answerTransaction.enlistProvisionalAnswer(frame);
    const claimed = frame ? store.withAnswerLocalOwner(frame.owner, claim) : claim();
    if (!delivery.receipt) {
      throw new Error(`Semantic ${label} query '${request.queryKind}' returned without an exact analysis receipt.`);
    }
    // Includes cancellation during the final host validation of a retained answer.
    inputs.signal?.throwIfAborted();
    const answer = withSemanticRuntimeAnalysisReceipt(claimed, delivery.receipt, request.queryKind);
    const result = project ? project(answer) : answer;
    if (!parent) transaction.commit();
    return result;
  } catch (error) {
    let failure = error;
    try {
      seal().dispose();
      transaction.tryObserveFailedBuilder(builder);
    } catch (receiptError) {
      failure = failureWithEvidence(
        error, receiptError,
        `Semantic ${label} query '${request.queryKind}' failed and its exact failure-path proof could not be composed.`,
      );
    }
    // A failed commit can already have withdrawn every publication. Root rollback is
    // idempotent; a nested savepoint is meaningful only on a still-admitted parent.
    if (parent) transaction.rollbackTo(savepoint);
    else transaction.rollback();
    throw failure;
  } finally {
    delivery.receipt?.dispose();
  }
}

type SemanticAppKernelAnswerFrameState = 'staged' | 'published' | 'settled' | 'rolled-back';

/** Provisional exact kernel ownership enlisted beside query claims in the same answer transaction. */
class SemanticAppKernelAnswerFrame implements QueryClaimProvisionalAnswerHandle {
  readonly commitGroup = this;
  readonly owner = {};
  private state: SemanticAppKernelAnswerFrameState = 'staged';

  constructor(
    private readonly store: KernelStore,
    private readonly appOwner: object,
  ) {}

  publish(): void {
    if (this.state === 'staged') {
      this.state = 'published';
    }
  }

  rollback(deferDisposal?: QueryClaimAnswerDisposalCollector): void {
    if (this.state === 'rolled-back' || this.state === 'settled') {
      return;
    }
    this.state = 'rolled-back';
    const dispose = (): void => {
      this.store.disposeAnswerLocalOwner(this.owner);
    };
    if (deferDisposal == null) {
      dispose();
    } else {
      deferDisposal(dispose);
    }
  }

  settleCommit(): void {
    if (this.state !== 'published') {
      return;
    }
    this.store.transferAnswerLocalOwner(this.owner, this.appOwner);
    this.state = 'settled';
  }
}
