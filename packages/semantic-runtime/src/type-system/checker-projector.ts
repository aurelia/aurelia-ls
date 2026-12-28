import ts from 'typescript';
import { SourceSpanRole } from '../kernel/address.js';
import {
  OpenSeam,
  OpenSeamReasonKind,
} from '../kernel/open-seam.js';
import {
  EvidenceKind,
  EvidenceRecord,
  EvidenceRole,
} from '../kernel/evidence.js';
import type {
  AddressHandle,
  EvidenceHandle,
  IdentityHandle,
  ProductHandle,
  ProvenanceHandle,
} from '../kernel/handles.js';
import {
  TypeSystemIdentity,
} from '../kernel/identity.js';
import { localKeyPart } from '../kernel/local-key.js';
import {
  MaterializationRecord,
  MaterializedProduct,
} from '../kernel/materialization.js';
import {
  bindProductDetailEnvelope,
  requireProductDetailEnvelope,
} from '../kernel/product-details.js';
import {
  ProvenanceRecord,
} from '../kernel/provenance.js';
import {
  KernelStoreBatch,
  type KernelStore,
  type KernelStoreRecord,
} from '../kernel/store.js';
import {
  KernelDetailAdmission,
  KernelPublicationPlan,
  publishHotDetail,
  publishProductDetail,
  type KernelPublicationContext,
} from '../kernel/publication.js';
import { KernelVocabulary } from '../kernel/vocabulary.js';
import { TypeSystemHotDetails, TypeSystemProductDetails } from './product-details.js';
import {
  type CheckerIndexedAccessKeyKind,
  CheckerTypeCarrier,
  CheckerTypeMember,
  CheckerTypeMemberCarrier,
  CheckerTypeMemberKind,
  CheckerTypeProjectionOrigin,
  CheckerTypeReference,
  CheckerTypeShape,
  CheckerTypeShapeKind,
  classifyCheckerTypeShape,
} from './type-shape.js';
import {
  checkerIndexedValueTypeInfo,
  checkerIterableElementType,
} from './checker-related-types.js';
import {
  checkerDeclarationsAreReadonly,
  checkerSymbolHasStringKey,
  checkerSymbolIsOptional,
  checkerSymbolMemberKind,
  declarationsForCheckerSymbol,
} from './checker-member-surface.js';
import {
  appendDeclarationSourceRecords,
  checkerTypeProjectionNamespace,
  sourceSpanForCheckerDeclaration,
  type DeclarationSourcePublication,
} from './declaration-source.js';

export interface CheckerTypeProjectionRequest {
  /** Store-local key for this type projection. */
  readonly localKey: string;
  /** Checker that owns the type object. */
  readonly checker: ts.TypeChecker;
  /** Type object from the same checker/program epoch. */
  readonly type: ts.Type;
  /** How this projection was requested. */
  readonly origin?: CheckerTypeProjectionOrigin;
  /** Program-owned source node from this checker epoch whose type was requested, when the caller has one. */
  readonly sourceNode?: ts.Node | null;
  /** Source address for navigation/explanation when already materialized. */
  readonly sourceAddressHandle?: AddressHandle | null;
  /** Semantic identity that owns this type projection, when known. */
  readonly ownerIdentityHandle?: IdentityHandle | null;
  /** Optional display override when the caller already knows the user-facing name. */
  readonly display?: string | null;
  /**
   * Controls whether direct members are published eagerly or left to CheckerTypeShapeAccess.
   *
   * Use `lazy` for framework/runtime carrier references that mainly seed scopes or resource targets. Cursor
   * completions and shape catalog answers should keep the default eager surface so member rows are immediately
   * enumerable.
   */
  readonly memberProjection?: CheckerTypeMemberProjectionPolicy;
}

export const enum CheckerTypeMemberProjectionPolicy {
  Eager = 'eager',
  Lazy = 'lazy',
}

export interface CheckerSyntheticTypeMemberRequest {
  /** Runtime/authored member name visible on the synthetic shape. */
  readonly name: string;
  /** Type reference for the member value, when expression/type evaluation closed it. */
  readonly valueType: CheckerTypeReference | null;
  /** Broad member lane. */
  readonly memberKind?: CheckerTypeMemberKind;
  /** Whether the member is optional in the synthesized shape. */
  readonly isOptional?: boolean;
  /** Whether the member is readonly in the synthesized shape. */
  readonly isReadonly?: boolean;
  /** Source address that caused or owns the member, when already materialized. */
  readonly sourceAddressHandle?: AddressHandle | null;
}

