import ts from 'typescript';

import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  hasModifier, hasStaticModifier, isNestedExecutionBoundary, readPropertyName, unwrapExpression,
} from '../evaluation/ts-syntax.js';
import type { IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { RegistrationAdmissionKind } from '../registration/registration-admission.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isDefaultLibrarySourceFile, normalizeTypeSystemPath } from '../type-system/source-file-path.js';
import { NavigationImports, type NavigationImport } from './imperative-imports.js';
import { imperativeOwner, imperativeOwnerClasses, imperativeSource } from './imperative-owners.js';
import type { ImperativeNavigationInput, ImperativeOwner } from './imperative-types.js';
import { readNavigationValue } from './imperative-values.js';
import { RouteConfigStageKind } from './model.js';
import { routeConfigContextsByComponentDefinition } from './route-topology-index.js';

interface LifecycleGuard {
  readonly declaration: ts.ClassLikeDeclarationBase;
  readonly origin: NavigationImport;
}

/** LifecycleHooks.define registers an ILifecycleHooks key from its own runtime-html.
 * A second runtime, even at the same version, cannot establish this registration. */
function hookRuntime(app: AureliaAppWorldProjectEmission, origin: NavigationImport): string | null {
  if (origin.manifest == null || origin.reason != null) return null;
  const packages = app.preTemplate.framework.packages;
  const facade = packages.find(row => row.name === 'aurelia' && row.manifest === origin.manifest && row.kind === 'value');
  if (facade == null) return canonicalTypeSystemPath(origin.manifest);
  const implementation = packages.find(row => row.importer === (facade.runtimeFile ?? facade.resolvedFile)
    && row.name === '@aurelia/runtime-html' && row.status === 'resolved');
  return implementation?.manifest == null ? null : canonicalTypeSystemPath(implementation.manifest);
}

/**
 * ComponentAgent asks canLoad (not canUnload or loading) for redirect instructions.
 * All supported versions start those instructions at the root, even for nested owners.
 * Count return sites, not current activations or one copy per route-table entry: the
 * inventory expands a routed owner to its placements after collecting all source inputs.
 */
export function collectGuardNavigation(
  _store: KernelStore,
  app: AureliaAppWorldProjectEmission,
  signal?: AbortSignal,
  guarded?: Map<IdentityHandle, Set<ProductHandle>>,
  classes = imperativeOwnerClasses(app),
): readonly ImperativeNavigationInput[] {
  signal?.throwIfAborted();
  const inputs: ImperativeNavigationInput[] = [];
  const contexts = routeConfigContextsByComponentDefinition(app.routeContexts);
  const applied = new Set(app.routes.readRouteConfigs().flatMap(row =>
    row.stage === RouteConfigStageKind.Applied && row.component?.resolvedIdentityHandle != null
      ? [row.component.resolvedIdentityHandle] : []));
  const roots = new Set(app.appWorld.configuration.appRoots.map(row => row.component?.identityHandle));
  const authored = new Set(classes.map(declaration => canonicalTypeSystemPath(declaration.getSourceFile().fileName)));
  const imports = new NavigationImports(app.typeSystem);
  const hooks = new Map<string, LifecycleGuard>();

  for (const declaration of classes) {
    signal?.throwIfAborted();
    if (declaration.name == null || !ts.isSourceFile(declaration.parent) || !ts.canHaveDecorators(declaration)) continue;
    const types = app.typeSystem.forSourceFile(declaration.getSourceFile().fileName);
    const module = types.readModuleKeyForSourceFile(declaration.getSourceFile());
    if (module == null) continue;
    for (const decorator of ts.getDecorators(declaration) ?? []) {
      const expression = ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression;
      const origin = imports.value(expression);
      if (origin?.name === 'lifecycleHooks') hooks.set(module + '\0' + declaration.name.text, { declaration, origin });
    }
  }

  // Match a global hook only to the actual registering root. A local dependency is
  // visible on its own component, not on all descendants of that component.
  const globals = new Map<ts.ClassLikeDeclarationBase, Set<ProductHandle>>();
  if (hooks.size > 0) {
    for (const operation of app.appWorld.diWorld.registrationOperations) {
      if (operation.admission.admissionKind !== RegistrationAdmissionKind.AureliaRegisterArgument
        && operation.admission.admissionKind !== RegistrationAdmissionKind.ContainerRegisterArgument) continue;
      const container = operation.container.productHandle;
      const node = app.appWorld.configuration.evaluationBindings.runtimeValueSourceNodeForProduct(operation.admission.productHandle);
      if (container == null || node == null || !ts.isClassLike(node)) continue;
      const actual = app.typeSystem.forSourceFile(node.getSourceFile().fileName).readProgramNode(node);
      if (actual == null) continue;
      const set = globals.get(actual) ?? new Set();
      set.add(container);
      globals.set(actual, set);
    }
  }

  const inherited = new Set<ts.ClassLikeDeclarationBase>();
  const candidates = classes.map(declaration => {
    signal?.throwIfAborted();
    const owner = imperativeOwner(app, declaration);
    const id = owner.ownerIdentity;
    const placements = id == null ? [] : contexts.get(id)?.filter(ctx => ctx.depth > 0 && ctx.appRoot != null) ?? [];
    if (placements.length > 0 && declaration.heritageClauses != null) {
      const types = app.typeSystem.forSourceFile(declaration.getSourceFile().fileName);
      for (const base of types.readClassPrototypeChain(declaration).slice(1)) inherited.add(base);
    }
    return { declaration, owner, placements };
  });
  for (const { declaration, owner, placements } of candidates) {
    signal?.throwIfAborted();
    const id = owner.ownerIdentity;
    if (placements.length === 0) {
      if ((id != null && roots.has(id)) || inherited.has(declaration)) continue;
      const explicit = declaration.heritageClauses?.some(clause => clause.token === ts.SyntaxKind.ImplementsKeyword
        && clause.types.some(type => imports.type(type)?.name === 'IRouteViewModel'));
      if (explicit || (id != null && applied.has(id))) {
        appendGuard(inputs, app, authored, owner, declaration, false, 'No registered child route placement could be established for this guard.');
      }
      continue;
    }

    // Redirects are navigation sites. Boolean, undecided and opaque guards
    // aren't sites, but they still prevent claiming a completed navigation.
    const markGuarded = (subset?: readonly ProductHandle[]) => {
      if (guarded == null || id == null) return;
      const owners = guarded.get(id) ?? new Set<ProductHandle>();
      for (const context of placements) {
        const root = context.appRoot?.productHandle;
        if (root != null && (subset == null || subset.includes(root))) owners.add(root);
      }
      if (owners.size) guarded.set(id, owners);
    };
    appendGuard(inputs, app, authored, owner, declaration, false, null, markGuarded);
    const definition = app.resourceIndex.lookupByTargetIdentity(id);
    if (hooks.size === 0 || definition?.type !== ResourceDefinitionKind.CustomElement) continue;
    const local = new Set(definition.dependencies.flatMap(dep => {
      if (dep.moduleKey == null || dep.localName == null) return [];
      const hook = hooks.get(dep.moduleKey + '\0' + dep.localName);
      return hook == null ? [] : [hook];
    }));
    for (const hook of hooks.values()) {
      const registrations = globals.get(hook.declaration);
      const admitted = local.has(hook) ? placements : placements.filter(ctx => {
        const container = app.routerOptions.readRouterOptionsForReference(ctx.options)?.container.productHandle;
        return container != null && registrations?.has(container);
      });
      if (!admitted.length) continue;
      const implementation = hookRuntime(app, hook.origin);
      const verified = new Set<ProductHandle>();
      const uncertain = new Set<ProductHandle>();
      for (const context of admitted) {
        const root = app.appWorld.configuration.appRoots.find(row => row.productHandle === context.appRoot?.productHandle);
        if (root == null) continue;
        const providers = app.appWorld.framework?.packagesByRoot.get(root)?.filter(row =>
          row.role === 'compiler' && row.name === '@aurelia/runtime-html');
        const same = implementation != null && providers?.length && providers.every(row =>
          row.manifest != null && canonicalTypeSystemPath(row.manifest) === implementation);
        (same ? verified : uncertain).add(root.productHandle);
      }
      if (verified.size) {
        const all = admitted.length === placements.length && !uncertain.size;
        appendGuard(inputs, app, authored, owner, hook.declaration, true, null, markGuarded, all ? undefined : [...verified]);
      }
      if (uncertain.size) {
        appendGuard(inputs, app, authored, owner, hook.declaration, true,
          hook.origin.reason ?? 'Cannot verify that the lifecycle hook and the app share a runtime-html instance.',
          markGuarded, [...uncertain]);
      }
    }
  }
  return inputs;
}

function instanceGuardName(member: ts.ClassElement): boolean {
  if (member.name == null || hasStaticModifier(member) || hasModifier(member, ts.SyntaxKind.DeclareKeyword)) return false;
  const name = ts.isComputedPropertyName(member.name) && ts.isStringLiteralLike(member.name.expression)
    ? member.name.expression.text : readPropertyName(member.name);
  return name === 'canLoad';
}

/** A write to the instance supersedes the prototype, even a derived prototype method.
 * Only an unconditional direct assignment supplies a callable implementation. */
function constructorGuard(node: ts.ConstructorDeclaration): ts.BinaryExpression | null {
  let write: ts.BinaryExpression | null = null;
  const visit = (child: ts.Node): void => {
    if (isNestedExecutionBoundary(child)) return;
    if (ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const lhs = unwrapExpression(child.left);
      if ((ts.isPropertyAccessExpression(lhs) || ts.isElementAccessExpression(lhs))
        && lhs.expression.kind === ts.SyntaxKind.ThisKeyword
        && (ts.isPropertyAccessExpression(lhs) ? lhs.name.text === 'canLoad'
          : ts.isStringLiteralLike(lhs.argumentExpression) && lhs.argumentExpression.text === 'canLoad')) {
        write = child;
      }
    }
    ts.forEachChild(child, visit);
  };
  if (node.body != null) visit(node.body);
  return write;
}

function instanceGuard(type: ts.ClassLikeDeclarationBase): ts.PropertyDeclaration | ts.BinaryExpression | null {
  const constructor = type.members.find((member): member is ts.ConstructorDeclaration =>
    ts.isConstructorDeclaration(member) && member.body != null);
  const assignment = constructor == null ? null : constructorGuard(constructor);
  return assignment ?? type.members.find((member): member is ts.PropertyDeclaration =>
    ts.isPropertyDeclaration(member) && instanceGuardName(member)) ?? null;
}

function appendGuard(
  inputs: ImperativeNavigationInput[],
  app: AureliaAppWorldProjectEmission,
  authored: ReadonlySet<string>,
  owner: ImperativeOwner,
  declaration: ts.ClassLikeDeclarationBase,
  lifecycle: boolean,
  gap: string | null,
  markGuarded?: (subset?: readonly ProductHandle[]) => void,
  guardRoots?: readonly ProductHandle[],
): void {
  const ancestry = app.typeSystem.forSourceFile(declaration.getSourceFile().fileName).readClassPrototypeChain(declaration);
  const chain = ancestry.filter(type => authored.has(canonicalTypeSystemPath(type.getSourceFile().fileName)));
  // A base from a package can declare a guard even when its implementation
  // is outside this review. Read only the contract; never inventory that body.
  if (ancestry.length !== chain.length && ancestry.some(type => !chain.includes(type)
    && type.members.some(member => instanceGuardName(member) && (!lifecycle || ts.isMethodDeclaration(member))))) {
    markGuarded?.(guardRoots);
  }
  const members = chain.flatMap(type => type.members.filter(instanceGuardName));
  const prototype = members.find(member => !ts.isPropertyDeclaration(member)
    && (!ts.isMethodDeclaration(member) || member.body != null));
  // LifecycleHooksDefinition enumerates prototype property names. ComponentAgent
  // instead tests 'canLoad' in the view model instance, including arrow fields.
  if (lifecycle && prototype == null) return;
  const field = chain.map(instanceGuard).find(row => row != null);
  const member = field ?? prototype;
  if (member == null) return;
  markGuarded?.(guardRoots);
  const file = member.getSourceFile();
  const initializer = field == null ? null : ts.isBinaryExpression(field)
    ? ts.isExpressionStatement(field.parent) && ts.isBlock(field.parent.parent)
      && ts.isConstructorDeclaration(field.parent.parent.parent) ? unwrapExpression(field.right) : null
    : field.initializer == null ? null : unwrapExpression(field.initializer);
  const fn = ts.isMethodDeclaration(member) ? member
    : initializer != null && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) ? initializer : null;

  function record(node: ts.Node, expression: ts.Expression | null, limitation: string | null): void {
    const value = expression == null ? { kind: 'unknown' as const, reason: limitation! } : readNavigationValue(app, expression);
    inputs.push({
      ...owner, guardRoots,
      source: imperativeSource(node), text: node.getText(file), kind: 'guard', operation: 'canLoad',
      ownership: gap != null || limitation != null ? 'gap' : 'router',
      reason: gap ?? limitation ?? (value.kind === 'unknown' ? value.reason : null),
      receiver: 'guard', context: 'root', value, routerManifest: null,
    });
  }

  if (fn?.body == null || fn.asteriskToken != null || (ts.canHaveDecorators(member) && ts.getDecorators(member)?.length)) {
    record(ts.isBinaryExpression(member) ? member.left : member.name ?? member, null,
      'The callable implementing this guard is not statically established.');
    return;
  }
  const types = app.typeSystem.forSourceFile(file.fileName);
  forEachGuardResult(types, fn.body, redirect);
  function redirect(current: ts.Expression, expression: ts.Expression): void {
    if (ts.isBinaryExpression(current)
      && (current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        || current.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      && isDecision(types.readProgramTypeAtLocation(current.left))) {
      if ((current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && current.left.kind === ts.SyntaxKind.FalseKeyword)
        || (current.operatorToken.kind === ts.SyntaxKind.BarBarToken && current.left.kind === ts.SyntaxKind.TrueKeyword)) return;
      return forEachGuardResult(types, current.right, redirect);
    }
    if (current.kind === ts.SyntaxKind.NullKeyword || current.kind === ts.SyntaxKind.TrueKeyword
      || current.kind === ts.SyntaxKind.FalseKeyword || ts.isVoidExpression(current)) return;
    const type = types.readProgramTypeAtLocation(current);
    if (type != null && isDecision(types.checker.getAwaitedType(type))) return;
    record(expression, current, null);
  }
}

/** Preserve the authored expression for redirects while sharing the reachable
 * result branches with canUnload. A boolean is not a redirect but can veto. */
export function forEachGuardResult(
  types: TypeSystemProject,
  body: ts.ConciseBody,
  read: (current: ts.Expression, expression: ts.Expression) => void,
): void {
  function result(expression: ts.Expression): void {
    const current = unwrapExpression(expression);
    if (ts.isAwaitExpression(current)) return result(current.expression);
    if (ts.isConditionalExpression(current)) {
      if (current.condition.kind !== ts.SyntaxKind.FalseKeyword) result(current.whenTrue);
      if (current.condition.kind !== ts.SyntaxKind.TrueKeyword) result(current.whenFalse);
      return;
    }
    if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)
      && current.expression.name.text === 'resolve' && current.arguments.length === 1) {
      const receiver = current.expression.expression;
      const declaration = ts.isIdentifier(receiver) && receiver.text === 'Promise'
        ? types.readProgramSymbolAtLocation(receiver)?.valueDeclaration : null;
      if (declaration != null && isDefaultLibrarySourceFile(normalizeTypeSystemPath(declaration.getSourceFile().fileName))) {
        return result(current.arguments[0]!);
      }
    }
    read(current, expression);
  }

  function visit(node: ts.Node): void {
    if (isNestedExecutionBoundary(node)) return;
    if (ts.isIfStatement(node)) {
      const test = unwrapExpression(node.expression);
      if (test.kind !== ts.SyntaxKind.FalseKeyword) visit(node.thenStatement);
      if (node.elseStatement != null && test.kind !== ts.SyntaxKind.TrueKeyword) visit(node.elseStatement);
      return;
    }
    if (ts.isReturnStatement(node)) {
      if (node.expression != null) result(node.expression);
      return;
    }
    if (ts.isBlock(node)) {
      for (const statement of node.statements) {
        visit(statement);
        if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break;
      }
      return;
    }
    ts.forEachChild(node, visit);
  }
  if (ts.isBlock(body)) visit(body);
  else result(body);
}

function isDecision(type: ts.Type | null | undefined): boolean {
  if (type == null) return false;
  if (type.isUnion()) return type.types.every(isDecision);
  return (type.flags & (ts.TypeFlags.BooleanLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0;
}
