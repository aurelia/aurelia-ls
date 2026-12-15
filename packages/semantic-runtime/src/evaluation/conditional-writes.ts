import ts from 'typescript';
import { staticBindingNames } from './binding-patterns.js';
import type { ModuleEnvironmentRecord } from './environment.js';
import { readStaticOwnProperty } from './property-access.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from './ts-syntax.js';
import {
  EvaluationValueKind,
  isEvaluationLocalPropertyCarrier,
  type EvaluationLocalPropertyCarrier,
  type EvaluationValue,
} from './values.js';

/**
 * An unresolved if does not execute either arm. A direct assignment in
 * either can nevertheless invalidate a *retained* property. Follow existing
 * local data slots only: never evaluate an operand, getter or callback.
 */
export function visitConditionalWrites(
  branch: ts.IfStatement,
  environment: ModuleEnvironmentRecord,
  visit: (owner: EvaluationLocalPropertyCarrier, name: string | null, target: ts.Expression) => void,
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
      if (receiver && isEvaluationLocalPropertyCarrier(receiver)) visit(receiver, memberName(node), node);
    }
    ts.forEachChild(node, child => walk(child, shadowed));
  }
  walk(branch, new Set());
}

function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = unwrapExpression(node.argumentExpression);
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : null;
}