export interface CheckerSyntheticTypeProjectionRequest {
  /** Store-local key for this synthetic type projection. */
  readonly localKey: string;
  /** Broad shape lane for the synthesized result. */
  readonly shapeKind: CheckerTypeShapeKind;
  /** Display string for traces and candidate labels. */
  readonly display: string;
  /** Members visible on this synthetic shape. */
  readonly members: readonly CheckerSyntheticTypeMemberRequest[];
  /** Value type reached by dynamic keyed access, when expression semantics can prove one. */
  readonly indexedValueType?: CheckerTypeReference | null;
  /** Key kind that can reach `indexedValueType`; omitted only when no indexed value type is projected. */
  readonly indexedAccessKeyKind?: CheckerIndexedAccessKeyKind | null;
  /** Value type yielded by runtime iteration, when expression semantics can prove one. */
  readonly iteratedValueType?: CheckerTypeReference | null;
  /** How this synthetic projection was requested. */
  readonly origin?: CheckerTypeProjectionOrigin;
  /** Source address for navigation/explanation when already materialized. */
  readonly sourceAddressHandle?: AddressHandle | null;
  /** Semantic identity that owns this type projection, when known. */
  readonly ownerIdentityHandle?: IdentityHandle | null;
  /** Return type reached by calling this synthetic shape, when expression semantics can prove one. */
  readonly callReturnType?: CheckerTypeReference | null;
  /** Instance type reached by constructing this synthetic shape, when expression semantics can prove one. */
  readonly constructReturnType?: CheckerTypeReference | null;
}

export class CheckerTypeProjectionEmission {
  constructor(
    /** Type shape product detail emitted by this projection. */
    readonly typeShape: CheckerTypeShape,
    /** Kernel records committed for the type shape and its direct members. */
    readonly records: readonly KernelStoreRecord[],
  ) {}
}

class TypeProjectionSourceSet {
  constructor(
    readonly records: readonly KernelStoreRecord[],
    readonly evidenceHandle: EvidenceHandle,
    readonly provenanceHandle: ProvenanceHandle,
    readonly sourceAddressHandle: AddressHandle | null,
  ) {}
}

interface TypeShapeHandles {
  readonly productHandle: ProductHandle;
  readonly identityHandle: IdentityHandle;
}

interface CheckerTypeDescriptor {
  readonly symbol: ts.Symbol | null;
  readonly declarations: readonly ts.Declaration[];
  readonly display: string;
  readonly semanticKey: string;
  readonly sourceIndependent: boolean;
  readonly shapeKind: CheckerTypeShapeKind;
}

interface CheckerTypeSemanticIdentityDescriptor {
  readonly semanticKey: string;
  readonly sourceIndependent: boolean;
}

interface TypeShapeRelatedTypes {
  readonly indexedValueType: CheckerTypeReference | null;
  readonly indexedAccessKeyKind: CheckerIndexedAccessKeyKind | null;
  readonly iteratedValueType: CheckerTypeReference | null;
  readonly callReturnType: CheckerTypeReference | null;
  readonly constructReturnType: CheckerTypeReference | null;
}

class TypeShapePublicationFrame {
  constructor(
    readonly localKey: string,
    readonly source: TypeProjectionSourceSet,
    readonly declarationSource: DeclarationSourcePublication | null,
    readonly records: KernelStoreRecord[],
    readonly handles: TypeShapeHandles,
    readonly semanticKey: string,
    readonly shapeKind: CheckerTypeShapeKind,
    readonly origin: CheckerTypeProjectionOrigin,
    readonly display: string,
    readonly members: readonly CheckerTypeMember[],
    readonly relatedTypes: TypeShapeRelatedTypes,
    readonly ownerIdentityHandle: IdentityHandle | null,
    readonly carrier: CheckerTypeCarrier | null,
    readonly openSeams: readonly OpenSeam[],
  ) {}

  get shapeProductHandle(): ProductHandle {
    return this.handles.productHandle;
  }

  get shapeIdentityHandle(): IdentityHandle {
    return this.handles.identityHandle;
  }

  get indexedValueType(): CheckerTypeReference | null {
    return this.relatedTypes.indexedValueType;
  }

  get indexedAccessKeyKind(): CheckerIndexedAccessKeyKind | null {
    return this.relatedTypes.indexedAccessKeyKind;
  }

  get iteratedValueType(): CheckerTypeReference | null {
    return this.relatedTypes.iteratedValueType;
  }

  get callReturnType(): CheckerTypeReference | null {
    return this.relatedTypes.callReturnType;
  }

  get constructReturnType(): CheckerTypeReference | null {
    return this.relatedTypes.constructReturnType;
  }
}

/** Projects a current TypeChecker type into hot product details plus durable kernel envelopes. */
export class CheckerTypeProjector {
  constructor(
    /** Hot analysis store that receives type-system projection records. */
    private readonly store: KernelStore,
    /** Immediate or staged owner of projected records and hot details. */
    readonly publication: KernelPublicationContext,
  ) {}

  ensureProjection(input: CheckerTypeProjectionRequest): CheckerTypeShape {
    const { descriptor, canonicalInput, existing } = this.resolveProjection(input);
    return existing ?? this.publishProjection(this.recordsForType(canonicalInput, descriptor)).typeShape;
  }

