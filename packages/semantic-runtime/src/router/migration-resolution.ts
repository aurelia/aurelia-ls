import type { SemanticRouterMigrationDestination as Destination } from '../api/router-migration.js';
import type { AddressHandle, IdentityHandle } from '../kernel/handles.js';
import {
  RouteableComponentKind, RouteConfigKind, ViewportAgentCandidateResolutionKind, ViewportFieldStateKind,
  ViewportRequestModel, resolvedRouteableComponentName, type RouteConfigModel, type RouteParameterValueModel,
} from './model.js';
import { routerInterpretation } from './interpretation.js';
import { EagerRouteComponentKind, isLazyRoute, unresolvedRouteId } from './route-eager-path-generation.js';
import { migrateRedirectPath } from './route-redirect-migration.js';
import { joinRoutePath, type MigrationContexts, type Placement } from './migration-context.js';

/** A recognizer-selected local endpoint, before nesting flattens the
 * visible address. Only parameter inspection retains this evidence. */
export interface NavigationEndpoint {
  readonly scope: Placement;
  readonly config: RouteConfigModel;
  readonly placement: Placement | null;
  readonly pattern: string;
  readonly configurable: IdentityHandle | null;
  readonly id: string | null;
  readonly parameters: Readonly<Record<string, string>>;
  /** RouteNode.create drops residue but not unfulfilled optional keys. */
  readonly ownUndefined: readonly string[];
}

export interface Match {
  readonly endpoints?: readonly NavigationEndpoint[];
  readonly kind: 'match';
  readonly scope: Placement;
  readonly selected: Placement;
  readonly config: RouteConfigModel;
  /** A config can have several declaration spans (path, id, type). Use
   * its mount and the containing placement to compare independent worlds. */
  readonly mount: string | null;
  readonly declaration: AddressHandle | null;
  readonly destination: Destination;
  /** Generated or matched local path, not necessarily the rendered href. */
  readonly path: string;
  readonly legacyPath: string;
  readonly query: string;
  readonly guarded?: boolean;
  readonly implicit?: string;
  readonly redirected?: boolean;
  /** An encoded parameter crossed a parent recognizer before final dispatch. */
  readonly encodedResidue?: boolean;
}

export function joinedEndpoints(parent: Match, child: Match) {
  return parent.endpoints && child.endpoints ? { endpoints: [...parent.endpoints, ...child.endpoints] } : {};
}

export interface Miss {
  readonly kind: 'unknown' | 'no-path' | 'no-id' | 'ambiguous' | 'parameters' | 'invalid' | 'page-fallback' | 'redirect-error' | 'viewport' | 'decoding';
  readonly page?: boolean;
  readonly failureCode?: string;
  readonly reason: string;
}
export type Attempt = Match | Miss;

export function open(reason: string): Miss {
  return { kind: 'unknown', reason };
}

/** LegacyUrlSyntax.writePath leaves the whole spelling intact if one
 * fixed segment contains punctuation. Otherwise escape only grammar tokens. */
