import type { AureliaDocsFetchResult, AureliaPatternExample, AureliaPatternMenuItem } from '@aurelia-ls/patterns';
import { isRouterMigrationTarget, semanticFrameworkProfileLabel } from '@aurelia-ls/semantic-runtime';
import { frameworkReviewText, isFrameworkReviewPage } from './framework-review.js';
import { editEvidence, editNotice, needsCompilerReview } from './edit-text.js';
import { isRouterMigration, oneLine, routerMigrationText } from './router-migration.js';

export function aureliaMcpResultText(value: unknown): string {
  if (isRecord(value)) {
    const tool = typeof value.tool === 'string' ? value.tool : 'aurelia';
    const payload = value.value;
    if (isSemanticAnswer(payload)) {
      const displayText = semanticAnswerDisplayText(payload);
      if (displayText != null) {
        return `${tool}: ${payload.summary}\n${displayText}`;
      }
      return `${tool}: ${payload.summary}`;
    }
    if (isRecord(payload)) {
      const guidance = guidanceText(payload);
      if (guidance != null) {
        return `${tool}: ${guidance}`;
      }
      const displayText = topLevelDisplayText(payload);
      const semanticChildren: { key: string; child: { readonly summary: string } }[] = [];
      for (const [key, child] of Object.entries(payload)) {
        if (isSemanticAnswer(child)) {
          semanticChildren.push({ key, child });
        }
      }
      if (displayText != null && semanticChildren.length === 0) {
        return `${tool}: ${displayText}`;
      }
      const lines = [`${tool}: returned structured content.`];
      if (displayText != null) {
        lines.push(displayText);
      }
      for (const { key, child } of semanticChildren) {
        lines.push(`${key}: ${child.summary}`);
      }
      return lines.join('\n');
    }
    return `${tool}: returned structured content.`;
  }
  return 'Aurelia MCP returned structured content.';
}

// Use a fence longer than any run in the sample, including documentation
// about Markdown itself. Never re-open source files to construct the text.
function codeBlock(language: string, code: string): string {
  const marker = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/gu)].map(match => match[0].length + 1)));
  return marker + language + '\n' + code + (code.endsWith('\n') ? '' : '\n') + marker;
}

function guidanceText(payload: Record<string, unknown>): string | null {
  if (Array.isArray(payload.items) && !('query' in payload) && payload.items.every(isPatternMenuItem)) {
    if (payload.items.length === 0) return 'Pattern menu returned no results.';
    return [
      `Pattern menu returned ${payload.items.length} result(s). Use aurelia_pattern_example with patternId:`,
      ...payload.items.map(item => `${item.patternId}: ${item.title}`),
    ].join('\n');
  }
  if (isPatternExample(payload)) {
    const { patternId, title, source, guidance, adaptation, support } = payload;
    const followUp = support.followUp?.map(row => row.queryKind == null ? row.tool : `${row.tool}:${row.queryKind}`);
    return [
      `Pattern ${patternId}: ${title}.`,
      guidance.summary,
      payload.applicability,
      ...adaptation.assumptions.map(item => 'Assumes: ' + item.summary),
      ...guidance.whenNotToUse.map(item => 'Not for: ' + item),
      ...source.files.map(file => file.path + '\n' + codeBlock(file.language, file.contents)),
      ...adaptation.handoffNotes.map(item => item.summary + ' ' + item.action),
      followUp?.length ? 'Follow-up: ' + followUp.join(', ') + '. Use the target workspace after saving.' : '',
      ...(support.refs ?? []).map(ref => ref.title + ': ' + ref.url),
    ].filter(Boolean).join('\n');
  }
  if (isDocsFetch(payload)) {
    const lines = [payload.displayText];
    for (const section of payload.sections) {
      const label = section.headingPath.join(' / ') || payload.title;
      lines.push(`${label} (lines ${section.startLine}–${section.endLine})`);
      if (section.prose) lines.push(section.prose);
      for (const fence of section.codeFences) {
        if (!fence.code) continue;
        lines.push(`Example at line ${fence.startLine}${fence.truncated ? ' (truncated)' : ''}:`, codeBlock(fence.language, fence.code));
      }
    }
    const empty = payload.sections.every(section => !section.prose && !section.codeFences.length);
    if (empty || payload.truncated) {
      if (empty) lines.push('Heading only; inspect a subsection.');
      if (payload.truncated) lines.push('Partial excerpt. Fetch a specific section or increase maxChars (up to 12000).');
      const current = payload.sections.at(-1)?.sectionAnchor;
      const start = payload.availableSections.findIndex(item => item.sectionAnchor === current) + 1;
      const next = payload.availableSections.slice(start, start + 5).flatMap(item =>
        item.sectionAnchor == null ? [] : [item.sectionAnchor]);
      if (next.length) lines.push('Following sectionAnchor values: ' + next.join(', '));
    }
    return lines.join('\n');
  }
  return null;
}