  /** An ordinary diagnostic needs presence, not a navigable declaration.
   * A missing string key needs neither, even when the owner has an index. */
  selectMember(
    input: CheckerTypeProjectionRequest,
    name: string,
    demand: 'presence' | 'declaration',
    singleOwner?: CheckerTypeShape,
  ): CheckerTypeMember | 'present' | null {
    const { descriptor, canonicalInput, existing } = this.resolveProjection(input);
    if (existing != null) {
      return existing.members.find(member => member.name === name) ?? null;
    }
    if (input.memberProjection === CheckerTypeMemberProjectionPolicy.Lazy) return null;
    // getProperty can find keys outside the enumerable member surface.
    const symbol = input.type.getProperties().find(candidate =>
      candidate.getName() === name && checkerSymbolHasStringKey(candidate));
    if (symbol == null) return null;
    if (demand === 'presence' && checkerSymbolMemberKind(symbol) !== CheckerTypeMemberKind.IndexSignature) {
      return 'present';
    }
    // For a single name borrow the original shape. Never install a truncated enumerable surface.
    if (singleOwner?.carrier?.type === input.type && singleOwner.carrier.checker === input.checker) {
      // A guarded spread can own this name for only the object constituents.
      // Its borrowed detail is not evidence for the ordinary union symbol.
      const selected = this.ensureOwnedMember(singleOwner, symbol);
      if (selected.carrier?.symbol === symbol) return selected;
    }
    const projected = this.publishProjection(this.recordsForType(canonicalInput, descriptor));
    return projected.typeShape.members.find(member => member.name === name) ?? null;
  }

  private resolveProjection(input: CheckerTypeProjectionRequest) {
    const descriptor = checkerTypeDescriptor(input);
    const canonicalInput = checkerProjectionRequestAtLocalKey(
      input,
      canonicalCheckerProjectionLocalKey(input, descriptor),
    );
    const productHandle = this.store.handles.product(`type-shape:${canonicalInput.localKey}`);
    const existing = this.publication.readProductDetail(TypeSystemProductDetails.TypeShape, productHandle);
    if (existing != null) {
      if (existing.carrier?.checker !== input.checker) {
        throw new Error(
          `Type shape ${productHandle} belongs to a different TypeChecker epoch; its owning computation must refresh `
          + 'the semantic projection before another computation can borrow its hot carrier.',
        );
      }
    }
    return { descriptor, canonicalInput, existing };
  }

  ensureSyntheticProjection(input: CheckerSyntheticTypeProjectionRequest): CheckerTypeShape {
    const productHandle = this.store.handles.product(`type-shape:${input.localKey}`);
    const existing = this.publication.readProductDetail(TypeSystemProductDetails.TypeShape, productHandle);
    if (existing != null) {
      return existing;
    }

    return this.projectSynthetic(input).typeShape;
  }

  projectSynthetic(input: CheckerSyntheticTypeProjectionRequest): CheckerTypeProjectionEmission {
    return this.publishProjection(this.recordsForSyntheticType(input));
  }

  private publishProjection(emission: CheckerTypeProjectionEmission): CheckerTypeProjectionEmission {
    this.publication.publish(new KernelPublicationPlan(
      new KernelStoreBatch(emission.records, `type-system:${emission.typeShape.productHandle}`),
      [publishProductDetail(
        TypeSystemProductDetails.TypeShape,
        emission.typeShape.productHandle,
        emission.typeShape,
      )],
      emission.typeShape.members.map((member) =>
        publishHotDetail(
          TypeSystemHotDetails.TypeMember,
          emission.typeShape.productHandle,
          member.detailHandle,
          member,
        )
      ),
    ));
    return emission;
  }

  /** Ensure lightweight member details are published under the type-shape product that owns them. */
  ensureOwnedMembers(
    owner: CheckerTypeShape,
    members: readonly CheckerTypeMember[],
  ): readonly CheckerTypeMember[] {
    const existingByHandle = new Map(members.map((member) => [
      member.detailHandle,
      this.publication.readHotDetail(TypeSystemHotDetails.TypeMember, member.detailHandle),
    ]));
    for (const member of members) {
      const existing = existingByHandle.get(member.detailHandle) ?? null;
      if (existing != null && !sameCheckerMemberCarrierGeneration(existing, member)) {
        throw new Error(
          `Type member ${member.detailHandle} belongs to a different TypeChecker epoch; its owning computation must `
          + 'refresh the member surface before another computation can borrow it.',
        );
      }
    }
    const missing = members.filter((member) => existingByHandle.get(member.detailHandle) == null);
    if (missing.length > 0) {
      this.publication.publish(new KernelPublicationPlan(
        new KernelStoreBatch([], `type-system-members:${owner.productHandle}`),
        [],
        missing.map((member) => publishHotDetail(
          TypeSystemHotDetails.TypeMember,
          owner.productHandle,
          member.detailHandle,
          member,
          KernelDetailAdmission.IfAbsent,
        )),
      ));
    }
    return members.map((member) => existingByHandle.get(member.detailHandle) ?? member);
  }

