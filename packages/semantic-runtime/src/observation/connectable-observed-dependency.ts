import type { ExpressionAstNode } from '../expression/ast.js';
import {
  expressionSourceName,
  expressionSourceRootName,
  primitiveExpressionDisplay,
} from '../expression/expression-source-name.js';
import {
  aureliaArrayMethodSemanticsFor,
} from '../expression/array-method-semantics.js';
import type { RuntimeExpressionAccessDraft } from '../runtime-expression/runtime-expression-access-draft.js';
import {
  collectRuntimeTemplateAccessUseDrafts,
  type RuntimeTemplateArrayMethodPolicy,
} from '../runtime-expression/template-access-use-collector.js';
import { keyedCalls, literalKeyedMethod } from '../runtime-expression/keyed-call.js';
import {
  RuntimeExpressionAccessForm,
  RuntimeExpressionAccessRole,
} from '../runtime-expression/runtime-expression-access-use.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';

export interface RuntimeConnectableObservedDependencyDraft {
  readonly dependencyKind: RuntimeObservedDependencyKind;
  readonly expressionKind: string;
  readonly sourceName: string | null;
  readonly sourceRootName: string | null;
  readonly memberName: string | null;
  readonly keyExpression: string | null;
  readonly methodName: string | null;
  readonly memberNameSpanStart: number | null;
  readonly memberNameSpanEnd: number | null;
  readonly scopeLookupAncestor: number | null;
  readonly spanStart: number | null;
  readonly spanEnd: number | null;
}

export type { RuntimeTemplateArrayMethodPolicy };

export interface RuntimeConnectableObservedAccessUseDraft {
  readonly accessUse: RuntimeExpressionAccessDraft;
  readonly dependency: RuntimeConnectableObservedDependencyDraft;
}

/** Derive connectable observation effects from already-conserved access occurrences. */
export function runtimeConnectableObservedAccessUseDrafts(
  accessUses: readonly RuntimeExpressionAccessDraft[],
  canUseRuntimeArrayMethod: RuntimeTemplateArrayMethodPolicy | null = null,
  rootExpression: ExpressionAstNode | null = null,
  keyedMethodReceiver = false,
): readonly RuntimeConnectableObservedAccessUseDraft[] {
  const rows: RuntimeConnectableObservedAccessUseDraft[] = [];
  const root = rootExpression ?? accessUses[0]?.expression ?? null;
  let calls: ReturnType<typeof keyedCalls> | undefined;
  for (const accessUse of accessUses) {
    if (
      accessUse.role === RuntimeExpressionAccessRole.WriteTarget
      || accessUse.accessForm === RuntimeExpressionAccessForm.Global
      || accessUse.accessForm === RuntimeExpressionAccessForm.This
    ) {
      continue;
    }
    const expression = accessUse.expression;
    switch (accessUse.accessForm) {
      case RuntimeExpressionAccessForm.Scope:
        if (!accessUse.lexicalLocal) {
          const scopeName = expressionSourceName(expression);
          rows.push({
            accessUse,
            dependency: observedDependencyDraft(
              RuntimeObservedDependencyKind.TemplateExpressionRead,
              expression.$kind,
              scopeName,
              expressionSourceRootName(expression),
              null,
              null,
              null,
              expression,
            ),
          });
        }
        break;
      case RuntimeExpressionAccessForm.Member:
      case RuntimeExpressionAccessForm.Keyed:
        rows.push({
          accessUse,
          dependency: observedDependencyDraft(
            RuntimeObservedDependencyKind.TemplateExpressionRead,
            expression.$kind,
            expressionSourceName(expression),
            expressionSourceRootName(expression),
            expression.$kind === 'AccessMember' ? expression.name.name : null,
            expression.$kind === 'AccessKeyed'
              ? expressionSourceName(expression.key) ?? primitiveExpressionDisplay(expression.key)
              : null,
            null,
            expression,
          ),
        });
        break;
      // astEvaluate calls a scope method without observing the property that holds the function.
      case RuntimeExpressionAccessForm.ScopeCall:
      case RuntimeExpressionAccessForm.MemberCall:
      case RuntimeExpressionAccessForm.FunctionCall:
      case RuntimeExpressionAccessForm.Declarative:
        break;
    }
    if (accessUse.role !== RuntimeExpressionAccessRole.Call || root == null) continue;
    const keyed = keyedMethodReceiver && expression.$kind === 'AccessKeyed'
      ? (calls ??= keyedCalls(root)).get(expression) : null;
    const method = keyed ? literalKeyedMethod(keyed) : expression.$kind === 'CallMember' ? expression : null;
    if (method == null || !aureliaArrayMethodSemanticsFor(method.name.name)?.astEvaluateAutoObserved
      || !(canUseRuntimeArrayMethod?.(method, root, !!keyed) ?? !keyed)) continue;
    // A keyed call keeps its ordinary property read above. The same access also induces collection observation.
    rows.push({
      accessUse,
      dependency: observedDependencyDraft(
        RuntimeObservedDependencyKind.TemplateCollectionRead,
        expression.$kind,
        expressionSourceName(method.object),
        expressionSourceRootName(method.object),
        observedCollectionOwnerMemberName(method.object),
        null,
        method.name.name,
        expression,
        method.object,
      ),
    });
  }
  return rows;
}

