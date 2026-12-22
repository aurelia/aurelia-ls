import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import type { AureliaAppWorldPreTemplateEmission } from '../configuration/app-world-project-pass.js';
import { authoredPropertyNameNode, authoredPropertyNameSpan, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { IdentityHandle } from '../kernel/handles.js';
import { localKeyPart, sourceNodeOrdinalLocalKey } from '../kernel/local-key.js';
import { sourceSpanAddressForSite } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import { resourceTargetClassLikeNode } from '../resources/resource-observation-primitives.js';
import { isDefaultLibrarySourceFile, normalizeTypeSystemPath } from '../type-system/source-file-path.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { routerProviderProblem } from './imperative.js';
import { imperativeSources } from './imperative-owners.js';
import { NavigationConstantReader, readString } from './imperative-values.js';
import { receiverSymbol, visitReceiverWrites } from './imperative-writes.js';
import { computedHookOverride, hookImplementation } from './lifecycle-hook.js';
import {
  RouteableComponentKind, RouteConfigKind, RouterIssueKind, RouterIssueModel, RouterIssuePhase,
  RouterIssueRelatedInformation, type RouteConfigContextModel, type RouteConfigModel, type RouterOptionsModel,
} from './model.js';
import { routerLifecycleHooks, type RouterLifecycleHook } from './route-view-model-hook.js';
import { routerIssueProductRecords } from './router-issue-publication.js';

export type RouteLifecycleInputs = Pick<AureliaAppWorldPreTemplateEmission, 'resources' | 'typeSystem' | 'evaluation' | 'appWorld'>;

interface Placement {
  readonly context: RouteConfigContextModel;
  readonly routeConfig: RouteConfigModel;
  readonly options: RouterOptionsModel | null;
}

interface Candidate {
  readonly owner: IdentityHandle;
  readonly hook: RouterLifecycleHook;
  readonly type: string;
  readonly token: ts.Node;
  readonly mounts: Set<RouteConfigModel>;
}

/** Require a concrete non-callable value, not just a declaration,
 * assertion or inferred type. Never invoke a getter or an app factory. */
function dataKind(types: TypeSystemProject, expression: ts.Expression): string | null {
  const node = unwrapExpression(expression);
  if (node.flags & (ts.NodeFlags.ThisNodeHasError | ts.NodeFlags.ThisNodeOrAnySubNodesHasError)) return null;
  if (ts.isArrayLiteralExpression(node)) return 'array';
  if (ts.isObjectLiteralExpression(node)) return 'object';
  if (node.kind === ts.SyntaxKind.NullKeyword) return 'null';
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return 'boolean';
  if (ts.isTemplateExpression(node)) return 'string';
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text;
    if (name === 'String' || name === 'Number' || name === 'Boolean') {
      const declaration = types.readProgramSymbolAtLocation(node.expression)?.valueDeclaration;
      if (declaration && isDefaultLibrarySourceFile(normalizeTypeSystemPath(declaration.getSourceFile().fileName))) {
        return name.toLowerCase();
      }
    }
    return null;
  }
  const value = new NavigationConstantReader(types).primitive(node, 0);
  return value == null ? null : typeof value;
}

/** An app root, an unmounted @route declaration or just implementing
 * IRouteViewModel doesn't establish a ComponentAgent receiver. */
function routedInstances(placements: readonly Placement[]) {
  const mounted = new Map<IdentityHandle, Placement[]>();
  const knownTables = new Set<IdentityHandle>();
  // Materialization emits each parent before its children. A getRouteConfig
  // hook can replace those children, even when the decorator listed them.
  for (const placement of placements) {
    const { context, routeConfig: route, options } = placement;
    if (!context.appRoot || !options?.activeProfile || options.registrationProblem) continue;
    if (context.parent && (!context.parent.identityHandle || !knownTables.has(context.parent.identityHandle))) continue;
    const component = route.component;
    const id = component?.resolvedIdentityHandle;
    if (!id || !component || route.routeKind === RouteConfigKind.Open || route.openFields.includes('component')) continue;
    // A name alone is not the instance. A partial definition in the
    // parent's dependencies can win even over a known global registration.
    if (component.componentKind !== RouteableComponentKind.ClassReference
      && component.componentKind !== RouteableComponentKind.ResourceDefinition) continue;
    if (!route.openFields.includes('children')) knownTables.add(context.identityHandle);
    if (!context.parent) continue;
    const list = mounted.get(id) ?? [];
    list.push(placement);
    mounted.set(id, list);
  }
  return mounted;
}

