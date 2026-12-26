import ts from 'typescript';
import type { ProjectBootFrame } from '../boot/frames.js';
import { ConfigurationProductDetails } from '../configuration/product-details.js';
import type { KernelStore } from '../kernel/store.js';
import type { RuntimeBindingExpressionAccessResolution } from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import { RuntimeExpressionAccessTargetResolution, type RuntimeExpressionAccessTargetLink } from '../runtime-expression/runtime-expression-access-use.js';
import { runtimeScopeNamedLookup } from '../template/runtime-scope-named-lookup.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { type CheckerTypeShapeAccess, readCheckerTypeShapeByProductHandle } from '../type-system/checker-type-shape-access.js';
import { literalPropertyKeyForExpression } from '../type-system/expression-access-target.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import type { CheckerTypeCarrier } from '../type-system/type-shape.js';
import { semanticExactSourceReference, sourceReferenceForProjectTsNode, type SemanticSourceReference } from './source-reference.js';

type MatchesSource = (source: SemanticSourceReference | null) => boolean;

function declarationSource(project: ProjectBootFrame, declaration: ts.Declaration) {
  const name = (declaration as ts.NamedDeclaration).name;
  return semanticExactSourceReference(sourceReferenceForProjectTsNode(project, name ?? declaration));
}

export function declarationSourcesForSymbol(
  project: ProjectBootFrame,
  symbol: ts.Symbol,
): readonly SemanticSourceReference[] {
  return (symbol.declarations ?? [])
    .map(declaration => declarationSource(project, declaration))
    .filter((source): source is SemanticSourceReference => source != null);
}

/** A member missing from the union can still be read on one incoming
 * value. Use the actual constituent declaration for both the source and
 * the destination check, never the spelling alone. */
export function unionContainsMember(
  project: ProjectBootFrame,
  receiver: CheckerTypeCarrier | null | undefined,
  name: string,
  owns: MatchesSource,
): boolean {
  return !!receiver?.type.isUnion() && receiver.type.types.some(type =>
    checkerPropertySymbol(receiver.checker, type, name)?.declarations?.some(declaration => owns(declarationSource(project, declaration))));
}

/** A common property on a union (e.g. repeat items from two different
 * bindings) can have a precise value type but several declaration owners.
 * The representative link supports navigation. Edits must also account for
 * every other declaration, including when initiated on that other source. */
export function sharedMemberOutsideRename(
  store: KernelStore,
  project: ProjectBootFrame,
  access: CheckerTypeShapeAccess,
  resolution: RuntimeBindingExpressionAccessResolution,
  name: string,
  representative: RuntimeExpressionAccessTargetLink | null,
  owns: MatchesSource,
  covers: MatchesSource,
): boolean {
  const node = resolution.occurrence.expression;
  if (node.$kind === 'AccessScope' || node.$kind === 'CallScope') {
    // Inside with.bind, a constituent can answer before the controller.
    // Even an exact link to that fallback isn't exclusive edit authority.
    if (!resolution.lexicalLocal && node.name.name === name && resolution.scopeProductHandle != null) {
      const scope = store.readProductDetail(ConfigurationProductDetails.BindingScope, resolution.scopeProductHandle);
      const lookup = scope && runtimeScopeNamedLookup(access, scope, name, resolution.authoredScopeAncestor ?? 0);
      if (lookup?.slot == null && lookup?.context?.contextType) {
        const owner = access.resolveReference(lookup.context.contextType);
        if (unionContainsMember(project, owner?.carrier, name, representative == null ? owns : () => true)) return true;
      }
    }
  } else if (resolution.targetResolution === RuntimeExpressionAccessTargetResolution.Missing) {
    // There is no representative link. Keep a possible reader, not an edit.
    const key = node.$kind === 'AccessMember' || node.$kind === 'CallMember' ? node.name.name
      : node.$kind === 'AccessKeyed' ? literalPropertyKeyForExpression(node.key) : null;
    if (key !== name) return false;
    const receiver = readCheckerTypeShapeByProductHandle(store, resolution.receiverTypeProductHandle);
    return unionContainsMember(project, receiver?.carrier, name, owns);
  }
  for (const link of resolution.targetLinks) {
    if (link.targetTypeMemberHandle == null) continue;
    const member = store.hotDetails.read(TypeSystemHotDetails.TypeMember, link.targetTypeMemberHandle);
    if (!member || member.name !== name) continue;
    const receiver = readCheckerTypeShapeByProductHandle(store, resolution.receiverTypeProductHandle)?.carrier;
    const declarations = member.carrier?.declarations ?? [];
    if (!receiver?.type.isUnion() && declarations.length < 2) continue;

    // The union symbol alone omits branches served by an index signature
    // or a mapped key. Neither supplies a declaration we can rewrite.
    const targets = new Set(declarations);
    let open = false;
    if (receiver?.type.isUnion()) {
      for (const type of receiver.type.types) {
        if (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) continue;
        const symbol = checkerPropertySymbol(receiver.checker, type, name);
        if (!symbol?.declarations?.length) open = true;
        else for (const declaration of symbol.declarations) targets.add(declaration);
      }
    }
    if (!open && targets.size < 2) continue;
    const sources = [...targets].map(declaration => declarationSource(project, declaration));
    if (link !== representative && !sources.some(owns)) continue;
    // Accessors, overloads and overrides can belong to a single TS rename.
    if (open || !sources.every(covers)) return true;
  }
  return false;
}