export function collectRuntimeConnectableObservedDependencyDrafts(
  expression: ExpressionAstNode,
  canUseRuntimeArrayMethod: RuntimeTemplateArrayMethodPolicy | null = null,
): readonly RuntimeConnectableObservedDependencyDraft[] {
  const accessUses = collectRuntimeTemplateAccessUseDrafts({
    expression,
    canUseRuntimeArrayMethod,
  });
  return runtimeConnectableObservedAccessUseDrafts(
    accessUses,
    canUseRuntimeArrayMethod,
    expression,
  ).map((row) => row.dependency);
}

function observedDependencyDraft(
  dependencyKind: RuntimeObservedDependencyKind,
  expressionKind: string,
  sourceName: string | null,
  sourceRootName: string | null,
  memberName: string | null,
  keyExpression: string | null,
  methodName: string | null,
  expression: ExpressionAstNode,
  observedExpression: ExpressionAstNode = expression,
): RuntimeConnectableObservedDependencyDraft {
  const memberNameSpan = observedMemberNameSpan(observedExpression);
  return {
    dependencyKind,
    expressionKind,
    sourceName,
    sourceRootName,
    memberName,
    keyExpression,
    methodName,
    memberNameSpanStart: memberNameSpan?.start ?? null,
    memberNameSpanEnd: memberNameSpan?.end ?? null,
    scopeLookupAncestor: observedScopeLookupAncestor(observedExpression),
    spanStart: expression.span.start,
    spanEnd: expression.span.end,
  };
}

function observedCollectionOwnerMemberName(
  expression: ExpressionAstNode,
): string | null {
  switch (expression.$kind) {
    case 'AccessMember':
      return expression.accessGlobal ? null : expression.name.name;
    case 'Paren':
      return observedCollectionOwnerMemberName(expression.expression);
    case 'BindingBehavior':
    case 'ValueConverter':
      return observedCollectionOwnerMemberName(expression.expression);
    default:
      return null;
  }
}

function observedMemberNameSpan(
  expression: ExpressionAstNode,
): { readonly start: number; readonly end: number } | null {
  switch (expression.$kind) {
    // Scope reads also keep a name-token span separate from the whole access (e.g. $parent.title).
    case 'AccessMember':
    case 'CallMember':
    case 'AccessScope':
    case 'CallScope':
      return { start: expression.name.span.start, end: expression.name.span.end };
    default:
      return null;
  }
}

function observedScopeLookupAncestor(
  expression: ExpressionAstNode,
): number | null {
  switch (expression.$kind) {
    case 'AccessScope':
    case 'CallScope':
      return expression.ancestor;
    case 'AccessMember':
    case 'AccessKeyed':
      return observedScopeLookupAncestor(expression.object);
    case 'CallMember':
      return observedScopeLookupAncestor(expression.object);
    case 'Paren':
    case 'BindingBehavior':
    case 'ValueConverter':
      return observedScopeLookupAncestor(expression.expression);
    default:
      return null;
  }
}