function isPatternMenuItem(value: unknown): value is AureliaPatternMenuItem {
  return isRecord(value)
    && typeof value.patternId === 'string'
    && typeof value.title === 'string'
    && typeof value.summary === 'string';
}

function isPatternExample(value: Record<string, unknown>): value is Record<string, unknown>
  & AureliaPatternExample & { applicability?: string } {
  return typeof value.patternId === 'string' && typeof value.title === 'string'
    && isRecord(value.guidance) && Array.isArray(value.guidance.whenNotToUse)
    && isRecord(value.source) && Array.isArray(value.source.files)
    && isRecord(value.adaptation) && Array.isArray(value.adaptation.assumptions)
    && Array.isArray(value.adaptation.handoffNotes) && isRecord(value.support);
}

function isDocsFetch(value: Record<string, unknown>): value is Record<string, unknown>
  & AureliaDocsFetchResult & { displayText: string } {
  return typeof value.documentPath === 'string' && typeof value.displayText === 'string'
    && Array.isArray(value.sections) && Array.isArray(value.availableSections);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isSemanticAnswer(value: unknown): value is { readonly summary: string } {
  return isRecord(value) && typeof value.summary === 'string';
}

function semanticAnswerDisplayText(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const lines: string[] = [];
  const answerState = semanticAnswerStateText(value);
  if (answerState != null) {
    lines.push(answerState);
  }
  const body = value.value;
  if (isRecord(body)) {
    const catalog = isRecord(body.catalogRow) ? body.catalogRow
      : body.totalRows != null && body.returnedRows === 1 && Array.isArray(body.rows) && isRecord(body.rows[0])
        ? body.rows[0] : null;
    if (catalog?.requiresCursor === true) {
      lines.push('Use cursor: {filePath, line, character} with a zero-based UTF-16 position.'
        + (catalog.supportsSourceFile === false ? ' Omit sourceFile and sourceFilePath; use projectKey for project selection.' : ''));
    }
  }
  if (value.result === 'invalid' && !isRouterMigration(value.value)) {
    // The top-level summary carries the refusal. Stale nested evidence or
    // old selectors are not a way forward.
    return lines.join('\n') || null;
  }
  if (isRouterMigration(value.value)) {
    lines.push(routerMigrationText(value.value));
  } else if (isFrameworkReviewPage(value.value)) {
    const revision = isRecord(value.analysisBasis) ? value.analysisBasis.revision : null;
    lines.push(frameworkReviewText(value.value, typeof revision === 'string' ? revision : 'unavailable',
      !isRecord(value.page) || value.page.cursor == null));
    if (!value.value.nextCall && isRecord(value.page) && value.page.nextCursor != null) {
      lines.push('More evidence: repeat these selectors with nextCursor as page.cursor and a positive page.size.');
    }
  } else if (isRecord(value.value) && typeof value.value.displayText === 'string') {
    if (value.value.displayText !== value.summary && !Array.isArray(value.value.edits)) lines.push(value.value.displayText);
  } else {
    const displayText = topLevelDisplayText(value);
    if (displayText != null) {
      lines.push(displayText);
    }
  }
  const buildProfile = buildProfilePreview(value.value);
  if (buildProfile != null) lines.push(buildProfile);
  const analysisDepth = semanticAnswerAnalysisDepthText(value.analysisDepth);
  if (analysisDepth != null) {
    lines.push(analysisDepth);
  }
  const applicationEntrypointPolicy = semanticAnswerApplicationEntrypointPolicyText(
    value.applicationEntrypointPolicy,
  );
  if (applicationEntrypointPolicy != null) {
    lines.push(applicationEntrypointPolicy);
  }
  const templateAnalysisBreadth = semanticAnswerTemplateAnalysisBreadthText(value.templateAnalysisBreadth);
  if (templateAnalysisBreadth != null) {
    lines.push(templateAnalysisBreadth);
  }
  const page = semanticAnswerPageText(value.page);
  if (page != null) {
    lines.push(page);
  }
  // The summary names only a few app candidates. Text clients also need
  // the exact key for each returned project, including non-default roots.
  if (isRecord(value.value) && Array.isArray(value.value.projects)) {
    for (const project of value.value.projects) {
      if (!isRecord(project)) continue;
      const { projectKey, rootDir } = project;
      if (typeof projectKey === 'string' && typeof rootDir === 'string') {
        lines.push(`Project: ${JSON.stringify({ projectKey, rootDir })}`);
      }
    }
    if (isRecord(value.page) && value.page.nextCursor != null) {
      lines.push('For more project keys, pass nextCursor as projectPage.cursor with a positive projectPage.size.');
    }
  }
  const edits = editPreview(value);
  if (edits) lines.push(...edits.lines);
  const rowPreview = edits || isRouterMigration(value.value) ? null : semanticAnswerRowPreview(value.value);
  if (rowPreview != null) {
    lines.push(rowPreview);
  }
  if (isRecord(value.value) && Array.isArray(value.value.rows) && typeof value.value.queryCount === 'number') {
    for (const [index, child] of value.value.rows.entries()) {
      if (!isRecord(child) || !isRecord(child.answer)) continue;
      const preview = editPreview(child.answer);
      if (!preview) continue;
      // Batch summaries are sampled. A later refusal still needs the
      // issuer's reason at this query, not just a generic status code.
      const notice = preview.message == null ? '' : ' ' + diagnosticMessage(preview.message);
      lines.push(`#${index + 1} ${String(child.queryKind)}:${notice}`, ...preview.lines);
      const childPage = semanticAnswerPageText(child.answer.page);
      if (childPage) lines.push(childPage);
    }
  }
  const continuations = semanticAnswerContinuationText(value);
  if (continuations != null) {
    lines.push(continuations);
  }
  const nestedContinuations = nestedSemanticAnswerContinuationText(value.value);
  if (nestedContinuations != null) {
    lines.push(nestedContinuations);
  }
  if (isRecord(body)) lines.push(...nestedPageHints(body));
  return lines.length === 0 ? null : lines.join('\n');
}

// Named overview samples have their own cursors, not a cursor on the
// enclosing request. Preserve the issuing projection and public selectors.
function nestedPageHints(body: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const [label, child] of Object.entries(body)) {
    if (!isRecord(child) || child.result !== 'answered' || !isRecord(child.page)
      || child.page.nextCursor == null || !Array.isArray(child.continuations)) continue;
    const next: unknown = child.continuations.find(item => isRecord(item) && item.kind === 'next-page'
      && isRecord(item.targetQuery) && (!Array.isArray(item.blockers) || !item.blockers.length));
    if (!isRecord(next) || !isRecord(next.targetQuery)) continue;
    const { kind: queryKind, ...selectors } = next.targetQuery;
    lines.push(`${label}: ${JSON.stringify({ queryKind, ...selectors })}`);
  }
  return lines.length === 0 ? [] : ['Next pages: aurelia_app_query on the same workspace and project, before other app queries:', ...lines];
}