  /**
   * Publish one checker member under an already-projected owner without materializing the owner's complete surface.
   *
   * Expression access frequently starts from intentionally lazy type shapes. Reuse the same member constructor and
   * declaration publication as eager projection so downstream consumers do not need a raw-symbol fallback island.
   */
  ensureOwnedMember(
    owner: CheckerTypeShape,
    symbol: ts.Symbol,
  ): CheckerTypeMember {
    const existing = owner.members.find((member) => member.carrier?.symbol === symbol);
    if (existing != null) {
      return existing;
    }
    const carrier = owner.carrier;
    if (carrier == null) {
      throw new Error(`Type shape '${owner.productHandle}' has no checker carrier for member '${symbol.getName()}'.`);
    }
    const localKey = `borrowed-member-surface:${localKeyPart(owner.productHandle)}`;
    const records: KernelStoreRecord[] = [];
    const member = this.memberForType({
      localKey,
      checker: carrier.checker,
      type: carrier.type,
      origin: owner.origin,
      sourceNode: carrier.declarations[0] ?? null,
      sourceAddressHandle: owner.sourceAddressHandle,
      ownerIdentityHandle: owner.identityHandle,
      display: owner.display,
      memberProjection: CheckerTypeMemberProjectionPolicy.Lazy,
    }, owner.toReference(), records, symbol);
    if (records.length > 0) {
      this.publication.publish(new KernelPublicationPlan(
        new KernelStoreBatch(records, `type-system-member-source:${member.detailHandle}`),
      ));
    }
    return this.ensureOwnedMembers(owner, [member])[0]!;
  }

  private recordsForType(
    input: CheckerTypeProjectionRequest,
    descriptor: CheckerTypeDescriptor = checkerTypeDescriptor(input),
  ): CheckerTypeProjectionEmission {
    const records: KernelStoreRecord[] = [];
    const source = this.recordsForSource(
      input.localKey,
      typeProjectionSourceAddress(input, descriptor),
      'TypeChecker-backed type projection for template or expression inquiry.',
    );
    records.push(...source.records);
    return this.recordsForShapePublication(this.publicationFrameForType(input, descriptor, source, records));
  }

  private publicationFrameForType(
    input: CheckerTypeProjectionRequest,
    descriptor: CheckerTypeDescriptor,
    source: TypeProjectionSourceSet,
    records: KernelStoreRecord[],
  ): TypeShapePublicationFrame {
    const declarationSource = typeShapeDeclarationSource(this.publication, input.checker, descriptor);
    appendDeclarationSourceRecords(this.publication, records, declarationSource);
    const handles = this.typeShapeHandles(input.localKey);
    const shapeReference = typeShapeReferenceFor(
      handles,
      descriptor.semanticKey,
      descriptor.display,
      descriptor.shapeKind,
      typeProjectionOrigin(input),
      source.sourceAddressHandle,
    );
    const members = this.membersForType(input, shapeReference, records);
    return new TypeShapePublicationFrame(
      input.localKey,
      source,
      declarationSource,
      records,
      handles,
      descriptor.semanticKey,
      descriptor.shapeKind,
      typeProjectionOrigin(input),
      descriptor.display,
      members,
      checkerTypeRelatedTypes(input),
      input.ownerIdentityHandle ?? null,
      new CheckerTypeCarrier(input.checker, input.type, descriptor.symbol, descriptor.declarations),
      this.openSeamsForTypeShape(input.localKey, descriptor, source),
    );
  }

  private typeShapeHandles(localKey: string): TypeShapeHandles {
    const local = `type-shape:${localKey}`;
    return {
      productHandle: this.store.handles.product(local),
      identityHandle: this.store.handles.identity(local),
    };
  }

  private openSeamsForTypeShape(
    localKey: string,
    descriptor: CheckerTypeDescriptor,
    source: TypeProjectionSourceSet,
  ): readonly OpenSeam[] {
    return descriptor.shapeKind === CheckerTypeShapeKind.Unclassified
      ? [
        new OpenSeam(
          this.store.handles.openSeam(`type-shape:${localKey}:unknown-shape`),
          KernelVocabulary.TypeSystem.OpenTypeProjection.key,
          `TypeChecker projection could not classify '${descriptor.display}' into a known type-shape lane.`,
          source.sourceAddressHandle,
          source.evidenceHandle,
          [OpenSeamReasonKind.TypeProjectionUnclassified],
        ),
      ]
      : [];
  }

