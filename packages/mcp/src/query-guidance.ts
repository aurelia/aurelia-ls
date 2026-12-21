import {
  readSemanticAppQueryCatalog,
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type SemanticAppQuery,
  type SemanticAppQueryCatalogRequest,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeAppQueryBatchResult,
  type SemanticRuntimeSummary,
  type SemanticTemplateCursorInfoResult,
  type SemanticNavigationContext,
} from '@aurelia-ls/semantic-runtime';
import { navigationReview } from './navigation-context.js';
import { aureliaMcpToolNames as tools } from './tool-contracts.js';

// Only the expert surface offers these tools. Project its advice without
// modifying a retained semantic answer or reading decisions back from prose.
function withHint<T>(answer: SemanticRuntimeAnswer<T>, hint: string): SemanticRuntimeAnswer<T> {
  const { value } = answer;
  if (answer.result !== Result.Answered || value == null || typeof value !== 'object'
    || !('displayText' in value) || typeof value.displayText !== 'string') return answer;
  return { ...answer, value: { ...value, displayText: value.displayText + '\nNext: ' + hint } };
}

export function expertWorkspace(answer: SemanticRuntimeAnswer<SemanticRuntimeSummary>) {
  return answer.value.defaultAppProjectKey == null ? answer
    : withHint(answer, `open the default app with ${tools.appOverview}, or pass projectKey for a selected app candidate.`);
}

export function expertCatalog(request?: SemanticAppQueryCatalogRequest) {
  return withHint(readSemanticAppQueryCatalog(request),
    `use ${tools.appQueryBatch} when several related app query rows are needed from one opened app world.`);
}

function activeRoute(kind: SemanticAppQuery['kind'], answer: SemanticRuntimeAnswer<unknown>) {
  if (answer.result !== Result.Answered) return;
  const route = kind === Query.NavigationContext ? answer.value as SemanticNavigationContext
    : kind === Query.TemplateCursorInfo ? (answer.value as SemanticTemplateCursorInfoResult | null)?.navigationContext : null;
  if (!route) return;
  const review = navigationReview(route, answer.analysisBasis);
  if (review.page.exhausted) return { ...review, guidance: null };
  // Expert queries don't take task cursors. This is a new inspection, not
  // a continuation in the current menu. Never invent a workspace or owner.
  const guidance = 'Partial expert preview. If permitted on the separate default menu, start a fresh aurelia_explain'
    + ' with view=navigation at the same saved position. Keep the workspace, project, hints and exclusions.'
    + ' Follow its nextCall in one session (CLI: start with --jsonl). Otherwise report the missing rows.';
  const selected = route.selection;
  const inspection = selected && {
    menu: 'default', tool: 'aurelia_explain',
    selector: { filePath: selected.filePath, offset: selected.start, view: 'navigation' },
  };
  const handoff = inspection && Buffer.byteLength(JSON.stringify(inspection)) <= 1024
    ? { defaultInspection: inspection } : {};
  return {
    ...review, guidance, context: { ...review.context, ...handoff },
    lines: [guidance, ...review.lines],
  };
}

export function expertQuery(
  kind: SemanticAppQuery['kind'], answer: SemanticRuntimeAnswer<unknown>, route = activeRoute(kind, answer),
) {
  if (route) {
    // Comparison hover and active placement evidence answer different
    // questions. Keep the two authorities separate even in one cursor read.
    const value = kind === Query.TemplateCursorInfo ? answer.value as SemanticTemplateCursorInfoResult : null;
    const displayText = [...route.lines, ...(value?.displayText ? [value.displayText] : [])].join('\n');
    return { ...answer, value: value
      ? { ...value, navigationContext: route.context, displayText }
      : { ...route.context, displayText } };
  }
  switch (kind) {
    case Query.AppDiagnostics:
      return answer.page?.returnedRows ? withHint(answer,
        `use ${tools.diagnosticOverview} for clusters or page the related query kind with ${tools.appQuery}.`) : answer;
    case Query.AppOverview:
      return withHint(answer, `use analysis-limitations or diagnostic queries for normal pressure, ${tools.appQueryBatch} for binding summaries, ${tools.routerOverview} for routed apps, and open-seam queries only for explicit semantic audit.`);
    case Query.RouterOverview:
      return withHint(answer, `page routes, typed-navigation-instructions, route-trees, or router-issues with ${tools.appQuery} when one family needs exact source spans.`);
    case Query.TemplateCompletions:
      return answer.selection !== Selection.Exact ? answer : withHint(answer,
        `use ${tools.templateCursorInfo} at the same cursor when selected member, bindable, owner type, or cursor diagnostics are needed.`);
    case Query.TemplateCursorInfo:
      return answer.selection !== Selection.Exact ? answer : withHint(answer,
        `use ${tools.templateCompletions} for candidate names, ${tools.templateDiagnostics} for file-level pressure, or binding summary queries for runtime value flow.`);
    default:
      return answer;
  }
}

export function expertBatch(
  answer: SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult>,
): SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult> {
  if (answer.result !== Result.Answered) return answer;
  // Most rows (including diagnostics) already carry the issuer's guidance.
  // Copy only the affected path; the adapter still detaches the public DTO.
  let rows: SemanticRuntimeAppQueryBatchResult['rows'][number][] | undefined;
  const comparisons: string[] = [];
  let compared = 0;
  let reviewed = 0;
  for (const [index, row] of answer.value.rows.entries()) {
    const route = activeRoute(row.queryKind, row.answer);
    const child = expertQuery(row.queryKind, row.answer, route);
    if (route && ++reviewed <= 3) {
      const text = route.lines.join('\n');
      const label = 'reader' in route.context ? 'Parameter read' : `${route.context.placementCount} active placements`;
      comparisons.push(`#${index + 1} ` + (Buffer.byteLength(text) <= 2048 ? text
        : label + '. See structuredContent for this route context.' + (route.guidance ? ' ' + route.guidance : '')));
    }
    // Two targets at the same cursor otherwise have identical batch
    // summaries. Reuse the issuer's bounded hover, not its full proof.
    if (row.queryKind === Query.TemplateCursorInfo && child.result === Result.Answered) {
      const link = (child.value as SemanticTemplateCursorInfoResult | null)?.routerComparison;
      if (link && ++compared <= 3) comparisons.push(`#${index + 1} routerComparison=${link.target}: ${link.hoverLines.join(' ')}`);
    }
    if (child === row.answer) continue;
    rows ??= answer.value.rows.slice();
    rows[index] = { ...row, answer: child };
  }
  if (compared > 3) comparisons.push(`${compared - 3} more link comparisons in structuredContent.`);
  if (reviewed > 3) comparisons.push(`${reviewed - 3} more active route contexts in structuredContent.`);
  if (!rows && !comparisons.length) return answer;
  const { value } = answer;
  return { ...answer, value: { ...value, rows: rows ?? value.rows,
    displayText: [value.displayText, ...comparisons].join('\n') } };
}
