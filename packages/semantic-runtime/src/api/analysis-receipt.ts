import path from 'node:path';

import type { ResolvedSemanticSourceWorld } from '../boot/source-world.js';
import {
  type ComputationGenerationReference,
  type ComputationLifecycleRegistry,
  type ComputationRead,
} from '../kernel/computation-lifecycle.js';
import {
  orderedReceiptReads,
  SemanticRuntimeProjectInputRead,
  SemanticRuntimeProjectInputReadKind,
  type SemanticRuntimeProjectInputAuthority,
} from '../kernel/project-input.js';
import {
  GenerationCurrentnessClock,
  type GenerationCurrentnessWitness,
} from '../kernel/generation-authority.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../kernel/analysis-currentness.js';
import { sourceTextContentRevision } from '../kernel/source-text-revision.js';
import type { QueryClaimAnswerLease } from '../inquiry/query-claim-graph.js';
import {
  SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
  SEMANTIC_RUNTIME_API_VERSION,
  SemanticAppQueryKind,
  type SemanticRuntimeAnalysisBasis,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeAppQueryBatchResult,
} from './contracts.js';

export const SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND = 'semantic-runtime-analysis-receipt/1' as const;

// Only this receipt's own negative validation may retire an unissued
// proposal. A nested call or host callback can throw the same error class.
const inputFailures = new WeakMap<SemanticRuntimeAnalysisReceipt, SemanticRuntimeAnalysisCurrentnessError>();

// A retained report can be offered again after failing direct delivery.
// Remember one place to look, never a validation result. The receipt already
// owns this read. Its forks have independent lifetimes and no such hint.
const rejectedText = new WeakMap<SemanticRuntimeAnalysisReceipt, SemanticRuntimeProjectInputRead>();

function stillContradicted(receipt: SemanticRuntimeAnalysisReceipt, authority: SemanticRuntimeProjectInputAuthority): boolean {
  const read = rejectedText.get(receipt);
  if (!read) return false;
  rejectedText.delete(receipt);
  const sequence = authority.currentEventSequence;
  if (!read.validateObservedValue().isCurrent) return true;
  // The text may have reverted. Even then a reentrant input change during
  // this extra sample must not escape the normal validation fence.
  return sequence !== authority.currentEventSequence
    && receipt.projectInputReads.some(other => authority.mayHaveChanged(other.descriptor, sequence));
}

export function rejectedInputProof(
  receipt: SemanticRuntimeAnalysisReceipt,
  error: unknown,
): error is SemanticRuntimeAnalysisCurrentnessError {
  return error != null && inputFailures.get(receipt) === error;
}

/** Opaque graph leases also need to be genuine runtime receipts before we can compose their reads. */
export function requireAnalysisReceipt(lease: QueryClaimAnswerLease): SemanticRuntimeAnalysisReceipt {
  if (!(lease instanceof SemanticRuntimeAnalysisReceipt)) {
    throw new Error(`Semantic answer lease '${lease.kind}' is not a semantic-runtime analysis receipt.`);
  }
  return lease;
}

const PORTABLE_SEMANTIC_FACT_DOMAINS = new Set([
  'project-compiler-options-environment',
  'static-project-evaluation-profile',
]);

export interface SemanticRuntimeAnalysisReceiptValidation {
  readonly isCurrent: boolean;
  readonly runtimeIncarnationCurrent: boolean;
  readonly changedReadKeys: readonly string[];
  readonly changedFacets: readonly string[];
  readonly changedSemanticFactKeys: readonly string[];
}

interface SemanticRuntimeAnalysisSourceWorldStamp {
  readonly semanticWorkspaceKey: string;
  readonly sourceWorldRevision: string;
}

/**
 * Process-private answer-lifetime authority for one SemanticRuntime instance.
 *
 * Advancing invalidates detached answers after a global cache clear without changing portable semantic identity.
 * Closing additionally prevents the retired runtime from minting new answer receipts. Equivalent source-world rebinds
 * deliberately retain this authority because their portable semantic plan is unchanged.
 */