function editPreview(answer: Record<string, unknown>) {
  if (answer.result !== 'answered' || !isRecord(answer.value)) return null;
  const { value } = answer;
  const review = needsCompilerReview(value.editBlocker)
    || (isRecord(value.uncertainty) && needsCompilerReview(value.uncertainty.category));
  const evidence = editEvidence(value);
  if (!evidence && !review) return null;
  return {
    message: editNotice(answer.coverage, answer.summary, value),
    lines: [...(evidence ?? []), ...editFollowUp(answer, review)],
  };
}

function editFollowUp(answer: Record<string, unknown>, review: boolean): string[] {
  // A protected key or a compiler-dependent edit can still have proven
  // references to page. Don't offer a rename over an issuer's blocker.
  const referencesOnly = review || (isRecord(answer.value) && answer.value.editBlocker != null);
  const lines = review ? [
    'Check the compiler and its imports with aurelia_project_configurations, view=packages and the same workspace scope and projectKey.',
  ] : [];
  if (!Array.isArray(answer.continuations)) return lines;
  const next: unknown = answer.continuations.find(item => isRecord(item) && isRecord(item.targetQuery)
    && (!referencesOnly || item.targetQuery.kind === 'template-references')
    && ['template-rename-from-typescript', 'template-rename', 'template-references'].includes(String(item.targetQuery.kind))
    && item.targetQuery.cursor != null && (!Array.isArray(item.blockers) || item.blockers.length === 0));
  if (!isRecord(next) || !isRecord(next.targetQuery)) return lines;
  const { kind: queryKind, ...selectors } = next.targetQuery;
  const hint = queryKind === 'template-references' ? '' : '; add newName for an edit plan';
  return [...lines, `aurelia_app_query selectors (same workspace/project; no sourceFilePath${hint}): ${JSON.stringify({ queryKind, ...selectors })}`];
}

