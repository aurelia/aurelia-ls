import path from 'node:path';
import { profileName } from './framework-review.js';
import { nextPage } from './continuation.js';
import {
  isFullPreview,
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  SemanticRuntimeAnswerResult,
  isRouterEditTarget,
  isRouterMigrationTarget,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticRouterMigrationEditResult,
  type SemanticRuntimePagePolicy,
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

interface MigrationCall {
  readonly name: typeof aureliaMcpToolNames.projectConfigurations;
  readonly arguments: AureliaMcpProjectConfigurationsInput;
}

type EditReview = SemanticRouterMigrationEditResult | { status: 'omitted'; reason: string; edit: null };

export function reviewSummary(review: EditReview | null, summary: string) {
  if (!review) return summary;
  const decision = review.status === 'proposed'
    ? 'Proposed · not applied.' : oneLine(`Change review [${review.status}]: ${review.reason}`);
  return decision + ' ' + summary;
}

export interface AureliaMcpRouterMigration extends SemanticRouterMigrationResult {
  readonly view: 'router-migration';
  readonly guidance: string | null;
  readonly nextCall: MigrationCall | null;
  readonly siteCall: MigrationCall | null;
  readonly rulesCall?: MigrationCall;
  readonly editReview: EditReview | null;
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
  if (!projectKey?.trim() || !isRouterMigrationTarget(compareTo)) {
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
  return { projectKey, target: compareTo, ...selection, page: page ?? undefined };
}

/** A complete, explicitly requested site is the only route to a change
 * preview. Even one selected row can hide another owner behind a filter. */
function readEdit(
  context: ManagedSemanticWorkspaceOperationContext,
  siteId: string,
  answer: SemanticRuntimeAnswer<SemanticRouterMigrationResult>,
): EditReview | null {
  const { projectKey, target, revision, rows } = answer.value;
  const result = context.runtime.routerMigrationEdit({ projectKey, target, siteId, revision, inquiryProfile: 'mcp-orientation' });
  // packageInputs are editor file-watch hints. The caller must re-read
  // the site, not watch those paths in place of revalidating the proof.
  const { packageInputs: _watch, ...review } = result.value;
  if (result.result !== SemanticRuntimeAnswerResult.Answered || review.status === 'stale'
    || review.revision !== revision || review.inventoryBasisRevision !== answer.analysisBasis?.revision
    || review.projectKey !== projectKey || review.target !== target || review.siteId !== siteId
    || review.targetRevision !== answer.value.targetRevision || review.activeProfile !== answer.value.activeProfile
    || (review.status === 'proposed' && (review.placements.length !== rows.length
      || rows.some((row, i) => row.siteId !== siteId || review.placements[i]?.rowId !== row.id)))) {
    throw new Error('Router review changed. Restart without IDs or a cursor.');
  }
  // No subset of the proof can stand in for the whole-site decision.
  return Buffer.byteLength(JSON.stringify(review)) <= 32 * 1024 ? review : {
    status: 'omitted', edit: null,
    reason: 'The full comparison exceeds the MCP preview budget. Review all placements manually.',
  };
}

/** Both transports use the issuing inventory for selection, page and trial.
 * Only their public call shapes and response budgets differ. */
export function readRouterMigration(
  context: ManagedSemanticWorkspaceOperationContext, request: SemanticRouterMigrationRequest,
  pagePolicy: SemanticRuntimePagePolicy,
) {
  const answer = context.runtime.routerMigration({
    ...request, pagePolicy, inquiryProfile: 'mcp-orientation',
    page: { size: request.page?.size ?? defaultSize, cursor: request.page?.cursor },
  });
  const { value, page } = answer;
  const valid = answer.result === SemanticRuntimeAnswerResult.Answered;
  const next = valid ? nextPage(page, defaultSize) : null;
  const { siteId, kind, status, source, owner, rowId } = request;
  const wholeSite = siteId != null && kind == null && status == null && source == null
    && owner == null && rowId == null;
  const focused = wholeSite && request.page?.cursor == null;
  // A totals-only question about one known site has no first row to
  // select. Offer the fresh site read separately from its paging cursor.
  const onlySite = !valid ? null : value.pageCounts.sites === 1 ? value.rows[0]?.siteId
    : focused && page?.size === 0 && value.selected.sites === 1 ? siteId : null;
  const editReview = focused && onlySite === siteId && value.rows.length > 0 && value.rows.length === value.selected.rows
    ? readEdit(context, siteId, answer) : null;
  const size = pagePolicy.maxSize ?? defaultSize;
  // Only an intentionally small first page can benefit from a larger
  // retry. A continuation must not send callers back into the same drain.
  const review = editReview ? 'reviewed'
    : !wholeSite || !valid ? 'inspect'
    : !focused ? 'continuation'
    : value.selected.rows > size ? 'placements'
    : page?.byteClamped ? 'bytes'
    : 'inspect';
  const site = onlySite && review === 'inspect' && (!focused || page?.size !== size)
    ? { siteId: onlySite, page: { size } } : null;
  const guidance = valid ? migrationGuidance(value, next != null, review, size, site != null) : null;
  return { answer, editReview, site, next, guidance };
}

export function projectRouterMigration(
  context: ManagedSemanticWorkspaceOperationContext, input: AureliaMcpProjectConfigurationsInput,
  request: SemanticRouterMigrationRequest, pagePolicy: SemanticRuntimePagePolicy,
): SemanticRuntimeAnswer<AureliaMcpRouterMigration> {
  const { answer, editReview, site, next, guidance } = readRouterMigration(context, request, pagePolicy);
  const { value } = answer;
  const call = (selection: Partial<AureliaMcpProjectConfigurationsInput>): MigrationCall => ({
    name: aureliaMcpToolNames.projectConfigurations,
    arguments: {
      workspaceRoot: input.workspaceRoot, projectRootHints: input.projectRootHints,
      excludedWorkspaceRoots: input.excludedWorkspaceRoots,
      projectKey: value.projectKey, view: 'router-migration', compareTo: value.target, ...selection,
    },
  });
  return {
    ...answer,
    summary: reviewSummary(editReview, answer.summary),
    value: {
      ...value, view: 'router-migration', editReview,
      summary: reviewSummary(editReview, value.summary),
      guidance: guidance && 'Keep view=router-migration. ' + guidance,
      nextCall: next && call({ ...filters(input), page: next }),
      siteCall: site && call(site),
      ...(guidance && isFullPreview(request.target) && !request.page?.cursor && !input.rowId && !input.siteId
        ? { rulesCall: call({ view: 'framework', page: { size: 0 } }) } : {}),
    },
  };
}

function migrationGuidance(
  value: SemanticRouterMigrationResult, hasNext: boolean,
  review: 'reviewed' | 'inspect' | 'continuation' | 'placements' | 'bytes', limit: number, hasSiteCall: boolean,
): string {
  const comparisonOnly = value.activeProfile === value.target
    ? 'Same profile on both sides. Inspect placements; no migration edit.'
    : isRouterEditTarget(value.target) ? null : 'This snapshot is comparison-only; no migration edit.';
  const restart = (comparisonOnly ? comparisonOnly + ' ' : '')
    + 'After saving, restart without IDs or cursor. An empty result does not verify compatibility.';
  if (value.totals.rows === 0) return restart;
  if (value.selected.rows === 0) return 'No matches. Remove the filters to see other sites. ' + restart;
  if (value.pageCounts.rows === 0) {
    const rows = hasNext ? 'Follow nextCall to inspect the selected rows. ' : 'End of selected rows. ';
    return rows + (hasSiteCall ? 'Use siteCall instead for a fresh read of all placements. ' : '') + restart;
  }
  let focus = '';
  if (review === 'inspect') {
    focus = 'Keep projectKey and compareTo. Replace filters and paging with siteId to inspect every placement. '
      + (comparisonOnly ? '' : 'A read-only change review requires all placements on one fresh page. ')
      + 'A rowId selects only one placement. Alternatives are not verified edits. ';
  } else if (review !== 'reviewed') {
    focus = review === 'continuation' ? 'No change review on a continuation. '
      : review === 'placements' ? `This site's ${value.selected.rows} placements exceed the single-page review limit of ${limit}. `
      : 'The whole site does not fit within the page byte limit for a change review. ';
    if (hasNext) focus += 'Follow nextCall to inspect the remaining placements. ';
    focus += 'Review the site manually. Combining pages does not verify an edit. ';
  }
  return focus + 'Prior URLs are from these saved sources under active rules, not earlier files. '
    + 'Record the href and written URL separately before editing. ' + restart;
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

function destination(value: SemanticRouterMigrationDestination, format: typeof location): string {
  const { component, id, match, parameters, viewport, declaration } = value;
  return `${component} (match=${match}`
    + (id == null ? '' : ` id=${JSON.stringify(id)}`)
    + (viewport == null ? '' : ` viewport=${JSON.stringify(viewport)}`)
    + (Object.keys(parameters).length ? ` parameters=${JSON.stringify(parameters)}` : '')
    + ')'
    + (declaration == null ? '' : ` at ${format(declaration)}`);
}

export function outcomeHeadline(label: string, value: SemanticRouterMigrationOutcome) {
  return `${label} [${value.disposition}]: ${value.summary}` + (value.lookup ? ' ' + value.lookup : '');
}

export function outcomeLines(label: string, value: SemanticRouterMigrationOutcome, format = location): string[] {
  const lines = [outcomeHeadline(label, value)];
  const addresses = [];
  if (value.href != null) addresses.push('rendered href=' + JSON.stringify(value.href));
  if (value.address != null) addresses.push('address=' + JSON.stringify(value.address));
  if (addresses.length) lines.push('  ' + addresses.join('; '));

  // Within just this outcome, print an identical destination (including
  // its declaration and parameters) once, retaining every way it is read.
  const destinations = new Map<string, { labels: string[]; target: SemanticRouterMigrationDestination }>();
  // When the two prior URLs differ, saved aliases previousHref. Never
  // present it as if it also covered the previous written address.
  const roles = 'previousHref' in value
    ? ['destination', 'copied', 'reload', 'previousHref', 'previousAddress'] as const
    : ['destination', 'copied', 'saved', 'reload'] as const;
  for (const key of roles) {
    const target = value[key];
    if (target == null) continue;
    const identity = JSON.stringify(target);
    const group = destinations.get(identity) ?? { labels: [], target };
    group.labels.push(key === 'destination' ? 'target' : key === 'previousHref' ? 'old href'
      : key === 'previousAddress' ? 'old written URL' : key);
    destinations.set(identity, group);
  }
  for (const { labels, target } of destinations.values()) {
    lines.push('  ' + labels.join(' + ') + ': ' + destination(target, format));
  }
  return lines;
}

export function editReviewLines(review: EditReview | null, format = location): string[] {
  if (!review) return [];
  const lines = [`Change review [${review.status}]: ${review.reason}`];
  if (review.status === 'omitted') return lines;
  if (review.edit != null) {
    const { source, oldText, newText } = review.edit;
    lines.push(`Proposal only at ${format(source)}: ${JSON.stringify(oldText)} → ${JSON.stringify(newText)}`,
      'No writes. Recheck the site and exact old text before making the change yourself.',
      ...review.preserves.map(text => 'Preserves: ' + text),
      ...review.tradeoffs.map(text => 'Trade-off: ' + text));
    for (const row of review.placements) {
      lines.push(`With this edit: ${row.owner ?? '?'} · ${row.placement ?? '?'} (${row.rowId})`);
      for (const [label, outcome] of [
        ['Edited · active', row.editedBefore], ['Edited · target', row.editedAfter],
        ['Edited · target + LegacyUrlSyntax', row.editedLegacy],
      ] as const) {
        if (outcome) lines.push('  ' + outcomeHeadline(label, outcome));
      }
    }
  }
  return [...lines, ...review.manualChecks.map(check => 'Check: ' + check), 'Saved source without the proposed change:'];
}

function entryLines(row: SemanticRouterMigrationEntry, showOptions: boolean): string[] {
  const lines = [
    `[${row.status}] ${row.kind} ${row.operation} ${JSON.stringify(row.text)} at ${location(row.source)}`,
    `rowId=${row.id} siteId=${row.siteId}`,
    `Owner: ${row.owner ?? 'unresolved'}${row.ownerSource == null ? '' : ' at ' + location(row.ownerSource)}; `
      + `placement: ${row.placement ?? 'unspecified'}${row.placementSource == null ? '' : ' at ' + location(row.placementSource)}.`,
    `Registration: ${row.registration == null ? 'not established' : location(row.registration)}; advertised router: ${row.installedVersion ?? 'unresolved'}; active: ${profileName(row.activeProfile ?? 'unresolved')}.`,
    'Reason: ' + row.reason,
  ];
  if (row.before != null) lines.push(...outcomeLines('Saved · active', row.before));
  if (row.after != null) lines.push(...outcomeLines('Saved · target', row.after));
  if (row.legacy != null) lines.push(...outcomeLines('Saved · target + LegacyUrlSyntax', row.legacy));
  if (showOptions) {
    for (const option of row.alternatives) {
      lines.push(`Alternative: ${JSON.stringify(option.value)}. Preserves: ${option.preserves} Trade-off: ${option.tradeoff}`);
    }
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
    `Saved project: ${report.projectRoot} (projectKey=${report.projectKey}). Active profile: ${profileName(report.activeProfile)}.`,
    `Navigation only: ${isFullPreview(report.target) ? profileName(report.target) + ' · ' : ''}compareTo=${report.target} at ${report.targetRevision}. Inventory revision: ${report.revision}.`,
    ...(report.rulesCall ? ['Project framework comparison (do not add counts): ' + JSON.stringify(report.rulesCall)] : []),
    counts('Project', report.totals),
    counts('Selected', report.selected),
    counts('This page', report.pageCounts),
    'A site can appear under multiple statuses. Locations are half-open UTF-16 offsets.',
    report.guidance,
    ...(report.siteCall ? ['Site call: ' + JSON.stringify(report.siteCall)] : []),
    ...editReviewLines(report.editReview),
    ...report.manualChecks.map(check => 'Project check: ' + check),
    ...report.rows.flatMap(row => entryLines(row, !report.editReview && report.pageCounts.sites === 1)),
    ...(report.nextCall == null ? [] : ['Next call: ' + JSON.stringify(report.nextCall)]),
  ].map(oneLine).join('\n');
}
