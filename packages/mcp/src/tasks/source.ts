import {
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerSelection as Selection,
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAppDiagnosticsResult,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimeSourceCursorInput,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateReferencesResult,
  type SemanticTemplateRenameResult,
} from '@aurelia-ls/semantic-runtime';
import { referenceLines, renameLines, sourceLocation } from '../edit-text.js';
import { diagnosticMessage } from '../result-text.js';
import { oneLine } from '../router-migration.js';

interface SourceTask {
  readonly workspaceRoot: string;
  readonly filePath?: string;
  readonly page?: SemanticRuntimePageInput;
}
type PointTask = SourceTask & Required<Pick<SemanticRuntimeSourceCursorInput, 'filePath' | 'line' | 'character'>>;

const policy = { maxSize: 20, maxRowsJsonBytes: 16 * 1024 };
const defaults = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app', pagePolicy: policy } as const;

function finish(
  name: string, input: SourceTask, projectKey: string,
  answer: SemanticRuntimeAnswer<unknown>, value: object, lines: string[],
) {
  const { page, summary, coverage, selection, result } = answer;
  const valid = result === Result.Answered;
  const nextCall = valid && page?.nextCursor != null ? {
    name, arguments: { ...input, projectKey, page: { size: page.size || 8, cursor: page.nextCursor } },
  } : null;
  const text = [
    `Saved projectKey=${projectKey} · ${result} · selection=${selection} · coverage=${coverage}.`,
    summary,
    ...(valid ? lines : []),
    ...(page == null ? [] : [`Page: ${page.returnedRows}/${page.totalRows}.`]),
    ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : []),
  ].map(oneLine).join('\n');
  return { answer: { ...answer, value: { ...(valid ? value : {}), nextCall } }, text };
}

export async function renameTask(
  context: Context, projectKey: string, input: PointTask & { readonly newName?: string },
) {
  const { filePath, line, character, newName, page } = input;
  const cursor = { filePath, line, character };
  const common = { ...defaults, projectKey, cursor };
  // Inline templates also live in TypeScript files. Use the actual cursor
  // authority, not the extension, to choose the rename operation.
  const refs = await context.runtime.answerAppQuery({
    ...common, kind: Query.TemplateReferences,
    page: newName == null ? { size: page?.size ?? 8, cursor: page?.cursor } : { size: 0 },
  }) as SemanticRuntimeAnswer<SemanticTemplateReferencesResult>;
  const name = 'aurelia_rename';
  if (refs.result !== Result.Answered) return finish(name, input, projectKey, refs, {}, []);
  if (newName != null && page?.cursor != null && (refs.selection !== Selection.Exact || !refs.value.origin)) {
    return finish(name, input, projectKey, {
      ...refs, result: Result.Invalid, selection: Selection.NotApplicable, coverage: Coverage.NotApplicable,
      summary: 'The original rename target is no longer selected. Restart without a cursor.', page: null,
    }, {}, []);
  }
  if (newName == null || refs.selection !== Selection.Exact || !refs.value.origin) {
    const value = refs.value;
    const lines = [
      ...(refs.coverage === Coverage.Open && value.displayText !== refs.summary ? [value.displayText] : []),
      'References only; no edits. Locations are half-open UTF-16 offsets.',
      ...referenceLines(value),
      ...(newName == null && refs.selection === Selection.Exact ? ['Add newName to request a plan.'] : []),
    ];
    return finish(name, input, projectKey, refs,
      { ...value, candidateRows: value.candidateRows.slice(0, 5), candidateCount: value.candidateRows.length }, lines);
  }
  const plan = await context.runtime.answerAppQuery({
    ...common, newName,
    kind: refs.value.origin === 'typescript-member' ? Query.TemplateRenameFromTypeScript : Query.TemplateRename,
  }) as SemanticRuntimeAnswer<SemanticTemplateRenameResult>;
  if (plan.result !== Result.Answered) return finish(name, input, projectKey, plan, {}, []);
  if (!plan.analysisBasis) throw new Error('Rename plan is missing its source revision.');
  const { edits, candidateRows } = plan.value;
  const window = pageSemanticRuntimeRows(edits, bindSemanticRuntimePageInput({
    size: page?.size ?? 10, cursor: page?.cursor,
  }, {
    queryKey: JSON.stringify([name, input.workspaceRoot, projectKey, cursor, newName]),
    epochKey: JSON.stringify([plan.analysisBasis.revision, edits]),
    orderingKey: 'task-rename-edits-v1',
  }, policy));
  if (window.page.cursorProblem) {
    return finish(name, input, projectKey, {
      ...plan, result: Result.Invalid, selection: Selection.NotApplicable, coverage: Coverage.NotApplicable,
      summary: window.page.cursorProblem.message, page: window.page,
    }, {}, []);
  }
  const value = {
    ...plan.value, origin: refs.value.origin, edits: window.rows, editCount: edits.length,
    candidateRows: candidateRows.slice(0, 5), candidateCount: candidateRows.length,
  };
  const lines = window.rows.length || !edits.length
    ? renameLines({ ...value, candidateRows })
    : ['No edits shown on this page.'];
  if (plan.value.reason && plan.value.displayText !== plan.summary) lines.push(plan.value.displayText);
  if (edits.length > window.rows.length) lines.push('Partial page. Inspect all edits before changing source.');
  if (edits.length) lines.push('After saving, run aurelia_check for the active project.');
  return finish(name, input, projectKey, { ...plan, page: window.page }, value, lines);
}

