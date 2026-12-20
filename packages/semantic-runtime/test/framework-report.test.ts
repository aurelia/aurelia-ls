import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { SemanticRuntimeAnalysisReceipt, semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { projectFrameworkReport, readFrameworkReport, storeFrameworkReport } from '../src/api/framework-report.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime, SemanticRuntime } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationService } from '../src/configuration/app-analysis-computation.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../src/framework/versions.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const file = path.join(root, 'src/my-app.html');
const config = path.join(root, 'aurelia.project.json');
const projectKey = 'store';
const preview = 'master-af62886741';
const markup = '<textarea>${message}</textarea><p>${message}</p>';

function inputs() {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const options = { workspaceRoot: root, projects: [{ rootDir: root, projectKey }], projectInputAuthority };
  return {
    options, overlay,
    edit(name: string, value: string) {
      overlay.write(name, value);
      projectInputAuthority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, name)]);
    },
  };
}

afterEach(() => { vi.restoreAllMocks(); });

test('the retained report round trip preserves qualifications and isolates returned rows', () => {
  const active: SemanticFrameworkSelection = {
    profile: 'installed', revision: null, label: 'Installed', packages: [], summary: '', observations: [],
    rules: [
      { id: 'listening', state: 'enabled', basis: 'explicit', explanation: 'Compiler', unverifiedTarget: true },
      { id: 'another', state: 'disabled', basis: 'installed', explanation: 'Published' },
      { id: 'pending', state: 'unknown', explanation: 'Unknown' },
    ],
  };
  for (const target of [null, active, { ...active, profile: preview } as const]) {
    const report = projectFrameworkReport(projectKey, root, active, target);
    const stored = storeFrameworkReport(report);
    const first = readFrameworkReport(stored);
    expect(first).toStrictEqual(report);
    expect(first.active === first.proposed).toBe(report.active === report.proposed);
    Object.assign(first.active.rules[0]!, { explanation: 'consumer changed it' });
    expect(readFrameworkReport(stored)).toStrictEqual(report);
  }
});

test('joins by authored site and known semantic value, not presentation, handle order or spelling', () => {
  const at = (start: number, value: string, state: 'known' | 'unknown' = 'known'): SemanticFrameworkObservation =>
    ({ filePath: file, start, end: start + 1, rule: 'link', value, state, message: value });
  const base: SemanticFrameworkSelection = {
    profile: 'installed', revision: null, label: 'Installed', packages: [],
    rules: [{ id: 'link', state: 'enabled', explanation: 'known' }], summary: '',
    observations: [at(0, 'old'), at(0, 'same'), at(1, 'same'), at(2, 'unknown', 'unknown'), at(3, 'same'), at(3, 'same')],
  };
  const report = projectFrameworkReport(projectKey, root, base, {
    ...base, profile: preview,
    observations: [{ ...at(0, 'same'), message: 'different explanation' }, at(0, 'new'),
      at(2, 'known'), at(3, 'same'), at(4, 'same')],
  });
  expect(report.unchanged).toEqual([at(0, 'same'), at(3, 'same')]);
  expect(report.changes.map(row => [row.start, row.kind, row.before, row.after])).toEqual([
    [0, 'changed', 'old', 'new'], [1, 'removed', 'same', null],
    [3, 'removed', 'same', null], [4, 'added', null, 'same'],
  ]);
  expect(projectFrameworkReport(projectKey, root, base, null)).toMatchObject({ changes: [], unchanged: [] });
  const mixed: SemanticFrameworkSelection = {
    ...base, rules: [{ id: 'link', state: 'unknown', explanation: 'mixed versions' }], observations: [],
  };
  for (const [active, proposed] of [[base, mixed], [mixed, base]] as const) {
    expect(projectFrameworkReport(projectKey, root, active, proposed)).toMatchObject({
      changes: [], unchanged: [], active, proposed,
    });
  }
});

