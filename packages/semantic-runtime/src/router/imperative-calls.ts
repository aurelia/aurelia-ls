import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { hasLexicalComponentThis, navigationContext } from './imperative-context.js';
import { imperativeSource } from './imperative-owners.js';
import type { ImperativeNavigationInput, ImperativeOwner, ImperativeReceiver } from './imperative-types.js';
import { readNavigationValue, readString } from './imperative-values.js';

const routerMethods = new Set(['load', 'generatePath', 'isActive', 'createViewportInstructions']);
const contextMethods = new Set(['generateRelativePath', 'generateRootedPath', 'createViewportInstructions']);
const isNavigationMethod = (name: string) => routerMethods.has(name) || contextMethods.has(name);

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;
type ReceiverReader = (expression: ts.Expression) => ImperativeReceiver | null;
interface CallShape {
  readonly operation: string;
  readonly receiver: ImperativeReceiver | null;
  readonly reason: string | null;
  readonly local?: boolean;
  readonly argument?: number;
}

function access(node: ts.Expression): node is Access {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/** A local implementation is a useful negative control. A structural method on
 * a parameter, an untyped JS value or an overload picked for a union is not. */
function localImplementation(
  app: AureliaAppWorldProjectEmission,
  method: Access,
): boolean {
  const types = app.typeSystem.forSourceFile(method.getSourceFile().fileName);
  const object = unwrapExpression(method.expression);
  const receiver = types.readProgramTypeAtLocation(object);
  if (receiver == null || receiver.isUnionOrIntersection() || receiver.flags & ts.TypeFlags.TypeParameter) return false;
  const member = ts.isPropertyAccessExpression(method) ? method.name : method.argumentExpression;
  const declaration = types.readProgramSymbolAtLocation(member)?.valueDeclaration;
  if (declaration == null || declaration.getSourceFile().isDeclarationFile) return false;
  if (ts.isMethodDeclaration(declaration)) return declaration.body != null;
  if (ts.isPropertyAssignment(declaration) || ts.isPropertyDeclaration(declaration)) {
    const value = declaration.initializer;
    return value != null && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  }
  return ts.isMethodSignature(declaration) && ts.isInterfaceDeclaration(declaration.parent)
    && declaration.parent.heritageClauses == null;
}

/** A wrapper is a manual review boundary. Its call arguments cannot be
 * substituted into another invocation without proving receiver and control flow. */
function indirectCall(
  app: AureliaAppWorldProjectEmission,
  callee: ts.Expression,
  read: ReceiverReader,
): CallShape | null {
  const types = app.typeSystem.forSourceFile(callee.getSourceFile().fileName);
  let name = callee.getText();
  let origin: ts.Expression | null = null;
  let argument = 0;
  if (ts.isPropertyAccessExpression(callee) && (callee.name.text === 'call' || callee.name.text === 'apply')) {
    name = callee.name.text;
    argument = 1;
    origin = unwrapExpression(callee.expression);
  } else if (ts.isIdentifier(callee)) {
    const declaration = types.readProgramSymbolAtLocation(callee)?.valueDeclaration;
    if (declaration == null || declaration.getSourceFile() !== callee.getSourceFile()) return null;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer != null) {
      origin = unwrapExpression(declaration.initializer);
      if (ts.isArrowFunction(origin) && !ts.isBlock(origin.body)) {
        const body = unwrapExpression(origin.body);
        origin = ts.isCallExpression(body) ? unwrapExpression(body.expression) : null;
      }
    } else if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)
      && ts.isVariableDeclaration(declaration.parent.parent)) {
      const field = declaration.propertyName ?? declaration.name;
      const receiver = declaration.parent.parent.initializer;
      if (receiver == null || !ts.isIdentifier(field) || !isNavigationMethod(field.text)) return null;
      const service = read(receiver);
      return service == null ? null : {
        operation: name, receiver: service, reason: 'Destructuring a router method loses its receiver. Check this call manually.',
      };
    }
  } else if (ts.isCallExpression(callee)) {
    name = 'bind';
    origin = callee;
  }
  if (origin != null && ts.isCallExpression(origin) && ts.isPropertyAccessExpression(origin.expression)
    && origin.expression.name.text === 'bind') origin = unwrapExpression(origin.expression.expression);
  if (origin == null || !access(origin)) return null;
  const method = ts.isPropertyAccessExpression(origin) ? origin.name.text : readString(app, origin.argumentExpression);
  if (method == null || !isNavigationMethod(method)) return null;
  const receiver = read(origin.expression);
  return receiver == null ? null : {
    operation: name, receiver, argument,
    reason: 'An indirect call to ' + method + ' may rebind the receiver or change arguments. Check the wrapper and its callers.',
  };
}

