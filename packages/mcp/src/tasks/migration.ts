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
  type SemanticMigrationStatus,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from '../router-migration.js';
import { packageCall } from './framework.js';
import { routerTask, validateNavigation, type RouterTaskInput } from './router.js';
import { taskWorkspace, type TaskWorkspace } from './scope.js';

interface MigrationInput extends Pick<RouterTaskInput, 'offset' | 'kind' | 'siteId' | 'detail'>, TaskWorkspace {
  readonly compareTo: SemanticFrameworkProfile;
  readonly view?: 'rules' | 'navigation';
  readonly area?: SemanticMigrationArea;
  readonly filePath?: string;
  readonly rowId?: string;
  readonly status?: SemanticMigrationStatus | 'not-ours';
  readonly page?: SemanticRuntimePageInput;
}

function totals(counts: SemanticMigrationCounts): string {
  return `${counts.changed} changed, ${counts.unknown} unknown, ${counts.unchanged} unchanged; ${counts.gap} rule gaps`;
}

export function validateMigration(input: MigrationInput) {
  const { compareTo, area, status, filePath, rowId, page } = input;
  if (isRouterRedesignProfile(compareTo)) {
    if (area != null && area !== 'routing') throw new TypeError('This proposal covers routing only. Use aurelia_framework for other targets.');
    if (input.view !== 'rules') return validateNavigation({ ...input, compareTo });
  } else if (input.view === 'navigation') {
    throw new TypeError('Navigation placements require an exact router proposal. Omit view for this target.');
  }

  if (input.kind || input.siteId || input.detail || input.offset != null || status === 'not-ours') {
    throw new TypeError('kind, siteId, detail, offset and not-ours are specific to navigation under router-only proposals. Use area, status, filePath or a returned rule rowId.');
  }
  if (rowId && (area || status || filePath || page)) {
    throw new TypeError('Keep projectKey, compareTo and view. Replace the filters and page with rowId.');
  }
}

