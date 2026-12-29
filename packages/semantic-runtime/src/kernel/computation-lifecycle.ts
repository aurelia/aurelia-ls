import type { HotDetailHandle, KernelRecordHandle, OpenSeamHandle, ProductHandle } from './handles.js';
import type { OpenSeam } from './open-seam.js';
import type { HotDetailSlot } from './hot-details.js';
import type {
  MaterializationOwnerHandle,
  MaterializationRecord,
} from './materialization.js';
import type { ProductDetailReadView, ProductDetailSlot } from './product-details.js';
import {
  KernelPublicationDecision,
  KernelPublicationDecisionKind,
  KernelPublicationManifest,
  publicationAnswerScope,
  KernelPublicationPlan,
  type KernelPublicationContext,
  type KernelPublicationEntryDescriptor,
  type KernelPublicationDecisionPreviewCandidate,
  type KernelPublicationReplacement,
  type KernelProspectiveCarryReadView,
  type KernelPublicationWriterId,
  KernelStagedEntryRevision,
  type SealedKernelPublicationCandidate,
  StagedKernelPublicationContext,
} from './publication.js';
import { KernelPublicationSurface } from './publication-surface.js';
import {
  type KernelDetailReference,
  KernelRecordReference,
} from './detail-references.js';
import {
  KernelStoreBatch,
  type KernelStore,
  type KernelStoreComputationLifecycle,
  type KernelStoreDensityDelta,
  type KernelStoreDetailDensityDelta,
  type KernelStoreDisposalContext,
  type KernelStoreObservationMarker,
  type KernelReadProjectionRevisionView,
  type KernelStoreReadView,
  type KernelStoreRecord,
  type KernelStoreRetentionCollector,
} from './store.js';
import { referencedKernelRecordHandles } from './record-comparison.js';
import type { SemanticRuntimeKernelCountSnapshot } from '../telemetry/kernel-density.js';
import { timeChildPreparation } from '../telemetry/phase.js';
import {
  combineGenerationCurrentnessWitnesses,
  GenerationCurrentnessChangedError,
  GenerationCurrentnessClock,
  requireGenerationCurrentness,
  rekeyGenerationCurrentnessWitness,
  type GenerationAuthority,
  type GenerationCurrentnessWitness,
} from './generation-authority.js';
import { SemanticRuntimeAnalysisCurrentnessError } from './analysis-currentness.js';
import type { SourceFileAddress } from './address.js';

declare const computationIdBrand: unique symbol;

/** Opaque identity for one logical computation occurrence inside an active store. */
export type ComputationId = string & { readonly [computationIdBrand]: true };

/** Exact structural identity of one committed computation generation; admission authority remains separately minted. */
export interface ComputationGenerationReference {
  readonly computationId: ComputationId;
  readonly runSequence: number;
}

/**
 * Domain-owned stable locus used to reconcile a logical computation across runs.
 * Committed state retains only this immutable kernel identity; domain payload must be encoded in the key.
 */
export interface ComputationLocus {
  readonly kind: string;
  readonly reconciliationKey: string;
  readonly summary: string;
}

/** Stable identity for one logical child computation beneath an outer atomic computation. */
export type ComputationChildId = KernelPublicationWriterId;

/** Aggregate operation whose membership/absence revision is not yet owned by a domain authority. */
export const enum ComputationOpenReadKind {
  AllRecords = 'all-records',
  SourceFileIndex = 'source-file-index',
  Materializations = 'materializations',
}

/** Honest blocker retained when a child consumed an unrevisioned aggregate view. */
export class ComputationChildOpenRead {
  readonly positiveRecordHandles: readonly KernelRecordHandle[];

  constructor(
    readonly key: string,
    readonly kind: ComputationOpenReadKind,
    readonly summary: string,
    /** Youngest positive committed row returned by this otherwise unrevisioned aggregate read. */
    readonly minimumLifetimeOrdinal: number | null,
    positiveRecordHandles: readonly KernelRecordHandle[],
  ) {
    this.positiveRecordHandles = Object.freeze([...positiveRecordHandles]);
    Object.freeze(this);
  }
}

/** Presence state captured by one exact candidate-local read. */
export const enum ComputationCandidateReadState {
  /** Another child supplied the candidate entry. */
  Present = 'present',
  /** The outer candidate intentionally omits an entry owned by its prior generation. */
  Absent = 'absent',
}

/** Exact candidate-local dependency, including negative reads that have no producer child. */
export class ComputationCandidateRead {
  readonly readKey: string;

  constructor(
    readonly surface: KernelPublicationSurface,
    readonly handle: string,
    readonly actualKind: string | null,
    readonly state: ComputationCandidateReadState,
    readonly producerChildId: ComputationChildId | null,
    readonly observedMutationOrdinal: number | null,
  ) {
    this.readKey = computationOutputReadKey(surface, handle);
    Object.freeze(this);
  }
}

/** Identity link required by one child's publication closure, without implying that the target value was consumed. */
export class ComputationStructuralDependency {
  readonly readKey: string;

  constructor(
    readonly reference: KernelDetailReference,
    readonly producerChildId: ComputationChildId | null,
  ) {
    this.readKey = computationOutputReadKey(reference.surface, reference.handle);
    Object.freeze(this);
  }

  get surface(): KernelPublicationSurface {
    return this.reference.surface;
  }

  get handle(): string {
    return this.reference.handle;
  }

  /** Exact rich-detail slot required by the link; normalized record references are intentionally kind-agnostic. */
  get requiredDetailKind(): string | null {
    return this.reference.detailKind;
  }
}

/**
 * Whole-result dependency used when one child consumes another child's in-memory domain result.
 *
 * Persisted kernel values should still be read exactly. This coarser edge deliberately permits downstream carry only
 * when the producer child itself carried; it does not infer semantic equality from the producer's output decisions.
 */
export class ComputationChildResultDependency {
  readonly readKey: string;

  constructor(readonly producerChildId: ComputationChildId) {
    this.readKey = computationChildResultReadKey(producerChildId);
    Object.freeze(this);
  }
}

/** Commit-time validation result for one typed, domain-owned input read. */
export interface ComputationReadValidation {
  readonly isCurrent: boolean;
  readonly currentRevision: string;
  readonly changedFacets: readonly string[];
}

/**
 * One synchronous proof of logical computation-read currentness.
 *
 * Nested generations often share exact leaves. The scope validates each logical revision once for this proof without
 * becoming a cache, epoch, semantic edge, or publication authority. Independent public checks and final commit create
 * fresh scopes so source changes cannot cross operation boundaries unnoticed.
 */
export class ComputationReadValidationScope {
  private readonly validationsByIdentity = new Map<string, ComputationReadValidation>();
  private readonly activeIdentities = new Set<string>();
  private sequence: { readonly token: object; readonly reads: readonly ComputationRead[]; index: number } | null = null;

  /** @internal Look ahead only from the actual validator of the current
   * read. A memoized or active leaf ends the run. Every read still goes
   * through validate(), including cycle detection and sealed callbacks. */
  sequenceFor(source: ComputationRead, prototype: ComputationRead) {
    const sequence = this.sequence;
    if (!sequence || SealedComputationRead.sourceFor(sequence.reads[sequence.index]!, prototype) !== source) return null;
    const index = sequence.index;
    return {
      token: sequence.token,
      index,
      following: (offset: number) => {
        if (sequence !== this.sequence || index !== sequence.index || offset < 1) return undefined;
        const read = sequence.reads[index + offset];
        if (!read || read.domain !== source.domain) return undefined;
        const identity = computationReadValidationIdentity(read);
        if (this.activeIdentities.has(identity) || this.validationsByIdentity.has(identity)) return undefined;
        return SealedComputationRead.sourceFor(read, prototype);
      },
    };
  }

  validateAll(reads: readonly ComputationRead[]): ComputationReadValidation[] {
    const results: ComputationReadValidation[] = [];
    this.validateInOrder(reads, (_read, result) => results.push(result));
    return results;
  }

  /** @internal The first read is already validating. While its host samples
   * the rest, reentry on any of them is a cycle, not an earlier proof that
   * may hide a contradictory observation. A repeated identity stays scalar. */
  sampleTogether<T>(reads: readonly ComputationRead[], sample: () => T): T | null {
    const pending: string[] = [];
    try {
      for (let i = 1; i < reads.length; i++) {
        const identity = computationReadValidationIdentity(reads[i]!);
        if (this.activeIdentities.has(identity) || this.validationsByIdentity.has(identity)) return null;
        this.activeIdentities.add(identity);
        pending.push(identity);
      }
      return sample();
    } finally {
      for (const identity of pending) this.activeIdentities.delete(identity);
    }
  }

  /** @internal No external calls between adjacent validations. */
  validateInOrder(
    reads: readonly ComputationRead[],
    observe: (read: ComputationRead, result: ComputationReadValidation) => void,
  ): void {
    const previous = this.sequence;
    const sequence = { token: {}, reads, index: 0 };
    this.sequence = sequence;
    try {
      for (; sequence.index < reads.length; sequence.index++) {
        const read = reads[sequence.index]!;
        observe(read, this.validate(read));
      }
    } finally {
      this.sequence = previous;
    }
  }

  validate(read: ComputationRead): ComputationReadValidation {
    const identity = computationReadValidationIdentity(read);
    const existing = this.validationsByIdentity.get(identity);
    if (existing != null) {
      return existing;
    }
    if (this.activeIdentities.has(identity)) {
      throw new Error(`Computation read currentness contains a cycle through ${read.domain}:${read.readKey}.`);
    }
    this.activeIdentities.add(identity);
    try {
      const current = read.validate(this);
      const validation: ComputationReadValidation = Object.freeze({
        isCurrent: current.isCurrent,
        currentRevision: current.currentRevision,
        changedFacets: Object.freeze([...current.changedFacets]),
      });
      this.validationsByIdentity.set(identity, validation);
      return validation;
    } finally {
      this.activeIdentities.delete(identity);
    }
  }
}

/**
 * One positive or negative input read captured by a computation run.
 *
 * The lifecycle stores only inspection summaries. The read implementation retains the typed revision and owns its
 * currentness comparison, so source, lookup, policy, and checker epochs do not collapse into one revision ontology.
 */
export interface ComputationRead {
  readonly readKey: string;
  readonly domain: string;
  readonly observedRevision: string;
  validate(scope?: ComputationReadValidationScope): ComputationReadValidation;
  /** Re-capture the same observed value through its current authority, or refuse when that authority cannot rebase. */
  tryRebaseCurrent(): ComputationRead | null;
  /** Exact committed computations whose read closures produced this derived read. */
  readComputationDependencies?(): readonly ComputationGenerationReference[];
}

/**
 * Side-effect-free value projection used to derive one domain-owned computation read.
 * The resulting read must account for every value consumed through this view.
 */
export interface ComputationDomainReadProjection extends ProductDetailReadView, KernelReadProjectionRevisionView {
  /** Projections without exact seam evidence (including prospective carries) must remain conservative. */
  readOpenSeam?(handle: OpenSeamHandle): OpenSeam | null;
  readMaterializationsByOwner(ownerHandle: MaterializationOwnerHandle): readonly MaterializationRecord[];
}

/** Durable read facade that sheds its candidate transaction after commit. */
class ComputationDomainReadProjectionAuthority implements ComputationDomainReadProjection {
  private candidate: ComputationDomainReadProjection | null;
  private committed = false;

  constructor(
    candidate: ComputationDomainReadProjection,
    private readonly store: ComputationDomainReadProjection,
  ) {
    this.candidate = candidate;
  }

  finish(committed: boolean): void {
    this.candidate = null;
    this.committed = committed;
  }

  readProjectionRevision() {
    return this.delegate().readProjectionRevision();
  }

  readOpenSeam(handle: OpenSeamHandle): OpenSeam | null {
    return this.delegate().readOpenSeam?.(handle) ?? null;
  }

  readMaterializationsByOwner(
    ownerHandle: MaterializationOwnerHandle,
  ): readonly MaterializationRecord[] {
    return this.delegate().readMaterializationsByOwner(ownerHandle);
  }

  readProductDetail<TDetail>(
    slot: ProductDetailSlot<TDetail>,
    productHandle: ProductHandle,
  ): TDetail | null {
    return this.delegate().readProductDetail(slot, productHandle);
  }

  private delegate(): ComputationDomainReadProjection {
    if (this.candidate != null) {
      return this.candidate;
    }
    if (this.committed) {
      return this.store;
    }
    throw new Error('Aborted computation read projection is no longer available.');
  }
}

/** Candidate projection after the prospective child carry, available while rebasing its prior reads. */
export type ComputationReadRebaseContext = ComputationDomainReadProjection;

/**
 * Domain override for reads whose current authority is supplied by the candidate being assembled.
 * Returning `undefined` delegates to the lifecycle's current exact/equivalent-read rebase; `null` refuses carry.
 */
export type ComputationReadRebaser = (
  read: ComputationRead,
  context: ComputationReadRebaseContext,
) => ComputationRead | null | undefined;

/** Run-local admission capability that may reject commit but never becomes a semantic dependency edge. */
class ComputationCurrentnessGuard {
  private readonly checkCurrent: () => boolean;
  readonly currentnessWitness: GenerationCurrentnessWitness;

  constructor(
    readonly guardKey: string,
    private readonly authority: GenerationAuthority,
  ) {
    const isCurrent: unknown = Reflect.get(authority, 'isCurrent');
    if (typeof isCurrent !== 'function') {
      throw new Error(`Currentness guard ${guardKey} has no isCurrent callback.`);
    }
    this.checkCurrent = () => Reflect.apply(isCurrent, authority, []) as boolean;
    this.currentnessWitness = rekeyGenerationCurrentnessWitness(authority.currentnessWitness, guardKey);
    Object.freeze(this);
  }

  belongsTo(authority: GenerationAuthority): boolean {
    return this.authority === authority;
  }

  isCurrent(): boolean {
    return this.checkCurrent();
  }
}

const enum ComputationKernelInputKind {
  Record,
  ProductDetail,
  HotDetail,
}

/** Immutable store-retention fact captured beside one exact positive read. */
class ComputationKernelInput {
  constructor(
    readonly kind: ComputationKernelInputKind,
    readonly handle: KernelRecordHandle | ProductHandle | HotDetailHandle,
    readonly lifetimeOrdinal: number,
  ) {
    Object.freeze(this);
  }
}

export function computationRecordReadKey(handle: KernelRecordHandle): string {
  return `kernel-record:${handle}`;
}

export function computationProductDetailReadKey(productHandle: ProductHandle): string {
  return `kernel-product-detail:${productHandle}`;
}

export function computationHotDetailReadKey(handle: HotDetailHandle): string {
  return `kernel-hot-detail:${handle}`;
}

export function computationMaterializationOwnerReadKey(ownerHandle: MaterializationOwnerHandle): string {
  return `kernel-materialization-owner:${ownerHandle}`;
}

/** Stable activation key for one logical child's complete non-kernel result. */
export function computationChildResultReadKey(childId: ComputationChildId): string {
  return `computation-child-result:${childId}`;
}

function computationRunCurrentnessKey(computationId: ComputationId): string {
  return `computation-run:${computationId}`;
}

function computationGenerationCurrentnessKey(computationId: ComputationId): string {
  return `computation-generation:${computationId}`;
}

function computationLocusRegistryKey(locus: Pick<ComputationLocus, 'kind' | 'reconciliationKey'>): string {
  return `${locus.kind}\0${locus.reconciliationKey}`;
}

/** Exact membership of foreign materializations for one owner, excluding this computation's own replacement closure. */
export class ComputationMaterializationOwnerRead implements ComputationRead {
  readonly domain = 'kernel-materialization-owner';
  readonly readKey: string;
  readonly observedRevision: string;
  private readonly excludedRecordHandles: ReadonlySet<KernelRecordHandle>;

  constructor(
    private readonly store: KernelStore,
    readonly ownerHandle: MaterializationOwnerHandle,
    excludedRecordHandles: readonly KernelRecordHandle[],
    readonly observedRecordHandles: readonly KernelRecordHandle[],
  ) {
    this.readKey = computationMaterializationOwnerReadKey(ownerHandle);
    this.excludedRecordHandles = new Set(excludedRecordHandles);
    this.observedRevision = materializationOwnerMembershipRevision(observedRecordHandles);
  }

  validate(): ComputationReadValidation {
    const currentRevision = materializationOwnerMembershipRevision(
      this.store.readMaterializationsByOwner(this.ownerHandle)
        .filter((record) => !this.excludedRecordHandles.has(record.handle))
        .map((record) => record.handle),
    );
    return {
      isCurrent: currentRevision === this.observedRevision,
      currentRevision,
      changedFacets: currentRevision === this.observedRevision ? [] : ['membership'],
    };
  }

  tryRebaseCurrent(): ComputationRead | null {
    // Candidate-local membership must be reconstructed by ComputationRun so staged additions are not lost.
    return null;
  }
}

/** Exact positive or negative read of one normalized kernel record. */
export class ComputationRecordRead implements ComputationRead {
  readonly domain = 'kernel-record';
  readonly readKey: string;
  readonly observedRevision: string;
  readonly retainedKernelInput: ComputationKernelInput | null;

  constructor(
    private readonly store: KernelStore,
    readonly handle: KernelRecordHandle,
    private readonly revision: number | null,
    readonly lifetimeOrdinal: number | null,
  ) {
    this.readKey = computationRecordReadKey(handle);
    this.observedRevision = recordRevisionLabel(revision, lifetimeOrdinal);
    this.retainedKernelInput = revision == null || lifetimeOrdinal == null
      ? null
      : new ComputationKernelInput(ComputationKernelInputKind.Record, handle, lifetimeOrdinal);
  }