export class SemanticRuntimeAnalysisLifetimeAuthority {
  private readonly currentness = new GenerationCurrentnessClock();
  private closed = false;

  capture(): GenerationCurrentnessWitness {
    if (this.closed) {
      throw new SemanticRuntimeAnalysisCurrentnessError({
        message: 'Cannot capture an analysis receipt from a retired semantic-runtime incarnation.',
        reason: 'analysis-lifetime-changed',
        invalidGenerationKeys: ['semantic-runtime-analysis-lifetime'],
      });
    }
    return this.currentness.capture('semantic-runtime-analysis-lifetime');
  }

  advance(): void {
    if (!this.closed) {
      this.currentness.advance();
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.currentness.advance();
  }
}

/**
 * Detached executable proof for one semantic answer.
 *
 * It retains exact host-read callbacks and small immutable environment reads, never an app emission, computation
 * state, kernel handle graph, request epoch, or consumer object. Query-claim graphs own and dispose their instance;
 * answer envelopes and enclosing operations receive independent forks.
 */
export class SemanticRuntimeAnalysisReceipt implements QueryClaimAnswerLease {
  readonly kind = SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND;
  private disposed = false;

  private constructor(
    private readonly projectInputAuthority: SemanticRuntimeProjectInputAuthority,
    private readonly lifetimeAuthority: SemanticRuntimeAnalysisLifetimeAuthority,
    private readonly lifetimeWitness: GenerationCurrentnessWitness,
    readonly projectInputReads: readonly SemanticRuntimeProjectInputRead[],
    readonly semanticFactReads: readonly ComputationRead[],
    readonly basis: SemanticRuntimeAnalysisBasis,
  ) {}

  /** Take ownership of the builder's newly sorted arrays. Seal and hash the
   * evidence once; forks own separate leases, not separate copies of the world. */
  static seal(
    sourceWorld: SemanticRuntimeAnalysisSourceWorldStamp,
    projectInputAuthority: SemanticRuntimeProjectInputAuthority,
    lifetimeAuthority: SemanticRuntimeAnalysisLifetimeAuthority,
    lifetimeWitness: GenerationCurrentnessWitness,
    projectInputReads: SemanticRuntimeProjectInputRead[],
    semanticFactReads: ComputationRead[],
  ): SemanticRuntimeAnalysisReceipt {
    for (const read of projectInputReads) {
      if (!read.belongsTo(projectInputAuthority)) {
        throw new Error('Semantic analysis receipt contains a read from another project-input authority.');
      }
    }
    return new SemanticRuntimeAnalysisReceipt(
      projectInputAuthority, lifetimeAuthority, lifetimeWitness,
      Object.freeze(projectInputReads), Object.freeze(semanticFactReads),
      semanticRuntimeAnalysisBasis(sourceWorld, projectInputReads, semanticFactReads),
    );
  }

