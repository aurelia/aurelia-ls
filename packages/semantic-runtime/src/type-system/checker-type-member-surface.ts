import { checkerSymbolHasStringKey } from './checker-member-surface.js';
import type { ProductHandle } from '../kernel/handles.js';
import { localKeyPart } from '../kernel/local-key.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import {
  CheckerTypeMemberProjectionPolicy,
  type CheckerTypeProjectionRequest,
  type CheckerTypeProjector,
} from './checker-projector.js';
import {
  checkerRawTypeAssignable,
} from './checker-type-assignability.js';
import { TypeSystemProductDetails } from './product-details.js';
import {
  type CheckerTypeMember,
  type CheckerTypeShape,
  CheckerTypeShapeKind,
} from './type-shape.js';
import {
  checkerTypeShapeIsSyntheticRuntimeArray,
  syntheticRuntimeArrayTypeMembers,
} from './synthetic-array-type-surface.js';

export const enum CheckerStrictTrueComparisonKind {
  /** The member is absent, so Aurelia's `value === true` runtime branch is definitely not taken. */
  Missing = 'missing',
  /** The member type is exactly literal `true`, so the strict-true runtime branch is always taken. */
  DefinitelyTrue = 'definitely-true',
  /** The member type cannot contain literal `true`, so the strict-true runtime branch is never taken. */
  DefinitelyFalse = 'definitely-false',
  /** The member type may contain `true`, but the checker cannot prove that it is always literal `true`. */
  MaybeTrue = 'maybe-true',
}

/** Read an enumerable member surface without escaping the active checker projection generation. */
export function readOrProjectCheckerTypeMembersInProjection(
  projector: CheckerTypeProjector,
  typeShape: CheckerTypeShape,
  localKeySeed: ProductHandle | string,
): readonly CheckerTypeMember[] {
  if (typeShape.members.length > 0) {
    return withSyntheticRuntimeArrayMembers(projector, typeShape, typeShape.members);
  }
  const projected = projectCheckerTypeMemberSurfaceInProjection(projector, typeShape, localKeySeed);
  return projected == null
    ? withSyntheticRuntimeArrayMembers(projector, typeShape, [])
    : withSyntheticRuntimeArrayMembers(projector, projected, projected.members);
}

/** Project an enumerable member surface through the active checker generation. */
export function projectCheckerTypeMemberSurfaceInProjection(
  projector: CheckerTypeProjector,
  typeShape: CheckerTypeShape,
  localKeySeed: ProductHandle | string,
): CheckerTypeShape | null {
  const request = memberSurfaceRequest(typeShape, localKeySeed);
  return request == null ? null : projector.ensureProjection(request);
}

/** Select one string-keyed member. Synthetic array methods are contributed
 * by the projected surface and need its usual augmentation. */
export function selectCheckerTypeMemberInProjection(
  projector: CheckerTypeProjector,
  typeShape: CheckerTypeShape,
  memberName: string,
  demand: 'presence' | 'declaration' | 'single-declaration',
): CheckerTypeMember | 'present' | null {
  if (typeShape.members.length > 0 || checkerTypeShapeIsSyntheticRuntimeArray(typeShape)) {
    return readOrProjectCheckerTypeMembersInProjection(projector, typeShape, typeShape.productHandle)
      .find(member => member.name === memberName) ?? null;
  }
  const request = memberSurfaceRequest(typeShape, typeShape.productHandle);
  return request == null ? null : projector.selectMember(
    request, memberName, demand === 'presence' ? 'presence' : 'declaration',
    demand === 'single-declaration' ? typeShape : undefined,
  );
}

/** A declaration target is not an observation of whether a later consumer
 * publishes the enclosing enumerable surface. Do not record that negative read. */