/** A batch has one selected project. Show its overview once, even if several rows requested it. */
function buildProfilePreview(value: unknown): string | null {
  if (!isRecord(value)) return null;
  let profile = value.command === 'build' || value.command === 'serve' ? value : value.buildProfile;
  const lines: string[] = [];
  if (!isRecord(profile) && typeof value.queryCount === 'number' && Array.isArray(value.rows)) {
    for (const row of value.rows) {
      if (!isRecord(row) || row.queryKind !== 'app-overview' || !isRecord(row.answer)
        || !isRecord(row.answer.value) || !isRecord(row.answer.value.buildProfile)) continue;
      const child = row.answer.value.buildProfile;
      profile = child;
      // Single answers already include the static profile in their semantic display text.
      if (typeof child.summary === 'string') lines.push(child.summary);
      break;
    }
  }
  if (!isRecord(profile) || !Array.isArray(profile.diagnostics)) return null;
  const diagnostics = profile.diagnostics.filter(isRecord);
  if (diagnostics.length > 0) {
    const preview = diagnostics.slice(0, 2).map(row =>
      ['severity', 'code', 'source', 'message'].map(key => compactRowField(key, row[key])).filter(Boolean).join(', '));
    const more = diagnostics.length > preview.length ? ` | +${diagnostics.length - preview.length} more in structuredContent` : '';
    lines.push(`Build configuration: ${preview.join(' | ')}${more}`);
  }
  return lines.length ? lines.join('\n') : null;
}

function semanticAnswerStateText(value: Record<string, unknown>): string | null {
  const states: string[] = [];
  if (typeof value.result === 'string' && value.result !== 'answered') {
    states.push(`result=${value.result}`);
  }
  if (typeof value.selection === 'string' && value.selection !== 'exact' && value.selection !== 'not-applicable') {
    states.push(`selection=${value.selection}`);
  }
  if (typeof value.coverage === 'string' && value.coverage !== 'complete') {
    states.push(`coverage=${value.coverage}`);
  }
  return states.length === 0 ? null : `Answer state: ${states.join('; ')}.`;
}

function semanticAnswerAnalysisDepthText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0
    ? `Analysis depth used: ${value}.`
    : null;
}

function semanticAnswerApplicationEntrypointPolicyText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0
    ? `Application entrypoint policy used: ${value}.`
    : null;
}

function semanticAnswerTemplateAnalysisBreadthText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0
    ? `Template analysis breadth used: ${value}.`
    : null;
}

function topLevelDisplayText(value: unknown): string | null {
  return isRecord(value) && typeof value.displayText === 'string'
    ? value.displayText
    : null;
}