  /** Managed egress checks its pinned source world after the exact reads, inside the same event/lifetime fence. */
  validate(validateSourceWorld?: () => void): SemanticRuntimeAnalysisReceiptValidation {
    if (this.disposed) {
      return Object.freeze({
        isCurrent: false,
        runtimeIncarnationCurrent: false,
        changedReadKeys: Object.freeze([]),
        changedFacets: Object.freeze([]),
        changedSemanticFactKeys: Object.freeze([]),
      });
    }
    const runtimeIncarnationCurrentBeforeReads = this.lifetimeWitness.isCurrent();
    if (!runtimeIncarnationCurrentBeforeReads) {
      return Object.freeze({
        isCurrent: false,
        runtimeIncarnationCurrent: false,
        changedReadKeys: Object.freeze([]),
        changedFacets: Object.freeze([]),
        changedSemanticFactKeys: Object.freeze([]),
      });
    }
    const projectInputEventSequence = this.projectInputAuthority.currentEventSequence;
    const changedReadKeys = new Set<string>();
    const changedFacets = new Set<string>();
    const changedSemanticFactKeys: string[] = [];
    SemanticRuntimeProjectInputRead.validateOrdered(this.projectInputReads, (read, facets) => {
      if (validateSourceWorld && read.kind === SemanticRuntimeProjectInputReadKind.FileContent) {
        rejectedText.set(this, read);
      }
      changedReadKeys.add(read.readKey);
      for (const facet of facets) changedFacets.add(facet);
    });
    for (const read of this.semanticFactReads) {
      const validation = read.validate();
      if (!validation.isCurrent) {
        changedSemanticFactKeys.push(semanticFactKey(read));
        for (const facet of validation.changedFacets) changedFacets.add(facet);
      }
    }
    validateSourceWorld?.();
    if (this.projectInputAuthority.currentEventSequence !== projectInputEventSequence) {
      for (const read of this.projectInputReads) {
        if (this.projectInputAuthority.mayHaveChanged(read.descriptor, projectInputEventSequence)) {
          changedReadKeys.add(read.readKey);
          changedFacets.add(read.kind);
        }
      }
    }
    // Validation callbacks are allowed to re-enter the runtime. A cache clear or retirement during one of those
    // callbacks must invalidate this receipt even when every individual input still reports its observed value.
    const runtimeIncarnationCurrent = !this.disposed && this.lifetimeWitness.isCurrent();
    return Object.freeze({
      isCurrent: runtimeIncarnationCurrent
        && changedReadKeys.size === 0
        && changedSemanticFactKeys.length === 0,
      runtimeIncarnationCurrent,
      changedReadKeys: Object.freeze([...changedReadKeys].sort()),
      changedFacets: Object.freeze([...changedFacets].sort()),
      changedSemanticFactKeys: Object.freeze(changedSemanticFactKeys.sort()),
    });
  }

  isCurrent(): boolean {
    return this.validate().isCurrent;
  }

  /** Preserve the exact invalidated inputs when the query-claim graph validates this opaque lease. */
  assertCurrent(): void {
    const validation = this.validate();
    if (validation.isCurrent) {
      return;
    }
    const runtimeIncarnationChanged = !validation.runtimeIncarnationCurrent;
    const failure = new SemanticRuntimeAnalysisCurrentnessError({
      message: runtimeIncarnationChanged
        ? `Query answer lease '${this.kind}' belongs to a semantic-runtime incarnation that is no longer current.`
        : `Query answer lease '${this.kind}' has analysis inputs that are no longer current.`,
      reason: runtimeIncarnationChanged
        ? 'analysis-lifetime-changed'
        : 'query-answer-lease-changed',
      answerLeaseKind: this.kind,
      invalidGenerationKeys: runtimeIncarnationChanged
        ? ['semantic-runtime-analysis-lifetime']
        : [],
      changedReadKeys: validation.changedReadKeys,
      changedFacets: validation.changedFacets,
      changedSemanticFactKeys: validation.changedSemanticFactKeys,
    });
    if (!runtimeIncarnationChanged && validation.changedReadKeys.length) inputFailures.set(this, failure);
    throw failure;
  }

  /** Independent proof for an answer envelope or enclosing operation; ownership never aliases the graph lease. */
  fork(): SemanticRuntimeAnalysisReceipt {
    if (this.disposed) {
      throw new Error('Cannot fork a disposed semantic-runtime analysis receipt.');
    }
    return new SemanticRuntimeAnalysisReceipt(
      this.projectInputAuthority,
      this.lifetimeAuthority,
      this.lifetimeWitness,
      this.projectInputReads,
      this.semanticFactReads,
      this.basis,
    );
  }

  belongsTo(lifetimeAuthority: SemanticRuntimeAnalysisLifetimeAuthority): boolean {
    return this.lifetimeAuthority === lifetimeAuthority;
  }

  isRuntimeIncarnationCurrent(): boolean {
    return !this.disposed && this.lifetimeWitness.isCurrent();
  }