/** One interpretation of a target, never a sum of rule observations and router placements. */
export function migrationTask(
  context: ManagedSemanticWorkspaceOperationContext,
  projectKey: string,
  input: MigrationInput,
): { answer: SemanticRuntimeAnswer<unknown>; text: string } {
  const { workspaceRoot, compareTo, area, status, filePath, rowId, page } = input;
  if (isRouterRedesignProfile(compareTo) && input.view !== 'rules') {
    return routerTask(context, projectKey, { ...input, compareTo });
  }
  const answer = context.runtime.frameworkReport({ projectKey, compareTo, inquiryProfile: 'mcp-orientation' });
  if (answer.result !== Result.Answered) return { answer: { ...answer, value: {} }, text: answer.summary };
  const { rows, analysisBasis, ...report } = assessFrameworkMigration(answer);
  const { active, target, counts, limitations, areas } = report;
  const file = filePath && canonicalTypeSystemPath(filePath);
  const inFile = file ? rows.filter(row => row.source && canonicalTypeSystemPath(row.source.filePath) === file) : rows;
  // An external template can be observed through this app without being
  // admitted as an authored file. Validate before applying status and area.
  if (filePath && !inFile.length && !context.runtime.authoredSourceOwnership({
    sourceFilePath: filePath, inquiryProfile: 'mcp-orientation',
  }).value.owners.some(owner => owner.projectKey === projectKey)) {
    const summary = 'No authored source or migration observation in this project. Check filePath and the consuming projectKey.';
    return {
      answer: { ...answer, selection: Selection.Absent, coverage: Coverage.NotApplicable, summary,
        value: { projectKey, filePath, nextCall: null } },
      text: summary,
    };
  }
  const selected = inFile.filter(row => (!rowId || row.id === rowId)
    && (!area || row.area === area)
    && (!status || row.status === status));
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
  const pin = { ...taskWorkspace(input), projectKey, compareTo };
  const navigationCall = report.scope === 'router-only'
    ? { name: 'aurelia_migration', arguments: { ...pin, view: 'navigation' } } : null;
  const nextCall = window.page.nextCursor == null ? null : {
    name: 'aurelia_migration',
    arguments: { ...pin, view: 'rules', area, status, filePath,
      page: { size: window.page.size || 5, cursor: window.page.nextCursor } },
  };
  const focused = !!(file || status || area || rowId);
  const scope = { area, status, filePath, rowId };
  const projectCall = focused ? { name: 'aurelia_migration', arguments: { ...pin, view: 'rules' } } : null;
  const selectedCounts = focused ? selected.reduce((total, row) => {
    ++total[row.status];
    return total;
  }, { changed: 0, unknown: 0, unchanged: 0, gap: 0 }) : counts;
  const guidance = [
    ...(file && !inFile.length ? ['No rule sites observed in this file. Check the consuming project and whether this source is analyzed.']
      : focused && !selected.length && inFile.length ? ['No rows match these filters. Other evidence remains outside this selection.'] : []),
    ...(file && counts.gap ? ['File filters omit unlocated project rule gaps.'] : []),
    ...(window.rows.length && !rowId ? ['To focus a rule, keep projectKey and compareTo, set view=rules and replace filters and page with rowId.'] : []),
    'After saving, restart without IDs or cursors. aurelia_check uses the active rules.',
  ].join(' ');
  const location = ({ source }: SemanticMigrationRow) => source
    ? path.relative(workspaceRoot, source.filePath).split(path.sep).join('/') + `@${source.start}..${source.end}`
    : 'project rule';
  const packagesCall = packageCall(input, projectKey);
  const evidence = [];
  const seen = new Set<string>();
  for (const row of window.rows) {
    evidence.push(`[${row.status}] ${location(row)} · ${row.area}/${row.rule} · ${row.title}`);
    if (row.before != null || row.after != null) {
      evidence.push(`  Active: ${row.before ?? 'unobserved'} → target: ${row.after ?? 'unobserved'}`);
    }
    const note = `${row.why} ${row.review}`;
    const key = row.rule + ':' + note;
    if (!seen.has(key)) evidence.push('  ' + note);
    seen.add(key);
    if (!rowId) evidence.push('  rowId=' + row.id);
  }
  const filters = [area, status, filePath && path.relative(workspaceRoot, filePath).split(path.sep).join('/'), rowId && 'finding'].filter(Boolean);
  const selection = `${filters.join(' · ') || 'All areas'}: ${window.rows.length} of ${selected.length} evidence rows shown.`;
  const overall = 'Project rule sites: ' + totals(counts) + '.';
  const lines = [
    `${projectKey} · ${active.profile} → ${target.profile} · rule comparison only · ${report.coverage} for reported evidence`,
    `Saved project: ${report.projectRoot}. ${report.installed.summary}`,
    ...(active.profile === 'installed' ? [] : ['Explicit active interpretation: ' + active.label + ' at ' + active.revision + '.']),
    `Target only: ${target.label}${target.revision ? ' at ' + target.revision : ''}.`,
    ...(focused ? [selection, 'Selected: ' + totals(selectedCounts) + '.'] : [overall]),
    ...(focused ? evidence : areas.map(a => `  ${a.area}: ${totals(a.counts)}`)),
    focused ? overall : selection,
    ...limitations,
    ...(!focused ? evidence : []),
    'Workspace-relative paths @ UTF-16 start..end (exclusive). ' + guidance,
    'Project package edges: ' + JSON.stringify(packagesCall),
    ...(projectCall ? ['Whole project: ' + JSON.stringify(projectCall)] : []),
    ...(navigationCall ? ['Project navigation sites: ' + JSON.stringify(navigationCall)] : []),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ];
  return {
    answer: { ...answer, summary: focused ? selection + ' ' + report.summary : report.summary, page: window.page,
      coverage: answer.coverage === Coverage.Complete && report.coverage === 'open' ? Coverage.Open : answer.coverage,
      value: { ...report, view: 'rules', filter: scope, selectedCounts, rows: window.rows,
        guidance, projectCall, packagesCall, nextCall, navigationCall } },
    text: lines.map(oneLine).join('\n'),
  };
}
