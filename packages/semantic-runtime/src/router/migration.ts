import type {
  SemanticRouterMigrationAlternative, SemanticRouterMigrationDestination as Destination, SemanticRouterMigrationDifference,
  SemanticRouterMigrationRow,
} from '../api/router-migration.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { SemanticRouterMigrationTarget } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { collectGuardNavigation } from './imperative-guards.js';
import { collectImperativeNavigation, imperativeRegistrationProblem, routerProviderProblem } from './imperative.js';
import { MigrationContexts } from './migration-context.js';
import { evaluate, generator, readAddress, type Effect } from './migration-effect.js';
import type { MigrationInput } from './migration-input.js';
import { NavigationResolver } from './migration-resolution.js';
import { templateMigrationInputs } from './migration-templates.js';

function* imperativeInputs(index: MigrationContexts): Iterable<MigrationInput> {
  for (const input of collectImperativeNavigation(index.store, index.app, index.signal, index.guardOwners)) {
    const base = {
      kind: input.kind, operation: input.operation, text: input.text, source: input.source,
      owner: input.ownerName, ownerSource: input.ownerSource, ownerIdentity: input.ownerIdentity, value: input.value, slot: null,
      context: input.context, contract: input.contract,
    };
    if (input.ownership !== 'router') {
      yield { ...base, options: null, placement: null, excluded: input.ownership, reason: input.reason };
      continue;
    }
    const placements = input.ownerIdentity == null ? [] : [...(index.owners.get(input.ownerIdentity) ?? [])];
    if (placements.length === 0 && input.kind !== 'guard' && input.receiver === 'IRouter'
      && input.context === 'root' && index.roots.length === 1 && index.app.appWorld.configuration.appRoots.length === 1) {
      placements.push(index.roots[0]!);
    }
    if (placements.length === 0) {
      yield { ...base, options: null, placement: null, excluded: 'gap',
        reason: input.reason ?? 'Cannot associate this receiver with a registered app or hosting route.' };
      continue;
    }
    for (const placement of placements) {
      const options = placement.options;
      if (input.kind === 'guard' && (placement.parent == null
        || placement.owner.component?.resolvedIdentityHandle !== input.ownerIdentity
        || (input.guardRoots != null && !input.guardRoots.some(root => root === options.appRoot.productHandle)))) continue;
      const reason = input.reason ?? imperativeRegistrationProblem(index.app, input, options);
      yield { ...base, placement, options, ...(reason == null ? {} : { reason, excluded: 'unknown' as const }) };
    }
  }
}

export interface MigrationReview {
  readonly input: MigrationInput;
  readonly row: SemanticRouterMigrationRow;
  readonly before?: Effect;
  readonly after?: Effect;
  readonly legacy?: Effect;
  readonly differences?: readonly SemanticRouterMigrationDifference[];
  readonly reminder?: number;
}

function common(input: MigrationInput, index: MigrationContexts) {
  const { source, kind, operation, text, owner, ownerSource, placement, options } = input;
  return {
    source, kind, operation, text, owner, ownerSource,
    placement: placement?.label ?? null,
    placementSource: index.source(placement?.owner.sourceAddressHandle),
    registration: index.source(options?.registrationSourceAddressHandle),
    installedVersion: options?.installedRouterVersion ?? null,
    activeProfile: options?.activeProfile ?? null,
  };
}

function parameterKey(destination: Destination): string {
  return JSON.stringify(Object.entries(destination.parameters).sort(([a], [b]) => a.localeCompare(b)));
}

function destinationKey(destination: Destination | null | undefined): string {
  return destination == null ? '' : JSON.stringify([destination.component, destination.viewport, parameterKey(destination)]);
}

function sameDestination(a: Effect, b: Effect): boolean {
  return a.attempt.kind === 'match' && b.attempt.kind === 'match'
    && a.attempt.config.identityHandle === b.attempt.config.identityHandle
    && destinationKey(a.outcome.destination) === destinationKey(b.outcome.destination);
}

function failureKind(effect: Effect) {
  const { outcome, attempt } = effect;
  return attempt.kind === 'match' || outcome.disposition === 'generated'
    || outcome.disposition.startsWith('native-') ? null : attempt.kind;
}

