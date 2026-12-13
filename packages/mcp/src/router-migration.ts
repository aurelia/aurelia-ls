import path from 'node:path';
import {
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  SemanticRuntimeAnswerResult,
  isRouterRedesignProfile,
  type SemanticRouterMigrationCounts,
  type SemanticRouterMigrationDestination,
  type SemanticRouterMigrationEntry,
  type SemanticRouterMigrationOutcome,
  type SemanticRouterMigrationRequest,
  type SemanticRouterMigrationResult,
  type SemanticRouterMigrationSource,
  type SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { aureliaMcpToolNames, type AureliaMcpProjectConfigurationsInput } from './tool-contracts.js';

const defaultSize = 5;

export interface AureliaMcpRouterMigration extends SemanticRouterMigrationResult {
  readonly view: 'router-migration';
  readonly guidance: string | null;
  readonly nextCall: {
    readonly name: typeof aureliaMcpToolNames.projectConfigurations;
    readonly arguments: AureliaMcpProjectConfigurationsInput;
  } | null;
}

function filters({ kind, status, owner, source, rowId, siteId }: AureliaMcpProjectConfigurationsInput) {
  // Direct TypeScript callers can supply a structurally compatible source
  // with extra range fields. Neither start nor end is a public selector.
  return {
    kind, status, owner, rowId, siteId,
    source: source == null ? undefined : { filePath: source.filePath, offset: source.offset },
  };
}

/** Keep migration selectors out of every other project view, including the default inventory. */
export function routerMigrationRequest(
  input: AureliaMcpProjectConfigurationsInput,
): SemanticRouterMigrationRequest | null {
  const { view, projectKey, compareTo, page } = input;
  const selection = filters(input);
  if (view !== 'router-migration') {
    if (Object.values(selection).some(field => field != null)) {
      throw new TypeError('kind, status, owner, source, rowId and siteId require view=router-migration.');
    }
    return null;
  }
  if (!projectKey?.trim() || !isRouterRedesignProfile(compareTo)) {
    throw new TypeError('view=router-migration requires a projectKey from aurelia_workspace_overview '
      + 'and an explicit compareTo: ' + SEMANTIC_ROUTER_MIGRATION_TARGETS.join(' or ') + '.');
  }
  if (input.sourceFilePaths != null) {
    throw new TypeError('For router migration use source.filePath, not sourceFilePaths.');
  }
  if (selection.source != null && !path.isAbsolute(selection.source.filePath)) {
    throw new TypeError('source.filePath must be an absolute path from a migration row.');
  }
  if (page?.cursor != null && page.cursor.length > 512) {
    throw new TypeError('Migration cursor too long. Restart without page.cursor.');
  }
  return {
    projectKey, target: compareTo, ...selection,
    page: { size: page?.size ?? defaultSize, cursor: page?.cursor },
  };
}

/** SR owns row selection, identities, freshness and limits. Only project
 * public callee arguments here; never turn a migration page into an app query. */
export function projectRouterMigration(
  input: AureliaMcpProjectConfigurationsInput,
  answer: SemanticRuntimeAnswer<SemanticRouterMigrationResult>,
): SemanticRuntimeAnswer<AureliaMcpRouterMigration> {
  const { value, page } = answer;
  const valid = answer.result === SemanticRuntimeAnswerResult.Answered;
  const nextCall = valid && page?.nextCursor != null ? {
    name: aureliaMcpToolNames.projectConfigurations,
    arguments: {
      workspaceRoot: input.workspaceRoot,
      projectRootHints: input.projectRootHints,
      excludedWorkspaceRoots: input.excludedWorkspaceRoots,
      projectKey: value.projectKey,
      view: 'router-migration',
      compareTo: value.target,
      ...filters(input),
      page: { size: page.size || defaultSize, cursor: page.nextCursor },
    },
  } as const : null;
  return {
    ...answer,
    value: {
      ...value,
      view: 'router-migration',
      nextCall,
      guidance: valid ? migrationGuidance(value, nextCall != null) : null,
    },
  };
}

function migrationGuidance(value: SemanticRouterMigrationResult, hasNext: boolean): string {
  const restart = 'After saving, restart without IDs or cursor. An empty result does not verify compatibility.';
  if (value.totals.rows === 0) return restart;
  if (value.selected.rows === 0) return 'No matches. Remove the filters to see other sites. ' + restart;
  if (value.pageCounts.rows === 0) return (hasNext
    ? 'Follow nextCall to inspect the selected rows. '
    : 'End of selected rows. ') + restart;
  return 'For this project and target, use rowId=rows[].id for one placement or siteId=rows[].siteId for all placements. '
    + 'Start that lookup without other filters or a cursor. '
    + 'Inspect every owner before acting on an alternative. ' + restart;
}

export function isRouterMigration(value: unknown): value is AureliaMcpRouterMigration {
  return value != null && typeof value === 'object' && 'view' in value && value.view === 'router-migration'
    && 'rows' in value && Array.isArray(value.rows);
}

function counts(label: string, c: SemanticRouterMigrationCounts): string {
  const s = c.sitesByStatus;
  return `${label}: ${c.rows} ${c.rows === 1 ? 'row' : 'rows'}, ${c.sites} ${c.sites === 1 ? 'site' : 'sites'}. `
    + `By kind: template ${c.template}, imperative ${c.imperative}, guard ${c.guard}. `
    + `Rows/sites: changed ${c.changed}/${s.changed}, unchanged ${c.unchanged}/${s.unchanged}, `
    + `unknown ${c.unknown}/${s.unknown}, not-ours ${c.notOurs}/${s.notOurs}, gap ${c.gap}/${s.gap}.`;
}

function location(source: SemanticRouterMigrationSource): string {
  return `${source.filePath}@${source.start}..${source.end}`;
}

function destination(value: SemanticRouterMigrationDestination): string {
  const { component, id, match, parameters, viewport, declaration } = value;
  return `${component} (match=${match}`
    + (id == null ? '' : ` id=${JSON.stringify(id)}`)
    + (viewport == null ? '' : ` viewport=${JSON.stringify(viewport)}`)
    + (Object.keys(parameters).length ? ` parameters=${JSON.stringify(parameters)}` : '')
    + ')'
    + (declaration == null ? '' : ` at ${location(declaration)}`);
}

export function outcomeLines(label: string, value: SemanticRouterMigrationOutcome): string[] {
  const lines = [`${label} [${value.disposition}]: ${value.summary}`];
  const addresses = [];
  if (value.href != null) addresses.push('rendered href=' + JSON.stringify(value.href));
  if (value.address != null) addresses.push('address=' + JSON.stringify(value.address));
  if (addresses.length) lines.push('  ' + addresses.join('; '));

  // Within just this outcome, print an identical destination (including
  // its declaration and parameters) once, retaining every way it is read.
  const destinations = new Map<string, { labels: string[]; target: SemanticRouterMigrationDestination }>();
  for (const key of ['destination', 'copied', 'saved', 'reload'] as const) {
    const target = value[key];
    if (target == null) continue;
    const identity = JSON.stringify(target);
    const group = destinations.get(identity) ?? { labels: [], target };
    group.labels.push(key === 'destination' ? 'target' : key);
    destinations.set(identity, group);
  }
  for (const { labels, target } of destinations.values()) {
    lines.push('  ' + labels.join(' + ') + ': ' + destination(target));
  }
  return lines;
}

function entryLines(row: SemanticRouterMigrationEntry): string[] {
  const lines = [
    `[${row.status}] ${row.kind} ${row.operation} ${JSON.stringify(row.text)} at ${location(row.source)}`,
    `rowId=${row.id} siteId=${row.siteId}`,
    `Owner: ${row.owner ?? 'unresolved'}${row.ownerSource == null ? '' : ' at ' + location(row.ownerSource)}; `
      + `placement: ${row.placement ?? 'unspecified'}${row.placementSource == null ? '' : ' at ' + location(row.placementSource)}.`,
    `Registration: ${row.registration == null ? 'not established' : location(row.registration)}; installed: ${row.installedVersion ?? 'unresolved'}; active: ${row.activeProfile ?? 'unresolved'}.`,
    'Reason: ' + row.reason,
  ];
  if (row.before != null) lines.push(...outcomeLines('Before', row.before));
  if (row.after != null) lines.push(...outcomeLines('After', row.after));
  if (row.legacy != null) lines.push(...outcomeLines('With LegacyUrlSyntax', row.legacy));
  for (const option of row.alternatives) {
    lines.push(`Alternative: ${JSON.stringify(option.value)}. Preserves: ${option.preserves} Trade-off: ${option.tradeoff}`);
  }
  for (const check of row.manualChecks) lines.push('Check: ' + check);
  if (row.omissions.length) lines.push('Omitted evidence: ' + row.omissions.join('; '));
  return lines;
}

// Project text must not introduce a second rowId or Next call line. JSON
// also permits literal U+2028/U+2029, so escape those even in the call.
export function oneLine(line: string): string {
  return line.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function routerMigrationText(report: AureliaMcpRouterMigration): string {
  if (report.guidance == null) {
    return 'Restart this migration review without stale IDs or a page cursor.';
  }
  return [
    `Saved project: ${report.projectRoot} (projectKey=${report.projectKey}). Active profile: ${report.activeProfile}.`,
    `Proposal only: compareTo=${report.target} at ${report.targetRevision}. Inventory revision: ${report.revision}.`,
    counts('Project', report.totals),
    counts('Selected', report.selected),
    counts('This page', report.pageCounts),
    'A site can appear under multiple statuses. Locations are half-open UTF-16 offsets.',
    ...report.manualChecks.map(check => 'Project check: ' + check),
    ...report.rows.flatMap(entryLines),
    report.guidance,
    ...(report.nextCall == null ? [] : ['Next call: ' + JSON.stringify(report.nextCall)]),
  ].map(oneLine).join('\n');
}