test('the deeper comparison uses one capture without replacing a shallower live generation or publishing its diagnostics', async () => {
  const { options } = inputs();
  const runtime = await createSemanticRuntime(options);
  const liveOptions = { projectKey, analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local' } as const;
  const live = await runtime.openApp(liveOptions);
  const control = live.summary();
  const original = live.analysisGenerationReference;
  const before = runtime.workspace.store.readTelemetrySnapshot().totalRecords;
  const prepare = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
  const clear = vi.spyOn(SemanticRuntime.prototype, 'sessionAnalysisCacheClear');
  try {
    const request = { projectKey, inquiryProfile: 'mcp-orientation', compareTo: preview } as const;
    const first = runtime.frameworkReport(request);
    expect(first.value.proposed).toMatchObject({ profile: preview, revision: expect.stringMatching(/^af62886741/) });
    expect(first.value.active.profile).toBe('installed');
    expect(first.value.proposed?.packages).toEqual(first.value.active.packages);
    expect(prepare.mock.calls).toHaveLength(2);
    for (const [project] of prepare.mock.calls) expect(project.inputGeneration).toBe(live.project.inputGeneration);
    expect(clear.mock.calls).toHaveLength(2);
    for (const result of clear.mock.results) expect(result.value.value).toMatchObject({
      disposedCachedApps: 1, remainingCachedApps: 0, remainingTypeSystemProjects: 0, remainingStaticProjectEvaluations: 0,
    });
    const expected = structuredClone(first.value);
    (first.value.active.rules as unknown[]).length = 0;
    const second = runtime.frameworkReport({ ...request, compareTo: '2.0.0-rc.1' });
    expect(second.value.proposed?.profile).toBe('2.0.0-rc.1');
    const replay = runtime.frameworkReport(request);
    expect(replay.value).toEqual(expected);
    expect(replay.analysisBasis).toEqual(first.analysisBasis);
    expect(runtime.workspace.store.readTelemetrySnapshot().totalRecords).toBe(before);
    expect(semanticRuntimeAnalysisReceiptFor(control)?.isCurrent()).toBe(true);
    expect(semanticRuntimeAnalysisReceiptFor(first)?.isCurrent()).toBe(true);
    expect(await runtime.openApp(liveOptions)).toBe(live);
    expect(live.analysisGenerationReference).toEqual(original);
    expect(live.summary().value).toEqual(control.value);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('cancellation, unsupported selectors and failed candidate construction leave no replacement or partial answer', async () => {
  const { options } = inputs();
  const runtime = await createSemanticRuntime(options);
  // Match the full-project review exactly so the injected failures occur
  // on the candidate, not on a cold opening of the active interpretation.
  const live = await runtime.openApp({
    projectKey, analysisDepth: 'binding-observation', applicationEntrypointPolicy: 'aggregate-independent-graphs',
    templateAnalysisBreadth: 'app-aggregate', includeAuthoringTemplates: true,
  });
  const request = { projectKey, compareTo: preview, inquiryProfile: 'mcp-orientation' } as const;
  const clear = vi.spyOn(SemanticRuntime.prototype, 'sessionAnalysisCacheClear');
  const prepare = AureliaAppWorldProjectComputationService.prototype.prepare;
  const spy = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
  try {
    expect(() => runtime.frameworkReport({ ...request, projectKey: 'foreign' })).toThrow(/not booted/);
    expect(() => runtime.frameworkReport({ ...request, compareTo: 'next' as never })).toThrow(/Unsupported/);
    const abort = new AbortController();
    const cancelled = new Error('Review cancelled');
    expect(() => runtime.frameworkReport({ ...request, signal: AbortSignal.abort(cancelled) })).toThrow(cancelled);
    expect(spy).not.toHaveBeenCalled();
    spy.mockImplementationOnce(function (this: AureliaAppWorldProjectComputationService, project, options) {
      const attempt = prepare.call(this, project, options);
      abort.abort(cancelled);
      return attempt;
    });
    expect(() => runtime.frameworkReport({ ...request, signal: abort.signal })).toThrow(cancelled);
    spy.mockImplementationOnce(() => { throw new Error('Candidate refused'); });
    expect(() => runtime.frameworkReport(request)).toThrow('Candidate refused');
    const good = runtime.frameworkReport(request);
    expect(good.value.proposed?.profile).toBe(preview);
    expect(clear.mock.calls).toHaveLength(3);
    for (const result of clear.mock.results) expect(result.value.value).toMatchObject({
      remainingCachedApps: 0, remainingTypeSystemProjects: 0, remainingStaticProjectEvaluations: 0,
    });
    expect(live.isCurrent()).toBe(true);
    expect(() => runtime.frameworkReport({ ...request, signal: abort.signal })).toThrow(cancelled);
    expect(runtime.frameworkReport(request).value).toEqual(good.value);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a late edit after candidate lowering invalidates the combined proof, including unwatched input', async () => {
  const { options, overlay } = inputs();
  const runtime = await createSemanticRuntime(options);
  await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
  const request = { projectKey, compareTo: preview, inquiryProfile: 'mcp-orientation' } as const;
  const clear = SemanticRuntime.prototype.sessionAnalysisCacheClear;
  vi.spyOn(SemanticRuntime.prototype, 'sessionAnalysisCacheClear').mockImplementationOnce(function (this: SemanticRuntime) {
    const result = clear.call(this);
    overlay.write(file, '<p>Changed during read</p>');
    return result;
  });
  try {
    expect(() => runtime.frameworkReport(request)).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    const next = runtime.frameworkReport(request);
    expect(next.value.proposed?.observations.some(site => site.rule === 'native-text')).toBe(false);
    expect(semanticRuntimeAnalysisReceiptFor(next)?.isCurrent()).toBe(true);
    overlay.write(file, markup);
    expect(semanticRuntimeAnalysisReceiptFor(next)?.isCurrent()).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a late cancellation vetoes a retained answer and temporary app epochs do not accumulate claim history', async () => {
  const { options } = inputs();
  const runtime = await createSemanticRuntime(options);
  const active = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
  const request = { projectKey, inquiryProfile: 'mcp-orientation' } as const;
  try {
    const first = runtime.frameworkReport(request);
    const abort = new AbortController();
    const cancelled = new Error('Review cancelled at publication');
    const validate = SemanticRuntimeAnalysisReceipt.prototype.assertCurrent;
    vi.spyOn(SemanticRuntimeAnalysisReceipt.prototype, 'assertCurrent').mockImplementationOnce(function (
      this: SemanticRuntimeAnalysisReceipt,
    ) {
      validate.call(this);
      abort.abort(cancelled);
    });
    expect(() => runtime.frameworkReport({ ...request, signal: abort.signal })).toThrow(cancelled);
    expect(runtime.frameworkReport(request).value).toEqual(first.value);
    for (const inquiryProfile of ['fixture', 'mcp-authoring', 'aot'] as const) {
      for (let i = 0; i < 2; i++) {
        expect(runtime.frameworkReport({ projectKey, inquiryProfile }).analysisBasis).toEqual(first.analysisBasis);
      }
    }
    const rows = runtime.sessionAnalysisCacheOverview().value.runtimeQueryClaimProfiles;
    expect(rows.find(row => row.inquiryProfile === 'mcp-orientation')?.queryClaims.retainedAnswerHits)
      .toBeGreaterThan(0);
    for (const row of rows.filter(row => row.inquiryProfile !== 'mcp-orientation')) {
      expect(row.queryClaims.retainedRecords, row.inquiryProfile).toBe(0);
    }
    expect(active.isCurrent()).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('the managed facade composes dirty configuration and both interpretations, including comparison back to installed', async () => {
  const { options, edit } = inputs();
  const session = new ManagedSemanticWorkspaceSession(options);
  edit(config, JSON.stringify({ version: 2, frameworkProfile: preview }));
  try {
    const first = await session.runWithReceipt(({ runtime, readSourceText }) => {
      const answer = runtime.frameworkReport({ projectKey, compareTo: 'installed', inquiryProfile: 'lsp-cursor' });
      expect(runtime.nativeProjectConfigurations({ projectKey }).value.rows[0]).toMatchObject({
        acceptedVersion: 2, frameworkProfile: preview,
      });
      expect(readSourceText(file)).toEqual(markup);
      return answer.value;
    });
    expect(first.value.active.profile).toBe(preview);
    expect(first.value.proposed?.profile).toBe('installed');
    expect(first.receipt.observesProjectInput(options.projectInputAuthority.fileContentReadKey(config))).toBe(true);
    expect(first.receipt.observesProjectInput(options.projectInputAuthority.fileContentReadKey(file))).toBe(true);
    try {
      const router = await session.run(({ runtime }) => runtime.frameworkReport({ projectKey, compareTo: 'redesign-2595' }).value);
      expect(router.proposed?.rules.find(row => row.id === 'native-text')?.state).toBe('enabled');
      expect(router.changes.some(change => change.rule === 'native-text')).toBe(false);
      edit(config, '{"version":2,"frameworkProfile":"installed"}');
      await session.run(({ runtime, tryAbsorbReceipt }) => {
        expect(tryAbsorbReceipt(first.receipt)).toBe(false);
        const answer = runtime.frameworkReport({ projectKey });
        expect(answer.value.active.profile).toBe('installed');
        expect(answer.value.proposed).toBeNull();
      });
    } finally { first.receipt.dispose(); }
  } finally { await session.dispose(); }
}, 60_000);