  dispose(): void {
    this.disposed = true;
  }
}

/** Mutable, answer-local composition boundary. Conflicting exact revisions fail instead of producing a mixed basis. */
export class SemanticRuntimeAnalysisReceiptBuilder {
  private readonly projectInputReadsByKey = new Map<string, SemanticRuntimeProjectInputRead>();
  private readonly semanticFactReadsByKey = new Map<string, ComputationRead>();
  private readonly sourceWorld: SemanticRuntimeAnalysisSourceWorldStamp;
  private readonly projectInputAuthority: SemanticRuntimeProjectInputAuthority;
  private readonly lifetimeWitness: GenerationCurrentnessWitness;
  private mutationOrdinal = 0;

  constructor(
    sourceWorld: ResolvedSemanticSourceWorld,
    private readonly lifetimeAuthority: SemanticRuntimeAnalysisLifetimeAuthority,
  ) {
    this.sourceWorld = Object.freeze({
      semanticWorkspaceKey: sourceWorld.semanticWorkspaceKey,
      sourceWorldRevision: sourceWorld.sourceWorldRevision,
    });
    this.projectInputAuthority = sourceWorld.projectInputAuthority;
    this.lifetimeWitness = lifetimeAuthority.capture();
  }

  observeProjectInputReads(reads: readonly SemanticRuntimeProjectInputRead[]): void {
    this.mergeProjectInputReads(reads, false);
  }

  private mergeProjectInputReads(reads: readonly SemanticRuntimeProjectInputRead[], fromCommittedGeneration: boolean): void {
    for (const read of reads) {
      if (!read.belongsTo(this.projectInputAuthority)) {
        throw new Error('Cannot compose a semantic answer from another project-input authority.');
      }
      const existing = this.projectInputReadsByKey.get(read.readKey);
      if (existing != null && existing.observedRevision !== read.observedRevision) {
        throw new SemanticRuntimeAnalysisCurrentnessError({
          message: `Semantic answer basis contains conflicting revisions for '${read.readKey}': `
            + `${existing.observedRevision} and ${read.observedRevision}.`,
          reason: 'answer-proof-changed',
          changedReadKeys: [read.readKey],
        });
      }
      // An unchanged checker may predate the current HTML inputs. Its sealed
      // history must not displace a live, exactly equivalent observation
      // borrowed by this proposal. Keep ordinary receipt composition unchanged.
      if (!fromCommittedGeneration || existing == null || existing === read || !existing.canReplaceSupersededObservation(read)) {
        this.projectInputReadsByKey.set(read.readKey, read);
      }
      this.mutationOrdinal += 1;
    }
  }

  /**
   * Read source text as part of the final consumer operation without widening a project or source-world generation.
   * An absorbed answer's exact FileContent read wins, ensuring source-span mapping uses the same immutable text that
   * produced the semantic answer. Otherwise one operation-local read is captured and memoized by its canonical key.
   */
  readSourceText(fileName: string): string | undefined {
    if (!path.isAbsolute(fileName)) {
      throw new Error(`Managed semantic workspace source-text reads require an absolute host path: '${fileName}'.`);
    }
    const readKey = this.projectInputAuthority.fileContentReadKey(fileName);
    let read = this.projectInputReadsByKey.get(readKey);
    if (read == null) {
      read = this.projectInputAuthority.captureExactFileContentRead(fileName);
      this.observeProjectInputReads([read]);
    }
    if (read.kind !== SemanticRuntimeProjectInputReadKind.FileContent) {
      throw new Error(`Project-input read key '${readKey}' does not identify source text.`);
    }
    const value = read.value;
    if (value !== undefined && typeof value !== 'string') {
      throw new Error(`Project-input source-text read '${readKey}' produced a non-text value.`);
    }
    return value;
  }

  observeCommittedGeneration(
    lifecycle: ComputationLifecycleRegistry,
    generation: ComputationGenerationReference,
  ): void {
    const reads = lifecycle.readCommittedGenerationReadClosure(
      generation,
      isPortableSemanticAnalysisRead,
    );
    this.mergeProjectInputReads(
      reads.filter((read): read is SemanticRuntimeProjectInputRead =>
        read instanceof SemanticRuntimeProjectInputRead),
      true,
    );
    this.observeSemanticFactReads(
      reads.filter((read) => !(read instanceof SemanticRuntimeProjectInputRead)),
    );
  }

