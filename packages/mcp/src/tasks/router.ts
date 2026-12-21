import path from 'node:path';
import {
  isRouterRedesignProfile,
  semanticFrameworkProfileLabel,
  SemanticRuntimeAnswerResult,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticRouterMigrationCounts,
  type SemanticRouterMigrationDestination,
  type SemanticRouterMigrationEditResult,
  type SemanticRouterMigrationEntry,
  type SemanticRouterMigrationKind,
  type SemanticRouterMigrationOutcome,
  type SemanticRouterMigrationSource,
  type SemanticRouterMigrationStatus,
  type SemanticRouterMigrationTarget,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { editReviewLines, oneLine, outcomeHeadline, outcomeLines, readRouterMigration, reviewSummary } from '../router-migration.js';
import { profileName } from '../framework-review.js';
import { taskWorkspace, type TaskWorkspace } from './scope.js';

export interface RouterTaskInput extends TaskWorkspace {
  readonly compareTo: SemanticRouterMigrationTarget;
  readonly filePath?: string;
  readonly offset?: number;
  readonly kind?: SemanticRouterMigrationKind;
  readonly status?: SemanticRouterMigrationStatus;
  readonly siteId?: string;
  readonly detail?: 'full';
  readonly rowId?: string;
  readonly page?: SemanticRuntimePageInput;
}

const pagePolicy = { maxSize: 8, maxRowsJsonBytes: 32 * 1024 };

// Leave room for scope, the decision and follow-up selectors on short
// clients. This only changes presentation, never admission or paging.
const inlinePlacementBytes = 7 * 1024;

// The site answer used to serialize the same declarations for every
// URL role and then repeat all three unedited readings in the rows.
// Keep each role distinct, even when two components have the same name.
function destination(target: SemanticRouterMigrationDestination | null | undefined, primary = false) {
  if (target == null) return target;
  const { component, id, match, parameters, viewport } = target;
  return {
    component, match,
    ...(primary ? { id } : {}),
    ...(viewport !== 'default' ? { viewport } : {}),
    ...(Object.keys(parameters).length ? { parameters } : {}),
  };
}

function reading(value: SemanticRouterMigrationOutcome | null) {
  if (!value) return null;
  const { disposition, summary, address, href, previousHref, previousAddress } = value;
  return {
    disposition, address, href, lookup: value.lookup,
    ...(disposition === 'planned' ? {} : { summary }),
    destination: destination(value.destination, true),
    copied: destination(value.copied), reload: destination(value.reload),
    ...(previousHref !== undefined || previousAddress !== undefined
      ? { previousHref: destination(previousHref), previousAddress: destination(previousAddress) }
      : { saved: destination(value.saved) }),
  };
}

function direct(value: SemanticRouterMigrationOutcome | null) {
  if (!value) return null;
  const { disposition, href, address, destination } = value;
  return { disposition, href, address, lookup: value.lookup, destination: destination && { component: destination.component } };
}

function preview(review: SemanticRouterMigrationEditResult, projection: 'roles' | 'direct') {
  const project = projection === 'roles' ? reading : direct;
  const { projectRoot: _root, totals: _totals, placements, ...decision } = review;
  return {
    ...decision,
    placements: placements.map(row => ({
      rowId: row.rowId, owner: row.owner, placement: row.placement,
      before: project(row.before), after: project(row.after), legacy: project(row.legacy),
      editedBefore: project(row.editedBefore), editedAfter: project(row.editedAfter), editedLegacy: project(row.editedLegacy),
    })),
  };
}

function count(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? '' : 's'}`;
}

function counts(label: string, c: SemanticRouterMigrationCounts): string {
  return `${label}: ${count(c.sites, 'site')}; ${count(c.rows, 'placement')} (${c.changed} changed, ${c.unchanged} unchanged, `
    + `${c.unknown} unknown, ${c.notOurs} not ours, ${count(c.gap, 'gap')}).`;
}

function isWholeSite({ siteId, filePath, kind, status, rowId }: RouterTaskInput) {
  return siteId != null && filePath == null && kind == null && status == null && rowId == null;
}

export function validateNavigation(input: RouterTaskInput) {
  if (input.offset != null && input.filePath == null) throw new TypeError('An offset requires filePath.');
  if (input.detail && (!isWholeSite(input) || input.page?.cursor != null)) {
    throw new TypeError('Use detail=full with siteId on an unfiltered first page.');
  }
}

/** Present SR's placement page as authored decisions. Context rows are never
 * counted as selected rows, or consumed from the caller's continuation. */
export function routerTask(
  context: ManagedSemanticWorkspaceOperationContext,
  projectKey: string,
  input: RouterTaskInput,
): { answer: SemanticRuntimeAnswer<unknown>; text: string } {
  const { workspaceRoot, compareTo, filePath, offset, kind, status, siteId, rowId, page } = input;
  const wholeSite = isWholeSite(input);
  const scope = { projectKey, target: compareTo, inquiryProfile: 'mcp-orientation' } as const;
  const { answer, editReview, site, next, guidance: advice } = readRouterMigration(context, {
    ...scope, kind, status, siteId, rowId, page,
    source: filePath == null ? undefined : { filePath, offset },
  }, pagePolicy);
  const { rows, ...inventory } = answer.value;
  const historical = isRouterRedesignProfile(compareTo);
  const scopeLabel = historical ? 'Router-only preview (#2595), not GA or a full framework review.'
    : `Navigation inventory only: ${semanticFrameworkProfileLabel(compareTo)}. Use view=rules for the full framework comparison.`;
  const summary = reviewSummary(editReview, `${scopeLabel} ${advice == null ? '' : 'Status counts are by placement. '}${answer.summary}`);
  const report = { area: 'routing', view: 'navigation', ...inventory, summary };
  const { totals, selected, pageCounts, revision, targetRevision, activeProfile, manualChecks } = inventory;
  if (advice == null) {
    return {
      answer: { ...answer, summary, value: { ...report, sites: [], guidance: null, nextCall: null, siteCall: null, proofCall: null, editReview: null } },
      text: oneLine(`${answer.result}: ${summary} Restart without IDs or a cursor.`),
    };
  }
  // A continuation that loses its view could open a rule assessment
  // instead. Preserve the existing shorthand for router-only overlays.
  const call = (selectors: Partial<RouterTaskInput>) => ({
    name: 'aurelia_migration', arguments: { ...taskWorkspace(input), projectKey, compareTo,
      ...(historical ? {} : { view: 'navigation' }), area: 'routing', ...selectors },
  });
  const nextCall = next && call({ filePath, offset, kind, status, siteId, rowId, page: next });
  const siteCall = site && call(site);
  // Dropping a filter should never change the inventory, even when the
  // selection is empty or the caller arrived through a whole-site trial.
  const projectCall = filePath || kind || status || siteId || rowId ? {
    name: 'aurelia_migration', arguments: { ...taskWorkspace(input), projectKey, compareTo, view: 'navigation' },
  } : null;
  // The navigation inventory is not the project rule report. In particular
  // lazy route setup can change even in an app without a single link.
  const rulesCall = siteId || rowId || page?.cursor ? null : {
    name: 'aurelia_migration', arguments: { ...taskWorkspace(input), projectKey, compareTo, view: 'rules' },
  };
  // Only project a decision the shared reader has already issued. A
  // proof request goes through the same inventory and whole-site checks.
  const review = !input.detail && editReview && editReview.status !== 'omitted' ? editReview : null;
  const decision = review && preview(review, 'roles');
  const proofCall = decision && call({ siteId: decision.siteId, detail: 'full', page: { size: pagePolicy.maxSize } });
  const summarizeRows = wholeSite && !input.detail && rows.length > 0 && (editReview?.status === 'omitted'
    || (!editReview && (page?.cursor != null || rows.length < selected.rows)));
  const detail = siteId != null || rowId != null;
  const file = (name: string) => path.relative(workspaceRoot, name).split(path.sep).join('/');
  const location = (source: SemanticRouterMigrationSource) => `${file(source.filePath)}@${source.start}..${source.end}`;
  const lines: string[] = [];
  const unpaired = new Map<string, SemanticRouterMigrationEntry>();

  function placement(row: SemanticRouterMigrationEntry, neighbor: boolean) {
    const full = detail && !neighbor && !summarizeRows;
    const { id, status, owner, ownerSource, placement, placementSource, registration, installedVersion, activeProfile,
      before, after, legacy, reason, alternatives, manualChecks, omissions } = row;
    lines.push(
      `  ${neighbor ? 'Related (outside page) ' : ''}[${status}] ${owner ?? '?'} · ${placement ?? '?'}`
        + ` · advertised router=${installedVersion ?? '?'} active=${profileName(activeProfile ?? '?')} · rowId=${id}`,
      '  ' + reason,
    );
    if (full) {
      lines.push(`  Owner: ${ownerSource ? location(ownerSource) : '?'}; placement: ${placementSource ? location(placementSource) : '?'}; `
        + `registration: ${registration ? location(registration) : '?'}`);
    }
    function outcome(label: string, value: SemanticRouterMigrationOutcome | null) {
      if (value == null) return null;
      const { disposition, summary } = value;
      if (!full) {
        lines.push('  ' + outcomeHeadline(label, value));
        const { href, address, previousHref, previousAddress } = value;
        if (summarizeRows) return direct(value);
        return { disposition, summary, lookup: value.lookup, href, address, previousHref, previousAddress };
      }
      lines.push(...outcomeLines(label, value, location).map(line => '  ' + line));
      return value;
    }
    const same = after != null && legacy != null && JSON.stringify(after) === JSON.stringify(legacy);
    const original = outcome('Saved · active', before);
    const proposed = outcome(same ? 'Saved · target with or without LegacyUrlSyntax' : 'Saved · target', after);
    const fallback = same ? proposed : outcome('Saved · target + LegacyUrlSyntax', legacy);
    if (!editReview && pageCounts.sites === 1) {
      for (const option of alternatives) {
        lines.push(`  Review ${JSON.stringify(option.value)}: ${option.preserves} ${option.tradeoff}`);
      }
    }
    for (const check of manualChecks) if (check !== reason) lines.push('  Check: ' + check);
    if (omissions.length) lines.push('  Omitted or abbreviated: ' + omissions.join(', '));
    const identity = { id, status, owner, placement, installedVersion, activeProfile, reason, alternatives, manualChecks, omissions };
    if (decision) {
      // A refusal before a trial can have no corresponding proof rows.
      if (!decision.placements.some(p => p.rowId === id)) unpaired.set(id, row);
      return identity;
    }
    return {
      ...identity, ...(full ? { ownerSource, placementSource, registration } : {}),
      before: original, after: proposed, legacy: fallback,
    };
  }

  const groups = new Map<string, SemanticRouterMigrationEntry[]>();
  for (const row of rows) {
    const group = groups.get(row.siteId) ?? [];
    group.push(row);
    groups.set(row.siteId, group);
  }
  // File, offset, kind and site select complete authored operations. Even a
  // singleton result can hide dissent under a placement-level status or rowId.
  const filteredPlacements = status != null || rowId != null;
  const pagedSharedSites = selected.rows > selected.sites && selected.rows > rows.length;
  let contextBytes = 16 * 1024;
  const sites = [...groups].map(([key, group]) => {
    const { source, operation, kind, text } = group[0]!;
    let siteCounts: SemanticRouterMigrationCounts | undefined;
    const related: SemanticRouterMigrationEntry[] = [];
    // A status or exact-row filter can hide a counterexample. Read only the
    // first bounded page of each distinct site; never walk the inventory.
    if (totals.rows > totals.sites && (filteredPlacements || pagedSharedSites)) {
      if (siteId != null && rowId == null && status == null) {
        siteCounts = selected;
      } else {
        const site = context.runtime.routerMigration({
          ...scope, siteId: key, page: { size: 3 }, pagePolicy: { maxRowsJsonBytes: 16 * 1024 },
        });
        if (site.result !== SemanticRuntimeAnswerResult.Answered || site.value.revision !== revision) {
          throw new Error('Router review changed. Restart without IDs or a cursor.');
        }
        siteCounts = site.value.selected;
        const shown = new Set(group.map(row => row.id));
        for (const candidate of site.value.rows) {
          if (shown.has(candidate.id)) continue;
          const bytes = Buffer.byteLength(JSON.stringify(candidate));
          if (bytes > contextBytes) continue;
          related.push(candidate);
          contextBytes -= bytes;
          if (related.length === 2) break;
        }
      }
    }
    const totalPlacements = siteCounts?.rows ?? group.length;
    const partial = group.length + related.length < totalPlacements;
    lines.push(`${location(source)} ${kind} ${operation} ${JSON.stringify(text)} · siteId=${key}`);
    if (totalPlacements > 1) {
      lines.push(`  Shared source: ${group.length + related.length}/${totalPlacements} placements shown. Check every mount before editing.`);
      if (partial && siteCounts) lines.push('  ' + counts('All placements here', siteCounts));
    }
    return {
      siteId: key, source, kind, operation, text, totalPlacements,
      ...(partial ? { siteCounts } : {}),
      placements: group.map(row => placement(row, false)),
      neighbors: related.map(row => placement(row, true)),
    };
  });
  lines.push(...manualChecks);
  // A pre-trial refusal carries its unedited readings on the site instead.
  // Keep those under the same display budget as the decision's paired rows.
  function withUnpaired(project: typeof reading | typeof direct) {
    if (!unpaired.size) return sites;
    return sites.map(site => ({
      ...site,
      placements: site.placements.map(item => {
        const row = unpaired.get(item.id);
        return row == null ? item : {
          ...item, before: project(row.before), after: project(row.after), legacy: project(row.legacy),
        };
      }),
    }));
  }
  // Never send just the first few mounts. Keep every trial arm and
  // the complete decision; defer URL detail together, not role by role.
  const compact = withUnpaired(reading);
  const wide = decision && Buffer.byteLength(JSON.stringify([decision.placements, compact])) > inlinePlacementBytes;
  const view = wide && review ? preview(review, 'direct') : decision ?? editReview;
  let guidance = (historical ? '' : 'Keep view=navigation for siteId, rowId and paging. ') + advice;
  if (decision) {
    guidance += wide
      ? ' Direct navigation only in the structured preview. Use proofCall for all URL roles and declarations before acting.'
      : ' Roles omit declarations, secondary IDs, default viewport and empty parameters. Use proofCall for full structured details.';
    guidance += ' Recheck old text. Names alone do not prove identity.';
  } else if (summarizeRows) {
    guidance += ' Direct navigation only in the structured rows. Keep compareTo and projectKey, replace filters with rowId for the full reading.';
  }
  const header = [
    scopeLabel,
    `${projectKey} · ${profileName(activeProfile)} → ${profileName(compareTo)} · coverage=${answer.coverage}`,
    ...(totals.sites === 0 ? ['No navigation sites observed. Verify registration and check route rules separately.'] : []),
    counts('Project', totals),
    counts('Selected', selected) + ` Page: ${count(pageCounts.rows, 'placement')} / ${count(pageCounts.sites, 'site')}.`,
    ...editReviewLines(editReview, location),
  ];
  const followUp = [
    ...(projectCall ? ['All project navigation: ' + JSON.stringify(projectCall)] : []),
    ...(rulesCall ? ['Project rules (including route setup; do not add counts): ' + JSON.stringify(rulesCall)] : []),
    ...(siteCall ? ['Site call: ' + JSON.stringify(siteCall)] : []),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
    ...(proofCall ? ['Proof call: ' + JSON.stringify(proofCall)] : []),
    'Workspace-relative paths @ UTF-16 start..end (exclusive). A site can span statuses and pages.',
    guidance,
    `Project: ${inventory.projectRoot} · target revision: ${targetRevision}`,
  ];
  // Show the evidence before long JSON selectors on a populated page.
  // On a totals-only page the caller needs the next action first.
  if (sites.length) lines.push(...followUp);
  else lines.unshift(...followUp);
  return {
    answer: { ...answer, summary, value: {
      ...report, guidance, projectCall, rulesCall, nextCall, siteCall, proofCall, editReview: view, sites: wide ? withUnpaired(direct) : compact,
    } },
    text: [...header, ...lines].map(oneLine).join('\n'),
  };
}
