import path from 'node:path';
import type {
  SemanticRouterMigrationEdit as Edit, SemanticRouterMigrationEditOutcome as Outcome, SemanticRouterMigrationOutcome as OutcomeBase,
  SemanticRouterMigrationEditPlacement as PlacementReview, SemanticRouterMigrationEntry as Entry,
  SemanticRouterMigrationSource as Source,
} from '../api/router-migration.js';
import { isHostPathWithin, sameHostPath } from '../boot/host-files.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { CANDIDATE_PROFILE, isFullPreview, type SemanticFrameworkPackage, type SemanticRouterMigrationTarget } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import { readTypeSystemProjectDiagnostics } from '../type-system/diagnostics.js';
import { collectMigrationGroups, type MigrationReview, type MigrationWorld } from './migration.js';
import type { Placement } from './migration-context.js';
import { generator, previousEntries, type Effect } from './migration-effect.js';
import type { Match, NavigationResolver } from './migration-resolution.js';
import { routerEditEntryProblem } from './router-package.js';

interface EffectProof {
  readonly outcome: Outcome;
  readonly rootTable: boolean;
  readonly target: string | null;
  readonly copy: string | null;
  readonly reload: string | null;
}

interface PlacementProof {
  readonly key: string;
  readonly form: 'explicit route field' | 'component instruction' | 'plain string' | 'replacement';
  readonly rowId: string;
  readonly before: EffectProof;
  readonly after: EffectProof;
  readonly legacy: EffectProof;
}

export interface MigrationEditRefusal {
  readonly reason: string;
  readonly placements: readonly PlacementProof[];
}

export interface MigrationEditProof {
  readonly physicalSource: string;
  readonly packageInputs: readonly string[];
  readonly edit: Edit;
  readonly placements: readonly PlacementProof[];
  readonly errors: readonly string[];
}

export interface MigrationEditDecision {
  readonly reason: string;
  readonly preserves: readonly string[];
  readonly tradeoffs: readonly string[];
  readonly manualChecks: readonly string[];
  readonly placements: readonly PlacementReview[];
}

/** Accept literal spellings only after semantic selection. In particular don't
 * edit a constant, spread, alias, computed property, escape or shared wrapper. */
