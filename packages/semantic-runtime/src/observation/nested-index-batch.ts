import ts from 'typescript';

import { unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { checkerLocalSymbol } from '../type-system/checker-node-helpers.js';

type State = SemanticFrameworkObservation['state'];
export type BatchEdits = ReadonlyMap<ts.Declaration, State>;
export type NestedBatchWrites = ReadonlyMap<ts.Declaration, BatchEdits>;
const edits = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'sort']);

function ownMember(node: ts.Expression, checker: ts.TypeChecker): ts.Declaration | null {
  const value = unwrapExpression(node);
  if (!ts.isPropertyAccessExpression(value) || value.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
  const declarations = checkerLocalSymbol(checker, value.name)?.declarations;
  return declarations?.length === 1 ? declarations[0]! : null;
}

// Stop at an unconditional exit. Return expressions run, but nothing
// lexically following them can establish either side of the handoff.
function exits(statement: ts.Statement): boolean {
  return ts.isReturnStatement(statement) || ts.isThrowStatement(statement);
}

// Collect candidate mutations in straight-line code. Inspect one direct
// method on this, not aliases, deferred callbacks or arbitrary call graphs.
// The template owner must separately establish a real array receiver.
function receivers(statements: readonly ts.Statement[], checker: ts.TypeChecker, follow = true): ts.Declaration[] {
  const result: ts.Declaration[] = [];
  function inspect(value: ts.Expression): void {
    // Saving a removed item still mutates the array.
    const expression = unwrapExpression(value);
    const call = ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? unwrapExpression(expression.right) : expression;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return;
    const method = call.expression;
    const receiver = ownMember(method.expression, checker);
    if (receiver && edits.has(method.name.text)) result.push(receiver);
    if (!follow) return;
    const target = ownMember(method, checker);
    if (target && ts.isMethodDeclaration(target) && target.body && !target.asteriskToken
      && !target.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) {
      result.push(...receivers(target.body.statements, checker, false));
    }
  }
  for (const statement of statements) {
    if (ts.isExpressionStatement(statement)) inspect(statement.expression);
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.initializer) inspect(declaration.initializer);
      }
    }
    if (ts.isReturnStatement(statement) && statement.expression) inspect(statement.expression);
    if (exits(statement)) break;
  }
  return result;
}

/** Join the field an inner batch can open to arrays edited on both
 * sides of that flush. This is not proof of dispatch or a net-zero edit. */
export function collectBatchOpenings(
  call: ts.CallExpression,
  inner: ts.ArrowFunction,
  outer: ts.ArrowFunction,
  checker: ts.TypeChecker,
  writes: Map<ts.Declaration, Map<ts.Declaration, State>>,
  state: State,
): void {
  if (!ts.isBlock(outer.body) || !ts.isExpressionStatement(call.parent)) return;
  const statements = outer.body.statements;
  const index = statements.indexOf(call.parent);
  if (index <= 0 || index === statements.length - 1) return;
  const preceding = statements.slice(0, index);
  if (preceding.some(exits)) return;
  const before = new Set(receivers(preceding, checker));
  if (!before.size) return;
  const changed = receivers(statements.slice(index + 1), checker).filter(field => before.has(field));
  if (!changed.length) return;
  const openings: ts.Expression[] = [];
  if (ts.isBlock(inner.body)) {
    for (const statement of inner.body.statements) {
      if ((ts.isExpressionStatement(statement) || ts.isReturnStatement(statement)) && statement.expression) {
        openings.push(statement.expression);
      }
      if (exits(statement)) break;
    }
  } else openings.push(inner.body);
  for (const expression of openings) {
    const assignment = unwrapExpression(expression);
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken
      || unwrapExpression(assignment.right).kind !== ts.SyntaxKind.TrueKeyword) continue;
    const gate = ownMember(assignment.left, checker);
    if (!gate) continue;
    const fields = writes.get(gate) ?? new Map<ts.Declaration, State>();
    for (const field of changed) if (fields.get(field) !== 'unknown') fields.set(field, state);
    writes.set(gate, fields);
  }
}