  validate(): ComputationReadValidation {
    const currentRevision = this.store.readRecordRevision(this.handle);
    const currentLifetimeOrdinal = this.store.readRecordLifetimeOrdinal(this.handle);
    return {
      isCurrent: currentRevision === this.revision && currentLifetimeOrdinal === this.lifetimeOrdinal,
      currentRevision: recordRevisionLabel(currentRevision, currentLifetimeOrdinal),
      changedFacets: currentRevision === this.revision && currentLifetimeOrdinal === this.lifetimeOrdinal
        ? []
        : currentRevision == null || this.revision == null
          ? ['existence']
          : [
              ...(currentRevision === this.revision ? [] : ['record']),
              ...(currentLifetimeOrdinal === this.lifetimeOrdinal ? [] : ['lifetime']),
            ],
    };
  }

  tryRebaseCurrent(): ComputationRead | null {
    const current = new ComputationRecordRead(
      this.store,
      this.handle,
      this.store.readRecordRevision(this.handle),
      this.store.readRecordLifetimeOrdinal(this.handle),
    );
    return current.observedRevision === this.observedRevision ? current : null;
  }
}

/** Exact positive or negative read of one typed product-detail slot. */
export class ComputationProductDetailRead implements ComputationRead {
  readonly domain = 'kernel-product-detail';
  readonly readKey: string;
  readonly observedRevision: string;
  readonly retainedKernelInput: ComputationKernelInput | null;

  constructor(
    private readonly store: KernelStore,
    readonly productHandle: ProductHandle,
    readonly detailKind: string,
    private readonly actualKind: string | null,
    private readonly revision: number | null,
    readonly lifetimeOrdinal: number | null,
  ) {
    this.readKey = computationProductDetailReadKey(productHandle);
    this.observedRevision = detailRevisionLabel(actualKind, revision, lifetimeOrdinal);
    this.retainedKernelInput = revision == null || lifetimeOrdinal == null
      ? null
      : new ComputationKernelInput(ComputationKernelInputKind.ProductDetail, productHandle, lifetimeOrdinal);
  }

  validate(): ComputationReadValidation {
    const currentEntry = this.store.productDetails.readEntry(this.productHandle);
    return validateDetailRevision(
      this.actualKind,
      this.revision,
      this.lifetimeOrdinal,
      currentEntry?.slot.detailKind ?? null,
      this.store.productDetails.readMutationOrdinal(this.productHandle),
      this.store.productDetails.readLifetimeOrdinal(this.productHandle),
    );
  }

  tryRebaseCurrent(): ComputationRead | null {
    const currentEntry = this.store.productDetails.readEntry(this.productHandle);
    const current = new ComputationProductDetailRead(
      this.store,
      this.productHandle,
      this.detailKind,
      currentEntry?.slot.detailKind ?? null,
      this.store.productDetails.readMutationOrdinal(this.productHandle),
      this.store.productDetails.readLifetimeOrdinal(this.productHandle),
    );
    return current.observedRevision === this.observedRevision ? current : null;
  }
}

/** Exact positive or negative read of one typed hot-detail slot. */
export class ComputationHotDetailRead implements ComputationRead {
  readonly domain = 'kernel-hot-detail';
  readonly readKey: string;
  readonly observedRevision: string;
  readonly retainedKernelInput: ComputationKernelInput | null;

  constructor(
    private readonly store: KernelStore,
    readonly handle: HotDetailHandle,
    readonly detailKind: string,
    private readonly actualKind: string | null,
    private readonly revision: number | null,
    readonly lifetimeOrdinal: number | null,
  ) {
    this.readKey = computationHotDetailReadKey(handle);
    this.observedRevision = detailRevisionLabel(actualKind, revision, lifetimeOrdinal);
    this.retainedKernelInput = revision == null || lifetimeOrdinal == null
      ? null
      : new ComputationKernelInput(ComputationKernelInputKind.HotDetail, handle, lifetimeOrdinal);
  }

  validate(): ComputationReadValidation {
    const currentEntry = this.store.hotDetails.readEntry(this.handle);
    return validateDetailRevision(
      this.actualKind,
      this.revision,
      this.lifetimeOrdinal,
      currentEntry?.slot.detailKind ?? null,
      this.store.hotDetails.readMutationOrdinal(this.handle),
      this.store.hotDetails.readLifetimeOrdinal(this.handle),
    );
  }

  tryRebaseCurrent(): ComputationRead | null {
    const currentEntry = this.store.hotDetails.readEntry(this.handle);
    const current = new ComputationHotDetailRead(
      this.store,
      this.handle,
      this.detailKind,
      currentEntry?.slot.detailKind ?? null,
      this.store.hotDetails.readMutationOrdinal(this.handle),
      this.store.hotDetails.readLifetimeOrdinal(this.handle),
    );
    return current.observedRevision === this.observedRevision ? current : null;
  }
}

/** Immutable read metadata and callback captured before publication enters the store mutation barrier. */
class SealedComputationRead implements ComputationRead {
  private constructor(
    readonly readKey: string,
    readonly domain: string,
    readonly observedRevision: string,
    private readonly validateCurrent: ComputationRead['validate'],
    readonly retainedKernelInput: ComputationKernelInput | null,
    private readonly source: ComputationRead,
  ) {
    Object.freeze(this);
  }

  validate(scope?: ComputationReadValidationScope): ComputationReadValidation {
    if (scope == null) {
      return new ComputationReadValidationScope().validate(this);
    }
    const current = Reflect.apply(this.validateCurrent, this.source, [scope]);
    const validation: ComputationReadValidation = {
      isCurrent: current.isCurrent,
      currentRevision: current.currentRevision,
      changedFacets: Object.freeze([...current.changedFacets]),
    };
    return Object.freeze(validation);
  }

  tryRebaseCurrent(): ComputationRead | null {
    return SealedComputationRead.rebase(this);
  }

  retainKernelInput(retention: KernelStoreRetentionCollector): void {
    const input = this.retainedKernelInput;
    if (input == null) {
      return;
    }
    switch (input.kind) {
      case ComputationKernelInputKind.Record:
        retention.retainRecord(input.handle as KernelRecordHandle);
        break;
      case ComputationKernelInputKind.ProductDetail:
        retention.retainProductDetail(input.handle as ProductHandle);
        break;
      case ComputationKernelInputKind.HotDetail:
        retention.retainHotDetail(input.handle as HotDetailHandle);
        break;
    }
  }

  static sourceFor(read: ComputationRead, prototype: ComputationRead): ComputationRead | undefined {
    if (read instanceof SealedComputationRead) return read.validateCurrent === prototype.validate ? read.source : undefined;
    return read.validate === prototype.validate ? read : undefined;
  }

  static from(read: ComputationRead): SealedComputationRead {
    if (read instanceof SealedComputationRead) {
      return read;
    }
    const validate: unknown = Reflect.get(read, 'validate');
    if (typeof validate !== 'function') {
      throw new Error(`Computation read ${read.readKey} has no validation callback.`);
    }
    const validateCurrent = validate as (
      this: ComputationRead,
      scope?: ComputationReadValidationScope,
    ) => ComputationReadValidation;
    const retainedKernelInput = (
      read instanceof ComputationRecordRead
      || read instanceof ComputationProductDetailRead
      || read instanceof ComputationHotDetailRead
    ) ? read.retainedKernelInput : null;
    return new SealedComputationRead(
      read.readKey,
      read.domain,
      read.observedRevision,
      validateCurrent,
      retainedKernelInput,
      read,
    );
  }

  static rebase(
    read: ComputationRead,
    rebaser: ((read: ComputationRead) => ComputationRead | null | undefined) | null = null,
    currentEquivalent: ComputationRead | null = null,
  ): SealedComputationRead | null {
    const sealed = SealedComputationRead.from(read);
    const overridden = SealedComputationRead.hasKernelRebaseAuthority(sealed.source)
      ? undefined
      : rebaser?.(sealed.source);
    const reusedCurrentEquivalent = overridden === undefined && currentEquivalent != null;
    const rebased = overridden === undefined
      ? currentEquivalent ?? sealed.source.tryRebaseCurrent()
      : overridden;
    if (rebased == null) {
      return null;
    }
    const candidate = SealedComputationRead.from(rebased);
    if (candidate.readKey !== sealed.readKey || candidate.domain !== sealed.domain) {
      throw new Error(
        `Computation read rebase changed ${sealed.domain}:${sealed.readKey} into `
        + `${candidate.domain}:${candidate.readKey}.`,
      );
    }
    if (
      candidate.observedRevision !== sealed.observedRevision
      || (!reusedCurrentEquivalent && !candidate.validate().isCurrent)
    ) {
      return null;
    }
    return candidate;
  }

  static sourceOf(read: ComputationRead): ComputationRead {
    return SealedComputationRead.from(read).source;
  }

  static hasKernelRebaseAuthority(read: ComputationRead): boolean {
    return read instanceof ComputationMaterializationOwnerRead
      || read instanceof ComputationRecordRead
      || read instanceof ComputationProductDetailRead
      || read instanceof ComputationHotDetailRead;
  }
}

/** Read-tracing kernel view used when an existing graph traversal becomes a computation input. */
export class ComputationRecordReadView implements KernelStoreReadView {
  private readonly readsByHandle = new Map<KernelRecordHandle, ComputationRecordRead>();

  constructor(private readonly store: KernelStore) {}

  get handles() {
    return this.store.handles;
  }

  read(handle: KernelRecordHandle): KernelStoreRecord | null {
    const record = this.store.read(handle);
    const read = new ComputationRecordRead(
      this.store,
      handle,
      this.store.readRecordRevision(handle),
      this.store.readRecordLifetimeOrdinal(handle),
    );
    const existing = this.readsByHandle.get(handle);
    if (existing != null && existing.observedRevision !== read.observedRevision) {
      throw new Error(`Kernel record ${handle} changed during one computation run.`);
    }
    this.readsByHandle.set(handle, read);
    return record;
  }

  readAll(): readonly ComputationRecordRead[] {
    return [...this.readsByHandle.values()];
  }
}

export const enum ComputationCommitState {
  /** The run's reads were current and its complete publication replaced the prior closure. */
  Committed = 'committed',
  /** A newer admitted run for the same computation won before this run attempted publication. */
  RejectedSuperseded = 'rejected-superseded',
  /** At least one registered input revision changed before publication. */
  RejectedInputsChanged = 'rejected-inputs-changed',
  /** A run-currentness capability was revoked before atomic admission. */
  RejectedCurrentnessChanged = 'rejected-currentness-changed',
}

/** Old/new registered-read comparison installed atomically with a successful publication. */
export class ComputationReadChange {
  constructor(
    readonly readKey: string,
    readonly domain: string,
    readonly previousRevision: string | null,
    readonly nextRevision: string | null,
  ) {
    Object.freeze(this);
  }
}

/** Why a run was rejected after validating one of its captured reads. */
export class ComputationInvalidRead {
  readonly changedFacets: readonly string[];

  constructor(
    readonly readKey: string,
    readonly domain: string,
    readonly observedRevision: string,
    readonly currentRevision: string,
    changedFacets: readonly string[],
  ) {
    this.changedFacets = Object.freeze([...changedFacets]);
    Object.freeze(this);
  }
}

/** Run-local currentness capability that was revoked before atomic admission. */
export class ComputationInvalidCurrentnessGuard {
  constructor(readonly guardKey: string) {
    Object.freeze(this);
  }
}

/** How one logical child participated in an admitted outer computation transition. */
export const enum ComputationChildTransitionKind {
  /** The child prepared a fresh candidate closure in this run. */
  Executed = 'executed',
  /** The child reused its exact prior closure after current-authority rebase and decision preview. */
  Carried = 'carried',
  /** The prior child had no successor in the admitted candidate and its closure was withdrawn. */
  Withdrawn = 'withdrawn',
}

/** Inspectable child-level execution fact for one admitted outer transition. */
export class ComputationChildTransition {
  constructor(
    readonly childId: ComputationChildId,
    readonly locus: ComputationLocus,
    readonly kind: ComputationChildTransitionKind,
    readonly hadPreviousState: boolean,
    /** Frozen records retained in place, without a new comparison or write. */
    readonly installedRecordCount = 0,
  ) {
    Object.freeze(this);
  }
}

/** Inspectable causal row for one admitted or rejected computation run. */
export class ComputationTransition {
  readonly changedReads: readonly ComputationReadChange[];
  readonly invalidReads: readonly ComputationInvalidRead[];
  readonly invalidCurrentnessGuards: readonly ComputationInvalidCurrentnessGuard[];
  /** Full logical history, including in-place retains. Expansion is inspection-only. */
  readonly publications!: readonly KernelPublicationDecision[];
  readonly installedRecordCount: number;
  readonly children: readonly ComputationChildTransition[];

  constructor(
    readonly computationId: ComputationId,
    readonly runSequence: number,
    readonly state: ComputationCommitState,
    changedReads: readonly ComputationReadChange[],
    invalidReads: readonly ComputationInvalidRead[],
    invalidCurrentnessGuards: readonly ComputationInvalidCurrentnessGuard[],
    publications: readonly KernelPublicationDecision[],
    children: readonly ComputationChildTransition[],
    installedOrder: readonly (ComputationOutput | null)[] = [],
  ) {
    this.changedReads = Object.freeze([...changedReads]);
    this.invalidReads = Object.freeze([...invalidReads]);
    this.invalidCurrentnessGuards = Object.freeze([...invalidCurrentnessGuards]);
    this.children = Object.freeze([...children]);
    this.installedRecordCount = children.reduce((n, child) => n + child.installedRecordCount, 0);
    const decisions = Object.freeze([...publications]);
    if (installedOrder.length === 0) {
      this.publications = decisions;
    } else {
      // Capture immutable descriptors only. No earlier state, store or writer graph
      // must survive merely to support inspection of the last transition.
      const order = Object.freeze([...installedOrder]);
      let expanded: readonly KernelPublicationDecision[] | undefined;
      Object.defineProperty(this, 'publications', {
        enumerable: true,
        get: () => {
          if (!expanded) {
            let i = 0;
            const previous = order.map(output => output == null ? decisions[i++]! : new KernelPublicationDecision(
              output.handle, output.surface, output.detailKind, KernelPublicationDecisionKind.Retain,
            ));
            expanded = Object.freeze(previous.concat(decisions.slice(i)));
          }
          return expanded;
        },
      });
    }
    Object.freeze(this);
  }
}

/** Result returned by every lifecycle commit attempt. */
export class ComputationCommitResult {
  constructor(
    readonly state: ComputationCommitState,
    readonly transition: ComputationTransition,
  ) {
    Object.freeze(this);
  }
}

/** Convert an expected rejected publication into the shared semantic currentness signal. */
export function computationCommitCurrentnessError(
  result: ComputationCommitResult,
  message = `Computation ${result.transition.computationId}@${result.transition.runSequence} was rejected as ${result.state}.`,
): SemanticRuntimeAnalysisCurrentnessError {
  switch (result.state) {
    case ComputationCommitState.RejectedSuperseded:
      return new SemanticRuntimeAnalysisCurrentnessError({
        message,
        reason: 'computation-superseded',
        invalidGenerationKeys: [computationRunCurrentnessKey(result.transition.computationId)],
      });
    case ComputationCommitState.RejectedInputsChanged:
      return new SemanticRuntimeAnalysisCurrentnessError({
        message,
        reason: 'computation-inputs-changed',
        changedReadKeys: result.transition.invalidReads.map((read) => read.readKey),
        changedFacets: result.transition.invalidReads.flatMap((read) => read.changedFacets),
      });
    case ComputationCommitState.RejectedCurrentnessChanged:
      return new SemanticRuntimeAnalysisCurrentnessError({
        message,
        reason: 'computation-currentness-changed',
        invalidGenerationKeys: result.transition.invalidCurrentnessGuards.map((guard) => guard.guardKey),
      });
    case ComputationCommitState.Committed:
      throw new Error('A committed computation result has no currentness failure.');
  }
}

/** Convert one failed committed-read validation into the shared semantic currentness signal. */
export function computationReadCurrentnessError(
  read: Pick<ComputationRead, 'domain' | 'readKey' | 'observedRevision'>,
  validation: ComputationReadValidation,
  message = `Computation read ${read.readKey}@${read.observedRevision} is no longer current.`,
): SemanticRuntimeAnalysisCurrentnessError {
  if (validation.isCurrent) {
    throw new Error(`Current computation read '${read.readKey}' has no currentness failure.`);
  }
  const generationChanged = validation.changedFacets.includes('generation');
  return new SemanticRuntimeAnalysisCurrentnessError({
    message,
    reason: generationChanged ? 'generation-changed' : 'computation-inputs-changed',
    invalidGenerationKeys: generationChanged ? [read.readKey] : [],
    changedReadKeys: generationChanged ? [] : [read.readKey],
    changedFacets: validation.changedFacets,
  });
}

type OutputOwner = ComputationState | ComputationChildState | ComputationChildPreparation;

/** Producer indexes and retirement only need membership. Snapshot it now, but
 * don't collate an entire generation for an inspection or carry that may never
 * occur. The weak entry lasts at most as long as the owner or its first read. */
const unorderedOutputs = new WeakMap<OutputOwner, readonly ComputationOutput[]>();

function sealOutputs(owner: OutputOwner, outputs: readonly ComputationOutput[]): void {
  let snapshot = Object.freeze([...outputs]);
  if (snapshot.length < 2) {
    Object.defineProperty(owner, 'outputs', { enumerable: true, value: snapshot });
    return;
  }
  unorderedOutputs.set(owner, snapshot);
  Object.defineProperty(owner, 'outputs', {
    enumerable: true,
    get: () => {
      if (unorderedOutputs.has(owner)) {
        snapshot = Object.freeze([...snapshot].sort((a, b) => a.readKey.localeCompare(b.readKey)));
        unorderedOutputs.delete(owner);
      }
      return snapshot;
    },
  });
}