function replacement(review: MigrationReview): string | null {
  const { input, before } = review;
  const match = before?.attempt;
  if (match?.kind !== 'match') return null;
  const { text, value } = input;
  if (value.kind !== 'string' && value.kind !== 'object') return null;
  const token = value.value;
  const id = match.destination.match === 'id';
  // Paths in identity slots, old viewport suffixes and RC parameter notation
  // can be spelled as the actual resolved path instead. A slash in a literal
  // route id is not evidence that the route was reached by path.
  // RC parses the query on an explicit template string, but not on an
  // instruction object's component. Preserve a simple literal suffix verbatim.
  const tail = input.slot === 'route' && !input.bound && match.destination.match === 'path'
    && token.startsWith(match.path) ? token.slice(match.path.length) : '';
  const query = /^\?[\w-]+=[\w.-]+(?:#[\w.-]+)?$/u.test(tail) ? tail : '';
  const path = match.path + query;
  const plain = /^[\w-]+(?:\/[\w-]+)*$/u;
  const syntax = /^(?:\.{1,2}\/)*[\w-]+(?:\/[\w-]+)*(?:\([\w-]+=[\w-]+(?:,[\w-]+=[\w-]+)*\))?(?:@[\w-]+)?$/u;
  if (!syntax.test(query ? match.path : token) || !plain.test(match.path)) return null;
  const byId = id && !token.includes('@') && !token.includes('(');
  if (input.kind === 'template') {
    // Replace the exact carrier. Preserve spacing, quote style and any source
    // around it. The next compiler pass must rediscover the edited attribute.
    const attribute = /^(load|href)(\.bind)?(\s*=\s*)(["'])([^\r\n]*)\4$/u.exec(text);
    if (!attribute || attribute[1] !== input.operation) return null;
    const [, name, command, equals, quote, literal] = attribute;
    const inner = quote === '"' ? "'" : '"';
    if (value.kind === 'string') {
      if (command) {
        if (literal !== inner + token + inner) return null;
      } else if (input.slot === 'route' ? !/^route\s*:\s*/u.test(literal!)
        || literal!.replace(/^route\s*:\s*/u, '') !== token : literal !== token) return null;
    } else {
      if (!command || value.slot !== 'component' || !singleComponent(literal!, token)) return null;
    }
    const identity = byId && (name === 'href' || command)
      ? '{ component: ' + inner + token + inner + ' }' : 'route: ' + token;
    const next = byId ? identity : command ? inner + path + inner : path;
    return name + (command || (name === 'href' && byId) ? '.bind' : '') + equals! + quote! + next + quote!;
  }
  if (value.kind === 'object') {
    if (value.slot !== 'component' || !singleComponent(text, token) || byId) return null;
    const quote = text.includes('"') ? '"' : "'";
    return quote + path + quote;
  }
  const quote = text[0];
  if ((quote !== '"' && quote !== "'" && quote !== '`') || text !== quote + token + quote) return null;
  if (!byId) return quote + path + quote;
  const object = '{ component: ' + text + ' }';
  return input.kind === 'guard' ? '(' + object + ')' : object;
}

function singleComponent(text: string, value: string): boolean {
  const parsed = /^\{\s*component\s*:\s*(["'])([^"']+)\1\s*,?\s*\}$/u.exec(text);
  return parsed?.[2] === value;
}

function limitation({ row, input, before }: MigrationReview): string | null {
  if (row.status === 'not-ours' || row.status === 'gap') return row.reason;
  if (input.contract) return 'The receiver is a caller-supplied service, not a proved registration.';
  if (generator(input)) return 'Path generation does not establish a click. Check how the caller handles the value, timing and errors.';
  if (input.compound || input.companionParams || input.customAttribute) {
    return 'Keep context, parameters, active state and custom output options together. A simple replacement could discard them.';
  }
  if (input.editProblem) return input.editProblem;
  if (row.status === 'unknown') return row.reason;
  if (input.native != null) return 'The browser or host controls this interaction; a router change is not proved.';
  if (input.kind === 'imperative' && input.operation !== 'load') return 'This method is not a navigation dispatch.';
  if (row.activeProfile !== '2.0.0-rc.2' || row.installedVersion !== '2.0.0-rc.2') {
    return 'A change requires installed and active RC.2 rules at the effective router registration.';
  }
  if (before?.attempt.kind !== 'match' || !row.before?.address) return 'There is no successful original destination to preserve.';
  if (before.attempt.redirected) return 'A redirect is not an explicit destination. Check the redirect and the final address.';
  if (before.attempt.implicit) return 'This navigation includes a default child selected by empty id. Review its parent, guard and written URL together.';
  if (before.attempt.destination.match === 'fallback') return 'A fallback is not a proved author-selected route.';
  if (!row.registration || !input.placement || !input.ownerSource) return 'The source owner or registration is not anchored in this project.';
  if (input.value.kind === 'array') return 'Arrays have distinct dispatch and viewport ordering. Review the complete instruction.';
  if ((input.value.kind === 'object' || input.value.kind === 'component')
    && (input.value.hasParams || input.value.hasChildren || input.value.viewport || input.value.children?.length
      || Object.keys(input.value.params ?? {}).length)) {
    return 'Preserve the complete instruction tree, parameter values and viewport request; a scalar replacement is not proved.';
  }
  return null;
}

// Handles are private to each analysis. Join mounts across the one edit by
// their source coordinates in the original document, not a friendly label.
function original(source: Source | null | undefined, edit?: Edit): Source | null {
  if (!source) return null;
  if (!edit || source.filePath !== edit.source.filePath) return source;
  const end = edit.source.start + edit.newText.length;
  const offset = (n: number) => n >= end ? n - edit.newText.length + edit.oldText.length : n;
  return { filePath: source.filePath, start: offset(source.start), end: offset(source.end) };
}

function ancestry(resolver: NavigationResolver, scope: Placement, edit?: Edit): readonly unknown[] {
  const mounts = [];
  for (let cursor: Placement | null = scope; cursor; cursor = cursor.parent) {
    mounts.push([original(resolver.index.source(cursor.owner.sourceAddressHandle), edit), cursor.owner.paths, cursor.owner.id]);
  }
  return mounts;
}

function targetKey(resolver: NavigationResolver, match: Match | null, edit?: Edit): string | null {
  if (!match) return null;
  const anchor = original(resolver.index.source(match.config.sourceAddressHandle), edit);
  if (!anchor || match.config.component?.resolvedIdentityHandle == null) return null;
  const { component, viewport, parameters } = match.destination;
  return JSON.stringify([ancestry(resolver, match.selected, edit), anchor, match.config.paths, component, viewport,
    Object.entries(parameters).sort(([a], [b]) => a.localeCompare(b))]);
}

function effectProof(
  resolver: NavigationResolver, effect: Effect, old: OutcomeBase, edit?: Edit,
): EffectProof {
  const { attempt, outcome, enter } = effect;
  // A proposal is inspected before the edit exists in the editor. A route
  // declaration later in the same TS file must still point to current text.
  const atSource = (value: Outcome['destination'] | undefined) => value == null ? null
    : { ...value, declaration: original(value.declaration, edit) };
  const { previousHref, previousAddress, saved, summary } = previousEntries(effect, old);
  return {
    outcome: {
      ...outcome, destination: atSource(outcome.destination), copied: atSource(outcome.copied),
      reload: atSource(outcome.reload), saved: atSource(saved),
      previousHref: atSource(previousHref), previousAddress: atSource(previousAddress), summary,
    },
    rootTable: attempt.kind === 'match' && attempt.selected.parent == null,
    target: targetKey(resolver, attempt.kind === 'match' ? attempt : null, edit),
    copy: targetKey(resolver, enter?.(outcome.href) ?? null, edit),
    reload: targetKey(resolver, enter?.(outcome.address) ?? null, edit),
  };
}

function sameSource(a: Source | null | undefined, b: Source | null | undefined): boolean {
  return a == null ? b == null : a.filePath === b?.filePath && a.start === b.start && a.end === b.end;
}

function sourceErrors(app: AureliaAppWorldProjectEmission, source: Source, edit?: Edit): string[] {
  if (/\.html?$/iu.test(source.filePath)) return [];
  // A changed overload or inferred guard return type can invalidate a caller
  // in another file even if the command's own file still checks cleanly.
  return readTypeSystemProjectDiagnostics(app.typeSystem).flatMap(diagnostic => {
    if (diagnostic.category !== 'error') return [];
    const site = diagnostic.source;
    const location = site ? original({ filePath: site.fileName, start: site.start, end: site.end }, edit) : null;
    return [JSON.stringify([diagnostic.code, diagnostic.message, location])];
  }).sort();
}

/** Project detached, source-addressed facts while the private checker and
 * placement products are live. Only the exact proposed text can be replayed. */
export function inspectMigrationSite(
  store: KernelStore, app: AureliaAppWorldProjectEmission, entries: readonly Entry[],
  inspectEntry: (row: SemanticFrameworkPackage) => SemanticFrameworkPackage, target: SemanticRouterMigrationTarget,
  signal?: AbortSignal, edit?: Edit, candidate?: MigrationWorld,
): MigrationEditProof | MigrationEditRefusal | string {
  const first = entries[0]!;
  const source = edit ? { ...edit.source, end: edit.source.start + edit.newText.length } : first.source;
  // Lexical ownership is established by the inventory, but a directory
  // inside it may be a link. Respect an explicitly opened workspace alias;
  // below it, require the project and source to keep their relative paths.
  // Read through the generation so retargeting invalidates a warm proposal.
  const { workspaceRootDir, rootDir, inputGeneration: { host } } = app.project;
  const root = host.realpath(workspaceRootDir);
  const physicalSource = host.realpath(source.filePath);
  if (!isHostPathWithin(rootDir, workspaceRootDir) || !isHostPathWithin(source.filePath, rootDir)
    || !sameHostPath(host.realpath(rootDir), path.resolve(root, path.relative(workspaceRootDir, rootDir)))
    || !sameHostPath(physicalSource, path.resolve(root, path.relative(workspaceRootDir, source.filePath)))) {
    return 'The project or source resolves through a link inside this workspace. Open its actual folder and review again.';
  }
  if (isFullPreview(target) && candidate?.app.preTemplate.framework.profile !== target) {
    return 'Edit verification requires an independent target compiler on this capture.';
  }
  const { groups, resolver, proposed } = collectMigrationGroups(store, app, signal, target, source, candidate);
  const [group] = groups.values();
  if (groups.size !== 1 || !group || group.length !== entries.length) {
    return 'The compiler did not select the same single operation and all of its placements.';
  }
  const placements: PlacementProof[] = [];
  const seen = new Set<string>();
  const proposals = new Set<string>();
  for (const review of group) {
    signal?.throwIfAborted();
    const { input, row } = review;
    const blocked = limitation(review) ?? review.candidate?.editProblem;
    if (blocked != null) return blocked;
    if (row.operation !== first.operation || row.kind !== first.kind || !sameSource(source, row.source)
      || row.text !== (edit?.newText ?? first.text)) {
      return 'The authored operation is not an exact, isolated source span.';
    }
    const matches = entries.filter(entry => entry.owner === row.owner && entry.placement === row.placement
      && sameSource(entry.placementSource, original(row.placementSource, edit))
      && sameSource(entry.registration, original(row.registration, edit))
      && sameSource(entry.ownerSource, original(row.ownerSource, edit)));
    if (matches.length !== 1 || seen.has(matches[0]!.id)) {
      return 'The source maps to an ambiguous owner, registration or mount. Review every placement manually.';
    }
    const entry = matches[0]!;
    seen.add(entry.id);
    if (!entry.before || !review.before || !review.after || !review.legacy) return 'Incomplete comparison for this placement.';
    const before = effectProof(resolver, review.before, entry.before, edit);
    const after = effectProof(proposed, review.after, entry.before, edit);
    const legacy = effectProof(proposed, review.legacy, entry.before, edit);
    if (!edit && entry.status === 'changed'
      && (before.target !== after.target || before.outcome.address !== after.outcome.address)) {
      const proposed = replacement(review);
      if (proposed == null) return 'No literal replacement is proved. Check prefixes, bindings, escaping and structured options at this source.';
      if (proposed !== row.text) proposals.add(proposed);
    }
    placements.push({
      key: JSON.stringify([input.context, ancestry(resolver, input.placement!, edit)]),
      // Use the compiler/receiver interpretation of the trial, not the first
      // placement's suggestion or a spelling guessed from the old URL.
      form: input.slot === 'route' ? 'explicit route field'
        : input.value.kind === 'object' && input.value.slot === 'component' ? 'component instruction'
          : input.value.kind === 'string' ? 'plain string' : 'replacement',
      rowId: entry.id, before, after, legacy,
    });
  }
  if (!edit && proposals.size !== 1) {
    const named = placements.some(({ before }) => before.outcome.destination?.viewport !== 'default'
      && before.outcome.address !== before.outcome.href);
    return {
      placements,
      reason: proposals.size > 1 ? 'This shared source would require different changes in different placements.'
        : named ? 'The source already selects the record. Check old addresses: the previously written viewport suffix can become parameter data.'
        : 'No direct destination or written address can be repaired here. Check copied links, old addresses and reloads separately.',
    };
  }
  const files = new Set<string>();
  const inspect = (edge: SemanticFrameworkPackage) => {
    const checked = inspectEntry(edge);
    if (edge.runtimeFile) files.add(edge.runtimeFile);
    if (edge.manifest) {
      files.add(edge.manifest);
      for (const file of checked.build?.variantFiles ?? []) files.add(path.resolve(path.dirname(edge.manifest), file));
    }
    return checked;
  };
  for (const options of new Set(group.map(review => review.input.options))) {
    if (!options) return 'No verified router registration for this change.';
    const problem = routerEditEntryProblem(app, options, inspect);
    if (problem) return { placements, reason: problem };
  }
  return {
    edit: edit ?? { source, oldText: first.text, newText: [...proposals][0]! },
    physicalSource, packageInputs: [...files].sort(), placements, errors: sourceErrors(app, source, edit),
  };
}

function checkIssued(effect: EffectProof, label: string, rules: string): string | null {
  const { address, href, destination, copied, reload } = effect.outcome;
  if (effect.target == null || address == null) return `The replacement has no proved destination in ${label}.`;
  const link = href != null && effect.copy !== effect.target;
  if (!link && effect.reload === effect.target) return null;

  // Report the trial that failed. A second route can win by path alone
  // (for example after removing a repeated base), not just by id.
  const entry = link ? copied : reload;
  const url = link ? href : address;
  const sample = url.length <= 120 && !/[\u2028-\u202e\u2066-\u2069]/u.test(url) ? JSON.stringify(url) : '(URL omitted)';
  const action = link ? 'Opening the new link' : 'Reloading the written address';
  const difference = !entry || !destination ? 'has no verified match for the planned destination'
    : entry.component !== destination.component ? `could open ${entry.component} instead of ${destination.component}`
      : `does not establish the same mount, parameters and viewport for ${destination.component}`;
  // A matched id may itself have been derived from a path; it doesn't
  // explain which segments remained after the router stripped the base.
  const check = entry?.match === 'id'
    ? 'Check the deployed base path and whether a shadowing id wins after URL normalization.'
    : 'Check the deployed base path and route paths.';
  return `${action} ${sample} in ${label} on ${rules} ${difference}. ${check}`;
}

/** Describe the failed trial without returning rejected source as an edit.
 * A written URL is not the rendered href or proof of completed activation. */
function plannedDestination({ outcome, rootTable }: EffectProof): string {
  const name = outcome.destination?.component ?? 'route';
  const address = outcome.address == null ? '' : ` (written URL ${JSON.stringify(outcome.address)})`;
  return name + (rootTable ? ' at the app root' : '') + address;
}

/** All placements must preserve the original selected mount, parameters and
 * viewport. The only permitted address loss is an obsolete viewport suffix. */
export function verifyMigrationChange(
  entries: readonly Entry[], current: MigrationEditProof, edited: MigrationEditProof, target: SemanticRouterMigrationTarget,
): MigrationEditDecision | string {
  const freeze = isFullPreview(target);
  const name = target === CANDIDATE_PROFILE ? 'the 2.0 candidate' : freeze ? 'the 2.0 preview' : 'the #2595 proposal';
  const trialRules = { before: 'RC.2', after: name, legacy: name + ' with LegacyUrlSyntax' };
  if (!sameHostPath(current.physicalSource, edited.physicalSource)) return 'The physical source changed during review.';
  if (JSON.stringify(current.packageInputs) !== JSON.stringify(edited.packageInputs)) {
    return 'The replacement changes the registered package inputs. Verify this build before editing.';
  }
  if (JSON.stringify(current.errors) !== JSON.stringify(edited.errors)) {
    return 'The replacement changes TypeScript errors in this project. Check callers, overloads and guard return types before editing.';
  }
  const placements: PlacementReview[] = [];
  const tradeoffs = new Set<string>();
  for (const entry of entries) {
    const active = current.placements.find(row => row.rowId === entry.id);
    const trial = edited.placements.find(row => row.rowId === entry.id);
    const label = entry.placement ?? entry.owner ?? 'this placement';
    if (!active || !trial || active.key !== trial.key) return `The proposed change alters the context or mount of ${label}.`;
    const expected = active.before;
    if (!expected.target) return 'A resolved route declaration is required to compare destinations across the edit.';
    const view = expected.outcome.destination?.viewport;
    for (const arm of ['before', 'after', 'legacy'] as const) {
      const result = trial[arm];
      if (result.target !== expected.target) {
        const prefix = `In ${label} on ${trialRules[arm]}, the tested ${trial.form}`;
        const original = 'the original RC.2 destination ' + plannedDestination(expected);
        if (!result.target || !result.outcome.destination) {
          return `${prefix} cannot be verified against ${original}. ${result.outcome.summary}`;
        }
        const sameName = result.outcome.destination.component === expected.outcome.destination?.component;
        return `${prefix} would select ${plannedDestination(result)} instead of ${original}.`
          + (sameName ? ' The component name is the same, but the mount, parameters or viewport differ.' : '');
      }
      const problem = checkIssued(result, label, trialRules[arm]);
      if (problem) return problem;
      if (result.outcome.address !== expected.outcome.address) {
        if (!view || view === 'default' || result === trial.before
          || expected.outcome.address !== (result.outcome.address ?? '') + '@' + view) {
          return `The replacement changes the written address unexpectedly in ${label}.`;
        }
        tradeoffs.add('The corrected proposal drops the named viewport suffix from the written address.');
      }
      if (expected.outcome.href !== result.outcome.href) {
        tradeoffs.add('The rendered href changes. Compare copying the link before and after the edit, not just clicking it.');
      }
    }
    if (trial.after.outcome.previousAddress != null || trial.after.outcome.previousHref != null) {
      tradeoffs.add('This edit does not migrate saved addresses. LegacyUrlSyntax affects URL entry, not authored clicks.');
    }
    placements.push({
      rowId: entry.id, owner: entry.owner, placement: entry.placement ?? null, placementSource: entry.placementSource ?? null,
      before: active.before.outcome, after: active.after.outcome, legacy: active.legacy.outcome,
      editedBefore: trial.before.outcome, editedAfter: trial.after.outcome, editedLegacy: trial.legacy.outcome,
    });
  }
  return {
    reason: freeze ? `Keep the original navigation on RC.2 and ${name} (${target.slice(-10)}) in every assessed placement.`
      : 'Keep the original navigation on RC.2 and the corrected #2595 proposal in every assessed placement.',
    preserves: ['The planned route, parameters and viewport at every placement.', 'New links and reloads resolve to the planned route for the checked base (project index.html or assumed / unless configured).'],
    tradeoffs: [...tradeoffs],
    manualChecks: [
      'Test activation, Back, old links and bookmarks on both builds with the deployed base and URL configuration.',
      'This is a static comparison, not a target build or a promise about guards, server redirects or user history.',
    ],
    placements,
  };
}