export function legacyPath(pattern: string, path: string): string {
  const punctuation = /[+()@!=,&'~;]/u;
  if (pattern.split('/').some(part => !/^[:*]/u.test(part) && punctuation.test(part))) return path;
  return path.replace(/[+()@!=,&'~;]/gu, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

function hasWrittenId(route: RouteConfigModel): boolean {
  return route.idOrigin === 'mount-id' || route.idOrigin === 'component-id';
}

export function previewId(config: RouteConfigModel): string | null {
  return hasWrittenId(config) ? config.id : config.paths[0] ?? null;
}

function sourceForMatch(route: RouteConfigModel, match: Destination['match'], pattern: string, preview: boolean) {
  if (match === 'component') return route.component?.sourceAddressHandle ?? null;
  if (match === 'id') {
    return preview && route.idOrigin === 'component-path'
      ? route.pathSourceAddressHandles[0] ?? null : route.idSourceAddressHandle;
  }
  return route.pathSourceAddressHandles[route.paths.indexOf(pattern)] ?? route.sourceAddressHandle;
}

/** Resolve in one placement, against the existing config, endpoint and viewport
 * products. No additional application, checker, DI registration or parser execution. */
export class NavigationResolver {
  readonly entryReads = new Map<Placement, Map<string, Match | 'no-path' | null>>();
  private readonly children = new Map<Placement, Map<RouteConfigModel, Placement[]>>();
  private readonly agentViewports = new Map<IdentityHandle, Set<IdentityHandle | null>>();

  constructor(readonly index: MigrationContexts, readonly purpose: 'migration' | 'inspection' = 'migration') {
    for (const agent of index.app.routeRuntimeTopology.readViewportAgents()) {
      const ids = this.agentViewports.get(agent.identityHandle) ?? new Set<IdentityHandle | null>();
      ids.add(agent.viewport.identityHandle);
      this.agentViewports.set(agent.identityHandle, ids);
    }
    // Index final placements, not paths or names. A config can have several
    // receiving hosts, or no known host, under the same exact parent.
    for (const placement of index.placements.values()) {
      const { parent, owner } = placement;
      if (!parent) continue;
      const table = this.children.get(parent) ?? new Map<RouteConfigModel, Placement[]>();
      const placements = table.get(owner) ?? [];
      placements.push(placement);
      table.set(owner, placements);
      this.children.set(parent, table);
    }
  }

  private readonly tableProblems = new Map<Placement, Miss | null>();

  /** String registration is part of constructing the containing route
   * table, even when the requested navigation ends at its parent. A class
   * visible to a template does not by itself register a string at the root. */
  private registration(scope: Placement): Miss | null {
    if (this.tableProblems.has(scope)) return this.tableProblems.get(scope)!;
    const problem = (scope.parent && this.registration(scope.parent)) ?? this.checkRegistration(scope);
    this.tableProblems.set(scope, problem);
    return problem;
  }

  private checkRegistration(scope: Placement): Miss | null {
    const { app } = this.index;
    for (const route of scope.children) {
      const component = route.component;
      if (component?.componentKind !== RouteableComponentKind.CustomElementName) continue;
      const name = component.localName;
      const container = app.appWorld.diWorld.containers.find(row => row.productHandle === scope.options.container.productHandle);
      const registered = name && container?.root.find('custom-element', name).resourceSlot?.resourceProductHandle;
      if (!registered || registered !== component.resolvedProductHandle) {
        return open(`Cannot confirm the string component “${name ?? ''}” in ${scope.label} at the router root. Check its definition and registration (AUR3552), not just template dependencies.`);
      }
    }
    return null;
  }

  guarded(match: Match): boolean {
    const identity = match.config.component?.resolvedIdentityHandle;
    const root = match.scope.options.appRoot.productHandle;
    return match.guarded === true || (identity != null && root != null &&
      this.index.guardOwners.get(identity)?.has(root) === true);
  }

  private select(
    scope: Placement, config: RouteConfigModel, match: Destination['match'], pattern: string,
    path: string, parameters: Readonly<Record<string, string>>, viewport: string | null, preview: boolean,
    query = '', configurable: IdentityHandle | null = null, recognized?: readonly RouteParameterValueModel[],
  ): Attempt {
    if (isLazyRoute(config)) return open('The route is lazy. Recheck after module discovery and after a cold start.');
    if (config.routeKind === RouteConfigKind.Redirect) return open('A redirect must be followed in its owning route table.');
    const component = config.component?.localName;
    const name = resolvedRouteableComponentName(config.component);
    if (!name || !component || config.openFields.some(field =>
      field === 'component' || field === 'viewport' || field === 'path' || field === 'id')) {
      return open('The destination, route hook or viewport request is not closed.');
    }
    const selected = this.index.app.routeRuntimeTopology.resolveViewportAgentCandidates(
      scope.context.identityHandle, new ViewportRequestModel(viewport ?? config.viewport ?? 'default', name));
    if (selected.resolutionKind !== ViewportAgentCandidateResolutionKind.Sole) {
      if (viewport && viewport !== 'default' && scope.viewports.length
        && scope.viewports.every(view => view.name != null && view.name !== viewport)) {
        return { kind: 'viewport', failureCode: 'AUR3174', reason: `No viewport “${viewport}” can receive ${component} in ${scope.label} (AUR3174).` };
      }
      return open('An available viewport cannot be selected uniquely. Verify the shown layout and viewport constraints.');
    }
    const actual = scope.viewports.find(row => row.identityHandle === selected.candidate?.viewport.identityHandle);
    if (actual?.name == null) return open('The receiving viewport name is dynamic.');
    const declaration = sourceForMatch(config, match, pattern, preview);
    const placement = this.index.placement(scope);
    const anchor = this.index.source(config.sourceAddressHandle);
    const mount = placement && anchor ? JSON.stringify([placement.key, anchor]) : null;
    const pick: Match = {
      kind: 'match', scope, selected: scope, config, mount, declaration, path, legacyPath: legacyPath(pattern, path), query,
      destination: { component, id: preview ? previewId(config) : config.id, match, parameters,
        viewport: actual.name, declaration: this.index.source(declaration) },
    };
    const child = this.child(pick);
    const problem = this.registration(scope) ?? (child && this.registration(child));
    if (problem || this.purpose !== 'inspection') return problem ?? pick;
    const ownUndefined = recognized?.filter(p => !p.isResidue && !p.isFulfilled).map(p => p.name) ?? [];
    return { ...pick, endpoints: [{ scope, config, placement: child, pattern, configurable,
      id: pick.destination.id, parameters, ownUndefined }] };
  }

  /** A default viewport supplies '' even when no default attribute was
   * written. An empty id can then select a non-empty path. Follow one
   * ordinary, closed request at a time; don't assume an explicit default
   * string, multiple outlets or eager registration use this same dispatch. */
  finish(pick: Attempt, preview: boolean, depth = 0): Attempt {
    if (pick.kind !== 'match') return pick;
    const child = this.child({ ...pick, scope: pick.selected });
    const [viewport] = child?.viewports ?? [];
    if (!child || !viewport || child.viewports.length !== 1 || !child.closed || viewport.name !== 'default'
      || viewport.fieldStates.some(field => field.field === 'default' && field.stateKind !== ViewportFieldStateKind.Defaulted)
      || child.options.useEagerLoading || !child.children.some(route => route.id === '')) return pick;
    if (depth > 16 || child.children.some(route => route.paths.includes(''))) {
      return open('The default child can match both an empty id and an empty path. Check the full navigation.');
    }
    const implicit = this.identity(child, '', {}, null, preview, false, false);
    if (implicit.kind !== 'match' || implicit.query || implicit.destination.viewport !== 'default') {
      return open('Check the empty route id selected by the default viewport and any child parameters.');
    }
    return this.finish({
      ...implicit, ...joinedEndpoints(pick, implicit), scope: pick.scope, implicit: pick.implicit ?? pick.destination.component,
      path: joinRoutePath(pick.path, implicit.path), legacyPath: joinRoutePath(pick.legacyPath, implicit.legacyPath),
      guarded: this.guarded(pick) || this.guarded(implicit),
    }, preview, depth + 1);
  }

  implicitChild(match: Match): boolean {
    const child = this.child({ ...match, scope: match.selected });
    if (match.config.openFields.includes('children')) return true;
    if (child == null) return match.config.childRoutes.length !== 0;
    return !child.closed || child.viewports.some(view => view.defaultComponent != null
      || view.fieldStates.some(field => field.field === 'default' && (field.stateKind === ViewportFieldStateKind.Open
        || field.stateKind === ViewportFieldStateKind.Referential)))
      || child.children.some(config => config.paths.includes('') || config.id === '' || unresolvedRouteId(config));
  }

  child(match: Match): Placement | null {
    const candidates = this.children.get(match.scope)?.get(match.config);
    if (!candidates) return null;
    const matches = candidates.filter(item => {
      const host = item.context.hostingViewportAgentCandidate;
      if (!host) return true;
      const ids = host.identityHandle == null ? null : this.agentViewports.get(host.identityHandle);
      return match.scope.viewports.some(view => ids?.has(view.identityHandle) && view.name === match.destination.viewport);
    });
    return matches.length === 1 ? matches[0]! : null;
  }

  /** RC tries the first local id. The proposal searches the first identity
   * upward, resolving written ids before derived ids in each individual table. */
  identity(
    start: Placement,
    token: string | IdentityHandle,
    params: Readonly<Record<string, string>>,
    viewport: string | null,
    preview: boolean,
    component = false,
    ancestors = preview,
  ): Attempt {
    for (let scope: Placement | null = start; scope != null; scope = ancestors ? scope.parent : null) {
      if (!scope.closed) return open('An open or conflicting route table can change identity lookup.');
      if (!component && scope.children.some(unresolvedRouteId)) {
        return open(`A lazy component in ${scope.label} could change the winner for id “${token}”. Compare a fresh call before and after discovery, and rebind existing links.`);
      }
      const matches = scope.children.filter(child => component
        ? child.component?.resolvedIdentityHandle === token
        : (preview ? previewId(child) : child.id) === token);
      if (matches.length === 0) {
        if (component && scope.children.some(isLazyRoute)) return open('A lazy route could supply this component after discovery.');
        continue;
      }
      const written = matches.filter(hasWrittenId);
      const candidates = preview && !component && written.length > 0 ? written : matches;
      if (preview && !component && written.length > 1 && !written.every(route =>
        route.idOrigin === 'component-id' && route.component?.resolvedIdentityHandle != null
        && route.component.resolvedIdentityHandle === written[0]?.component?.resolvedIdentityHandle)) {
        return { kind: 'ambiguous', failureCode: 'AUR3406', reason: `Several written route ids "${token}" compete in ${scope.label} (AUR3406).` };
      }
      if (!component && preview && written.length === 0 && candidates.length > 1) {
        return open('More than one implicit id is applicable; verify the mount order.');
      }
      if (component && matches.length > 1) return open('This component has more than one local mount; check alias and parameter selection.');
      let best: Match | null = null;
      for (const route of candidates) {
        if (isLazyRoute(route)) return open('The identity depends on a lazy component or module.');
        const result = this.index.generation.generate(scope.table, {
          component: { kind: EagerRouteComponentKind.RouteConfig, routeConfigIdentityHandle: route.identityHandle,
            localName: route.component?.localName ?? null },
          params: { values: new Map(Object.entries(params).map(([key, value]) => [key, { kind: 'closed', value }])),
            mayHaveUnknownProperties: false }, viewport, children: [],
        }, null, preview);
        if (result.kind === 'open') return result.decodingFailed ? { kind: 'decoding', reason: result.reason } : open(result.reason);
        if (result.kind === 'generated') {
          if (!preview && result.endpoint.path.includes('{{')) {
            return open('The route has a parameter constraint. Compare the generated URL: older generators can leave pattern text in the path.');
          }
          const parameters = Object.fromEntries(result.consumed);
          for (const raw of result.consumed.values()) {
            if (raw === '.' || raw === '..') return open('A dot segment can be normalized by the browser or rejected by path generation.');
          }
          // #2355: serialization started using RecognizedRoute.path.
          const path = preview || routerInterpretation(scope.options.activeProfile)?.serializeRecognizedPath
            ? result.path.replace(/^\/|\/$/gu, '') : result.path;
          const picked = this.select(scope, route, component ? 'component' : 'id', result.endpoint.path,
            path, parameters, viewport, preview,
            new URLSearchParams([...result.query]).toString(), result.endpoint.configurableRoute.identityHandle);
          if (picked.kind !== 'match') return picked;
          if (!best || result.consumed.size > Object.keys(best.destination.parameters).length) best = picked;
        }
        if (!preview) break;
      }
      return best ?? { kind: 'parameters', failureCode: 'AUR3166', reason: 'A matching identity cannot generate a path with the supplied parameters (AUR3166).' };
    }
    return { kind: 'no-id', failureCode: component ? undefined : 'AUR3405', reason: component ? 'No mount was found for this component.'
      : `No route id "${token}" in the applicable context (AUR3405).` };
  }

  /** Reuse recognizer ranking, parameter decoding and residue. Do not retry
   * every slash segment as an id: only a childless RC instruction gets priority. */
  path(
    scope: Placement, text: string, viewport: string | null, preview: boolean,
    oldGrammar: boolean, allowFallback = true, depth = 0,
  ): Attempt {
    this.index.signal?.throwIfAborted();
    if (depth > 32) return open('Nested path or fallback resolution exceeds the static route depth.');
    if (!scope.closed) return open('The active route table is incomplete, dynamic or conflicting.');
    const slash = text.indexOf('/');
    if (oldGrammar && slash < 0) {
      const byId = this.identity(scope, text, {}, viewport, preview, false, false);
      if (byId.kind !== 'no-id' && byId.kind !== 'parameters') return byId;
    }
    if (scope.options.useEagerLoading) return this.eagerPath(scope, text);
    const hit = this.index.app.routeRecognition.matchPrefix(scope.table, text);
    const allResidue = text.length > 0 && hit?.residue === text;
    if (oldGrammar && slash >= 0 && (hit == null || allResidue)) {
      const first = this.identity(scope, text.slice(0, slash), {}, viewport, preview, false, false);
      if (first.kind === 'match') return this.descend(first, text.slice(slash + 1), viewport, preview, oldGrammar, allowFallback, depth);
      if (first.kind !== 'no-id' && first.kind !== 'parameters') return first;
    }
    if (hit != null) {
      const route = this.index.configs.get(hit.config);
      if (route == null) return open('The selected recognizer endpoint has no configuration.');
      if (allResidue && route.openFields.includes('children')) return open('An empty parent may gain children at runtime.');
      if (!allResidue || (route.childRoutes.length > 0
        && (preview || routerInterpretation(scope.options.activeProfile)?.fullResidueChildren === true))) {
        const params = Object.fromEntries(hit.parameters.flatMap(param =>
          param.isResidue || param.value == null ? [] : [[param.name, param.value]]));
        if (route.routeKind === RouteConfigKind.Redirect && route.redirectTo != null && !hit.residue && !viewport) {
          if (Object.values(params).some(value => !/^[\w-]+$/u.test(value))) return open('Check reserved characters in redirect parameters.');
          const redirect = migrateRedirectPath(hit.endpoint.path, route.redirectTo, new Map(Object.entries(params)), preview);
          if (redirect.unsupported) return { kind: 'redirect-error', failureCode: 'AUR3502', reason: 'The original redirect expression contains unsupported instructions (AUR3502).' };
          if (redirect.path == null) return open('The redirect needs runtime path resolution.');
          const target = this.path(scope, redirect.path, null, preview, false, false, depth + 1);
          return target.kind === 'match' ? { ...target, redirected: true } : open('Check redirect destination, cycles and missing targets (AUR3402).');
        }
        let parentPath = hit.path;
        const rules = routerInterpretation(scope.options.activeProfile);
        const encoded = hit.residue?.includes('%');
        if (!preview && rules && !rules.encodedResidue && encoded && hit.residue) {
          // Before recognizer #2401 the parent used the decoded child
          // residue to slice an encoded path. RC.0 used the decoded
          // length, RC.1 kept the whole path on a failed endsWith().
          // The child still parses the original instruction segments.
          if (depth !== 0 || !/^[\w-]+$/u.test(hit.path)
            || !/^[\w-]+\/(?:[\w.-]|%20|%25)+$/u.test(hit.residue)) {
            return open('An encoded child path can corrupt the written URL in this recognizer. Test navigation, copy and reload.');
          }
          parentPath = rules.serializeRecognizedPath ? text : text.slice(0, -decodeURIComponent(hit.residue).length - 1);
        }
        const first = this.select(scope, route, 'path', hit.endpoint.path, parentPath, params,
          hit.residue && oldGrammar ? null : viewport, preview, '', hit.endpoint.configurableRoute.identityHandle, hit.parameters);
        if (first.kind !== 'match' || !hit.residue) return first;
        const child = this.descend(first, hit.residue, oldGrammar ? viewport : null, preview, oldGrammar, allowFallback, depth);
        return encoded && child.kind === 'match' ? { ...child, encodedResidue: true } : child;
      }
    }
    if (scope.children.some(isLazyRoute)) return open('Lazy registration may change lookup; recheck after discovery.');
    if (allowFallback && text && this.index.app.routeRuntimeTopology.isPage(scope.context, scope.owner)) {
      const rules = routerInterpretation(preview ? this.index.target ?? scope.options.activeProfile : scope.options.activeProfile);
      const start = `“${text}” starts at ${scope.label}, a page without child routes or a viewport.`;
      if (!rules?.pageNoFallback) {
        if (scope.owner.openFields.includes('fallback')) return open('The route fallback is dynamic.');
        if (scope.owner.fallback != null) {
          if (scope.owner.fallback.componentKind !== RouteableComponentKind.CustomElementName) {
            return open('The configured fallback may call application code. Verify it on this page.');
          }
          return { kind: 'page-fallback', page: true,
            reason: start + ' The router tries the fallback but cannot display it here. Check for a navigation error.' };
        }
      }
      const hint = scope.parent?.closed && scope.parent.children.some(row => row.paths.includes(text))
        ? ` For a sibling, test “../${text}” from this context.` : '';
      return { kind: 'no-path', page: true, reason: start + ' No fallback applies.' + hint };
    }
    if (allowFallback) {
      const fallback = this.fallback(scope, text, viewport, preview, depth);
      if (fallback != null) return fallback;
    }
    return { kind: 'no-path', reason: `No path "${text}" matches in ${scope.label}.` };
  }

  /** Only a closed root path enters this lane. Follow the actual shared
   * recognizer's ranked chain, not the first segment of the input. */
  private eagerPath(root: Placement, text: string): Attempt {
    const chain = this.index.app.routeRecognition.matchChain(root.table, text);
    if (!chain?.length || root.parent) return open('Check the eager recognizer and fallback at runtime.');
    let scope = root;
    let guarded = false;
    const endpoints: NavigationEndpoint[] = [];
    for (const part of chain) {
      const config = this.index.configs.get(part.config);
      if (!scope.closed || !config || !scope.children.includes(config) || part.residue
        || (config.viewport != null && config.viewport !== 'default')
        || scope.viewports.length !== 1 || scope.viewports[0]?.name !== 'default') {
        return open('The eager recognizer needs a closed mount chain with one ordinary viewport per level.');
      }
      const params = Object.fromEntries(part.parameters.flatMap(p => p.value == null ? [] : [[p.name, p.value]]));
      const pick = this.select(scope, config, 'path', part.endpoint.path, part.path, params, null, false,
        '', part.endpoint.configurableRoute.identityHandle, part.parameters);
      if (pick.kind !== 'match') return pick;
      guarded ||= this.guarded(pick);
      if (pick.endpoints) endpoints.push(...pick.endpoints);
      if (part === chain.at(-1)) {
        const child = this.child(pick);
        const rules = routerInterpretation(root.options.activeProfile);
        if (rules?.fullResidueChildren && !rules.parentBoundary && child?.children.length
          && child.viewports.some(view => view.defaultComponent == null)) {
          return open('With eager loading, this router can throw a TypeError looking for a default below the cached parent. Check direct entry and an explicit child path.');
        }
        return { ...pick, guarded, scope: root, path: text, ...(this.purpose === 'inspection' && { endpoints }) };
      }
      const nested = this.child(pick);
      if (!nested) return open('The eager match has no single child context.');
      scope = nested;
    }
    return open('No resolved eager destination.');
  }

  private descend(
    parent: Match, rest: string, viewport: string | null, preview: boolean, oldGrammar: boolean,
    allowFallback: boolean, depth: number,
  ): Attempt {
    const child = this.child(parent);
    if (child == null) return open('Nested routing needs a known child viewport and route context.');
    const result = this.path(child, rest, viewport, preview, oldGrammar, allowFallback, depth + 1);
    return result.kind === 'match'
      ? { ...result, ...joinedEndpoints(parent, result), scope: parent.scope, guarded: this.guarded(parent) || this.guarded(result),
        path: joinRoutePath(parent.path, result.path), legacyPath: joinRoutePath(parent.legacyPath, result.legacyPath) } : result;
  }

  private fallback(
    scope: Placement, text: string, viewport: string | null, preview: boolean, depth: number,
  ): Attempt | null {
    const agents = scope.viewports.filter(view => view.name === (viewport ?? 'default'));
    if (agents.length > 1 || agents.some(view => view.fieldStates.some(field =>
      field.field === 'fallback' && field.stateKind === ViewportFieldStateKind.Open))
      || scope.owner.openFields.includes('fallback')) return open('The fallback viewport or callback is dynamic.');
    const defined = scope.owner.fallback;
    if (agents[0]?.fallback == null && defined != null && defined.componentKind !== RouteableComponentKind.CustomElementName) {
      return open('The fallback supplies a component or callback, not a local route id.');
    }
    const value = agents[0]?.fallback ?? defined?.localName;
    if (value == null) return defined == null ? null : open('The fallback needs runtime evaluation.');
    // createFallbackNode does a local find on both revisions. This isn't
    // explicit navigation: no ancestor id, preferred written id or eager params.
    const route = scope.children.find(child => (preview ? previewId(child) : child.id) === value);
    const candidate = route != null
      ? this.select(scope, route, 'id', route.paths[0] ?? '', text, {}, viewport, preview)
      : this.path(scope, value, viewport, preview, false, false, depth + 1);
    if (candidate.kind !== 'match') return open('Fallback requires an ancestor lookup, component or callback at runtime.');
    // RC createFallbackNode clears vi.children for an identity fallback.
    // The redesign gives fallback the unmatched path as a whole instead.
    if (!preview && text.includes('/') && candidate.destination.match !== 'id') {
      return open('Check the unmatched segments retained by a path fallback.');
    }
    const path = preview ? text : text.split('/')[0]!;
    return { ...candidate, path, legacyPath: legacyPath('', path), destination: { ...candidate.destination, match: 'fallback' } };
  }
}