function outputMembers(owner: OutputOwner | null): readonly ComputationOutput[] {
  return owner == null ? [] : unorderedOutputs.get(owner) ?? owner.outputs;
}

/** Current complete read/output closure for one logical computation. */
export class ComputationState {
  readonly computationId: ComputationId;
  readonly locus: ComputationLocus;
  readonly committedRunSequence: number;
  readonly reads: readonly ComputationRead[];
  readonly openReads: readonly ComputationChildOpenRead[];
  readonly outputs!: readonly ComputationOutput[];
  readonly children: readonly ComputationChildState[];
  readonly publication: KernelPublicationManifest;
  readonly currentnessWitness: GenerationCurrentnessWitness;

  constructor(
    computationId: ComputationId,
    locus: ComputationLocus,
    committedRunSequence: number,
    reads: readonly ComputationRead[],
    openReads: readonly ComputationChildOpenRead[],
    outputs: readonly ComputationOutput[],
    children: readonly ComputationChildState[],
    publication: KernelPublicationManifest,
    currentnessWitness: GenerationCurrentnessWitness,
  ) {
    this.computationId = computationId;
    this.locus = locus;
    this.committedRunSequence = committedRunSequence;
    this.reads = Object.freeze([...reads]);
    this.openReads = Object.freeze([...openReads]);
    sealOutputs(this, outputs);
    this.children = Object.freeze([...children]);
    this.publication = publication;
    this.currentnessWitness = currentnessWitness;
    Object.freeze(this);
  }
}

/** Exact output key owned by one committed computation generation. */
export class ComputationOutput {
  readonly readKey: string;

  constructor(
    readonly surface: KernelPublicationSurface,
    readonly handle: string,
    readonly detailKind: string,
  ) {
    this.readKey = computationOutputReadKey(surface, handle);
    Object.freeze(this);
  }
}

export const enum ComputationChildRole {
  /** Domain-declared child with a stable reconciliation locus. */
  Declared = 'declared',
  /** Kernel-owned default scope for work outside declared children in an explicit partition. */
  Remainder = 'remainder',
}

export const enum ComputationChildSccKind {
  /** Child has no semantic-candidate or structural-publication cycle with another committed child. */
  Singleton = 'singleton',
  /** Child belongs to a nontrivial semantic-candidate or structural-publication dependency cycle. */
  Cyclic = 'cyclic',
}

/** Exact technical strongly connected component derived from committed child-dependency edges. */
export class ComputationChildScc {
  readonly memberChildIds: readonly ComputationChildId[];

  constructor(
    readonly key: string,
    readonly kind: ComputationChildSccKind,
    memberChildIds: readonly ComputationChildId[],
  ) {
    this.memberChildIds = Object.freeze([...memberChildIds].sort((left, right) => left.localeCompare(right)));
    Object.freeze(this);
  }
}

/** Current read/output manifest for one logical child admitted with its outer computation. */
export class ComputationChildState {
  readonly childId: ComputationChildId;
  readonly locus: ComputationLocus;
  readonly reads: readonly ComputationRead[];
  readonly candidateReads: readonly ComputationCandidateRead[];
  readonly structuralDependencies: readonly ComputationStructuralDependency[];
  readonly resultDependencies: readonly ComputationChildResultDependency[];
  readonly openReads: readonly ComputationChildOpenRead[];
  readonly outputs!: readonly ComputationOutput[];

  constructor(
    childId: ComputationChildId,
    locus: ComputationLocus,
    readonly role: ComputationChildRole,
    readonly scc: ComputationChildScc,
    reads: readonly ComputationRead[],
    candidateReads: readonly ComputationCandidateRead[],
    structuralDependencies: readonly ComputationStructuralDependency[],
    resultDependencies: readonly ComputationChildResultDependency[],
    openReads: readonly ComputationChildOpenRead[],
    outputs: readonly ComputationOutput[],
  ) {
    this.childId = childId;
    this.locus = locus;
    this.reads = Object.freeze([...reads]);
    this.candidateReads = Object.freeze([...candidateReads]);
    this.structuralDependencies = Object.freeze([...structuralDependencies]);
    this.resultDependencies = Object.freeze([...resultDependencies]);
    this.openReads = Object.freeze([...openReads]);
    sealOutputs(this, outputs);
    Object.freeze(this);
  }

  /** Whether every recorded input has an exact revision rather than an unresolved aggregate closure. */
  get hasOnlyRevisionedReads(): boolean {
    return this.openReads.length === 0;
  }
}

/** Successful child carry plus the current-authority reads that justified reusing its exact outputs. */
export class ComputationChildCarry {
  private readonly readsByKey: ReadonlyMap<string, ComputationRead>;

  constructor(
    readonly previousState: ComputationChildState,
    reads: readonly ComputationRead[],
  ) {
    this.readsByKey = new Map(reads.map((read) => [read.readKey, read]));
    Object.freeze(this);
  }

  readFor(previousRead: ComputationRead): ComputationRead {
    const current = this.readsByKey.get(previousRead.readKey) ?? null;
    if (
      current == null
      || current.domain !== previousRead.domain
      || current.observedRevision !== previousRead.observedRevision
    ) {
      throw new Error(`Carried child has no coherent current read for ${previousRead.readKey}.`);
    }
    return current;
  }
}

class MutableComputationChild {
  readonly readsByKey = new Map<string, ComputationRead>();
  readonly stagedReadsByKey = new Map<string, KernelStagedEntryRevision>();
  readonly structuralReferencesByKey = new Map<string, KernelDetailReference>();
  readonly resultDependenciesByProducerId = new Map<ComputationChildId, ComputationChildResultDependency>();
  readonly openReadsByKey = new Map<string, ComputationChildOpenRead>();
  carriedState: ComputationChildState | null = null;
  installedRecordCount = 0;
  readonly carriedCandidateReadKeys = new Set<string>();
  activeScopeDepth = 0;
  hasCompletedPreparation = false;
  resultFrozen = false;

  constructor(
    readonly childId: ComputationChildId,
    readonly locus: ComputationLocus,
    readonly role: ComputationChildRole,
  ) {}
}

interface PreparedComputationChild {
  readonly child: MutableComputationChild;
  readonly reads: readonly ComputationRead[];
  readonly candidateReads: readonly ComputationCandidateRead[];
  readonly structuralDependencies: readonly ComputationStructuralDependency[];
  readonly resultDependencies: readonly ComputationChildResultDependency[];
  readonly openReads: readonly ComputationChildOpenRead[];
  readonly outputs: readonly ComputationOutput[];
}

class ComputationRemainderLocus implements ComputationLocus {
  readonly kind = 'computation-remainder';
  readonly reconciliationKey: string;
  readonly summary: string;

  constructor(parent: ComputationLocus) {
    this.reconciliationKey = parent.reconciliationKey;
    this.summary = `unmigrated remainder of ${parent.summary}`;
    Object.freeze(this);
  }
}

const enum ComputationRunPhase {
  Preparing,
  Committing,
  Finished,
}

/** Preflighted child manifests or the candidate-local reads that made them stale. */
export class ComputationChildPreparation {
  readonly states: readonly ComputationChildState[];
  readonly transitions: readonly ComputationChildTransition[];
  readonly invalidReads: readonly ComputationInvalidRead[];
  readonly outputs!: readonly ComputationOutput[];

  constructor(
    states: readonly ComputationChildState[],
    transitions: readonly ComputationChildTransition[],
    invalidReads: readonly ComputationInvalidRead[],
    outputs: readonly ComputationOutput[],
    readonly installedOrder: readonly (ComputationOutput | null)[] = [],
  ) {
    this.states = Object.freeze([...states]);
    this.transitions = Object.freeze([...transitions]);
    this.invalidReads = Object.freeze([...invalidReads]);
    sealOutputs(this, outputs);
    Object.freeze(this);
  }
}

class ComputationChildReadValidationError extends Error {
  constructor(readonly invalidReads: readonly ComputationInvalidRead[]) {
    super('One or more child computation inputs changed before outer publication.');
  }
}

class ComputationInputReadValidationError extends Error {
  constructor(readonly invalidReads: readonly ComputationInvalidRead[]) {
    super('One or more computation inputs changed before outer publication.');
  }
}

class ComputationCurrentnessValidationError extends Error {
  constructor(readonly invalidGuards: readonly ComputationInvalidCurrentnessGuard[]) {
    super('One or more computation currentness guards were revoked before outer publication.');
  }
}

class ComputationSupersededDuringCommitError extends Error {
  constructor(computationId: ComputationId, runSequence: number) {
    super(`Computation run ${computationId}@${runSequence} was superseded during publication preflight.`);
  }
}

class ComputationChildPreparationFailure extends Error {
  constructor(
    readonly childId: ComputationChildId,
    override readonly cause: unknown,
  ) {
    super(`Computation child ${childId} failed child preparation; its outer transaction cannot commit.`);
  }
}

/** Revocable capability for one successfully committed computation generation. */
export interface ComputationGenerationAuthority extends GenerationAuthority, ComputationGenerationReference {
  readonly key: string;
  /** Enroll this domain in atomic answer withdrawal. The owner must be
   * disposed after the domain has reconciled its replacement. */
  claimAnswerLifetime(): object;
}

class LifecycleComputationGenerationAuthority implements ComputationGenerationAuthority {
  readonly key: string;
  readonly #answers: () => object;

  claimAnswerLifetime(): object {
    this.requireCurrent();
    return this.#answers();
  }

  constructor(
    private readonly owner: object,
    readonly computationId: ComputationId,
    readonly runSequence: number,
    readonly currentnessWitness: GenerationCurrentnessWitness,
    publication: KernelPublicationManifest,
  ) {
    this.#answers = publicationAnswerScope(publication);
    this.key = `${computationId}@${runSequence}`;
  }

  isCurrent(): boolean {
    return this.currentnessWitness.isCurrent();
  }

  requireCurrent(): void {
    requireGenerationCurrentness(this.currentnessWitness);
  }

  belongsTo(owner: object): boolean {
    return this.owner === owner;
  }
}

interface MutableComputationEntry {
  readonly computationId: ComputationId;
  readonly locus: ComputationLocus;
  readonly runCurrentness: GenerationCurrentnessClock;
  readonly committedCurrentness: GenerationCurrentnessClock;
  latestFinishedRunSequence: number;
  state: ComputationState | null;
  readonly admittedGenerationDomains: Set<string>;
  latestTransition: ComputationTransition | null;
}

/** Run-local transaction. Reads and writes stay private until `commit()` succeeds. */
export class ComputationRun implements KernelPublicationContext {
  private readonly readsByKey = new Map<string, ComputationRead>();
  private readonly currentnessGuardsByKey = new Map<string, ComputationCurrentnessGuard>();
  private readonly publications: StagedKernelPublicationContext;
  private readonly childrenById = new Map<ComputationChildId, MutableComputationChild>();
  private readonly remainderChild: MutableComputationChild;
  private priorChildren: ReadonlyMap<ComputationChildId, ComputationChildState> | null = null;
  private activeChild: MutableComputationChild;
  private activeChildScopeDepth = 0;
  private hasExplicitChildren = false;
  private hasExplicitPartition = false;
  private childFailure: ComputationChildPreparationFailure | null = null;
  private phase = ComputationRunPhase.Preparing;
  private carryReadRebaseActive = false;
  private carryDecisionPreviewActive = false;
  private readonly domainReadProjectionAuthority: ComputationDomainReadProjectionAuthority;
  /** Candidate-aware values for constructing domain reads without also registering lower-level exact reads. */
  readonly domainReadProjection: ComputationDomainReadProjection;

  constructor(
    private readonly registry: ComputationLifecycleRegistry,
    private readonly store: KernelStore,
    readonly computationId: ComputationId,
    readonly locus: ComputationLocus,
    readonly runSequence: number,
    /** Exact candidate position used by final admission; operational publication-view health remains separate. */
    readonly candidateCurrentnessWitness: GenerationCurrentnessWitness,
    private previousState: ComputationState | null,
    previousPublication: KernelPublicationManifest,
  ) {
    this.remainderChild = this.childFor(new ComputationRemainderLocus(locus), ComputationChildRole.Remainder);
    this.activeChild = this.remainderChild;
    this.publications = new StagedKernelPublicationContext(
      this.store,
      previousPublication,
      this.remainderChild.childId,
    );
    const candidateDomainReadProjection: ComputationDomainReadProjection = Object.freeze({
      readProjectionRevision: () => this.publications.readProjectionRevision(),
      readOpenSeam: (handle: OpenSeamHandle) => {
        const record = this.publications.read(handle);
        return record?.kind === 'open-seam' ? record : null;
      },
      readMaterializationsByOwner: (ownerHandle: MaterializationOwnerHandle) =>
        this.readProjectedMaterializationsByOwner(ownerHandle),
      readProductDetail: <TDetail>(slot: ProductDetailSlot<TDetail>, productHandle: ProductHandle) =>
        this.readProjectedProductDetail(slot, productHandle),
    });
    this.domainReadProjectionAuthority = new ComputationDomainReadProjectionAuthority(
      candidateDomainReadProjection,
      store,
    );
    this.domainReadProjection = this.domainReadProjectionAuthority;
  }

  /** Declare that this run owns a complete child partition, including an explicit possibly-empty remainder. */
  withChildPartition<TValue>(prepare: () => TValue): TValue {
    this.requirePreparing();
    if (this.hasExplicitPartition) {
      throw new Error(`Computation run ${this.computationId}@${this.runSequence} already declared its child partition.`);
    }
    if (this.activeChild !== this.remainderChild || this.activeChildScopeDepth !== 0) {
      throw new Error('A computation child partition must be declared from the outer remainder scope.');
    }
    this.hasExplicitPartition = true;
    this.activeChildScopeDepth += 1;
    try {
      const value = prepare();
      if (isPromiseLike(value)) {
        void Promise.resolve(value).catch(() => {});
        throw new Error(`Computation child partition ${this.computationId}@${this.runSequence} must finish synchronously.`);
      }
      return value;
    } catch (error) {
      this.childFailure ??= new ComputationChildPreparationFailure(this.remainderChild.childId, error);
      throw error;
    } finally {
      this.activeChildScopeDepth -= 1;
    }
  }

  /** Run one synchronous preparation scope under a stable logical child identity. */
  withChild<TValue>(locus: ComputationLocus, prepare: () => TValue): TValue {
    this.requirePreparing();
    const capturedLocus = snapshotComputationLocus(locus);
    const childId = computationChildId(this.computationId, capturedLocus);
    const previous = this.activeChild;
    let child: MutableComputationChild | null = null;
    let entered = false;
    try {
      child = this.childFor(capturedLocus, ComputationChildRole.Declared);
      if (child.carriedState != null) {
        throw new Error(`Computation child ${child.childId} was already carried into this candidate.`);
      }
      if (child.resultFrozen) {
        throw new Error(`Computation child ${child.childId} cannot resume after its complete result was observed.`);
      }
      this.hasExplicitChildren = true;
      this.activeChild = child;
      this.activeChildScopeDepth += 1;
      child.activeScopeDepth += 1;
      entered = true;
      const value = prepare();
      if (isPromiseLike(value)) {
        // Observe the continuation before poisoning the run so a later run touch cannot escape as an unhandled rejection.
        void Promise.resolve(value).catch(() => {});
        throw new Error(`Computation child ${child.childId} must finish synchronously inside its outer transaction.`);
      }
      child.hasCompletedPreparation = true;
      return value;
    } catch (error) {
      this.childFailure ??= new ComputationChildPreparationFailure(childId, error);
      throw error;
    } finally {
      if (entered) {
        child!.activeScopeDepth -= 1;
        this.activeChildScopeDepth -= 1;
        this.activeChild = previous;
      }
    }
  }

  get handles() {
    this.requireCurrent();
    return this.publications.handles;
  }

  isCurrent(): boolean {
    return this.childFailure == null
      && this.phase !== ComputationRunPhase.Finished
      && this.registry.isLatestRun(this)
      && this.currentnessGuardsAreCurrent()
      && this.publications.isCurrent();
  }

  requireCurrent(): void {
    this.assertCarryReadRebaseInactive();
    if (this.phase === ComputationRunPhase.Finished) {
      throw new Error(`Computation run ${this.computationId}@${this.runSequence} has already finished.`);
    }
    this.requireHealthy();
    if (!this.registry.isLatestRun(this)) {
      throw new SemanticRuntimeAnalysisCurrentnessError({
        message: `Computation run ${this.computationId}@${this.runSequence} has been superseded.`,
        reason: 'computation-superseded',
        invalidGenerationKeys: [computationRunCurrentnessKey(this.computationId)],
      });
    }
    const invalidGuards = invalidCurrentnessGuards([...this.currentnessGuardsByKey.values()]);
    if (invalidGuards.length > 0) {
      throw new SemanticRuntimeAnalysisCurrentnessError({
        message: `Computation run ${this.computationId}@${this.runSequence} has revoked currentness guards: `
          + invalidGuards.map((guard) => guard.guardKey).join(', '),
        reason: 'computation-currentness-changed',
        invalidGenerationKeys: invalidGuards.map((guard) => guard.guardKey),
      });
    }
    this.publications.requireCurrent();
  }

