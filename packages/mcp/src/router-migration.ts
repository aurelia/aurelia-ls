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
  return { kind, status, owner, source, rowId, siteId };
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
      guidance: valid
        ? 'For this project and target, use rowId=rows[].id for one placement or siteId=rows[].siteId for all placements. '
          + 'Start that lookup without other filters or a cursor; follow nextCall for more. '
          + 'Inspect every owner before acting on an alternative. '
          + 'After saving, restart without IDs or cursor. An empty result does not verify compatibility.'
        : null,
    },
  };
}

export function isRouterMigration(value: unknown): value is AureliaMcpRouterMigration {
  return value != null && typeof value === 'object' && 'view' in value && value.view === 'router-migration'
    && 'rows' in value && Array.isArray(value.rows);
}

function counts(label: string, c: SemanticRouterMigrationCounts): string {
  const s = c.sitesByStatus;
  return `${label}: ${c.rows} rows, ${c.sites} sites (template ${c.template}, imperative ${c.imperative}, guard ${c.guard} rows). `
    + `Rows/sites: changed ${c.changed}/${s.changed}, unchanged ${c.unchanged}/${s.unchanged}, `
    + `unknown ${c.unknown}/${s.unknown}, not-ours ${c.notOurs}/${s.notOurs}, gap ${c.gap}/${s.gap}.`;
}

function location(source: SemanticRouterMigrationSource): string {
  return `${source.filePath}@${source.start}..${source.end}`;
}

function destination(value: SemanticRouterMigrationDestination): string {
  const { component, id, match, parameters, viewport, declaration } = value;
  return `${component} via ${match}`
    + (id == null ? '' : ` id=${JSON.stringify(id)}`)
    + (viewport == null ? '' : ` viewport=${JSON.stringify(viewport)}`)
    + (Object.keys(parameters).length ? ` parameters=${JSON.stringify(parameters)}` : '')
    + (declaration == null ? '' : ` at ${location(declaration)}`);
}

function outcome(label: string, value: SemanticRouterMigrationOutcome): string {
  const fields = [`${label} [${value.disposition}]: ${value.summary}`];
  if (value.href != null) fields.push('rendered href=' + JSON.stringify(value.href));
  if (value.address != null) fields.push('address=' + JSON.stringify(value.address));
  if (value.destination != null) fields.push('target: ' + destination(value.destination));
  if (value.copied != null) fields.push('copied: ' + destination(value.copied));
  if (value.saved != null) fields.push('saved: ' + destination(value.saved));
  if (value.reload != null) fields.push('reload: ' + destination(value.reload));
  return fields.join('; ');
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
  if (row.before != null) lines.push(outcome('Before', row.before));
  if (row.after != null) lines.push(outcome('After', row.after));
  if (row.legacy != null) lines.push(outcome('With LegacyUrlSyntax', row.legacy));
  for (const option of row.alternatives) {
    lines.push(`Alternative: ${JSON.stringify(option.value)}. Preserves: ${option.preserves} Trade-off: ${option.tradeoff}`);
  }
  for (const check of row.manualChecks) lines.push('Check: ' + check);
  if (row.omissions.length) lines.push('Omitted evidence: ' + row.omissions.join('; '));
  return lines;
}

// Project text must not introduce a second rowId or Next call line. JSON
// also permits literal U+2028/U+2029, so escape those even in the call.
function oneLine(line: string): string {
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