/** One comparison defines both the inventory status and the site index.
 * A lookup spelling, id or declaration span alone need not mean another mount. */
function differencesBetween(input: MigrationInput, before: Effect, after: Effect): SemanticRouterMigrationDifference[] {
  const differences: SemanticRouterMigrationDifference[] = [];
  const old = before.outcome;
  const next = after.outcome;
  if (old.destination && next.destination) {
    if (old.destination.component !== next.destination.component
      || (before.attempt.kind === 'match' && after.attempt.kind === 'match'
        && before.attempt.config.identityHandle !== after.attempt.config.identityHandle)) differences.push('destination');
    if (parameterKey(old.destination) !== parameterKey(next.destination)) differences.push('parameters');
    if (old.destination.viewport !== next.destination.viewport) differences.push('viewport');
  } else if (old.destination !== next.destination) {
    differences.push('failure');
  }
  if (old.disposition !== next.disposition || failureKind(before) !== failureKind(after)) {
    if (!input.native && !differences.includes('failure')) differences.push('failure');
    if (input.native && old.href === next.href) differences.push('other');
  }
  if (old.href !== next.href) differences.push('href');
  if (old.address !== next.address && !generator(input)) differences.push('address');
  if (destinationKey(old.copied) !== destinationKey(next.copied) || destinationKey(old.reload) !== destinationKey(next.reload)
    || before.reentry?.[0] !== after.reentry?.[0] || before.reentry?.[1] !== after.reentry?.[1]) differences.push('reentry');
  if (generator(input) && (differences.length || old.address !== next.address)) differences.push('generation');
  return differences;
}

function reasonFor(input: MigrationInput, before: Effect, after: Effect, changed: boolean): string {
  if (before.uncertain || after.uncertain) return before.uncertain ?? after.uncertain!;
  if (generator(input) && before.outcome.disposition === 'throws' && after.outcome.disposition === 'throws') {
    return changed ? 'Both generators throw, but for different reasons. Check callers that catch a particular error.'
      : 'Neither generator accepts this target.';
  }
  if (generator(input) && changed) return input.value.kind === 'string'
    ? 'Generation tries a route id first in the original context. The proposal generates the path as written after context traversal.'
    : 'Explicit generation now requires a resolvable identity in the requested context or an ancestor.';
  if (input.native === 'disabled-href') return changed
    ? 'With useHref disabled this proposal stops rewriting href. The browser, not the router, owns the click.'
    : 'This target retains href rewriting even with router interception disabled.';
  if (!changed) return before.outcome.disposition === 'no-match'
    ? 'Neither interpretation finds a path or fallback. This is a pre-existing miss.'
    : 'The evaluated outcome is the same in this placement.';
  if (after.attempt.kind !== 'match') return after.outcome.summary;
  if (before.attempt.kind !== 'match') return before.outcome.summary + ' The proposed target resolves.';
  const old = before.attempt;
  const next = after.attempt;
  if (old.destination.match === 'id' && next.destination.match === 'path') {
    return old.config === next.config
      ? 'A string now follows the literal path instead of generating the route id’s preferred alias.'
      : `The id in ${old.selected.label} selects ${old.destination.component}; the proposal reads the same string as a path to ${next.destination.component}.`;
  }
  if (next.destination.match === 'id' && old.destination.match !== 'id') {
    return `The explicit identity now selects ${next.destination.component} in ${next.selected.label} instead of the former path.`;
  }
  if (old.destination.match === 'fallback' && next.destination.match === 'fallback') {
    return 'The original fallback can drop remaining path segments. The proposal passes the whole unmatched path.';
  }
  if (old.destination.match === 'fallback') return 'The original path reaches a fallback; explicit identities cannot use that fallback.';
  if (old.config !== next.config) return 'The selected route changes in this placement.';
  if (destinationKey(old.destination) !== destinationKey(next.destination)) {
    return 'The route still matches, but its parameters or viewport change. Old viewport syntax can become parameter data.';
  }
  if (before.outcome.href !== after.outcome.href) return 'The click is preserved, but generating the explicit identity changes the href.';
  if (before.outcome.address === after.outcome.address) {
    const a = before.outcome.reload ?? before.outcome.copied;
    const b = after.outcome.reload ?? after.outcome.copied;
    if (a != null && b != null && a.id !== b.id) {
      return `The direct destination is preserved. Reopening the URL selects route “${b.id ?? b.component}” instead of “${a.id ?? a.component}”.`;
    }
    return 'The direct destination is preserved but reopening the address changes the route.';
  }
  return 'The generated path, query or written address changes.';
}

