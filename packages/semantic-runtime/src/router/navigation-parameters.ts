import type {
  SemanticNavigationParameterLevel as Level, SemanticNavigationParameterOwner as Owner, SemanticNavigationParameters,
  SemanticNavigationParameterProjection as Projection, SemanticNavigationParameterRead as Reader,
  SemanticNavigationParameterResult as Result, SemanticNavigationParameterValue as Value,
} from '../api/navigation-parameters.js';
import { FREEZE_PROFILE, publishedFrameworkTarget } from '../framework/versions.js';
import type { IdentityHandle } from '../kernel/handles.js';
import { imperativeServiceProblem } from './imperative.js';
import { hookReads, type HookRead } from './lifecycle-parameter-target.js';
import type { MigrationContexts, Placement } from './migration-context.js';
import type { Effect } from './migration-effect.js';
import { previewId, type NavigationEndpoint } from './migration-resolution.js';
import type { ConfigurableRouteModel, RouteConfigModel, RouteContextParameterReadModel as Read } from './model.js';
import { templateParameterKeys, templateParameterWrite } from './template-parameter-target.js';
import { parameterReadKeys, parameterReadProblem, parameterReadReceiver } from './parameter-target.js';

export type ParameterSite = Read | HookRead;

interface Step {
  /** Absent on the existing context above a relative dispatch. */
  readonly endpoint?: NavigationEndpoint;
  readonly level: Level;
  readonly config: RouteConfigModel;
  readonly placement: Placement | null;
  readonly reason: string | null;
}

type Query = SemanticNavigationParameters['query'];

function grouped(query: Query): ReadonlyMap<string, readonly string[]> {
  const values = new Map<string, string[]>();
  for (const { key, value } of query ?? []) {
    const field = values.get(key);
    if (field) field.push(value);
    else values.set(key, [value]);
  }
  return values;
}

/** A view-model hook is passed just the matched node. In contrast
 * to the helper, RouteNode._getParams spreads path properties over
 * the query, even when an optional property's value is undefined. */
function local(
  step: Step, key: string, query: readonly string[] | undefined, includesQuery: boolean | null, problem: string | null,
): Result {
  if (problem) return { key, values: null, reason: problem };
  const { depth, routeId, path } = step.level;
  const item = path.find(p => p.key === key);
  if (item) return { key, values: [{ depth, routeId, origin: 'path', value: item.value }], reason: null };
  if (step.endpoint?.ownUndefined.includes(key)) return { key, values: [], ownUndefined: true, reason: null };
  if (query && includesQuery == null) return { key, values: null, reason: 'Check the router’s treatQueryAsParameters setting.' };
  if (query && includesQuery) {
    return { key, values: [{ depth, routeId, origin: 'query', value: query.length === 1 ? query[0]! : query }], reason: null };
  }
  return { key, values: [], reason: null };
}

function includesQuery(read: ParameterSite, placement: Placement): boolean | null {
  if ('hook' in read) return read.channel === 'next.params' ? false : placement.options.treatQueryAsParameters;
  return read.includeQueryParams ?? placement.options.treatQueryAsParameters;
}

/** RouteContext.getRouteParameters visits the reader first, then its
 * ancestors. Each node offers its query BEFORE its path. Append prepends
 * a whole value (including a repeated query array); by-route overwrites
 * the same id in place. Never zip declared keys, route ids or path lists. */
function merge(
  read: Read, levels: readonly Level[], key: string, query: readonly string[] | undefined,
  includesQuery: boolean | null, problem: string | null,
): Result {
  if (problem) return { key, values: null, reason: problem };
  if (query && includesQuery == null) return { key, values: null, reason: 'Check whether this read includes query parameters.' };
  const offers: Value[] = [];
  for (let i = levels.length - 1; i >= 0; --i) {
    const { depth, routeId, path } = levels[i]!;
    if (query && includesQuery) {
      offers.push({ depth, routeId, origin: 'query', value: query.length === 1 ? query[0]! : query });
    }
    for (const item of path) {
      if (item.key === key) offers.push({ depth, routeId, origin: 'path', value: item.value });
    }
  }
  let values: Value[];
  switch (read.mergeStrategy) {
    case 'child-first': values = offers.slice(0, 1); break;
    case 'parent-first': values = offers.slice(-1); break;
    case 'append': values = offers.reverse(); break;
    case 'by-route': {
      const byRoute = new Map<string, Value>();
      for (const item of offers) {
        if (item.routeId == null) return { key, values: null, reason: 'The route identifier for this value is unknown.' };
        byRoute.set(item.routeId, item);
      }
      values = [...byRoute.values()];
      break;
    }
    default: return { key, values: null, reason: 'Check the merge strategy for this read.' };
  }
  return { key, values, reason: values.some(row => row.value == null)
    ? 'A retained route supplies this parameter. Its value depends on how that route was entered.' : null };
}

function ancestry(placement: Placement): Placement[] {
  const chain: Placement[] = [];
  for (let cursor: Placement | null = placement; cursor; cursor = cursor.parent) chain.unshift(cursor);
  return chain;
}

