import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  DiClassDependencyPositionState, DiClassDependencyProjectView, DiClassDependencySlotState,
} from '../di/class-dependency-plan.js';
import { readAureliaResolverWrapperCall } from '../di/resolver-wrapper-recognition.js';
import { DefaultStaticEvaluationGuardrails } from '../evaluation/policy.js';
import { isAssignmentOperator, unwrapExpression } from '../evaluation/ts-syntax.js';
import { FrameworkServiceRootBasis } from '../framework/service-root.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { frameworkDeclarationSourceSpec, typeMatchesFrameworkDeclarationSource } from '../type-system/framework-declaration-source.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { NavigationImports, type NavigationImport } from './imperative-imports.js';
import { imperativeSources } from './imperative-owners.js';
import { hasLexicalComponentThis } from './imperative-context.js';
import type { ImperativeReceiver } from './imperative-types.js';

type ServiceReceiver = ImperativeReceiver
  | (Omit<ImperativeReceiver, 'receiver'> & { readonly receiver: 'IRouterEvents' });

const receiverKeys = new Map<string, ImperativeReceiver['receiver']>([
  ['IRouter', 'IRouter'], ['Router', 'IRouter'], ['IContextRouter', 'IContextRouter'],
  ['IRouteContext', 'IRouteContext'], ['RouteContext', 'IRouteContext'],
]);

const declarations = [...receiverKeys].map(([name, receiver]) => ({
  receiver, spec: frameworkDeclarationSourceSpec(new Set([name]), ['@aurelia/router'], ['/aurelia/packages/router/']),
}));

function open(receiver: ServiceReceiver | null, reason: string): ServiceReceiver | null {
  return receiver == null ? null : { ...receiver, reason: receiver.reason ?? reason };
}

/** A DI key can be resolved while an instance is activated. A method, callback or
 * static field is not itself proof that an ambient container is active. Used for
 * barrel aliases not classified by the direct-import DI call scanner. */
function inActivation(expression: ts.Expression): boolean {
  const owner = ts.findAncestor(expression, node => ts.isFunctionLike(node) || ts.isClassElement(node));
  return owner != null && (ts.isConstructorDeclaration(owner)
    || (ts.isPropertyDeclaration(owner) && !(ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Static)));
}

function contract(key: ServiceReceiver | null): ServiceReceiver | null {
  if (key == null) return null;
  return key.receiver === 'IRouter' ? { ...key, contract: true }
    : open(key, 'The receiver is typed, but the caller supplies its routing context.');
}

function symbolAt(types: TypeSystemProject, expression: ts.Expression): ts.Symbol | null {
  // In load(target, { context }) the ordinary symbol names the property of the options bag.
  // Follow the value binding instead, through the same initializer, write and service checks as a longhand.
  if (ts.isIdentifier(expression) && ts.isShorthandPropertyAssignment(expression.parent)) {
    const property = types.readProgramNode(expression.parent);
    return property ? types.checker.getShorthandAssignmentValueSymbol(property) ?? null : null;
  }
  return types.readProgramSymbolAtLocation(ts.isPropertyAccessExpression(expression) ? expression.name
    : ts.isElementAccessExpression(expression) ? expression.argumentExpression : expression);
}

/** One source scan, not one whole-class scan per listener. Recognize only one
 * unconditional constructor assignment; never promote an overwritten field. */
