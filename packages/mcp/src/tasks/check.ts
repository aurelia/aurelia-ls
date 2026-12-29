import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  bindSemanticRuntimePageInput,
  canonicalTypeSystemPath,
  diagnosticOmissionNotice,
  diagnosticTemplateScopeText,
  isSemanticBuildConfigurationFile,
  semanticSourceReferenceFileKey,
  semanticTypeScriptEnvironmentDisplayText,
  pageSemanticRuntimeRows,
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimePageCursorProblemKind,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAppDiagnosticsResult,
  type SemanticAppDiagnosticSummaryResult,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { sourceLocation } from '../edit-text.js';
import { oneLine } from '../router-migration.js';
import { findingChanges, type CheckedFinding } from './finding-changes.js';
import { invalidProjection } from '../continuation.js';
import { selectedConfiguration, withConfigurationNotice } from './configuration.js';
import type { SelectedSource } from './selection.js';
import { finishSourceTask } from './result.js';
import { taskWorkspace, type TaskWorkspace } from './scope.js';

interface CheckInput extends TaskWorkspace {
  readonly filePath?: string;
  readonly view?: 'summary' | 'baseline';
  readonly since?: string;
  readonly page?: SemanticRuntimePageInput;
}

type Diagnostics = SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>;

// Only explicit comparisons request the bounded full collection. No automatic
// snapshots, file writes, or baseline shared between tool servers.
const collection = { maxSize: 1024, maxRowsJsonBytes: 2 * 1024 * 1024 };
const defaults = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;

function projectFinding(row: CheckedFinding): CheckedFinding {
  const { diagnosticDomain, diagnosticKind, diagnosticAuthority, phase, severity,
    typeScriptDiagnosticCode, frameworkErrorCode, summary, missingInputs, source } = row;
  return { diagnosticDomain, diagnosticKind, diagnosticAuthority, phase, severity,
    typeScriptDiagnosticCode, frameworkErrorCode, summary, missingInputs, source };
}

