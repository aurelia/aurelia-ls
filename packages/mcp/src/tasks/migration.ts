import path from 'node:path';
import {
  assessFrameworkMigration,
  bindSemanticRuntimePageInput,
  canonicalTypeSystemPath,
  isRouterRedesignProfile,
  pageSemanticRuntimeRows,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticFrameworkProfile,
  type SemanticMigrationArea,
  type SemanticMigrationCounts,
  type SemanticMigrationRow,
  type SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from '../router-migration.js';
import { routerTask, type RouterTaskInput } from './router.js';

interface MigrationInput extends Omit<RouterTaskInput, 'compareTo'> {
  readonly compareTo: SemanticFrameworkProfile;
  readonly area?: SemanticMigrationArea;
}

function totals(counts: SemanticMigrationCounts): string {
  return `${counts.changed} changed, ${counts.unknown} unknown, ${counts.unchanged} unchanged; ${counts.gap} rule gaps`;
}

/** One interpretation of a target, never a sum of rule observations and router placements. */
export function migrationTask(
  context: ManagedSemanticWorkspaceOperationContext,
  projectKey: string,
  input: MigrationInput,
): { answer: SemanticRuntimeAnswer<unknown>; text: string } {
  const { workspaceRoot, compareTo, area, status, filePath, rowId, page } = input;
  if (isRouterRedesignProfile(compareTo)) {
    if (area != null && area !== 'routing') throw new TypeError('This proposal covers routing only. Use aurelia_framework for other targets.');
    return routerTask(context, projectKey, { ...input, compareTo });
  }

  if (input.kind || input.siteId || input.detail || input.offset != null || status === 'not-ours') {
    throw new TypeError('kind, siteId, detail, offset and not-ours are specific to router-only proposals. Use area, status, filePath or a returned rowId.');
  }
  if (rowId && (area || status || filePath || page)) {
    throw new TypeError('Use rowId with the project and comparison target only.');
  }
  const answer = context.runtime.frameworkReport({ projectKey, compareTo, inquiryProfile: 'mcp-orientation' });
  if (answer.result !== Result.Answered) return { answer: { ...answer, value: {} }, text: answer.summary };
  const { rows, analysisBasis, ...report } = assessFrameworkMigration(answer);
  const { active, target, counts, limitations, areas } = report;
  const file = filePath && canonicalTypeSystemPath(filePath);
  const selected = rows.filter(row => (!rowId || row.id === rowId)
    && (!area || row.area === area)
    && (!status || row.status === status)
    && (!file || (row.source && canonicalTypeSystemPath(row.source.filePath) === file)));
  const window = pageSemanticRuntimeRows(selected, bindSemanticRuntimePageInput({
    size: page?.size ?? 5, cursor: page?.cursor,
  }, {
    queryKey: JSON.stringify(['migration', analysisBasis.semanticWorkspaceKey, projectKey, compareTo, area, status, file]),
    epochKey: JSON.stringify([analysisBasis.revision, active, target]),
    orderingKey: 'migration-rule-sites-v1',
  }, { maxSize: 20, maxRowsJsonBytes: 5 * 1024 }));
  if (window.page.cursorProblem || (rowId && selected.length !== 1)) {
    const summary = window.page.cursorProblem?.message ?? 'This finding does not belong to the current assessment.';
    return {
      answer: { ...answer, result: Result.Invalid, selection: Selection.NotApplicable, coverage: Coverage.NotApplicable,
        summary, page: window.page, value: { projectKey, target, nextCall: null } },
      text: oneLine(summary + ' Repeat the comparison without a cursor or finding ID.'),
    };
  }
  const nextCall = window.page.nextCursor == null ? null : {
    name: 'aurelia_migration',
    arguments: { workspaceRoot, projectKey, compareTo, area, status, filePath,
      page: { size: window.page.size || 5, cursor: window.page.nextCursor } },
  };
  const scope = { area, status, filePath, rowId };
  const guidance = 'Comparison only. Missing observations do not verify compatibility. After saving, restart without IDs or cursors. '
    + 'aurelia_check uses the active rules.';
  const location = ({ source }: SemanticMigrationRow) => source
    ? path.relative(workspaceRoot, source.filePath).split(path.sep).join('/') + `@${source.start}..${source.end}`
    : 'project rule';
  const lines = [
    `Saved projectKey=${projectKey} · ${active.label} → ${target.label} · ${report.coverage}`,
    'Project rule sites: ' + totals(counts) + '.',
    ...areas.map(a => `  ${a.area}: ${totals(a.counts)}`),
    ...limitations,
    `Selected: ${selected.length}. Showing ${window.rows.length}. Workspace-relative paths @ UTF-16 start..end (exclusive).`,
    ...(file && counts.gap ? ['File filter excludes project rule gaps. Remove filePath to inspect them.'] : []),
    ...window.rows.flatMap(row => [
      `[${row.status}] ${location(row)} · ${row.area}/${row.rule} · ${row.title}`,
      ...(row.before != null || row.after != null
        ? [`  Before: ${row.before ?? 'unobserved'} → after: ${row.after ?? 'unobserved'}`] : []),
      `  ${row.why} ${row.review}`,
      ...(rowId ? [] : ['  rowId=' + row.id]),
    ]),
    guidance,
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ];
  return {
    answer: { ...answer, summary: report.summary, page: window.page,
      coverage: report.coverage === 'open' ? Coverage.Open : answer.coverage,
      value: { ...report, filter: scope, rows: window.rows, guidance, nextCall } },
    text: lines.map(oneLine).join('\n'),
  };
}
