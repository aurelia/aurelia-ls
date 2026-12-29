import path from 'node:path';
import {
  canonicalTypeSystemPath,
  SourceFileRole,
  type SemanticNavigationContext,
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerSelection as Selection,
  bindSemanticRuntimePageInput,
  pageSemanticRuntimeRows,
  semanticSourceCursorAtOffset,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
  type SemanticRuntimeSourceCursorInput,
  type SemanticSourceReference,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateReferencesResult,
  type SemanticTemplateRenameResult,
} from '@aurelia-ls/semantic-runtime';
import { editNotice, needsCompilerReview, referenceLine, referenceLines, renameLines, sourceLocation } from '../edit-text.js';
import { diagnosticMessage } from '../result-text.js';
import { bindableTarget, inspectBindables } from './bindables.js';
import { packageCall } from './framework.js';
import { navigationReview } from '../navigation-context.js';
import { invalidProjection, pageCall } from '../continuation.js';
import { finishSourceTask, type TaskResult } from './result.js';
import type { SelectedSource } from './selection.js';
import { taskWorkspace, type TaskWorkspace } from './scope.js';

interface PointTask extends TaskWorkspace {
  readonly page?: SemanticRuntimePageInput;
  readonly filePath: string;
  readonly line?: number;
  readonly character?: number;
  readonly offset?: number;
}

export function validatePoint({ line, character, offset }: PointTask) {
  if (offset == null ? line == null || character == null : line != null || character != null) {
    throw new TypeError('Give either a UTF-16 offset or both line and character, not both forms.');
  }
}

function point(
  context: Context, { filePath, line, character, offset, page }: PointTask, source?: SelectedSource,
): SemanticRuntimeSourceCursorInput | TaskResult {
  if (offset == null) return { filePath, line: line!, character: character! };
  const text = context.readSourceText(filePath);
  // A held offset can outlive its spelling while the *file* remains
  // admitted. Report loss of that selection against this admission, not
  // a malformed fresh request or a fabricated in-bounds point.
  if (source && page?.cursor != null && (text == null || offset > text.length)) {
    const summary = 'The previous point is no longer available. Refresh the source location and restart without a cursor.';
    return { answer: invalidProjection(source.admission, summary, { nextCall: null }), text: summary };
  }
  if (text == null) throw new Error('Cannot read the selected source. Refresh the location.');
  return semanticSourceCursorAtOffset(filePath, text, offset);
}

const policy = { maxSize: 20, maxRowsJsonBytes: 16 * 1024 };
const defaults = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app', pagePolicy: policy } as const;

interface RenameInput extends PointTask {
  readonly newName?: string;
  readonly expectedText?: string;
  readonly view?: 'candidates';
}

export function validateRename(input: RenameInput) {
  validatePoint(input);
  if (input.expectedText != null && !input.newName) throw new TypeError('expectedText requires a newName.');
}

function pointCall(input: PointTask, projectKey: string, name: 'aurelia_rename' | 'aurelia_explain') {
  const { filePath, line, character, offset } = input;
  return { name, arguments: { ...taskWorkspace(input), projectKey, filePath, offset, line, character } };
}

// The client may permit map, check, explain and rename without the
// framework inventory. A refusal must be useful under that same scope.
function recovery(input: PointTask, projectKey: string, blocker: unknown, offerReferences = false) {
  const packagesCall = needsCompilerReview(blocker) ? packageCall(input, projectKey) : null;
  const referencesCall = offerReferences ? pointCall(input, projectKey, 'aurelia_rename') : null;
  return {
    fields: { ...(packagesCall ? { packagesCall } : {}), ...(referencesCall ? { referencesCall } : {}) },
    lines: [
      ...(packagesCall ? [
        'Verify the app’s template compiler import, build aliases and registered commands. If package review is unavailable, report the disputed use and the unverified importer.',
      ] : []),
      ...(referencesCall ? [
        'Inspect known uses, not replacement spans. ' + (blocker === 'route-parameter-key'
          ? 'Check the parameter read, not just its annotation.' : 'After resolving the blocker, save and request a fresh preview.'),
        'References only: ' + JSON.stringify(referencesCall),
      ] : []),
      ...(packagesCall ? ['Check the compiler and its imports: ' + JSON.stringify(packagesCall)] : []),
    ],
  };
}

