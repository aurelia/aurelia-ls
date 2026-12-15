import {
  SourceSpanAddress,
  SourceSpanRole,
  type SourceFileAddress,
  type SemanticAddress,
} from './address.js';
import {
  EvidenceKind,
  EvidenceRecord,
  type EvidenceRole,
} from './evidence.js';
import type {
  AddressHandle,
  EvidenceHandle,
  IdentityHandle,
  ProvenanceHandle,
} from './handles.js';
import type { SemanticIdentity } from './identity.js';
import { ProvenanceRecord } from './provenance.js';
import type {
  KernelStoreReadView,
  KernelStoreRecord,
} from './store.js';
import { canonicalTypeSystemSourcePath } from '../type-system/source-file-path.js';
import { sliceDecodedSourceOffsets } from './decoded-source-offsets.js';

export type SourceAnchorHandle = AddressHandle | IdentityHandle;
export type SourceAnchorRecord = SemanticAddress | SemanticIdentity;

export interface SourceSpanSite {
  readonly sourceFileAddressHandle: AddressHandle;
  readonly start: number;
  readonly end: number;
  readonly decodedOffsets?: readonly number[];
}

/** Locate a decoded subrange inside an already mapped parser input. */
export function decodedSubspanSite(source: SourceSpanAddress, start: number, end: number): SourceSpanSite | null {
  const offsets = source.decodedOffsets;
  const decodedLength = offsets == null ? source.end - source.start : offsets.length - 1;
  if (start < 0 || end < start || end > decodedLength) return null;
  return {
    sourceFileAddressHandle: source.fileHandle,
    start: offsets?.[start] ?? source.start + start,
    end: offsets?.[end] ?? source.start + end,
    ...(offsets == null ? {} : { decodedOffsets: sliceDecodedSourceOffsets(offsets, start, end) }),
  };
}

export interface SourcePathSpanSite {
  readonly sourcePath: string;
  readonly start: number;
  readonly end: number;
}

export class SourceSpanAddressPublication {
  readonly records: readonly KernelStoreRecord[];

  constructor(
    readonly handle: AddressHandle,
    readonly address: SourceSpanAddress,
  ) {
    this.records = [address];
  }
}

export class SourceSpanEvidencePublication {
  constructor(
    readonly records: readonly KernelStoreRecord[],
    readonly addressHandle: AddressHandle,
    readonly evidenceHandle: EvidenceHandle,
    readonly provenanceHandle: ProvenanceHandle,
  ) {}
}

/**
 * Build an in-memory lookup key for source-span facts that have a source path but not a materialized address handle.
 *
 * Durable product/source records should use SourceSpanAddress handles instead. This helper is for pre-publication
 * source scanners that need to join rows emitted by adjacent recognizers in the same source epoch.
 */
export function sourcePathSpanLookupKey(site: SourcePathSpanSite): string {
  return `${site.sourcePath}\0${site.start}\0${site.end}`;
}

/** Materialize an exact source span when the caller already has the boot-admitted source-file handle. */
export function sourceSpanAddressForSite(
  store: KernelStoreReadView,
  localKey: string,
  site: SourceSpanSite,
  role: SourceSpanRole = SourceSpanRole.Primary,
): SourceSpanAddressPublication {
  const handle = store.handles.address(`${localKey}:source`);
  return new SourceSpanAddressPublication(
    handle,
    new SourceSpanAddress(
      handle,
      site.sourceFileAddressHandle,
      site.start,
      site.end,
      role,
      site.decodedOffsets,
    ),
  );
}

/** Publish an exact authored span together with the witness used by durable field provenance. */
export function sourceSpanEvidenceForSite(
  store: KernelStoreReadView,
  localKey: string,
  site: SourceSpanSite,
  role: SourceSpanRole,
  evidenceRoles: readonly EvidenceRole[],
  summary: string,
): SourceSpanEvidencePublication {
  const source = sourceSpanAddressForSite(store, localKey, site, role);
  const evidenceHandle = store.handles.evidence(localKey);
  const provenanceHandle = store.handles.provenance(localKey);
  return new SourceSpanEvidencePublication(
    [
      ...source.records,
      new EvidenceRecord(
        evidenceHandle,
        EvidenceKind.SourceObservation,
        evidenceRoles,
        summary,
        source.handle,
      ),
      new ProvenanceRecord(provenanceHandle, [evidenceHandle]),
    ],
    source.handle,
    evidenceHandle,
    provenanceHandle,
  );
}