  read(handle: KernelRecordHandle): KernelStoreRecord | null {
    this.requireCurrent();
    const result = this.publications.readRecordWithRevision(handle);
    if (this.phase === ComputationRunPhase.Preparing && result.committedRevision != null) {
      this.observe(new ComputationRecordRead(
        this.store,
        handle,
        result.committedRevision.mutationOrdinal,
        result.committedRevision.lifetimeOrdinal,
      ));
    } else if (this.phase === ComputationRunPhase.Preparing && result.stagedRevision != null) {
      this.observeStagedRevision(result.stagedRevision);
    }
    return result.value;
  }

  readAllRecords(): readonly KernelStoreRecord[] {
    this.requireCurrent();
    const records = this.publications.readAllRecords();
    if (this.phase === ComputationRunPhase.Preparing) {
      const inputs = this.committedRecordInputs(records);
      this.observeOpenRead(new ComputationChildOpenRead(
        ComputationOpenReadKind.AllRecords,
        ComputationOpenReadKind.AllRecords,
        'Whole-kernel record enumeration has no domain-owned membership revision.',
        inputs.minimumLifetimeOrdinal,
        inputs.handles,
      ));
    }
    return records;
  }

  readSourceFileAddressesByFileName(fileName: string): readonly SourceFileAddress[] {
    this.requireCurrent();
    const records = this.publications.readSourceFileAddressesByFileName(fileName);
    if (this.phase === ComputationRunPhase.Preparing) {
      const inputs = this.committedRecordInputs(records);
      this.observeOpenRead(new ComputationChildOpenRead(
        `${ComputationOpenReadKind.SourceFileIndex}:${fileName}`,
        ComputationOpenReadKind.SourceFileIndex,
        `Source-file address membership for ${fileName} has no path-owned revision.`,
        inputs.minimumLifetimeOrdinal,
        inputs.handles,
      ));
    }
    return records;
  }

  readMaterializations(): readonly MaterializationRecord[] {
    this.requireCurrent();
    const records = this.publications.readMaterializations();
    if (this.phase === ComputationRunPhase.Preparing) {
      const inputs = this.committedRecordInputs(records);
      this.observeOpenRead(new ComputationChildOpenRead(
        ComputationOpenReadKind.Materializations,
        ComputationOpenReadKind.Materializations,
        'Whole-kernel materialization enumeration has no domain-owned membership revision.',
        inputs.minimumLifetimeOrdinal,
        inputs.handles,
      ));
    }
    return records;
  }

  readMaterializationsByOwner(ownerHandle: MaterializationOwnerHandle): readonly MaterializationRecord[] {
    this.requireCurrent();
    const snapshot = this.publications.readMaterializationOwnerCandidate(ownerHandle);
    if (this.phase === ComputationRunPhase.Preparing) {
      this.committedRecordInputs(snapshot.committedRecords);
      for (const record of snapshot.stagedRecords) {
        const revision = this.publications.readStagedRevision(KernelPublicationSurface.Record, record.handle);
        if (revision == null) {
          throw new Error(`Candidate materialization ${record.handle} has no staged revision.`);
        }
        this.observeStagedRevision(revision);
      }
      this.observe(new ComputationMaterializationOwnerRead(
        this.store,
        ownerHandle,
        snapshot.excludedRecordHandles,
        snapshot.committedRecords.map((record) => record.handle),
      ));
    }
    return snapshot.records;
  }

  private readProjectedMaterializationsByOwner(
    ownerHandle: MaterializationOwnerHandle,
  ): readonly MaterializationRecord[] {
    if (this.phase === ComputationRunPhase.Finished) {
      return this.store.readMaterializationsByOwner(ownerHandle);
    }
    this.requireCurrent();
    return this.publications.previewMaterializationOwnerCandidate(ownerHandle).records;
  }

  readProductDetail<TDetail>(slot: ProductDetailSlot<TDetail>, productHandle: ProductHandle): TDetail | null {
    this.requireCurrent();
    const result = this.publications.readProductDetailWithRevision(slot, productHandle);
    if (this.phase === ComputationRunPhase.Preparing && result.committedRevision != null) {
      this.observe(new ComputationProductDetailRead(
        this.store,
        productHandle,
        slot.detailKind,
        result.committedRevision.actualKind,
        result.committedRevision.mutationOrdinal,
        result.committedRevision.lifetimeOrdinal,
      ));
    } else if (this.phase === ComputationRunPhase.Preparing && result.stagedRevision != null) {
      this.observeStagedRevision(result.stagedRevision);
    }
    return result.value;
  }

  private readProjectedProductDetail<TDetail>(
    slot: ProductDetailSlot<TDetail>,
    productHandle: ProductHandle,
  ): TDetail | null {
    if (this.phase === ComputationRunPhase.Finished) {
      return this.store.readProductDetail(slot, productHandle);
    }
    this.requireCurrent();
    return this.publications.readProductDetail(slot, productHandle);
  }

  readHotDetail<TDetail>(slot: HotDetailSlot<TDetail>, handle: HotDetailHandle): TDetail | null {
    this.requireCurrent();
    const result = this.publications.readHotDetailWithRevision(slot, handle);
    if (this.phase === ComputationRunPhase.Preparing && result.committedRevision != null) {
      this.observe(new ComputationHotDetailRead(
        this.store,
        handle,
        slot.detailKind,
        result.committedRevision.actualKind,
        result.committedRevision.mutationOrdinal,
        result.committedRevision.lifetimeOrdinal,
      ));
    } else if (this.phase === ComputationRunPhase.Preparing && result.stagedRevision != null) {
      this.observeStagedRevision(result.stagedRevision);
    }
    return result.value;
  }

  markObservation(): KernelStoreObservationMarker {
    this.requireCurrent();
    return this.publications.markObservation();
  }

  readKernelCountSnapshot(): SemanticRuntimeKernelCountSnapshot {
    this.requireCurrent();
    return this.publications.readKernelCountSnapshot();
  }

  readDensitySince(marker: KernelStoreObservationMarker): KernelStoreDensityDelta {
    this.requireCurrent();
    return this.publications.readDensitySince(marker);
  }

  readDetailDensitySince(marker: KernelStoreObservationMarker): KernelStoreDetailDensityDelta {
    this.requireCurrent();
    return this.publications.readDetailDensitySince(marker);
  }

  observe(read: ComputationRead): void {
    this.requirePreparing();
    const sealed = SealedComputationRead.from(read);
    registerComputationRead(this.readsByKey, sealed, `Computation ${this.computationId}`);
    registerComputationRead(
      this.activeChild.readsByKey,
      sealed,
      `Computation child ${this.activeChild.childId}`,
    );
  }

  /** Guard atomic admission without registering a semantic read or reverse-reader edge. */
  guardCurrent(guardKey: string, authority: GenerationAuthority): void {
    this.requirePreparing();
    if (guardKey.trim().length === 0) {
      throw new Error('Computation currentness guard keys must not be empty.');
    }
    authority.requireCurrent();
    const existing = this.currentnessGuardsByKey.get(guardKey);
    if (existing != null) {
      if (!existing.belongsTo(authority)) {
        throw new Error(`Computation currentness guard ${guardKey} has more than one authority in the same run.`);
      }
      return;
    }
    this.currentnessGuardsByKey.set(guardKey, new ComputationCurrentnessGuard(guardKey, authority));
  }

  private currentnessGuardsAreCurrent(): boolean {
    return [...this.currentnessGuardsByKey.values()].every((guard) => guard.isCurrent());
  }

  publish(plan: KernelPublicationPlan): void {
    this.requirePreparing();
    for (const read of this.publications.publishFrom(this.activeChild.childId, plan)) {
      this.observeStagedRevision(read);
    }
  }

  /** Record that the active child consumed another completed child's complete in-memory domain result. */
  observeChildResult(locus: ComputationLocus): void {
    this.requirePreparing();
    const capturedLocus = snapshotComputationLocus(locus);
    const producerChildId = computationChildId(this.computationId, capturedLocus);
    if (producerChildId === this.activeChild.childId) {
      throw new Error(`Computation child ${producerChildId} cannot consume its own complete result.`);
    }
    const producer = this.childrenById.get(producerChildId) ?? null;
    if (
      producer == null
      || producer.activeScopeDepth > 0
      || (producer.carriedState == null && !producer.hasCompletedPreparation)
    ) {
      throw new Error(`Computation child ${producerChildId} has no completed result in this candidate.`);
    }
    producer.resultFrozen = true;
    this.activeChild.resultDependenciesByProducerId.set(
      producerChildId,
      new ComputationChildResultDependency(producerChildId),
    );
  }

  /** Carry one exact prior singleton child when every dependency still denotes a retained candidate value. */
  tryCarryChild(
    locus: ComputationLocus,
    rebaseRead: ComputationReadRebaser | null = null,
  ): ComputationChildCarry | null {
    return this.tryReuseChild(locus, rebaseRead, false);
  }

  /**
   * Keep the normalized output of a closed writer installed. This is still one
   * candidate under one publication fence. Missing proof declines before staging;
   * mutable detail slots still follow the ordinary comparison and binding protocol.
   */
  tryInstallChild(
    locus: ComputationLocus,
    rebaseRead: ComputationReadRebaser | null = null,
  ): ComputationChildCarry | null {
    return this.tryReuseChild(locus, rebaseRead, true);
  }

  // Each reuse probe and the final transition refer to this run's exact
  // predecessor, not the registry's newest generation. Index it once.
  private predecessorChildren(): ReadonlyMap<ComputationChildId, ComputationChildState> {
    return this.priorChildren ??= new Map(this.previousState?.children.map(child => [child.childId, child]));
  }

  private independentPredecessor(locus: ComputationLocus): ComputationChildState | null {
    const id = computationChildId(this.computationId, locus);
    const child = this.predecessorChildren().get(id);
    // A computed result or candidate value from another child would require
    // a separate equivalence proof. Structural links are checked on publish.
    return child?.role === ComputationChildRole.Declared && child.scc.kind === ComputationChildSccKind.Singleton
      && child.hasOnlyRevisionedReads && !child.candidateReads.length && !child.resultDependencies.length
      && !child.reads.some(read => SealedComputationRead.sourceOf(read) instanceof ComputationMaterializationOwnerRead)
      ? child : null;
  }

  private childStarted(child: MutableComputationChild): boolean {
    return child.carriedState != null || child.hasCompletedPreparation || child.resultFrozen
      || child.activeScopeDepth > 0 || child.readsByKey.size > 0 || child.stagedReadsByKey.size > 0
      || child.structuralReferencesByKey.size > 0 || child.resultDependenciesByProducerId.size > 0
      || child.openReadsByKey.size > 0 || this.publications.hasStagedActivityFrom(child.childId);
  }

  /** @internal Domain inputs of the exact prior writer, not a way to
   * recover or authorize any of its kernel reads. */
  previousChildReads(locus: ComputationLocus): readonly ComputationRead[] | null {
    this.requirePreparing();
    const prior = this.independentPredecessor(snapshotComputationLocus(locus));
    if (!prior) return null;
    return prior.reads.map(read => SealedComputationRead.sourceOf(read))
      .filter(read => !SealedComputationRead.hasKernelRebaseAuthority(read));
  }

  /** @internal Incrementally execute a domain writer with unchanged output
   * membership. The domain owns the derivation of the new payload from the
   * enumerated input changes. The kernel checks the remaining inputs, exact
   * ownership and normal publication. This is NOT a child carry: downstream
   * readers of the old result cannot assume that result is still available. */
  tryReissueChild(
    locus: ComputationLocus,
    replacements: KernelPublicationPlan,
    changed: readonly { readonly before: ComputationRead; readonly after: ComputationRead }[],
    additional: readonly ComputationRead[],
    rebaseRead: (read: ComputationRead) => ComputationRead | null | undefined,
  ): boolean {
    this.requirePreparing();
    const key = snapshotComputationLocus(locus);
    const prior = this.independentPredecessor(key);
    if (!prior || !this.hasClosedWriters(prior)) return false;
    const outputs = outputMembers(prior);
    const child = this.childrenById.get(prior.childId);
    if ((child && this.childStarted(child)) || !this.outputsAreUnclaimed(outputs)
      || outputs.some(output => this.registry.childProducerFor(output.readKey) !== prior.childId)) return false;

    const inputs = new Map<string, SealedComputationRead>();
    const include = (next: SealedComputationRead): boolean => {
      const current = inputs.get(next.readKey) ?? this.readsByKey.get(next.readKey);
      if (current && (current.domain !== next.domain || current.observedRevision !== next.observedRevision
        || SealedComputationRead.sourceOf(current) !== SealedComputationRead.sourceOf(next))) return false;
      if (!inputs.has(next.readKey)) inputs.set(next.readKey, next);
      return true;
    };
    // Preflight under the same mutation exclusion as an exact rebase. No
    // candidate writes, occupied child or accepted dependency on refusal.
    this.carryReadRebaseActive = true;
    let unchanged: KernelProspectiveCarryReadView | null;
    try {
      const updates = new Map(changed.map(({ before, after }) => [before, after]));
      if (updates.size !== changed.length) return false;
      for (const read of prior.reads) {
        const source = SealedComputationRead.sourceOf(read);
        const replacement = updates.get(source);
        if (replacement) {
          if (SealedComputationRead.hasKernelRebaseAuthority(source)
            || SealedComputationRead.hasKernelRebaseAuthority(SealedComputationRead.sourceOf(replacement))) return false;
          const next = SealedComputationRead.from(replacement);
          if (next.domain !== read.domain || next.readKey !== read.readKey || !include(next)) return false;
          // An already observed upstream generation is the very same
          // validator (checked by include), not a new proof obligation
          // here. Both the writer and its caller still pay at commit.
          if (!this.readsByKey.has(next.readKey) && !next.validate().isCurrent) return false;
          updates.delete(source);
        } else {
          const existing = this.readsByKey.get(read.readKey);
          const equivalent = existing?.domain === read.domain && existing.observedRevision === read.observedRevision
            ? existing : null;
          const next = SealedComputationRead.rebase(read, rebaseRead, equivalent);
          if (!next || !include(next)) return false;
        }
      }
      if (updates.size) return false;
      for (const read of additional) {
        const next = SealedComputationRead.from(read);
        if (SealedComputationRead.hasKernelRebaseAuthority(SealedComputationRead.sourceOf(next))
          || !include(next) || (!this.readsByKey.has(next.readKey) && !next.validate().isCurrent)) return false;
      }
      // Validation can synchronously publish another generation. Check
      // before looking up any prior payload in the now-current store.
      this.carryReadRebaseActive = false;
      this.requirePreparing();
      this.carryReadRebaseActive = true;
      unchanged = this.publications.prepareReissue(outputs, replacements);
    } finally {
      this.carryReadRebaseActive = false;
    }
    if (!unchanged) return false;
    this.withChild(key, () => {
      for (const read of inputs.values()) this.observe(read);
      this.publish(replacements);
      this.publications.carryFrom(prior.childId, unchanged);
    });
    return true;
  }

