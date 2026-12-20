import {
  CallMemberExpression, Identifier, type AccessKeyedExpression, type CallFunctionExpression, type ExpressionAstNode,
} from '../expression/ast.js';
import { unwrapExpressionAstNodeParens, visitExpressionAstNodes } from '../expression/parse-result-inspection.js';

/** Parentheses survive in the source AST, but not in the runtime CallFunction callee. */
export function keyedCallee(call: CallFunctionExpression): AccessKeyedExpression | null {
  const access = unwrapExpressionAstNodeParens(call.func);
  return access.$kind === 'AccessKeyed' ? access : null;
}

/** A call-role AccessKeyed can also belong to a constructor or tag. Only CallFunction gains a receiver. */
export function keyedCalls(expression: ExpressionAstNode): Map<AccessKeyedExpression, CallFunctionExpression> {
  const calls = new Map<AccessKeyedExpression, CallFunctionExpression>();
  visitExpressionAstNodes(expression, node => {
    if (node.$kind !== 'CallFunction') return;
    const access = keyedCallee(node);
    if (access) calls.set(access, node);
  });
  return calls;
}

/** Reuse the named-member policies only after resolving a key. This transient call view never replaces the
 * parse, occurrence, or ordinary keyed read. Its invocation handoff joins on the keyed access span. */
export function keyedMethodView(
  call: CallFunctionExpression,
  access: AccessKeyedExpression,
  name: string,
): CallMemberExpression {
  return new CallMemberExpression(
    // A strict keyed call on a null receiver needs both the access and the call guards.
    access.span, access.object, new Identifier(access.key.span, name), call.args, access.optional && call.optional, call.optional,
  );
}

export function literalKeyedMethod(call: CallFunctionExpression): CallMemberExpression | null {
  const access = keyedCallee(call);
  if (!access || access.accessGlobal) return null;
  const key = unwrapExpressionAstNodeParens(access.key);
  return key.$kind === 'PrimitiveLiteral' && typeof key.value === 'string'
    ? keyedMethodView(call, access, key.value) : null;
}