function enabled(placement: Placement): boolean {
  const profile = placement.options.activeProfile;
  return profile === FREEZE_PROFILE || publishedFrameworkTarget(profile) != null;
}

/** Scoped to one admitted application and one request. Preserve the
 * selected table throughout: a component can be mounted under different
 * configurations, or read the same method inherited from a shared base. */
export class NavigationParameters {
  private readonly paths = new Map<IdentityHandle, ConfigurableRouteModel[]>();
  private readonly reads = new Map<IdentityHandle, Read[]>();
  private readonly hooks = new Map<IdentityHandle, HookRead[]>();
  private readonly descriptions = new Map<ParameterSite, Reader | null>();
  private readonly receivers = new Map<Read, ReturnType<typeof parameterReadReceiver>>();

  constructor(
    private readonly index: MigrationContexts, private readonly selected?: ReadonlySet<ParameterSite>,
    private readonly storageMembers?: readonly string[],
    private readonly key?: string | null,
  ) {
    const { app } = index;
    for (const path of app.routeRecognizer.readConfigurableRoutes()) {
      const id = path.routeConfig.identityHandle;
      if (id == null) continue;
      const list = this.paths.get(id) ?? [];
      list.push(path);
      this.paths.set(id, list);
    }
    for (const read of selected ?? [...app.routeContextParameterReads.readRouteContextParameterReads(), ...hookReads(app)]) {
      if ('hook' in read) {
        const list = this.hooks.get(read.ownerIdentity) ?? [];
        list.push(read);
        this.hooks.set(read.ownerIdentity, list);
        continue;
      }
      for (const route of read.routeConfigs) {
        const id = route.identityHandle;
        if (id == null) continue;
        const list = this.reads.get(id) ?? [];
        if (!list.includes(read)) list.push(read);
        this.reads.set(id, list);
      }
    }
  }

  /** Only the actual routed instance is a hook receiver. A component
   * hosted in the route's template is not itself a routed owner. */
  private *sites(config: RouteConfigModel, routed: boolean): Iterable<ParameterSite> {
    yield* this.reads.get(config.identityHandle) ?? [];
    const owner = config.component?.resolvedIdentityHandle;
    if (routed && owner != null) yield* this.hooks.get(owner) ?? [];
  }

  describe(read: ParameterSite): Reader | null {
    if (this.descriptions.has(read)) return this.descriptions.get(read)!;
    if ('hook' in read) {
      const description: Reader = {
        source: read.source, method: read.method, owner: read.owner, label: read.hook, ownership: read.ownership,
        hook: read.hook, channel: read.channel, usedKeys: read.keys, mergeStrategy: 'local',
        includeQueryParams: null, declaredKeys: [], reason: read.reason,
      };
      this.descriptions.set(read, description);
      return description;
    }
    const source = this.index.source(read.sourceAddressHandle);
    const description: Reader | null = source == null ? null : {
      source, method: read.method, owner: read.componentClassName, label: read.label ?? null, ownership: read.ownershipKind,
      mergeStrategy: read.mergeStrategy, includeQueryParams: read.includeQueryParams, declaredKeys: read.declaredParameterNames,
      usedKeys: [...new Set([...parameterReadKeys(this.index.app, read), ...templateParameterKeys(this.index.store, this.index.app, read)])],
      reason: parameterReadProblem(this.index.app, read),
    };
    this.descriptions.set(read, description);
    return description;
  }

  private placementProblem(read: ParameterSite, placement: Placement | null): string | null {
    if (placement == null) return 'No unique receiving route context is proved for this read.';
    const { index } = this;
    const owner = placement.owner.component?.resolvedIdentityHandle;
    const options = placement.options;
    if (!enabled(placement)) return 'No supported router version is proved for this read.';
    if ('hook' in read) {
      if (!placement.parent || owner !== read.ownerIdentity) return 'The receiving route for this hook is unproved.';
      return options.registrationProblem ?? index.providerProblem(options);
    }
    if (owner == null || owner !== read.component?.resolvedIdentityHandle) return 'The receiving component could not be verified.';
    if (index.hasLocalRegistry(placement, owner)) return 'A local dependency registry may supply another context.';
    if (!this.receivers.has(read)) this.receivers.set(read, parameterReadReceiver(index.app, read));
    const receiver = this.receivers.get(read);
    if (!receiver || receiver.contract || receiver.context || receiver.receiver !== 'IRouteContext') {
      return 'Confirm that the read uses the injected context of this route.';
    }
    return receiver.reason ?? imperativeServiceProblem(index.app, {
      ...receiver, kind: 'imperative', ownerIdentity: owner, needsHydratedContext: receiver.deferred ? undefined : true,
    }, options, index.providerProblem(options)) ?? index.serviceInputProblem(placement, owner, receiver.serviceMembers)
      ?? index.serviceInputProblem(placement, owner, this.storageMembers)
      ?? templateParameterWrite(index.store, index.app, owner, this.storageMembers)
      ?? index.compositionProblem(owner, options);
  }