// Passing the instance to a helper can also install a callback invisibly to
// direct member analysis. Do not promise that arbitrary code left it alone.
function openInstance(type: ts.ClassLikeDeclarationBase): boolean {
  function forwardsInstance(node: ts.Node): boolean | undefined {
    if (ts.isClassLike(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) return;
    if ((ts.isCallExpression(node) || ts.isNewExpression(node))
      && node.arguments?.some(arg => unwrapExpression(arg).kind === ts.SyntaxKind.ThisKeyword)) return true;
    return ts.forEachChild(node, forwardsInstance);
  }
  return type.members.some(member => forwardsInstance(member));
}

function instanceMember(
  app: RouteLifecycleInputs, chain: readonly ts.ClassLikeDeclarationBase[], hook: RouterLifecycleHook,
) {
  const selected = hookImplementation(chain, hook);
  if (!selected || selected.fn || (!ts.isBinaryExpression(selected.member) && !ts.isPropertyDeclaration(selected.member))) return;
  if (computedHookOverride(chain, hook, node => readString(app, node))) return;
  // A parameter property can initialize an own slot over an inherited field.
  if (chain.some(type => type.members.some(member => ts.isConstructorDeclaration(member)
    && member.parameters.some(p => ts.isParameterPropertyDeclaration(p, member)
      && ts.isIdentifier(p.name) && p.name.text === hook)))) return;

  const types = app.typeSystem.forSourceFile(selected.member.getSourceFile().fileName);
  const site = types.readProgramNode(selected.member);
  if (!site) return;
  if (ts.isBinaryExpression(site) && (!ts.isExpressionStatement(site.parent) || !ts.isBlock(site.parent.parent)
    || !ts.isConstructorDeclaration(site.parent.parent.parent))) return;
  const value = ts.isBinaryExpression(site) ? site.right : site.initializer;
  const type = value && dataKind(types, value);
  if (!type) return;
  // A constructor assignment needs an actual instance slot. Don't infer
  // one through an accessor or a missing declaration in unfinished TS.
  const slot = ts.isPropertyDeclaration(site) ? site : receiverSymbol(app, types, unwrapExpression(site.left))?.valueDeclaration;
  if (!slot || (!ts.isPropertyDeclaration(slot) && !ts.isBinaryExpression(slot))
    || (ts.canHaveDecorators(slot) && ts.getDecorators(slot)?.length)) return;
  const declaration = app.typeSystem.forSourceFile(slot.getSourceFile().fileName).readProgramNode(slot);
  if (!declaration) return;
  const name = authoredPropertyNameNode(site);
  return { declaration, type, token: ts.isComputedPropertyName(name) ? name.expression : name };
}

/** ComponentAgent checks for a property on a routed instance, then calls
 * it. Group by authored member so multiple paths or inheriting components
 * don't multiply warnings. */
export function routeLifecycleIssues(
  store: KernelStoreReadView, project: ProjectBootFrame, app: RouteLifecycleInputs, placements: readonly Placement[],
) {
  const mounted = routedInstances(placements);
  if (!mounted.size) return [];

  // Provider checks walk the registration graph. Only a potential collision
  // needs that proof, once per registration even for multiple paths or hooks.
  const providers = new Map<RouterOptionsModel, boolean>();
  function confirmedMounts(routes: readonly Placement[]) {
    const mounts: RouteConfigModel[] = [];
    for (const { options, routeConfig } of routes) {
      if (!options) continue;
      if (!providers.has(options)) providers.set(options, !routerProviderProblem(app, options));
      if (providers.get(options)) mounts.push(routeConfig);
    }
    return mounts;
  }

  const candidates = new Map<ts.Node, Candidate>();
  const declarations = new Map<ts.Declaration, Set<Candidate>>();
  for (const source of app.resources.sources) {
    for (const header of source.emission.definitions) {
      if (header.resourceKind !== ResourceDefinitionKind.CustomElement || !header.targetReference?.identityHandle) continue;
      const owner = header.targetReference.identityHandle;
      const routes = mounted.get(owner);
      if (!routes) continue;
      const target = resourceTargetClassLikeNode(source.observations[header.observationIndex]?.definition?.target ?? null);
      if (!target) continue;
      const types = app.typeSystem.forSourceFile(target.getSourceFile().fileName);
      const component = types.readProgramDeclaration(target);
      if (!component || !ts.isClassLike(component)) continue;
      const chain = types.readClassPrototypeChain(component);
      let mounts: RouteConfigModel[] | undefined;
      for (const hook of routerLifecycleHooks) {
        const field = instanceMember(app, chain, hook);
        if (!field) continue;
        if (!mounts) {
          if (chain.some(openInstance)) break;
          mounts = confirmedMounts(routes);
          if (!mounts.length) break;
        }
        const { declaration, token, type } = field;
        const candidate = candidates.get(token) ?? { owner, hook, type, token, mounts: new Set<RouteConfigModel>() };
        for (const mount of mounts) candidate.mounts.add(mount);
        candidates.set(token, candidate);
        const uses = declarations.get(declaration) ?? new Set<Candidate>();
        uses.add(candidate);
        declarations.set(declaration, uses);
      }
    }
  }
  if (!candidates.size) return [];

  // A later function assignment (including a computed key or Object.assign)
  // can make a field callable. Keep the common case of updating string
  // data in loading(), but withhold the finding for an unproved write.
  const scripts = new Set(imperativeSources({ project, typeSystem: app.typeSystem, evaluation: app.evaluation }));
  visitReceiverWrites(app, scripts, (declaration, target) => {
    const uses = declarations.get(declaration);
    if (!uses) return;
    const write = target?.parent;
    const type = write && ts.isBinaryExpression(write) && write.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? dataKind(app.typeSystem.forSourceFile(write.getSourceFile().fileName), write.right) : null;
    for (const field of uses) if (type !== field.type) candidates.delete(field.token);
  });
  return [...candidates.values()].flatMap(({ owner, hook, type, token, mounts }, index) => {
    const file = token.getSourceFile();
    const source = project.sourceOwnership.admissionForHostPath(file.fileName);
    const span = authoredPropertyNameSpan(file, token);
    if (!source || !scripts.has(file) || !span || span.end <= span.start) return [];
    const local = sourceNodeOrdinalLocalKey({
      prefix: `router-lifecycle-hook:${project.projectKey}:${localKeyPart(source.path)}`,
      sourceFile: file, node: token, index,
    });
    const address = sourceSpanAddressForSite(store, local, { ...span, sourceFileAddressHandle: source.addressHandle });
    const related = [...mounts].map(route => new RouterIssueRelatedInformation(
      `Route '${route.paths.join(' | ')}' uses ${route.component?.localName ?? 'this component'}.`, route.sourceAddressHandle,
    ));
    const [first] = mounts;
    if (!first) return [];
    const component = [...mounts].every(route => route.component?.resolvedIdentityHandle === owner)
      ? first.component?.localName ?? null : null;
    const value = type === 'null' ? 'null' : (type === 'array' || type === 'object' ? 'an ' : 'a ') + type;
    const message = `The router calls '${hook}' as a lifecycle hook on ${component ?? 'the routed component'}, but the field holds ${value}. Rename the field or make it a method.`;
    const issue = new RouterIssueModel(
      store.handles.product(local), store.handles.identity(local), RouterIssuePhase.ComponentLifecycle,
      RouterIssueKind.NonCallableRouteHook, message, 'warning', null,
      mounts.size === 1 ? first.toReference() : null, null, hook, 'function', type, component, null, null, null, address.handle, related,
    );
    const records = routerIssueProductRecords(store, {
      local, issue, ownerHandle: owner, sourceAddressHandle: address.handle,
      localName: hook, evidenceSummary: message,
    });
    return [{ issue, records: [...address.records, ...records] }];
  });
}
