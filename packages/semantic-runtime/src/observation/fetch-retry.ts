import ts from 'typescript';

import { readEffectiveObjectProperty, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { TypeSystemProject } from '../type-system/project.js';

// Unlike options read from a plain property, a hook is often a method.
// Only inspect its own direct return, never the body of a nested callback.
function returnedBy(object: ts.ObjectLiteralExpression, key: string) {
  for (let i = object.properties.length - 1; i >= 0; --i) {
    const member = object.properties[i]!;
    if (ts.isSpreadAssignment(member) || ts.isComputedPropertyName(member.name)) return null;
    if (readPropertyName(member.name) !== key) continue;
    const fn = ts.isPropertyAssignment(member) ? unwrapExpression(member.initializer) : member;
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) || !fn.body) return null;
    if (!ts.isBlock(fn.body)) return { fn, result: unwrapExpression(fn.body) };
    const statements = fn.body.statements;
    const last = statements.at(-1);
    if (!last || !ts.isReturnStatement(last) || !last.expression
      || statements.slice(0, -1).some(s => !ts.isVariableStatement(s) && !ts.isExpressionStatement(s))) return null;
    return { fn, result: unwrapExpression(last.expression) };
  }
  return null;
}

function replacesRequest(input: ts.Expression, owner: TypeSystemProject): boolean {
  const interceptor = unwrapExpression(input);
  if (!ts.isObjectLiteralExpression(interceptor)) return false;
  const hook = returnedBy(interceptor, 'request');
  if (!hook) return false;
  function isGlobal(expr: ts.Expression, name: string): boolean {
    if (!ts.isIdentifier(expr) || expr.text !== name) return false;
    const value = owner.readProgramSymbolAtLocation(expr)?.valueDeclaration;
    return value != null && owner.program.isSourceFileDefaultLibrary(value.getSourceFile());
  }
  let value = hook.result;
  if (ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)
    && value.expression.name.text === 'resolve' && isGlobal(value.expression.expression, 'Promise')
    && value.arguments.length === 1) value = unwrapExpression(value.arguments[0]!);
  if (ts.isNewExpression(value)) return !!value.arguments?.length && isGlobal(value.expression, 'Request');
  if (!ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression)
    || value.expression.name.text !== 'clone' || value.arguments.length !== 0) return false;
  const receiver = unwrapExpression(value.expression.expression);
  const parameter = hook.fn.parameters[0];
  if (!parameter || !ts.isIdentifier(receiver)
    || owner.readProgramSymbolAtLocation(receiver)?.valueDeclaration !== parameter) return false;
  const method = owner.readProgramResolvedSignature(value)?.getDeclaration();
  return !!method && ts.isMethodSignature(method) && ts.isInterfaceDeclaration(method.parent)
    && method.parent.name.text === 'Request' && owner.program.isSourceFileDefaultLibrary(method.getSourceFile());
}

/** Follow only the same HttpClientConfiguration, across a fluent chain or
 * adjacent statements. A different receiver, branch or reassignment breaks
 * the proof. A replacement in beforeRetry alone never resets the allowance. */
export function hasRequestReplacement(
  retry: ts.CallExpression,
  configuration: ts.ClassDeclaration | ts.InterfaceDeclaration,
  owner: TypeSystemProject,
): boolean {
  const options = retry.arguments[0] && unwrapExpression(retry.arguments[0]);
  if (options && ts.isObjectLiteralExpression(options)) {
    const max = readEffectiveObjectProperty(options, 'maxRetries');
    const limit = max && owner.readProgramTypeAtLocation(max);
    if (limit?.isNumberLiteral() && limit.value <= 0) return false;
    if (returnedBy(options, 'doRetry')?.result.kind === ts.SyntaxKind.FalseKeyword) return false;
  }

  function chain(input: ts.Expression) {
    let receiver = unwrapExpression(input);
    let replaced = false;
    while (ts.isCallExpression(receiver)) {
      const target = receiver.expression;
      if ((!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target))
        || ts.isOptionalChain(receiver)) return null;
      const method = owner.readProgramResolvedSignature(receiver)?.getDeclaration();
      if (!method || method.parent !== configuration || !(ts.isMethodDeclaration(method) || ts.isMethodSignature(method))
        || !ts.isIdentifier(method.name)) return null;
      if (method.name.text === 'withRetry' && receiver !== retry) return null;
      if (method.name.text === 'withInterceptor' && receiver.arguments.length === 1) {
        replaced ||= replacesRequest(receiver.arguments[0]!, owner);
      }
      receiver = unwrapExpression(target.expression);
    }
    return { receiver, replaced };
  }
  const current = chain(retry);
  if (!current) return false;
  if (current.replaced) return true;
  const statement = retry.parent;
  if (!ts.isIdentifier(current.receiver) || !(ts.isExpressionStatement(statement) || ts.isReturnStatement(statement))
    || !ts.isBlock(statement.parent)) return false;
  const symbol = owner.readProgramSymbolAtLocation(current.receiver);
  if (!symbol) return false;
  const statements = statement.parent.statements;
  for (let i = statements.indexOf(statement) - 1; i >= 0; --i) {
    const previous = statements[i]!;
    if (!ts.isExpressionStatement(previous) || !ts.isCallExpression(previous.expression)) return false;
    const prior = chain(previous.expression);
    if (!prior || !ts.isIdentifier(prior.receiver) || owner.readProgramSymbolAtLocation(prior.receiver) !== symbol) return false;
    if (prior.replaced) return true;
  }
  return false;
}