/** Narrow a kernel address to an admitted source-file address. */
export function isSourceFileAddress(address: { readonly kind: string }): address is SourceFileAddress {
  return address.kind === 'source-file-address';
}

/** Narrow a kernel record to one of the record families that can anchor generated source. */
export function isSourceAnchorRecord(record: KernelStoreRecord | null): record is SourceAnchorRecord {
  return record != null && (isSemanticAddressRecord(record) || isSemanticIdentityRecord(record));
}

// Classify by record kind, never by handle spelling. Each family must cover
// the entire union, including kinds introduced by future materializers.
const addressKinds = {
  'source-file-address': true,
  'source-span-address': true,
  'template-address': true,
  'template-node-address': true,
  'generated-address': true,
  'external-address': true,
} satisfies Record<SemanticAddress['kind'], true>;

export function isSemanticAddressRecord(record: KernelStoreRecord): record is SemanticAddress {
  return Object.hasOwn(addressKinds, record.kind);
}

const identityKinds = {
  'typescript-declaration-identity': true,
  'aurelia-resource-identity': true,
  'aurelia-attribute-pattern-identity': true,
  'di-key-identity': true,
  'container-identity': true,
  'di-product-identity': true,
  'registration-identity': true,
  'resource-product-identity': true,
  'evaluation-identity': true,
  'observation-identity': true,
  'configuration-identity': true,
  'framework-identity': true,
  'router-identity': true,
  'route-recognizer-identity': true,
  'i18n-identity': true,
  'state-identity': true,
  'validation-identity': true,
  'fetch-client-identity': true,
  'dialog-identity': true,
  'compiler-identity': true,
  'runtime-expression-identity': true,
  'template-identity': true,
  'template-node-identity': true,
  'binding-identity': true,
  'instruction-identity': true,
  'type-system-identity': true,
} satisfies Record<SemanticIdentity['kind'], true>;

export function isSemanticIdentityRecord(record: KernelStoreRecord): record is SemanticIdentity {
  return Object.hasOwn(identityKinds, record.kind);
}

/** Candidate-only path-tail relation for staged address enumeration; never authorizes source identity. */
export function sourceFilePathMayMatchFileName(address: SourceFileAddress, filePath: string): boolean {
  return sourcePathMayMatchFileName(address.path, filePath);
}

/** Candidate-only path-tail relation after separator normalization; callers must resolve ambiguity separately. */
export function sourcePathMayMatchFileName(sourcePath: string, fileName: string): boolean {
  const normalizedSourcePath = canonicalTypeSystemSourcePath(sourcePath);
  const normalizedFileName = canonicalTypeSystemSourcePath(fileName);
  return normalizedSourcePath === normalizedFileName
    || normalizedSourcePath.endsWith(`/${normalizedFileName}`)
    || normalizedFileName.endsWith(`/${normalizedSourcePath}`);
}

export function addressBelongsToSourceFiles(
  store: KernelStoreReadView,
  addressHandle: AddressHandle,
  sourceFileHandles: ReadonlySet<AddressHandle>,
): boolean {
  const sourceFileHandle = sourceFileHandleForAddress(store, addressHandle);
  return sourceFileHandle != null && sourceFileHandles.has(sourceFileHandle);
}

export interface AuthoredSourceAddress {
  readonly sourceFile: SourceFileAddress | null;
  readonly sourceSpan: SourceSpanAddress | null;
}

interface AuthoredSourceAddressSeen {
  readonly addresses: Set<AddressHandle>;
  readonly identities: Set<IdentityHandle>;
}

/** Narrow a kernel address to an exact source span, following template/generated anchors when possible. */
export function sourceSpanAddressForAddress(
  store: KernelStoreReadView,
  addressHandle: AddressHandle | null,
): SourceSpanAddress | null {
  return authoredSourceAddressForAddress(store, addressHandle)?.sourceSpan ?? null;
}