  private tryReuseChild(
    locus: ComputationLocus,
    rebaseRead: ComputationReadRebaser | null,
    install: boolean,
  ): ComputationChildCarry | null {
    this.requirePreparing();
    const capturedLocus = snapshotComputationLocus(locus);
    const childId = computationChildId(this.computationId, capturedLocus);
    if (childId === this.activeChild.childId) {
      throw new Error(`Computation child ${childId} cannot carry itself.`);
    }
    const previous = this.predecessorChildren().get(childId);
    if (
      previous == null
      || previous.role !== ComputationChildRole.Declared
      || previous.scc.kind !== ComputationChildSccKind.Singleton
      || !previous.hasOnlyRevisionedReads
    ) {
      return null;
    }

    const child = this.childFor(capturedLocus, ComputationChildRole.Declared);
    if (this.childStarted(child)) {
      throw new Error(`Computation child ${child.childId} cannot be carried after candidate work has started.`);
    }
    const beforeRebase = this.publications.markObservation();
    if (!this.outputsAreUnclaimed(outputMembers(previous))) return null;
    if (install && !this.hasClosedWriters(previous)) return null;
    const rebasedStructuralReferences = this.rebaseStructuralDependencies(previous.structuralDependencies);
    if (rebasedStructuralReferences == null) return null;
    const rebasedResultProducers = this.rebaseResultDependencies(previous.resultDependencies);
    if (rebasedResultProducers == null) return null;

    const rebaseContext = this.publications.createProspectiveCarryReadView(
      previous.outputs,
    );
    const rebasedReads: SealedComputationRead[] = [];
    for (const read of previous.reads) {
      const source = SealedComputationRead.sourceOf(read);
      const rebased = source instanceof ComputationMaterializationOwnerRead
        ? this.rebaseMaterializationOwnerRead(source, previous)
        : this.rebaseCarryRead(read, rebaseRead, rebaseContext);
      if (rebased == null) return null;
      rebasedReads.push(SealedComputationRead.from(rebased));
    }

    if (this.childStarted(child)) {
      throw new Error(`Computation child ${child.childId} changed while its carry reads were being rebased.`);
    }
    // Every newly staged record or detail advances this candidate's marker.
    // If rebasing staged nothing, the first occupancy check still holds.
    if (this.publications.markObservation().nextMutationOrdinal !== beforeRebase.nextMutationOrdinal
      && !this.outputsAreUnclaimed(outputMembers(previous))) return null;

    const rebasedCandidateReads: KernelStagedEntryRevision[] = [];
    const retainedDependencyReadKeys = new Set<string>();
    const retainedDependencyOutputs: KernelPublicationEntryDescriptor[] = [];
    for (const read of previous.candidateReads) {
      if (read.state === ComputationCandidateReadState.Absent) {
        if (!this.publications.isCandidateEntryAbsent(read.surface, read.handle)) return null;
        rebasedCandidateReads.push(KernelStagedEntryRevision.absent(read.surface, read.handle));
        continue;
      }
      const current = this.publications.readStagedRevision(read.surface, read.handle);
      if (
        current == null
        || read.actualKind == null
        || current.writerId !== read.producerChildId
        || current.actualKind !== read.actualKind
      ) {
        return null;
      }
      rebasedCandidateReads.push(current);
      retainedDependencyReadKeys.add(read.readKey);
      retainedDependencyOutputs.push({
        surface: read.surface,
        handle: read.handle,
        detailKind: read.actualKind,
      });
    }

    for (const output of previous.outputs) {
      if (this.registry.childProducerFor(output.readKey) !== previous.childId) return null;
    }
    // Preview the child's own frozen record suffix together, even for an
    // ordinary carry. The store verifies its identity and lifetime after
    // deciding all dependencies and details. A mixed order stays scalar.
    // Only an installation may omit those records from the final plan.
    const records = previous.outputs.reduce((n, output) => n + Number(output.surface === KernelPublicationSurface.Record), 0);
    const installedCount = install ? records : 0;
    const suffix = records > 0 && previous.outputs.findIndex(
      output => output.surface === KernelPublicationSurface.Record,
    ) === previous.outputs.length - records;
    const targets = suffix ? previous.outputs.slice(0, -records) : previous.outputs;
    const preview = this.previewCarryDecisions(
      this.publications.toDecisionPreviewCandidate(
        `preview:${this.computationId}:run:${this.runSequence}:child:${child.childId}`,
        [...retainedDependencyOutputs, ...targets],
        rebaseContext,
        suffix,
      ),
    );
    if (preview.some((decision) => decision.decision !== KernelPublicationDecisionKind.Retain)) return null;

    // Complete every fallible map merge before carry mutates the staged publication. A caught conflict must not leave
    // commit-capable carried outputs without the dependency evidence that justified them.
    const carriedChildReads = new Map(child.readsByKey);
    for (const sealed of rebasedReads) {
      // Check the existing run without copying all prior siblings' reads. The child map
      // also catches conflicts between two reads in this batch before anything is staged.
      requireCompatibleComputationRead(this.readsByKey, sealed, `Computation ${this.computationId}`);
      registerComputationRead(carriedChildReads, sealed, `Computation child ${child.childId}`);
    }
    const carriedStagedReads = new Map(child.stagedReadsByKey);
    for (const revision of rebasedCandidateReads) {
      registerStagedEntryRevision(carriedStagedReads, child.childId, revision);
    }

    this.publications.carryFrom(child.childId, rebaseContext, install);
    child.installedRecordCount = installedCount;
    for (const read of rebasedReads) {
      const source = SealedComputationRead.sourceOf(read);
      if (source instanceof ComputationMaterializationOwnerRead) {
        this.publications.observeMaterializationOwner(source.ownerHandle);
      }
    }
    for (const read of rebasedReads) this.readsByKey.set(read.readKey, read);
    for (const [readKey, read] of carriedChildReads) child.readsByKey.set(readKey, read);
    for (const [readKey, read] of carriedStagedReads) child.stagedReadsByKey.set(readKey, read);
    for (const reference of rebasedStructuralReferences) {
      child.structuralReferencesByKey.set(reference.key, reference);
    }
    for (const dependency of previous.resultDependencies) {
      child.resultDependenciesByProducerId.set(dependency.producerChildId, dependency);
    }
    for (const producer of rebasedResultProducers) {
      producer.resultFrozen = true;
    }
    child.carriedState = previous;
    for (const readKey of retainedDependencyReadKeys) child.carriedCandidateReadKeys.add(readKey);
    this.hasExplicitChildren = true;
    return new ComputationChildCarry(previous, rebasedReads);
  }

  private hasClosedWriters(previous: ComputationChildState): boolean {
    // A previous app's child is not an external input. Same-app dependencies
    // must already have been carried under their exact original writer.
    for (const dep of [...previous.structuralDependencies, ...previous.candidateReads]) {
      const producer = dep.producerChildId;
      if (producer == null) continue;
      if (this.registry.childProducerFor(dep.readKey) !== producer) return false;
      if (this.registry.producerFor(dep.readKey) !== this.computationId) continue;
      if (this.childrenById.get(producer)?.carriedState == null
        || this.publications.readStagedRevision(dep.surface, dep.handle)?.writerId !== producer) return false;
    }
    return true;
  }

  private rebaseCarryRead(
    read: ComputationRead,
    rebaseRead: ComputationReadRebaser | null,
    context: ComputationReadRebaseContext,
  ): SealedComputationRead | null {
    const currentCandidateRead = this.readsByKey.get(read.readKey) ?? null;
    const currentEquivalent = (
      currentCandidateRead?.domain === read.domain
      && currentCandidateRead.observedRevision === read.observedRevision
    ) ? currentCandidateRead : null;
    if (this.carryReadRebaseActive) {
      throw new Error(`Computation run ${this.computationId}@${this.runSequence} is already rebasing a carry read.`);
    }
    this.carryReadRebaseActive = true;
    try {
      return SealedComputationRead.rebase(
        read,
        rebaseRead == null ? null : (candidate) => rebaseRead(candidate, context),
        currentEquivalent,
      );
    } finally {
      this.carryReadRebaseActive = false;
    }
  }

  private previewCarryDecisions(
    candidate: KernelPublicationDecisionPreviewCandidate,
  ): readonly KernelPublicationDecision[] {
    if (this.carryDecisionPreviewActive) {
      throw new Error(`Computation run ${this.computationId}@${this.runSequence} is already previewing child carry.`);
    }
    this.carryDecisionPreviewActive = true;
    try {
      return this.registry.previewRunPublicationDecisions(this, candidate);
    } finally {
      this.carryDecisionPreviewActive = false;
    }
  }

  private outputsAreUnclaimed(outputs: readonly ComputationOutput[]): boolean {
    return outputs.every((output) =>
      this.publications.readStagedRevision(output.surface, output.handle) == null,
    );
  }

  private rebaseStructuralDependencies(
    dependencies: readonly ComputationStructuralDependency[],
  ): readonly KernelDetailReference[] | null {
    const rebased: KernelDetailReference[] = [];
    for (const dependency of dependencies) {
      const actualKind = this.structuralDependencyKind(dependency.surface, dependency.handle);
      if (
        actualKind == null
        || (dependency.requiredDetailKind != null && dependency.requiredDetailKind !== actualKind)
      ) {
        return null;
      }
      rebased.push(dependency.reference);
    }
    return rebased;
  }

  private rebaseResultDependencies(
    dependencies: readonly ComputationChildResultDependency[],
  ): readonly MutableComputationChild[] | null {
    const producers: MutableComputationChild[] = [];
    for (const dependency of dependencies) {
      const producer = this.childrenById.get(dependency.producerChildId) ?? null;
      if (
        producer?.carriedState == null
        || producer.activeScopeDepth > 0
      ) {
        return null;
      }
      producers.push(producer);
    }
    return producers;
  }

  private structuralDependencyKind(
    surface: KernelPublicationSurface,
    handle: string,
  ): string | null {
    const staged = this.publications.readStagedRevision(surface, handle);
    if (staged != null) {
      return staged.actualKind;
    }
    if (this.publications.isCandidateEntryAbsent(surface, handle)) {
      return null;
    }
    switch (surface) {
      case KernelPublicationSurface.Record:
        return this.store.read(handle as KernelRecordHandle)?.kind ?? null;
      case KernelPublicationSurface.ProductDetail:
        return this.store.productDetails.readEntry(handle as ProductHandle)?.slot.detailKind ?? null;
      case KernelPublicationSurface.HotDetail:
        return this.store.hotDetails.readEntry(handle as HotDetailHandle)?.slot.detailKind ?? null;
    }
  }

  private rebaseMaterializationOwnerRead(
    read: ComputationMaterializationOwnerRead,
    previous: ComputationChildState,
  ): ComputationMaterializationOwnerRead | null {
    const expectedHandles = new Set(read.observedRecordHandles);
    for (const candidateRead of previous.candidateReads) {
      if (
        candidateRead.state !== ComputationCandidateReadState.Present
        || candidateRead.surface !== KernelPublicationSurface.Record
      ) {
        continue;
      }
      const record = this.store.read(candidateRead.handle as KernelRecordHandle);
      if (record?.kind === 'materialization-record' && record.ownerHandle === read.ownerHandle) {
        expectedHandles.add(record.handle);
      }
    }
    const current = this.publications.previewMaterializationOwnerCandidate(read.ownerHandle);
    const currentHandles = current.records.map((record) => record.handle);
    if (!sameSortedStrings([...expectedHandles], currentHandles)) {
      return null;
    }
    return new ComputationMaterializationOwnerRead(
      this.store,
      read.ownerHandle,
      current.excludedRecordHandles,
      current.committedRecords.map((record) => record.handle),
    );
  }

  commit(): ComputationCommitResult {
    this.assertPreparing();
    this.requireNoActiveChildScope('commit');
    this.requireHealthy();
    this.phase = ComputationRunPhase.Committing;
    let committed = false;
    try {
      const candidate = this.publications.seal(
        `computation:${this.computationId}:run:${this.runSequence}`,
      );
      this.publications.prepareCandidateBindingsForCommit();
      const reads = this.readsForCommit(candidate);
      const result = this.registry.commitRun(
        this,
        reads,
        [...this.currentnessGuardsByKey.values()],
        this.openReadsForCommit(),
        this.minimumConsumedLifetimeOrdinal(reads),
        candidate,
      );
      committed = result.state === ComputationCommitState.Committed;
      return result;
    } finally {
      this.finish(committed);
    }
  }

  /** Finish a prepared run without publishing when domain preparation cannot produce a complete candidate. */
  abort(): void {
    this.assertPreparing();
    this.requireNoActiveChildScope('abort');
    this.finish(false);
  }

  private finish(committed: boolean): void {
    try {
      this.publications.finishCandidateBindings(committed);
    } finally {
      this.domainReadProjectionAuthority.finish(committed);
      this.phase = ComputationRunPhase.Finished;
      // Compiler products can outlive their creating run. Only preparation
      // and the final child transition need the whole predecessor; leave
      // the registry, overlapping candidates and explicit carries untouched.
      this.previousState = null;
      this.priorChildren = null;
      this.registry.finishRun(this);
    }
  }

  private assertPreparing(): void {
    this.assertCarryReadRebaseInactive();
    if (this.phase !== ComputationRunPhase.Preparing) {
      throw new Error(`Computation run ${this.computationId}@${this.runSequence} is no longer preparing.`);
    }
  }

  private assertCarryReadRebaseInactive(): void {
    if (this.carryReadRebaseActive) {
      throw new Error(
        `Computation run ${this.computationId}@${this.runSequence} cannot be used while a carry read is rebasing.`,
      );
    }
    if (this.carryDecisionPreviewActive) {
      throw new Error(
        `Computation run ${this.computationId}@${this.runSequence} cannot be used during child-carry decision preview.`,
      );
    }
  }

  private requirePreparing(): void {
    this.assertPreparing();
    this.requireCurrent();
  }

  private requireHealthy(): void {
    if (this.childFailure != null) {
      throw this.childFailure;
    }
  }

  private requireNoActiveChildScope(operation: string): void {
    if (this.activeChildScopeDepth > 0) {
      throw new Error(
        `Computation run ${this.computationId}@${this.runSequence} cannot ${operation} inside an active child scope.`,
      );
    }
  }

  /** Build final child manifests against the store's authoritative outer publication decisions. */
  prepareChildCommit(
    candidate: SealedKernelPublicationCandidate,
    decisions: readonly KernelPublicationDecision[],
  ): ComputationChildPreparation {
    // Only carried outputs and their candidate reads need a decision lookup.
    // A read can be another child's output; collected evidence must cover both.
    const carry = new Map<string, { output?: ComputationOutput; decision?: KernelPublicationDecisionKind }>();
    const installed = new Map<KernelRecordHandle, ComputationOutput>();
    for (const child of this.childrenById.values()) {
      if (child.carriedState == null) continue;
      for (const output of child.carriedState.outputs) {
        if (child.installedRecordCount && output.surface === KernelPublicationSurface.Record) {
          const handle = output.handle as KernelRecordHandle;
          const revision = candidate.readStagedRevision(output.surface, handle);
          if (!candidate.installedRecordRevisions.has(handle) || installed.has(handle)
            || revision?.writerId !== child.childId || revision.actualKind !== output.detailKind) {
            throw new Error(`Installed output ${output.readKey} lost its carried writer.`);
          }
          installed.set(handle, output);
        } else {
          carry.set(output.readKey, { output });
        }
      }
      for (const key of child.carriedCandidateReadKeys) {
        if (!carry.has(key)) carry.set(key, {});
      }
    }
    const outputsByChild = new Map<ComputationChildId, ComputationOutput[]>();
    const outputOwnerByReadKey = new Map<string, ComputationChildId>();
    const outputs: ComputationOutput[] = [];
    if (installed.size !== candidate.installedRecordRevisions.size) {
      throw new Error('Installed record partition does not match the candidate.');
    }
    // Prior record order controls stable collation ties, even when children
    // are visited in a different order. Null consumes one physical decision.
    const installedOrder = installed.size > 0
      ? this.previousState!.publication.recordHandles.map(handle => installed.get(handle) ?? null)
      : [];
    let physical = 0;
    for (let i = 0; i < decisions.length + installed.size; i++) {
      const stationary = installedOrder[i];
      if (stationary) {
        outputs.push(stationary);
        const writer = requiredCandidateWriter(candidate, stationary.surface, stationary.handle);
        outputOwnerByReadKey.set(stationary.readKey, writer);
        const tracked = carry.get(stationary.readKey);
        if (tracked) tracked.decision = KernelPublicationDecisionKind.Retain;
        continue;
      }
      const decision = decisions[physical++]!;
      const carried = carry.size > 0 ? carry.get(computationOutputReadKey(decision.surface, decision.handle)) : undefined;
      if (carried) carried.decision = decision.decision;
      if (decision.decision === KernelPublicationDecisionKind.Withdraw) {
        continue;
      }
      const revision = candidate.readStagedRevision(decision.surface, decision.handle);
      if (revision?.writerId == null || revision.actualKind !== decision.detailKind) {
        throw new Error(`Admitted output ${decision.handle} has no coherent staged writer revision.`);
      }
      const carriedOutput = carried?.output;
      const output = carriedOutput?.surface === decision.surface
        && carriedOutput.handle === decision.handle
        && carriedOutput.detailKind === decision.detailKind
        && decision.decision === KernelPublicationDecisionKind.Retain
        ? carriedOutput
        : new ComputationOutput(decision.surface, decision.handle, decision.detailKind);
      outputs.push(output);
      const child = this.childrenById.get(revision.writerId);
      if (child == null) {
        throw new Error(`Admitted output ${output.readKey} names unknown child writer ${revision.writerId}.`);
      }
      const existingOwner = outputOwnerByReadKey.get(output.readKey);
      if (existingOwner != null && existingOwner !== child.childId) {
        throw new Error(`Admitted output ${output.readKey} has multiple child writers.`);
      }
      outputOwnerByReadKey.set(output.readKey, child.childId);
    }

    // Partition in decision order so that a stable sort of any child retains
    // exactly its subsequence of the outer order, including collation ties.
    for (const output of outputs) {
      const owner = outputOwnerByReadKey.get(output.readKey)!;
      const childOutputs = outputsByChild.get(owner) ?? [];
      childOutputs.push(output);
      outputsByChild.set(owner, childOutputs);
    }

    this.registerPublicationStructuralDependencies(candidate, outputOwnerByReadKey);
    const invalidReads: ComputationInvalidRead[] = [];
    const resultProducerIds = new Set([...this.childrenById.values()].flatMap((child) =>
      [...child.resultDependenciesByProducerId.keys()]
    ));
    const prepared = [...this.childrenById.values()].map((child): PreparedComputationChild => {
      const reads = [...child.readsByKey.values()].filter((read) => {
        const outputOwner = outputOwnerByReadKey.get(read.readKey) ?? null;
        if (outputOwner == null) {
          return true;
        }
        if (outputOwner === child.childId) {
          return false;
        }
        invalidReads.push(new ComputationInvalidRead(
          read.readKey,
          'computation-child-external-read',
          read.observedRevision,
          `candidate-output:${outputOwner}`,
          ['candidate-writer'],
        ));
        return false;
      });
      const candidateReads = [...child.stagedReadsByKey.values()].flatMap((observed) => {
        const current = candidate.readStagedRevision(observed.surface, observed.handle);
        if (
          current?.writerId === child.childId
          && (observed.writerId == null || observed.writerId === child.childId)
        ) {
          return [];
        }
        if (!sameStagedEntryRevision(observed, current)) {
          invalidReads.push(new ComputationInvalidRead(
            computationStagedReadKey(observed),
            'computation-child-staged-read',
            stagedEntryRevisionLabel(observed),
            stagedEntryRevisionLabel(current),
            stagedEntryChangedFacets(observed, current),
          ));
          return [];
        }
        if (stagedEntryIsAbsent(observed)) {
          if (!this.publications.isCandidateEntryAbsent(observed.surface, observed.handle)) {
            invalidReads.push(new ComputationInvalidRead(
              computationStagedReadKey(observed),
              'computation-child-staged-read',
              stagedEntryRevisionLabel(observed),
              'foreign-committed-entry',
              ['existence'],
            ));
            return [];
          }
          return [new ComputationCandidateRead(
            observed.surface,
            observed.handle,
            null,
            ComputationCandidateReadState.Absent,
            null,
            null,
          )];
        }
        return observed.writerId === child.childId
          ? []
          : [new ComputationCandidateRead(
              observed.surface,
              observed.handle,
              observed.actualKind,
              ComputationCandidateReadState.Present,
              observed.writerId,
              requiredStagedReadMutationOrdinal(observed),
            )];
      });
      if (child.carriedState != null) {
        for (const output of child.carriedState.outputs) {
          if (child.installedRecordCount && output.surface === KernelPublicationSurface.Record) continue;
          const decision = carry.get(output.readKey)?.decision;
          if (decision !== KernelPublicationDecisionKind.Retain) {
            invalidReads.push(new ComputationInvalidRead(
              output.readKey,
              'computation-child-carried-output',
              KernelPublicationDecisionKind.Retain,
              decision ?? 'missing',
              ['publication-decision'],
            ));
          }
        }
        for (const readKey of child.carriedCandidateReadKeys) {
          const decision = carry.get(readKey)?.decision;
          if (decision !== KernelPublicationDecisionKind.Retain) {
            invalidReads.push(new ComputationInvalidRead(
              readKey,
              'computation-child-carried-dependency',
              KernelPublicationDecisionKind.Retain,
              decision ?? 'missing',
              ['publication-decision'],
            ));
          }
        }
      }
      return {
        child,
        reads: reads.sort((left, right) => left.readKey.localeCompare(right.readKey)),
        candidateReads: candidateReads.sort((left, right) => left.readKey.localeCompare(right.readKey)),
        structuralDependencies: [...child.structuralReferencesByKey.values()]
          .map((reference) => {
            const readKey = computationOutputReadKey(reference.surface, reference.handle);
            return new ComputationStructuralDependency(
              reference,
              outputOwnerByReadKey.get(readKey) ?? this.registry.childProducerFor(readKey),
            );
          })
          .sort((left, right) => left.readKey.localeCompare(right.readKey)),
        resultDependencies: [...child.resultDependenciesByProducerId.values()]
          .sort((left, right) => left.producerChildId.localeCompare(right.producerChildId)),
        openReads: [...child.openReadsByKey.values()].sort((left, right) => left.key.localeCompare(right.key)),
        outputs: outputsByChild.get(child.childId) ?? [],
      };
    }).filter((candidate) => {
      const hasContent = preparedComputationChildHasContent(candidate);
      if (this.hasExplicitPartition) {
        return candidate.child.role === ComputationChildRole.Remainder
          || resultProducerIds.has(candidate.child.childId)
          || hasContent;
      }
      return this.hasExplicitChildren && (resultProducerIds.has(candidate.child.childId) || hasContent);
    }).sort((left, right) => left.child.childId.localeCompare(right.child.childId));
    const sccByChildId = classifyComputationChildSccs(prepared);
    const states = prepared.map((candidate) => {
      const scc = requiredComputationChildScc(sccByChildId, candidate.child.childId);
      if (candidate.child.carriedState != null && scc.kind !== ComputationChildSccKind.Singleton) {
        invalidReads.push(new ComputationInvalidRead(
          candidate.child.childId,
          'computation-child-carried-topology',
          ComputationChildSccKind.Singleton,
          scc.kind,
          ['strongly-connected-component'],
        ));
      }
      return new ComputationChildState(
        candidate.child.childId,
        candidate.child.locus,
        candidate.child.role,
        scc,
        candidate.reads,
        candidate.candidateReads,
        candidate.structuralDependencies,
        candidate.resultDependencies,
        candidate.openReads,
        candidate.outputs,
      );
    });
    const currentById = new Map(states.map((state) => [state.childId, state]));
    const carriedIds = new Set(prepared
      .filter((candidate) => candidate.child.carriedState != null)
      .map((candidate) => candidate.child.childId));
    const previousChildren = this.previousState?.children ?? [];
    const previousIds = this.predecessorChildren();
    const transitions = [
      ...states.map((state) => new ComputationChildTransition(
        state.childId,
        state.locus,
        carriedIds.has(state.childId)
          ? ComputationChildTransitionKind.Carried
          : ComputationChildTransitionKind.Executed,
        previousIds.has(state.childId),
        this.requireChild(state.childId).installedRecordCount,
      )),
      ...previousChildren
        .filter((child) => !currentById.has(child.childId))
        .map((child) => new ComputationChildTransition(
          child.childId,
          child.locus,
          ComputationChildTransitionKind.Withdrawn,
          true,
        )),
    ].sort((left, right) => left.childId.localeCompare(right.childId));
    return new ComputationChildPreparation(
      states,
      transitions,
      invalidReads,
      outputs,
      Object.freeze(installedOrder),
    );
  }

