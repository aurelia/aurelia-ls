import path from 'node:path';
import {
  assessFrameworkMigration,
  bindSemanticRuntimePageInput,
  canonicalTypeSystemPath,
  FREEZE_PROFILE,
  isRouterMigrationTarget,
  isRouterRedesignProfile,
  pageSemanticRuntimeRows,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticMigrationArea,
  type SemanticMigrationCounts,
  type SemanticMigrationRow,
  type SemanticMigrationStatus,
  type SemanticRouterMigrationTarget,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { matchingObservation, placementText, renameNotice } from '../framework-review.js';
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

function emptyCounts() {
  return { changed: 0, unknown: 0, unchanged: 0, gap: 0 };
}

// A project-level caution does not identify which spellings are affected.
// Keep it in the framework inventory; only the finding can flag a site.
function ruleSetting(rule: SemanticFrameworkRule | undefined) {
  if (!rule) return null;
  const { unverifiedTarget: _projectCaution, ...setting } = rule;
  return setting;
}

// Different placements or rules can share one editable range. Count
// unfiltered verdicts, never pair contexts by display label. Include this
// evidence in the byte budget rather than expanding an already full page.
function withRangeCounts(
  selected: readonly SemanticMigrationRow[], rows: readonly SemanticMigrationRow[],
): readonly (SemanticMigrationRow & { rangeCounts?: SemanticMigrationCounts })[] {
  if (!selected.length || rows.length < 2) return selected;
  const counts = new Map<string, ReturnType<typeof emptyCounts>>();
  const key = (source: NonNullable<SemanticMigrationRow['source']>) =>
    JSON.stringify([canonicalTypeSystemPath(source.filePath), source.start, source.end]);
  for (const row of rows) {
    if (!row.source) continue;
    const id = key(row.source);
    const total = counts.get(id) ?? emptyCounts();
    ++total[row.status];
    counts.set(id, total);
  }
  return selected.map(row => {
    const total = row.source && counts.get(key(row.source));
    return total && total.changed + total.unknown + total.unchanged > 1 ? { ...row, rangeCounts: total } : row;
  });
}

// Capability and default view are independent. The historical overlays
// open navigation first. A full framework target never does.
function navigation(input: MigrationInput): input is MigrationInput & { compareTo: SemanticRouterMigrationTarget } {
  return input.view === 'navigation' ? isRouterMigrationTarget(input.compareTo)
    : input.view == null && isRouterRedesignProfile(input.compareTo);
}

export function validateMigration(input: MigrationInput) {
  const { compareTo, area, status, filePath, rowId, page } = input;
  if (area != null && area !== 'routing' && (isRouterRedesignProfile(compareTo) || input.view === 'navigation')) {
    throw new TypeError('This review covers routing only. Use view=rules and a full framework target for other areas.');
  }
  if (navigation(input)) return validateNavigation(input);
  if (input.view === 'navigation') {
    throw new TypeError(`The navigation inventory requires ${FREEZE_PROFILE} or a historical router proposal. For a release, use area=routing with view=rules instead.`);
  }

  if (input.offset != null && !filePath) throw new TypeError('An offset requires filePath.');
  if (input.kind || input.siteId || input.detail || status === 'not-ours') {
    throw new TypeError(`kind, siteId, detail and not-ours require view=navigation with ${FREEZE_PROFILE} or a router-only snapshot. For rules, use area, status, filePath or a rule rowId.`);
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
  const { workspaceRoot, compareTo, area, status, filePath, offset, rowId, page } = input;
  if (navigation(input)) return routerTask(context, projectKey, input);
  const answer = context.runtime.frameworkReport({ projectKey, compareTo, inquiryProfile: 'mcp-orientation' });
  if (answer.result !== Result.Answered) return { answer: { ...answer, value: {} }, text: answer.summary };
  const { rows, analysisBasis, ...report } = assessFrameworkMigration(answer);
  const { active, target, counts, limitations, areas } = report;
  const file = filePath && canonicalTypeSystemPath(filePath);
  const inFile = file ? rows.filter(row => row.source && canonicalTypeSystemPath(row.source.filePath) === file) : rows;
  const atOffset = offset == null ? inFile
    : inFile.filter(row => row.source && row.source.start <= offset && offset < row.source.end);
  const selected = atOffset.filter(row => (!rowId || row.id === rowId)
    && (!area || row.area === area)
    && (!status || row.status === status));
  const window = pageSemanticRuntimeRows(withRangeCounts(selected, atOffset), bindSemanticRuntimePageInput({
    size: page?.size ?? 5, cursor: page?.cursor,
  }, {
    queryKey: JSON.stringify(['migration', analysisBasis.semanticWorkspaceKey, projectKey, compareTo, area, status, file, offset]),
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
  // An external template can be observed through this app without being
  // admitted as an authored file. Validate the cursor *first*: if a link
  // moved, a held page is invalid, not a fresh observation of absence.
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
  const pin = { ...taskWorkspace(input), projectKey, compareTo };
  const navigationCall = isRouterMigrationTarget(compareTo)
    ? { name: 'aurelia_migration', arguments: { ...pin, view: 'navigation' } } : null;
  const nextCall = window.page.nextCursor == null ? null : {
    name: 'aurelia_migration',
    arguments: { ...pin, view: 'rules', area, status, filePath, offset,
      page: { size: window.page.size || 5, cursor: window.page.nextCursor } },
  };
  const focused = !!(file || status || area || rowId);
  const scope = { area, status, filePath, offset, rowId };
  const projectCall = focused ? { name: 'aurelia_migration', arguments: { ...pin, view: 'rules' } } : null;
  const selectedCounts = focused ? selected.reduce((total, row) => {
    ++total[row.status];
    return total;
  }, emptyCounts()) : counts;
  const visible = window.rows;
  const only = visible.length === 1 ? visible[0] : null;
  const source = only?.source;
  const rangeCall = only?.rangeCounts && source && source.start < source.end && (area || status || rowId)
    ? { name: 'aurelia_migration', arguments: { ...pin, view: 'rules', filePath: source.filePath, offset: source.start } }
    : null;
  // The shared rule table describes a project, not the verdict at this
  // location. On demand give the reason on each side alongside that verdict.
  const ruleContext = rowId && only?.source ? {
    active: ruleSetting(answer.value.active.rules.find(rule => rule.id === only.rule)),
    target: ruleSetting(answer.value.proposed?.rules.find(rule => rule.id === only.rule)),
  } : null;
  const unverified = selected.reduce((n, row) => n + Number(row.unverifiedTarget === true), 0);
  const caution = unverified ? ` ${unverified} selected finding${unverified === 1 ? '' : 's'} not verified for rename.` : '';
  const guidance = [
    ...(file && !inFile.length ? ['No rule sites observed in this file. Check the consuming project and whether this source is analyzed.']
      : offset != null && !atOffset.length ? ['No observed rule range covers this offset. Check the saved source and position.']
      : focused && !selected.length && inFile.length ? ['No rows match these filters. Other evidence remains outside this selection.'] : []),
    ...(visible.some(row => row.rangeCounts) ? ['A source range has multiple findings. Read every context before editing it.'] : []),
    ...(file && counts.gap ? ['File filters omit unlocated project rule gaps.'] : []),
    ...(window.rows.length && !rowId ? ['To focus a rule, keep projectKey and compareTo, set view=rules and replace filters and page with rowId.'] : []),
    'After saving, restart without IDs or cursors. aurelia_check uses the active rules.',
  ].join(' ');
  const relative = (file: string) => path.relative(workspaceRoot, file).split(path.sep).join('/');
  const location = ({ source, placement }: SemanticMigrationRow) => source
    ? relative(source.filePath) + `@${source.start}..${source.end}` + placementText(placement, relative)
    : 'project rule';
  const packagesCall = packageCall(input, projectKey);
  const evidence = [];
  const seen = new Set<string>();
  for (const row of visible) {
    evidence.push(`[${row.status}]${renameNotice(row)} ${location(row)} · ${row.area}/${row.rule} · ${row.title}`);
    if (row.impact) evidence.push('  Static comparison: ' + row.impact);
    if (row.rangeCounts) evidence.push('  Same range across the project: ' + totals(row.rangeCounts) + '.');
    if (row.before != null || row.after != null) {
      evidence.push(`  Active: ${row.before ?? 'unobserved'} → target: ${row.after ?? 'unobserved'}`);
    }
    const note = `${row.why} ${row.review}`;
    const key = row.rule + ':' + note;
    if (!seen.has(key)) evidence.push('  ' + note);
    seen.add(key);
    if (!rowId) evidence.push('  rowId=' + row.id);
  }
  if (ruleContext) {
    evidence.push('  Rule settings describe the project, not the outcome at this site.');
    for (const [side, rule] of Object.entries(ruleContext)) {
      if (rule) evidence.push(`  Project rule (${side}, ${rule.state}): ${rule.explanation}`);
    }
  }
  const filters = [area, status, filePath && relative(filePath) + (offset == null ? '' : '@' + offset), rowId && 'finding'].filter(Boolean);
  const selection = `${filters.join(' · ') || 'All areas'}: ${window.rows.length} of ${selected.length} evidence rows shown.`;
  const selectedTotals = 'Selected: ' + totals(selectedCounts) + '.';
  // Either summary can be the only part shown by a structured client.
  // Don't let the producer's project-wide verdict look like a filter total.
  const summary = focused ? oneLine(`${selection} ${selectedTotals}${caution} Whole project: ${report.summary}`) : report.summary + caution;
  const overall = 'Project rule findings (including distinct placements): ' + totals(counts) + '.';
  const lines = [
    `${projectKey} · ${active.profile} → ${target.profile} · ${report.coverage} for reported rule evidence`,
    'Installed now: ' + report.installed.summary,
    ...limitations.slice(0, 1),
    matchingObservation,
    `Saved project: ${report.projectRoot}`,
    ...(active.profile === 'installed' ? [] : ['Explicit active interpretation: ' + active.label + ' at ' + active.revision + '.']),
    `Target only: ${target.label}${target.revision ? ' at ' + target.revision : ''}.`,
    ...(focused ? [selection, selectedTotals] : [overall, selection]),
    ...(unverified && !visible.some(row => row.unverifiedTarget) ? [caution.trim()] : []),
    ...(navigationCall ? ['Project navigation sites (separate inventory; do not add counts): ' + JSON.stringify(navigationCall)] : []),
    ...evidence,
    ...(focused ? [overall] : areas.map(a => `  ${a.area}: ${totals(a.counts)}`)),
    ...limitations.slice(1),
    'Workspace-relative paths @ UTF-16 start..end (exclusive). ' + guidance,
    ...(rangeCall ? ['All rules covering this offset: ' + JSON.stringify(rangeCall)] : []),
    'Project package edges: ' + JSON.stringify(packagesCall),
    ...(projectCall ? ['Whole project: ' + JSON.stringify(projectCall)] : []),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ];
  return {
    answer: { ...answer, summary, page: window.page,
      coverage: answer.coverage === Coverage.Complete && report.coverage === 'open' ? Coverage.Open : answer.coverage,
      value: { ...report, summary, view: 'rules', filter: scope, selectedCounts, rows: visible, ruleContext,
        guidance: matchingObservation + ' ' + guidance, rangeCall, projectCall, packagesCall, nextCall, navigationCall } },
    text: lines.map(oneLine).join('\n'),
  };
}