export function bindableDeclarationMember(
  projector: CheckerTypeProjector,
  owner: CheckerTypeShape,
  name: string,
): CheckerTypeMember | null {
  const carrier = owner.carrier;
  if (!owner.members.length && carrier && !checkerTypeShapeIsSyntheticRuntimeArray(owner)
    && carrier.checker.getNonNullableType(carrier.type) === carrier.type) {
    const symbol = carrier.type.getProperties().find(candidate =>
      candidate.getName() === name && checkerSymbolHasStringKey(candidate));
    if (!symbol) return null;
    const member = projector.ensureOwnedMember(owner, symbol);
    if (member.carrier?.symbol === symbol) return member;
  }
  return readOrProjectCheckerTypeMembersInProjection(projector, owner, owner.productHandle)
    .find(member => member.name === name) ?? null;
}

function memberSurfaceRequest(
  typeShape: CheckerTypeShape,
  localKeySeed: ProductHandle | string,
): CheckerTypeProjectionRequest | null {
  const carrier = typeShape.carrier;
  if (carrier == null) {
    return null;
  }
  const memberType = carrier.checker.getNonNullableType(carrier.type);
  const localKey = `query-member-surface:${localKeyPart(localKeySeed)}${memberType === carrier.type ? '' : ':non-nullish'}`;
  return {
    localKey,
    checker: carrier.checker,
    type: memberType,
    origin: typeShape.origin,
    sourceNode: carrier.declarations[0] ?? null,
    sourceAddressHandle: typeShape.sourceAddressHandle,
    ownerIdentityHandle: typeShape.identityHandle,
    display: carrier.checker.typeToString(memberType),
    memberProjection: CheckerTypeMemberProjectionPolicy.Eager,
  };
}

function withSyntheticRuntimeArrayMembers(
  projector: CheckerTypeProjector,
  typeShape: CheckerTypeShape,
  members: readonly CheckerTypeMember[],
): readonly CheckerTypeMember[] {
  const syntheticMembers = syntheticRuntimeArrayTypeMembers(projector.publication.handles, typeShape);
  if (syntheticMembers.length === 0) {
    return members;
  }
  const existingNames = new Set(members.map((member) => member.name));
  const missingSyntheticMembers = syntheticMembers.filter((member) => !existingNames.has(member.name));
  const combined = missingSyntheticMembers.length === 0
    ? members
    : [...members, ...missingSyntheticMembers];
  return projector.ensureOwnedMembers(typeShape, combined);
}

/**
 * Classify a checker-visible member for framework branches that use a strict `member === true` test.
 *
 * This is deliberately phrased as a runtime comparison policy rather than a generic boolean classifier: callers such
 * as value-converter `withContext` need to distinguish "missing is false" from "the value may become true".
 */
export function checkerMemberStrictTrueComparisonKind(
  store: ProductDetailReadView,
  member: CheckerTypeMember | null,
): CheckerStrictTrueComparisonKind {
  if (member == null) {
    return CheckerStrictTrueComparisonKind.Missing;
  }
  const reference = member.valueType;
  if (reference == null) {
    return CheckerStrictTrueComparisonKind.MaybeTrue;
  }
  const shape = reference.productHandle == null
    ? null
    : store.readProductDetail(TypeSystemProductDetails.TypeShape, reference.productHandle);
  const display = shape?.display ?? reference.display;
  if (display === 'true') {
    return CheckerStrictTrueComparisonKind.DefinitelyTrue;
  }
  if (display === 'false') {
    return CheckerStrictTrueComparisonKind.DefinitelyFalse;
  }
  const checker = shape?.carrier?.checker ?? member.carrier?.checker ?? null;
  const type = shape?.carrier?.type ?? member.carrier?.valueType ?? null;
  const shapeKind = shape?.shapeKind ?? reference.shapeKind;
  if (checker == null || type == null || shapeKind === CheckerTypeShapeKind.Any || shapeKind === CheckerTypeShapeKind.Unknown) {
    return CheckerStrictTrueComparisonKind.MaybeTrue;
  }
  const trueType = checker.getTrueType();
  if (!checkerRawTypeAssignable(checker, trueType, type)) {
    return CheckerStrictTrueComparisonKind.DefinitelyFalse;
  }
  return checkerRawTypeAssignable(checker, type, trueType)
    ? CheckerStrictTrueComparisonKind.DefinitelyTrue
    : CheckerStrictTrueComparisonKind.MaybeTrue;
}