export function sourceFileHandleForAddress(
  store: KernelStoreReadView,
  addressHandle: AddressHandle | null,
): AddressHandle | null {
  return sourceFileAddressForAddress(store, addressHandle)?.handle ?? null;
}

export function sourceFileAddressForAddress(
  store: KernelStoreReadView,
  addressHandle: AddressHandle | null,
): SourceFileAddress | null {
  return authoredSourceAddressForAddress(store, addressHandle)?.sourceFile ?? null;
}

function authoredSourceAddressForAddress(
  store: KernelStoreReadView,
  addressHandle: AddressHandle | null,
  seen: AuthoredSourceAddressSeen = createAuthoredSourceAddressSeen(),
): AuthoredSourceAddress | null {
  if (addressHandle == null || seen.addresses.has(addressHandle)) {
    return null;
  }
  seen.addresses.add(addressHandle);

  const record = store.read(addressHandle);
  if (record == null || !isSemanticAddressRecord(record)) {
    return null;
  }
  return authoredSourceAddressForStoredAddress(store, record, seen);
}

/** Follow an address or identity handle to the closest authored source anchor when one exists. */
export function authoredSourceAddressForAnchorHandle(
  store: KernelStoreReadView,
  handle: SourceAnchorHandle | null,
): AuthoredSourceAddress | null {
  return authoredSourceAddressForAnchor(store, handle, createAuthoredSourceAddressSeen());
}

/** Read an address-or-identity anchor through the store record index and validate the expected record family. */
export function readSourceAnchorRecord(
  store: KernelStoreReadView,
  handle: SourceAnchorHandle | null,
): SourceAnchorRecord | null {
  if (handle == null) {
    return null;
  }
  const record = store.read(handle);
  return isSourceAnchorRecord(record) ? record : null;
}

function createAuthoredSourceAddressSeen(): AuthoredSourceAddressSeen {
  return {
    addresses: new Set<AddressHandle>(),
    identities: new Set<IdentityHandle>(),
  };
}

function authoredSourceAddressForAnchor(
  store: KernelStoreReadView,
  handle: SourceAnchorHandle | null,
  seen: AuthoredSourceAddressSeen,
): AuthoredSourceAddress | null {
  const record = readSourceAnchorRecord(store, handle);
  if (record == null) {
    return null;
  }
  if (isSemanticAddressRecord(record)) {
    if (seen.addresses.has(record.handle)) {
      return null;
    }
    seen.addresses.add(record.handle);
    return authoredSourceAddressForStoredAddress(store, record, seen);
  }
  return authoredSourceAddressForIdentity(store, record, seen);
}

function authoredSourceAddressForStoredAddress(
  store: KernelStoreReadView,
  address: SemanticAddress,
  seen: AuthoredSourceAddressSeen,
): AuthoredSourceAddress | null {
  // This collapses address carriers to their nearest authored source; API display keeps generated/template identity.
  switch (address.kind) {
    case 'source-file-address':
      return { sourceFile: address, sourceSpan: null };
    case 'source-span-address':
      return {
        sourceFile: authoredSourceAddressForAddress(store, address.fileHandle, seen)?.sourceFile ?? null,
        sourceSpan: address,
      };
    case 'template-address':
      return authoredSourceAddressForAddress(store, address.authoredSourceHandle, seen);
    case 'template-node-address':
      return authoredSourceAddressForAddress(store, address.authoredSourceHandle, seen)
        ?? authoredSourceAddressForAddress(store, address.templateHandle, seen);
    case 'generated-address':
      return authoredSourceAddressForAnchor(store, address.anchorHandle, seen);
    case 'external-address':
      return null;
  }
}

function authoredSourceAddressForIdentity(
  store: KernelStoreReadView,
  identity: SemanticIdentity,
  seen: AuthoredSourceAddressSeen,
): AuthoredSourceAddress | null {
  if (seen.identities.has(identity.handle)) {
    return null;
  }
  seen.identities.add(identity.handle);

  for (const addressHandle of identityDirectSourceAddressHandles(identity)) {
    const source = authoredSourceAddressForAddress(store, addressHandle, seen);
    if (source != null) {
      return source;
    }
  }
  for (const anchorHandle of identityOwnerAnchorHandles(identity)) {
    const source = authoredSourceAddressForAnchor(store, anchorHandle, seen);
    if (source != null) {
      return source;
    }
  }
  return null;
}