// The selected token can differ from both the resolved TS member and the
// declaration to edit. Read the actual spelling in the same managed operation.
function selectedToken(context: Context, input: PointTask, source: SemanticSourceReference | null) {
  if (!source?.path || source.start == null || source.end == null || source.start < 0 || source.end <= source.start
    || canonicalTypeSystemPath(path.resolve(input.workspaceRoot, source.path)) !== canonicalTypeSystemPath(input.filePath)) return null;
  const text = context.readSourceText(input.filePath);
  return text != null && source.end <= text.length ? { start: source.start, text: text.slice(source.start, source.end) } : null;
}

// The same candidate can block both a reference claim and a plan. Do
// not borrow either collection's cursor or return a plan on this view.
function candidateEvidence(
  input: RenameInput, projectKey: string,
  answer: SemanticRuntimeAnswer<SemanticTemplateRenameResult | SemanticTemplateReferencesResult>,
) {
  const { candidateRows, targetSource } = answer.value;
  const candidateCount = candidateRows.length;
  const dedicated = input.view === 'candidates';
  if (!dedicated && !candidateCount) return { fields: { candidateCount, candidateRows }, lines: [] };
  if (!answer.analysisBasis) throw new Error('Candidate evidence is missing its source revision.');
  const { filePath, line, character, offset, newName, expectedText } = input;
  const request = dedicated ? input.page : undefined;
  const { rows, page } = pageSemanticRuntimeRows(candidateRows, bindSemanticRuntimePageInput({
    size: request?.size ?? 5, cursor: request?.cursor,
  }, {
    queryKey: JSON.stringify(['rename-candidates', answer.analysisBasis.semanticWorkspaceKey, projectKey,
      canonicalTypeSystemPath(filePath), line, character, offset, newName, expectedText]),
    epochKey: JSON.stringify([answer.analysisBasis.revision, targetSource, candidateRows]),
    orderingKey: 'task-rename-candidates-v1',
  }, { maxSize: 5, maxRowsJsonBytes: 8 * 1024 }));
  const fields = { candidateRows: rows, candidateCount };
  if (dedicated) {
    const summary = page.cursorProblem?.message ?? 'Unproven candidates only. These are not verified references or edits.';
    const response = page.cursorProblem
      ? invalidProjection(answer, summary, {}, page)
      : { ...answer, page, summary };
    return finishSourceTask('aurelia_rename', input, projectKey, response, {
      ...fields, view: input.view, targetSource, selectedMemberName: answer.value.selectedMemberName,
    }, rows.map(referenceLine));
  }
  const candidateCall = pageCall('aurelia_rename', { ...input, projectKey, view: 'candidates' }, page, 5);
  return { fields: { ...fields, candidatePage: page, candidateCall },
    lines: candidateCall ? ['Candidate call: ' + JSON.stringify(candidateCall)] : [] };
}

