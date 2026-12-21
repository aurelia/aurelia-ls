import type {
  SemanticRouterMigrationAlternative, SemanticRouterMigrationDestination as Destination, SemanticRouterMigrationDifference,
  SemanticRouterMigrationRow,
} from '../api/router-migration.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { CANDIDATE_PROFILE, isFullPreview, type SemanticRouterMigrationTarget } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { collectGuardNavigation } from './imperative-guards.js';
import type { NavigationProgram } from './imperative-owners.js';
import { collectImperativeNavigation, imperativeRegistrationProblem } from './imperative.js';
import { MigrationContexts } from './migration-context.js';
import { evaluate, generator, queryHistoryCase, withHistory, type Effect } from './migration-effect.js';
import { routerInterpretation } from './interpretation.js';
import type { MigrationInput } from './migration-input.js';
import { NavigationResolver, type Match } from './migration-resolution.js';
import { templateMigrationInputs } from './migration-templates.js';

export function* imperativeInputs(index: MigrationContexts, program?: NavigationProgram): Iterable<MigrationInput> {
  for (const input of collectImperativeNavigation(index.store, index.app, index.signal, index.guardOwners, index.selected, program)) {
    if (!index.includes(input.source)) continue;
    const base = {
      kind: input.kind, operation: input.operation, text: input.text, source: input.source,
      owner: input.ownerName, ownerSource: input.ownerSource, ownerIdentity: input.ownerIdentity, value: input.value, slot: null,
      context: input.context, contract: input.contract, queryParams: input.queryParams, call: input,
      editProblem: input.queryParams == null ? undefined : 'This review does not verify edits to calls with queryParams. Check the full call and written URL.',
    };
    if (input.ownership !== 'router') {
      yield { ...base, options: null, placement: null, excluded: input.ownership, reason: input.reason };
      continue;
    }
    const placements = input.ownerIdentity == null ? [] : [...(index.owners.get(input.ownerIdentity) ?? [])];
    if (placements.length === 0 && input.kind !== 'guard' && input.receiver === 'IRouter'
      && (input.context === 'root' || (index.target == null && input.callContract != null))
      && index.roots.length === 1 && index.app.appWorld.configuration.appRoots.length === 1) {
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
      const reason = input.reason ?? imperativeRegistrationProblem(index.app, input, options, index.providerProblem(options));
      yield { ...base, placement, options, ...(reason == null ? {} : { reason, excluded: 'unknown' as const }) };
    }
  }
}

export interface MigrationReview {
  readonly input: MigrationInput;
  readonly row: SemanticRouterMigrationRow;
  readonly candidate?: MigrationInput;
  readonly before?: Effect;
  readonly after?: Effect;
  readonly legacy?: Effect;
  readonly differences?: readonly SemanticRouterMigrationDifference[];
  readonly reminder?: number;
}

export function navigationSite(input: MigrationInput, index: MigrationContexts) {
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

function sameMount(a: Match | null | undefined, b: Match | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.config === b.config || (a.mount != null && a.mount === b.mount);
}

function sameDestination(a: Effect, b: Effect): boolean {
  return a.attempt.kind === 'match' && b.attempt.kind === 'match'
    && sameMount(a.attempt, b.attempt)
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
        && !sameMount(before.attempt, after.attempt))) differences.push('destination');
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
    || !sameMount(before.enter?.(old.href), after.enter?.(next.href))
    || !sameMount(before.enter?.(old.address), after.enter?.(next.address))) differences.push('reentry');
  if (generator(input) && (differences.length || old.address !== next.address || before.mutatesArray !== after.mutatesArray)) differences.push('generation');
  return differences;
}