  private childFor(locus: ComputationLocus, role: ComputationChildRole): MutableComputationChild {
    const capturedLocus = snapshotComputationLocus(locus);
    const childId = computationChildId(this.computationId, capturedLocus);
    const existing = this.childrenById.get(childId);
    if (existing != null) {
      if (existing.locus.summary !== capturedLocus.summary) {
        throw new Error(`Computation child ${childId} was reconciled with conflicting summaries.`);
      }
      if (existing.role !== role) {
        throw new Error(`Computation child ${childId} was reconciled with conflicting roles.`);
      }
      return existing;
    }
    const child = new MutableComputationChild(childId, capturedLocus, role);
    this.childrenById.set(childId, child);
    return child;
  }

  private observeStagedRevision(revision: KernelStagedEntryRevision): void {
    this.observeStagedRevisionForChild(this.activeChild, revision);
  }

  private observeStagedRevisionForChild(
    child: MutableComputationChild,
    revision: KernelStagedEntryRevision,
  ): void {
    registerStagedEntryRevision(child.stagedReadsByKey, child.childId, revision);
  }

  private observeOpenRead(read: ComputationChildOpenRead): void {
    const existing = this.activeChild.openReadsByKey.get(read.key);
    if (existing != null && (existing.kind !== read.kind || existing.summary !== read.summary)) {
      throw new Error(`Computation child ${this.activeChild.childId} reused aggregate read ${read.key} inconsistently.`);
    }
    this.activeChild.openReadsByKey.set(
      read.key,
      existing == null ? read : mergeComputationOpenRead(existing, read),
    );
  }

  private committedRecordInputs(records: readonly KernelStoreRecord[]): {
    readonly handles: readonly KernelRecordHandle[];
    readonly minimumLifetimeOrdinal: number | null;
  } {
    const handles: KernelRecordHandle[] = [];
    let minimumLifetimeOrdinal: number | null = null;
    for (const record of records) {
      if (this.publications.readStagedRevision(KernelPublicationSurface.Record, record.handle) != null) {
        continue;
      }
      const mutationOrdinal = this.store.readRecordRevision(record.handle);
      const lifetimeOrdinal = this.store.readRecordLifetimeOrdinal(record.handle);
      this.observe(new ComputationRecordRead(
        this.store,
        record.handle,
        mutationOrdinal,
        lifetimeOrdinal,
      ));
      handles.push(record.handle);
      minimumLifetimeOrdinal = maxOptionalOrdinal(
        minimumLifetimeOrdinal,
        lifetimeOrdinal,
      );
    }
    return { handles, minimumLifetimeOrdinal };
  }

  private minimumConsumedLifetimeOrdinal(reads: readonly ComputationRead[]): number | null {
    let lifetimeOrdinal = computationReadLifetimeOrdinal(reads);
    for (const child of this.childrenById.values()) {
      for (const read of child.openReadsByKey.values()) {
        lifetimeOrdinal = maxOptionalOrdinal(lifetimeOrdinal, read.minimumLifetimeOrdinal);
      }
    }
    return lifetimeOrdinal;
  }

  private openReadsForCommit(): readonly ComputationChildOpenRead[] {
    const readsByKey = new Map<string, ComputationChildOpenRead>();
    for (const child of this.childrenById.values()) {
      for (const read of child.openReadsByKey.values()) {
        const existing = readsByKey.get(read.key);
        readsByKey.set(read.key, existing == null ? read : mergeComputationOpenRead(existing, read));
      }
    }
    return [...readsByKey.values()].sort((left, right) => left.key.localeCompare(right.key));
  }

  /** The store has validated every endpoint and its kind against the prospective post-state.
   * Keep just the edges that leave their writer. A staged IfAbsent attempt can borrow a
   * detail, so only admitted outputs (not staged revisions) identify detail producers. */
  private registerPublicationStructuralDependencies(
    candidate: SealedKernelPublicationCandidate,
    owners: ReadonlyMap<string, ComputationChildId>,
  ): void {
    const record = KernelPublicationSurface.Record;
    const linkRecord = (child: MutableComputationChild, handle: KernelRecordHandle): void => {
      // Normalized rows cannot be borrowed. Most links stay in the same child;
      // inspect the sealed revision before allocating a durable reference.
      if (candidate.readStagedRevision(record, handle)?.writerId === child.childId) return;
      const reference = new KernelRecordReference(handle);
      child.structuralReferencesByKey.set(reference.key, reference);
    };
    const linkDetail = (
      surface: KernelPublicationSurface,
      handle: string,
      envelope: ProductHandle,
      references: readonly KernelDetailReference[],
    ): void => {
      const writer = owners.get(computationOutputReadKey(surface, handle));
      if (writer == null) return; // borrowed occupancy, not this run's payload
      const child = this.requireChild(writer);
      if (child.carriedState != null) return; // the carry already rebased its edges
      linkRecord(child, envelope);
      for (const reference of references) {
        const owner = reference.surface === record
          ? candidate.readStagedRevision(record, reference.handle)?.writerId
          : owners.get(computationOutputReadKey(reference.surface, reference.handle));
        if (owner !== writer) child.structuralReferencesByKey.set(reference.key, reference);
      }
    };
    for (const row of candidate.plan.batch.records) {
      const child = this.requireChild(requiredCandidateWriter(candidate, record, row.handle));
      if (child.carriedState != null) continue;
      for (const handle of referencedKernelRecordHandles(row)) linkRecord(child, handle);
    }
    for (const detail of candidate.plan.productDetails) {
      linkDetail(KernelPublicationSurface.ProductDetail, detail.productHandle, detail.productHandle, detail.references);
    }
    for (const detail of candidate.plan.hotDetails) {
      linkDetail(KernelPublicationSurface.HotDetail, detail.handle, detail.ownerProductHandle, detail.references);
    }
  }

  private readsForCommit(candidate: SealedKernelPublicationCandidate): readonly ComputationRead[] {
    const readsByKey = new Map(this.readsByKey);
    for (const attempt of candidate.productDetailAdmissionAttempts) {
      const snapshot = attempt.snapshot;
      const read = SealedComputationRead.from(new ComputationProductDetailRead(
        this.store,
        snapshot.productHandle,
        snapshot.detailKind,
        snapshot.committedRevision.actualKind,
        snapshot.committedRevision.mutationOrdinal,
        snapshot.committedRevision.lifetimeOrdinal,
      ));
      registerSupplementalRead(readsByKey, read, `Computation ${this.computationId}`);
      registerSupplementalRead(
        this.requireChild(attempt.writerId).readsByKey,
        read,
        `Computation child ${attempt.writerId}`,
      );
    }
    for (const attempt of candidate.hotDetailAdmissionAttempts) {
      const snapshot = attempt.snapshot;
      const read = SealedComputationRead.from(new ComputationHotDetailRead(
        this.store,
        snapshot.handle,
        snapshot.detailKind,
        snapshot.committedRevision.actualKind,
        snapshot.committedRevision.mutationOrdinal,
        snapshot.committedRevision.lifetimeOrdinal,
      ));
      registerSupplementalRead(readsByKey, read, `Computation ${this.computationId}`);
      registerSupplementalRead(
        this.requireChild(attempt.writerId).readsByKey,
        read,
        `Computation child ${attempt.writerId}`,
      );
    }
    return [...readsByKey.values()];
  }

  private requireChild(childId: ComputationChildId): MutableComputationChild {
    const child = this.childrenById.get(childId) ?? null;
    if (child == null) {
      throw new Error(`Computation candidate names unknown child writer ${childId}.`);
    }
    return child;
  }
}

/** Store-local registry for revision-validated computation runs and their complete committed closures. */
export class ComputationLifecycleRegistry implements KernelStoreComputationLifecycle {
  private readonly entriesByLocus = new Map<string, MutableComputationEntry>();
  private readonly entriesById = new Map<ComputationId, MutableComputationEntry>();
  private readonly readersByKey = new Map<string, Set<ComputationId>>();
  private readonly producerByKey = new Map<string, ComputationProducer>();
  private readonly childReadersByKey = new Map<string, Set<ComputationChildId>>();
  private nextComputationOrdinal = 1;
  private readonly publicationOwner = {};
  private readonly generationAuthorityOwner = {};

  constructor(private readonly store: KernelStore) {
    store.registerComputationLifecycle(this);
  }

  /** Number of logical computation loci retained by this registry, including retired-but-reusable loci. */
  readEntryCount(): number {
    return this.entriesById.size;
  }

  begin(locus: ComputationLocus): ComputationRun {
    const capturedLocus = snapshotComputationLocus(locus);
    const registryKey = computationLocusRegistryKey(capturedLocus);
    let entry = this.entriesByLocus.get(registryKey);
    if (entry == null) {
      const computationId = `computation:${this.nextComputationOrdinal++}` as ComputationId;
      entry = {
        computationId,
        locus: capturedLocus,
        runCurrentness: new GenerationCurrentnessClock(),
        committedCurrentness: new GenerationCurrentnessClock(),
        latestFinishedRunSequence: 0,
        state: null,
        admittedGenerationDomains: new Set(),
        latestTransition: null,
      };
      this.entriesByLocus.set(registryKey, entry);
      this.entriesById.set(computationId, entry);
    } else if (entry.locus.summary !== capturedLocus.summary) {
      throw new Error(`Computation locus ${registryKey} was reconciled with conflicting summaries.`);
    }
    const runSequence = entry.runCurrentness.advance();
    return new ComputationRun(
      this,
      this.store,
      entry.computationId,
      entry.locus,
      runSequence,
      entry.runCurrentness.capture(computationRunCurrentnessKey(entry.computationId)),
      entry.state,
      entry.state?.publication ?? KernelPublicationManifest.empty,
    );
  }

  /** Compare one run-local scheduling candidate through the owning store's final decision authority. */
  previewRunPublicationDecisions(
    run: ComputationRun,
    candidate: KernelPublicationDecisionPreviewCandidate,
  ): readonly KernelPublicationDecision[] {
    if (!run.candidateCurrentnessWitness.isCurrent()) {
      throw new SemanticRuntimeAnalysisCurrentnessError({
        message: `Cannot preview superseded computation run ${run.computationId}@${run.runSequence}.`,
        reason: 'computation-superseded',
        invalidGenerationKeys: [computationRunCurrentnessKey(run.computationId)],
      });
    }
    const entry = this.entriesById.get(run.computationId);
    if (entry == null) {
      throw new Error(`Cannot preview unknown computation run ${run.computationId}@${run.runSequence}.`);
    }
    return this.store.previewOwnedPublicationCandidateDecisions(
      entry.state?.publication ?? KernelPublicationManifest.empty,
      candidate,
      this.publicationOwner,
    );
  }

  readState(computationId: ComputationId): ComputationState | null {
    return this.entriesById.get(computationId)?.state ?? null;
  }

  /**
   * Project selected original reads through one exact committed generation and all explicitly linked upstream
   * computation generations.
   *
   * This is the safe extraction boundary for detached provenance such as source-world receipts. It deliberately does
   * not expose `ComputationState`, sealed wrappers, currentness clocks, publications, or domain object graphs. A
   * locally minted authority preserves nominal currentness when its admitted generation is superseded; structural or
   * foreign references cannot make that claim and fail as ordinary invariants.
   */
  readCommittedGenerationReadClosure<TRead extends ComputationRead>(
    generation: ComputationGenerationReference,
    select: (read: ComputationRead) => read is TRead,
  ): readonly TRead[] {
    const visitedGenerations = new Set<string>();
    // One slot per (domain, key). The first visit fixes order and revision;
    // subsequent visits supply the latest original observation in that slot.
    // Keep the revision separate from the caller-owned read. No serialized
    // identity or concatenation of arbitrary keys is needed on every edge.
    const indexesByDomain = new Map<string, Map<string, number>>();
    const selected: TRead[] = [];
    const revisions: string[] = [];

    const visit = (reference: ComputationGenerationReference): void => {
      const carriedAuthority = reference instanceof LifecycleComputationGenerationAuthority
        ? reference
        : null;
      const localAuthority = carriedAuthority?.belongsTo(this.generationAuthorityOwner) === true
        ? carriedAuthority
        : null;
      if (carriedAuthority != null && localAuthority == null) {
        throw new Error(
          `Cannot project uncommitted or unadmitted computation generation `
          + `${reference.computationId}@${reference.runSequence}.`,
        );
      }
      const generationKey = JSON.stringify([reference.computationId, reference.runSequence]);
      if (visitedGenerations.has(generationKey)) {
        return;
      }
      const entry = this.entriesById.get(reference.computationId) ?? null;
      const state = entry?.state ?? null;
      if (
        entry == null
        || state?.committedRunSequence !== reference.runSequence
        || entry.admittedGenerationDomains.size === 0
      ) {
        // Only an authority minted by this registry proves that this exact generation was once admitted. Its revoked
        // witness is an expected currentness race; foreign and structural references remain ordinary invariants.
        localAuthority?.requireCurrent();
        throw new Error(
          `Cannot project uncommitted or unadmitted computation generation `
          + `${reference.computationId}@${reference.runSequence}.`,
        );
      }
      requireGenerationCurrentness(state.currentnessWitness);
      visitedGenerations.add(generationKey);

      const openReads = [
        ...state.openReads,
        ...state.children.flatMap((child) => child.openReads),
      ];
      if (openReads.length > 0) {
        throw new Error(
          `Cannot project computation generation ${reference.computationId}@${reference.runSequence} `
          + `because its committed closure contains unresolved aggregate reads.`,
        );
      }

      const projectReads = (reads: readonly ComputationRead[]): void => {
        for (const sealedRead of reads) {
          const read = SealedComputationRead.sourceOf(sealedRead);
          if (select(read)) {
            const { domain, readKey, observedRevision } = read;
            let indexes = indexesByDomain.get(domain);
            if (indexes == null) {
              indexes = new Map();
              indexesByDomain.set(domain, indexes);
            }
            const index = indexes.get(readKey);
            if (index == null) {
              indexes.set(readKey, selected.length);
              revisions.push(observedRevision);
              selected.push(read);
            } else {
              if (revisions[index] !== observedRevision) {
                throw new Error(
                  `Committed computation closure contains conflicting revisions for ${domain}:${readKey}.`,
                );
              }
              selected[index] = read;
            }
          }
          for (const dependency of read.readComputationDependencies?.() ?? []) {
            visit(dependency);
          }
        }
      };
      projectReads(state.reads);
      for (const child of state.children) {
        projectReads(child.reads);
      }
    };

    visit(generation);
    return Object.freeze(selected);
  }

