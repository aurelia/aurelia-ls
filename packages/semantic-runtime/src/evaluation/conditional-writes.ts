import ts from 'typescript';
import { staticBindingNames } from './binding-patterns.js';
import { EvaluationBindingState, type ModuleEnvironmentRecord } from './environment.js';
import { openConditionalCollectionWrite } from './keyed-collection-operations.js';
import { readStaticPrimitiveLiteral } from './literals.js';
import type { EvaluationOpenSeam } from './seams.js';
import { readStaticOwnProperty } from './property-access.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from './ts-syntax.js';
import {
  EvaluationBigIntValue,
  EvaluationUndefined,
  EvaluationValueKind,
  isEvaluationLocalPropertyCarrier,
  type EvaluationLocalPropertyCarrier,
  type EvaluationValue,
} from './values.js';

/**
 * An unresolved if does not execute either arm. Direct writes in either
 * can invalidate *retained* properties or collection facts through aliases.
 * Follow local data slots only: never evaluate an operand, getter or callback.
 */
export function openConditionalWrites(
  branch: ts.IfStatement,
  environment: ModuleEnvironmentRecord,
  openProperty: (owner: EvaluationLocalPropertyCarrier, name: string | null, seams: readonly EvaluationOpenSeam[]) => void,
  pressure: (target: ts.Expression, subject: 'property' | 'collection') => readonly EvaluationOpenSeam[],
): void {
  function receiverOf(expression: ts.Expression, shadowed: ReadonlySet<string>): EvaluationValue | null {
    const node = unwrapExpression(expression);
    if (ts.isIdentifier(node)) return shadowed.has(node.text) ? null : environment.readValue(node.text);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
    const key = memberName(node);
    if (key == null) return null;
    const receiver = receiverOf(node.expression, shadowed);
    if (receiver == null) return null;
    if (receiver.kind === EvaluationValueKind.ModuleNamespace) return receiver.exportEntries.get(key)?.value ?? null;
    if (!isEvaluationLocalPropertyCarrier(receiver)) return null;
    const property = readStaticOwnProperty(receiver, key);
    if (!property || (property.node && ts.isAccessor(property.node))) return null;
    return property.value;
  }

  function argument(node: ts.Expression | undefined, shadowed: ReadonlySet<string>): EvaluationValue | null {
    if (!node) return EvaluationUndefined;
    const value = unwrapExpression(node);
    if (ts.isBigIntLiteral(value)) return new EvaluationBigIntValue(value.text, value);
    if (!ts.isIdentifier(value)) return readStaticPrimitiveLiteral(value);
    if (shadowed.has(value.text)) return null;
    const binding = environment.readBinding(value.text);
    if (!binding && value.text === 'undefined') return EvaluationUndefined;
    // Do not assume mutable locals or live imported cells kept their value in this arm.
    return binding?.state === EvaluationBindingState.Initialized && !binding.mutable && !binding.importTarget
      ? binding.value
      : null;
  }

  function collectionWrite(call: ts.CallExpression, shadowed: ReadonlySet<string>): void {
    const member = unwrapExpression(call.expression);
    if (!ts.isPropertyAccessExpression(member) && !ts.isElementAccessExpression(member)) return;
    const method = memberName(member);
    if (method !== 'set' && method !== 'add' && method !== 'delete' && method !== 'clear') return;
    const receiver = receiverOf(member.expression, shadowed);
    if (receiver?.kind !== EvaluationValueKind.Map && receiver?.kind !== EvaluationValueKind.Set) return;
    openConditionalCollectionWrite(
      receiver, method, call,
      method === 'clear' ? null : argument(call.arguments[0], shadowed),
      method === 'set' ? argument(call.arguments[1], shadowed) : null,
      () => pressure(call, 'collection'),
    );
  }

  function walk(node: ts.Node, shadowed: ReadonlySet<string>): void {
    if (ts.isBlock(node)) {
      const local = new Set(shadowed);
      for (const statement of node.statements) {
        if (ts.isVariableStatement(statement)) {
          for (const { name } of statement.declarationList.declarations) {
            for (const binding of staticBindingNames(name)) local.add(binding);
          }
        } else if ((ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) && statement.name) {
          local.add(statement.name.text);
        }
      }
      for (const statement of node.statements) walk(statement, local);
      return;
    }
    if (ts.isIfStatement(node)) {
      walk(node.thenStatement, shadowed);
      if (node.elseStatement) walk(node.elseStatement, shadowed);
      return;
    }
    if (ts.isExpressionStatement(node)) return walk(node.expression, shadowed);
    if (!ts.isExpression(node) || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      && typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read) {
      const receiver = receiverOf(node.expression, shadowed);
      if (receiver && isEvaluationLocalPropertyCarrier(receiver)) {
        openProperty(receiver, memberName(node), pressure(node, 'property'));
      }
    }
    if (ts.isCallExpression(node)) collectionWrite(node, shadowed);
    ts.forEachChild(node, child => walk(child, shadowed));
  }
  walk(branch, new Set());
}

function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = unwrapExpression(node.argumentExpression);
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : null;
}