function semanticAnswerPageText(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const returned = typeof value.returnedRows === 'number' ? value.returnedRows : null;
  const total = typeof value.totalRows === 'number' ? value.totalRows : null;
  const size = typeof value.size === 'number' ? value.size : null;
  const nextCursor = typeof value.nextCursor === 'string' ? value.nextCursor : null;
  const clamped = value.clamped === true && typeof value.requestedSize === 'number' && typeof value.maxSize === 'number'
    ? ` Clamped requested size ${value.requestedSize} to max ${value.maxSize}.`
    : '';
  const byteClamped = value.byteClamped === true
    && typeof value.estimatedRowsJsonBytes === 'number'
    && typeof value.maxRowsJsonBytes === 'number'
    ? ` Row payload target stopped this page at ~${value.estimatedRowsJsonBytes} JSON byte(s) against target ${value.maxRowsJsonBytes}.`
    : '';
  if (returned == null && size == null && nextCursor == null) {
    const text = `${clamped}${byteClamped}`;
    return text.length === 0 ? null : `Page:${text}`;
  }
  return [
    `Page: returned ${returned ?? '?'}${total == null ? '' : ` of ${total}`} row(s)`,
    size == null ? '' : ` at size ${size}`,
    nextCursor == null ? '.' : `; nextCursor=${nextCursor}.`,
    clamped,
    byteClamped,
  ].join('');
}

function semanticAnswerRowPreview(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.rows) || value.rows.length === 0) {
    return null;
  }
  const rows = value.rows
    .filter(isRecord)
    .slice(0, 3)
    .map(compactRowPreviewText)
    .filter((text) => text.length > 0);
  if (rows.length === 0) {
    return null;
  }
  const remaining = value.rows.length - rows.length;
  const preview = `${rows.join(' | ')}${remaining > 0 ? ` | +${remaining} more in structuredContent` : ''}`;
  return `Rows: ${preview}${/[.!?]$/u.test(preview) ? '' : '.'}`;
}

const ROW_PREVIEW_KEYS = [
  'id',
  'title',
  'label',
  'queryKind',
  'kind',
  'diagnosticKind',
  'siteKind',
  'demandKind',
  'requiredCapability',
  'admissionState',
  'availabilityState',
  'actionability',
  'authoredName',
  'recommendedModuleName',
  'blockingOpenSeamCount',
  'seamKindKey',
  'seamKindKeys',
  'domain',
  'severity',
  'name',
  'source',
  'target',
  'sourceName',
  'targetName',
  'definitionName',
  'memberName',
  'route',
  'path',
  'filePath',
  'frameworkProfile',
  'acceptedVersion',
  'applicationState',
  'diagnosticCount',
  'rawRowCount',
  'variantCount',
  'boundaryKinds',
  'pressureKind',
  'pressureKinds',
  'affectedMaterializationCount',
  'affectedProductCount',
  'reasonKinds',
  'expression',
  'sourceExpression',
  'targetExpression',
  'message',
  'sampleSummary',
  'summary',
] as const;

/** Keep the diagnostic's explanation together without letting one message consume a preview. */
export function diagnosticMessage(summary: string): string {
  const message = oneLine(summary.slice(0, 321));
  return message.length <= 320 ? message : message.slice(0, 317).replace(/[\uD800-\uDBFF]$/u, '') + '...';
}

function compactRowPreviewText(row: Record<string, unknown>): string {
  const preferred = ROW_PREVIEW_KEYS
    .filter((key) => key in row)
    .map((key) => key === 'summary' && 'diagnosticKind' in row && typeof row.summary === 'string'
      ? `summary=${diagnosticMessage(row.summary)}`
      : compactRowField(key, row[key]))
    .filter((text): text is string => text != null)
    .slice(0, 5);
  if (preferred.length > 0) {
    return preferred.join(', ');
  }
  return Object.entries(row)
    .filter(([, value]) => isCompactScalar(value))
    .slice(0, 4)
    .map(([key, value]) => compactRowField(key, value))
    .filter((text): text is string => text != null)
    .join(', ');
}