  private recordsForSyntheticType(input: CheckerSyntheticTypeProjectionRequest): CheckerTypeProjectionEmission {
    const records: KernelStoreRecord[] = [];
    const source = this.recordsForSource(
      input.localKey,
      typeProjectionSourceAddress(input),
      'Synthetic type-system projection for template or expression inquiry.',
    );
    records.push(...source.records);

    const semanticKey = syntheticTypeSemanticKey(input);
    const handles = this.typeShapeHandles(input.localKey);
    const shapeReference = typeShapeReferenceFor(
      handles,
      semanticKey,
      input.display,
      input.shapeKind,
      syntheticProjectionOrigin(input),
      source.sourceAddressHandle,
    );
    const members = this.syntheticMembersForType(input, shapeReference);
    return this.recordsForShapePublication(new TypeShapePublicationFrame(
      input.localKey,
      source,
      null,
      records,
      handles,
      semanticKey,
      input.shapeKind,
      syntheticProjectionOrigin(input),
      input.display,
      members,
      {
        indexedValueType: input.indexedValueType ?? null,
        indexedAccessKeyKind: input.indexedAccessKeyKind ?? null,
        iteratedValueType: input.iteratedValueType ?? null,
        callReturnType: input.callReturnType ?? null,
        constructReturnType: input.constructReturnType ?? null,
      },
      input.ownerIdentityHandle ?? null,
      null,
      [],
    ));
  }

  private recordsForShapePublication(input: TypeShapePublicationFrame): CheckerTypeProjectionEmission {
    const typeShape = this.typeShapeForPublication(input);
    input.records.push(...this.recordsForShapeAndMembers(input, typeShape));
    return new CheckerTypeProjectionEmission(typeShape, input.records);
  }

  private typeShapeForPublication(input: TypeShapePublicationFrame): CheckerTypeShape {
    return bindProductDetailEnvelope(new CheckerTypeShape(
      input.semanticKey,
      input.shapeKind,
      input.origin,
      input.display,
      input.members,
      input.indexedValueType,
      input.indexedAccessKeyKind,
      input.iteratedValueType,
      input.callReturnType,
      input.constructReturnType,
      input.declarationSource?.address.handle ?? null,
      [],
      input.carrier,
    ), this.typeShapeProduct(input));
  }

  private recordsForShapeAndMembers(
    input: TypeShapePublicationFrame,
    typeShape: CheckerTypeShape,
  ): readonly KernelStoreRecord[] {
    return [
      this.typeShapeIdentity(input),
      ...input.openSeams,
      requireProductDetailEnvelope(typeShape, 'type-system.type-shape'),
      this.typeShapeMaterialization(input),
    ];
  }

  private typeShapeIdentity(input: TypeShapePublicationFrame): TypeSystemIdentity {
    return new TypeSystemIdentity(
      input.shapeIdentityHandle,
      KernelVocabulary.TypeSystem.TypeShape.key,
      input.semanticKey,
      input.ownerIdentityHandle,
      input.source.sourceAddressHandle,
      input.display,
    );
  }

  private typeShapeProduct(input: TypeShapePublicationFrame): MaterializedProduct {
    return new MaterializedProduct(
      input.shapeProductHandle,
      KernelVocabulary.TypeSystem.TypeShape.key,
      input.shapeIdentityHandle,
      input.source.sourceAddressHandle,
      input.source.provenanceHandle,
    );
  }

  private typeShapeMaterialization(
    input: TypeShapePublicationFrame,
  ): MaterializationRecord {
    return new MaterializationRecord(
      this.store.handles.materialization(`type-shape:${input.localKey}`),
      input.shapeIdentityHandle,
      [input.shapeProductHandle],
      [],
      input.openSeams.map((seam) => seam.handle),
    );
  }

  private syntheticMembersForType(
    input: CheckerSyntheticTypeProjectionRequest,
    ownerType: CheckerTypeReference,
  ): readonly CheckerTypeMember[] {
    return input.members.map((member, index) => {
      const localKey = `${input.localKey}:member:${index}:${localKeyPart(member.name)}`;
      return new CheckerTypeMember(
        this.store.handles.hotDetail(`type-member:${localKey}`),
        member.name,
        member.memberKind ?? CheckerTypeMemberKind.Property,
        ownerType,
        member.valueType,
        member.isOptional ?? false,
        member.isReadonly ?? false,
        null,
        member.sourceAddressHandle ?? null,
        [],
        null,
      );
    });
  }

  private membersForType(
    input: CheckerTypeProjectionRequest,
    ownerType: CheckerTypeReference,
    records: KernelStoreRecord[],
  ): readonly CheckerTypeMember[] {
    if ((input.memberProjection ?? CheckerTypeMemberProjectionPolicy.Eager) === CheckerTypeMemberProjectionPolicy.Lazy) {
      return [];
    }
    // This surface feeds string-keyed scope slots, lookups and completions.
    // Authored accesses to lexical private members are projected separately.
    const members: CheckerTypeMember[] = [];
    // A member's pending records are bounded; index the earlier members of this batch.
    const pending = new Set<string>(records.map(record => record.handle));
    const additions: KernelStoreRecord[] = [];
    for (const symbol of input.type.getProperties()) {
      if (checkerSymbolHasStringKey(symbol)) {
        additions.length = 0;
        members.push(this.memberForType(input, ownerType, additions, symbol, pending));
        for (const record of additions) records.push(record);
      }
    }
    return members;
  }