  observeReceipt(receipt: SemanticRuntimeAnalysisReceipt): void {
    if (!receipt.belongsTo(this.lifetimeAuthority)) {
      throw new Error('Cannot compose a semantic answer receipt from another runtime incarnation.');
    }
    if (!receipt.isRuntimeIncarnationCurrent()) {
      throw new SemanticRuntimeAnalysisCurrentnessError({
        message: 'Cannot compose a semantic answer receipt whose runtime incarnation is no longer current.',
        reason: 'analysis-lifetime-changed',
        invalidGenerationKeys: ['semantic-runtime-analysis-lifetime'],
      });
    }
    if (
      receipt.basis.semanticWorkspaceKey !== this.sourceWorld.semanticWorkspaceKey
      || receipt.basis.sourceWorldRevision !== this.sourceWorld.sourceWorldRevision
    ) {
      throw new Error(
        `Cannot compose semantic answer basis '${receipt.basis.revision}' from another resolved source world.`,
      );
    }
    this.observeProjectInputReads(receipt.projectInputReads);
    this.observeSemanticFactReads(receipt.semanticFactReads);
  }

  /** Compose another in-flight builder without validating or transferring ownership of either proof. */
  observeBuilder(builder: SemanticRuntimeAnalysisReceiptBuilder): void {
    if (
      builder.lifetimeAuthority !== this.lifetimeAuthority
      || builder.projectInputAuthority !== this.projectInputAuthority
      || builder.sourceWorld.semanticWorkspaceKey !== this.sourceWorld.semanticWorkspaceKey
      || builder.sourceWorld.sourceWorldRevision !== this.sourceWorld.sourceWorldRevision
    ) {
      throw new Error('Cannot compose semantic answer reads from another runtime or resolved source world.');
    }
    this.observeProjectInputReads([...builder.projectInputReadsByKey.values()]);
    this.observeSemanticFactReads([...builder.semanticFactReadsByKey.values()]);
  }

  /** Assert that this aggregate builder contains every exact key/revision carried by a delegated child proof. */
  assertSubsumesReceipt(receipt: SemanticRuntimeAnalysisReceipt): void {
    if (
      !receipt.belongsTo(this.lifetimeAuthority)
      || receipt.basis.semanticWorkspaceKey !== this.sourceWorld.semanticWorkspaceKey
      || receipt.basis.sourceWorldRevision !== this.sourceWorld.sourceWorldRevision
    ) {
      throw new Error('Cannot compare semantic answer basis from another runtime or resolved source world.');
    }
    for (const read of receipt.projectInputReads) {
      const aggregate = this.projectInputReadsByKey.get(read.readKey);
      if (aggregate?.observedRevision !== read.observedRevision) {
        throw new Error(
          `Aggregate semantic answer proof does not subsume project-input read '${read.readKey}' `
          + `at revision '${read.observedRevision}'.`,
        );
      }
    }
    for (const read of receipt.semanticFactReads) {
      const key = semanticFactKey(read);
      const aggregate = this.semanticFactReadsByKey.get(key);
      if (aggregate?.observedRevision !== read.observedRevision) {
        throw new Error(
          `Aggregate semantic answer proof does not subsume semantic fact '${key}' `
          + `at revision '${read.observedRevision}'.`,
        );
      }
    }
  }

  /** Monotonic mutation stamp used to keep a validated root proof closed through transaction publication. */
  readMutationOrdinal(): number {
    return this.mutationOrdinal;
  }

  /**
   * Compose a retained operation proof only when it is still exact for this pinned runtime and source world.
   * Stale or unrelated capabilities are ordinary cache misses; conflicting current reads remain invariant failures.
   */
  tryObserveReceipt(receipt: SemanticRuntimeAnalysisReceipt): boolean {
    if (
      !receipt.belongsTo(this.lifetimeAuthority)
      || !receipt.isRuntimeIncarnationCurrent()
      || receipt.basis.semanticWorkspaceKey !== this.sourceWorld.semanticWorkspaceKey
      || receipt.basis.sourceWorldRevision !== this.sourceWorld.sourceWorldRevision
      || SemanticRuntimeProjectInputRead.changedNotifiedText(receipt.projectInputReads)
      || stillContradicted(receipt, this.projectInputAuthority)
      || !receipt.validate().isCurrent
    ) {
      return false;
    }
    this.observeProjectInputReads(receipt.projectInputReads);
    this.observeSemanticFactReads(receipt.semanticFactReads);
    return true;
  }