function compactRowField(key: string, value: unknown): string | null {
  const rendered = compactRowFieldValue(value);
  if (rendered == null) {
    return null;
  }
  const compact = compactRenderedRowField(key, rendered);
  return `${key}=${compact}`;
}

function compactRenderedRowField(key: string, rendered: string): string {
  const maxLength = rowFieldMaxLength(key);
  if (rendered.length <= maxLength) {
    return rendered;
  }
  if (isPathLikeRowField(key, rendered)) {
    return compactPathLikeField(rendered, maxLength);
  }
  return `${rendered.slice(0, Math.max(0, maxLength - 3))}...`;
}

function rowFieldMaxLength(key: string): number {
  switch (key) {
    case 'message':
    case 'sampleSummary':
    case 'summary':
      return 160;
    case 'source':
    case 'target':
    case 'path':
    case 'filePath':
      return 120;
    default:
      return 80;
  }
}

function isPathLikeRowField(key: string, rendered: string): boolean {
  // A slash in prose (e.g. "topology/configuration") is not a path.
  if (key === 'message' || key === 'summary' || key === 'sampleSummary') return false;
  return key === 'source'
    || key === 'target'
    || key === 'path'
    || key === 'filePath'
    || rendered.includes('/')
    || rendered.includes('\\');
}

function compactPathLikeField(rendered: string, maxLength: number): string {
  const normalized = rendered.replaceAll('\\', '/');
  const markerIndex = normalized.lastIndexOf('@');
  const suffix = markerIndex >= 0 ? normalized.slice(markerIndex) : '';
  const pathPart = markerIndex >= 0 ? normalized.slice(0, markerIndex) : normalized;
  const prefix = '.../';
  const availablePath = maxLength - prefix.length - suffix.length;
  if (availablePath <= 8) {
    return `${prefix}${normalized.slice(-(maxLength - prefix.length))}`;
  }
  return `${prefix}${pathPart.slice(-availablePath)}${suffix}`;
}

function isCompactScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function compactRowFieldValue(value: unknown): string | null {
  if (isCompactScalar(value)) {
    return String(value);
  }
  if (Array.isArray(value)) {
    const compactValues = value
      .map(compactRowFieldValue)
      .filter((text): text is string => text != null)
      .slice(0, 4);
    if (compactValues.length === 0) {
      return null;
    }
    return compactValues.length < value.length
      ? `[${compactValues.join('|')}|+${value.length - compactValues.length}]`
      : `[${compactValues.join('|')}]`;
  }
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.label === 'string') {
    return value.label;
  }
  if (typeof value.path === 'string') {
    const start = typeof value.start === 'number' ? `@${value.start}` : '';
    return `${value.path}${start}`;
  }
  if (typeof value.filePath === 'string') {
    const start = typeof value.start === 'number' ? `@${value.start}` : '';
    return `${value.filePath}${start}`;
  }
  return null;
}

function semanticAnswerContinuationText(value: Record<string, unknown>): string | null {
  if (!Array.isArray(value.continuations) || value.continuations.length === 0) {
    return null;
  }
  const rows = orderedContinuationRows(value.continuations)
    .slice(0, 4)
    .map(compactContinuationText);
  const remaining = value.continuations.length - rows.length;
  return `Continuations: ${rows.join('; ')}${remaining > 0 ? `; +${remaining} more` : ''}.`;
}

function nestedSemanticAnswerContinuationText(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.rows)) {
    return null;
  }
  const rows: string[] = [];
  for (const child of value.rows) {
    if (!isRecord(child) || !isRecord(child.answer)) {
      continue;
    }
    const continuations = child.answer.continuations;
    if (!Array.isArray(continuations) || continuations.length === 0) {
      continue;
    }
    const label = typeof child.queryKind === 'string'
      ? child.queryKind
      : typeof child.index === 'number'
        ? `#${child.index}`
        : 'child';
    for (const continuation of orderedContinuationRows(continuations).slice(0, 2)) {
      rows.push(`${label} -> ${compactContinuationText(continuation)}`);
      if (rows.length >= 4) {
        return `Child continuations: ${rows.join('; ')}; +more.`;
      }
    }
  }
  return rows.length === 0 ? null : `Child continuations: ${rows.join('; ')}.`;
}

