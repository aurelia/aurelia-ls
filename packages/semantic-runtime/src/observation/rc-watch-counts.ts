import ts from 'typescript';

import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import {
  RuntimeExpressionAccessForm, RuntimeExpressionAccessOrigin, RuntimeExpressionAccessRole,
  RuntimeExpressionAccessTargetResolution, RuntimeExpressionAccessTracking, RuntimeExpressionOperationKind,
} from '../runtime-expression/runtime-expression-access-use.js';
import { readCheckerTypeShapeByProductHandle } from '../type-system/checker-type-shape-access.js';
import { countCollection } from './collection-count.js';
import type { RuntimeEffect } from './runtime-effect.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';

interface CountRead {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

/** RuntimeEffect owns dependency admission. Its operation reachability stays
 * open: this is a watch construction site, not proof it runs, stops or is last.
 * A getter uses ProxyObservable, a string uses astEvaluate. Both must supply
 * the actual count read and a checker-backed collection receiver. */
export function watchCountReads(
  store: KernelStoreReadView & ProductDetailReadView,
  effect: RuntimeEffect,
  call: ts.CallExpression,
): readonly CountRead[] {
  const root = call.arguments[0];
  const selector = call.arguments[1] == null ? null : unwrapExpression(call.arguments[1]);
  if (root == null || !stableReference(root) || selector == null) return [];
  const literal = ts.isStringLiteralLike(selector);
  if (!literal && !ts.isArrowFunction(selector) && !ts.isFunctionExpression(selector)) return [];
  const start = selector.getStart() + (literal ? 1 : 0);
  const end = selector.end - (literal ? 1 : 0);
  const escaped = literal && selector.getSourceFile().text.slice(start, end) !== selector.text;
  const uses = new Map(effect.accessUses.map(use => [use.productHandle, use]));
  // A mapped or sliced array has the right checker type, but there may be
  // no shared count observer across evaluations of the factory.
  const calls = effect.accessUses.flatMap(use => {
    if (use.role !== RuntimeExpressionAccessRole.Call) return [];
    const span = authoredSourceAddressForAnchorHandle(store, use.sourceAddressHandle)?.sourceSpan;
    return span == null ? [] : [span];
  });
  const rows: CountRead[] = [];
  for (const { occurrence } of effect.observedDependencies) {
    const property = occurrence.memberName;
    if (property !== 'length' && property !== 'size') continue;
    const use = uses.get(occurrence.accessUseProductHandle);
    if (use == null || use.origin !== RuntimeExpressionAccessOrigin.Authored
      || use.role !== RuntimeExpressionAccessRole.Read || use.tracking !== RuntimeExpressionAccessTracking.Connectable
      || (use.accessForm !== RuntimeExpressionAccessForm.Member && use.accessForm !== RuntimeExpressionAccessForm.Keyed)
      || use.targetResolution !== RuntimeExpressionAccessTargetResolution.Exact || use.targetLinks.length !== 1) continue;
    if (literal
      ? use.operationKind !== RuntimeExpressionOperationKind.EffectExpression
        || occurrence.dependencyKind !== RuntimeObservedDependencyKind.TemplateExpressionRead
      : use.operationKind !== RuntimeExpressionOperationKind.EffectGetter
        || occurrence.dependencyKind !== RuntimeObservedDependencyKind.ProxyPropertyRead) continue;
    const owner = readCheckerTypeShapeByProductHandle(store, use.targetLinks[0]!.authorityProductHandle)?.carrier;
    if (owner == null) continue;
    const collection = countCollection(owner.type, owner.checker, property);
    if (collection == null) continue;
    const span = authoredSourceAddressForAnchorHandle(store, use.sourceAddressHandle)?.sourceSpan;
    if (span == null || span.start < start || span.end > end) continue;
    if (calls.some(inner => inner.start >= span.start && inner.end <= span.end)) continue;
    // String expression offsets index the decoded value. Do not point at
    // shifted text, or conflate multiple reads at a single literal span.
    if (escaped && (span.start !== start || span.end !== start + selector.text.length)) continue;
    rows.push({ start: span.start, end: escaped ? end : span.end, label: collection + '.' + property });
  }
  return rows;
}

function stableReference(expression: ts.Expression): boolean {
  let node = expression;
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)
    || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = node.expression;
  return ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword;
}