  seal(): SemanticRuntimeAnalysisReceipt {
    return SemanticRuntimeAnalysisReceipt.seal(
      this.sourceWorld,
      this.projectInputAuthority,
      this.lifetimeAuthority,
      this.lifetimeWitness,
      orderedReceiptReads(this.projectInputReadsByKey.values()),
      [...this.semanticFactReadsByKey.values()].sort((left, right) =>
        semanticFactKey(left).localeCompare(semanticFactKey(right))),
    );
  }

  private observeSemanticFactReads(reads: readonly ComputationRead[]): void {
    for (const read of reads) {
      if (!PORTABLE_SEMANTIC_FACT_DOMAINS.has(read.domain)) {
        throw new Error(`Computation read '${read.domain}:${read.readKey}' is not a portable semantic basis fact.`);
      }
      const key = semanticFactKey(read);
      const existing = this.semanticFactReadsByKey.get(key);
      if (existing != null && existing.observedRevision !== read.observedRevision) {
        throw new SemanticRuntimeAnalysisCurrentnessError({
          message: `Semantic answer basis contains conflicting revisions for '${key}': `
            + `${existing.observedRevision} and ${read.observedRevision}.`,
          reason: 'answer-proof-changed',
          changedSemanticFactKeys: [key],
        });
      }
      this.semanticFactReadsByKey.set(key, read);
      this.mutationOrdinal += 1;
    }
  }
}

const semanticRuntimeAnalysisReceiptSymbol = Symbol('semantic-runtime-analysis-receipt');
const loansByCarrier = new WeakMap<object, SemanticRuntimeAnswerLoan>();

/** @internal The issuer, not a walk over an arbitrary result object, knows which
 * proof forks it created for this delivery. Keep just those, not their payloads. */
export class SemanticRuntimeAnswerLoan {
  readonly carrier = Object.freeze(Object.create(null) as object);
  readonly receipt: SemanticRuntimeAnalysisReceipt;
  private children?: SemanticRuntimeAnswerLoan[];

  constructor(source: SemanticRuntimeAnalysisReceipt, parent?: SemanticRuntimeAnswerLoan) {
    this.receipt = source.fork();
    loansByCarrier.set(this.carrier, this);
    if (parent) (parent.children ??= []).push(this);
  }

  visitReceipts(visit: (receipt: SemanticRuntimeAnalysisReceipt) => void): void {
    visit(this.receipt);
    this.children?.forEach(child => child.visitReceipts(visit));
  }