function assess(resolver: NavigationResolver, input: MigrationInput): MigrationReview {
  const base = common(input, resolver.index);
  const provider = input.options == null ? null : resolver.index.hasLocalRegistry(input.placement, input.ownerIdentity)
    ? 'A local dependency registry may override the router or context in this component tree. Check its DI provider.'
    : routerProviderProblem(resolver.index.app, input.options);
  if (input.excluded != null || provider != null) {
    const status = input.excluded ?? 'unknown';
    const reason = input.reason ?? provider ?? 'This source is not proved to be a router instruction.';
    return { input, row: { ...base, status, before: null, after: null, legacy: null, reason,
      alternatives: [], manualChecks: status === 'not-ours' ? [] : [reason] } };
  }
  const before = evaluate(resolver, input, false);
  const saved = generator(input) ? null : before.outcome.href ?? before.outcome.address;
  const after = evaluate(resolver, input, true, false, saved);
  const legacy = evaluate(resolver, input, true, true, saved);
  const open = before.uncertain != null || after.uncertain != null;
  const differences = differencesBetween(input, before, after);
  const changed = differences.length > 0;
  const reason = reasonFor(input, before, after, changed);
  const manualChecks: string[] = [];
  if (open) manualChecks.push(reason);
  if (generator(input)) manualChecks.push('Check synchronous vs asynchronous return and failure. Resolve the generated value as its caller does before testing navigation and bookmarks.');
  if (input.customAttribute) manualChecks.push('Inspect the named attribute and its consumer. No anchor href is inferred.');
  if (input.compound) manualChecks.push('Retain every companion option, including context and active bindings, when reviewing the target.');
  if (input.options?.historyStrategy === 'replace' && !generator(input)) {
    manualChecks.push('History replacement is configured. Verify Back from the preceding page.');
  }
  if (input.contract) manualChecks.push('Assumes the caller supplies this app’s registered IRouter, as declared.');
  if (input.kind === 'guard') manualChecks.push('Check the guard branch, cancellation and redirected navigation at runtime.');
  let reminder: number | undefined;
  if (saved != null && (changed || destinationKey(legacy.outcome.saved) !== destinationKey(after.outcome.saved))) {
    reminder = manualChecks.length;
    manualChecks.push(`Open ${saved} directly with and without LegacyUrlSyntax. Check real bookmarks, reload and Back separately.`);
  }
  if (input.native != null) manualChecks.push('Test a native or modified click and inspect the rendered attribute in the deployed document.');
  if (input.placement?.parent != null && input.placement.children.length === 0) {
    manualChecks.push('Check the displayed page in the intended build. No implicit sibling or host-relative page rule is assumed.');
  }
  return { input, before, after, legacy, differences, reminder, row: { ...base, status: open ? 'unknown' : changed ? 'changed' : 'unchanged',
    before: before.outcome, after: after.outcome, legacy: legacy.outcome, reason, alternatives: [], manualChecks } };
}

/** Extra site-review evidence is detached before this private analysis is retired.
 * Do not compare public spellings or declaration spans to decide route identity. */
export interface RouterMigrationSiteEvidence {
  readonly differences: readonly SemanticRouterMigrationDifference[];
  readonly history: readonly string[];
  /** A generic placement reminder superseded by the explicit entry readings. */
  readonly reminder?: number;
}