  private memberForType(
    input: CheckerTypeProjectionRequest,
    ownerType: CheckerTypeReference,
    records: KernelStoreRecord[],
    symbol: ts.Symbol,
    pending?: Set<string>,
  ): CheckerTypeMember {
    const declarations = declarationsForCheckerSymbol(symbol);
    const name = symbol.getName();
    const valueType = valueTypeForSymbol(input.checker, symbol, input.sourceNode ?? null, declarations);
    const declarationSource = sourceSpanForCheckerDeclaration(
      this.publication,
      input.checker,
      symbol,
      declarations,
      SourceSpanRole.Name,
    );
    appendDeclarationSourceRecords(this.publication, records, declarationSource, pending);
    // A private access can share its display name with both an inherited
    // private slot and a public string key. Prefer the declaration identity
    // over checker-local symbol numbering across Program replacements.
    const localKey = checkerSymbolHasStringKey(symbol)
      ? `${input.localKey}:member:${localKeyPart(name)}`
      : `${input.localKey}:symbol:${declarationSource?.identity.handle ?? localKeyPart(String(symbol.escapedName))}`;
    const valueTypeReference = valueTypeReferenceForMember(input, valueType);
    return new CheckerTypeMember(
      this.store.handles.hotDetail(`type-member:${localKey}`),
      name,
      checkerSymbolMemberKind(symbol, declarations),
      ownerType,
      valueTypeReference,
      checkerSymbolIsOptional(symbol, declarations),
      checkerDeclarationsAreReadonly(declarations),
      declarationSource?.identity.handle ?? null,
      declarationSource?.identity.handle == null ? declarationSource?.address.handle ?? null : null,
      [],
      new CheckerTypeMemberCarrier(input.checker, symbol, valueType, declarations),
    );
  }

  private recordsForSource(
    localKey: string,
    addressHandle: AddressHandle | null,
    evidenceSummary: string,
  ): TypeProjectionSourceSet {
    const evidenceHandle = this.store.handles.evidence(`type-system:${localKey}`);
    const provenanceHandle = this.store.handles.provenance(`type-system:${localKey}`);
    const records: KernelStoreRecord[] = [
      new EvidenceRecord(
        evidenceHandle,
        EvidenceKind.SemanticObservation,
        [EvidenceRole.Scope, EvidenceRole.TransformInput],
        evidenceSummary,
        addressHandle,
      ),
      new ProvenanceRecord(
        provenanceHandle,
        [evidenceHandle],
      ),
    ];
    return new TypeProjectionSourceSet(records, evidenceHandle, provenanceHandle, addressHandle);
  }
}

function sameCheckerMemberCarrierGeneration(
  previous: CheckerTypeMember,
  next: CheckerTypeMember,
): boolean {
  return previous.carrier == null || next.carrier == null
    ? previous.carrier === next.carrier
    : previous.carrier.checker === next.carrier.checker;
}

function displayType(
  checker: ts.TypeChecker,
  type: ts.Type,
  sourceNode: ts.Node | null,
): string {
  return sourceNode == null ? checker.typeToString(type) : checker.typeToString(type, sourceNode);
}

function typeProjectionOrigin(input: CheckerTypeProjectionRequest): CheckerTypeProjectionOrigin {
  return input.origin ?? CheckerTypeProjectionOrigin.TypeChecker;
}

function syntheticProjectionOrigin(input: CheckerSyntheticTypeProjectionRequest): CheckerTypeProjectionOrigin {
  return input.origin ?? CheckerTypeProjectionOrigin.SyntheticExpressionType;
}

function typeProjectionSourceAddress(
  input: CheckerTypeProjectionRequest | CheckerSyntheticTypeProjectionRequest,
  descriptor?: CheckerTypeDescriptor,
): AddressHandle | null {
  if (descriptor != null && checkerTypeProjectionUsesDeclarationIdentity(input, descriptor)) {
    return null;
  }
  return input.sourceAddressHandle ?? null;
}

function checkerTypeDescriptor(input: CheckerTypeProjectionRequest): CheckerTypeDescriptor {
  const symbol = input.type.aliasSymbol ?? input.type.symbol ?? null;
  const declarations = declarationsForCheckerSymbol(symbol);
  const display = input.display ?? displayType(input.checker, input.type, input.sourceNode ?? null);
  const identity = checkerTypeSemanticIdentityForType(
    input.checker,
    input.type,
    symbol,
    display,
    input.sourceNode ?? null,
  );
  return {
    symbol,
    declarations,
    display,
    semanticKey: identity.semanticKey,
    sourceIndependent: identity.sourceIndependent,
    shapeKind: classifyCheckerTypeShape(input.type, symbol),
  };
}

function checkerTypeProjectionUsesDeclarationIdentity(
  input: CheckerTypeProjectionRequest | CheckerSyntheticTypeProjectionRequest,
  descriptor: CheckerTypeDescriptor,
): boolean {
  const origin = input.origin ?? CheckerTypeProjectionOrigin.TypeChecker;
  return origin !== CheckerTypeProjectionOrigin.SyntheticExpressionType && descriptor.sourceIndependent;
}