function receiverWrites(
  app: AureliaAppWorldProjectEmission, sources: ReadonlySet<ts.SourceFile>, signal?: AbortSignal,
): Map<ts.Declaration, ts.Expression[]> {
  const writes = new Map<ts.Declaration, ts.Expression[]>();
  for (const source of sources) {
    signal?.throwIfAborted();
    const types = app.typeSystem.forSourceFile(source.fileName);
    const record = (input: ts.Expression): void => {
      const target = unwrapExpression(input);
      if (ts.isObjectLiteralExpression(target)) {
        for (const field of target.properties) {
          if (ts.isPropertyAssignment(field)) record(field.initializer);
          if (ts.isShorthandPropertyAssignment(field)) record(field.name);
          if (ts.isSpreadAssignment(field)) record(field.expression);
        }
      } else if (ts.isArrayLiteralExpression(target)) {
        for (const element of target.elements) record(element);
      } else {
        for (const declaration of symbolAt(types, target)?.declarations ?? []) {
          const values = writes.get(declaration) ?? [];
          values.push(target);
          writes.set(declaration, values);
        }
      }
    };
    const visit = (node: ts.Node): void => {
      const target = ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind) ? node.left
        : ts.isDeleteExpression(node) ? node.expression
        : (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
          ? node.operand : null;
      if (target != null) record(target);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return writes;
}

function constructorAssignment(write: ts.Expression): ts.Expression | null {
  if ((!ts.isPropertyAccessExpression(write) && !ts.isElementAccessExpression(write))
    || write.expression.kind !== ts.SyntaxKind.ThisKeyword) return null;
  const assignment = write.parent;
  if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken
    || !ts.isExpressionStatement(assignment.parent) || !ts.isBlock(assignment.parent.parent)
    || !ts.isConstructorDeclaration(assignment.parent.parent.parent)) return null;
  return assignment.right;
}

/** Inspect the admitted Program, including callback bodies the static evaluator
 * never invoked. Keep the receiver's service evidence separate from placement,
 * registration and the router version used to interpret the call. */
export function createImperativeReceiverReader(
  app: AureliaAppWorldProjectEmission, signal?: AbortSignal, sources?: readonly ts.SourceFile[],
): (receiver: ts.Expression) => ImperativeReceiver | null {
  const read = createRouterServiceReader(app, signal, sources);
  return receiver => {
    const result = read(receiver);
    return result?.receiver === 'IRouterEvents' ? null : result;
  };
}

/** Only the recovery observer needs the separate event service. Its
 * subscribe() method must never be treated as a navigation operation. */
export function createRouterServiceReader(
  app: AureliaAppWorldProjectEmission,
  signal?: AbortSignal,
  sources = imperativeSources(app),
): (receiver: ts.Expression) => ServiceReceiver | null {
  const admittedSources = new Set(sources);
  const imports = new NavigationImports(app.typeSystem, admittedSources);
  const roots = app.preTemplate.serviceRoots.sourceApiRoots;
  const dependencies = new Map<TypeSystemProject, DiClassDependencyProjectView>();
  const cache = new WeakMap<ts.Expression, ServiceReceiver | null>();
  const lazy = new WeakSet<ServiceReceiver>();
  const reading = new Set<ts.Declaration>();
  let writes: ReturnType<typeof receiverWrites> | undefined;
  const types = (node: ts.Node) => app.typeSystem.forSourceFile(node.getSourceFile().fileName);
  const sourcePath = (node: ts.Node) => app.project.sourceOwnership.admissionForHostPath(node.getSourceFile().fileName)?.path;

  function fromKey(key: NavigationImport | null): ServiceReceiver | null {
    if (!key) return null;
    const receiver = key.name === 'IRouterEvents' ? key.name : receiverKeys.get(key.name);
    return receiver == null ? null : { receiver, routerManifest: key.manifest, reason: key.reason };
  }

  function resolved(key: ServiceReceiver, callee: NavigationImport): ServiceReceiver {
    if (callee.reason != null) return open(key, callee.reason)!;
    if (callee.kernelManifest == null) return key;
    const result = { ...key, kernelManifest: callee.kernelManifest };
    if (lazy.has(key)) lazy.add(result);
    return result;
  }

  function lookup(keyExpression: ts.Expression): ServiceReceiver | null {
    const key = fromKey(imports.value(keyExpression));
    if (key != null) return key;
    if (!ts.isCallExpression(keyExpression) || keyExpression.arguments.length !== 1) return null;
    const wrapped = fromKey(imports.value(keyExpression.arguments[0]!));
    if (wrapped == null) return null;
    const wrapper = imports.value(keyExpression.expression);
    if (wrapper?.name === 'lazy' && wrapper.reason == null) {
      lazy.add(wrapped);
      return wrapped;
    }
    const resolver = readAureliaResolverWrapperCall(types(keyExpression), keyExpression);
    return resolver == null ? null : open(wrapped, 'A resolver wrapper does not establish a direct router instance.');
  }

  function callReceiver(call: ts.CallExpression): ServiceReceiver | null {
    if (call.arguments.length === 0) {
      const factory = read(call.expression);
      if (factory == null || !lazy.has(factory)) return null;
      return { ...factory, deferred: inActivation(call) ? undefined : true };
    }
    if (call.arguments.length !== 1) return null;
    const key = lookup(call.arguments[0]!);
    if (key == null) return null;
    const callee = imports.value(call.expression);
    const source = sourcePath(call);
    if (callee?.name === 'resolve') {
      if (callee.reason != null) return open(key, callee.reason);
      const site = source == null ? null : roots.resolveCallSite(source, call.getSourceFile(), call);
      const active = site == null ? inActivation(call) : site.activeContainerExpectation === 'provided-by-container-activation';
      return active ? resolved(key, callee) : open(key, 'The ambient container for resolve() depends on when this code runs.');
    }
    if (source != null && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'get') {
      const site = roots.containerApiCallSite(source, call.getSourceFile(), call);
      if (site == null) return null;
      const container = roots.containerRootIdentityForExpression(source, call.getSourceFile(), site.receiverExpression);
      const origin = container?.basis === FrameworkServiceRootBasis.DiActivationBacked
        ? roots.resolveCallSites.find(row => row.sourcePath === container.sourcePath
          && row.start === container.evidenceStart && row.end === container.evidenceEnd) : null;
      const task = container?.basis === FrameworkServiceRootBasis.AppTaskDeclaredKey
        ? roots.appTaskCallbackRoots.find(row => row.sourcePath === container.sourcePath
          && row.parameterStart === container.start && row.parameterEnd === container.end) : null;
      const token = origin?.keyExpression ?? task?.keyExpression;
      const supplied = token && imports.value(token);
      const factory = origin && imports.value(origin.sourceNode.expression);
      if (supplied?.name !== 'IContainer' || supplied.reason || !supplied.kernelManifest
        || (!task && (factory?.name !== 'resolve' || factory.reason || !factory.kernelManifest
          || canonicalTypeSystemPath(factory.kernelManifest) !== canonicalTypeSystemPath(supplied.kernelManifest)))) {
        return open(key, 'Cannot establish that this container consults the active app router.');
      }
      // The service-root product identifies where the container came from.
      // It doesn't guarantee the same value when get() actually runs. Use
      // this file's checker for writes, not the aggregate Program's node.
      const owner = unwrapExpression(call.expression.expression);
      const symbol = symbolAt(types(owner), owner);
      if (symbol?.declarations?.some(declaration =>
        (writes ??= receiverWrites(app, admittedSources, signal)).has(declaration))) {
        return open(key, 'The container supplying the router can be reassigned.');
      }
      const result = resolved(key, supplied);
      if (!ts.isPropertyAccessExpression(owner)) return result;
      if (!hasLexicalComponentThis(owner)) return open(result, 'The callback can replace the receiver of this container lookup.');
      // A constructor/field lookup captures its result before host inputs
      // bind. A method reads the current field, not just its initializer.
      return inActivation(call) || ts.isPrivateIdentifier(owner.name) ? result : viaMember(result, owner.name.text);
    }
    return null;
  }

  function parameterReceiver(parameter: ts.ParameterDeclaration): ServiceReceiver | null {
    const declared = annotation(parameter);
    const parent = parameter.parent;
    if (ts.isConstructorDeclaration(parent)) {
      const owner = types(parameter);
      let view = dependencies.get(owner);
      if (view == null) {
        // Read static inject and decorator positions through Aurelia's dependency
        // planner. A private fork keeps candidate evaluation off the live graph.
        view = new DiClassDependencyProjectView(app.evaluation.forkSession(), owner);
        dependencies.set(owner, view);
      }
      const plan = view.readForDeclaration(parent.parent);
      if (plan != null && plan.positionState !== DiClassDependencyPositionState.Exact) {
        return open(declared, 'The constructor injection positions are not statically established.');
      }
      const slot = plan?.slots[parent.parameters.indexOf(parameter)];
      if (slot?.state === DiClassDependencySlotState.Present) {
        const expression = slot.sourceExpression;
        return (expression == null ? null : lookup(expression))
          ?? open(declared, 'The effective constructor dependency does not establish this router key.');
      }
    }
    if (roots.appTaskCallbackRoots.length > 0) {
      // AppTask roots were captured in the aggregate Program, not the file's configured checker.
      const symbol = app.typeSystem.readProgramSymbolAtLocation(parameter.name);
      const task = roots.appTaskCallbackRoots.find(row => row.symbol === symbol);
      if (task != null) return lookup(task.keyExpression);
    }
    if (parameter.initializer != null) {
      const result = read(parameter.initializer);
      return ts.isConstructorDeclaration(parent) ? result : open(result ?? declared, 'The caller can override this default parameter.');
    }
    return contract(declared);
  }

  function annotation(node: ts.ParameterDeclaration | ts.PropertyDeclaration | ts.VariableDeclaration): ServiceReceiver | null {
    const type = node.type ?? ts.getJSDocType(node);
    return type == null ? null : fromKey(imports.type(type));
  }

  function viaMember(result: ServiceReceiver | null, name: string | null): ServiceReceiver | null {
    if (!result || !name || result.serviceMembers?.includes(name)) return result;
    const tracked = { ...result, serviceMembers: [...result.serviceMembers ?? [], name] };
    if (lazy.has(result)) lazy.add(tracked);
    return tracked;
  }

  function declarationReceiver(declaration: ts.Declaration): ServiceReceiver | null {
    if (reading.has(declaration) || reading.size >= DefaultStaticEvaluationGuardrails.maxExpressionDepth) return null;
    reading.add(declaration);
    try { return declarationValue(declaration); }
    finally { reading.delete(declaration); }
  }

  function declarationValue(declaration: ts.Declaration): ServiceReceiver | null {
    const file = declaration.getSourceFile();
    if (!admittedSources.has(file)) return null;
    if (ts.isVariableDeclaration(declaration)) {
      if (declaration.initializer == null) return null;
      const value = read(declaration.initializer);
      return ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const)
        ? value : open(value, 'This local router alias is mutable.');
    }
    if (ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent)) {
      const variable = declaration.parent.parent;
      if (!ts.isVariableDeclaration(variable) || !ts.isVariableDeclarationList(variable.parent)
        || !(variable.parent.flags & ts.NodeFlags.Const) || declaration.initializer != null
        || variable.initializer?.kind !== ts.SyntaxKind.ThisKeyword) return null;
      const key = declaration.propertyName ?? declaration.name;
      if (!ts.isIdentifier(key)) return null;
      const owner = types(variable);
      const type = owner.readProgramTypeAtLocation(variable.initializer);
      const member = type == null ? null : checkerPropertySymbol(owner.checker, type, key.text);
      const result = member?.valueDeclaration == null ? null : viaMember(declarationReceiver(member.valueDeclaration), key.text);
      return hasLexicalComponentThis(variable.initializer) ? result
        : open(result, 'The callback can replace the receiver of this destructured service.');
    }
    if (!ts.isParameter(declaration) && !ts.isPropertyDeclaration(declaration)
      && !ts.isPropertyAccessExpression(declaration) && !ts.isBinaryExpression(declaration)) return null;
    const assigned = (writes ??= receiverWrites(app, admittedSources, signal)).get(declaration) ?? [];
    const result = ts.isParameter(declaration) ? parameterReceiver(declaration)
      : ts.isPropertyDeclaration(declaration) && declaration.initializer != null ? read(declaration.initializer)
        : null;
    if (assigned.length > 0) {
      const initializer = constructorAssignment(assigned[0]!);
      const written = initializer == null ? null : read(initializer);
      return assigned.length === 1 && result == null && !ts.isParameter(declaration) ? written
        : open(result ?? written, 'The router receiver can be reassigned.');
    }
    if (ts.isPropertyDeclaration(declaration) && declaration.initializer == null) {
      return open(annotation(declaration), 'An uninitialized field type does not establish how the router is supplied.');
    }
    return result;
  }

  function evidence(node: ts.Expression): ServiceReceiver | null {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
      return read(node.expression);
    }
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const actual = read(node.expression);
      const hint = fromKey(imports.type(node.type));
      return actual != null && actual.receiver === hint?.receiver ? actual
        : open(hint ?? actual, 'A type assertion is not evidence that the object is an Aurelia router.');
    }
    if (ts.isConditionalExpression(node)) {
      return open(read(node.whenTrue) ?? read(node.whenFalse), 'The receiver depends on a runtime branch.');
    }
    if (ts.isCallExpression(node)) return callReceiver(node);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const property = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
      if (property === 'root' || property === 'parent') {
        const base = read(node.expression);
        if (base?.receiver === 'IRouteContext') {
          return property === 'parent' && base.context != null
            ? open(base, 'Multiple routing levels must be checked at the actual placement.')
            : { ...base, context: property };
        }
      }
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return null;
    const symbol = symbolAt(types(node), node);
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (declaration == null) return null;
    const result = declarationReceiver(declaration);
    if (!ts.isIdentifier(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword && !hasLexicalComponentThis(node)) {
      return open(result, 'The callback can replace the receiver of this method.');
    }
    if (!ts.isIdentifier(node) && node.expression.kind !== ts.SyntaxKind.ThisKeyword) {
      return open(result, 'The service belongs to another object, not necessarily this placement.');
    }
    if (ts.isPropertyAccessExpression(node) && !ts.isPrivateIdentifier(node.name)) return viaMember(result, node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      return viaMember(result, node.argumentExpression.text);
    }
    return result;
  }

  function read(node: ts.Expression): ServiceReceiver | null {
    if (cache.has(node)) return cache.get(node)!;
    cache.set(node, null);
    let result = evidence(node);
    // Nominal declaration ancestry can keep unsupported wrappers and calls
    // visible for review, but it never proves what the expression returned.
    if (result == null) {
      const owner = types(node);
      const type = owner.readProgramTypeAtLocation(node);
      if (type == null) return null;
      for (const { receiver, spec } of declarations) {
        if (typeMatchesFrameworkDeclarationSource(type, owner.checker, new Map(), spec)) {
          result = { receiver, routerManifest: null, reason: 'Router type found, but the supplied instance is not established.' };
          break;
        }
      }
    }
    cache.set(node, result);
    return result;
  }

  return receiver => {
    const result = read(receiver);
    return result != null && lazy.has(result)
      ? open(result, 'This lazy dependency must be resolved before use.') : result;
  };
}