  /** Admit one domain object graph exactly once for the current committed run. */
  admitCommittedGeneration(
    computationId: ComputationId,
    runSequence: number,
    domain: string,
  ): ComputationGenerationAuthority {
    const entry = this.entriesById.get(computationId);
    if (entry?.state?.committedRunSequence !== runSequence) {
      throw new Error(`Cannot admit uncommitted computation generation ${computationId}@${runSequence}.`);
    }
    if (entry.admittedGenerationDomains.has(domain)) {
      throw new Error(`Computation generation ${computationId}@${runSequence} already admitted ${domain}.`);
    }
    entry.admittedGenerationDomains.add(domain);
    return new LifecycleComputationGenerationAuthority(
      this.generationAuthorityOwner,
      computationId,
      runSequence,
      entry.state.currentnessWitness,
      entry.state.publication,
    );
  }

  /** Withdraw one exact current generation without relying on its relative store lifetime. */
  retireCommittedGeneration(computationId: ComputationId, runSequence: number): boolean {
    const entry = this.entriesById.get(computationId);
    const state = entry?.state ?? null;
    if (entry == null || state?.committedRunSequence !== runSequence) {
      return false;
    }
    const replacement = this.store.replaceOwnedPublication(
      state.publication,
      new KernelPublicationPlan(new KernelStoreBatch([], `retire:${computationId}@${runSequence}`)),
      this.publicationOwner,
      {
        validate: () => {
          this.validateProducerReplacement(state, null, computationId);
        },
        validateCurrent: () => {
          if (entry.state !== state) {
            throw new Error(`Computation generation ${computationId}@${runSequence} changed during retirement.`);
          }
        },
        finalAuthority: state.currentnessWitness,
      },
    );
    this.store.retirePublicationManifest(replacement.manifest, this.publicationOwner);
    this.replaceReadIndex(state.reads, [], computationId);
    this.commitProducerReplacement(state, null);
    entry.committedCurrentness.advance();
    entry.state = null;
    entry.admittedGenerationDomains.clear();
    entry.runCurrentness.advance();
    entry.latestFinishedRunSequence = entry.runCurrentness.currentOrdinal;
    return true;
  }

  /**
   * Withdraw one exact generation and its stable reconciliation locus at an explicit domain lifetime boundary.
   *
   * Ordinary retirement deliberately keeps the empty locus so a later run can reconcile through the same clocks and
   * computation id. Domains whose logical keys themselves are ephemeral may instead use this stronger boundary after
   * proving that no active domain graph still needs the generation. A future run at the same logical key receives a
   * fresh computation id while deterministic kernel handles may still recover the same semantic identity.
   */
  retireCommittedGenerationAndForgetLocus(
    computationId: ComputationId,
    runSequence: number,
  ): boolean {
    let entry = this.entriesById.get(computationId) ?? null;
    if (entry == null) {
      return false;
    }
    if (entry.state?.committedRunSequence === runSequence) {
      if (!this.retireCommittedGeneration(computationId, runSequence)) {
        return false;
      }
      entry = this.entriesById.get(computationId) ?? null;
    } else if (entry.state != null) {
      // The locus has already moved to another committed generation. The caller's authority cannot retire it.
      return false;
    }
    if (
      entry == null
      || entry.state != null
      || entry.admittedGenerationDomains.size > 0
      || entry.latestFinishedRunSequence < runSequence
    ) {
      throw new Error(
        `Computation generation ${computationId}@${runSequence} cannot forget an active or unobserved registry entry.`,
      );
    }
    const registryKey = computationLocusRegistryKey(entry.locus);
    if (this.entriesByLocus.get(registryKey) !== entry) {
      throw new Error(
        `Retired computation generation ${computationId}@${runSequence} lost its reconciliation-locus ownership.`,
      );
    }
    // A store lifetime disposal may already have withdrawn this exact publication. Invalidate any later prepared run
    // at the now-ephemeral locus before removing both registry indexes; its commit must observe supersession.
    entry.runCurrentness.advance();
    this.entriesById.delete(computationId);
    this.entriesByLocus.delete(registryKey);
    return true;
  }

  /** Whether a prepared run still owns the newest candidate position at its stable locus. */
  isLatestRun(run: ComputationRun): boolean {
    return this.entriesById.has(run.computationId) && run.candidateCurrentnessWitness.isCurrent();
  }

  readersFor(readKey: string): readonly ComputationId[] {
    return [...(this.readersByKey.get(readKey) ?? [])]
      .sort((left, right) => left.localeCompare(right));
  }

  producerFor(readKey: string): ComputationId | null {
    return this.producerByKey.get(readKey)?.computationId ?? null;
  }

  childReadersFor(readKey: string): readonly ComputationChildId[] {
    return [...(this.childReadersByKey.get(readKey) ?? [])]
      .sort((left, right) => left.localeCompare(right));
  }

  childProducerFor(readKey: string): ComputationChildId | null {
    return this.producerByKey.get(readKey)?.childId ?? null;
  }

  /** Read the latest commit attempt without turning the kernel into an unbounded transition journal. */
  readLatestTransition(computationId: ComputationId): ComputationTransition | null {
    return this.entriesById.get(computationId)?.latestTransition ?? null;
  }

  retainActiveDependencies(retention: KernelStoreRetentionCollector, replacing?: KernelPublicationManifest): void {
    for (const entry of this.entriesById.values()) {
      const state = entry.state;
      if (state == null || state.publication === replacing) {
        continue;
      }
      this.retainDependencies(retention, state.reads, state.openReads);
    }
  }

  private retainDependencies(
    retention: KernelStoreRetentionCollector,
    reads: readonly ComputationRead[],
    openReads: readonly ComputationChildOpenRead[],
  ): void {
    for (const read of reads) {
      if (read instanceof SealedComputationRead) read.retainKernelInput(retention);
    }
    for (const openRead of openReads) {
      for (const handle of openRead.positiveRecordHandles) retention.retainRecord(handle);
    }
  }

  dispose(context: KernelStoreDisposalContext): void {
    if (context.kind === 'exact-handles') {
      return;
    }
    for (const entry of this.entriesById.values()) {
      if (entry.latestFinishedRunSequence < entry.runCurrentness.currentOrdinal) {
        // A lifetime boundary invalidates prepared work even when it has not published a first generation yet.
        entry.runCurrentness.advance();
      }
      const state = entry.state;
      const lifetimeOrdinal = state?.publication.lifetimeOrdinal ?? null;
      if (state == null || lifetimeOrdinal == null || lifetimeOrdinal < context.marker.nextLifetimeOrdinal) {
        continue;
      }
      this.replaceReadIndex(state.reads, [], entry.computationId);
      this.commitProducerReplacement(state, null);
      this.store.retirePublicationManifest(state.publication, this.publicationOwner);
      entry.committedCurrentness.advance();
      entry.state = null;
      entry.admittedGenerationDomains.clear();
      // Any run prepared against the reclaimed closure must not resurrect it after disposal.
      entry.runCurrentness.advance();
    }
  }

  /** Internal run-finalization hook shared by commit and domain-owned preparation aborts. */
  finishRun(run: ComputationRun): void {
    const entry = this.entriesById.get(run.computationId);
    if (entry != null) {
      entry.latestFinishedRunSequence = Math.max(entry.latestFinishedRunSequence, run.runSequence);
    }
  }

  commitRun(
    run: ComputationRun,
    reads: readonly ComputationRead[],
    currentnessGuards: readonly ComputationCurrentnessGuard[],
    openReads: readonly ComputationChildOpenRead[],
    minimumLifetimeOrdinal: number | null,
    candidate: SealedKernelPublicationCandidate,
  ): ComputationCommitResult {
    const entry = this.entriesById.get(run.computationId);
    if (entry == null) {
      // Explicit ephemeral-locus compaction revokes the run clock before removing registry indexes. A prepared run
      // that resumes afterward is an ordinary superseded candidate, not an internal unknown-computation failure.
      if (!run.candidateCurrentnessWitness.isCurrent()) {
        return this.reject(null, run, ComputationCommitState.RejectedSuperseded, [], []);
      }
      throw new Error(`Unknown computation ${run.computationId}.`);
    }
    if (!run.candidateCurrentnessWitness.isCurrent()) {
      return this.reject(entry, run, ComputationCommitState.RejectedSuperseded, [], []);
    }

    const initiallyInvalidGuards = invalidCurrentnessGuards(currentnessGuards);
    if (initiallyInvalidGuards.length > 0) {
      return this.reject(
        entry,
        run,
        ComputationCommitState.RejectedCurrentnessChanged,
        [],
        initiallyInvalidGuards,
      );
    }

    const previousState = entry.state;
    let childPreparation = new ComputationChildPreparation([], [], [], []);
    let committedReads: readonly ComputationRead[] = [];
    let replacement: KernelPublicationReplacement;
    try {
      replacement = this.store.replaceOwnedPublicationCandidate(
        candidate,
        this.publicationOwner,
        {
          retainDependencies: retention => this.retainDependencies(retention, reads, openReads),
          validate: (decisions) => {
            this.requireLatestRunForCommit(entry, run);
            requireCurrentnessGuards(currentnessGuards);
            const validationScope = new ComputationReadValidationScope();
            const invalidReads: ComputationInvalidRead[] = [];
            validationScope.validateInOrder(reads, (read, validation) => {
              this.requireLatestRunForCommit(entry, run);
              if (!validation.isCurrent) {
                invalidReads.push(new ComputationInvalidRead(
                  read.readKey,
                  read.domain,
                  read.observedRevision,
                  validation.currentRevision,
                  validation.changedFacets,
                ));
              }
            });
            if (invalidReads.length > 0) {
              throw new ComputationInputReadValidationError(invalidReads);
            }
            requireCurrentnessGuards(currentnessGuards);
            this.requireLatestRunForCommit(entry, run);
            childPreparation = timeChildPreparation(run, () => {
              const prepared = run.prepareChildCommit(candidate, decisions);
              if (prepared.invalidReads.length > 0) {
                throw new ComputationChildReadValidationError(prepared.invalidReads);
              }
              return prepared;
            });
            const keys = this.validateProducerReplacement(previousState, childPreparation, entry.computationId);
            committedReads = reads.filter(read => !keys.has(read.readKey));
            requireCurrentnessGuards(currentnessGuards);
            this.requireLatestRunForCommit(entry, run);
          },
          validateCurrent: () => {
            this.requireLatestRunForCommit(entry, run);
            requireCurrentnessGuards(currentnessGuards);
          },
          finalAuthority: combineGenerationCurrentnessWitnesses([
            run.candidateCurrentnessWitness,
            ...currentnessGuards.map((guard) => guard.currentnessWitness),
          ]),
        },
        minimumLifetimeOrdinal,
      );
    } catch (error) {
      if (
        error instanceof ComputationInputReadValidationError
        || error instanceof ComputationChildReadValidationError
      ) {
        return this.reject(entry, run, ComputationCommitState.RejectedInputsChanged, error.invalidReads, []);
      }
      if (error instanceof ComputationCurrentnessValidationError) {
        return this.reject(
          entry,
          run,
          ComputationCommitState.RejectedCurrentnessChanged,
          [],
          error.invalidGuards,
        );
      }
      if (error instanceof ComputationSupersededDuringCommitError) {
        return this.reject(entry, run, ComputationCommitState.RejectedSuperseded, [], []);
      }
      if (error instanceof GenerationCurrentnessChangedError) {
        const invalidKeys = new Set(error.invalidKeys);
        if (!run.candidateCurrentnessWitness.isCurrent()) {
          return this.reject(entry, run, ComputationCommitState.RejectedSuperseded, [], []);
        }
        return this.reject(
          entry,
          run,
          ComputationCommitState.RejectedCurrentnessChanged,
          [],
          currentnessGuards
            .filter((guard) => invalidKeys.has(guard.guardKey))
            .map((guard) => new ComputationInvalidCurrentnessGuard(guard.guardKey)),
        );
      }
      throw error;
    }
    const outputs = outputMembers(childPreparation);
    const changedReads = compareReadSets(previousState?.reads ?? [], committedReads);
    entry.committedCurrentness.advance();
    const nextState = new ComputationState(
      entry.computationId,
      entry.locus,
      run.runSequence,
      committedReads,
      openReads,
      outputs,
      childPreparation.states,
      replacement.manifest,
      entry.committedCurrentness.capture(computationGenerationCurrentnessKey(entry.computationId)),
    );
    this.replaceReadIndex(previousState?.reads ?? [], committedReads, entry.computationId);
    const installed = candidate.installedRecordRevisions.size ? candidate.installedRecordRevisions : null;
    this.commitProducerReplacement(previousState, nextState, installed);
    entry.state = nextState;
    entry.admittedGenerationDomains.clear();
    const transition = new ComputationTransition(
      entry.computationId,
      run.runSequence,
      ComputationCommitState.Committed,
      changedReads,
      [],
      [],
      replacement.decisions,
      childPreparation.transitions,
      childPreparation.installedOrder,
    );
    entry.latestTransition = transition;
    return new ComputationCommitResult(ComputationCommitState.Committed, transition);
  }

  private requireLatestRunForCommit(
    entry: MutableComputationEntry,
    run: ComputationRun,
  ): void {
    if (!run.candidateCurrentnessWitness.isCurrent()) {
      throw new ComputationSupersededDuringCommitError(run.computationId, run.runSequence);
    }
  }

  private reject(
    entry: MutableComputationEntry | null,
    run: ComputationRun,
    state: ComputationCommitState,
    invalidReads: readonly ComputationInvalidRead[],
    invalidCurrentnessGuards: readonly ComputationInvalidCurrentnessGuard[],
  ): ComputationCommitResult {
    const transition = new ComputationTransition(
      run.computationId,
      run.runSequence,
      state,
      [],
      invalidReads,
      invalidCurrentnessGuards,
      [],
      [],
    );
    if (entry != null) {
      entry.latestTransition = transition;
    }
    return new ComputationCommitResult(state, transition);
  }

  private replaceReadIndex(
    previous: readonly ComputationRead[],
    next: readonly ComputationRead[],
    computationId: ComputationId,
  ): void {
    for (const read of previous) {
      const readers = this.readersByKey.get(read.readKey);
      readers?.delete(computationId);
      if (readers?.size === 0) {
        this.readersByKey.delete(read.readKey);
      }
    }
    for (const read of next) {
      let readers = this.readersByKey.get(read.readKey);
      if (readers == null) {
        readers = new Set();
        this.readersByKey.set(read.readKey, readers);
      }
      readers.add(computationId);
    }
  }

  /** Validate one producer partition per output; its key set also removes self-reads. */
  private validateProducerReplacement(
    previous: ComputationState | null,
    next: ComputationChildPreparation | null,
    computationId: ComputationId,
  ): ReadonlySet<string> {
    const previousChildren = new Set(previous?.children.map(child => child.childId));
    visitOutputPartitions(previous, (child, outputs) => {
      if (child != null) {
        const key = computationChildResultReadKey(child.childId);
        if (this.producerByKey.get(key)?.childId !== child.childId) {
          throw new Error(`Child result ${key} lost producer ownership before replacement.`);
        }
      }
      const childId = child?.childId ?? null;
      for (const output of outputs) {
        const owner = this.producerByKey.get(output.readKey);
        if (owner?.computationId !== computationId || owner.childId !== childId) {
          throw new Error(`Computation output ${output.readKey} lost producer ownership before replacement.`);
        }
      }
    });
    const keys = new Set<string>();
    visitOutputPartitions(next, (child, outputs) => {
      if (child != null) {
        const key = computationChildResultReadKey(child.childId);
        const existing = this.producerByKey.get(key)?.childId;
        if (existing != null && !previousChildren.has(existing)) {
          throw new Error(`Child result ${key} is already owned by ${existing}.`);
        }
      }
      for (const output of outputs) {
        if (keys.has(output.readKey)) {
          throw new Error(`Child output ${output.readKey} has multiple final owners.`);
        }
        keys.add(output.readKey);
        const existing = this.producerByKey.get(output.readKey);
        if (existing != null && existing.computationId !== computationId) {
          const owner = existing.computationId ?? 'a child result';
          throw new Error(`Computation output ${output.readKey} is already owned by ${owner}.`);
        }
        if (existing?.childId != null && !previousChildren.has(existing.childId)) {
          throw new Error(`Child output ${output.readKey} is already owned by ${existing.childId}.`);
        }
      }
    });
    if (next != null && keys.size !== outputMembers(next).length) {
      throw new Error('Producer partitions do not cover the complete output manifest.');
    }
    return keys;
  }

