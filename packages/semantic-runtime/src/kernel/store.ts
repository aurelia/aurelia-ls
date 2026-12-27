import type {
  SemanticAddress,
  SourceFileAddress,
} from './address.js';
import type { SemanticClaim } from './claim.js';
import { isSemanticAddressRecord, isSemanticIdentityRecord, isSourceAnchorRecord } from './source-address.js';
import type { SemanticIdentity } from './identity.js';
import type {
  MaterializationOwnerHandle,
  MaterializationRecord,
  MaterializedProduct,
} from './materialization.js';
import {
  HotDetailCatalog,
  type HotDetailEntry,
  type PreparedHotDetailEntry,
  type HotDetailSlot,
} from './hot-details.js';
import {
  ProductDetailCatalog,
  type ProductDetailEntry,
  type PreparedProductDetailEntry,
  type ProductDetailSlot,
} from './product-details.js';
import type { ClaimPredicateKey, ProductKindKey } from './vocabulary.js';
import {
  applyObjectFieldNormalizations,
  restoreObjectFieldNormalizations,
  validateObjectFieldNormalizations,
} from './object-field-normalization.js';
import {
  KernelClaimEndpointKind,
  KernelVocabularySlot,
  readClaimPredicateDefinition,
  readKernelVocabularyDefinition,
} from './vocabulary.js';
import type {
  AddressHandle,
  ClaimHandle,
  EvidenceHandle,
  HotDetailHandle,
  KernelRecordHandle,
  MaterializationHandle,
  OpenSeamHandle,
  ProductHandle,
  ProvenanceHandle,
  IdentityHandle,
} from './handles.js';
import { KernelHandleFactory } from './handles.js';
import type { EvidenceRecord } from './evidence.js';
import type { ProvenanceRecord } from './provenance.js';
import type { OpenSeam } from './open-seam.js';
import {
  countSemanticRuntimeRowsBy,
  sortedCountRows,
  type SemanticRuntimeCountRow,
  type SemanticRuntimeDetailDensityRow,
  type SemanticRuntimeKernelCountSnapshot,
  type SemanticRuntimeKernelDensitySnapshot,
  type SemanticRuntimeKernelTelemetryOptions,
} from '../telemetry/kernel-density.js';
import {
  readSemanticRuntimeDetailDensityRows,
} from '../telemetry/detail-density.js';
import { canonicalTypeSystemSourcePath } from '../type-system/source-file-path.js';
import {
  emptyGenerationCurrentnessWitness,
  type GenerationCurrentnessWitness,
  requireGenerationCurrentness,
} from './generation-authority.js';
import {
  assertKernelPublicationDecisionPreviewCandidate,
  consumeSealedKernelPublicationCandidate,
  enrolledAnswerOwner,
  KernelDetailAdmission,
  KernelPublicationDecision,
  type KernelPublicationDecisionPreviewCandidate,
  type KernelPublicationEntryDescriptor,
  KernelPublicationManifest,
  KernelStoreBatch,
  type KernelHotDetailPublication,
  type KernelProductDetailPublication,
  type KernelPublicationPlan,
  KernelPublicationReplacement,
  type SealedKernelPublicationCandidate,
} from './publication.js';
import {
  KernelPublicationDecisionKind,
  type KernelPublicationComparisonContext,
} from './publication-comparison.js';
import { KernelPublicationSurface } from './publication-surface.js';
import {
  sameKernelDetailReferences,
  type KernelDetailReference,
} from './detail-references.js';
import {
  compareKernelRecords,
  referencedKernelRecordHandles,
} from './record-comparison.js';

export { KernelStoreBatch } from './publication.js';

type KernelPublicationComparisonAuthority =
  | SealedKernelPublicationCandidate
  | KernelPublicationDecisionPreviewCandidate;

type ReadKernelRecord = KernelStoreReadView['read'];

interface PreparedProductDetailPublication {
  readonly ownedHandles: readonly ProductHandle[];
  readonly borrowedLifetimeOrdinals: ReadonlyMap<ProductHandle, number>;
  readonly add: readonly KernelProductDetailPublication<unknown>[];
  readonly remove: ReadonlySet<ProductHandle>;
  readonly decisions: readonly KernelPublicationDecision[];
}

interface PreparedHotDetailPublication {
  readonly ownedHandles: readonly HotDetailHandle[];
  readonly borrowedLifetimeOrdinals: ReadonlyMap<HotDetailHandle, number>;
  readonly add: readonly KernelHotDetailPublication<unknown>[];
  readonly remove: ReadonlySet<HotDetailHandle>;
  readonly decisions: readonly KernelPublicationDecision[];
}

interface PreparedKernelPublicationDecisions {
  readonly label: string;
  readonly previousRecordHandles: ReadonlySet<KernelRecordHandle>;
  readonly previousProductDetailHandles: ReadonlySet<ProductHandle>;
  readonly previousHotDetailHandles: ReadonlySet<HotDetailHandle>;
  readonly recordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>;
  readonly productDetailsByHandle: ReadonlyMap<ProductHandle, KernelProductDetailPublication<unknown>>;
  readonly hotDetailsByHandle: ReadonlyMap<HotDetailHandle, KernelHotDetailPublication<unknown>>;
  readonly recordDecisions: ReadonlyMap<KernelRecordHandle, KernelPublicationDecisionKind>;
  readonly productDetailPlan: PreparedProductDetailPublication;
  readonly hotDetailPlan: PreparedHotDetailPublication;
  readonly withdrawnRecordHandles: ReadonlySet<KernelRecordHandle>;
  readonly unavailableProductDetailHandles: ReadonlySet<ProductHandle>;
  readonly unavailableHotDetailHandles: ReadonlySet<HotDetailHandle>;
  readonly recordsToRemove: ReadonlySet<KernelRecordHandle>;
  readonly recordsToAdd: readonly KernelStoreRecord[];
  readonly retypedProducts: readonly MaterializedProduct[];
  readonly dependencyLifetimeOrdinal: number | null;
  readonly decisions: readonly KernelPublicationDecision[];
}

interface KernelPublicationDependencyResolutionContext {
  readonly recordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>;
  readonly productDetailsByHandle: ReadonlyMap<ProductHandle, KernelProductDetailPublication<unknown>>;
  readonly hotDetailsByHandle: ReadonlyMap<HotDetailHandle, KernelHotDetailPublication<unknown>>;
  readonly borrowedProductDetailLifetimes: ReadonlyMap<ProductHandle, number>;
  readonly borrowedHotDetailLifetimes: ReadonlyMap<HotDetailHandle, number>;
  readonly previousRecordHandles: ReadonlySet<KernelRecordHandle>;
  readonly previousProductDetailHandles: ReadonlySet<ProductHandle>;
  readonly previousHotDetailHandles: ReadonlySet<HotDetailHandle>;
  readonly label: string;
}

interface KernelAnswerLocalOwnership<THandle extends string> {
  readonly ownersByHandle: Map<THandle, Set<object>>;
  readonly handlesByOwner: Map<object, Set<THandle>>;
  readonly everOwnedHandles: Set<THandle>;
}

/** Boundary for reclaiming entries born inside a later answer or app epoch. */
export interface KernelStoreLifetimeMarker {
  readonly nextLifetimeOrdinal: number;
}

/** Boundary for observing surviving writes without assigning their ownership lifetime. */
export interface KernelStoreObservationMarker {
  readonly nextMutationOrdinal: number;
}

/** Technical revision of one committed-plus-candidate read projection; never a semantic dependency by itself. */
export class KernelReadProjectionRevision {
  constructor(
    /** Identity of the read projection whose mutation ordinals follow. */
    readonly projectionIdentity: object,
    readonly committedMutationOrdinal: number,
    readonly candidateMutationOrdinal: number,
  ) {}

  equals(other: KernelReadProjectionRevision): boolean {
    return this.projectionIdentity === other.projectionIdentity
      && this.committedMutationOrdinal === other.committedMutationOrdinal
      && this.candidateMutationOrdinal === other.candidateMutationOrdinal;
  }
}

/** Snapshot-revision boundary for memoizing repeated reads from one unchanged kernel projection. */
export interface KernelReadProjectionRevisionView {
  readProjectionRevision(): KernelReadProjectionRevision;
}

export interface KernelStoreDisposalSummary {
  readonly records: number;
  readonly productDetails: number;
  readonly hotDetails: number;
  readonly handleCharacters: number;
}

export interface KernelStoreDetailDensityDelta {
  readonly productDetailDensity: readonly SemanticRuntimeDetailDensityRow[];
  readonly hotDetailDensity: readonly SemanticRuntimeDetailDensityRow[];
}

export interface KernelStoreDensityDelta {
  readonly recordKinds: readonly SemanticRuntimeCountRow[];
  readonly sourceSpanRoles: readonly SemanticRuntimeCountRow[];
  readonly productKinds: readonly SemanticRuntimeCountRow[];
  readonly productDetailKinds: readonly SemanticRuntimeCountRow[];
  readonly hotDetailKinds: readonly SemanticRuntimeCountRow[];
}

/** Count and mutation-delta boundary shared by committed stores and staged publication views. */
export interface KernelTelemetryReadView {
  markObservation(): KernelStoreObservationMarker;
  readKernelCountSnapshot(): SemanticRuntimeKernelCountSnapshot;
  readDetailDensitySince(marker: KernelStoreObservationMarker): KernelStoreDetailDensityDelta;
  readDensitySince(marker: KernelStoreObservationMarker): KernelStoreDensityDelta;
}

export interface KernelStoreExactDisposalHandles {
  readonly recordHandles: readonly KernelRecordHandle[];
  readonly productDetailHandles: readonly ProductHandle[];
  readonly hotDetailHandles: readonly HotDetailHandle[];
}

export type KernelStoreDisposalContext =
  | {
      readonly kind: 'chronological';
      readonly marker: KernelStoreLifetimeMarker;
      readonly exactHandles: null;
      readonly summary: KernelStoreDisposalSummary;
    }
  | {
      readonly kind: 'exact-handles';
      readonly marker: null;
      readonly exactHandles: KernelStoreExactDisposalHandles;
      readonly summary: KernelStoreDisposalSummary;
    };

export interface KernelStoreSidecarIndex {
  readonly key: string;
  readonly summary: string;
  readEntryCount(): number;
  dispose(context: KernelStoreDisposalContext): void;
  /** Whether replacing this detail requires a lifecycle participant not admitted by the current computation. */
  hasProductDetail(productHandle: ProductHandle): boolean;
}

export interface KernelStoreSidecarIndexRow {
  readonly key: string;
  readonly entries: number;
  readonly summary: string;
}

/** Store-owned computation state that must reconcile when lifetime disposal removes its publications. */
export interface KernelStoreComputationLifecycle {
  /** Add every positive committed input still needed by an active computation generation. */
  retainActiveDependencies(retention: KernelStoreRetentionCollector, replacing?: KernelPublicationManifest): void;
  dispose(context: KernelStoreDisposalContext): void;
}

/** Narrow retention sink used by computation ownership without exposing mutable store indexes. */
export interface KernelStoreRetentionCollector {
  retainRecord(handle: KernelRecordHandle): void;
  retainProductDetail(handle: ProductHandle): void;
  retainHotDetail(handle: HotDetailHandle): void;
}

/** Fallible owner-specific checks that must run before a prepared publication mutates the store. */
export interface KernelPublicationReplacementPreflight {
  /** Positive reads of the candidate, not yet visible to the committed reader index. */
  retainDependencies?(retention: KernelStoreRetentionCollector): void;
  /** Validate inputs and prepared ownership decisions at the end of the fallible preparation barrier. */
  validate(decisions: readonly KernelPublicationDecision[]): void;
  /** Run callbackful owner currentness checks before the store revalidates candidate metadata and closures. */
  validateCurrent(): void;
  /** Exact owner and input generation identity rechecked without callbacks after candidate-owned JavaScript returns. */
  readonly finalAuthority: GenerationCurrentnessWitness;
}

const storeOwnedPublicationPreflight: KernelPublicationReplacementPreflight = {
  validate(): void {},
  validateCurrent(): void {},
  finalAuthority: emptyGenerationCurrentnessWitness,
};

const enum KernelStoreMutationPhase {
  Idle,
  PreparingPublication,
  ApplyingPublication,
}

/** Any handle-bearing record admitted into the hot kernel store; not a semantic taxonomy. */
export type KernelStoreRecord =
  | SemanticAddress
  | SemanticIdentity
  | EvidenceRecord
  | ProvenanceRecord
  | SemanticClaim
  | OpenSeam
  | MaterializedProduct
  | MaterializationRecord;

/** Narrow kernel surface available while a computation is building its next publication. */
export interface KernelStoreReadView {
  readonly handles: KernelHandleFactory;
  read(handle: KernelRecordHandle): KernelStoreRecord | null;
}

/** Candidate-aware source-file lookup shared by committed stores and staged publications. */
export interface KernelSourceFileReadView extends KernelStoreReadView {
  /** Candidate-only suffix enumeration; callers needing identity must use an exact/domain-aware resolver. */
  readSourceFileAddressesByFileName(fileName: string): readonly SourceFileAddress[];
}

/** Best-tier source-address resolution; equal-strength candidates remain explicitly ambiguous. */
export type KernelSourceFilePathResolution =
  | { readonly kind: 'resolved'; readonly source: SourceFileAddress }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly SourceFileAddress[] }
  | { readonly kind: 'absent' };

/** Candidate-aware enumeration of the complete normalized kernel record set. */
export interface KernelRecordCollectionReadView extends KernelStoreReadView {
  readAllRecords(): readonly KernelStoreRecord[];
}

/** Read boundary for consumers whose support/closure proof depends on materialization ownership. */
export interface KernelMaterializationReadView extends KernelStoreReadView {
  readMaterializations(): readonly MaterializationRecord[];
  readMaterializationsByOwner(ownerHandle: MaterializationOwnerHandle): readonly MaterializationRecord[];
}

function adjustReferenceCount<T>(counts: Map<T, number>, handle: T, delta: 1 | -1): void {
  const count = (counts.get(handle) ?? 0) + delta;
  if (count === 0) counts.delete(handle);
  else counts.set(handle, count);
}

function hasIncomingReference<T>(counts: ReadonlyMap<T, number>, handles: ReadonlySet<T>): boolean {
  if (counts.size === 0) return false;
  for (const handle of handles) {
    if (counts.has(handle)) return true;
  }
  return false;
}

function addRecordToMap<T extends KernelStoreRecord>(map: Map<T['handle'], T>, record: T): void {
  map.set(record.handle, record);
}

function deleteRecordFromMap<T extends KernelStoreRecord>(map: Map<T['handle'], T>, record: T): void {
  map.delete(record.handle);
}

function addToSet<TKey, TValue>(
  map: Map<TKey, Set<TValue>>,
  key: TKey,
  value: TValue,
): void {
  let values = map.get(key);
  if (values === undefined) {
    values = new Set();
    map.set(key, values);
  }
  values.add(value);
}

function readSet<TKey, TValue>(
  map: ReadonlyMap<TKey, ReadonlySet<TValue>>,
  key: TKey,
): readonly TValue[] {
  return [...(map.get(key) ?? [])];
}

function removeFromSet<TKey, TValue>(
  map: Map<TKey, Set<TValue>>,
  key: TKey,
  value: TValue,
): void {
  const values = map.get(key);
  if (values === undefined) {
    return;
  }
  values.delete(value);
  if (values.size === 0) {
    map.delete(key);
  }
}

function handleCharactersByRecordKind(records: Iterable<KernelStoreRecord>) {
  const counts = new Map<string, number>();
  for (const record of records) {
    counts.set(record.kind, (counts.get(record.kind) ?? 0) + record.handle.length);
  }
  return sortedCountRows(counts);
}

function handleCharactersByProductKind(records: Iterable<MaterializedProduct>) {
  const counts = new Map<string, number>();
  for (const record of records) {
    counts.set(record.productKindKey, (counts.get(record.productKindKey) ?? 0) + record.handle.length);
  }
  return sortedCountRows(counts);
}

function sourceSpanRoleRows(records: Iterable<SemanticAddress>) {
  return countSemanticRuntimeRowsBy(
    records,
    (record) => record.kind === 'source-span-address' ? record.role : null,
  );
}

function sourceFileRoleRows(records: Iterable<SemanticAddress>) {
  return countSemanticRuntimeRowsBy(
    records,
    (record) => record.kind === 'source-file-address' ? record.role : null,
  );
}

function handleCharactersBySourceSpanRole(records: Iterable<SemanticAddress>) {
  const counts = new Map<string, number>();
  for (const record of records) {
    if (record.kind !== 'source-span-address') {
      continue;
    }
    counts.set(record.role, (counts.get(record.role) ?? 0) + record.handle.length);
  }
  return sortedCountRows(counts);
}

function countDetailKindRows(entries: Iterable<{ readonly slot: { readonly detailKind: string } }>): readonly SemanticRuntimeCountRow[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.slot.detailKind, (counts.get(entry.slot.detailKind) ?? 0) + 1);
  }
  return sortedCountRows(counts);
}

/**
 * Hot in-memory analysis store for normalized kernel records and handle expansion.
 *
 * The store owns record identity, graph navigation, and vocabulary validation.
 * It does not currently own rich product-detail objects. Materializers may carry
 * those objects in emissions while assembling the hot world, but durable
 * product expansion needs a typed layer rather than generic store payloads.
 */