  private step(depth: number, config: RouteConfigModel, placement: Placement | null, endpoint?: NavigationEndpoint): Step {
    const parent = endpoint?.scope ?? placement?.parent;
    const pattern = !parent ? null : endpoint?.pattern ?? (config.paths.length === 1 ? config.paths[0]! : null);
    // The recognizer can consume a *residual* endpoint with a synthetic
    // suffix. Follow its actual configurable route to the authored path.
    const path = parent && this.paths.get(config.identityHandle)?.find(route =>
      route.routeConfigContext.identityHandle === parent.table.identityHandle && (endpoint?.configurable != null
        ? route.identityHandle === endpoint.configurable : route.path === pattern));
    const names = path?.parameters.map(p => p.name) ?? [];
    const repeated = new Set(names).size !== names.length;
    const component = config.component?.localName ?? config.component?.resolvedName ?? null;
    // getRouteParameters uses the context's component-name trail when
    // cfg.id is null. In particular RC.0/.1 can lack an app-root id.
    const configuredId = endpoint ? endpoint.id : depth > 0 && placement?.options.activeProfile === FREEZE_PROFILE
      ? previewId(config) : config.id;
    const routeId = configuredId ?? (config.component?.resolvedName && placement ? placement.table.friendlyPath : null);
    const reason = !parent ? null : repeated ? 'A parameter name repeats within one route pattern.'
      : !path ? 'No unique route pattern is known for this level.'
      : !endpoint && path.parameters.some(p => p.isOptional) ? 'A retained parent may omit an optional parameter.' : null;
    const entries = repeated ? [] : endpoint
      ? Object.entries(endpoint.parameters).map(([key, value]) => ({ key, value }))
      : names.map(key => ({ key, value: null }));
    return { placement, config, endpoint, reason, level: {
      depth, component, routeId, pattern: path?.path ?? pattern,
      source: this.index.source(path?.sourceAddressHandle ?? config.sourceAddressHandle), path: entries,
    } };
  }

  owners(reads: readonly ParameterSite[]): Owner[] {
    const rows: Owner[] = [];
    for (const placement of this.index.placements.values()) {
      const read = [...this.sites(placement.owner, placement.parent != null)].find(item => reads.includes(item));
      if (!read) continue;
      const chain = ancestry(placement).map((place, depth) => this.step(depth, place.owner, place).level);
      const reason = this.describe(read)?.reason ?? this.placementProblem(read, placement);
      rows.push({
        chain, activeProfile: placement.options.activeProfile, registration: this.index.source(placement.options.registrationSourceAddressHandle),
        includesQuery: reason ? null : includesQuery(read, placement), reason,
      });
    }
    return rows;
  }

  project(effect: Effect): SemanticNavigationParameters | undefined {
    const { attempt, outcome } = effect;
    if (attempt.kind !== 'match' || !outcome.destination || !attempt.endpoints?.length || !enabled(attempt.scope)) return;
    const first = attempt.endpoints[0]!;
    const steps = ancestry(first.scope).map((place, depth) => this.step(depth, place.owner, place));
    for (const endpoint of attempt.endpoints) {
      if (steps.at(-1)?.placement !== endpoint.scope) return;
      steps.push(this.step(steps.length, endpoint.config, endpoint.placement, endpoint));
    }
    const query = effect.query == null ? null : [...new URLSearchParams(effect.query)].map(([key, value]) => ({ key, value }));
    const chain = steps.map(item => item.level);
    const queryValues = grouped(query);
    const reads: Projection[] = [];
    let problem: string | null = null;
    const keys = new Set<string>();
    for (const step of steps) {
      const { depth } = step.level;
      problem ??= step.reason;
      for (const value of step.level.path) keys.add(value.key);
      // An existing parent can supply an ancestor value to a fresh
      // helper call. The instruction does not request its loading hooks.
      for (const read of this.sites(step.config, step.endpoint != null)) {
        const description = this.describe(read);
        if (!description) continue;
        const refusal = description.reason ?? this.placementProblem(read, step.placement);
        const reason = refusal ?? ('hook' in read ? step.reason : problem);
        const include = refusal || !step.placement ? null : includesQuery(read, step.placement);
        const available = chain.slice(0, depth + 1);
        // A JS property (or an open TS index) can be absent without
        // appearing in a declaration. Uses tell us which keys to explain,
        // never what value, if any, the selected instruction supplies.
        const fields = new Set([...keys, ...queryValues.keys(), ...description.declaredKeys, ...description.usedKeys ?? []]);
        if ('hook' in read) for (const key of step.endpoint?.ownUndefined ?? []) fields.add(key);
        if (this.key != null) fields.add(this.key);
        const results = [...fields].map(key => 'hook' in read
          ? local(step, key, queryValues.get(key), include, reason)
          : merge(read, available, key, queryValues.get(key), include, reason));
        reads.push({ ...description, depth, includesQuery: include, results,
          reason: reason ?? results.find(r => r.reason)?.reason ?? null });
      }
    }
    if (!reads.length && (this.selected || (!keys.size && !queryValues.size))) return;
    return { chain, query, reads, reason: problem ?? reads.find(r => r.reason)?.reason ?? null };
  }
}