export async function renameTask(
  context: Context, projectKey: string, input: RenameInput, source?: SelectedSource,
) {
  const { newName, expectedText, page } = input;
  const cursor = point(context, input, source);
  if ('answer' in cursor) return cursor;
  const common = { ...defaults, projectKey, cursor };
  // Inline templates also live in TypeScript files. Use the actual cursor
  // authority, not the extension, to choose the rename operation.
  const refs = await context.runtime.answerAppQuery({
    ...common, kind: Query.TemplateReferences,
    page: newName == null && !input.view ? { size: page?.size ?? 8, cursor: page?.cursor } : { size: 0 },
  }) as SemanticRuntimeAnswer<SemanticTemplateReferencesResult>;
  const name = 'aurelia_rename';
  if (refs.result !== Result.Answered) return finishSourceTask(name, input, projectKey, refs);
  // An ambiguous reference is a finding, not a bad cursor. A spelling
  // guard cannot settle its owner. Never continue an old plan in this case.
  const ambiguous = refs.selection === Selection.Ambiguous;
  if (newName != null && (page?.cursor != null || (expectedText != null && !ambiguous))
    && (refs.selection !== Selection.Exact || !refs.value.origin)) {
    const summary = page?.cursor != null ? 'The original rename target is no longer selected. Restart without a cursor.'
      : 'No plan: expectedText requires an exact rename target. ' + diagnosticMessage(refs.summary);
    return finishSourceTask(name, input, projectKey, invalidProjection(refs, summary, {}));
  }
  if (newName == null || refs.selection !== Selection.Exact || !refs.value.origin) {
    const candidates = candidateEvidence(input, projectKey, refs);
    if ('answer' in candidates) return candidates;
    const review = recovery(input, projectKey, refs.value.editBlocker, newName != null && ambiguous);
    const value = { ...refs.value, ...candidates.fields, ...review.fields };
    const notice = editNotice(refs.coverage, refs.summary, value);
    const explainCall = value.origin === 'template' && (ambiguous || value.editBlocker === 'route-parameter-key')
      ? pointCall(input, projectKey, 'aurelia_explain') : null;
    const lines = [
      ...(notice && notice !== refs.summary ? [notice] : []),
      newName == null ? 'References only; no edits. Locations are half-open UTF-16 offsets.'
        : 'No edit plan. The selected spelling does not establish one exact rename target.',
      ...referenceLines(value),
      ...candidates.lines, ...review.lines,
      ...(explainCall ? ['Inspect this token: ' + JSON.stringify(explainCall)] : []),
      ...(newName == null && value.editBlocker == null && refs.selection === Selection.Exact && refs.coverage === Coverage.Complete
        ? ['Add newName to request a plan.'] : []),
    ];
    // A reference page cannot be used as an edit-plan cursor.
    return finishSourceTask(name, input, projectKey, newName == null ? refs : { ...refs, page: null },
      { ...value, ...(explainCall ? { explainCall } : {}) }, lines);
  }
  const plan = await context.runtime.answerAppQuery({
    ...common, newName,
    kind: refs.value.origin === 'typescript-member' ? Query.TemplateRenameFromTypeScript : Query.TemplateRename,
  }) as SemanticRuntimeAnswer<SemanticTemplateRenameResult>;
  if (plan.result !== Result.Answered) return finishSourceTask(name, input, projectKey, plan);
  if (!plan.analysisBasis) throw new Error('Rename plan is missing its source revision.');
  const { edits, activeSource } = plan.value;
  const token = selectedToken(context, input, activeSource);
  const selectedText = token?.text ?? null;
  if (expectedText != null && expectedText !== selectedText) {
    // On a fresh refusal the semantic owner may deliberately withhold the
    // source. Keep its reason, without disclosing any edits for a failed guard.
    const refusal = selectedText == null && page?.cursor == null && plan.value.reason
      ? ' ' + diagnosticMessage(plan.summary) : '';
    const summary = `No plan: expected ${JSON.stringify(expectedText)}, selected ${selectedText == null ? 'unverified' : JSON.stringify(selectedText)}. Refresh the source location.` + refusal;
    return finishSourceTask(name, input, projectKey, invalidProjection(plan, summary, {}));
  }
  const candidates = candidateEvidence(input, projectKey, plan);
  if ('answer' in candidates) return candidates;
  // Bind even a one-page review to the entire selection, not just the old
  // tokens: an additional caller can leave every earlier span untouched.
  const at = token ? { filePath: input.filePath, offset: token.start }
    : { filePath: cursor.filePath, line: cursor.line, character: cursor.character };
  const scope = {
    queryKey: JSON.stringify([name, plan.analysisBasis.semanticWorkspaceKey, projectKey, at, newName, expectedText]),
    epochKey: JSON.stringify([plan.analysisBasis.revision, selectedText, plan.value.targetSource, edits, plan.value.preservedAliases]),
    orderingKey: 'task-rename-edits-v2',
  };
  const window = pageSemanticRuntimeRows(edits, bindSemanticRuntimePageInput({
    size: page?.size ?? 10, cursor: page?.cursor,
  }, scope, policy));
  if (window.page.cursorProblem) {
    return finishSourceTask(name, input, projectKey, invalidProjection(plan, window.page.cursorProblem.message, {}, window.page));
  }
  const first = edits.length
    ? pageSemanticRuntimeRows(edits, bindSemanticRuntimePageInput({ size: 0 }, scope, policy)).page
    : null;
  const recheckCall = pageCall(name, { ...taskWorkspace(input), projectKey, ...at, newName, expectedText }, first, 10);
  const partial = edits.length > window.rows.length;
  const editKinds = [...new Set(edits.map(edit => edit.editKind))];
  const review = recovery(input, projectKey, plan.value.editBlocker, plan.value.status !== 'available');
  const explainCall = refs.value.origin === 'template' && plan.value.editBlocker === 'route-parameter-key'
    ? pointCall(input, projectKey, 'aurelia_explain') : null;
  const value = {
    ...(explainCall ? { explainCall } : {}),
    ...plan.value, origin: refs.value.origin, edits: window.rows, editCount: edits.length,
    ...review.fields,
    selectedText, newName, editKinds, partial, recheckCall,
    ...candidates.fields,
  };
  const lines = window.rows.length || !edits.length
    ? renameLines(value)
    : ['No edits shown on this page.'];
  lines.push(...candidates.lines);
  const notice = editNotice(plan.coverage, plan.summary, plan.value);
  if (notice && notice !== plan.summary) lines.push(notice);
  lines.push(...review.lines);
  if (explainCall) lines.push('Inspect this token: ' + JSON.stringify(explainCall));
  if (partial) lines.push('Partial page. Inspect all edits before changing source.');
  if (recheckCall) {
    lines.push('Recheck before editing. This returns the first page only if the whole plan is still current. It does not prove behavior is preserved.',
      'Recheck call: ' + JSON.stringify(recheckCall),
      'No writes. After saving, run aurelia_check for this project without a file filter.');
  }
  const heading = edits.length
    ? `Selected ${JSON.stringify(selectedText ?? plan.value.placeholder)} → ${JSON.stringify(newName)} · ${window.rows.length} of ${edits.length} edits shown`
      + ` · projectKey=${projectKey} · coverage=${plan.coverage}.`
    : review.fields.referencesCall ? `No rename to ${JSON.stringify(newName)} · projectKey=${projectKey} · coverage=${plan.coverage}.`
      : undefined;
  if (edits.length) {
    lines.unshift(`Verify declaration/scope at ${sourceLocation(plan.value.targetSource)}, not just spelling. Use saved UTF-16 positions including BOM and original line endings.`);
  }
  return finishSourceTask(name, input, projectKey, { ...plan, page: window.page }, value, lines, heading);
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

// Name the two ends of the write separately. An item isn't a replacement
// array, and the control's text can become a number before assignment.
function formWriteLines(
  write: NonNullable<SemanticTemplateCursorInfoResult['formWrite']>,
  member?: SemanticSourceReference | null,
) {
  const lines = [write.summary];
  if (write.detail) lines.push(write.detail);
  // A mismatch already names both sides in the explanation. Keep the
  // independently located diagnostic, not another copy of that comparison.
  if (!write.mismatch && write.writeType && write.destinationType) {
    const incoming = write.controlText && write.converters.length ? 'Control: text. ' : '';
    lines.push(`${incoming}Write type: ${write.textWrite ? 'text' : write.writeType}. Property type: ${write.destinationType}.`);
  }
  const links = new Map<string, string>();
  const add = (label: string, source?: SemanticSourceReference | null, name?: string) => {
    if (!source) return;
    const location = sourceLocation(source);
    if (!links.has(location)) links.set(location, name ? `${label} ${name}` : label);
  };
  add('Converter', write.converterSource);
  add('fromView', write.fromViewSource);
  add('Getter', write.getterSource);
  add('Setter', write.setterSource);
  add('Bound property', write.declarationSource);
  add('Supplied value', write.valueSource, write.valueName);
  add('Matcher', write.matcherSource, write.matcherName);
  add('Member', member);
  for (const [location, role] of links) lines.push(`${role}: ${location}`);
  return lines;
}

interface ExplainInput extends PointTask {
  readonly view?: 'bindables' | 'navigation';
}

export function validateExplain(input: ExplainInput) {
  validatePoint(input);
  if (input.page && !input.view) throw new TypeError('Only view=bindables or view=navigation accepts a page.');
}

export async function explainTask(context: Context, projectKey: string, input: ExplainInput, source?: SelectedSource) {
  const { filePath } = input;
  const cursor = point(context, input, source);
  if ('answer' in cursor) return cursor;
  const selector = { ...input, view: 'navigation' } as const;
  const location = { projectKey, workspaceRoot: input.workspaceRoot, cursor };
  const navigation = async () => await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.NavigationContext, cursor,
    ...(input.view === 'navigation' ? { includeIncoming: true } : {}),
  }) as SemanticRuntimeAnswer<SemanticNavigationContext>;
  // A verified template reader and its script counterpart share the
  // same saved-input review. Keep the initiating token, not a guessed
  // declaration/name, when opening examples for this exact access.
  const inspect = (value: SemanticNavigationContext, basis: SemanticRuntimeAnswer<unknown>['analysisBasis']) => {
    const review = navigationReview(value, basis, { ...location, page: input.page });
    const incomingCall = value.reader?.incoming === null && input.view == null
      ? { name: 'aurelia_explain', arguments: { ...selector, projectKey } } : null;
    return {
      page: value.reader?.incoming === null && !review.page.cursorProblem ? null : review.page,
      fields: { navigationContext: review.context, ...(incomingCall ? { incomingCall } : {}) },
      lines: review.lines,
      actions: incomingCall ? ['Incoming examples: ' + JSON.stringify(incomingCall)] : [],
    };
  };
  const standalone = (answer: SemanticRuntimeAnswer<SemanticNavigationContext>) => {
    if (answer.result !== Result.Answered) return finishSourceTask('aurelia_explain', input, projectKey, answer);
    const review = inspect(answer.value, answer.analysisBasis);
    const { page } = review;
    if (page?.cursorProblem) return finishSourceTask('aurelia_explain', input, projectKey,
      invalidProjection(answer, page.cursorProblem.message, {}, page));
    return finishSourceTask('aurelia_explain', selector, projectKey, { ...answer, page }, review.fields,
      [...review.lines, ...review.actions]);
  };
  if (input.view === 'navigation') return standalone(await navigation());
  const answer = await context.runtime.answerAppQuery({
    ...defaults, projectKey, kind: Query.TemplateCursorInfo, cursor, savedDocument: true,
  }) as SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>;
  if (answer.result !== Result.Answered) return finishSourceTask('aurelia_explain', input, projectKey, answer);
  if (input.view === 'bindables') {
    const detail = await inspectBindables(context, projectKey, cursor, answer, input.page);
    return finishSourceTask('aurelia_explain', input, projectKey, detail.answer, detail.value, detail.lines);
  }
  // Inline templates also live in scripts. Keep the token's own diagnostics
  // and definition; only try the other authority when no template was found.
  if (source?.owner.role === SourceFileRole.AppSource && answer.selection === Selection.Absent
    && !answer.value.activeSource && !answer.value.navigationContext) {
    const call = await navigation();
    if (call.result === Result.Answered && call.value.selection) return standalone(call);
  }
  const route = answer.value.navigationContext && inspect(answer.value.navigationContext, answer.analysisBasis);
  const bindablesCall = bindableTarget(answer) && {
    name: 'aurelia_explain', arguments: { ...input, projectKey, view: 'bindables' },
  };
  const { displayText, activeSource, selectedDefinition, selectedBindable: candidate, selectedRouteTarget, formWrite,
    selectedMember, missingInputs, sharedOwnerContexts, siteKind, uncertainty, diagnostics } = answer.value;
  const selectedBindable = candidate?.attributeOrigin === 'open' ? null : candidate;
  const owners = sharedOwnerContexts?.slice(0, 8).map(owner =>
    owner.selectedBindable?.attributeOrigin === 'open' ? { ...owner, selectedBindable: null } : owner);
  const details = displayText === answer.summary ? [] : displayText.split('\n');
  const review = recovery(input, projectKey, uncertainty?.category);
  if (sharedOwnerContexts?.length) {
    details.unshift(`Multiple template owners: ${sharedOwnerContexts.length}. The cursor preview is not a shared contract.`);
  }
  if (route) details.unshift(...route.lines);
  if (formWrite) details.unshift(...formWriteLines(formWrite, selectedMember?.source));
  if (activeSource) details.push('Source: ' + sourceLocation(activeSource));
  details.push(...review.lines);
  const attributeValueSource = adjacentAttributeValue(answer);
  const checkCall = attributeValueSource && {
    name: 'aurelia_check', arguments: { ...taskWorkspace(input), projectKey, filePath },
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
  if (!formWrite && selectedMember?.source) details.push('Member: ' + sourceLocation(selectedMember.source));
  if (selectedRouteTarget?.source) {
    details.push((route ? 'Template route declaration: ' : 'Route: ') + sourceLocation(selectedRouteTarget.source));
  }
  if (bindablesCall) details.push('Bindables call: ' + JSON.stringify(bindablesCall));
  const shown = diagnostics.slice(0, 5);
  for (const row of shown) {
    details.push(`${sourceLocation(row.source)} [${row.severity}] ${diagnosticMessage(row.summary)}`);
  }
  if (shown.length < diagnostics.length) details.push(`Showing ${shown.length} of ${diagnostics.length} cursor diagnostics.`);
  if (route) details.push(...route.actions);
  return finishSourceTask('aurelia_explain', route ? selector : input, projectKey, route ? { ...answer, page: route.page } : answer, {
    ...route?.fields,
    ...(formWrite && { formWrite }),
    activeSource, selectedDefinition, selectedBindable, selectedRouteTarget, selectedMember,
    ...(attributeValueSource ? { attributeValueSource, checkCall } : {}),
    ...(bindablesCall ? { bindablesCall } : {}),
    ...review.fields,
    ...(candidate?.attributeOrigin === 'open' ? { unresolvedAttribute: true } : {}),
    missingInputs, siteKind, uncertainty, sharedOwnerContexts: owners,
    diagnostics: shown, diagnosticCount: diagnostics.length,
    ownerCount: sharedOwnerContexts?.length,
  }, details, route ? `Saved projectKey=${projectKey} · template token=${answer.selection} · coverage=${answer.coverage}.` : undefined);
}