function orderedContinuationRows(rows: readonly unknown[]): Record<string, unknown>[] {
  return rows
    .filter(isRecord)
    .map((row, index) => ({ row, index }))
    .sort((left, right) =>
      continuationTextPriority(left.row) - continuationTextPriority(right.row)
      || left.index - right.index
    )
    .map((entry) => entry.row);
}

function continuationTextPriority(row: Record<string, unknown>): number {
  // Public DTO wire value from InquiryContinuationKind.NextPage. The page line
  // already exposes nextCursor, so compact text should lead with semantic
  // follow-ups such as summaries/sites before repeating the same query.
  return row.kind === 'next-page' ? 10 : 0;
}

function compactContinuationText(row: Record<string, unknown>): string {
  const target = typeof row.targetQueryKind === 'string'
    ? row.targetQueryKind
    : typeof row.targetAppBuilderQueryKind === 'string'
      ? row.targetAppBuilderQueryKind
      : typeof row.kind === 'string'
        ? row.kind
        : 'unknown';
  const intents = Array.isArray(row.intents)
    ? row.intents.filter((value): value is string => typeof value === 'string').join(',')
    : '';
  const profile = isRecord(row.targetQuery) ? row.targetQuery.routerComparison : null;
  const comparison = isRouterMigrationTarget(profile)
    ? ` routerComparison=${profile} (${semanticFrameworkProfileLabel(profile)})` : '';
  const evidence = compactContinuationEvidenceText(row.evidence);
  const reasons = Array.isArray(row.blockers) ? row.blockers.filter((part): part is string => typeof part === 'string') : [];
  const blockers = reasons.length > 0
    ? ` blocked=${reasons.length}: ${compactRenderedRowField('message', reasons.join('; '))}` : '';
  return `${target}${comparison}${intents.length > 0 ? ` [${intents}]` : ''}${evidence.length > 0 ? ` (${evidence})` : ''}${blockers}`;
}

function compactContinuationEvidenceText(value: unknown): string {
  if (!isRecord(value)) {
    return '';
  }
  const sourceRequirement = typeof value.sourceRequirement === 'string' && value.sourceRequirement.length > 0
    ? `source: ${value.sourceRequirement}`
    : '';
  const sourceFacts = Array.isArray(value.sourceFacts)
    ? value.sourceFacts
      .filter(isRecord)
      .map(compactContinuationSourceFactText)
      .filter((text): text is string => text != null)
    : [];
  const preview = sourceFacts.slice(0, 2);
  const remaining = sourceFacts.length - preview.length;
  const facts = preview.length === 0
    ? ''
    : `${preview.join(', ')}${remaining > 0 ? `, +${remaining} more` : ''}`;
  const epochDependencies = Array.isArray(value.epochDependencies)
    ? value.epochDependencies.filter((dependency): dependency is string =>
      typeof dependency === 'string' && dependency.length > 0
    )
    : [];
  const epochs = epochDependencies.length === 0
    ? ''
    : `epochs: ${epochDependencies.join('+')}`;
  return [sourceRequirement, facts, epochs].filter((text) => text.length > 0).join('; ');
}

function compactContinuationSourceFactText(fact: Record<string, unknown>): string | null {
  const facets = Array.isArray(fact.facets)
    ? fact.facets.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : [];
  if (facets.length === 0) {
    return null;
  }
  const source = isRecord(fact.source)
    ? compactContinuationSourceLabel(fact.source)
    : null;
  const count = typeof fact.count === 'number' && fact.count > 1
    ? ` x${fact.count}`
    : '';
  return `${source == null ? '' : `${source} `}[${facets.join('+')}]${count}`;
}

function compactContinuationSourceLabel(source: Record<string, unknown>): string | null {
  const label = typeof source.label === 'string'
    ? source.label
    : typeof source.path === 'string'
      ? source.path
      : null;
  if (label == null || label.length === 0) {
    return null;
  }
  return label.length <= 80
    ? label
    : compactPathLikeField(label, 80);
}