  revoke(): void {
    loansByCarrier.delete(this.carrier);
    this.receipt.dispose();
    this.children?.forEach(child => child.revoke());
  }
}

/** Attach a portable basis plus a non-serializable executable receipt to a public answer envelope. */
export function withSemanticRuntimeAnalysisReceipt<TValue>(
  answer: SemanticRuntimeAnswer<TValue>,
  receipt: SemanticRuntimeAnalysisReceipt,
  queryKind?: string,
  parent?: SemanticRuntimeAnswerLoan,
): SemanticRuntimeAnswer<TValue> {
  const loan = new SemanticRuntimeAnswerLoan(receipt, parent);
  const projected: SemanticRuntimeAnswer<TValue> = {
    ...answer,
    value: loanCompositeValue(answer.value, loan, queryKind),
    analysisBasis: receipt.basis,
  };
  Object.defineProperty(projected, semanticRuntimeAnalysisReceiptSymbol, {
    value: loan.carrier,
    enumerable: true,
    configurable: false,
    writable: false,
  });
  return projected;
}

/** A claim can retain the result of a nested inquiry, including its non-JSON
 * proof. Never loan that carrier itself, even to the first caller. Fork the
 * child's own evidence, not the enclosing receipt (which may cover more).
 * Copy only the paths to answer envelopes, not arbitrary DTO payload trees. */
function loanCompositeValue<T>(value: T, loan: SemanticRuntimeAnswerLoan, queryKind?: string): T {
  if (!isObject(value)) return value;
  if (queryKind === 'app-query-batch') {
    const batch = value as unknown as SemanticRuntimeAppQueryBatchResult;
    return {
      ...value,
      rows: batch.rows.map(row => ({ ...row, answer: loanChild(loan, row.answer, row.queryKind) })),
    };
  }
  if (queryKind !== SemanticAppQueryKind.AppOverview && queryKind !== SemanticAppQueryKind.RouterOverview) return value;
  const copy = { ...value };
  for (const [key, child] of Object.entries(value)) {
    if (isObject(child)) Reflect.set(copy, key, loanChild(loan, child as SemanticRuntimeAnswer<unknown>));
  }
  return copy;
}

function loanChild(
  parent: SemanticRuntimeAnswerLoan, answer: SemanticRuntimeAnswer<unknown>, queryKind?: string,
): SemanticRuntimeAnswer<unknown> {
  const receipt = semanticRuntimeAnalysisReceiptFor(answer);
  return receipt == null ? answer : withSemanticRuntimeAnalysisReceipt(answer, receipt, queryKind, parent);
}

/** @internal Object spread preserves the enumerable symbol carrier when projecting an answer. */
export function semanticRuntimeAnswerLoanFor(answer: unknown): SemanticRuntimeAnswerLoan | null {
  if (!isObject(answer)) return null;
  const carrier: unknown = Object.getOwnPropertyDescriptor(answer, semanticRuntimeAnalysisReceiptSymbol)?.value;
  return isObject(carrier) ? loansByCarrier.get(carrier) ?? null : null;
}

/** Read the process-private proof carried by an answer. */
export function semanticRuntimeAnalysisReceiptFor(
  answer: SemanticRuntimeAnswer<unknown>,
): SemanticRuntimeAnalysisReceipt | null {
  return semanticRuntimeAnswerLoanFor(answer)?.receipt ?? null;
}

function isObject(value: unknown): value is object {
  return (typeof value === 'object' && value != null) || typeof value === 'function';
}

function isPortableSemanticAnalysisRead(read: ComputationRead): read is ComputationRead {
  return read instanceof SemanticRuntimeProjectInputRead
    || PORTABLE_SEMANTIC_FACT_DOMAINS.has(read.domain);
}

function semanticRuntimeAnalysisBasis(
  sourceWorld: SemanticRuntimeAnalysisSourceWorldStamp,
  projectInputReads: readonly SemanticRuntimeProjectInputRead[],
  semanticFactReads: readonly ComputationRead[],
): SemanticRuntimeAnalysisBasis {
  const semanticModelFacts = {
    projectInputs: projectInputReads.map((read) => ({
      kind: read.kind,
      readKey: read.readKey,
      observedRevision: read.observedRevision,
    })),
    semanticEnvironment: semanticFactReads.map((read) => ({
      domain: read.domain,
      readKey: read.readKey,
      observedRevision: read.observedRevision,
    })),
  };
  const semanticModelRevision = `${SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION}:model:${
    sourceTextContentRevision(JSON.stringify(semanticModelFacts))
  }`;
  const identity = {
    schemaVersion: SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
    runtimeApiVersion: SEMANTIC_RUNTIME_API_VERSION,
    semanticWorkspaceKey: sourceWorld.semanticWorkspaceKey,
    sourceWorldRevision: sourceWorld.sourceWorldRevision,
    semanticModelRevision,
  };
  return Object.freeze({
    ...identity,
    revision: `${SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION}:${
      sourceTextContentRevision(JSON.stringify(identity))
    }`,
  });
}

function semanticFactKey(read: ComputationRead): string {
  return `${read.domain}:${read.readKey}`;
}