  /** Replace the producer and child-reader indexes only after the store admits the replacement. */
  private commitProducerReplacement(
    previous: ComputationState | null,
    next: ComputationState | null,
    installed: ReadonlyMap<KernelRecordHandle, number> | null = null,
  ): void {
    if (previous != null) visitOutputPartitions(previous, (child, outputs) => {
      if (child != null) {
        for (const key of computationChildReadKeys(child)) {
          const readers = this.childReadersByKey.get(key);
          readers?.delete(child.childId);
          if (readers?.size === 0) this.childReadersByKey.delete(key);
        }
        const key = computationChildResultReadKey(child.childId);
        if (this.producerByKey.get(key)?.childId === child.childId) this.producerByKey.delete(key);
      }
      for (const output of outputs) {
        if (isInstalled(output, installed)) continue;
        if (this.producerByKey.get(output.readKey)?.computationId === previous.computationId) {
          this.producerByKey.delete(output.readKey);
        }
      }
    });
    if (next != null) visitOutputPartitions(next, (child, outputs) => {
      if (child != null) {
        for (const key of computationChildReadKeys(child)) {
          let readers = this.childReadersByKey.get(key);
          if (readers == null) {
            readers = new Set();
            this.childReadersByKey.set(key, readers);
          }
          readers.add(child.childId);
        }
        this.producerByKey.set(computationChildResultReadKey(child.childId), {
          computationId: null, childId: child.childId,
        });
      }
      // Share just the two IDs. No output retains a child state or generation.
      const owner = { computationId: next.computationId, childId: child?.childId ?? null };
      for (const output of outputs) {
        if (!isInstalled(output, installed)) this.producerByKey.set(output.readKey, owner);
      }
    });
  }
}

/** Every output belongs to the outer computation, and also to one child when
 * partitioned. A child result is a separate activation key, not a kernel output. */
interface ComputationProducer {
  readonly computationId: ComputationId | null;
  readonly childId: ComputationChildId | null;
}

function visitOutputPartitions(
  owner: ComputationState | ComputationChildPreparation | null,
  visit: (child: ComputationChildState | null, outputs: readonly ComputationOutput[]) => void,
): void {
  if (owner == null) return;
  const children = owner instanceof ComputationChildPreparation ? owner.states : owner.children;
  if (children.length === 0) visit(null, outputMembers(owner));
  else for (const child of children) visit(child, outputMembers(child));
}

// Producer identities for installed rows have already been checked on both sides
// of the commit. Reader membership, including negatives, is still replaced.
function isInstalled(output: ComputationOutput, installed: ReadonlyMap<KernelRecordHandle, number> | null): boolean {
  return installed != null && output.surface === KernelPublicationSurface.Record
    && installed.has(output.handle as KernelRecordHandle);
}

function preparedComputationChildHasContent(child: PreparedComputationChild): boolean {
  return child.reads.length > 0
    || child.candidateReads.length > 0
    || child.structuralDependencies.length > 0
    || child.resultDependencies.length > 0
    || child.openReads.length > 0
    || child.outputs.length > 0;
}

/** Derive exact technical SCCs from semantic candidate reads and publication-structure producer edges. */
function classifyComputationChildSccs(
  children: readonly PreparedComputationChild[],
): ReadonlyMap<ComputationChildId, ComputationChildScc> {
  const childrenById = new Map(children.map((child) => [child.child.childId, child]));
  const dependenciesById = new Map<ComputationChildId, readonly ComputationChildId[]>();
  for (const child of children) {
    dependenciesById.set(
      child.child.childId,
      [...new Set([
        ...child.candidateReads.flatMap((read) =>
          read.state === ComputationCandidateReadState.Present
            && read.producerChildId != null
            && childrenById.has(read.producerChildId)
            ? [read.producerChildId]
            : []
        ),
        ...child.structuralDependencies.flatMap((dependency) =>
          dependency.producerChildId != null && childrenById.has(dependency.producerChildId)
            ? [dependency.producerChildId]
            : []
        ),
        ...child.resultDependencies.flatMap((dependency) =>
          childrenById.has(dependency.producerChildId)
            ? [dependency.producerChildId]
            : []
        ),
      ])].sort((left, right) => left.localeCompare(right)),
    );
  }

  let nextIndex = 0;
  const indexById = new Map<ComputationChildId, number>();
  const lowLinkById = new Map<ComputationChildId, number>();
  const stack: ComputationChildId[] = [];
  const onStack = new Set<ComputationChildId>();
  const components: ComputationChildId[][] = [];

  const visit = (childId: ComputationChildId): void => {
    const index = nextIndex++;
    indexById.set(childId, index);
    lowLinkById.set(childId, index);
    stack.push(childId);
    onStack.add(childId);

    for (const dependencyId of dependenciesById.get(childId) ?? []) {
      if (!indexById.has(dependencyId)) {
        visit(dependencyId);
        lowLinkById.set(childId, Math.min(
          lowLinkById.get(childId)!,
          lowLinkById.get(dependencyId)!,
        ));
      } else if (onStack.has(dependencyId)) {
        lowLinkById.set(childId, Math.min(
          lowLinkById.get(childId)!,
          indexById.get(dependencyId)!,
        ));
      }
    }

    if (lowLinkById.get(childId) !== indexById.get(childId)) {
      return;
    }
    const component: ComputationChildId[] = [];
    while (stack.length > 0) {
      const member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
      if (member === childId) {
        break;
      }
    }
    components.push(component.sort((left, right) => left.localeCompare(right)));
  };

  for (const childId of [...childrenById.keys()].sort((left, right) => left.localeCompare(right))) {
    if (!indexById.has(childId)) {
      visit(childId);
    }
  }

  const byChildId = new Map<ComputationChildId, ComputationChildScc>();
  for (const members of components) {
    const kind = members.length > 1
      ? ComputationChildSccKind.Cyclic
      : ComputationChildSccKind.Singleton;
    const scc = new ComputationChildScc(
      `computation-child-scc:${members.join('|')}`,
      kind,
      members,
    );
    for (const childId of members) {
      byChildId.set(childId, scc);
    }
  }
  return byChildId;
}

function requiredComputationChildScc(
  sccByChildId: ReadonlyMap<ComputationChildId, ComputationChildScc>,
  childId: ComputationChildId,
): ComputationChildScc {
  const scc = sccByChildId.get(childId) ?? null;
  if (scc == null) {
    throw new Error(`Computation child ${childId} has no classified strongly connected component.`);
  }
  return scc;
}

function registerComputationRead(
  readsByKey: Map<string, ComputationRead>,
  read: SealedComputationRead,
  owner: string,
): void {
  requireCompatibleComputationRead(readsByKey, read, owner);
  readsByKey.set(read.readKey, read);
}

function requireCompatibleComputationRead(
  readsByKey: ReadonlyMap<string, ComputationRead>,
  read: SealedComputationRead,
  owner: string,
): void {
  const existing = readsByKey.get(read.readKey);
  if (existing != null && (
    existing.domain !== read.domain
    || existing.observedRevision !== read.observedRevision
  )) {
    throw new Error(`${owner} observed conflicting revisions for ${read.readKey}.`);
  }
}

function computationReadValidationIdentity(read: ComputationRead): string {
  return JSON.stringify([read.domain, read.readKey, read.observedRevision]);
}

function registerStagedEntryRevision(
  readsByKey: Map<string, KernelStagedEntryRevision>,
  childId: ComputationChildId,
  revision: KernelStagedEntryRevision,
): void {
  const readKey = computationStagedReadKey(revision);
  const existing = readsByKey.get(readKey);
  if (existing != null && !sameStagedEntryRevision(existing, revision)) {
    if (
      revision.writerId === childId
      && (existing.writerId == null || existing.writerId === childId)
    ) {
      readsByKey.set(readKey, revision);
      return;
    }
    throw new Error(
      `Computation child ${childId} observed changing candidate output ${readKey}: `
      + `${stagedEntryRevisionLabel(existing)} -> ${stagedEntryRevisionLabel(revision)}.`,
    );
  }
  readsByKey.set(readKey, revision);
}

function materializationOwnerMembershipRevision(handles: readonly KernelRecordHandle[]): string {
  return JSON.stringify([...handles].sort((left, right) => left.localeCompare(right)));
}

/** Add a late-derived dependency without replacing an earlier same-domain witness. */
function registerSupplementalRead(
  readsByKey: Map<string, ComputationRead>,
  read: SealedComputationRead,
  owner: string,
): void {
  const existing = readsByKey.get(read.readKey);
  if (existing == null) {
    readsByKey.set(read.readKey, read);
    return;
  }
  if (existing.domain !== read.domain) {
    throw new Error(
      `${owner} observed conflicting domains ${existing.domain} and ${read.domain} for ${read.readKey}.`,
    );
  }
}

function requiredCandidateWriter(
  candidate: SealedKernelPublicationCandidate,
  surface: KernelPublicationSurface,
  handle: string,
): ComputationChildId {
  const revision = candidate.readStagedRevision(surface, handle);
  if (revision?.writerId == null) {
    throw new Error(`Staged ${surface} ${handle} has no candidate writer.`);
  }
  return revision.writerId;
}

function computationChildId(parentId: ComputationId, locus: ComputationLocus): ComputationChildId {
  return JSON.stringify([parentId, locus.kind, locus.reconciliationKey]) as ComputationChildId;
}

function snapshotComputationLocus(locus: ComputationLocus): ComputationLocus {
  return Object.freeze({
    kind: locus.kind,
    reconciliationKey: locus.reconciliationKey,
    summary: locus.summary,
  });
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' && value != null) || typeof value === 'function'
  ) && typeof (value as PromiseLike<unknown>).then === 'function';
}

function computationStagedReadKey(revision: KernelStagedEntryRevision): string {
  return computationOutputReadKey(revision.surface, revision.handle);
}

function sameStagedEntryRevision(
  left: KernelStagedEntryRevision,
  right: KernelStagedEntryRevision | null,
): boolean {
  if (stagedEntryIsAbsent(left)) {
    return right == null || stagedEntryIsAbsent(right);
  }
  return right != null
    && left.writerId === right.writerId
    && left.surface === right.surface
    && left.handle === right.handle
    && left.actualKind === right.actualKind
    && left.mutationOrdinal === right.mutationOrdinal;
}

function sameSortedStrings(left: readonly string[], right: readonly string[]): boolean {
  const sortedLeft = [...left].sort((a, b) => a.localeCompare(b));
  const sortedRight = [...right].sort((a, b) => a.localeCompare(b));
  return sortedLeft.length === sortedRight.length
    && sortedLeft.every((value, index) => value === sortedRight[index]);
}

function stagedEntryRevisionLabel(revision: KernelStagedEntryRevision | null): string {
  return revision == null || stagedEntryIsAbsent(revision)
    ? 'absent'
    : presentStagedEntryRevisionLabel(revision);
}

function presentStagedEntryRevisionLabel(revision: KernelStagedEntryRevision): string {
  const { writerId, actualKind, mutationOrdinal } = revision;
  if (writerId == null || actualKind == null || mutationOrdinal == null) {
    throw new Error(`Staged entry ${revision.surface}:${revision.handle} has a partial present revision.`);
  }
  return `writer:${writerId}:kind:${actualKind}:revision:${mutationOrdinal}`;
}

function stagedEntryChangedFacets(
  observed: KernelStagedEntryRevision,
  current: KernelStagedEntryRevision | null,
): readonly string[] {
  if (stagedEntryIsAbsent(observed) || current == null) {
    return ['existence'];
  }
  return [
    ...(observed.writerId === current.writerId ? [] : ['writer']),
    ...(observed.actualKind === current.actualKind ? [] : ['slot']),
    ...(observed.mutationOrdinal === current.mutationOrdinal ? [] : ['detail']),
  ];
}

function stagedEntryIsAbsent(revision: KernelStagedEntryRevision): boolean {
  return revision.writerId == null
    && revision.actualKind == null
    && revision.mutationOrdinal == null;
}

function requiredStagedReadMutationOrdinal(revision: KernelStagedEntryRevision): number {
  if (revision.mutationOrdinal == null) {
    throw new Error(`Staged read ${computationStagedReadKey(revision)} has no mutation revision.`);
  }
  return revision.mutationOrdinal;
}

function computationChildReadKeys(child: ComputationChildState): readonly string[] {
  return [...new Set([
    ...child.reads.map((read) => read.readKey),
    ...child.candidateReads.map((read) => read.readKey),
    ...child.resultDependencies.map((dependency) => dependency.readKey),
  ])];
}

function compareReadSets(
  previous: readonly ComputationRead[],
  next: readonly ComputationRead[],
): readonly ComputationReadChange[] {
  const previousByKey = new Map(previous.map((read) => [read.readKey, read]));
  const nextByKey = new Map(next.map((read) => [read.readKey, read]));
  const changes: ComputationReadChange[] = [];
  const keys = [...new Set([...previousByKey.keys(), ...nextByKey.keys()])].sort();
  for (const key of keys) {
    const before = previousByKey.get(key) ?? null;
    const after = nextByKey.get(key) ?? null;
    if (
      before?.domain === after?.domain
      && before?.observedRevision === after?.observedRevision
    ) {
      continue;
    }
    changes.push(new ComputationReadChange(
      key,
      after?.domain ?? before?.domain ?? 'unknown',
      before?.observedRevision ?? null,
      after?.observedRevision ?? null,
    ));
  }
  return changes;
}

function invalidCurrentnessGuards(
  guards: readonly ComputationCurrentnessGuard[],
): readonly ComputationInvalidCurrentnessGuard[] {
  return guards
    .filter((guard) => !guard.isCurrent())
    .map((guard) => new ComputationInvalidCurrentnessGuard(guard.guardKey));
}

function requireCurrentnessGuards(guards: readonly ComputationCurrentnessGuard[]): void {
  const invalidGuards = invalidCurrentnessGuards(guards);
  if (invalidGuards.length > 0) {
    throw new ComputationCurrentnessValidationError(invalidGuards);
  }
}

export function computationPublicationRecordHandles(
  state: ComputationState | null,
): readonly KernelRecordHandle[] {
  return state?.publication.recordHandles ?? [];
}

function computationReadLifetimeOrdinal(reads: readonly ComputationRead[]): number | null {
  let lifetimeOrdinal: number | null = null;
  for (const read of reads) {
    const retained = read instanceof SealedComputationRead
      ? read.retainedKernelInput
      : (
          read instanceof ComputationRecordRead
          || read instanceof ComputationProductDetailRead
          || read instanceof ComputationHotDetailRead
        ) ? read.retainedKernelInput : null;
    if (retained == null) {
      continue;
    }
    lifetimeOrdinal = lifetimeOrdinal == null
      ? retained.lifetimeOrdinal
      : Math.max(lifetimeOrdinal, retained.lifetimeOrdinal);
  }
  return lifetimeOrdinal;
}

function maxOptionalOrdinal(left: number | null, right: number | null): number | null {
  return left == null ? right : right == null ? left : Math.max(left, right);
}

function mergeComputationOpenRead(
  left: ComputationChildOpenRead,
  right: ComputationChildOpenRead,
): ComputationChildOpenRead {
  if (left.key !== right.key || left.kind !== right.kind || left.summary !== right.summary) {
    throw new Error(`Aggregate computation read ${left.key} cannot merge incompatible observations.`);
  }
  return new ComputationChildOpenRead(
    left.key,
    left.kind,
    left.summary,
    maxOptionalOrdinal(left.minimumLifetimeOrdinal, right.minimumLifetimeOrdinal),
    [...new Set([...left.positiveRecordHandles, ...right.positiveRecordHandles])].sort(),
  );
}

export function computationOutputReadKey(
  surface: KernelPublicationSurface,
  handle: string,
): string {
  switch (surface) {
    case KernelPublicationSurface.Record:
      return computationRecordReadKey(handle as KernelRecordHandle);
    case KernelPublicationSurface.ProductDetail:
      return computationProductDetailReadKey(handle as ProductHandle);
    case KernelPublicationSurface.HotDetail:
      return computationHotDetailReadKey(handle as HotDetailHandle);
  }
}

function validateDetailRevision(
  observedKind: string | null,
  observedRevision: number | null,
  observedLifetimeOrdinal: number | null,
  currentKind: string | null,
  currentRevision: number | null,
  currentLifetimeOrdinal: number | null,
): ComputationReadValidation {
  const isCurrent = observedKind === currentKind
    && observedRevision === currentRevision
    && observedLifetimeOrdinal === currentLifetimeOrdinal;
  return {
    isCurrent,
    currentRevision: detailRevisionLabel(currentKind, currentRevision, currentLifetimeOrdinal),
    changedFacets: isCurrent
      ? []
      : [
          ...(observedKind === currentKind
            ? []
            : observedKind == null || currentKind == null ? ['existence'] : ['slot']),
          ...(observedRevision === currentRevision ? [] : ['detail']),
          ...(observedLifetimeOrdinal === currentLifetimeOrdinal ? [] : ['lifetime']),
        ],
  };
}

function detailRevisionLabel(
  actualKind: string | null,
  revision: number | null,
  lifetimeOrdinal: number | null,
): string {
  return revision == null
    ? 'absent'
    : `slot:${actualKind ?? 'unknown'}:revision:${revision}:lifetime:${lifetimeOrdinal ?? 'unknown'}`;
}

function recordRevisionLabel(revision: number | null, lifetimeOrdinal: number | null): string {
  return revision == null ? 'absent' : `revision:${revision}:lifetime:${lifetimeOrdinal ?? 'unknown'}`;
}
