import ts from 'typescript';

import { readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';

export type ParameterAccess = ts.PropertyAccessExpression | ts.ElementAccessExpression;
type Consumption = { node: ParameterAccess | ts.BindingElement; receiver: ts.Expression; key: ts.Expression };

export function parameterMethod(call: ts.CallExpression): ParameterAccess | null {
  const access = unwrapExpression(call.expression);
  if (ts.isPropertyAccessExpression(access)) return access.name.text === 'getRouteParameters' ? access : null;
  if (ts.isElementAccessExpression(access) && ts.isStringLiteralLike(access.argumentExpression)
    && access.argumentExpression.text === 'getRouteParameters') return access;
  return null;
}

export function parameterKeyToken(access: ParameterAccess): ts.Expression {
  return ts.isPropertyAccessExpression(access) ? access.name : unwrapExpression(access.argumentExpression);
}

function nameForUse(expression: ts.Expression): string | null {
  const node = unwrapExpression(expression);
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) return node.name.text;
  if (ts.isElementAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword
    && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return null;
}

/** Cheap syntax-only index. Follow just possible result bindings in this script, not all member
 * accesses. Identically named fields and shadows need a later declaration/receiver check. */
export function parameterCandidates(
  file: ts.SourceFile,
  accept: (node: ts.CallExpression | ParameterAccess | ts.BindingElement, key: ts.Expression, receiver?: ts.Expression) => void,
  onCall?: (node: ts.CallExpression) => void,
  onStorage?: (field: ts.PropertyDeclaration) => void,
  onClass?: (node: ts.ClassLikeDeclarationBase) => void,
) {
  const names = new Set<string>();
  const aliases = new Map<string, string[]>();
  const sites: Consumption[] = [];
  const fields: ts.PropertyDeclaration[] = [];
  function visit(node: ts.Node): void {
    if (onClass && ts.isClassLike(node)) onClass(node);
    if (ts.isCallExpression(node)) {
      onCall?.(node);
      const method = parameterMethod(node);
      if (method) accept(node, parameterKeyToken(method));
    }
    if ((ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) && node.initializer
      && !ts.isObjectBindingPattern(node.name) && !ts.isArrayBindingPattern(node.name)) {
      const name = ts.isPrivateIdentifier(node.name) ? node.name.text : readPropertyName(node.name);
      if (onStorage && ts.isPropertyDeclaration(node)) fields.push(node);
      const value = unwrapExpression(node.initializer);
      if (name && ts.isCallExpression(value) && parameterMethod(value)) names.add(name);
      else if (name) {
        const original = nameForUse(value);
        if (original) {
          const targets = aliases.get(original);
          if (targets) targets.push(name);
          else aliases.set(original, [name]);
        }
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      sites.push({ node, receiver: node.expression, key: parameterKeyToken(node) });
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      // The token names the input property, not the local variable (which can have a default).
      for (const binding of node.name.elements) {
        const key = binding.propertyName ?? binding.name;
        if (!binding.dotDotDotToken && (ts.isIdentifier(key) || ts.isStringLiteralLike(key))) {
          sites.push({ node: binding, receiver: node.initializer, key });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  // Set iteration includes newly discovered aliases and terminates on repeated names.
  for (const name of names) for (const alias of aliases.get(name) ?? []) names.add(alias);
  for (const field of fields) {
    if (names.has(readPropertyName(field.name) ?? '')) onStorage?.(field);
  }
  for (const site of sites) {
    const receiver = unwrapExpression(site.receiver);
    const key = site.key;
    if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) continue;
    if (ts.isCallExpression(receiver) ? parameterMethod(receiver) != null : names.has(nameForUse(receiver) ?? '')) {
      accept(site.node, key, receiver);
    }
  }
}
