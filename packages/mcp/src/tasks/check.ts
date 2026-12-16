import { randomUUID } from 'node:crypto';
import {
  bindSemanticRuntimePageInput,
  canonicalTypeSystemPath,
  pageSemanticRuntimeRows,
  SemanticAppQueryKind as Query,
  SemanticRuntimeAnswerCoverage as Coverage,
  SemanticRuntimeAnswerResult as Result,
  SemanticRuntimeAnswerSelection as Selection,
  type ManagedSemanticWorkspaceOperationContext as Context,
  type SemanticAppDiagnosticsResult,
  type SemanticAppDiagnosticSummaryResult,
  type SemanticRuntimeAnswer,
  type SemanticRuntimePageInput,
} from '@aurelia-ls/semantic-runtime';
import { sourceLocation } from '../edit-text.js';
import { findingChanges, type CheckedFinding } from './finding-changes.js';
import { finishSourceTask } from './source.js';

interface CheckInput {
  readonly workspaceRoot: string;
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

function location(row: CheckedFinding): string {
  const code = row.frameworkErrorCode ?? row.typeScriptDiagnosticCode ?? row.diagnosticKind;
  return `${sourceLocation(row.source)} [${row.severity} ${code}] ${row.summary}`;
}

function cannotCompare(result: Diagnostics): string | null {
  const { coverage, page, diagnosticOmissions, value: { rows, templateScope } } = result;
  if (coverage !== Coverage.Complete || diagnosticOmissions?.length || !result.analysisBasis) {
    return 'Incomplete diagnostic projection.';
  }
  if (!page?.exhausted || page.cursorProblem || rows.length !== page.totalRows) {
    return 'Too many diagnostics for a single comparison. Narrow to a file or page the ordinary check.';
  }
  if (templateScope.request === 'unknown-file' || templateScope.discoveryTruncated
    || (templateScope.request !== 'other-file' && templateScope.representation !== 'represented')) {
    return 'Template representation is incomplete or unconfirmed. Verify ownership and application setup first.';
  }
  return null;
}

function scopeKey(projectKey: string, filePath: string | undefined, result: Diagnostics) {
  // Source text and revision should change. Reject a different selection,
  // checker, analysis policy or represented file set instead.
  return JSON.stringify([
    result.analysisBasis?.semanticWorkspaceKey, projectKey, filePath && canonicalTypeSystemPath(filePath),
    result.analysisDepth, result.applicationEntrypointPolicy, result.templateAnalysisBreadth,
    result.value.typeScript, result.value.templateScope,
  ]);
}

interface Baseline {
  readonly scope: string;
  readonly revision: string;
  readonly rows: readonly CheckedFinding[];
}

export function createCheckTask() {
  const baselines = new Map<string, string>();

  return async (context: Context, projectKey: string, input: CheckInput) => {
    const { workspaceRoot, filePath, view, since, page } = input;
    if (view && since) throw new TypeError('Use since alone with the original project and file scope.');
    if (view === 'baseline' && page) throw new TypeError('A baseline covers all findings, not a page. Omit page.');
    const selector = { workspaceRoot, projectKey, filePath };
    const comparing = view === 'baseline' || since != null;
    const query = {
      ...defaults, projectKey, sourceFile: filePath ? { filePath } : undefined,
      page: comparing ? { size: collection.maxSize } : { size: page?.size ?? 8, cursor: page?.cursor },
      pagePolicy: comparing ? collection : { maxSize: 20, maxRowsJsonBytes: 8 * 1024 },
    };
    const finish = (answer: SemanticRuntimeAnswer<unknown>, value: object = {}, lines: string[] = []) =>
      finishSourceTask('aurelia_check', input, projectKey, answer, value, lines);
    const scope = filePath ? 'File: ' + filePath : 'Scope: selected project.';

    if (view === 'summary') {
      const result = await context.runtime.answerAppQuery({ ...query, kind: Query.AppDiagnosticSummary }) as SemanticRuntimeAnswer<SemanticAppDiagnosticSummaryResult>;
      if (result.result !== Result.Answered) return finish(result);
      const { rows, displayText, typeScript, totalDiagnosticRows, templateScope } = result.value;
      const groups = rows.map(({ diagnosticDomain, diagnosticKind, diagnosticAuthority, frameworkErrorCode,
        severity, count, sourceFileCount, sampleSources, sampleSummary }) => ({
        diagnosticDomain, diagnosticKind, diagnosticAuthority, frameworkErrorCode, severity, count,
        sourceFileCount, sample: sampleSources[0], sampleSummary,
      }));
      const rowsCall = { name: 'aurelia_check', arguments: selector };
      return finish(result, { filePath, displayText, typeScript, templateScope, totalDiagnosticRows, groups, rowsCall }, [
        scope, ...displayText.split('\n'),
        ...groups.map(group => `[${group.severity}] ${group.diagnosticDomain}/${group.diagnosticKind} ×${group.count} in `
          + `${group.sourceFileCount} file(s). Example: ${sourceLocation(group.sample ?? null)} ${group.sampleSummary}`),
        'For individual findings omit view and restart without the group cursor.',
      ]);
    }

    const result = await context.runtime.answerAppQuery({ ...query, kind: Query.AppDiagnostics }) as Diagnostics;
    if (result.result !== Result.Answered) return finish(result);
    const { rows, typeScript, displayText, templateScope } = result.value;
    const findings = rows.map(projectFinding);
    const evidence = { filePath, typeScript, templateScope };
    if (!comparing) {
      return finish(result, { ...evidence, displayText, rows: findings }, [
        scope, ...displayText.split('\n'), ...findings.map(location),
      ]);
    }

    // Never print or return the internal collection as a public page.
    const { page: _internal, ...answer } = result;
    const refuse = (reason: string) => {
      const summary = 'No comparison. ' + reason;
      return finish({ ...answer, summary }, { ...evidence, comparison: 'unavailable', reason,
        checkCall: { name: 'aurelia_check', arguments: selector } }, [scope, ...displayText.split('\n')]);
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
        ...finish({ ...answer, summary: `Baseline: ${findings.length} reported findings. Same session only.` },
          { ...evidence, baselineId, count: findings.length, compareCall },
          [scope, 'After saving: ' + JSON.stringify(compareCall), ...displayText.split('\n')]),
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
      return finish({ ...answer, page: window.page, result: Result.Invalid, selection: Selection.NotApplicable,
        coverage: Coverage.NotApplicable, summary: window.page.cursorProblem.message });
    }
    const ambiguous = changes.some(change => change.ambiguous);
    const summary = `Reported findings: ${before.rows.length} → ${findings.length}. ${totals.added} added, `
      + `${totals.absent} no longer reported, ${totals.relocated} at different locations, ${totals.unchanged} unchanged.`;
    const guidance = (ambiguous ? 'Duplicate reports: some locations cannot be paired. ' : '')
      + 'These are message and location changes, not proof of causes, moves or fixes. Old locations refer to the baseline.';
    return finish({ ...answer, page: window.page, summary }, {
      ...evidence, comparison: 'reported', since, baselineRevision: before.revision, guidance, ambiguous,
      before: before.rows.length, after: findings.length, totals, rows: window.rows,
    }, [
      scope, guidance,
      ...window.rows.map(change => `[${change.kind}${change.ambiguous ? ', ambiguous' : ''}] ${location(change.finding)}`
        + (change.previousSource ? ' (previously ' + sourceLocation(change.previousSource) + ')' : '')),
    ]);
  };
}