function siteEvidence(resolver: NavigationResolver, review: MigrationReview): RouterMigrationSiteEvidence {
  const { row, input, before, after, legacy, differences = [] } = review;
  const history: string[] = [];
  if (!before || !after || !legacy) return { differences, history };
  const old = before.outcome;
  const next = after.outcome;
  if (!input.placement || old.disposition !== 'planned') return { differences, history };
  // Each is a fresh lookup at the root. The prior rendered href can differ
  // from the prior address after a successful navigation, even at one site.
  const describe = (value: Destination | null | undefined) => {
    if (!value) return 'unresolved';
    const params = Object.entries(value.parameters).map(([name, v]) => ` ${name}=${v}`).join('');
    return value.component + (value.id ? ` (${value.id})` : '') + params
      + (value.viewport && value.viewport !== 'default' ? ' @' + value.viewport : '');
  };
  for (const address of new Set([old.href, old.address])) {
    if (address == null) continue;
    const previous = address === old.href ? old.copied : old.reload;
    const proposed = address === (old.href ?? old.address) ? next.saved
      : readAddress(resolver, input.placement, address, true, false)?.destination;
    const compatible = address === (old.href ?? old.address) ? legacy.outcome.saved
      : readAddress(resolver, input.placement, address, true, true)?.destination;
    const roleIndex = address === old.href ? 0 : 1;
    if (row.status === 'unchanged' && previous && proposed && compatible && before.attempt.kind === 'match'
      && before.reentry?.[roleIndex] === before.attempt.config.identityHandle
      && legacy.reentry?.[roleIndex] === before.reentry[roleIndex]
      && (address === old.href ? legacy.outcome.href : legacy.outcome.address) === address
      && destinationKey(previous) === destinationKey(compatible)
      && destinationKey(previous) === destinationKey(old.destination)) continue;
    const role = address === old.href ? address === old.address ? 'href and written URL' : 'href' : 'written URL';
    history.push(`Reopen old ${role} ${address}: active → ${describe(previous)}; #2595 → ${describe(proposed)}; with LegacyUrlSyntax → ${describe(compatible)}.`);
  }
  return { differences, history, reminder: history.length ? review.reminder : undefined };
}

interface Proposal {
  readonly value: string;
  readonly apply: (input: MigrationInput) => MigrationInput;
}

function proposal(review: MigrationReview): Proposal | null {
  const { input, before } = review;
  if (review.row.status !== 'changed' || before?.attempt.kind !== 'match' || input.value.kind !== 'string'
    || input.native != null || input.bound || input.companionParams || input.compound || generator(input)) return null;
  const token = input.value.value;
  if (!/^[\w-]+(?:\/[\w-]+)*(?:@[\w-]+)?$/u.test(token)) return null;
  if (before.attempt.destination.match === 'id' && input.slot !== 'route' && input.slot !== 'href') {
    return input.kind === 'template'
      ? { value: 'route: ' + token, apply: current => ({ ...current, slot: 'route' }) }
      : { value: input.kind === 'guard' ? `({ component: '${token}' })` : `{ component: '${token}' }`, apply: current => ({ ...current,
          value: { kind: 'object', slot: 'component', value: token, params: {}, viewport: null, children: [] } }) };
  }
  if (input.slot === 'route' || token.includes('@')) {
    const path = before.attempt.path;
    if (!path || !/^[\w-]+(?:\/[\w-]+)*$/u.test(path)) return null;
    return { value: input.kind === 'template' ? path : `'${path}'`, apply: current => ({
      ...current, slot: current.slot === 'route' ? 'primary' : current.slot, value: { kind: 'string', value: path },
    }) };
  }
  return null;
}