/** Discover syntactic consumers first, then require independent value provenance.
 * Never use a resolved overload alone to promote a namesake or union. */
export function navigationCall(
  app: AureliaAppWorldProjectEmission,
  call: ts.CallExpression,
  read: ReceiverReader,
  routerScope: boolean,
): CallShape | null {
  const method = unwrapExpression(call.expression);
  if (!access(method)) return indirectCall(app, method, read);
  const operation = ts.isPropertyAccessExpression(method) ? method.name.text : readString(app, method.argumentExpression);
  if (operation != null && !isNavigationMethod(operation)) {
    return operation === 'call' || operation === 'apply' ? indirectCall(app, method, read) : null;
  }
  const receiver = read(method.expression);
  if (operation == null) {
    return receiver == null ? null : {
      operation: ts.isElementAccessExpression(method) ? '[' + method.argumentExpression.getText() + ']' : 'computed',
      receiver, reason: 'The method selected on the router is dynamic. Check the receiver and arguments manually.',
    };
  }
  if (receiver == null) {
    if (!routerScope) return null;
    const local = localImplementation(app, method);
    return {
      operation, receiver, local,
      reason: local ? 'The selected method belongs to a non-router declaration.'
        : 'No unambiguous Aurelia router receiver. Check who supplies this value before migrating the call.',
    };
  }
  const allowed = receiver.receiver === 'IRouteContext' ? contextMethods : routerMethods;
  if (!allowed.has(operation)) return null;
  const invalidThis = ts.isPropertyAccessExpression(method.expression)
    && method.expression.expression.kind === ts.SyntaxKind.ThisKeyword && !hasLexicalComponentThis(method.expression);
  return { operation, receiver, reason: receiver.reason ?? (invalidThis ? 'The callback can replace the receiver of this method.' : null) };
}

export function projectNavigationCall(
  app: AureliaAppWorldProjectEmission,
  call: ts.CallExpression,
  shape: CallShape,
  owner: ImperativeOwner,
  read: ReceiverReader,
): ImperativeNavigationInput {
  const { receiver, operation } = shape;
  const argument = call.arguments[shape.argument ?? 0];
  const anchor = argument ?? call.expression;
  const site = {
    ...owner, kind: 'imperative' as const, operation, source: imperativeSource(anchor), text: anchor.getText(),
    receiver: receiver?.receiver ?? null, routerManifest: receiver?.routerManifest ?? null,
    contract: receiver?.contract, kernelManifest: receiver?.kernelManifest,
  };
  if (shape.reason != null || receiver == null || argument == null) {
    const reason = shape.reason ?? 'No navigation argument was supplied.';
    return {
      ...site, ownership: shape.local ? 'not-ours' : 'gap', context: 'unknown', reason,
      value: { kind: 'unknown', reason },
    };
  }
  const context = navigationContext(app, call, operation, receiver, owner, read);
  const value = readNavigationValue(app, argument);
  if (context.context !== 'root' && owner.ownerIdentity == null && context.reason == null) {
    return {
      ...site, ownership: 'router', context: 'unknown', value,
      reason: 'The routing context for this service cannot be inferred from its caller.',
    };
  }
  return {
    ...site, ...context, ownership: 'router', value,
    reason: context.reason ?? (value.kind === 'unknown' ? value.reason : null),
  };
}