const sourceIndependentCheckerTypeDisplays = new Set([
  'any',
  'unknown',
  'never',
  'string',
  'number',
  'boolean',
  'bigint',
  'symbol',
  'null',
  'undefined',
  'void',
]);

function typeShapeDeclarationSource(
  publication: KernelPublicationContext,
  checker: ts.TypeChecker,
  descriptor: CheckerTypeDescriptor,
): DeclarationSourcePublication | null {
  return descriptor.symbol == null
    ? null
    : sourceSpanForCheckerDeclaration(
      publication,
      checker,
      descriptor.symbol,
      descriptor.declarations,
      SourceSpanRole.Name,
    );
}

function checkerTypeRelatedTypes(input: CheckerTypeProjectionRequest): TypeShapeRelatedTypes {
  const indexedValueType = checkerIndexedValueTypeInfo(input.checker, input.type);
  return {
    indexedValueType: typeReferenceForRelatedCheckerType(
      input.checker,
      indexedValueType?.type ?? null,
      input.sourceNode ?? null,
    ),
    indexedAccessKeyKind: indexedValueType?.keyKind ?? null,
    iteratedValueType: typeReferenceForRelatedCheckerType(
      input.checker,
      checkerIterableElementType(input.checker, input.type),
      input.sourceNode ?? null,
    ),
    callReturnType: compactRepresentativeReturnTypeForSignatures(
      input.checker,
      input.type.getCallSignatures(),
      input.sourceNode ?? null,
    ),
    constructReturnType: compactRepresentativeReturnTypeForSignatures(
      input.checker,
      input.type.getConstructSignatures(),
      input.sourceNode ?? null,
    ),
  };
}

function typeReferenceForRelatedCheckerType(
  checker: ts.TypeChecker,
  type: ts.Type | null,
  sourceNode: ts.Node | null,
): CheckerTypeReference | null {
  if (type == null) {
    return null;
  }
  const symbol = type.aliasSymbol ?? type.symbol ?? null;
  const display = displayType(checker, type, sourceNode);
  const identity = checkerTypeSemanticIdentityForType(checker, type, symbol, display, sourceNode);
  return new CheckerTypeReference(
    null,
    null,
    identity.semanticKey,
    display,
    classifyCheckerTypeShape(type, symbol),
    CheckerTypeProjectionOrigin.TypeChecker,
    null,
  );
}

function typeShapeReferenceFor(
  handles: TypeShapeHandles,
  semanticKey: string,
  display: string,
  shapeKind: CheckerTypeShapeKind,
  origin: CheckerTypeProjectionOrigin,
  sourceAddressHandle: AddressHandle | null,
): CheckerTypeReference {
  return new CheckerTypeReference(
    handles.productHandle,
    handles.identityHandle,
    semanticKey,
    display,
    shapeKind,
    origin,
    sourceAddressHandle,
  );
}

function semanticTypeKeyForType(
  checker: ts.TypeChecker,
  type: ts.Type,
  symbol: ts.Symbol | null,
  display: string,
  sourceNode: ts.Node | null,
): string {
  return checkerTypeSemanticIdentityForType(checker, type, symbol, display, sourceNode).semanticKey;
}

function checkerTypeSemanticIdentityForType(
  checker: ts.TypeChecker,
  type: ts.Type,
  symbol: ts.Symbol | null,
  display: string,
  sourceNode: ts.Node | null,
  seen: Set<ts.Type> = new Set(),
): CheckerTypeSemanticIdentityDescriptor {
  const identity = checkerTypeLocalSemanticIdentityForType(checker, type, symbol, display, sourceNode, seen);
  return {
    semanticKey: `${checkerTypeProjectionNamespace(checker)}:${identity.semanticKey}`,
    sourceIndependent: identity.sourceIndependent,
  };
}

function checkerTypeLocalSemanticIdentityForType(
  checker: ts.TypeChecker,
  type: ts.Type,
  symbol: ts.Symbol | null,
  display: string,
  sourceNode: ts.Node | null,
  seen: Set<ts.Type> = new Set(),
): CheckerTypeSemanticIdentityDescriptor {
  const declaration = declarationsForCheckerSymbol(symbol)[0] ?? null;
  if (declaration != null) {
    const sourceFile = declaration.getSourceFile();
    return {
      semanticKey: `type:${sourceFile.fileName}:${declaration.pos}:${declaration.end}:${symbol?.getName() ?? display}:${localKeyPart(display)}`,
      sourceIndependent: true,
    };
  }

  if (!seen.has(type) && type.isUnion()) {
    return checkerCompoundTypeLocalSemanticIdentity(checker, 'union', type.types, sourceNode, seen);
  }

  if (!seen.has(type) && type.isIntersection()) {
    return checkerCompoundTypeLocalSemanticIdentity(checker, 'intersection', type.types, sourceNode, seen);
  }

  if (type.aliasSymbol != null) {
    return {
      semanticKey: `type:alias:${type.aliasSymbol.getName()}:${localKeyPart(display)}`,
      sourceIndependent: sourceIndependentCheckerTypeDisplays.has(display) || checkerTypeIsLiteralLike(type),
    };
  }

  return {
    semanticKey: `type:display:${display}`,
    sourceIndependent: sourceIndependentCheckerTypeDisplays.has(display) || checkerTypeIsLiteralLike(type),
  };
}

