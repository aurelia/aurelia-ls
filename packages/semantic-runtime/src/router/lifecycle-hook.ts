import ts from 'typescript';

import { hasModifier, hasStaticModifier, isNestedExecutionBoundary, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { RouterLifecycleHook } from './route-view-model-hook.js';

export type HookName = 'loading' | 'canLoad';

export function instanceHookName(member: ts.ClassElement, hook: RouterLifecycleHook): boolean {
  if (member.name == null || hasStaticModifier(member) || hasModifier(member, ts.SyntaxKind.DeclareKeyword)) return false;
  const name = ts.isComputedPropertyName(member.name) && ts.isStringLiteralLike(member.name.expression)
    ? member.name.expression.text : readPropertyName(member.name);
  return name === hook;
}

/** A nonliteral computed member can displace an otherwise known hook. */
export function computedHookOverride(
  chain: readonly ts.ClassLikeDeclarationBase[], hook: RouterLifecycleHook, readKey: (key: ts.Expression) => string | null,
): boolean {
  return chain.some(type => type.members.some(candidate => {
    if (!candidate.name || !ts.isComputedPropertyName(candidate.name)
      || ts.isStringLiteralLike(candidate.name.expression) || hasStaticModifier(candidate)) return false;
    const key = readKey(candidate.name.expression);
    return key == null || key === hook;
  }));
}

/** A write to the instance supersedes the prototype, even a derived prototype method.
 * Only an unconditional direct assignment supplies a callable implementation. */
function constructorHook(node: ts.ConstructorDeclaration, hook: RouterLifecycleHook): ts.BinaryExpression | null {
  let write: ts.BinaryExpression | null = null;
  const visit = (child: ts.Node): void => {
    if (isNestedExecutionBoundary(child)) return;
    if (ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const lhs = unwrapExpression(child.left);
      if ((ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs))
        && lhs.expression.kind === ts.SyntaxKind.ThisKeyword
        && (ts.isPropertyAccessExpression(lhs) ? lhs.name.text === hook
          : ts.isStringLiteralLike(lhs.argumentExpression) && lhs.argumentExpression.text === hook)) {
        write = child;
      }
    }
    ts.forEachChild(child, visit);
  };
  if (node.body != null) visit(node.body);
  return write;
}

function instanceHook(type: ts.ClassLikeDeclarationBase, hook: RouterLifecycleHook): ts.PropertyDeclaration | ts.BinaryExpression | null {
  const constructor = type.members.find((member): member is ts.ConstructorDeclaration =>
    ts.isConstructorDeclaration(member) && member.body != null);
  const assignment = constructor == null ? null : constructorHook(constructor, hook);
  return assignment ?? type.members.findLast((member): member is ts.PropertyDeclaration =>
    ts.isPropertyDeclaration(member) && instanceHookName(member, hook)) ?? null;
}

export function hookImplementation(chain: readonly ts.ClassLikeDeclarationBase[], hook: RouterLifecycleHook, lifecycle = false) {
  // JavaScript permits repeated definitions. Dispatch takes the last definition *within*
  // a class, and consults a base prototype only if the derived class has no such member.
  const prototype = chain.map(type => type.members.findLast(member => instanceHookName(member, hook)
    && !ts.isPropertyDeclaration(member) && (!ts.isMethodDeclaration(member) || member.body != null)))
    .find(member => member != null);
  // LifecycleHooksDefinition enumerates prototype property names. ComponentAgent
  // instead tests the hook in the view model instance, including arrow fields.
  if (lifecycle && prototype == null) return;
  const field = chain.map(type => instanceHook(type, hook)).find(row => row != null);
  const member = field ?? prototype;
  if (member == null) return;
  const initializer = field == null ? null : ts.isBinaryExpression(field)
    ? ts.isExpressionStatement(field.parent) && ts.isBlock(field.parent.parent)
      && ts.isConstructorDeclaration(field.parent.parent.parent) ? unwrapExpression(field.right) : null
    : field.initializer == null ? null : unwrapExpression(field.initializer);
  const fn = ts.isMethodDeclaration(member) ? member
    : initializer != null && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) ? initializer : null;

  return { member, fn };
}