// Share a location only within a page and a single comparison side. A
// warning and checker error there are two reports, not necessarily one cause.
function findingLines(rows: readonly {
  finding: CheckedFinding;
  kind?: string;
  ambiguous?: boolean;
  previousSource?: CheckedFinding['source'];
}[]): string[] {
  const groups = new Map<string | number, { location: string; messages: string[] }>();
  for (const [index, { finding, kind, ambiguous, previousSource }] of rows.entries()) {
    const { source, severity, typeScriptDiagnosticCode: tsCode } = finding;
    const label = kind ? `[${kind}${ambiguous ? ', ambiguous' : ''}] ` : '';
    const key = source?.path && source.start != null && source.end != null
      ? JSON.stringify([label, semanticSourceReferenceFileKey(source), source.start, source.end]) : index;
    const group = groups.get(key) ?? { location: label + sourceLocation(source), messages: [] };
    const code = finding.frameworkErrorCode ?? (tsCode == null ? finding.diagnosticKind : 'TS' + tsCode);
    const message = `  [${severity} ${code}] ${finding.summary}`
      + (previousSource ? ' (previously ' + sourceLocation(previousSource) + ')' : '');
    group.messages.push(message);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(group => [group.location, ...group.messages]);
}

function scopeLines(
  answer: SemanticRuntimeAnswer<SemanticAppDiagnosticsResult | SemanticAppDiagnosticSummaryResult>,
  findings: string[] = [],
) {
  const { typeScript, templateScope, diagnosticTotals } = answer.value;
  const counts = (entries: Readonly<Record<string, number>>) =>
    Object.entries(entries).map(([name, count]) => `${name}=${count}`).join(', ');
  const mismatch = typeScript && typeScript.analyzer.version !== typeScript.workspace?.version;
  return [
    ...diagnosticTemplateScopeText(templateScope).split('\n'),
    ...(answer.diagnosticOmissions ?? []).map(reason => diagnosticOmissionNotice(reason, answer.analysisDepth)),
    ...(mismatch && findings.length
      ? [`TypeScript ${typeScript.analyzer.version} · workspace ${typeScript.workspace?.version ?? 'unknown'}. Verify against the app build.`] : []),
    ...findings,
    ...(Object.keys(diagnosticTotals.severity).length
      ? [`Severity (all diagnostic rows): ${counts(diagnosticTotals.severity)}.`,
        `Domains (all diagnostic rows): ${counts(diagnosticTotals.domain)}.`] : []),
    ...(typeScript ? [semanticTypeScriptEnvironmentDisplayText(typeScript)] : []),
  ];
}

function cannotCompare(result: Diagnostics): string | null {
  const { coverage, page, diagnosticOmissions, value: { rows, templateScope } } = result;
  if (coverage !== Coverage.Complete || diagnosticOmissions?.length || !result.analysisBasis) {
    return 'Incomplete diagnostic projection.';
  }
  if (!page?.exhausted || page.cursorProblem || rows.length !== page.totalRows) {
    return 'Too many diagnostics for a single comparison. Narrow to a file or page the ordinary check.';
  }
  // A project may admit unused templates. Partial coverage is still useful
  // for comparing reported rows if the same exact files remain represented.
  if (templateScope.request === 'unknown-file' || templateScope.discoveryTruncated || templateScope.unattributedResources
    || (templateScope.request !== 'other-file' && !templateScope.representedFiles)) {
    return 'Template representation is incomplete or unconfirmed. Verify ownership and application setup first.';
  }
  return null;
}

function scopeKey(projectKey: string, filePath: string | undefined, result: Diagnostics) {
  // Source text and revision should change. Reject a different selection,
  // checker, analysis policy or represented file set instead.
  const { unrepresentedExamples: _examples, ...templates } = result.value.templateScope;
  return JSON.stringify([
    result.analysisBasis?.semanticWorkspaceKey, projectKey, filePath && canonicalTypeSystemPath(filePath),
    result.analysisDepth, result.applicationEntrypointPolicy, result.templateAnalysisBreadth,
    result.value.typeScript, templates, result.value.comparisonScopeRevision,
  ]);
}

interface Baseline {
  readonly scope: string;
  readonly revision: string;
  readonly rows: readonly CheckedFinding[];
}

export function validateCheck({ view, since, page }: CheckInput) {
  if (view && since) throw new TypeError('Use since alone with the original project and file scope.');
  if (view === 'baseline' && page) throw new TypeError('A baseline covers all findings, not a page. Omit page.');
}

export function createCheckTask() {
  const baselines = new Map<string, string>();

  return async (context: Context, projectKey: string, input: CheckInput, source?: SelectedSource) => {
    const { workspaceRoot, filePath, view, since, page } = input;
    const selector = { ...taskWorkspace(input), projectKey, filePath };
    const comparing = view === 'baseline' || since != null;
    const query = {
      ...defaults, projectKey, sourceFile: filePath ? { filePath } : undefined,
      page: comparing ? { size: collection.maxSize } : { size: page?.size ?? 8, cursor: page?.cursor },
      pagePolicy: comparing ? collection : { maxSize: 20, maxRowsJsonBytes: 8 * 1024 },
    };
    const relative = (file: string) => path.relative(workspaceRoot, file).split(path.sep).join('/') || '.';
    // A check of the configuration file is still a source check. Do not
    // imply that Vite actually selected this file, command or provider.
    const profileCall = (view: 'build' | 'serve') => ({
      name: 'aurelia_framework', arguments: { ...taskWorkspace(input), projectKey, view },
    });
    const profiles = filePath && isSemanticBuildConfigurationFile(filePath)
      ? { buildCall: profileCall('build'), serveCall: profileCall('serve') } : null;
    const finish = (
      answer: SemanticRuntimeAnswer<unknown>,
      value: Record<string, unknown> & { templateScope?: SemanticAppDiagnosticsResult['templateScope'] } = {},
      lines: string[] = [],
    ) => {
      if (answer.result === Result.Invalid && answer.page?.cursorProblem?.kind === SemanticRuntimePageCursorProblemKind.Stale) {
        // A different retained analysis can retire a cursor even without a
        // save. Do not mix generations, silently retry or replace a baseline.
        const restartCall = { name: 'aurelia_check', arguments: {
          ...selector, view, since, page: { size: page?.size },
        } };
        const summary = 'This check page expired. Discard earlier pages and start over on the current saved sources.';
        return {
          answer: { ...answer, summary, value: { restartCall, nextCall: null } },
          text: summary + '\nRestart call: ' + oneLine(JSON.stringify(restartCall)),
        };
      }
      if (answer.result !== Result.Answered) return finishSourceTask('aurelia_check', input, projectKey, answer);
      const config = selectedConfiguration(context, projectKey);
      const projectRoot = source?.owner.projectRootDir ?? config?.projectRootDir;
      const scope = filePath ? relative(filePath) + ' only, not consumers'
        : projectRoot ? 'project ' + relative(projectRoot) : 'project';
      const template = value.templateScope;
      const status = template?.request === 'template-file' && !template.representedFiles
        ? 'Template checking not established. Verify its import and owner.'
        : template?.request === 'template-file' && !template.appResources && template.authoringResources
          ? 'Authoring only. Verify registration in the app.' : null;
      const presented = status ? { ...answer, summary: status + ' ' + answer.summary } : answer;
      const heading = `Saved · ${projectKey} · ${scope}` + (status ? '' : ` · row coverage: ${answer.coverage}`);
      const notes = profiles ? ['Source diagnostics only. For the project’s saved Vite settings use aurelia_framework with view=build or serve.', ...lines] : lines;
      return withConfigurationNotice(config, input, finishSourceTask('aurelia_check', input, projectKey,
        presented, { ...value, ...profiles, ...(projectRoot ? { projectRoot } : {}) }, notes, heading));
    };

    if (view === 'summary') {
      const result = await context.runtime.answerAppQuery({ ...query, kind: Query.AppDiagnosticSummary }) as SemanticRuntimeAnswer<SemanticAppDiagnosticSummaryResult>;
      if (result.result !== Result.Answered) return finish(result);
      const { rows, totalDiagnosticRows, diagnosticTotals, typeScript, templateScope } = result.value;
      const groups = rows.map(({ diagnosticDomain, diagnosticKind, diagnosticAuthority, frameworkErrorCode,
        severity, count, sourceFileCount, sampleSources, sampleSummary }) => ({
        diagnosticDomain, diagnosticKind, diagnosticAuthority, frameworkErrorCode, severity, count,
        sourceFileCount, sample: sampleSources[0], sampleSummary,
      }));
      const rowsCall = { name: 'aurelia_check', arguments: selector };
      const samples = groups.map(group => `[${group.severity}] ${group.diagnosticDomain}/${group.diagnosticKind} ×${group.count} in `
        + `${group.sourceFileCount} mapped file(s). Example: ${sourceLocation(group.sample ?? null)} ${group.sampleSummary}`);
      return finish(result, { filePath, typeScript, templateScope, totalDiagnosticRows, diagnosticTotals, groups, rowsCall },
        [...scopeLines(result, samples), 'For all scoped findings omit view and restart without the group cursor.']);
    }

    // A comparison consumes one complete, bounded collection. Its change pages
    // belong to the baseline and current proof, never to the raw diagnostics page.
    const local = filePath != null && (comparing || page == null);
    const diagnostics = { ...query, kind: Query.AppDiagnostics } as const;
    let result = await context.runtime.answerAppQuery(local
      ? { ...diagnostics, savedDocument: true } : diagnostics) as Diagnostics;
    if (local && !comparing && result.page?.nextCursor != null) {
      // Only issue a multi-page list from the ordinary app. The enclosing managed
      // read still validates both proofs before projecting the result once.
      result = await context.runtime.answerAppQuery(diagnostics) as Diagnostics;
    }
    if (result.result !== Result.Answered) return finish(result);
    const { rows, typeScript, displayText, templateScope, diagnosticTotals } = result.value;
    const findings = rows.map(projectFinding);
    const evidence = { filePath, typeScript, templateScope, diagnosticTotals };
    if (!comparing) {
      const projectCheckCall = filePath ? { name: 'aurelia_check', arguments: { ...taskWorkspace(input), projectKey } } : null;
      const lines = scopeLines(result, findingLines(findings.map(finding => ({ finding }))));
      if (projectCheckCall) lines.push('Check the whole project: ' + JSON.stringify(projectCheckCall));
      return finish(result, { ...evidence, displayText, rows: findings, projectCheckCall }, lines);
    }

    // Never print or return the internal collection as a public page.
    const { page: _internal, ...answer } = result;
    const refuse = (reason: string) => {
      const summary = 'No comparison. ' + reason;
      // A comparison that cannot be computed cannot validate an old
      // changes page either. Do not retry or silently take a new baseline.
      if (page?.cursor != null) return finish(invalidProjection(answer, summary, {}));
      const checkCall = { name: 'aurelia_check', arguments: selector };
      return finish({ ...answer, summary }, { ...evidence, comparison: 'unavailable', reason, checkCall },
        [...scopeLines(result), 'Check current sources separately: ' + JSON.stringify(checkCall)]);
    };
    const problem = cannotCompare(result);
    if (problem) return refuse(problem);
    const current: Baseline = {
      scope: scopeKey(projectKey, filePath, result), revision: result.analysisBasis!.revision, rows: findings,
    };
    if (!since) {
      const payload = JSON.stringify(current);
      if (Buffer.byteLength(payload) > 512 * 1024) return refuse('Baseline too large. Narrow to a file.');
      const baselineId = randomUUID();
      const compareCall = { name: 'aurelia_check', arguments: { ...selector, since: baselineId } };
      return {
        ...finish({ ...answer, summary: `Baseline ${baselineId.slice(0, 8)}: ${findings.length} reported findings. Same session only.` },
          { ...evidence, baselineId, count: findings.length, compareCall },
          [...scopeLines(result), 'After saving: ' + JSON.stringify(compareCall)]),
        // The managed workspace checks for intervening edits after our
        // callback returns. Only an accepted answer can evict a prior one.
        validated() {
          baselines.set(baselineId, payload);
          if (baselines.size > 8) baselines.delete(baselines.keys().next().value!);
        },
      };
    }
    const saved = baselines.get(since);
    if (!saved) return refuse('Unknown or expired baseline. Take a new baseline in this session.');
    const before = JSON.parse(saved) as Baseline;
    if (before.scope !== current.scope) return refuse('Project, file, checker or analysis scope changed. Take a new baseline.');
    const { rows: changes, ...totals } = findingChanges(before.rows, findings);
    const window = pageSemanticRuntimeRows(changes, bindSemanticRuntimePageInput({
      size: page?.size ?? 8, cursor: page?.cursor,
    }, {
      queryKey: JSON.stringify(['diagnostic-changes', since, current.scope]),
      epochKey: current.revision, orderingKey: 'finding-changes-v1',
    }, { maxSize: 20, maxRowsJsonBytes: 8 * 1024 }));
    if (window.page.cursorProblem) {
      return finish(invalidProjection(answer, window.page.cursorProblem.message, {}, window.page));
    }
    const ambiguous = changes.some(change => change.ambiguous);
    const summary = `Compared with baseline ${since.slice(0, 8)}: ` + (ambiguous ? 'Ambiguous duplicates. ' : '') + (changes.length
      ? `${before.rows.length} → ${findings.length} reports. ${totals.added} added, ${totals.absent} no longer reported, `
        + `${totals.relocated} at different locations, ${totals.unchanged} unchanged.`
      : `no reported differences; ${findings.length} findings remain.`);
    const guidance = (ambiguous ? 'Duplicate reports: some locations cannot be paired. ' : '')
      + 'These are message and location changes, not proof of causes, moves or fixes. Old locations refer to the baseline.';
    return finish({ ...answer, page: window.page, summary }, {
      ...evidence, comparison: 'reported', since, baselineRevision: before.revision, guidance, ambiguous,
      before: before.rows.length, after: findings.length, totals, rows: window.rows,
    }, [...scopeLines(result, findingLines(window.rows)), guidance]);
  };
}