export class KernelStore {
  readonly handles: KernelHandleFactory;
  // Keys are the live insertion order. A replacement deletes and reinserts
  // its handle, while a retained record keeps its original position.
  private readonly records = new Map<KernelRecordHandle, KernelStoreRecord>();
  private readonly recordLifetimeOrdinalByHandle = new Map<KernelRecordHandle, number>();
  private readonly recordMutationOrdinalByHandle = new Map<KernelRecordHandle, number>();
  private readonly addresses = new Map<AddressHandle, SemanticAddress>();
  private readonly identities = new Map<IdentityHandle, SemanticIdentity>();
  private readonly evidence = new Map<EvidenceHandle, EvidenceRecord>();
  private readonly provenance = new Map<ProvenanceHandle, ProvenanceRecord>();
  private readonly claims = new Map<ClaimHandle, SemanticClaim>();
  private readonly openSeams = new Map<OpenSeamHandle, OpenSeam>();
  private readonly products = new Map<ProductHandle, MaterializedProduct>();
  private readonly materializations = new Map<MaterializationHandle, MaterializationRecord>();
  private readonly materializationHandlesByOwner = new Map<MaterializationOwnerHandle, Set<MaterializationHandle>>();
  private readonly sourceFileAddressesByPath = new Map<string, Set<AddressHandle>>();
  private readonly productsByKind = new Map<ProductKindKey, Set<ProductHandle>>();
  private readonly evidenceByAddress = new Map<AddressHandle, Set<EvidenceHandle>>();
  private readonly evidenceByIdentity = new Map<IdentityHandle, Set<EvidenceHandle>>();
  private readonly provenanceByEvidence = new Map<EvidenceHandle, Set<ProvenanceHandle>>();
  private readonly claimsBySubject = new Map<AddressHandle | IdentityHandle | ProductHandle, Set<ClaimHandle>>();
  private readonly claimsByObject = new Map<AddressHandle | IdentityHandle | ProductHandle, Set<ClaimHandle>>();
  private readonly claimsByPredicate = new Map<ClaimPredicateKey, Set<ClaimHandle>>();
  private readonly sidecarIndexes = new Map<string, KernelStoreSidecarIndex>();
  // Only details can refer to another detail occupancy. Count incoming
  // references from both catalogs, including direct writes and lifetime
  // removal, without retaining any payload or re-running a projector.
  private readonly incomingProductDetails = new Map<ProductHandle, number>();
  private readonly incomingHotDetails = new Map<HotDetailHandle, number>();
  private readonly immediatePublicationOwner = {};
  private readonly replaceableStorePublicationOwner = {};
  private readonly activePublicationOwners = new Map<KernelPublicationManifest, object>();
  private readonly activeAnswerLocalOwnerStack: object[] = [];
  private readonly answerLocalRecordOwnership = createKernelAnswerLocalOwnership<KernelRecordHandle>();
  private readonly answerLocalProductDetailOwnership = createKernelAnswerLocalOwnership<ProductHandle>();
  private readonly answerLocalHotDetailOwnership = createKernelAnswerLocalOwnership<HotDetailHandle>();
  private readonly retiredAnswers = new WeakMap<object, KernelStoreExactDisposalHandles>();
  private computationLifecycle: KernelStoreComputationLifecycle | null = null;
  private handleCharacterCount = 0;
  private nextLifetimeOrdinal = 0;
  // Replacement can inherit a younger foreign lifetime without allocating one here.
  private highestPublicationLifetime = -1;
  private readonly issuedMarkers = new WeakSet<KernelStoreLifetimeMarker>();
  private nextMutationOrdinal = 0;
  private mutationPhase = KernelStoreMutationPhase.Idle;
  readonly hotDetails: HotDetailCatalog;
  readonly productDetails: ProductDetailCatalog;

  constructor(
    /** Human-readable key for the active analysis store; not a persistence authority. */
    storeKey: string,
  ) {
    this.handles = new KernelHandleFactory(storeKey);
    const allocateLifetimeOrdinal = () => this.allocateLifetimeOrdinal();
    const allocateMutationOrdinal = () => this.allocateMutationOrdinal();
    this.productDetails = new ProductDetailCatalog(
      (handle) => this.readProduct(handle),
      allocateLifetimeOrdinal,
      allocateMutationOrdinal,
      () => this.assertDetailMutationAllowed(),
      (handle, references) => {
        this.countDetailReferences(references, 1);
        this.observeActiveBornAnswerLocalHandle(this.answerLocalProductDetailOwnership, handle);
      },
      (handle) => this.observeActiveBorrowedAnswerLocalHandle(this.answerLocalProductDetailOwnership, handle),
      (handle, references) => {
        this.countDetailReferences(references, -1);
        forgetAnswerLocalHandle(this.answerLocalProductDetailOwnership, handle);
      },
    );
    this.hotDetails = new HotDetailCatalog(
      (handle) => this.readProduct(handle),
      allocateLifetimeOrdinal,
      allocateMutationOrdinal,
      () => this.assertDetailMutationAllowed(),
      (handle, references) => {
        this.countDetailReferences(references, 1);
        this.observeActiveBornAnswerLocalHandle(this.answerLocalHotDetailOwnership, handle);
      },
      (handle) => this.observeActiveBorrowedAnswerLocalHandle(this.answerLocalHotDetailOwnership, handle),
      (handle, references) => {
        this.countDetailReferences(references, -1);
        forgetAnswerLocalHandle(this.answerLocalHotDetailOwnership, handle);
      },
    );
  }

  readProductDetail<TDetail>(
    slot: ProductDetailSlot<TDetail>,
    productHandle: ProductHandle,
  ): TDetail | null {
    return this.productDetails.read(slot, productHandle);
  }

  readHotDetail<TDetail>(slot: HotDetailSlot<TDetail>, handle: HotDetailHandle): TDetail | null {
    return this.hotDetails.read(slot, handle);
  }

  private allocateLifetimeOrdinal(): number {
    return this.nextLifetimeOrdinal++;
  }

  private allocateMutationOrdinal(): number {
    return this.nextMutationOrdinal++;
  }

  readProjectionRevision(): KernelReadProjectionRevision {
    return new KernelReadProjectionRevision(this, this.nextMutationOrdinal, 0);
  }

  /** Add a normalized kernel record and update cheap navigation indexes. */
  private add<TRecord extends KernelStoreRecord>(
    record: TRecord,
    lifetimeOrdinal: number,
  ): TRecord {
    if (this.records.has(record.handle)) {
      throw new Error(`Duplicate kernel record handle in store: ${record.handle}`);
    }
    this.records.set(record.handle, record);
    this.recordLifetimeOrdinalByHandle.set(record.handle, lifetimeOrdinal);
    this.recordMutationOrdinalByHandle.set(record.handle, this.allocateMutationOrdinal());
    this.handleCharacterCount += record.handle.length;
    this.updateIndexes(record, 'add');
    this.observeActiveBornAnswerLocalHandle(this.answerLocalRecordOwnership, record.handle);
    return record;
  }

  /** Commit one record batch atomically enough to prevent duplicate handles before indexing. */
  commit(batch: KernelStoreBatch): void {
    this.assertStoreMutationAllowed('commit a record batch');
    const batchLabel = batch.label ?? '(unnamed batch)';
    const pending = new Map<KernelRecordHandle, KernelStoreRecord>();
    for (const record of batch.records) {
      const handle = record.handle;
      if (pending.has(handle)) {
        throw new Error(`Duplicate kernel record handle within ${batchLabel}: ${record.handle}`);
      }
      if (this.records.has(handle)) {
        throw new Error(`Duplicate kernel record handle in store while committing ${batchLabel}: ${record.handle}`);
      }
      pending.set(handle, record);
    }
    this.validateBatch(batch, handle => pending.get(handle) ?? this.read(handle), batchLabel);

    const lifetimeOrdinal = this.allocateLifetimeOrdinal();
    for (const record of batch.records) {
      this.add(record, lifetimeOrdinal);
    }
  }

  /** Commit only the records from a batch whose handles are not already present in this store. */
  commitMissing(batch: KernelStoreBatch): void {
    this.assertStoreMutationAllowed('commit missing records');
    const missing: KernelStoreRecord[] = [];
    for (const record of batch.records) {
      if (this.records.has(record.handle)) {
        this.observeActiveBorrowedAnswerLocalHandle(this.answerLocalRecordOwnership, record.handle);
      } else {
        missing.push(record);
      }
    }
    if (missing.length === 0) {
      return;
    }
    this.commit(new KernelStoreBatch(missing, batch.label));
  }

  /** Publish immediately when no computation transaction owns the current analysis. */
  publish(plan: KernelPublicationPlan): void {
    const replacement = this.replacePublicationForOwner(
      KernelPublicationManifest.empty,
      plan,
      null,
      this.immediatePublicationOwner,
      storeOwnedPublicationPreflight,
    );
    this.retirePublicationManifest(replacement.manifest, this.immediatePublicationOwner);
  }

  /** Immediate store publication is not tied to a replaceable computation generation. */
  isCurrent(): boolean {
    return true;
  }

  requireCurrent(): void {}

  /** Replace one store-owned publication without an external ownership index. */
  replacePublication(
    previous: KernelPublicationManifest,
    next: KernelPublicationPlan,
  ): KernelPublicationReplacement {
    return this.replacePublicationForOwner(
      previous,
      next,
      null,
      this.replaceableStorePublicationOwner,
      storeOwnedPublicationPreflight,
    );
  }

  /** Replace one externally owned publication after its owner preflights the prepared decisions. */
  replaceOwnedPublication(
    previous: KernelPublicationManifest,
    next: KernelPublicationPlan,
    owner: object,
    preflight: KernelPublicationReplacementPreflight,
  ): KernelPublicationReplacement {
    return this.replacePublicationForOwner(previous, next, null, owner, preflight);
  }

  /** Replace one lifecycle-owned staged candidate while preserving its unforgeable explicit-carry authority. */
  replaceOwnedPublicationCandidate(
    next: SealedKernelPublicationCandidate,
    owner: object,
    preflight: KernelPublicationReplacementPreflight,
    minimumLifetimeOrdinal: number | null = null,
  ): KernelPublicationReplacement {
    this.assertStoreMutationAllowed('replace a staged publication candidate');
    const previous = consumeSealedKernelPublicationCandidate(next, this);
    return this.replacePublicationForOwner(
      previous,
      next.plan,
      next,
      owner,
      preflight,
      minimumLifetimeOrdinal,
    );
  }

  /** Compute candidate decisions through the same comparators used by final replacement, without mutating the store. */
  previewOwnedPublicationDecisions(
    previous: KernelPublicationManifest,
    next: KernelPublicationPlan,
    owner: object,
  ): readonly KernelPublicationDecision[] {
    this.assertStoreMutationAllowed('preview a publication');
    this.mutationPhase = KernelStoreMutationPhase.PreparingPublication;
    try {
      return this.preparePublicationDecisions(previous, next, owner).decisions;
    } finally {
      this.mutationPhase = KernelStoreMutationPhase.Idle;
    }
  }

  /** Preview only the decisions whose retention gates one staged child carry. */
  previewOwnedPublicationCandidateDecisions(
    previous: KernelPublicationManifest,
    next: KernelPublicationDecisionPreviewCandidate,
    owner: object,
  ): readonly KernelPublicationDecision[] {
    assertKernelPublicationDecisionPreviewCandidate(next);
    this.assertStoreMutationAllowed('preview a publication candidate');
    this.mutationPhase = KernelStoreMutationPhase.PreparingPublication;
    try {
      if (next.previousPublication !== previous) {
        throw new Error('Kernel publication decision preview does not belong to the manifest being replaced.');
      }
      this.validatePublicationManifestAuthority(previous, owner, next.label);
      next.assertCurrent();
      const validatedPreviousEntries = new Set<string>();
      for (const target of next.targets) {
        this.validatePreviousPublicationEntry(
          previous,
          target.surface,
          target.handle,
          target.detailKind,
          next.label,
          validatedPreviousEntries,
        );
      }
      // Check the whole prior suffix before comparison. Read the actual projected
      // objects only *after* earlier detail comparisons, as for individual decisions.
      for (const output of next.installing) {
        const handle = output.handle as KernelRecordHandle;
        const record = this.records.get(handle);
        if (!record || record.kind !== output.detailKind || !next.hasPreviousRecord(handle)
          || this.recordLifetimeOrdinalByHandle.get(handle) !== previous.lifetimeOrdinal) {
          throw new Error(`Publication ${next.label} cannot reuse unverified record ${handle}.`);
        }
      }
      const recordDecisions = new Map<KernelRecordHandle, KernelPublicationDecisionKind>();
      const comparisonContext = this.publicationComparisonContext((handle) => this.recordForDecisionPreview(
        previous,
        next,
        handle,
        validatedPreviousEntries,
      ));
      const decisions = next.targets.map((target) => this.previewPublicationDecision(
        target,
        previous,
        next,
        recordDecisions,
        comparisonContext,
        validatedPreviousEntries,
      ));
      for (const output of next.installing) {
        const handle = output.handle as KernelRecordHandle;
        // A detail comparator may have already observed this envelope. Spend
        // the same result rather than re-reading it or changing callback order.
        let decision = recordDecisions.get(handle);
        if (decision == null) {
          const record = this.records.get(handle)!;
          const projected = next.readRecord(handle);
          if (record === projected) continue;
          decision = this.compareOwnedRecordPublication(handle, record, projected, next);
        }
        if (decision !== KernelPublicationDecisionKind.Retain) {
          decisions.push(new KernelPublicationDecision(handle, output.surface, output.detailKind, decision));
        }
      }
      next.assertCurrent();
      return Object.freeze(decisions);
    } finally {
      this.mutationPhase = KernelStoreMutationPhase.Idle;
    }
  }