export async function checkTask(context: Context, projectKey: string, input: SourceTask) {
  const { filePath, page } = input;
  const result = await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.AppDiagnostics, sourceFile: filePath ? { filePath } : undefined,
    page: { size: page?.size ?? 8, cursor: page?.cursor },
  }) as SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>;
  if (result.result !== Result.Answered) return finish('aurelia_check', input, projectKey, result, {}, []);
  const { rows, typeScript, displayText } = result.value;
  const findings = rows.map(({ source, summary, severity, diagnosticKind, diagnosticDomain, typeScriptDiagnosticCode, frameworkErrorCode, missingInputs }) =>
    ({ source, summary, severity, diagnosticKind, diagnosticDomain, typeScriptDiagnosticCode, frameworkErrorCode, missingInputs }));
  const lines = [filePath ? 'File: ' + filePath : 'Scope: selected project.', ...displayText.split('\n'),
    ...findings.map(row => `${sourceLocation(row.source)} [${row.severity} ${row.frameworkErrorCode ?? row.typeScriptDiagnosticCode ?? row.diagnosticKind}] ${row.summary}`)];
  return finish('aurelia_check', input, projectKey, result, { filePath, typeScript, displayText, rows: findings }, lines);
}

// At a command or its target the selected token and the authored value
// are different spans. Follow the parser's split, not a suffix convention.
// Never treat the value as a diagnosis, or choose one of several owners.
function adjacentAttributeValue(answer: SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>) {
  const { activeSource, html, siteKind, sharedOwnerContexts } = answer.value;
  const { attributeSource, attributeName, attributeValue, attributeValueSource } = html;
  if (answer.selection !== Selection.Exact || sharedOwnerContexts?.length
    || !activeSource?.path || activeSource.start == null || activeSource.end == null) return null;
  // A plain name spans the entire raw name. Offer the handoff only
  // when the issuer selected a distinct prefix or the command itself.
  const target = siteKind === 'attribute-name' && activeSource.start === attributeSource?.start
    && attributeName != null && activeSource.end - activeSource.start < attributeName.length;
  if (!target && siteKind !== 'binding-command-name') return null;
  return attributeValueSource?.path === activeSource.path && attributeValue?.trim()
    && attributeValueSource.start != null && attributeValueSource.end != null
    && attributeValueSource.start < attributeValueSource.end ? attributeValueSource : null;
}

export async function explainTask(context: Context, projectKey: string, input: PointTask) {
  const { filePath, line, character } = input;
  const answer = await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.TemplateCursorInfo, cursor: { filePath, line, character },
  }) as SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>;
  if (answer.result !== Result.Answered) return finish('aurelia_explain', input, projectKey, answer, {}, []);
  const { displayText, activeSource, selectedDefinition, selectedBindable, selectedRouteTarget,
    selectedMember, missingInputs, sharedOwnerContexts, siteKind, uncertainty, diagnostics } = answer.value;
  const details = displayText.split('\n');
  if (activeSource) details.push('Source: ' + sourceLocation(activeSource));
  const attributeValueSource = adjacentAttributeValue(answer);
  const checkCall = attributeValueSource && {
    name: 'aurelia_check', arguments: { workspaceRoot: input.workspaceRoot, projectKey, filePath },
  };
  if (checkCall) {
    details.push('Attribute value: ' + sourceLocation(attributeValueSource) + '. For diagnostics beyond this token, check the saved file.',
      'Check call: ' + JSON.stringify(checkCall));
  }
  if (selectedDefinition?.targetSource) details.push('Resource: ' + sourceLocation(selectedDefinition.targetSource));
  if (selectedBindable) {
    const binding = selectedBindable;
    details.push(`Bindable: ${binding.attribute} → ${binding.name}. Mode here: ${binding.usageEffectiveMode ?? 'not established'}`
      + (binding.usageModeAuthority ? ' (' + binding.usageModeAuthority + ')' : ''));
    if (binding.attributeSource) details.push('Attribute: ' + sourceLocation(binding.attributeSource));
    if (binding.propertySource) details.push('Property: ' + sourceLocation(binding.propertySource));
  }
  if (selectedMember?.source) details.push('Member: ' + sourceLocation(selectedMember.source));
  if (selectedRouteTarget?.source) details.push('Route: ' + sourceLocation(selectedRouteTarget.source));
  if (sharedOwnerContexts?.length) details.push(`Multiple template owners: ${sharedOwnerContexts.length}. Check each context.`);
  const shown = diagnostics.slice(0, 5);
  for (const row of shown) {
    details.push(`${sourceLocation(row.source)} [${row.severity}] ${diagnosticMessage(row.summary)}`);
  }
  if (shown.length < diagnostics.length) details.push(`Showing ${shown.length} of ${diagnostics.length} cursor diagnostics.`);
  return finish('aurelia_explain', input, projectKey, answer, {
    activeSource, selectedDefinition, selectedBindable, selectedRouteTarget, selectedMember,
    ...(attributeValueSource ? { attributeValueSource, checkCall } : {}),
    missingInputs, siteKind, uncertainty, sharedOwnerContexts: sharedOwnerContexts?.slice(0, 8),
    diagnostics: shown, diagnosticCount: diagnostics.length,
    ownerCount: sharedOwnerContexts?.length,
  }, details);
}