function reasonFor(input: MigrationInput, before: Effect, after: Effect, changed: boolean): string {
  if (before.uncertain || after.uncertain) return before.uncertain ?? after.uncertain!;
  if (generator(input) && before.outcome.disposition === 'throws' && after.outcome.disposition === 'throws') {
    return changed ? 'Both generators throw, but for different reasons. Check callers that catch a particular error.'
      : 'Neither generator accepts this target.';
  }
  if (generator(input) && changed && input.value.kind === 'array') {
    return 'Released path generation can write back into the array or throw on a frozen one. Check the returned value and any later use of the same input.';
  }
  if (generator(input) && changed && before.outcome.address != null && after.outcome.address != null
    && input.value.kind === 'object') {
    return 'The generated text changes. Inspect parameter substitution, optional segments and the caller’s URL handling before navigating.';
  }
  if (generator(input) && changed) return input.value.kind === 'string'
    ? 'Generation tries a route id first in the original context. The proposal generates the path as written after context traversal.'
    : 'Explicit generation now requires a resolvable identity in the requested context or an ancestor.';
  if (input.native === 'native-href' || input.native === 'document-href') {
    return changed ? 'The written href changes, not the click owner. This host is not a router-intercepted HTML anchor.'
      : 'This host receives an href without a router click.';
  }
  if (input.native === 'disabled-href') return changed
    ? 'With useHref disabled this proposal stops rewriting href. The browser, not the router, owns the click.'
    : 'This target retains href rewriting even with router interception disabled.';
  if (!changed && input.bindingError) return input.bindingError;
  if (!changed) return before.outcome.disposition === 'no-match'
    ? 'Neither interpretation finds a path or fallback. This is a pre-existing miss.'
    : 'The evaluated outcome is the same in this placement.';
  if (after.attempt.kind !== 'match') return after.outcome.summary;
  if (before.attempt.kind !== 'match') return before.outcome.summary + ' The proposed target resolves.';
  const old = before.attempt;
  const next = after.attempt;
  if (old.destination.match === 'id' && next.destination.match === 'path') {
    return sameMount(old, next)
      ? 'A string now follows the literal path instead of generating the route id’s preferred alias.'
      : `The id in ${old.selected.label} selects ${old.destination.component}; the proposal reads the same string as a path to ${next.destination.component}.`;
  }
  if (next.destination.match === 'id' && old.destination.match !== 'id') {
    if (input.slot === 'route' && input.value.kind === 'string' && input.value.value.includes('/')
      && old.destination.match === 'path' && !sameMount(next, old)) {
      const label = routerInterpretation(input.options?.activeProfile)?.label ?? 'Active router';
      return `${label} matches the slash-separated path; explicit route: in the preview selects the entire id.`;
    }
    return `The explicit identity now selects ${next.destination.component} in ${next.selected.label} instead of the former path.`;
  }
  if (old.destination.match === 'fallback' && next.destination.match === 'fallback') {
    return 'The original fallback can drop remaining path segments. The proposal passes the whole unmatched path.';
  }
  if (old.destination.match === 'fallback') return 'The original path reaches a fallback; explicit identities cannot use that fallback.';
  if (!sameMount(old, next)) return 'The selected route changes in this placement.';
  if (destinationKey(old.destination) !== destinationKey(next.destination)) {
    return input.value.kind === 'string'
      ? 'The route still matches, but its parameters or viewport change. Old viewport syntax can become parameter data.'
      : 'The route still matches, but the values supplied to the component or its viewport change. Compare structured data with the separately parsed URL.';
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

export function navigationProviderProblem(index: MigrationContexts, input: MigrationInput): string | null {
  return input.options == null ? null : index.hasLocalRegistry(input.placement, input.ownerIdentity)
    ? 'A local dependency registry may override the router or context in this component tree. Check its DI provider.'
    : input.options.registrationProblem ?? index.providerProblem(input.options)
      ?? index.serviceInputProblem(input.placement, input.ownerIdentity, input.call?.serviceMembers)
      ?? index.compositionProblem(input.ownerIdentity, input.options);
}

function assess(
  resolver: NavigationResolver, input: MigrationInput, nextResolver = resolver, candidate = input,
): MigrationReview {
  const base = navigationSite(input, resolver.index);
  const provider = navigationProviderProblem(resolver.index, input)
    ?? (input === candidate ? null : navigationProviderProblem(nextResolver.index, candidate));
  if (input.excluded != null || provider != null) {
    const status = input.excluded ?? 'unknown';
    const reason = input.reason ?? provider ?? 'This source is not proved to be a router instruction.';
    return { input, row: { ...base, status, before: null, after: null, legacy: null, reason,
      alternatives: [], manualChecks: status === 'not-ours' ? [] : [reason] } };
  }
  const before = evaluate(resolver, input, isFullPreview(input.options?.activeProfile) ? 'proposal' : 'active');
  const after = evaluate(nextResolver, candidate, 'proposal');
  const legacy = evaluate(nextResolver, candidate, 'legacy');
  const previous = before.enter ? before.outcome : null;
  const saved = previous?.href ?? previous?.address;
  const proposed = previous ? withHistory(after, previous) : after.outcome;
  const compatible = previous ? withHistory(legacy, previous) : legacy.outcome;
  const open = before.uncertain != null || after.uncertain != null;
  const differences = differencesBetween(input, before, after);
  const changed = differences.length > 0;
  const reason = reasonFor(input, before, after, changed);
  const manualChecks: string[] = [];
  if (open) manualChecks.push(reason);
  if (input.options?.deployment.basis === 'index.html') {
    manualChecks.push('URLs assume the base in the project index.html. Verify that this document is served for this app.');
  }
  if (generator(input)) manualChecks.push('Check synchronous vs asynchronous return and failure. Resolve the generated value as its caller does before testing navigation and bookmarks.');
  if (input.customAttribute) manualChecks.push('Inspect the named attribute and its consumer. No anchor href is inferred.');
  if (input.value.kind === 'object' && Object.values(input.value.params).some(value => value.includes('%'))) {
    manualChecks.push('Compare the values in loading() and after reopening the URL. Check whether the app pre-encodes data; do not blindly decode percent text.');
  }
  if (input.value.kind === 'invalid') manualChecks.push('Choose one target deliberately. Check both synchronous errors and promise rejection; do not infer a repair from the older winner.');
  if (queryHistoryCase(input, before)) {
    manualChecks.push('Visit two pages differing only in query and press Back. Compare ICurrentRoute.query with the address, not just the visible path.');
  }
  if (input.compound) manualChecks.push('Retain every companion option, including context and active bindings, when reviewing the target.');
  if (input.options?.historyStrategy === 'replace' && !generator(input)) {
    manualChecks.push('History replacement is configured. Verify Back from the preceding page.');
  }
  if (input.contract) manualChecks.push('Assumes the caller supplies this app’s registered IRouter, as declared.');
  if (input.value.kind === 'string' && input.value.value === '..') {
    manualChecks.push('Test the transition back to the parent with the current child active. Check canUnload, veto, default children and the resulting URL.');
  }
  if (input.kind === 'guard') manualChecks.push('Check the guard branch, cancellation and redirected navigation at runtime.');
  let reminder: number | undefined;
  if (saved != null && (changed || destinationKey(compatible.saved) !== destinationKey(proposed.saved))) {
    reminder = manualChecks.length;
    manualChecks.push(`Open ${saved} directly with and without LegacyUrlSyntax. Check real bookmarks, reload and Back separately.`);
  }
  if (input.native != null) manualChecks.push('Test a native or modified click and inspect the rendered attribute in the deployed document.');
  if (after.attempt.kind !== 'match' && after.attempt.page) {
    manualChecks.push('Start here, not at the URL directory. A relative path searches this page, not its siblings. Check cancellation and any error handler.');
  } else if (input.placement?.parent != null && input.placement.children.length === 0) {
    manualChecks.push('Check the displayed page in the intended build. No implicit sibling or host-relative page rule is assumed.');
  }
  return { input, candidate, before, after, legacy, differences, reminder, row: { ...base, status: open ? 'unknown' : changed ? 'changed' : 'unchanged',
    before: before.outcome, after: proposed, legacy: compatible, reason, alternatives: [], manualChecks } };
}

/** Extra site-review evidence is detached before this private analysis is retired.
 * Do not compare public spellings or declaration spans to decide route identity. */
export interface RouterMigrationSiteEvidence {
  readonly differences: readonly SemanticRouterMigrationDifference[];
  readonly history: readonly string[];
  /** A generic placement reminder superseded by the explicit entry readings. */
  readonly reminder?: number;
}

function siteEvidence(review: MigrationReview, target: SemanticRouterMigrationTarget): RouterMigrationSiteEvidence {
  const { row, before, after, legacy, differences = [] } = review;
  const history: string[] = [];
  if (!before || !after || !legacy) return { differences, history };
  const old = before.outcome;
  if (!before.enter) return { differences, history };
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
    const previous = before.enter?.(address);
    const proposed = after.enter?.(address);
    const compatible = legacy.enter?.(address);
    if (row.status === 'unchanged' && previous && proposed && compatible && before.attempt.kind === 'match'
      && previous.config === before.attempt.config && sameMount(compatible, previous)
      && destinationKey(previous.destination) === destinationKey(compatible.destination)
      && destinationKey(previous.destination) === destinationKey(old.destination)) continue;
    const role = address === old.href ? address === old.address ? 'href and written URL' : 'href' : 'written URL';
    const name = target === CANDIDATE_PROFILE ? '2.0 candidate' : isFullPreview(target) ? '2.0 preview' : '#2595';
    const entry = (effect: Effect, match?: Match | null) => effect.misses?.(address) ? 'no matching route' : describe(match?.destination);
    history.push(`Reopen old ${role} ${address}: active → ${entry(before, previous)}; ${name} → ${entry(after, proposed)}; with LegacyUrlSyntax → ${entry(legacy, compatible)}.`);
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
    || input.native != null || input.bound || input.companionParams || input.compound || generator(input)
    || input.queryParams != null || input.bindingError) return null;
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

function tryProposal(resolver: NavigationResolver, review: MigrationReview, candidate: Proposal) {
  const { input, before, row } = review;
  if (!before?.outcome.destination || row.status === 'unknown') return null;
  const replacement = evaluate(resolver, candidate.apply(review.candidate ?? input), 'proposal');
  const viewport = before.outcome.destination.viewport;
  const dropsSuffix = viewport != null && viewport !== 'default' && replacement.outcome.address != null
    && before.outcome.address === replacement.outcome.address + '@' + viewport;
  const valid = sameDestination(before, replacement) && replacement.uncertain == null
    && (dropsSuffix || before.outcome.address === replacement.outcome.address);
  return { valid, dropsSuffix, replacement, changesHref: before.outcome.href !== replacement.outcome.href };
}

/** Never recommend a replacement for one mount based only on what it preserves there. */
function alternatives(resolver: NavigationResolver, group: readonly MigrationReview[]): readonly SemanticRouterMigrationRow[] {
  const candidates = group.map(proposal).filter((value): value is Proposal => value != null);
  const accepted: SemanticRouterMigrationAlternative[] = [];
  let conflict: string | null = null;
  for (const candidate of new Map(candidates.map(value => [value.value, value])).values()) {
    let changesHref = false;
    let dropsViewport = false;
    const valid = group.every(review => {
      const trial = tryProposal(resolver, review, candidate);
      if (!trial) return false;
      const { replacement } = trial;
      const prior = review.before?.outcome.destination;
      const next = replacement.outcome.destination;
      if (!trial.valid && prior && next && replacement.uncertain == null && next.component !== prior.component) {
        conflict = `In ${review.row.placement ?? 'another placement'}, “${candidate.value}” selects ${next.component} instead of ${prior.component}.`;
      }
      dropsViewport ||= trial.dropsSuffix;
      changesHref ||= trial.changesHref;
      return trial.valid;
    });
    if (valid) accepted.push({ value: candidate.value,
      preserves: (isFullPreview(resolver.index.target) ? 'On the 2.0 preview only' : 'On #2595 only') + '; not a verified source edit. ' + (dropsViewport
        ? 'Keeps the planned destination, viewport and parameters in every evaluated placement.'
        : 'Keeps the planned destination, parameters and written address in every evaluated placement.'),
      tradeoff: dropsViewport
        ? 'Drops the viewport suffix from the written address' + (changesHref ? ' and changes the rendered href.' : '.') + ' Check old bookmarks separately.'
        : changesHref ? 'Changes the rendered href. It does not repair previously shared URLs.'
        : 'Review only. Verify activation and historical URLs separately.' });
  }
  // Placement reasons are searchable. Do not copy every sibling's name into
  // every result; keep the counterexample in the manual checks and full review.
  const disagreement = candidates.length > 0 && accepted.length === 0 && group.length > 1;
  return group.map(({ row }) => {
    if (row.status !== 'changed') return row;
    if (disagreement) {
      return { ...row, reason: row.reason + ` No shared alternative is proved across all ${group.length} placements.`,
        manualChecks: [...row.manualChecks, conflict ?? 'Review each mount before changing this shared source.'] };
    }
    return { ...row, alternatives: accepted };
  });
}

/** The historical cursor promises a concrete alternative href. Keep it only
 * for a single placement with no second id shadowing the written path. */
export function assessRouterAttribute(
  store: KernelStore, app: AureliaAppWorldProjectEmission, resource: TemplateResourceRuntimeAnalysisEmission,
  attribute: ProductHandle, target: SemanticRouterMigrationTarget,
) {
  const index = new MigrationContexts(store, app, target);
  const inputs = [...templateMigrationInputs(index, { resource, attribute })];
  if (inputs.length !== 1) return null;
  collectGuardNavigation(store, app, undefined, index.guardOwners);
  const resolver = new NavigationResolver(index);
  const review = assess(resolver, inputs[0]!);
  const { before, after } = review;
  const candidate = target === 'redesign-2595' ? proposal(review) : null;
  const shadow = before?.attempt.kind === 'match' && before.enter?.(before.outcome.address)?.config !== before.attempt.config;
  if (candidate && before && after && !shadow && !sameDestination(before, after)) {
    const trial = tryProposal(resolver, review, candidate);
    const href = trial?.replacement.outcome.href;
    if (trial?.valid && href) {
      const preserves = trial.changesHref
        ? 'Preserve the planned destination on the proposal, not the original href.'
        : 'Preserve the planned destination and rendered href on the proposal.';
      return { review, shadow, alternative: { value: candidate.value, href, preserves } };
    }
  }
  return { review, shadow, alternative: null };
}

/** Read-only, on one committed analysis. The target changes routing rules,
 * never the live registration, installed graph or ordinary diagnostics. */
export function collectRouterMigrationRows(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission,
  signal: AbortSignal | undefined,
  target: SemanticRouterMigrationTarget,
  evidence?: Map<SemanticRouterMigrationRow, RouterMigrationSiteEvidence>,
  candidate?: MigrationWorld,
): readonly SemanticRouterMigrationRow[] {
  const { groups, proposed } = collectMigrationGroups(store, app, signal, target, undefined, candidate);
  return [...groups.values()].flatMap(group => {
    const rows = alternatives(proposed, group);
    if (evidence) rows.forEach((row, i) => evidence.set(row, siteEvidence(group[i]!, target)));
    return rows;
  });
}

/** The edit planner consumes the same unfiltered, unabridged semantic inputs
 * as the review. It never interprets the text of an inventory alternative. */
export function collectMigrationGroups(
  store: KernelStore, app: AureliaAppWorldProjectEmission, signal: AbortSignal | undefined,
  target: SemanticRouterMigrationTarget, selected?: SemanticRouterMigrationRow['source'], candidate?: MigrationWorld,
) {
  const index = new MigrationContexts(store, app, target, signal, selected);
  const resolver = new NavigationResolver(index);
  const groups = new Map<string, MigrationReview[]>();
  const proposed = candidate ? new NavigationResolver(
    new MigrationContexts(candidate.store, candidate.app, target, signal, selected),
  ) : resolver;
  function add(input: MigrationInput, paired?: MigrationInput) {
    const key = sourceKey(input);
    const group = groups.get(key) ?? [];
    group.push(assess(resolver, input, proposed, paired));
    groups.set(key, group);
  }
  // The historical overlays intentionally share the active compiler. A
  // full target must rediscover every input on its own compiler products.
  if (!candidate) {
    for (const input of allInputs(index)) add(input);
  } else {
    const active = byPlacement(index);
    const next = byPlacement(proposed.index);
    for (const [key, inputs] of active) {
      const matches = next.get(key);
      const other = inputs.length === 1 && matches?.length === 1 ? matches[0] : null;
      for (const input of inputs) {
        if (other && input.text === other.text && input.excluded === other.excluded
          && (!input.placement || index.placement(input.placement))) {
          add(input, other);
        } else {
          add(unpaired(input, 'The same owner, operation and unique placement were not confirmed by the target compiler.'));
        }
      }
      next.delete(key);
    }
    for (const inputs of next.values()) {
      for (const input of inputs) {
        // Never re-use a proposed kernel handle in the active world.
        add(unpaired({ ...input, options: null, placement: null, ownerIdentity: null },
          'Only the target compiler located this placement. Check ownership and the active template.'));
      }
    }
  }
  return { groups, resolver, proposed };
}

export interface MigrationWorld {
  readonly store: KernelStore;
  readonly app: AureliaAppWorldProjectEmission;
}

function sourceKey(input: MigrationInput) {
  const { source } = input;
  return JSON.stringify([source.filePath, source.start, source.end, input.kind, input.operation]);
}

function* allInputs(index: MigrationContexts) {
  // The imperative pass indexes guard declarations for both kinds of site.
  for (const inputs of [imperativeInputs(index), templateMigrationInputs(index)]) {
    for (const input of inputs) {
      index.signal?.throwIfAborted();
      yield input;
    }
  }
}

function byPlacement(index: MigrationContexts) {
  const rows = new Map<string, MigrationInput[]>();
  for (const input of allInputs(index)) {
    const key = JSON.stringify([sourceKey(input), input.ownerSource, index.placement(input.placement)?.key]);
    const bucket = rows.get(key) ?? [];
    bucket.push(input);
    rows.set(key, bucket);
  }
  return rows;
}

function unpaired(input: MigrationInput, reason: string): MigrationInput {
  return { ...input, excluded: 'gap', reason };
}