  /**
   * Prevalidate and synchronously replace one publication across kernel and detail catalogs.
   *
   * JavaScript cannot interleave readers inside the mutation, and every operation that can fail is checked first.
   * The mutation tail contains no callbacks; sidecar reconciliation runs only after the complete post-state is visible.
   */
  private replacePublicationForOwner(
    previous: KernelPublicationManifest,
    next: KernelPublicationPlan,
    decisionCandidate: SealedKernelPublicationCandidate | null,
    owner: object,
    preflight: KernelPublicationReplacementPreflight,
    minimumLifetimeOrdinal: number | null = null,
  ): KernelPublicationReplacement {
    this.assertStoreMutationAllowed('replace a publication');
    this.mutationPhase = KernelStoreMutationPhase.PreparingPublication;
    try {
      const prepared = this.preparePublicationDecisions(previous, next, owner, decisionCandidate);
      const {
        label,
        previousRecordHandles,
        previousProductDetailHandles,
        previousHotDetailHandles,
        recordsByHandle,
        productDetailsByHandle,
        hotDetailsByHandle,
        recordDecisions,
        productDetailPlan,
        hotDetailPlan,
        withdrawnRecordHandles,
        unavailableProductDetailHandles,
        unavailableHotDetailHandles,
        recordsToRemove,
        recordsToAdd,
        dependencyLifetimeOrdinal,
        decisions,
      } = prepared;
      const retiringOwner = enrolledAnswerOwner(previous);
      const retirement = retiringOwner && this.planAnswerRetirement(previous, retiringOwner, prepared, preflight);
      const retiringRecords = retirement?.recordHandles;
      const retiringProducts = retirement?.productDetailHandles;
      const retiringHot = retirement?.hotDetailHandles;
      const oldRecords = includingRetired(previousRecordHandles, retiringRecords);
      const oldProducts = includingRetired(previousProductDetailHandles, retiringProducts);
      const oldHot = includingRetired(previousHotDetailHandles, retiringHot);
      this.validateSurvivingReferences(
        includingRetired(withdrawnRecordHandles, retiringRecords),
        includingRetired(unavailableProductDetailHandles, retiringProducts),
        includingRetired(unavailableHotDetailHandles, retiringHot),
        oldRecords,
        oldProducts,
        oldHot,
        label,
      );

      this.validateNoForeignDetailRemoval(
        includingRetired(recordsToRemove, retiringRecords),
        oldProducts,
        oldHot,
        label,
      );
      this.validateNoSidecarReplacement(includingRetired(productDetailPlan.remove, retiringProducts), label);
      for (const product of prepared.retypedProducts) {
        this.validateSurvivingProductClaims(product, oldRecords, label);
      }
      const ownedProductDetails = productDetailPlan.ownedHandles.map((handle) => {
        const publication = productDetailsByHandle.get(handle);
        if (publication == null) {
          throw new Error(`Publication ${label} lost owned product detail ${handle} during preparation.`);
        }
        return publication;
      });
      const ownedHotDetails = hotDetailPlan.ownedHandles.map((handle) => {
        const publication = hotDetailsByHandle.get(handle);
        if (publication == null) {
          throw new Error(`Publication ${label} lost owned hot detail ${handle} during preparation.`);
        }
        return publication;
      });
      const preparedDetails = this.preparePublicationDetailBindings(
        ownedProductDetails,
        ownedHotDetails,
        recordsByHandle,
        previousRecordHandles,
        recordDecisions,
      );
      const addedProductDetailHandles = new Set(productDetailPlan.add.map((entry) => entry.productHandle));
      const addedHotDetailHandles = new Set(hotDetailPlan.add.map((entry) => entry.handle));

      const effectiveDependencyLifetimeOrdinal = maxOptionalOrdinal(
        dependencyLifetimeOrdinal,
        minimumLifetimeOrdinal,
      );
      const normalizations = [
        ...preparedDetails.productDetails.flatMap((entry) => entry.binding.normalizations),
        ...preparedDetails.hotDetails.flatMap((entry) => entry.binding.normalizations),
      ];
      const provisionalDetailBindings = [
        ...preparedDetails.productDetails,
        ...preparedDetails.hotDetails,
      ].filter((entry) => entry.canAdmitBindingBeforeCommit);
      applyObjectFieldNormalizations(normalizations);
      for (const entry of provisionalDetailBindings) {
        entry.admitBinding();
      }
      try {
        preflight.validate(decisions);
        preflight.validateCurrent();
        // A validation callback can cause an existing sidecar to start
        // indexing an answer's checker shape. That is a new live borrower.
        if (retiringProducts?.length) this.validateNoSidecarReplacement(new Set(retiringProducts), label);
        validateObjectFieldNormalizations(normalizations);
        this.validatePublicationDetailReferenceClosures(
          ownedProductDetails,
          ownedHotDetails,
          label,
        );
        requireGenerationCurrentness(preflight.finalAuthority);
        if (retirement && retiringOwner) this.checkAnswerRetirement(retiringOwner, retirement);
      } catch (error) {
        const rollbackErrors: unknown[] = [];
        for (const entry of [...provisionalDetailBindings].reverse()) {
          try {
            entry.restoreBinding();
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        try {
          restoreObjectFieldNormalizations(normalizations);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
        if (rollbackErrors.length > 0) {
          throw new AggregateError(
            [error, ...rollbackErrors],
            'Kernel publication preflight rejected and could not restore candidate detail bindings.',
          );
        }
        throw error;
      }

      const ownsEntries = recordsByHandle.size > 0
        || productDetailPlan.ownedHandles.length > 0
        || hotDetailPlan.ownedHandles.length > 0;
      const isUnownedImmediatePublication = owner === this.immediatePublicationOwner && !ownsEntries;
      const lifetimeOrdinal = isUnownedImmediatePublication
        ? null
        : Math.max(
          previous.lifetimeOrdinal ?? this.allocateLifetimeOrdinal(),
          effectiveDependencyLifetimeOrdinal ?? -1,
        );
      const manifest = isUnownedImmediatePublication
        ? KernelPublicationManifest.empty
        : new KernelPublicationManifest(
          [...recordsByHandle.keys()],
          productDetailPlan.ownedHandles,
          hotDetailPlan.ownedHandles,
          lifetimeOrdinal,
        );

      this.mutationPhase = KernelStoreMutationPhase.ApplyingPublication;

      if (retirement && retiringOwner) {
        for (const handle of retirement.productDetailHandles) this.productDetails.remove(handle);
        for (const handle of retirement.hotDetailHandles) this.hotDetails.remove(handle);
        for (const handle of retirement.recordHandles) this.removeRecord(handle);
        // Deliver the exact notice only at the app's normal answer disposal,
        // after the registry and its new generation have also committed.
        this.retiredAnswers.set(retiringOwner, retirement);
      }

      for (const handle of productDetailPlan.remove) {
        this.productDetails.remove(handle);
      }
      for (const handle of hotDetailPlan.remove) {
        this.hotDetails.remove(handle);
      }
      for (const handle of recordsToRemove) {
        this.removeRecord(handle);
      }
      if (lifetimeOrdinal != null) {
        this.highestPublicationLifetime = Math.max(this.highestPublicationLifetime, lifetimeOrdinal);
        for (const record of recordsToAdd) {
          this.add(record, lifetimeOrdinal);
        }
        for (const entry of preparedDetails.productDetails) {
          if (addedProductDetailHandles.has(entry.entry.productHandle)) {
            this.productDetails.addPreparedAtLifetime(entry, lifetimeOrdinal);
          }
        }
        for (const entry of preparedDetails.hotDetails) {
          if (addedHotDetailHandles.has(entry.entry.handle)) {
            this.hotDetails.addPreparedAtLifetime(entry, lifetimeOrdinal);
          }
        }
        for (const handle of recordsByHandle.keys()) {
          this.recordLifetimeOrdinalByHandle.set(handle, lifetimeOrdinal);
        }
        for (const handle of productDetailPlan.ownedHandles) {
          this.productDetails.promoteLifetimeOrdinal(handle, lifetimeOrdinal);
        }
        for (const handle of hotDetailPlan.ownedHandles) {
          this.hotDetails.promoteLifetimeOrdinal(handle, lifetimeOrdinal);
        }
      }

      if (previous !== KernelPublicationManifest.empty) {
        this.activePublicationOwners.delete(previous);
      }
      if (manifest !== KernelPublicationManifest.empty) {
        this.activePublicationOwners.set(manifest, owner);
      }
      this.observeActiveAnswerLocalPublication(
        recordsByHandle.keys(),
        productDetailsByHandle.keys(),
        hotDetailsByHandle.keys(),
      );
      return new KernelPublicationReplacement(manifest, decisions);
    } finally {
      this.mutationPhase = KernelStoreMutationPhase.Idle;
    }
  }

  /** Normalize, compare, and analyze one candidate without deciding whether its incomplete post-state is admissible. */
  private preparePublicationDecisions(
    previous: KernelPublicationManifest,
    next: KernelPublicationPlan,
    owner: object,
    decisionCandidate: SealedKernelPublicationCandidate | null = null,
  ): PreparedKernelPublicationDecisions {
    if (decisionCandidate != null && decisionCandidate.plan !== next) {
      throw new Error('Kernel publication carry authority does not belong to the candidate being compared.');
    }
    const label = next.batch.label ?? '(unnamed publication)';
    this.validatePublicationManifestAuthority(previous, owner, label);
    const previousRecordHandles = new Set(previous.recordHandles);
    const previousProductDetailHandles = new Set(previous.productDetailHandles);
    const previousHotDetailHandles = new Set(previous.hotDetailHandles);
    this.validatePublicationManifest(
      previousRecordHandles,
      previousProductDetailHandles,
      previousHotDetailHandles,
      previous.lifetimeOrdinal,
      label,
    );
    this.validatePublicationAdmissionSnapshots(next, label);

    const recordsByHandle = decisionCandidate?.recordsByHandle
      ?? normalizedPublicationRecords(next.batch.records, label);
    const productDetailsByHandle = decisionCandidate?.productDetailsByHandle
      ?? normalizedProductDetailPublications(next.productDetails, label);
    const hotDetailsByHandle = decisionCandidate?.hotDetailsByHandle
      ?? normalizedHotDetailPublications(next.hotDetails, label);
    this.validatePublicationRecordOwnership(recordsByHandle, previousRecordHandles, label);
    // Validation and comparison must see the same post-state: incoming
    // records win, withdrawn handles disappear, other owners stay visible.
    const readNext: ReadKernelRecord = handle => recordsByHandle.get(handle)
      ?? (previousRecordHandles.has(handle) ? null : this.read(handle));
    // Frozen records still see the candidate's new endpoint kinds. Do not lose
    // validation by treating a closed writer as external to this publication.
    this.validateBatch(next.batch, readNext, label, decisionCandidate?.installedRecordRevisions.size
      ? recordsByHandle : null);
    const recordDecisions = this.recordPublicationDecisions(
      previousRecordHandles,
      recordsByHandle,
      decisionCandidate,
    );
    const comparisonContext = this.publicationComparisonContext(readNext);
    const productDetailPlan = this.prepareProductDetailPublication(
      previousProductDetailHandles,
      productDetailsByHandle,
      recordsByHandle,
      previousRecordHandles,
      recordDecisions,
      comparisonContext,
      label,
      decisionCandidate,
    );
    const hotDetailPlan = this.prepareHotDetailPublication(
      previousHotDetailHandles,
      hotDetailsByHandle,
      recordsByHandle,
      previousRecordHandles,
      recordDecisions,
      comparisonContext,
      label,
      decisionCandidate,
    );
    const dependencyLifetimeOrdinal = this.analyzePublicationDependencies(
      productDetailsByHandle,
      hotDetailsByHandle,
      recordsByHandle,
      previousRecordHandles,
      previousProductDetailHandles,
      previousHotDetailHandles,
      productDetailPlan.borrowedLifetimeOrdinals,
      hotDetailPlan.borrowedLifetimeOrdinals,
      label,
    );
    const withdrawnRecordHandles = handlesForDecision(recordDecisions, KernelPublicationDecisionKind.Withdraw);
    const unavailableProductDetailHandles = new Set(productDetailPlan.decisions
      .filter((decision) => {
        const handle = decision.handle as ProductHandle;
        return decision.decision === KernelPublicationDecisionKind.Withdraw
          || this.productDetails.readEntry(handle)?.slot.detailKind
            !== productDetailsByHandle.get(handle)?.slot.detailKind;
      })
      .map((decision) => decision.handle as ProductHandle));
    const unavailableHotDetailHandles = new Set(hotDetailPlan.decisions
      .filter((decision) => {
        const handle = decision.handle as HotDetailHandle;
        return decision.decision === KernelPublicationDecisionKind.Withdraw
          || this.hotDetails.readEntry(handle)?.slot.detailKind
            !== hotDetailsByHandle.get(handle)?.slot.detailKind;
      })
      .map((decision) => decision.handle as HotDetailHandle));
    const replacedRecordHandles = handlesForDecisions(recordDecisions, [
      KernelPublicationDecisionKind.RefreshWitness,
      KernelPublicationDecisionKind.Replace,
    ]);
    const recordsToRemove = new Set([...withdrawnRecordHandles, ...replacedRecordHandles]);
    const retypedProducts: MaterializedProduct[] = [];
    const recordsToAdd = next.batch.records.filter((record) => {
      const decision = recordDecisions.get(record.handle);
      if (decision === KernelPublicationDecisionKind.Replace && record.kind === 'materialized-product'
        && this.products.get(record.handle)?.productKindKey !== record.productKindKey) {
        retypedProducts.push(record);
      }
      return decision === KernelPublicationDecisionKind.Publish
        || decision === KernelPublicationDecisionKind.RefreshWitness
        || decision === KernelPublicationDecisionKind.Replace;
    });
    const decisions = Object.freeze([
      ...publicationDecisionRows(
        recordDecisions,
        KernelPublicationSurface.Record,
        (handle) => recordsByHandle.get(handle)?.kind ?? this.records.get(handle)?.kind ?? 'kernel-record',
      ),
      ...productDetailPlan.decisions,
      ...hotDetailPlan.decisions,
    ]);
    return {
      label,
      previousRecordHandles,
      previousProductDetailHandles,
      previousHotDetailHandles,
      recordsByHandle,
      productDetailsByHandle,
      hotDetailsByHandle,
      recordDecisions,
      productDetailPlan,
      hotDetailPlan,
      withdrawnRecordHandles,
      unavailableProductDetailHandles,
      unavailableHotDetailHandles,
      recordsToRemove,
      recordsToAdd,
      retypedProducts,
      dependencyLifetimeOrdinal,
      decisions,
    };
  }

  private validatePublicationManifestAuthority(
    manifest: KernelPublicationManifest,
    owner: object,
    label: string,
  ): void {
    if (
      manifest !== KernelPublicationManifest.empty
      && this.activePublicationOwners.get(manifest) !== owner
    ) {
      throw new Error(`Publication ${label} cannot replace a stale or foreign publication manifest.`);
    }
  }

  /** Revoke a committed manifest when lifetime disposal removes its computation state. */
  retirePublicationManifest(manifest: KernelPublicationManifest, owner: object): void {
    this.assertStoreMutationAllowed('retire a publication manifest');
    if (manifest === KernelPublicationManifest.empty) {
      return;
    }
    if (this.activePublicationOwners.get(manifest) !== owner) {
      throw new Error('Cannot retire a stale, foreign, or differently owned publication manifest.');
    }
    this.activePublicationOwners.delete(manifest);
  }

  private validatePublicationManifest(
    recordHandles: ReadonlySet<KernelRecordHandle>,
    productDetailHandles: ReadonlySet<ProductHandle>,
    hotDetailHandles: ReadonlySet<HotDetailHandle>,
    lifetimeOrdinal: number | null,
    label: string,
  ): void {
    if (
      lifetimeOrdinal == null
      && (recordHandles.size > 0 || productDetailHandles.size > 0 || hotDetailHandles.size > 0)
    ) {
      throw new Error(`Publication ${label} cannot replace owned entries without their lifetime identity.`);
    }
    for (const handle of recordHandles) {
      if (!this.records.has(handle)) {
        throw new Error(`Publication ${label} cannot replace missing owned record ${handle}.`);
      }
      if (this.recordLifetimeOrdinalByHandle.get(handle) !== lifetimeOrdinal) {
        throw new Error(`Publication ${label} does not own record ${handle}.`);
      }
    }
    for (const handle of productDetailHandles) {
      if (this.productDetails.readEntry(handle) == null) {
        throw new Error(`Publication ${label} cannot replace missing owned product detail ${handle}.`);
      }
      if (this.productDetails.readLifetimeOrdinal(handle) !== lifetimeOrdinal) {
        throw new Error(`Publication ${label} does not own product detail ${handle}.`);
      }
    }
    for (const handle of hotDetailHandles) {
      if (this.hotDetails.readEntry(handle) == null) {
        throw new Error(`Publication ${label} cannot replace missing owned hot detail ${handle}.`);
      }
      if (this.hotDetails.readLifetimeOrdinal(handle) !== lifetimeOrdinal) {
        throw new Error(`Publication ${label} does not own hot detail ${handle}.`);
      }
    }
  }

  private validatePreviousPublicationEntry(
    manifest: KernelPublicationManifest,
    surface: KernelPublicationSurface,
    handle: string,
    expectedKind: string | null,
    label: string,
    validatedEntries: Set<string>,
  ): void {
    const key = `${surface}:${handle}`;
    if (validatedEntries.has(key)) return;
    const lifetimeOrdinal = manifest.lifetimeOrdinal;
    if (lifetimeOrdinal == null) {
      throw new Error(`Publication ${label} cannot preview owned entry ${handle} without its lifetime identity.`);
    }
    let actualKind: string;
    let actualLifetimeOrdinal: number | null;
    switch (surface) {
      case KernelPublicationSurface.Record: {
        const record = this.records.get(handle as KernelRecordHandle) ?? null;
        if (record == null) {
          throw new Error(`Publication ${label} cannot preview missing owned record ${handle}.`);
        }
        actualKind = record.kind;
        actualLifetimeOrdinal = this.recordLifetimeOrdinalByHandle.get(handle as KernelRecordHandle) ?? null;
        break;
      }
      case KernelPublicationSurface.ProductDetail: {
        const entry = this.productDetails.readEntry(handle as ProductHandle);
        if (entry == null) {
          throw new Error(`Publication ${label} cannot preview missing owned product detail ${handle}.`);
        }
        actualKind = entry.slot.detailKind;
        actualLifetimeOrdinal = this.productDetails.readLifetimeOrdinal(handle as ProductHandle);
        break;
      }
      case KernelPublicationSurface.HotDetail: {
        const entry = this.hotDetails.readEntry(handle as HotDetailHandle);
        if (entry == null) {
          throw new Error(`Publication ${label} cannot preview missing owned hot detail ${handle}.`);
        }
        actualKind = entry.slot.detailKind;
        actualLifetimeOrdinal = this.hotDetails.readLifetimeOrdinal(handle as HotDetailHandle);
        break;
      }
    }
    if (actualLifetimeOrdinal !== lifetimeOrdinal) {
      throw new Error(`Publication ${label} does not own ${surface} ${handle}.`);
    }
    if (expectedKind != null && actualKind !== expectedKind) {
      throw new Error(
        `Publication ${label} cannot preview ${surface} ${handle} as ${expectedKind}; committed kind is ${actualKind}.`,
      );
    }
    validatedEntries.add(key);
  }

  private validatePublicationAdmissionSnapshots(
    plan: KernelPublicationPlan,
    label: string,
  ): void {
    const productHandles = new Set<ProductHandle>();
    for (const snapshot of plan.productDetailAdmissionSnapshots) {
      if (productHandles.has(snapshot.productHandle)) {
        throw new Error(`Publication ${label} has duplicate admission evidence for ${snapshot.productHandle}.`);
      }
      productHandles.add(snapshot.productHandle);
      if (
        this.productDetails.readEntry(snapshot.productHandle) !== snapshot.expectedEntry
        || this.productDetails.readMutationOrdinal(snapshot.productHandle)
        !== snapshot.committedRevision.mutationOrdinal
        || this.productDetails.readLifetimeOrdinal(snapshot.productHandle)
        !== snapshot.committedRevision.lifetimeOrdinal
      ) {
        throw new Error(
          `Publication ${label} cannot commit product detail ${snapshot.productHandle}; `
          + 'catalog admission changed after staging.',
        );
      }
    }
    const hotHandles = new Set<HotDetailHandle>();
    for (const snapshot of plan.hotDetailAdmissionSnapshots) {
      if (hotHandles.has(snapshot.handle)) {
        throw new Error(`Publication ${label} has duplicate admission evidence for ${snapshot.handle}.`);
      }
      hotHandles.add(snapshot.handle);
      if (
        this.hotDetails.readEntry(snapshot.handle) !== snapshot.expectedEntry
        || this.hotDetails.readMutationOrdinal(snapshot.handle)
        !== snapshot.committedRevision.mutationOrdinal
        || this.hotDetails.readLifetimeOrdinal(snapshot.handle)
        !== snapshot.committedRevision.lifetimeOrdinal
      ) {
        throw new Error(
          `Publication ${label} cannot commit hot detail ${snapshot.handle}; `
          + 'catalog admission changed after staging.',
        );
      }
    }
  }

  private validatePublicationRecordOwnership(
    recordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    label: string,
  ): void {
    for (const handle of recordsByHandle.keys()) {
      if (this.records.has(handle) && !previousRecordHandles.has(handle)) {
        throw new Error(`Publication ${label} cannot claim record ${handle}; another owner already published it.`);
      }
    }
  }

  private analyzePublicationDependencies(
    productDetailsByHandle: ReadonlyMap<ProductHandle, KernelProductDetailPublication<unknown>>,
    hotDetailsByHandle: ReadonlyMap<HotDetailHandle, KernelHotDetailPublication<unknown>>,
    recordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    previousProductDetailHandles: ReadonlySet<ProductHandle>,
    previousHotDetailHandles: ReadonlySet<HotDetailHandle>,
    borrowedProductDetailLifetimes: ReadonlyMap<ProductHandle, number>,
    borrowedHotDetailLifetimes: ReadonlyMap<HotDetailHandle, number>,
    label: string,
  ): number | null {
    const context: KernelPublicationDependencyResolutionContext = {
      recordsByHandle,
      productDetailsByHandle,
      hotDetailsByHandle,
      borrowedProductDetailLifetimes,
      borrowedHotDetailLifetimes,
      previousRecordHandles,
      previousProductDetailHandles,
      previousHotDetailHandles,
      label,
    };
    let lifetimeOrdinal: number | null = null;
    const consume = (
      surface: KernelPublicationSurface,
      handle: string,
      detailKind: string | null,
      owner: string,
    ): void => {
      lifetimeOrdinal = maxOptionalOrdinal(
        lifetimeOrdinal,
        this.resolvePublicationDependency(surface, handle, detailKind, context, owner),
      );
    };
    const consumeForeignEnvelope = (handle: KernelRecordHandle): void => {
      if (recordsByHandle.has(handle) || previousRecordHandles.has(handle)) {
        return;
      }
      lifetimeOrdinal = maxOptionalOrdinal(
        lifetimeOrdinal,
        this.recordLifetimeOrdinalByHandle.get(handle) ?? null,
      );
    };

    for (const record of recordsByHandle.values()) {
      for (const reference of referencedKernelRecordHandles(record)) {
        consume(KernelPublicationSurface.Record, reference, null, record.handle);
      }
    }
    for (const publication of productDetailsByHandle.values()) {
      if (borrowedProductDetailLifetimes.has(publication.productHandle)) {
        continue;
      }
      consumeForeignEnvelope(publication.productHandle);
      for (const reference of publication.references) {
        consume(
          reference.surface,
          reference.handle,
          reference.detailKind,
          `${publication.slot.detailKind} ${publication.productHandle}`,
        );
      }
    }
    for (const publication of hotDetailsByHandle.values()) {
      if (borrowedHotDetailLifetimes.has(publication.handle)) {
        continue;
      }
      consumeForeignEnvelope(publication.ownerProductHandle);
      for (const reference of publication.references) {
        consume(
          reference.surface,
          reference.handle,
          reference.detailKind,
          `${publication.slot.detailKind} ${publication.handle}`,
        );
      }
    }
    for (const borrowedLifetimeOrdinal of borrowedProductDetailLifetimes.values()) {
      lifetimeOrdinal = maxOptionalOrdinal(lifetimeOrdinal, borrowedLifetimeOrdinal);
    }
    for (const borrowedLifetimeOrdinal of borrowedHotDetailLifetimes.values()) {
      lifetimeOrdinal = maxOptionalOrdinal(lifetimeOrdinal, borrowedLifetimeOrdinal);
    }
    return lifetimeOrdinal;
  }

  private resolvePublicationDependency(
    surface: KernelPublicationSurface,
    handle: string,
    detailKind: string | null,
    context: KernelPublicationDependencyResolutionContext,
    owner: string,
  ): number | null {
    switch (surface) {
      case KernelPublicationSurface.Record: {
        const recordHandle = handle as KernelRecordHandle;
        if (context.recordsByHandle.has(recordHandle)) {
          return null;
        }
        if (!context.previousRecordHandles.has(recordHandle) && this.records.has(recordHandle)) {
          return this.recordLifetimeOrdinalByHandle.get(recordHandle) ?? null;
        }
        break;
      }
      case KernelPublicationSurface.ProductDetail: {
        const productHandle = handle as ProductHandle;
        if (
          context.productDetailsByHandle.has(productHandle)
          && !context.borrowedProductDetailLifetimes.has(productHandle)
        ) {
          if (context.productDetailsByHandle.get(productHandle)?.slot.detailKind === detailKind) {
            return null;
          }
          break;
        }
        const entry = context.previousProductDetailHandles.has(productHandle)
          ? null
          : this.productDetails.readEntry(productHandle);
        if (entry?.slot.detailKind === detailKind) {
          return this.productDetails.readLifetimeOrdinal(productHandle);
        }
        break;
      }
      case KernelPublicationSurface.HotDetail: {
        const hotHandle = handle as HotDetailHandle;
        if (
          context.hotDetailsByHandle.has(hotHandle)
          && !context.borrowedHotDetailLifetimes.has(hotHandle)
        ) {
          if (context.hotDetailsByHandle.get(hotHandle)?.slot.detailKind === detailKind) {
            return null;
          }
          break;
        }
        const entry = context.previousHotDetailHandles.has(hotHandle)
          ? null
          : this.hotDetails.readEntry(hotHandle);
        if (entry?.slot.detailKind === detailKind) {
          return this.hotDetails.readLifetimeOrdinal(hotHandle);
        }
        break;
      }
    }
    throw new Error(
      `Publication ${context.label} leaves ${owner} referencing unavailable ${surface} ${handle}`
      + `${detailKind == null ? '' : ` with detail kind ${detailKind}`}.`,
    );
  }

  /** Reject payload mutation that would detach the admitted object from its validated dependency closure. */
  private validatePublicationDetailReferenceClosures(
    productDetails: readonly KernelProductDetailPublication<unknown>[],
    hotDetails: readonly KernelHotDetailPublication<unknown>[],
    label: string,
  ): void {
    for (const publication of productDetails) {
      const current = publication.slot.referencesFor(publication.detail);
      if (!sameKernelDetailReferences(publication.references, current)) {
        throw new Error(
          `Publication ${label} changed ${publication.slot.detailKind} ${publication.productHandle} `
          + 'structural references after staging.',
        );
      }
    }
    for (const publication of hotDetails) {
      const current = publication.slot.referencesFor(publication.detail);
      if (!sameKernelDetailReferences(publication.references, current)) {
        throw new Error(
          `Publication ${label} changed ${publication.slot.detailKind} ${publication.handle} `
          + 'structural references after staging.',
        );
      }
    }
  }

  private previewPublicationDecision(
    target: KernelPublicationEntryDescriptor,
    previousPublication: KernelPublicationManifest,
    candidate: KernelPublicationDecisionPreviewCandidate,
    recordDecisions: Map<KernelRecordHandle, KernelPublicationDecisionKind>,
    comparisonContext: KernelPublicationComparisonContext,
    validatedPreviousEntries: Set<string>,
  ): KernelPublicationDecision {
    switch (target.surface) {
      case KernelPublicationSurface.Record: {
        const handle = target.handle as KernelRecordHandle;
        const decision = this.previewRecordPublicationDecision(
          handle,
          previousPublication,
          candidate,
          recordDecisions,
          validatedPreviousEntries,
        );
        if (decision == null) {
          throw new Error(`Publication ${candidate.label} cannot preview unowned record ${handle}.`);
        }
        return new KernelPublicationDecision(handle, target.surface, target.detailKind, decision);
      }
      case KernelPublicationSurface.ProductDetail: {
        const handle = target.handle as ProductHandle;
        const existing = this.productDetails.readEntry(handle);
        const publication = candidate.readProductDetail(handle);
        if (existing == null || publication == null) {
          throw new Error(`Publication ${candidate.label} cannot preview missing product detail ${handle}.`);
        }
        this.validateProductDetailEnvelopeAgainst(
          publication,
          this.productForDecisionPreview(
            previousPublication,
            candidate,
            publication.productHandle,
            validatedPreviousEntries,
          ),
          candidate.label,
        );
        const decision = this.compareOwnedProductDetailPublication(
          handle,
          existing,
          publication,
          this.previewRecordPublicationDecision(
            publication.productHandle,
            previousPublication,
            candidate,
            recordDecisions,
            validatedPreviousEntries,
          ),
          comparisonContext,
          candidate,
        );
        return new KernelPublicationDecision(handle, target.surface, target.detailKind, decision);
      }
      case KernelPublicationSurface.HotDetail: {
        const handle = target.handle as HotDetailHandle;
        const existing = this.hotDetails.readEntry(handle);
        const publication = candidate.readHotDetail(handle);
        if (existing == null || publication == null) {
          throw new Error(`Publication ${candidate.label} cannot preview missing hot detail ${handle}.`);
        }
        this.validateHotDetailOwnerAgainst(
          publication,
          this.productForDecisionPreview(
            previousPublication,
            candidate,
            publication.ownerProductHandle,
            validatedPreviousEntries,
          ),
          candidate.label,
        );
        if (existing.ownerProductHandle !== publication.ownerProductHandle) {
          throw new Error(
            `Publication ${candidate.label} cannot move hot detail ${handle} from owner `
            + `${existing.ownerProductHandle} to ${publication.ownerProductHandle}.`,
          );
        }
        const decision = this.compareOwnedHotDetailPublication(
          handle,
          existing,
          publication,
          this.previewRecordPublicationDecision(
            publication.ownerProductHandle,
            previousPublication,
            candidate,
            recordDecisions,
            validatedPreviousEntries,
          ),
          comparisonContext,
          candidate,
        );
        return new KernelPublicationDecision(handle, target.surface, target.detailKind, decision);
      }
    }
  }

  private previewRecordPublicationDecision(
    handle: KernelRecordHandle,
    previousPublication: KernelPublicationManifest,
    candidate: KernelPublicationDecisionPreviewCandidate,
    decisions: Map<KernelRecordHandle, KernelPublicationDecisionKind>,
    validatedPreviousEntries: Set<string>,
  ): KernelPublicationDecisionKind | null {
    const cached = decisions.get(handle);
    if (cached != null) return cached;
    let decision: KernelPublicationDecisionKind | null = null;
    if (candidate.hasPreviousRecord(handle)) {
      decision = this.compareOwnedRecordPublication(
        handle,
        this.records.get(handle) ?? null,
        this.recordForDecisionPreview(
          previousPublication,
          candidate,
          handle,
          validatedPreviousEntries,
        ),
        candidate,
      );
    } else if (candidate.hasStagedRecord(handle)) {
      decision = KernelPublicationDecisionKind.Publish;
    }
    if (decision != null) decisions.set(handle, decision);
    return decision;
  }

  private recordForDecisionPreview(
    previousPublication: KernelPublicationManifest,
    candidate: KernelPublicationDecisionPreviewCandidate,
    handle: KernelRecordHandle,
    validatedPreviousEntries: Set<string>,
  ): KernelStoreRecord | null {
    if (candidate.hasPreviousRecord(handle)) {
      this.validatePreviousPublicationEntry(
        previousPublication,
        KernelPublicationSurface.Record,
        handle,
        null,
        candidate.label,
        validatedPreviousEntries,
      );
    }
    return candidate.readRecord(handle);
  }

  private productForDecisionPreview(
    previousPublication: KernelPublicationManifest,
    candidate: KernelPublicationDecisionPreviewCandidate,
    handle: ProductHandle,
    validatedPreviousEntries: Set<string>,
  ): MaterializedProduct | null {
    const record = this.recordForDecisionPreview(
      previousPublication,
      candidate,
      handle,
      validatedPreviousEntries,
    );
    return record?.kind === 'materialized-product' ? record : null;
  }

  private compareOwnedRecordPublication(
    handle: KernelRecordHandle,
    previous: KernelStoreRecord | null,
    next: KernelStoreRecord | null,
    decisionCandidate: KernelPublicationComparisonAuthority | null,
  ): KernelPublicationDecisionKind {
    if (
      next != null
      && previous != null
      && decisionCandidate?.explicitlyRetains(KernelPublicationSurface.Record, handle, next.kind) === true
    ) {
      if (next !== previous) {
        throw new Error(`Explicitly carried record ${handle} is not the exact committed record.`);
      }
      return KernelPublicationDecisionKind.Retain;
    }
    return next == null || previous == null
      ? KernelPublicationDecisionKind.Withdraw
      : compareKernelRecords(previous, next);
  }

  private recordPublicationDecisions(
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    nextByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    decisionCandidate: SealedKernelPublicationCandidate | null,
  ): ReadonlyMap<KernelRecordHandle, KernelPublicationDecisionKind> {
    const decisions = new Map<KernelRecordHandle, KernelPublicationDecisionKind>();
    for (const handle of previousRecordHandles) {
      const next = nextByHandle.get(handle) ?? null;
      const previous = this.records.get(handle) ?? null;
      const installed = decisionCandidate?.installedRecordRevisions.get(handle);
      if (installed != null) {
        if (!previous || previous !== next || this.recordMutationOrdinalByHandle.get(handle) !== installed) {
          throw new Error(`Installed record ${handle} no longer denotes the exact prior revision.`);
        }
        continue;
      }
      decisions.set(handle, this.compareOwnedRecordPublication(handle, previous, next, decisionCandidate));
    }
    for (const handle of nextByHandle.keys()) {
      if (!previousRecordHandles.has(handle)) {
        decisions.set(handle, KernelPublicationDecisionKind.Publish);
      }
    }
    return decisions;
  }

  private publicationComparisonContext(
    readNextRecord: ReadKernelRecord,
  ): KernelPublicationComparisonContext {
    return {
      compareRecordHandles: (previousHandle, nextHandle) => {
        if (previousHandle == null || nextHandle == null) {
          return previousHandle === nextHandle
            ? KernelPublicationDecisionKind.Retain
            : KernelPublicationDecisionKind.Replace;
        }
        if (previousHandle !== nextHandle) {
          return KernelPublicationDecisionKind.Replace;
        }
        const previous = this.records.get(previousHandle) ?? null;
        const next = readNextRecord(nextHandle);
        return previous == null || next == null
          ? previous === next
            ? KernelPublicationDecisionKind.Retain
            : KernelPublicationDecisionKind.Replace
          : compareKernelRecords(previous, next);
      },
    };
  }

  private compareOwnedProductDetailPublication(
    handle: ProductHandle,
    existing: ProductDetailEntry<unknown>,
    publication: KernelProductDetailPublication<unknown>,
    productDecision: KernelPublicationDecisionKind | null | undefined,
    comparisonContext: KernelPublicationComparisonContext,
    decisionCandidate: KernelPublicationComparisonAuthority | null,
  ): KernelPublicationDecisionKind {
    let decision = compareProductDetailPublication(existing, publication, comparisonContext);
    if (decisionCandidate?.explicitlyRetains(
      KernelPublicationSurface.ProductDetail,
      handle,
      publication.slot.detailKind,
    ) === true) {
      if (publication.slot !== existing.slot || publication.detail !== existing.detail) {
        throw new Error(`Explicitly carried product detail ${handle} is not the exact committed entry.`);
      }
      if (sameKernelDetailReferences(existing.references, publication.references)) {
        decision = KernelPublicationDecisionKind.Retain;
      }
    }
    return decision === KernelPublicationDecisionKind.Retain
      && productDecision !== KernelPublicationDecisionKind.Retain
      ? KernelPublicationDecisionKind.RefreshWitness
      : decision;
  }

  private prepareProductDetailPublication(
    previousHandles: ReadonlySet<ProductHandle>,
    nextByHandle: ReadonlyMap<ProductHandle, KernelProductDetailPublication<unknown>>,
    nextRecordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    recordDecisions: ReadonlyMap<KernelRecordHandle, KernelPublicationDecisionKind>,
    comparisonContext: KernelPublicationComparisonContext,
    label: string,
    decisionCandidate: SealedKernelPublicationCandidate | null,
  ): PreparedProductDetailPublication {
    const ownedHandles: ProductHandle[] = [];
    const borrowedLifetimeOrdinals = new Map<ProductHandle, number>();
    const add: KernelProductDetailPublication<unknown>[] = [];
    const remove = new Set<ProductHandle>();
    const decisions: KernelPublicationDecision[] = [];

    for (const handle of previousHandles) {
      const publication = nextByHandle.get(handle) ?? null;
      const existing = this.productDetails.readEntry(handle);
      if (publication == null) {
        remove.add(handle);
        decisions.push(new KernelPublicationDecision(
          handle,
          KernelPublicationSurface.ProductDetail,
          existing?.slot.detailKind ?? 'product-detail',
          KernelPublicationDecisionKind.Withdraw,
        ));
        continue;
      }
      if (existing == null) {
        throw new Error(`Publication ${label} lost owned product detail ${handle} before replacement.`);
      }
      this.validateProductDetailEnvelope(publication, nextRecordsByHandle, previousRecordHandles, label);
      const productDecision = decisionCandidate?.installedRecordRevisions.has(handle)
        ? KernelPublicationDecisionKind.Retain : recordDecisions.get(handle);
      const decision = this.compareOwnedProductDetailPublication(
        handle,
        existing,
        publication,
        productDecision,
        comparisonContext,
        decisionCandidate,
      );
      ownedHandles.push(handle);
      decisions.push(new KernelPublicationDecision(
        handle,
        KernelPublicationSurface.ProductDetail,
        publication.slot.detailKind,
        decision,
      ));
      if (decision !== KernelPublicationDecisionKind.Retain) {
        remove.add(handle);
        add.push(publication);
      }
    }

    for (const [handle, publication] of nextByHandle) {
      if (previousHandles.has(handle)) {
        continue;
      }
      this.validateProductDetailEnvelope(publication, nextRecordsByHandle, previousRecordHandles, label);
      const existing = this.productDetails.readEntry(handle);
      if (existing != null) {
        if (
          publication.admission !== KernelDetailAdmission.IfAbsent
          || existing.slot !== publication.slot
        ) {
          throw new Error(
            `Publication ${label} cannot attach ${publication.slot.detailKind}; ${handle} already has `
            + `${existing.slot.detailKind}.`,
          );
        }
        const lifetimeOrdinal = this.productDetails.readLifetimeOrdinal(handle);
        if (lifetimeOrdinal == null) {
          throw new Error(`Publication ${label} found product detail ${handle} without an ownership lifetime.`);
        }
        borrowedLifetimeOrdinals.set(handle, lifetimeOrdinal);
        continue;
      }
      ownedHandles.push(handle);
      add.push(publication);
      decisions.push(new KernelPublicationDecision(
        handle,
        KernelPublicationSurface.ProductDetail,
        publication.slot.detailKind,
        KernelPublicationDecisionKind.Publish,
      ));
    }

    return { ownedHandles, borrowedLifetimeOrdinals, add, remove, decisions };
  }

  private validateProductDetailEnvelope(
    publication: KernelProductDetailPublication<unknown>,
    nextRecordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    label: string,
  ): void {
    const product = this.productInPublicationPostState(
      publication.productHandle,
      nextRecordsByHandle,
      previousRecordHandles,
    );
    this.validateProductDetailEnvelopeAgainst(publication, product, label);
  }

  private validateProductDetailEnvelopeAgainst(
    publication: KernelProductDetailPublication<unknown>,
    product: MaterializedProduct | null,
    label: string,
  ): void {
    if (product == null) {
      throw new Error(
        `Publication ${label} cannot attach ${publication.slot.detailKind}; product `
        + `${publication.productHandle} is absent from the post-state.`,
      );
    }
    if (product.productKindKey !== publication.slot.productKindKey) {
      throw new Error(
        `Publication ${label} cannot attach ${publication.slot.detailKind}; product `
        + `${publication.productHandle} has kind ${product.productKindKey}, expected ${publication.slot.productKindKey}.`,
      );
    }
  }

  private compareOwnedHotDetailPublication(
    handle: HotDetailHandle,
    existing: HotDetailEntry<unknown>,
    publication: KernelHotDetailPublication<unknown>,
    ownerDecision: KernelPublicationDecisionKind | null | undefined,
    comparisonContext: KernelPublicationComparisonContext,
    decisionCandidate: KernelPublicationComparisonAuthority | null,
  ): KernelPublicationDecisionKind {
    let decision = compareHotDetailPublication(existing, publication, comparisonContext);
    if (decisionCandidate?.explicitlyRetains(
      KernelPublicationSurface.HotDetail,
      handle,
      publication.slot.detailKind,
    ) === true) {
      if (publication.slot !== existing.slot || publication.detail !== existing.detail) {
        throw new Error(`Explicitly carried hot detail ${handle} is not the exact committed entry.`);
      }
      if (sameKernelDetailReferences(existing.references, publication.references)) {
        decision = KernelPublicationDecisionKind.Retain;
      }
    }
    return decision === KernelPublicationDecisionKind.Retain
      && ownerDecision != null
      && ownerDecision !== KernelPublicationDecisionKind.Retain
      ? KernelPublicationDecisionKind.RefreshWitness
      : decision;
  }

  private prepareHotDetailPublication(
    previousHandles: ReadonlySet<HotDetailHandle>,
    nextByHandle: ReadonlyMap<HotDetailHandle, KernelHotDetailPublication<unknown>>,
    nextRecordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    recordDecisions: ReadonlyMap<KernelRecordHandle, KernelPublicationDecisionKind>,
    comparisonContext: KernelPublicationComparisonContext,
    label: string,
    decisionCandidate: SealedKernelPublicationCandidate | null,
  ): PreparedHotDetailPublication {
    const ownedHandles: HotDetailHandle[] = [];
    const borrowedLifetimeOrdinals = new Map<HotDetailHandle, number>();
    const add: KernelHotDetailPublication<unknown>[] = [];
    const remove = new Set<HotDetailHandle>();
    const decisions: KernelPublicationDecision[] = [];

    for (const handle of previousHandles) {
      const publication = nextByHandle.get(handle) ?? null;
      const existing = this.hotDetails.readEntry(handle);
      if (publication == null) {
        remove.add(handle);
        decisions.push(new KernelPublicationDecision(
          handle,
          KernelPublicationSurface.HotDetail,
          existing?.slot.detailKind ?? 'hot-detail',
          KernelPublicationDecisionKind.Withdraw,
        ));
        continue;
      }
      if (existing == null) {
        throw new Error(`Publication ${label} lost owned hot detail ${handle} before replacement.`);
      }
      this.validateHotDetailOwner(publication, nextRecordsByHandle, previousRecordHandles, label);
      if (existing.ownerProductHandle !== publication.ownerProductHandle) {
        throw new Error(
          `Publication ${label} cannot move ${publication.slot.detailKind} hot detail ${handle} from owner `
          + `${existing.ownerProductHandle} to ${publication.ownerProductHandle}.`,
        );
      }
      const ownerDecision = decisionCandidate?.installedRecordRevisions.has(publication.ownerProductHandle)
        ? KernelPublicationDecisionKind.Retain : recordDecisions.get(publication.ownerProductHandle);
      const decision = this.compareOwnedHotDetailPublication(
        handle,
        existing,
        publication,
        ownerDecision,
        comparisonContext,
        decisionCandidate,
      );
      ownedHandles.push(handle);
      decisions.push(new KernelPublicationDecision(
        handle,
        KernelPublicationSurface.HotDetail,
        publication.slot.detailKind,
        decision,
      ));
      if (decision !== KernelPublicationDecisionKind.Retain) {
        remove.add(handle);
        add.push(publication);
      }
    }

    for (const [handle, publication] of nextByHandle) {
      if (previousHandles.has(handle)) {
        continue;
      }
      this.validateHotDetailOwner(publication, nextRecordsByHandle, previousRecordHandles, label);
      const existing = this.hotDetails.readEntry(handle);
      if (existing != null) {
        if (
          publication.admission !== KernelDetailAdmission.IfAbsent
          || existing.slot !== publication.slot
        ) {
          throw new Error(
            `Publication ${label} cannot attach ${publication.slot.detailKind}; ${handle} already has `
            + `${existing.slot.detailKind}.`,
          );
        }
        if (existing.ownerProductHandle !== publication.ownerProductHandle) {
          throw new Error(
            `Publication ${label} cannot reuse hot detail ${handle}; it is owned by `
            + `${existing.ownerProductHandle}, not ${publication.ownerProductHandle}.`,
          );
        }
        const lifetimeOrdinal = this.hotDetails.readLifetimeOrdinal(handle);
        if (lifetimeOrdinal == null) {
          throw new Error(`Publication ${label} found hot detail ${handle} without an ownership lifetime.`);
        }
        borrowedLifetimeOrdinals.set(handle, lifetimeOrdinal);
        continue;
      }
      ownedHandles.push(handle);
      add.push(publication);
      decisions.push(new KernelPublicationDecision(
        handle,
        KernelPublicationSurface.HotDetail,
        publication.slot.detailKind,
        KernelPublicationDecisionKind.Publish,
      ));
    }
    return { ownedHandles, borrowedLifetimeOrdinals, add, remove, decisions };
  }

  private validateHotDetailOwner(
    publication: KernelHotDetailPublication<unknown>,
    nextRecordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    label: string,
  ): void {
    const owner = this.productInPublicationPostState(
      publication.ownerProductHandle,
      nextRecordsByHandle,
      previousRecordHandles,
    );
    this.validateHotDetailOwnerAgainst(publication, owner, label);
  }

  private validateHotDetailOwnerAgainst(
    publication: KernelHotDetailPublication<unknown>,
    owner: MaterializedProduct | null,
    label: string,
  ): void {
    if (owner == null) {
      throw new Error(
        `Publication ${label} cannot attach ${publication.slot.detailKind}; owner product `
        + `${publication.ownerProductHandle} is absent from the post-state.`,
      );
    }
    if (owner.productKindKey !== publication.slot.ownerProductKindKey) {
      throw new Error(
        `Publication ${label} cannot attach ${publication.slot.detailKind}; owner product `
        + `${publication.ownerProductHandle} has kind ${owner.productKindKey}, expected `
        + `${publication.slot.ownerProductKindKey}.`,
      );
    }
  }

  private productInPublicationPostState(
    productHandle: ProductHandle,
    nextRecordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    recordDecisions: ReadonlyMap<KernelRecordHandle, KernelPublicationDecisionKind> | null = null,
  ): MaterializedProduct | null {
    if (recordDecisions?.get(productHandle) === KernelPublicationDecisionKind.Retain) {
      return this.products.get(productHandle) ?? null;
    }
    const staged = nextRecordsByHandle.get(productHandle) ?? null;
    if (staged != null) {
      return staged.kind === 'materialized-product' ? staged : null;
    }
    return previousRecordHandles.has(productHandle)
      ? null
      : this.products.get(productHandle) ?? null;
  }

  private countDetailReferences(references: readonly KernelDetailReference[], delta: 1 | -1): void {
    for (const reference of references) {
      if (reference.surface === KernelPublicationSurface.ProductDetail) {
        adjustReferenceCount(this.incomingProductDetails, reference.handle, delta);
      } else if (reference.surface === KernelPublicationSurface.HotDetail) {
        adjustReferenceCount(this.incomingHotDetails, reference.handle, delta);
      }
    }
  }

  private validateSurvivingReferences(
    withdrawnRecordHandles: ReadonlySet<KernelRecordHandle>,
    unavailableProductDetailHandles: ReadonlySet<ProductHandle>,
    unavailableHotDetailHandles: ReadonlySet<HotDetailHandle>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    previousProductDetailHandles: ReadonlySet<ProductHandle>,
    previousHotDetailHandles: ReadonlySet<HotDetailHandle>,
    label: string,
  ): void {
    // A first publication also changes the occupancy kind (absent → present).
    // No edge can dangle on that change unless a live detail names the handle.
    // A hit is not a refusal: the referring owner may itself be replaced.
    if (withdrawnRecordHandles.size === 0
      && !hasIncomingReference(this.incomingProductDetails, unavailableProductDetailHandles)
      && !hasIncomingReference(this.incomingHotDetails, unavailableHotDetailHandles)) {
      return;
    }
    if (withdrawnRecordHandles.size > 0) {
      for (const record of this.records.values()) {
        if (previousRecordHandles.has(record.handle)) continue;
        const dangling = referencedKernelRecordHandles(record)
          .find((handle) => withdrawnRecordHandles.has(handle));
        if (dangling != null) {
          throw new Error(
            `Publication ${label} cannot withdraw ${dangling}; surviving record ${record.handle} still references it.`,
          );
        }
      }
    }
    for (const entry of this.productDetails.readEntries()) {
      if (previousProductDetailHandles.has(entry.productHandle)) {
        continue;
      }
      this.validateSurvivingDetailReferences(
        entry.references,
        `${KernelPublicationSurface.ProductDetail} ${entry.productHandle}`,
        withdrawnRecordHandles,
        unavailableProductDetailHandles,
        unavailableHotDetailHandles,
        label,
      );
    }
    for (const entry of this.hotDetails.readEntries()) {
      if (previousHotDetailHandles.has(entry.handle)) {
        continue;
      }
      this.validateSurvivingDetailReferences(
        entry.references,
        `${KernelPublicationSurface.HotDetail} ${entry.handle}`,
        withdrawnRecordHandles,
        unavailableProductDetailHandles,
        unavailableHotDetailHandles,
        label,
      );
    }
  }

  private validateSurvivingDetailReferences(
    references: readonly KernelDetailReference[],
    owner: string,
    withdrawnRecordHandles: ReadonlySet<KernelRecordHandle>,
    unavailableProductDetailHandles: ReadonlySet<ProductHandle>,
    unavailableHotDetailHandles: ReadonlySet<HotDetailHandle>,
    label: string,
  ): void {
    const dangling = references.find((reference) => {
      switch (reference.surface) {
        case KernelPublicationSurface.Record:
          return withdrawnRecordHandles.has(reference.handle);
        case KernelPublicationSurface.ProductDetail:
          return unavailableProductDetailHandles.has(reference.handle);
        case KernelPublicationSurface.HotDetail:
          return unavailableHotDetailHandles.has(reference.handle);
      }
    });
    if (dangling != null) {
      throw new Error(
        `Publication ${label} cannot invalidate ${dangling.surface} ${dangling.handle}; `
        + `surviving ${owner} still references it as ${dangling.detailKind ?? 'a record'}.`,
      );
    }
  }

  /** A surviving endpoint may still exist but no longer satisfy its predicate. */
  private validateSurvivingProductClaims(
    product: MaterializedProduct,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    label: string,
  ): void {
    for (const side of ['subject', 'object'] as const) {
      const index = side === 'subject' ? this.claimsBySubject : this.claimsByObject;
      for (const handle of index.get(product.handle) ?? []) {
        // The replacing writer's own claims were withdrawn or checked against the new batch.
        if (previousRecordHandles.has(handle)) continue;
        const claim = this.claims.get(handle)!;
        const signature = this.claimSignature(claim, label);
        this.validateClaimEndpoint(claim, side, () => product, signature[side], label);
      }
    }
  }

  private validateNoForeignDetailRemoval(
    removedRecordHandles: ReadonlySet<KernelRecordHandle>,
    ownedProductDetailHandles: ReadonlySet<ProductHandle>,
    ownedHotDetailHandles: ReadonlySet<HotDetailHandle>,
    label: string,
  ): void {
    for (const handle of removedRecordHandles) {
      const record = this.records.get(handle) ?? null;
      if (
        record?.kind === 'materialized-product'
        && this.productDetails.readEntry(record.handle) != null
        && !ownedProductDetailHandles.has(record.handle)
      ) {
        throw new Error(
          `Publication ${label} cannot replace product ${record.handle}; its attached detail is owned elsewhere.`,
        );
      }
      if (record?.kind === 'materialized-product') {
        const foreignHotDetail = this.hotDetails.readByOwnerProduct(record.handle)
          .find((entry) => !ownedHotDetailHandles.has(entry.handle));
        if (foreignHotDetail != null) {
          throw new Error(
            `Publication ${label} cannot replace product ${record.handle}; hot detail `
            + `${foreignHotDetail.handle} is owned elsewhere.`,
          );
        }
      }
    }
  }

  private validateNoSidecarReplacement(
    removedProductDetailHandles: ReadonlySet<ProductHandle>,
    label: string,
  ): void {
    for (const index of this.sidecarIndexes.values()) {
      const handle = [...removedProductDetailHandles].find((candidate) => index.hasProductDetail(candidate));
      if (handle != null) {
        throw new Error(
          `Publication ${label} cannot replace sidecar-indexed detail ${handle}; `
          + `index ${index.key} has no registered lifecycle participant.`,
        );
      }
    }
  }

  private preparePublicationDetailBindings(
    productDetails: readonly KernelProductDetailPublication<unknown>[],
    hotDetails: readonly KernelHotDetailPublication<unknown>[],
    nextRecordsByHandle: ReadonlyMap<KernelRecordHandle, KernelStoreRecord>,
    previousRecordHandles: ReadonlySet<KernelRecordHandle>,
    recordDecisions: ReadonlyMap<KernelRecordHandle, KernelPublicationDecisionKind>,
  ): {
    readonly productDetails: readonly PreparedProductDetailEntry<unknown>[];
    readonly hotDetails: readonly PreparedHotDetailEntry<unknown>[];
  } {
    const ownerByDetail = new Map<object, string>();
    const preparedProductDetails: PreparedProductDetailEntry<unknown>[] = [];
    const preparedHotDetails: PreparedHotDetailEntry<unknown>[] = [];
    for (const publication of productDetails) {
      const product = this.productInPublicationPostState(
        publication.productHandle,
        nextRecordsByHandle,
        previousRecordHandles,
        recordDecisions,
      );
      if (product == null) {
        throw new Error(`Cannot prebind product detail ${publication.productHandle}; product is absent.`);
      }
      validateUniqueDetailOwner(publication.detail, `product ${publication.productHandle}`, ownerByDetail);
      preparedProductDetails.push(this.productDetails.prepareReplacementEntry(
        publication.slot,
        product,
        publication.detail,
        publication.references,
      ));
    }
    for (const publication of hotDetails) {
      const owner = this.productInPublicationPostState(
        publication.ownerProductHandle,
        nextRecordsByHandle,
        previousRecordHandles,
        recordDecisions,
      );
      if (owner == null) {
        throw new Error(
          `Cannot prebind hot detail ${publication.handle}; owner product `
          + `${publication.ownerProductHandle} is absent.`,
        );
      }
      validateUniqueDetailOwner(publication.detail, `hot detail ${publication.handle}`, ownerByDetail);
      preparedHotDetails.push(this.hotDetails.prepareReplacementEntry(
        publication.slot,
        owner,
        publication.handle,
        publication.detail,
        publication.references,
      ));
    }
    return { productDetails: preparedProductDetails, hotDetails: preparedHotDetails };
  }

  private removeRecord(handle: KernelRecordHandle): void {
    const record = this.records.get(handle) ?? null;
    if (record == null) {
      return;
    }
    this.records.delete(handle);
    this.recordLifetimeOrdinalByHandle.delete(handle);
    this.recordMutationOrdinalByHandle.delete(handle);
    this.allocateMutationOrdinal();
    this.handleCharacterCount -= record.handle.length;
    this.updateIndexes(record, 'remove');
    forgetAnswerLocalHandle(this.answerLocalRecordOwnership, handle);
  }

  /** Snapshot before withdrawal: sidecars observe newest-first disposal. */
  private disposeRecords(
    withdraw: (handle: KernelRecordHandle) => boolean,
    removed?: KernelRecordHandle[],
  ): Pick<KernelStoreDisposalSummary, 'records' | 'handleCharacters'> {
    let records = 0;
    let handleCharacters = 0;
    for (const handle of [...this.records.keys()].reverse()) {
      if (!withdraw(handle)) continue;
      this.removeRecord(handle);
      removed?.push(handle);
      handleCharacters += handle.length;
      records++;
    }
    return { records, handleCharacters };
  }

  markLifetime(): KernelStoreLifetimeMarker {
    const marker = { nextLifetimeOrdinal: this.nextLifetimeOrdinal };
    this.issuedMarkers.add(marker);
    return marker;
  }

  markObservation(): KernelStoreObservationMarker {
    return { nextMutationOrdinal: this.nextMutationOrdinal };
  }

  private observeActiveBornAnswerLocalHandle<THandle extends string>(
    ownership: KernelAnswerLocalOwnership<THandle>,
    handle: THandle,
  ): void {
    const owner = this.activeAnswerLocalOwnerStack[this.activeAnswerLocalOwnerStack.length - 1] ?? null;
    if (owner != null) {
      observeKernelAnswerLocalHandle(ownership, owner, handle);
    }
  }

  private observeActiveBorrowedAnswerLocalHandle<THandle extends string>(
    ownership: KernelAnswerLocalOwnership<THandle>,
    handle: THandle,
  ): void {
    if (!ownership.everOwnedHandles.has(handle)) {
      return;
    }
    this.observeActiveBornAnswerLocalHandle(ownership, handle);
  }

  private observeActiveAnswerLocalPublication(
    recordHandles: Iterable<KernelRecordHandle>,
    productDetailHandles: Iterable<ProductHandle>,
    hotDetailHandles: Iterable<HotDetailHandle>,
  ): void {
    for (const handle of recordHandles) {
      this.observeActiveBorrowedAnswerLocalHandle(this.answerLocalRecordOwnership, handle);
    }
    for (const handle of productDetailHandles) {
      this.observeActiveBorrowedAnswerLocalHandle(this.answerLocalProductDetailOwnership, handle);
    }
    for (const handle of hotDetailHandles) {
      this.observeActiveBorrowedAnswerLocalHandle(this.answerLocalHotDetailOwnership, handle);
    }
  }

  /** Assign direct kernel publications during one synchronous answer to its exact app-local lifetime owner. */
  withAnswerLocalOwner<TValue>(owner: object, answer: () => TValue): TValue {
    this.activeAnswerLocalOwnerStack.push(owner);
    let value: TValue;
    try {
      value = answer();
    } catch (error) {
      const activeOwner = this.activeAnswerLocalOwnerStack.pop();
      if (activeOwner !== owner) {
        throw new AggregateError(
          [error, new Error('Kernel answer-local owners closed out of order.')],
          'Kernel answer-local materialization failed while its owner stack was inconsistent.',
        );
      }
      throw error;
    }
    const activeOwner = this.activeAnswerLocalOwnerStack.pop();
    if (activeOwner !== owner) {
      throw new Error('Kernel answer-local owners closed out of order.');
    }
    return value;
  }

  /** Commit one provisional answer frame into its longer-lived app answer-state owner. */
  transferAnswerLocalOwner(from: object, to: object): void {
    if (from === to) {
      return;
    }
    transferKernelAnswerLocalOwner(this.answerLocalRecordOwnership, from, to);
    transferKernelAnswerLocalOwner(this.answerLocalProductDetailOwnership, from, to);
    transferKernelAnswerLocalOwner(this.answerLocalHotDetailOwnership, from, to);
  }

  /**
   * A navigable answer may have published its own checker products pointing
   * into the incumbent. They cannot survive a withdrawal of their anchors,
   * but releasing them before admission would break a rejected replacement.
   * Compute the ordinary orphan closure as if only this owner had let go.
   * Keep the proposed publication and its incoming reads alive as well.
   */
  private planAnswerRetirement(
    previous: KernelPublicationManifest,
    owner: object,
    next: PreparedKernelPublicationDecisions,
    preflight: KernelPublicationReplacementPreflight,
  ): KernelStoreExactDisposalHandles | null {
    if (!next.recordsToRemove.size && !next.unavailableProductDetailHandles.size && !next.unavailableHotDetailHandles.size) return null;
    // A prior owner may already have released a direct projection kept alive
    // solely by the generation we're now replacing.
    const mayRelease = <T extends string>(o: KernelAnswerLocalOwnership<T>) =>
      o.handlesByOwner.has(owner) || o.everOwnedHandles.size > o.ownersByHandle.size;
    if (!mayRelease(this.answerLocalRecordOwnership) && !mayRelease(this.answerLocalProductDetailOwnership)
      && !mayRelease(this.answerLocalHotDetailOwnership)) return null;
    const records = ownerlessKernelAnswerLocalHandles(this.answerLocalRecordOwnership, owner);
    const products = ownerlessKernelAnswerLocalHandles(this.answerLocalProductDetailOwnership, owner);
    const hot = ownerlessKernelAnswerLocalHandles(this.answerLocalHotDetailOwnership, owner);
    this.excludeRetainedAnswers(records, products, hot, previous, next, (retained, retainReference) => {
      preflight.retainDependencies?.(retained);
      for (const record of next.recordsByHandle.values()) {
        retained.retainRecord(record.handle);
        for (const handle of referencedKernelRecordHandles(record)) retained.retainRecord(handle);
      }
      for (const publication of next.productDetailsByHandle.values()) {
        retained.retainProductDetail(publication.productHandle);
        for (const reference of publication.references) retainReference(reference);
      }
      for (const publication of next.hotDetailsByHandle.values()) {
        retained.retainHotDetail(publication.handle);
        retained.retainRecord(publication.ownerProductHandle);
        for (const reference of publication.references) retainReference(reference);
      }
    });
    if (!records.size && !products.size && !hot.size) return null;
    return {
      recordHandles: [...this.records.keys()].reverse().filter(handle => records.has(handle)),
      productDetailHandles: [...products],
      hotDetailHandles: [...hot],
    };
  }

  /** A callback can borrow an existing handle without adding a record. */
  private checkAnswerRetirement(owner: object, removal: KernelStoreExactDisposalHandles): void {
    function check<T extends string>(ownership: KernelAnswerLocalOwnership<T>, handles: readonly T[]): void {
      for (const handle of handles) {
        const owners = ownership.ownersByHandle.get(handle);
        if (owners && (owners.size !== 1 || !owners.has(owner))) {
          throw new Error(`Cannot retire answer handle ${handle} borrowed during publication.`);
        }
      }
    }
    check(this.answerLocalRecordOwnership, removal.recordHandles);
    check(this.answerLocalProductDetailOwnership, removal.productDetailHandles);
    check(this.answerLocalHotDetailOwnership, removal.hotDetailHandles);
  }

  private excludeRetainedAnswers(
    candidateRecordHandles: Set<KernelRecordHandle>,
    candidateProductDetailHandles: Set<ProductHandle>,
    candidateHotDetailHandles: Set<HotDetailHandle>,
    previous?: KernelPublicationManifest,
    next?: PreparedKernelPublicationDecisions,
    retainNext?: (collector: KernelStoreRetentionCollector, reference: (ref: KernelDetailReference) => void) => void,
  ): void {
    const retainedRecordHandles = new Set<KernelRecordHandle>();
    const retainedProductDetailHandles = new Set<ProductHandle>();
    const retainedHotDetailHandles = new Set<HotDetailHandle>();
    const collector = this.retainActiveKernelClosure(
      retainedRecordHandles,
      retainedProductDetailHandles,
      retainedHotDetailHandles,
      previous,
    );
    retainNext?.(collector, ref => {
      switch (ref.surface) {
        case KernelPublicationSurface.Record: return collector.retainRecord(ref.handle);
        case KernelPublicationSurface.ProductDetail: return collector.retainProductDetail(ref.handle);
        case KernelPublicationSurface.HotDetail: return collector.retainHotDetail(ref.handle);
      }
    });
    for (const handle of this.records.keys()) {
      if (!candidateRecordHandles.has(handle)) retainedRecordHandles.add(handle);
    }
    for (const entry of this.productDetails.readEntries()) {
      if (!candidateProductDetailHandles.has(entry.productHandle)) retainedProductDetailHandles.add(entry.productHandle);
    }
    for (const entry of this.hotDetails.readEntries()) {
      if (!candidateHotDetailHandles.has(entry.handle)) retainedHotDetailHandles.add(entry.handle);
    }
    this.expandRetainedKernelClosure(retainedRecordHandles, retainedProductDetailHandles, retainedHotDetailHandles, next);
    for (const handle of candidateRecordHandles) if (retainedRecordHandles.has(handle)) candidateRecordHandles.delete(handle);
    for (const handle of candidateProductDetailHandles) if (retainedProductDetailHandles.has(handle)) candidateProductDetailHandles.delete(handle);
    for (const handle of candidateHotDetailHandles) if (retainedHotDetailHandles.has(handle)) candidateHotDetailHandles.delete(handle);
  }

  /** Reclaim only orphaned direct publications associated with one answer-local app owner. */
  disposeAnswerLocalOwner(owner: object): KernelStoreDisposalSummary {
    this.assertStoreMutationAllowed('dispose an answer-local kernel owner');
    const releasedRecords = releaseKernelAnswerLocalOwner(this.answerLocalRecordOwnership, owner);
    const releasedProductDetails = releaseKernelAnswerLocalOwner(
      this.answerLocalProductDetailOwnership,
      owner,
    );
    const releasedHotDetails = releaseKernelAnswerLocalOwner(this.answerLocalHotDetailOwnership, owner);
    const retired = this.retiredAnswers.get(owner);
    const candidateRecordHandles = ownerlessKernelAnswerLocalHandles(this.answerLocalRecordOwnership);
    const candidateProductDetailHandles = ownerlessKernelAnswerLocalHandles(
      this.answerLocalProductDetailOwnership,
    );
    const candidateHotDetailHandles = ownerlessKernelAnswerLocalHandles(this.answerLocalHotDetailOwnership);
    if (
      !releasedRecords
      && !retired
      && !releasedProductDetails
      && !releasedHotDetails
      && candidateRecordHandles.size === 0
      && candidateProductDetailHandles.size === 0
      && candidateHotDetailHandles.size === 0
    ) {
      return emptyKernelStoreDisposalSummary();
    }
    if (candidateRecordHandles.size || candidateProductDetailHandles.size || candidateHotDetailHandles.size) {
      this.excludeRetainedAnswers(candidateRecordHandles, candidateProductDetailHandles, candidateHotDetailHandles);
    }
    // The application may have published the same handle anew between
    // retirement and releasing its claims. Never clear a live mirror.
    const removedProductDetailHandles = retired?.productDetailHandles.filter(h => !this.productDetails.readEntry(h)) ?? [];
    for (const handle of candidateProductDetailHandles) {
      if (this.productDetails.remove(handle) != null) {
        removedProductDetailHandles.push(handle);
      }
    }
    const removedHotDetailHandles = retired?.hotDetailHandles.filter(h => !this.hotDetails.readEntry(h)) ?? [];
    for (const handle of candidateHotDetailHandles) {
      if (this.hotDetails.remove(handle) != null) {
        removedHotDetailHandles.push(handle);
      }
    }
    const removedRecordHandles = retired?.recordHandles.filter(h => !this.records.has(h)) ?? [];
    if (candidateRecordHandles.size) this.disposeRecords(handle => candidateRecordHandles.has(handle), removedRecordHandles);
    if (retired) this.retiredAnswers.delete(owner);
    const summary = {
      records: removedRecordHandles.length,
      productDetails: removedProductDetailHandles.length,
      hotDetails: removedHotDetailHandles.length,
      handleCharacters: removedRecordHandles.reduce((sum, handle) => sum + handle.length, 0),
    };
    this.notifySidecarIndexes({
      kind: 'exact-handles',
      marker: null,
      exactHandles: {
        recordHandles: Object.freeze(removedRecordHandles),
        productDetailHandles: Object.freeze(removedProductDetailHandles),
        hotDetailHandles: Object.freeze(removedHotDetailHandles),
      },
      summary,
    });
    return summary;
  }

  disposeSince(marker: KernelStoreLifetimeMarker): KernelStoreDisposalSummary {
    this.assertStoreMutationAllowed('dispose a kernel lifetime');
    const productDetails = this.productDetails.removeAtOrAfterLifetime(marker.nextLifetimeOrdinal);
    const hotDetails = this.hotDetails.removeAtOrAfterLifetime(marker.nextLifetimeOrdinal);
    // Projection-only answers commonly leave every lifetime untouched. A caller
    // may also supply a structural marker or redefine its field as an accessor;
    // only skip enumeration for a known data value beyond all assigned lifetimes.
    // Run revocation and sidecar notices below are required even with zero rows.
    const boundary: unknown = this.issuedMarkers.has(marker)
      ? Object.getOwnPropertyDescriptor(marker, 'nextLifetimeOrdinal')?.value : undefined;
    const empty = typeof boundary === 'number' && boundary >= this.nextLifetimeOrdinal
      && boundary > this.highestPublicationLifetime;
    const { records, handleCharacters } = empty ? { records: 0, handleCharacters: 0 } : this.disposeRecords(
      handle => (this.recordLifetimeOrdinalByHandle.get(handle) ?? -1) >= marker.nextLifetimeOrdinal,
    );
    const summary = { records, productDetails, hotDetails, handleCharacters };
    const context: KernelStoreDisposalContext = {
      kind: 'chronological',
      marker,
      exactHandles: null,
      summary,
    };
    this.computationLifecycle?.dispose(context);
    for (const manifest of this.activePublicationOwners.keys()) {
      if ((manifest.lifetimeOrdinal ?? -1) >= marker.nextLifetimeOrdinal) {
        this.activePublicationOwners.delete(manifest);
      }
    }
    this.notifySidecarIndexes(context);
    return summary;
  }

  /**
   * Reclaim direct answer-local entries without crossing active computation ownership.
   *
   * Unlike `disposeSince`, this does not retire computation generations. It preserves every entry
   * named by a live answer owner or active publication manifest, even when born after the marker.
   */
  disposeUnownedSince(marker: KernelStoreLifetimeMarker): KernelStoreDisposalSummary {
    this.assertStoreMutationAllowed('dispose unowned kernel entries');
    // A later cursor inquiry on a sibling app can own direct checker
    // projections without a computation manifest. Seed all three surfaces
    // before walking their dependencies, just as for committed publications.
    const retainedRecordHandles = new Set(this.answerLocalRecordOwnership.ownersByHandle.keys());
    const retainedProductDetailHandles = new Set(this.answerLocalProductDetailOwnership.ownersByHandle.keys());
    const retainedHotDetailHandles = new Set(this.answerLocalHotDetailOwnership.ownersByHandle.keys());
    this.retainActiveKernelClosure(
      retainedRecordHandles,
      retainedProductDetailHandles,
      retainedHotDetailHandles,
    );
    this.expandRetainedKernelClosure(
      retainedRecordHandles,
      retainedProductDetailHandles,
      retainedHotDetailHandles,
    );

    const productDetails = this.productDetails.removeUnretainedAtOrAfterLifetime(
      marker.nextLifetimeOrdinal,
      retainedProductDetailHandles,
    );
    const hotDetails = this.hotDetails.removeUnretainedAtOrAfterLifetime(
      marker.nextLifetimeOrdinal,
      retainedHotDetailHandles,
    );
    const { records, handleCharacters } = this.disposeRecords(
      handle => !retainedRecordHandles.has(handle)
        && (this.recordLifetimeOrdinalByHandle.get(handle) ?? -1) >= marker.nextLifetimeOrdinal,
    );
    const summary = { records, productDetails, hotDetails, handleCharacters };
    this.notifySidecarIndexes({
      kind: 'chronological',
      marker,
      exactHandles: null,
      summary,
    });
    return summary;
  }

  private retainActiveKernelClosure(
    retainedRecordHandles: Set<KernelRecordHandle>,
    retainedProductDetailHandles: Set<ProductHandle>,
    retainedHotDetailHandles: Set<HotDetailHandle>,
    replacing?: KernelPublicationManifest,
  ): KernelStoreRetentionCollector {
    for (const manifest of this.activePublicationOwners.keys()) {
      if (manifest === replacing) continue;
      for (const handle of manifest.recordHandles) {
        retainedRecordHandles.add(handle);
      }
      for (const handle of manifest.productDetailHandles) {
        retainedProductDetailHandles.add(handle);
        retainedRecordHandles.add(handle);
      }
      for (const handle of manifest.hotDetailHandles) {
        retainedHotDetailHandles.add(handle);
        const ownerProductHandle = this.hotDetails.readEntry(handle)?.ownerProductHandle;
        if (ownerProductHandle != null) {
          retainedRecordHandles.add(ownerProductHandle);
        }
      }
    }
    const collector: KernelStoreRetentionCollector = {
      retainRecord: (handle) => retainedRecordHandles.add(handle),
      retainProductDetail: (handle) => {
        retainedProductDetailHandles.add(handle);
        retainedRecordHandles.add(handle);
      },
      retainHotDetail: (handle) => {
        retainedHotDetailHandles.add(handle);
        const ownerProductHandle = this.hotDetails.readEntry(handle)?.ownerProductHandle;
        if (ownerProductHandle != null) {
          retainedRecordHandles.add(ownerProductHandle);
        }
      },
    };
    this.computationLifecycle?.retainActiveDependencies(collector, replacing);
    return collector;
  }

  /** Keep the transitive three-surface closure required by active publications and exact reads. */
  private expandRetainedKernelClosure(
    retainedRecordHandles: Set<KernelRecordHandle>,
    retainedProductDetailHandles: Set<ProductHandle>,
    retainedHotDetailHandles: Set<HotDetailHandle>,
    replacing?: PreparedKernelPublicationDecisions,
  ): void {
    const pendingRecords = [...retainedRecordHandles];
    const pendingProductDetails = [...retainedProductDetailHandles];
    const pendingHotDetails = [...retainedHotDetailHandles];
    let recordIndex = 0;
    let productDetailIndex = 0;
    let hotDetailIndex = 0;

    const retainRecord = (handle: KernelRecordHandle): void => {
      if (!retainedRecordHandles.has(handle)) {
        retainedRecordHandles.add(handle);
        pendingRecords.push(handle);
      }
    };
    const retainProductDetail = (handle: ProductHandle): void => {
      if (!retainedProductDetailHandles.has(handle)) {
        retainedProductDetailHandles.add(handle);
        pendingProductDetails.push(handle);
      }
    };
    const retainHotDetail = (handle: HotDetailHandle): void => {
      if (!retainedHotDetailHandles.has(handle)) {
        retainedHotDetailHandles.add(handle);
        pendingHotDetails.push(handle);
      }
    };
    const retainReference = (reference: KernelDetailReference): void => {
      switch (reference.surface) {
        case KernelPublicationSurface.Record:
          retainRecord(reference.handle);
          break;
        case KernelPublicationSurface.ProductDetail:
          retainProductDetail(reference.handle);
          break;
        case KernelPublicationSurface.HotDetail:
          retainHotDetail(reference.handle);
          break;
      }
    };

    while (
      recordIndex < pendingRecords.length
      || productDetailIndex < pendingProductDetails.length
      || hotDetailIndex < pendingHotDetails.length
    ) {
      if (recordIndex < pendingRecords.length) {
        // The retiring publication's outgoing edges no longer keep direct
        // rows alive. The replacement's actual edges were seeded instead.
        const handle = pendingRecords[recordIndex++]!;
        if (replacing?.previousRecordHandles.has(handle)) continue;
        const record = this.records.get(handle) ?? null;
        if (record != null) {
          for (const reference of referencedKernelRecordHandles(record)) {
            retainRecord(reference);
          }
        }
        continue;
      }
      if (productDetailIndex < pendingProductDetails.length) {
        const handle = pendingProductDetails[productDetailIndex++]!;
        if (replacing?.previousProductDetailHandles.has(handle)) continue;
        const entry = this.productDetails.readEntry(handle) ?? null;
        if (entry != null) {
          retainRecord(entry.productHandle);
          for (const reference of entry.references) {
            retainReference(reference);
          }
        }
        continue;
      }
      const handle = pendingHotDetails[hotDetailIndex++]!;
      if (replacing?.previousHotDetailHandles.has(handle)) continue;
      const entry = this.hotDetails.readEntry(handle) ?? null;
      if (entry != null) {
        retainRecord(entry.ownerProductHandle);
        for (const reference of entry.references) {
          retainReference(reference);
        }
      }
    }
  }

  /** Admit the one computation lifecycle allowed to own replaceable publications in this store. */
  registerComputationLifecycle(lifecycle: KernelStoreComputationLifecycle): void {
    this.assertStoreMutationAllowed('register a computation lifecycle');
    if (this.computationLifecycle != null && this.computationLifecycle !== lifecycle) {
      throw new Error('Kernel store already has a computation lifecycle registry.');
    }
    this.computationLifecycle = lifecycle;
  }

  /** Register a store-local sidecar index whose entries mirror kernel/product-detail lifetimes. */
  registerSidecarIndex(index: KernelStoreSidecarIndex): () => void {
    this.assertStoreMutationAllowed('register a sidecar index');
    const existing = this.sidecarIndexes.get(index.key);
    if (existing != null && existing !== index) {
      throw new Error(`Kernel sidecar index already registered for ${index.key}.`);
    }
    this.sidecarIndexes.set(index.key, index);
    return () => {
      this.assertStoreMutationAllowed('unregister a sidecar index');
      if (this.sidecarIndexes.get(index.key) === index) {
        this.sidecarIndexes.delete(index.key);
      }
    };
  }

  private assertStoreMutationAllowed(operation: string): void {
    if (this.mutationPhase !== KernelStoreMutationPhase.Idle) {
      throw new Error(`Kernel store cannot ${operation} during an atomic publication replacement.`);
    }
  }

  private assertDetailMutationAllowed(): void {
    if (this.mutationPhase === KernelStoreMutationPhase.PreparingPublication) {
      throw new Error('Kernel detail catalogs cannot mutate while a publication replacement is being prepared.');
    }
  }

  readSidecarIndexRows(): readonly KernelStoreSidecarIndexRow[] {
    return [...this.sidecarIndexes.values()]
      .map((index) => ({
        key: index.key,
        entries: index.readEntryCount(),
        summary: index.summary,
      }))
      .sort((left, right) => right.entries - left.entries || left.key.localeCompare(right.key));
  }

  /** Expand any handle-bearing record by store-local handle. */
  read(handle: KernelRecordHandle): KernelStoreRecord | null {
    return this.records.get(handle) ?? null;
  }

  /** Exact store-local revision for a normalized record, including witness-only replacement. */
  readRecordRevision(handle: KernelRecordHandle): number | null {
    return this.recordMutationOrdinalByHandle.get(handle) ?? null;
  }

  /** Store-local ownership lifetime for a positive kernel-record dependency. */
  readRecordLifetimeOrdinal(handle: KernelRecordHandle): number | null {
    return this.recordLifetimeOrdinalByHandle.get(handle) ?? null;
  }

  readAddress(handle: AddressHandle): SemanticAddress | null {
    return this.addresses.get(handle) ?? null;
  }

  readIdentity(handle: IdentityHandle): SemanticIdentity | null {
    return this.identities.get(handle) ?? null;
  }

  readEvidence(handle: EvidenceHandle): EvidenceRecord | null {
    return this.evidence.get(handle) ?? null;
  }

  readProvenance(handle: ProvenanceHandle): ProvenanceRecord | null {
    return this.provenance.get(handle) ?? null;
  }

  readClaim(handle: ClaimHandle): SemanticClaim | null {
    return this.claims.get(handle) ?? null;
  }

  readOpenSeam(handle: OpenSeamHandle): OpenSeam | null {
    return this.openSeams.get(handle) ?? null;
  }

  readProduct(handle: ProductHandle): MaterializedProduct | null {
    return this.products.get(handle) ?? null;
  }

  readMaterialization(handle: MaterializationHandle): MaterializationRecord | null {
    return this.materializations.get(handle) ?? null;
  }

  readAllRecords(): readonly KernelStoreRecord[] {
    return [...this.records.values()];
  }

  readAddresses(): readonly SemanticAddress[] {
    return [...this.addresses.values()];
  }

  readSourceFileAddressesByFileName(fileName: string): readonly SourceFileAddress[] {
    const normalizedFileName = canonicalTypeSystemSourcePath(fileName);
    const matches = new Map<AddressHandle, SourceFileAddress>();
    for (const candidate of sourcePathSuffixes(fileName)) {
      for (const handle of this.sourceFileAddressesByPath.get(candidate) ?? []) {
        const address = this.addresses.get(handle);
        if (address?.kind === 'source-file-address') {
          matches.set(handle, address);
        }
      }
    }
    return [...matches.values()]
      .sort((left, right) =>
        sourcePathMatchScore(right.path, normalizedFileName) - sourcePathMatchScore(left.path, normalizedFileName)
      );
  }

  readBestSourceFileAddressForFileName(fileName: string): SourceFileAddress | null {
    const resolution = this.resolveSourceFileAddressByFileName(fileName);
    return resolution.kind === 'resolved' ? resolution.source : null;
  }

  resolveSourceFileAddressByFileName(fileName: string): KernelSourceFilePathResolution {
    const normalizedFileName = canonicalTypeSystemSourcePath(fileName);
    const candidates = this.readSourceFileAddressesByFileName(fileName)
      .filter((candidate) => canonicalTypeSystemSourcePath(candidate.path) === normalizedFileName);
    if (candidates.length === 0) {
      return { kind: 'absent' };
    }
    return candidates.length === 1
      ? { kind: 'resolved', source: candidates[0]! }
      : { kind: 'ambiguous', candidates };
  }

  readIdentities(): readonly SemanticIdentity[] {
    return [...this.identities.values()];
  }

  readClaims(): readonly SemanticClaim[] {
    return [...this.claims.values()];
  }

  readEvidenceRecords(): readonly EvidenceRecord[] {
    return [...this.evidence.values()];
  }

  readProvenanceRecords(): readonly ProvenanceRecord[] {
    return [...this.provenance.values()];
  }

  readOpenSeams(): readonly OpenSeam[] {
    return [...this.openSeams.values()];
  }

  readProducts(): readonly MaterializedProduct[] {
    return [...this.products.values()];
  }

  readProductsByKind(productKindKey: ProductKindKey): readonly ProductHandle[] {
    return readSet(this.productsByKind, productKindKey);
  }

  readMaterializations(): readonly MaterializationRecord[] {
    return [...this.materializations.values()];
  }

  /** Exact owner-local materialization membership; callers need not scan unrelated kernel work. */
  readMaterializationsByOwner(ownerHandle: MaterializationOwnerHandle): readonly MaterializationRecord[] {
    return [...readSet(this.materializationHandlesByOwner, ownerHandle)]
      .sort((left, right) => left.localeCompare(right))
      .map((handle) => this.materializations.get(handle))
      .filter((record): record is MaterializationRecord => record != null);
  }

  /** Snapshot kernel size for telemetry; this does not expand product details or source text. */
  readKernelCountSnapshot(): SemanticRuntimeKernelCountSnapshot {
    return {
      totalRecords: this.records.size,
      addresses: this.addresses.size,
      identities: this.identities.size,
      evidence: this.evidence.size,
      provenance: this.provenance.size,
      claims: this.claims.size,
      openSeams: this.openSeams.size,
      products: this.products.size,
      materializations: this.materializations.size,
      productDetails: this.productDetails.size,
      hotDetails: this.hotDetails.size,
      handleCharacters: this.handleCharacterCount,
    };
  }

  readTelemetrySnapshot(
    options: SemanticRuntimeKernelTelemetryOptions = {},
  ): SemanticRuntimeKernelCountSnapshot | SemanticRuntimeKernelDensitySnapshot {
    const counts = this.readKernelCountSnapshot();
    if (options.includeBreakdowns !== true) {
      return counts;
    }
    return {
      ...counts,
      recordKinds: countSemanticRuntimeRowsBy(this.records.values(), (record) => record.kind),
      addressKinds: countSemanticRuntimeRowsBy(this.addresses.values(), (record) => record.kind),
      sourceSpanRoles: sourceSpanRoleRows(this.addresses.values()),
      sourceFileRoles: sourceFileRoleRows(this.addresses.values()),
      identityKinds: countSemanticRuntimeRowsBy(this.identities.values(), (record) => record.kind),
      productKinds: sortedCountRows(new Map([...this.productsByKind].map(([key, handles]) => [key, handles.size]))),
      productDetailKinds: sortedCountRows(this.productDetails.readDetailKindCounts()),
      hotDetailKinds: sortedCountRows(this.hotDetails.readDetailKindCounts()),
      claimPredicates: countSemanticRuntimeRowsBy(this.claims.values(), (claim) => claim.predicateKey),
      openSeamKinds: countSemanticRuntimeRowsBy(this.openSeams.values(), (seam) => seam.seamKindKey),
      recordKindHandleCharacters: handleCharactersByRecordKind(this.records.values()),
      productKindHandleCharacters: handleCharactersByProductKind(this.products.values()),
      sourceSpanRoleHandleCharacters: handleCharactersBySourceSpanRole(this.addresses.values()),
      sidecarIndexes: this.readSidecarIndexRows(),
      ...(options.includeDetailDensity === true
        ? this.readDetailDensitySince({ nextMutationOrdinal: 0 })
        : {}),
    };
  }

  readDetailDensitySince(marker: KernelStoreObservationMarker): KernelStoreDetailDensityDelta {
    return {
      productDetailDensity: readSemanticRuntimeDetailDensityRows(
        this.productDetails.readEntriesChangedSince(marker.nextMutationOrdinal).map((entry) => {
          return {
            detailKind: entry.slot.detailKind,
            detail: entry.detail,
            envelopeHandles: [
              entry.product.handle,
              entry.product.identityHandle,
              entry.product.addressHandle,
              entry.product.provenanceHandle,
            ].filter((handle) => handle != null).map((handle) => String(handle)),
          };
        }),
      ),
      hotDetailDensity: readSemanticRuntimeDetailDensityRows(
        this.hotDetails.readEntriesChangedSince(marker.nextMutationOrdinal).map((entry) => ({
          detailKind: entry.slot.detailKind,
          detail: entry.detail,
          envelopeHandles: [entry.ownerProductHandle, entry.handle],
        })),
      ),
    };
  }

  readDensitySince(marker: KernelStoreObservationMarker): KernelStoreDensityDelta {
    const recordKinds = new Map<string, number>();
    const sourceSpanRoles = new Map<string, number>();
    const productKinds = new Map<string, number>();
    for (const [handle, record] of this.records) {
      if ((this.recordMutationOrdinalByHandle.get(handle) ?? -1) < marker.nextMutationOrdinal) {
        continue;
      }
      recordKinds.set(record.kind, (recordKinds.get(record.kind) ?? 0) + 1);
      if (record.kind === 'source-span-address') {
        sourceSpanRoles.set(record.role, (sourceSpanRoles.get(record.role) ?? 0) + 1);
      }
      if (record.kind === 'materialized-product') {
        productKinds.set(record.productKindKey, (productKinds.get(record.productKindKey) ?? 0) + 1);
      }
    }
    return {
      recordKinds: sortedCountRows(recordKinds),
      sourceSpanRoles: sortedCountRows(sourceSpanRoles),
      productKinds: sortedCountRows(productKinds),
      productDetailKinds: countDetailKindRows(
        this.productDetails.readEntriesChangedSince(marker.nextMutationOrdinal),
      ),
      hotDetailKinds: countDetailKindRows(
        this.hotDetails.readEntriesChangedSince(marker.nextMutationOrdinal),
      ),
    };
  }

  readEvidenceForAddress(handle: AddressHandle): readonly EvidenceHandle[] {
    return readSet(this.evidenceByAddress, handle);
  }

  readEvidenceForIdentity(handle: IdentityHandle): readonly EvidenceHandle[] {
    return readSet(this.evidenceByIdentity, handle);
  }

  readProvenanceForEvidence(handle: EvidenceHandle): readonly ProvenanceHandle[] {
    return readSet(this.provenanceByEvidence, handle);
  }

  readClaimsForSubject(handle: AddressHandle | IdentityHandle | ProductHandle): readonly ClaimHandle[] {
    return readSet(this.claimsBySubject, handle);
  }

  readClaimsForObject(handle: AddressHandle | IdentityHandle | ProductHandle): readonly ClaimHandle[] {
    return readSet(this.claimsByObject, handle);
  }

  readClaimsForPredicate(key: ClaimPredicateKey): readonly ClaimHandle[] {
    return readSet(this.claimsByPredicate, key);
  }

  private validateBatch(
    batch: KernelStoreBatch,
    read: ReadKernelRecord,
    batchLabel: string,
    visible: ReadonlyMap<KernelRecordHandle, KernelStoreRecord> | null = null,
  ): void {
    // Preserve failure precedence independently of declaration order.
    for (const record of visible?.values() ?? batch.records) {
      if (record.kind === 'materialized-product') this.validateProduct(record, batchLabel);
    }
    for (const record of visible?.values() ?? batch.records) {
      if (record.kind === 'semantic-claim') this.validateClaim(record, read, batchLabel);
    }
    for (const record of visible?.values() ?? batch.records) {
      if (record.kind === 'materialization-record') this.validateMaterialization(record, read, batchLabel);
    }
  }

  private validateProduct(product: MaterializedProduct, batchLabel: string): void {
    const definition = readKernelVocabularyDefinition(product.productKindKey);
    if (definition?.slot !== KernelVocabularySlot.ProductKind) {
      throw new Error(
        `Invalid product kind while committing ${batchLabel}: ${product.handle} uses ${product.productKindKey}.`,
      );
    }
  }

  private validateClaim(claim: SemanticClaim, read: ReadKernelRecord, batchLabel: string): void {
    const signature = this.claimSignature(claim, batchLabel);
    this.validateClaimEndpoint(claim, 'subject', read, signature.subject, batchLabel);
    this.validateClaimEndpoint(claim, 'object', read, signature.object, batchLabel);
  }

  private claimSignature(claim: SemanticClaim, batchLabel: string) {
    const definition = readClaimPredicateDefinition(claim.predicateKey);
    const signature = definition?.claimSignature;
    if (signature == null) {
      throw new Error(
        `Invalid claim predicate while committing ${batchLabel}: ${claim.handle} uses ${claim.predicateKey}.`,
      );
    }

    return signature;
  }

  private validateClaimEndpoint(
    claim: SemanticClaim,
    side: 'subject' | 'object',
    read: ReadKernelRecord,
    signature: { readonly endpointKinds: readonly KernelClaimEndpointKind[]; readonly productKinds: readonly ProductKindKey[]; },
    batchLabel: string,
  ): void {
    const handle = side === 'subject' ? claim.subjectHandle : claim.objectHandle;
    const record = read(handle);
    const kinds = signature.endpointKinds;
    if (record?.kind === 'materialized-product') {
      if (kinds.includes(KernelClaimEndpointKind.Product)) {
        this.validateClaimProductEndpoint(claim, side, record, signature.productKinds, batchLabel);
        return;
      }
    } else if (record && isSemanticAddressRecord(record)) {
      if (kinds.includes(KernelClaimEndpointKind.Address)) return;
    } else if (record && isSemanticIdentityRecord(record)) {
      if (kinds.includes(KernelClaimEndpointKind.Identity)) return;
    } else {
      throw new Error(
        `Unknown ${side} endpoint while committing ${batchLabel}: ${claim.handle} (${claim.predicateKey}) references ${handle}.`,
      );
    }
    throw new Error(
      `Invalid ${side} endpoint kind while committing ${batchLabel}: ${claim.handle} (${claim.predicateKey}) references ${handle}.`,
    );
  }

  private validateClaimProductEndpoint(
    claim: SemanticClaim,
    side: 'subject' | 'object',
    product: MaterializedProduct,
    expectedProductKinds: readonly ProductKindKey[],
    batchLabel: string,
  ): void {
    if (expectedProductKinds.length === 0 || expectedProductKinds.includes(product.productKindKey)) {
      return;
    }
    throw new Error(
      `Invalid ${side} product kind while committing ${batchLabel}: ${claim.handle} (${claim.predicateKey}) ` +
      `references ${product.handle} (${product.productKindKey}).`,
    );
  }

  private validateMaterialization(
    materialization: MaterializationRecord,
    read: ReadKernelRecord,
    batchLabel: string,
  ): void {
    const { handle, ownerHandle, productHandles, claimHandles, openSeamHandles } = materialization;
    if (!isSourceAnchorRecord(read(ownerHandle))) {
      throw new Error(`Unknown owner while committing ${batchLabel}: ${handle} references ${ownerHandle}.`);
    }
    const references = [
      ['product', productHandles, 'materialized-product'],
      ['claim', claimHandles, 'semantic-claim'],
      ['open seam', openSeamHandles, 'open-seam'],
    ] as const;
    for (const [label, handles] of references) {
      if (handles.length > 1 && new Set<KernelRecordHandle>(handles).size !== handles.length) {
        throw new Error(`Duplicate ${label} reference while committing ${batchLabel}: ${handle}.`);
      }
    }
    for (const [label, handles, kind] of references) {
      for (const reference of handles) {
        if (read(reference)?.kind !== kind) {
          throw new Error(`Unknown ${label} while committing ${batchLabel}: ${handle} references ${reference}.`);
        }
      }
    }
  }

  // Keep the reverse links next to the primary entry for both transitions.
  private updateIndexes(record: KernelStoreRecord, action: 'add' | 'remove'): void {
    const index = action === 'add' ? addRecordToMap : deleteRecordFromMap;
    const link = action === 'add' ? addToSet : removeFromSet;
    if (isSemanticAddressRecord(record)) {
      index(this.addresses, record);
      if (record.kind === 'source-file-address') {
        for (const suffix of sourcePathSuffixes(record.path)) {
          link(this.sourceFileAddressesByPath, suffix, record.handle);
        }
      }
      return;
    }
    if (isSemanticIdentityRecord(record)) {
      index(this.identities, record);
      return;
    }
    switch (record.kind) {
      case 'evidence-record':
        index(this.evidence, record);
        if (record.addressHandle != null) {
          link(this.evidenceByAddress, record.addressHandle, record.handle);
        }
        if (record.identityHandle != null) {
          link(this.evidenceByIdentity, record.identityHandle, record.handle);
        }
        return;
      case 'provenance-record':
        index(this.provenance, record);
        for (const evidenceHandle of record.evidenceHandles) {
          link(this.provenanceByEvidence, evidenceHandle, record.handle);
        }
        return;
      case 'semantic-claim':
        index(this.claims, record);
        link(this.claimsBySubject, record.subjectHandle, record.handle);
        link(this.claimsByObject, record.objectHandle, record.handle);
        link(this.claimsByPredicate, record.predicateKey, record.handle);
        return;
      case 'open-seam':
        index(this.openSeams, record);
        return;
      case 'materialized-product':
        index(this.products, record);
        link(this.productsByKind, record.productKindKey, record.handle);
        return;
      case 'materialization-record':
        index(this.materializations, record);
        link(this.materializationHandlesByOwner, record.ownerHandle, record.handle);
        return;
      default:
        return record satisfies never;
    }
  }

  private notifySidecarIndexes(context: KernelStoreDisposalContext): void {
    if (this.sidecarIndexes.size === 0) {
      return;
    }
    for (const index of this.sidecarIndexes.values()) {
      index.dispose(context);
    }
  }

}

function createKernelAnswerLocalOwnership<THandle extends string>(): KernelAnswerLocalOwnership<THandle> {
  return {
    ownersByHandle: new Map(),
    handlesByOwner: new Map(),
    everOwnedHandles: new Set(),
  };
}

function observeKernelAnswerLocalHandle<THandle extends string>(
  ownership: KernelAnswerLocalOwnership<THandle>,
  owner: object,
  handle: THandle,
): void {
  let owners = ownership.ownersByHandle.get(handle);
  if (owners == null) {
    owners = new Set();
    ownership.ownersByHandle.set(handle, owners);
  }
  owners.add(owner);
  let handles = ownership.handlesByOwner.get(owner);
  if (handles == null) {
    handles = new Set();
    ownership.handlesByOwner.set(owner, handles);
  }
  handles.add(handle);
  ownership.everOwnedHandles.add(handle);
}

function forgetAnswerLocalHandle<THandle extends string>(
  ownership: KernelAnswerLocalOwnership<THandle>,
  handle: THandle,
): void {
  const owners = ownership.ownersByHandle.get(handle);
  if (owners != null) {
    for (const owner of owners) {
      const handles = ownership.handlesByOwner.get(owner);
      handles?.delete(handle);
      if (handles?.size === 0) {
        ownership.handlesByOwner.delete(owner);
      }
    }
    ownership.ownersByHandle.delete(handle);
  }
  ownership.everOwnedHandles.delete(handle);
}

function releaseKernelAnswerLocalOwner<THandle extends string>(
  ownership: KernelAnswerLocalOwnership<THandle>,
  owner: object,
): boolean {
  const handles = ownership.handlesByOwner.get(owner);
  if (handles == null) {
    return false;
  }
  ownership.handlesByOwner.delete(owner);
  for (const handle of handles) {
    const owners = ownership.ownersByHandle.get(handle);
    owners?.delete(owner);
    if (owners?.size === 0) {
      ownership.ownersByHandle.delete(handle);
    }
  }
  return true;
}

function transferKernelAnswerLocalOwner<THandle extends string>(
  ownership: KernelAnswerLocalOwnership<THandle>,
  from: object,
  to: object,
): void {
  const handles = ownership.handlesByOwner.get(from);
  if (handles == null) {
    return;
  }
  ownership.handlesByOwner.delete(from);
  let targetHandles = ownership.handlesByOwner.get(to);
  if (targetHandles == null) {
    targetHandles = new Set();
    ownership.handlesByOwner.set(to, targetHandles);
  }
  for (const handle of handles) {
    const owners = ownership.ownersByHandle.get(handle);
    owners?.delete(from);
    owners?.add(to);
    targetHandles.add(handle);
  }
}

function ownerlessKernelAnswerLocalHandles<THandle extends string>(
  ownership: KernelAnswerLocalOwnership<THandle>,
  retiring?: object,
): Set<THandle> {
  return new Set([...ownership.everOwnedHandles].filter(handle => {
    const owners = ownership.ownersByHandle.get(handle);
    return !owners || (retiring != null && owners.size === 1 && owners.has(retiring));
  }));
}

function includingRetired<T>(handles: ReadonlySet<T>, retired?: readonly T[]): ReadonlySet<T> {
  return retired?.length ? new Set([...handles, ...retired]) : handles;
}

function emptyKernelStoreDisposalSummary(): KernelStoreDisposalSummary {
  return { records: 0, productDetails: 0, hotDetails: 0, handleCharacters: 0 };
}

function maxOptionalOrdinal(left: number | null, right: number | null): number | null {
  return left == null ? right : right == null ? left : Math.max(left, right);
}

function normalizedPublicationRecords(
  records: readonly KernelStoreRecord[],
  label: string,
): ReadonlyMap<KernelRecordHandle, KernelStoreRecord> {
  const byHandle = new Map<KernelRecordHandle, KernelStoreRecord>();
  for (const record of records) {
    if (byHandle.has(record.handle)) {
      throw new Error(`Duplicate kernel record handle within ${label}: ${record.handle}.`);
    }
    byHandle.set(record.handle, record);
  }
  return byHandle;
}

function normalizedProductDetailPublications(
  publications: readonly KernelProductDetailPublication<unknown>[],
  label: string,
): ReadonlyMap<ProductHandle, KernelProductDetailPublication<unknown>> {
  const byHandle = new Map<ProductHandle, KernelProductDetailPublication<unknown>>();
  for (const publication of publications) {
    const existing = byHandle.get(publication.productHandle);
    if (existing == null) {
      byHandle.set(publication.productHandle, publication);
      continue;
    }
    if (existing.slot !== publication.slot) {
      throw new Error(
        `Publication ${label} stages conflicting detail slots for ${publication.productHandle}: `
        + `distinct ${existing.slot.detailKind} and ${publication.slot.detailKind} contracts.`,
      );
    }
    if (publication.admission === KernelDetailAdmission.IfAbsent) {
      continue;
    }
    if (existing.admission === KernelDetailAdmission.IfAbsent) {
      byHandle.set(publication.productHandle, publication);
      continue;
    }
    throw new Error(`Publication ${label} stages duplicate product detail ${publication.productHandle}.`);
  }
  return byHandle;
}

function normalizedHotDetailPublications(
  publications: readonly KernelHotDetailPublication<unknown>[],
  label: string,
): ReadonlyMap<HotDetailHandle, KernelHotDetailPublication<unknown>> {
  const byHandle = new Map<HotDetailHandle, KernelHotDetailPublication<unknown>>();
  for (const publication of publications) {
    const existing = byHandle.get(publication.handle);
    if (existing == null) {
      byHandle.set(publication.handle, publication);
      continue;
    }
    if (existing.slot !== publication.slot) {
      throw new Error(
        `Publication ${label} stages conflicting hot-detail slots for ${publication.handle}: `
        + `distinct ${existing.slot.detailKind} and ${publication.slot.detailKind} contracts.`,
      );
    }
    if (existing.ownerProductHandle !== publication.ownerProductHandle) {
      throw new Error(
        `Publication ${label} stages conflicting owners for hot detail ${publication.handle}: `
        + `${existing.ownerProductHandle} and ${publication.ownerProductHandle}.`,
      );
    }
    if (publication.admission === KernelDetailAdmission.IfAbsent) {
      continue;
    }
    if (existing.admission === KernelDetailAdmission.IfAbsent) {
      byHandle.set(publication.handle, publication);
      continue;
    }
    throw new Error(`Publication ${label} stages duplicate hot detail ${publication.handle}.`);
  }
  return byHandle;
}

function validateUniqueDetailOwner(
  detail: unknown,
  owner: string,
  ownerByDetail: Map<object, string>,
): void {
  if (detail == null || typeof detail !== 'object') {
    return;
  }
  const existingOwner = ownerByDetail.get(detail);
  if (existingOwner != null && existingOwner !== owner) {
    throw new Error(`One detail object cannot be staged for both ${existingOwner} and ${owner}.`);
  }
  ownerByDetail.set(detail, owner);
}

function compareProductDetailPublication(
  previous: ProductDetailEntry<unknown>,
  next: KernelProductDetailPublication<unknown>,
  context: KernelPublicationComparisonContext,
): KernelPublicationDecisionKind {
  if (previous.slot !== next.slot) {
    return KernelPublicationDecisionKind.Replace;
  }
  const sameReferences = sameKernelDetailReferences(previous.references, next.references);
  if (previous.detail === next.detail) {
    return isMutableDetailReference(previous.detail)
      ? KernelPublicationDecisionKind.Replace
      : sameReferences
      ? KernelPublicationDecisionKind.Retain
      : KernelPublicationDecisionKind.Replace;
  }
  const decision = previous.slot.compare(previous.detail, next.detail, context);
  if (decision == null) {
    return KernelPublicationDecisionKind.Replace;
  }
  // A slot may distinguish semantic links from witness-only links, but changed lifetime closure can never retain the
  // incumbent object and its old closure. RefreshWitness installs both the fresh detail and its fresh references.
  return !sameReferences && decision === KernelPublicationDecisionKind.Retain
    ? KernelPublicationDecisionKind.Replace
    : decision;
}

function compareHotDetailPublication(
  previous: HotDetailEntry<unknown>,
  next: KernelHotDetailPublication<unknown>,
  context: KernelPublicationComparisonContext,
): KernelPublicationDecisionKind {
  if (previous.slot !== next.slot) {
    return KernelPublicationDecisionKind.Replace;
  }
  const sameReferences = sameKernelDetailReferences(previous.references, next.references);
  if (previous.detail === next.detail) {
    return isMutableDetailReference(previous.detail)
      ? KernelPublicationDecisionKind.Replace
      : sameReferences
      ? KernelPublicationDecisionKind.Retain
      : KernelPublicationDecisionKind.Replace;
  }
  const decision = previous.slot.compare(previous.detail, next.detail, context);
  if (decision == null) {
    return KernelPublicationDecisionKind.Replace;
  }
  return !sameReferences && decision === KernelPublicationDecisionKind.Retain
    ? KernelPublicationDecisionKind.Replace
    : decision;
}

function isMutableDetailReference(detail: unknown): boolean {
  return detail !== null && (typeof detail === 'object' || typeof detail === 'function');
}

function handlesForDecision<THandle extends string>(
  decisions: ReadonlyMap<THandle, KernelPublicationDecisionKind>,
  decision: KernelPublicationDecisionKind,
): ReadonlySet<THandle> {
  return handlesForDecisions(decisions, [decision]);
}

function handlesForDecisions<THandle extends string>(
  decisions: ReadonlyMap<THandle, KernelPublicationDecisionKind>,
  expected: readonly KernelPublicationDecisionKind[],
): ReadonlySet<THandle> {
  const accepted = new Set(expected);
  return new Set([...decisions]
    .filter(([, decision]) => accepted.has(decision))
    .map(([handle]) => handle));
}

function publicationDecisionRows<THandle extends string>(
  decisions: ReadonlyMap<THandle, KernelPublicationDecisionKind>,
  surface: KernelPublicationSurface,
  detailKind: (handle: THandle) => string,
): readonly KernelPublicationDecision[] {
  return [...decisions].map(([handle, decision]) => new KernelPublicationDecision(
    handle,
    surface,
    detailKind(handle),
    decision,
  ));
}

function sourcePathMatchScore(
  addressPath: string,
  normalizedFileName: string,
): number {
  const normalizedAddressPath = canonicalTypeSystemSourcePath(addressPath);
  if (normalizedAddressPath === normalizedFileName) {
    return 1_000_000 + normalizedAddressPath.length;
  }
  if (normalizedFileName.endsWith(`/${normalizedAddressPath}`)) {
    return 900_000 + normalizedAddressPath.length;
  }
  if (normalizedAddressPath.endsWith(`/${normalizedFileName}`)) {
    return 800_000 + normalizedFileName.length;
  }
  return commonPathSuffixLength(normalizedAddressPath, normalizedFileName);
}

function commonPathSuffixLength(
  left: string,
  right: string,
): number {
  const leftParts = left.split('/').filter((part) => part.length > 0);
  const rightParts = right.split('/').filter((part) => part.length > 0);
  let leftIndex = leftParts.length - 1;
  let rightIndex = rightParts.length - 1;
  let length = 0;
  while (leftIndex >= 0 && rightIndex >= 0 && leftParts[leftIndex] === rightParts[rightIndex]) {
    length += leftParts[leftIndex]!.length + 1;
    leftIndex--;
    rightIndex--;
  }
  return length;
}

function sourcePathSuffixes(fileName: string): readonly string[] {
  const normalized = canonicalTypeSystemSourcePath(fileName);
  const parts = normalized.split('/').filter((part) => part.length > 0);
  const suffixes = new Set<string>([normalized]);
  for (let index = 0; index < parts.length; index++) {
    suffixes.add(parts.slice(index).join('/'));
  }
  return [...suffixes];
}
