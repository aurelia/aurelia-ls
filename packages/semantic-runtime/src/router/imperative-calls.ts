import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { hasModifier, unwrapExpression } from '../evaluation/ts-syntax.js';
import { navigationContext } from './imperative-context.js';
import { completeCall, imperativeNavigationToken, isNavigationMethod } from './imperative-selection.js';
import { declaredInstructionOverloads, readImperativeCallContract } from './imperative-contract-observations.js';
import { imperativeSource } from './imperative-owners.js';
import type { ImperativeNavigationInput, ImperativeOwner, ImperativeReceiver } from './imperative-types.js';
import { readDispatchValue, readNavigationValue, readString } from './imperative-values.js';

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
  let name: string;
  let origin: ts.Expression | null = null;
  let argument = 0;
  if (ts.isPropertyAccessExpression(callee) && (callee.name.text === 'call' || callee.name.text === 'apply')) {
    name = callee.name.text;
    argument = 1;
    origin = unwrapExpression(callee.expression);
  } else if (ts.isIdentifier(callee) || (ts.isPropertyAccessExpression(callee)
    && callee.expression.kind === ts.SyntaxKind.ThisKeyword)) {
    const local = ts.isIdentifier(callee) ? callee : callee.name;
    name = local.text;
    const declaration = types.readProgramSymbolAtLocation(local)?.valueDeclaration;
    if (declaration == null || declaration.getSourceFile() !== callee.getSourceFile()) return null;
    if ((ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)) && declaration.initializer != null) {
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
  } else return null;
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
    if (operation === 'call' || operation === 'apply' || method.expression.kind === ts.SyntaxKind.ThisKeyword) {
      return indirectCall(app, method, read);
    }
    return null;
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
  if (!isNavigationMethod(operation, receiver.receiver)) return null;
  return { operation, receiver, reason: receiver.reason };
}

/**
 * A method value passed to unknown code carries neither a fixed instruction
 * nor the original this binding. Its reference is a boundary, not a call. A
 * local alias invoked in the same source is handled at the call above.
 */
export function navigationEscape(
  method: Access,
  read: ReceiverReader,
): Omit<ImperativeNavigationInput, keyof ImperativeOwner> | null {
  const operation = ts.isPropertyAccessExpression(method) ? method.name.text
    : ts.isStringLiteralLike(method.argumentExpression) ? method.argumentExpression.text : null;
  if (operation == null || !isNavigationMethod(operation)) return null;
  let use: ts.Expression = method;
  while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent)
    || ts.isAsExpression(use.parent) || ts.isSatisfiesExpression(use.parent)) use = use.parent;
  if (ts.isPropertyAccessExpression(use.parent) && use.parent.name.text === 'bind'
    && ts.isCallExpression(use.parent.parent)) use = use.parent.parent;
  const parent = use.parent;
  if (!(ts.isCallExpression(parent) && parent.expression !== use || ts.isReturnStatement(parent)
    || ts.isArrowFunction(parent) || ts.isPropertyAssignment(parent) || ts.isArrayLiteralExpression(parent)
    || ts.isExportAssignment(parent) || (ts.isVariableDeclaration(parent) && ts.isVariableDeclarationList(parent.parent)
      && hasModifier(parent.parent.parent, ts.SyntaxKind.ExportKeyword)))) return null;
  const receiver = read(method.expression);
  if (receiver == null || !isNavigationMethod(operation, receiver.receiver)) return null;
  const reason = 'A router method is passed on as a value. Check the eventual receiver, context and arguments.';
  return {
    source: imperativeSource(use), text: use.getText(), operation, kind: 'imperative',
    ownership: 'gap', context: 'unknown', receiver: receiver.receiver, routerManifest: receiver.routerManifest,
    reason, value: { kind: 'unknown', reason },
  };
}

export function bindNavigationCall(
  app: AureliaAppWorldProjectEmission,
  call: ts.CallExpression,
  shape: CallShape,
  owner: ImperativeOwner,
  read: ReceiverReader,
) {
  const argument = call.arguments[shape.argument ?? 0];
  const context = shape.reason != null || shape.receiver == null || argument == null ? null
    : navigationContext(app, call, shape.operation, shape.receiver, owner, read);
  const contract = context == null ? undefined : readImperativeCallContract(call, shape.operation);
  if (contract?.kind !== 'load' || shape.receiver == null || !context) return { argument, context, contract };
  // Keep the destination open, even when the context of a plan or history
  // request is established. Use the same receiver and service checks as load.
  const scoped = navigationContext(app, call, shape.operation, shape.receiver, owner, read, true);
  return {
    argument,
    context: {
      ...context, needsHydratedContext: scoped.needsHydratedContext, serviceMembers: scoped.serviceMembers,
      kernelManifest: scoped.kernelManifest ?? shape.receiver.kernelManifest,
    },
    contract: { ...contract, context: scoped.context },
  };
}

export function projectNavigationCall(
  app: AureliaAppWorldProjectEmission,
  call: ts.CallExpression,
  shape: CallShape,
  owner: ImperativeOwner,
  { argument, context, contract }: ReturnType<typeof bindNavigationCall>,
): ImperativeNavigationInput {
  const { receiver, operation } = shape;
  const anchor = argument ?? call.expression;
  const source = imperativeSource(anchor);
  const token = context == null ? null : imperativeNavigationToken(call);
  const site = {
    ...owner, kind: 'imperative' as const, operation, source, text: anchor.getText(),
    ...(token && { selection: { filePath: source.filePath, ...token } }),
    receiver: receiver?.receiver ?? null, routerManifest: receiver?.routerManifest ?? null,
    contract: receiver?.contract, kernelManifest: receiver?.kernelManifest,
    callContract: contract?.kind === 'tree' && receiver != null
      ? { ...contract, declaredOverloads: declaredInstructionOverloads(app.typeSystem, call, receiver) }
      : contract,
  };
  if (context == null || argument == null) {
    const reason = shape.reason ?? 'No navigation argument was supplied.';
    return {
      ...site, ownership: shape.local ? 'not-ours' : 'gap', context: 'unknown', reason,
      value: { kind: 'unknown', reason },
    };
  }
  const complete = completeCall(call);
  const value = complete ? readDispatchValue(app, argument, operation) : readNavigationValue(app, argument);
  if (context.context !== 'root' && owner.ownerIdentity == null && context.reason == null) {
    return {
      ...site, ownership: 'router', context: 'unknown', explicitContext: context.explicitContext, value,
      reason: 'The routing context for this service cannot be inferred from its caller.',
    };
  }
  return {
    ...site, ...context, ownership: 'router', value,
    ...(complete && value.kind === 'unknown' && context.context !== 'unknown'
      && context.reason == null && !owner.receiverOverride && { dynamicTargetOnly: true }),
    serviceMembers: context.serviceMembers == null ? receiver?.serviceMembers
      : [...context.serviceMembers, ...receiver?.serviceMembers ?? []],
    reason: owner.receiverOverride
      ? 'An inherited command can use an overridden service. Verify the receiver and context on this owner.'
      : context.reason ?? (value.kind === 'unknown' ? value.reason : null),
  };
}