function checkerCompoundTypeLocalSemanticIdentity(
  checker: ts.TypeChecker,
  kind: 'union' | 'intersection',
  parts: readonly ts.Type[],
  sourceNode: ts.Node | null,
  seen: Set<ts.Type>,
): CheckerTypeSemanticIdentityDescriptor {
  const nextSeen = new Set(seen);
  const partIdentities = parts.map((part) => {
    nextSeen.add(part);
    const partSymbol = part.aliasSymbol ?? part.symbol ?? null;
    const partDisplay = displayType(checker, part, sourceNode);
    return checkerTypeLocalSemanticIdentityForType(checker, part, partSymbol, partDisplay, sourceNode, nextSeen);
  });
  return {
    semanticKey: `type:${kind}:${partIdentities.map((identity) => identity.semanticKey).sort().join('|')}`,
    sourceIndependent: partIdentities.every((identity) => identity.sourceIndependent),
  };
}

function checkerTypeIsLiteralLike(type: ts.Type): boolean {
  return (type.flags & (
    ts.TypeFlags.StringLiteral
    | ts.TypeFlags.NumberLiteral
    | ts.TypeFlags.BooleanLiteral
    | ts.TypeFlags.BigIntLiteral
    | ts.TypeFlags.EnumLiteral
  )) !== 0;
}

function syntheticTypeSemanticKey(input: CheckerSyntheticTypeProjectionRequest): string {
  return `type:synthetic:${syntheticProjectionOrigin(input)}:${input.localKey}`;
}

function canonicalCheckerProjectionLocalKey(
  input: CheckerTypeProjectionRequest,
  descriptor: CheckerTypeDescriptor,
): string {
  return [
    'checker-type-shape',
    typeProjectionOrigin(input),
    descriptor.semanticKey,
    typeProjectionSourceAddress(input, descriptor) ?? 'no-source',
    input.ownerIdentityHandle ?? 'no-owner',
    input.memberProjection ?? CheckerTypeMemberProjectionPolicy.Eager,
  ].join(':');
}

function checkerProjectionRequestAtLocalKey(
  input: CheckerTypeProjectionRequest,
  localKey: string,
): CheckerTypeProjectionRequest {
  return { ...input, localKey };
}

function valueTypeForSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  sourceNode: ts.Node | null,
  declarations: readonly ts.Declaration[],
): ts.Type | null {
  const location = sourceNode ?? declarations[0] ?? symbol.valueDeclaration ?? null;
  return location == null ? null : checker.getTypeOfSymbolAtLocation(symbol, location);
}

function returnTypeReferenceForSignature(
  checker: ts.TypeChecker,
  signature: ts.Signature | null,
  sourceNode: ts.Node | null,
): CheckerTypeReference | null {
  if (signature == null) {
    return null;
  }
  const returnType = checker.getReturnTypeOfSignature(signature);
  const symbol = returnType.aliasSymbol ?? returnType.symbol ?? null;
  const display = displayType(checker, returnType, sourceNode);
  return new CheckerTypeReference(
    null,
    null,
    semanticTypeKeyForType(checker, returnType, symbol, display, sourceNode),
    display,
    classifyCheckerTypeShape(returnType, symbol),
    CheckerTypeProjectionOrigin.TypeChecker,
    null,
  );
}

/** Records compact fallback metadata for carrierless shape reads; checker-backed calls must use the call projector. */
function compactRepresentativeReturnTypeForSignatures(
  checker: ts.TypeChecker,
  signatures: readonly ts.Signature[],
  sourceNode: ts.Node | null,
): CheckerTypeReference | null {
  return returnTypeReferenceForSignature(checker, signatures[0] ?? null, sourceNode);
}

function valueTypeReferenceForMember(
  input: CheckerTypeProjectionRequest,
  valueType: ts.Type | null,
): CheckerTypeReference | null {
  if (valueType == null) {
    return null;
  }
  const symbol = valueType.aliasSymbol ?? valueType.symbol ?? null;
  const display = displayType(input.checker, valueType, input.sourceNode ?? null);
  return new CheckerTypeReference(
    null,
    null,
    semanticTypeKeyForType(input.checker, valueType, symbol, display, input.sourceNode ?? null),
    display,
    classifyCheckerTypeShape(valueType, symbol),
    CheckerTypeProjectionOrigin.TypeChecker,
    null,
  );
}
