import path from 'node:path';
import {
  SemanticRuntimeAnswerResult,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticRouterMigrationCounts,
  type SemanticRouterMigrationEntry,
  type SemanticRouterMigrationKind,
  type SemanticRouterMigrationOutcome,
  type SemanticRouterMigrationSource,
  type SemanticRouterMigrationStatus,
  type SemanticRouterMigrationTarget,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { oneLine, outcomeLines } from '../router-migration.js';

interface RouterTaskInput {
  readonly workspaceRoot: string;
  readonly compareTo: SemanticRouterMigrationTarget;
  readonly filePath?: string;
  readonly offset?: number;
  readonly kind?: SemanticRouterMigrationKind;
  readonly status?: SemanticRouterMigrationStatus;
  readonly siteId?: string;
  readonly rowId?: string;
  readonly page?: SemanticRuntimePageInput;
}

const defaultSize = 5;
const pagePolicy = { maxSize: 8, maxRowsJsonBytes: 32 * 1024 };

function counts(label: string, c: SemanticRouterMigrationCounts): string {
  return `${label}: ${c.rows} placements / ${c.sites} sites; ${c.changed} changed, ${c.unchanged} unchanged, `
    + `${c.unknown} unknown, ${c.notOurs} not ours, ${c.gap} gaps.`;
}

/** Present SR's placement page as authored decisions. Context rows are never
 * counted as selected rows, or consumed from the caller's continuation. */
export function routerTask(
  context: ManagedSemanticWorkspaceOperationContext,
  projectKey: string,
  input: RouterTaskInput,
): { answer: SemanticRuntimeAnswer<unknown>; text: string } {
  const { workspaceRoot, compareTo, filePath, offset, kind, status, siteId, rowId, page } = input;
  if (offset != null && filePath == null) throw new TypeError('An offset requires filePath.');
  const scope = { projectKey, target: compareTo, inquiryProfile: 'mcp-orientation' } as const;
  const answer = context.runtime.routerMigration({
    ...scope, kind, status, siteId, rowId, pagePolicy,
    source: filePath == null ? undefined : { filePath, offset },
    page: { size: page?.size ?? defaultSize, cursor: page?.cursor },
  });
  const { rows, ...inventory } = answer.value;
  const { totals, selected, pageCounts, revision, targetRevision, activeProfile, manualChecks } = inventory;
  const restart = 'Restart without IDs or a cursor after edits. An empty result does not verify compatibility.';
  if (answer.result !== SemanticRuntimeAnswerResult.Answered) {
    return {
      answer: { ...answer, value: { ...inventory, sites: [], guidance: restart, nextCall: null } },
      text: oneLine(`${answer.result}: ${answer.summary} ${restart}`),
    };
  }
  const nextCall = answer.page?.nextCursor == null ? null : {
    name: 'aurelia_router_migration',
    arguments: {
      workspaceRoot, projectKey, compareTo, filePath, offset, kind, status, siteId, rowId,
      page: { size: answer.page.size || defaultSize, cursor: answer.page.nextCursor },
    },
  };
  const detail = siteId != null || rowId != null;
  const file = (name: string) => path.relative(workspaceRoot, name).split(path.sep).join('/');
  const location = (source: SemanticRouterMigrationSource) => `${file(source.filePath)}@${source.start}..${source.end}`;
  const lines = [
    `Saved projectKey=${projectKey} · ${inventory.projectRoot} · coverage=${answer.coverage}`,
    `Active: ${activeProfile} → proposal only: ${compareTo} at ${targetRevision}`,
    counts('Project', totals),
    counts('Selected', selected) + ` Page: ${pageCounts.rows} placements / ${pageCounts.sites} sites.`,
    'Workspace-relative paths @ UTF-16 start..end (exclusive). A site can span statuses and pages.',
  ];

  function placement(row: SemanticRouterMigrationEntry, neighbor: boolean) {
    const full = detail && !neighbor;
    const { id, status, owner, ownerSource, placement, placementSource, registration, installedVersion, activeProfile,
      before, after, legacy, reason, alternatives, manualChecks, omissions } = row;
    lines.push(
      `  ${neighbor ? 'Related (outside page) ' : ''}[${status}] ${owner ?? '?'} · ${placement ?? '?'}`
        + ` · installed=${installedVersion ?? '?'} active=${activeProfile ?? '?'} · rowId=${id}`,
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
        lines.push(`  ${label} [${disposition}]: ${summary}`);
        return { disposition, summary };
      }
      const display = { ...value };
      for (const key of ['destination', 'copied', 'saved', 'reload'] as const) {
        const target = value[key];
        if (target?.declaration) {
          const declaration = { ...target.declaration, filePath: file(target.declaration.filePath) };
          display[key] = { ...target, declaration };
        }
      }
      lines.push(...outcomeLines(label, display).map(line => '  ' + line));
      return value;
    }
    const same = after != null && legacy != null && JSON.stringify(after) === JSON.stringify(legacy);
    const original = outcome('Before', before);
    const proposed = outcome(same ? 'After + LegacyUrlSyntax' : 'After', after);
    const result = {
      id, status, owner, placement, installedVersion, activeProfile, reason,
      ...(full ? { ownerSource, placementSource, registration } : {}),
      before: original, after: proposed, legacy: same ? proposed : outcome('LegacyUrlSyntax', legacy),
      alternatives, manualChecks, omissions,
    };
    for (const option of alternatives) {
      lines.push(`  Review ${JSON.stringify(option.value)}: ${option.preserves} ${option.tradeoff}`);
    }
    for (const check of manualChecks) if (check !== reason) lines.push('  Check: ' + check);
    if (omissions.length) lines.push('  Omitted or abbreviated: ' + omissions.join(', '));
    return result;
  }

  const groups = new Map<string, SemanticRouterMigrationEntry[]>();
  for (const row of rows) {
    const group = groups.get(row.siteId) ?? [];
    group.push(row);
    groups.set(row.siteId, group);
  }
  let contextBytes = 16 * 1024;
  const sites = [...groups].map(([key, group]) => {
    const { source, operation, kind, text } = group[0]!;
    let siteCounts: SemanticRouterMigrationCounts | undefined;
    const related: SemanticRouterMigrationEntry[] = [];
    // A status or exact-row filter can hide a counterexample. Read only the
    // first bounded page of each distinct site; never walk the inventory.
    if (totals.rows > totals.sites && (status != null || rowId != null || selected.rows > rows.length)) {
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
  const guidance = (sites.length
    ? 'For full evidence repeat with workspaceRoot, projectKey, compareTo and only siteId (all placements) or rowId (one). '
    : selected.rows === 0 ? 'No selected placements. Check coverage and filters. ' : '')
    + restart;
  lines.push(...manualChecks, guidance);
  if (nextCall) lines.push('Next call: ' + JSON.stringify(nextCall));
  return {
    answer: { ...answer, value: { ...inventory, sites, guidance, nextCall } },
    text: lines.map(oneLine).join('\n'),
  };
}