function identityDirectSourceAddressHandles(identity: SemanticIdentity): readonly AddressHandle[] {
  switch (identity.kind) {
    case 'typescript-declaration-identity':
      return compactAddressHandles(identity.declarationAddressHandle);
    case 'aurelia-attribute-pattern-identity':
      return compactAddressHandles(identity.definitionAddressHandle);
    case 'di-key-identity':
      switch (identity.keyKind) {
        case 'object':
          return compactAddressHandles(identity.creationAddressHandle);
        case 'unknown':
        case 'constructable':
        case 'interface':
        case 'symbol':
        case 'string':
        case 'primitive':
        case 'resource':
        case 'resolver-key':
          return compactAddressHandles(identity.keyAddressHandle);
      }
    case 'container-identity':
    case 'di-product-identity':
    case 'registration-identity':
    case 'resource-product-identity':
    case 'evaluation-identity':
    case 'observation-identity':
    case 'configuration-identity':
    case 'framework-identity':
    case 'router-identity':
    case 'route-recognizer-identity':
    case 'i18n-identity':
    case 'state-identity':
    case 'validation-identity':
    case 'fetch-client-identity':
    case 'dialog-identity':
    case 'runtime-expression-identity':
    case 'type-system-identity':
      return compactAddressHandles(identity.sourceAddressHandle);
    case 'compiler-identity':
    case 'template-identity':
    case 'template-node-identity':
      return compactAddressHandles(identity.addressHandle);
    case 'aurelia-resource-identity':
    case 'binding-identity':
    case 'instruction-identity':
      return [];
  }
}

function identityOwnerAnchorHandles(identity: SemanticIdentity): readonly SourceAnchorHandle[] {
  switch (identity.kind) {
    case 'aurelia-resource-identity':
      return compactAnchorHandles(identity.declarationHandle);
    case 'aurelia-attribute-pattern-identity':
      return compactAnchorHandles(identity.declarationHandle);
    case 'di-key-identity':
      switch (identity.keyKind) {
        case 'constructable':
        case 'interface':
        case 'symbol':
          return compactAnchorHandles(identity.declarationHandle);
        case 'resource':
          return compactAnchorHandles(identity.resourceHandle);
        case 'resolver-key':
          return compactAnchorHandles(identity.innerKeyHandle);
        case 'unknown':
        case 'string':
        case 'object':
        case 'primitive':
          return [];
      }
    case 'di-product-identity':
      return compactAnchorHandles(identity.ownerHandle, identity.containerHandle);
    case 'resource-product-identity':
    case 'observation-identity':
    case 'configuration-identity':
    case 'framework-identity':
    case 'router-identity':
    case 'route-recognizer-identity':
    case 'i18n-identity':
    case 'state-identity':
    case 'validation-identity':
    case 'fetch-client-identity':
    case 'dialog-identity':
    case 'runtime-expression-identity':
    case 'compiler-identity':
    case 'template-identity':
    case 'type-system-identity':
      return compactAnchorHandles(identity.ownerHandle);
    case 'evaluation-identity':
      return compactAnchorHandles(identity.ownerHandle);
    case 'template-node-identity':
      return compactAnchorHandles(identity.templateHandle);
    case 'binding-identity':
    case 'instruction-identity':
      return compactAnchorHandles(identity.ownerHandle);
    case 'container-identity':
      return compactAnchorHandles(identity.parentHandle, identity.rootHandle);
    case 'typescript-declaration-identity':
    case 'registration-identity':
      return [];
  }
}

function compactAddressHandles(...handles: readonly (AddressHandle | null)[]): readonly AddressHandle[] {
  return handles.filter((handle): handle is AddressHandle => handle != null);
}

function compactAnchorHandles(...handles: readonly (SourceAnchorHandle | null)[]): readonly SourceAnchorHandle[] {
  return handles.filter((handle): handle is SourceAnchorHandle => handle != null);
}

export function normalizeHostPath(path: string): string {
  return path.replace(/\\/g, '/');
}