/** Never recommend a replacement for one mount based only on what it preserves there. */
function alternatives(resolver: NavigationResolver, group: readonly MigrationReview[]): readonly SemanticRouterMigrationRow[] {
  const candidates = group.map(proposal).filter((value): value is Proposal => value != null);
  const accepted: SemanticRouterMigrationAlternative[] = [];
  let conflict: string | null = null;
  for (const candidate of new Map(candidates.map(value => [value.value, value])).values()) {
    let changesHref = false;
    let dropsViewport = false;
    const valid = group.every(({ input, before, row }) => {
      if (before == null || row.status === 'unknown' || before.outcome.destination == null) return false;
      const replacement = evaluate(resolver, candidate.apply(input), true);
      const viewport = before.outcome.destination.viewport;
      const dropsSuffix = viewport != null && viewport !== 'default' && replacement.outcome.address != null
        && before.outcome.address === replacement.outcome.address + '@' + viewport;
      if (!sameDestination(before, replacement) || replacement.uncertain != null
        || (!dropsSuffix && before.outcome.address !== replacement.outcome.address)) {
        const next = replacement.outcome.destination;
        if (next != null && replacement.uncertain == null && next.component !== before.outcome.destination.component) {
          conflict = `In ${row.placement ?? 'another placement'}, “${candidate.value}” selects ${next.component} instead of ${before.outcome.destination.component}.`;
        }
        return false;
      }
      dropsViewport ||= dropsSuffix;
      changesHref ||= before.outcome.href !== replacement.outcome.href;
      return true;
    });
    if (valid) accepted.push({ value: candidate.value,
      preserves: 'On #2595 only; not a verified source edit. ' + (dropsViewport
        ? 'Keeps the planned destination, viewport and parameters in every evaluated placement.'
        : 'Keeps the planned destination, parameters and written address in every evaluated placement.'),
      tradeoff: dropsViewport
        ? 'Drops the viewport suffix from the written address' + (changesHref ? ' and changes the rendered href.' : '.') + ' Check old bookmarks separately.'
        : changesHref ? 'Changes the rendered href. It does not repair previously shared URLs.'
        : 'Review only. Verify activation and historical URLs separately.' });
  }
  return group.map(({ row }) => {
    if (row.status !== 'changed') return row;
    if (candidates.length > 0 && accepted.length === 0 && group.length > 1) {
      const mounts = [...new Set(group.map(item => item.row.placement ?? item.row.owner ?? 'unknown'))];
      return { ...row, reason: row.reason + ' No shared alternative is proved across ' + mounts.join(', ') + '.',
        manualChecks: [...row.manualChecks, conflict ?? 'Review each mount before changing this shared source.'] };
    }
    return { ...row, alternatives: accepted };
  });
}

/** One selected compiler attribute, not a workspace inventory. Do not select a
 * preferred placement or compute alternatives without the whole authored group. */
export function assessRouterAttribute(
  store: KernelStore, app: AureliaAppWorldProjectEmission, resource: TemplateResourceRuntimeAnalysisEmission,
  attribute: ProductHandle, target: SemanticRouterMigrationTarget,
): SemanticRouterMigrationRow | null {
  const index = new MigrationContexts(store, app, target);
  const inputs = [...templateMigrationInputs(index, { resource, attribute })];
  if (inputs.length !== 1) return null;
  collectGuardNavigation(store, app, undefined, index.guardOwners);
  return assess(new NavigationResolver(index), inputs[0]!).row;
}

/** Read-only, on one committed analysis. The target changes routing rules,
 * never the live registration, installed graph or ordinary diagnostics. */
export function collectRouterMigrationRows(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission,
  signal: AbortSignal | undefined,
  target: SemanticRouterMigrationTarget,
  evidence?: Map<SemanticRouterMigrationRow, RouterMigrationSiteEvidence>,
): readonly SemanticRouterMigrationRow[] {
  const { groups, resolver } = collectMigrationGroups(store, app, signal, target);
  return [...groups.values()].flatMap(group => {
    const rows = alternatives(resolver, group);
    if (evidence) rows.forEach((row, i) => evidence.set(row, siteEvidence(resolver, group[i]!)));
    return rows;
  });
}

/** The edit planner consumes the same unfiltered, unabridged semantic inputs
 * as the review. It never interprets the text of an inventory alternative. */
export function collectMigrationGroups(
  store: KernelStore, app: AureliaAppWorldProjectEmission, signal: AbortSignal | undefined,
  target: SemanticRouterMigrationTarget, selected?: SemanticRouterMigrationRow['source'],
) {
  const index = new MigrationContexts(store, app, target, signal);
  const resolver = new NavigationResolver(index);
  const groups = new Map<string, MigrationReview[]>();
  // The imperative pass indexes guard declarations for both kinds of site.
  for (const inputs of [imperativeInputs(index), templateMigrationInputs(index)]) {
    for (const input of inputs) {
      signal?.throwIfAborted();
      const { source } = input;
      if (selected != null && (source.filePath !== selected.filePath || source.end <= selected.start || source.start >= selected.end)) continue;
      const key = JSON.stringify([source.filePath, source.start, source.end, input.kind, input.operation]);
      const group = groups.get(key) ?? [];
      group.push(assess(resolver, input));
      groups.set(key, group);
    }
  }
  return { groups, resolver };
}
