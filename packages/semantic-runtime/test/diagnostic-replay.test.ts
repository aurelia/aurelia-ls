import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticAppOverviewResult, SemanticAppQuery } from '../src/api/contracts.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { routerReviewApp } from './support/router-review-app.js';

const request = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;
const fixture = (name: string) => path.resolve(import.meta.dirname, '../fixtures/pressure', name);

test('a deliberately shallow app cannot certify that no binding observation issues exist', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture('app-pattern-routed-state-backed-form') });
  try {
    const app = await runtime.openApp({ analysisDepth: 'runtime-topology' });
    const shallow = app.ask({ kind: 'observation-issues' });
    expect(shallow).toMatchObject({ result: 'answered', coverage: 'open', page: { totalRows: 0 } });
    expect(shallow.summary).toContain("Use analysisDepth='binding-observation'");
    for (const kind of ['app-diagnostics', 'app-diagnostic-summary'] as const) {
      expect(app.ask({ kind, page: { size: 0 } })).toMatchObject({
        coverage: 'open', value: { displayText: expect.stringContaining('Binding observation was not checked') },
      });
      expect(app.ask({ kind, diagnosticProjection: 'available-products' }).coverage).toBe('complete');
    }
    const ordinary = await runtime.answerAppQuery({ ...request, kind: 'observation-issues' });
    expect(ordinary).toMatchObject({
      coverage: 'complete', analysisDepth: 'binding-observation',
      value: { rows: [{ issueKind: 'non-trackable-template-method-call', source: { label: 'src/components/state-backed-form.html@25..36' } }] },
    });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('overview diagnostic pages stay on the issuing projection in single and batch replays', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture('kernel-api-errors') });
  try {
    let shallowPage: SemanticAppQuery | undefined;
    for (const analysisDepth of ['runtime-topology', 'binding-observation'] as const) {
      for (const size of [1, 0]) {
        const overview = await runtime.answerAppQuery({ ...request, kind: 'app-overview', analysisDepth, diagnosticPageSize: size });
        const diagnostics = (overview.value as SemanticAppOverviewResult).diagnostics;
        const target = diagnostics.continuations!.find(c => c.kind === 'next-page')!.targetQuery!;
        expect(target.diagnosticProjection).toBe('available-products');
        const single = await runtime.answerAppQuery({ ...request, ...target });
        expect(single).toMatchObject({
          result: 'answered', analysisDepth,
          page: { totalRows: diagnostics.page!.totalRows },
        });
        if (analysisDepth === 'runtime-topology') shallowPage = target;
        expect(single.page!.returnedRows).toBeGreaterThan(0);
        const batch = await runtime.answerAppQueries({ ...request, queries: [target] });
        expect(batch.value.rows[0]!.answer).toMatchObject({ result: 'answered', page: single.page, value: single.value });
      }
    }
    // Asking for the ordinary diagnostic family is not a request for the cheaper overview projection.
    const explicit = await runtime.answerAppQuery({ ...request, kind: 'app-diagnostic-summary' });
    expect(explicit.analysisDepth).toBe('binding-observation');
    const stale = await runtime.answerAppQuery({ ...request, ...shallowPage! });
    expect(stale).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'stale' } } });
    expect(stale.continuations ?? []).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a source cutoff remains visible through overview, batch, and size-zero diagnostics', async () => {
  const { root: rootDir, save, dispose } = routerReviewApp();
  save('z.html', '<p>Undiscovered</p>');
  const runtime = await createSemanticRuntime({
    workspaceRoot: rootDir, projects: [{ rootDir, sourceDiscoveryOptions: { maxFiles: 4 } }],
  });
  try {
    const batch = await runtime.answerAppQueries({
      ...request, queries: [
        { kind: 'app-overview', diagnosticPageSize: 0 },
        { kind: 'template-diagnostics', page: { size: 0 } },
      ],
    });
    for (const { answer } of batch.value.rows) {
      expect(answer).toMatchObject({ coverage: 'truncated', value: { displayText: expect.stringContaining('Diagnostic coverage: truncated') } });
    }
    expect(batch.value.displayText).toContain('Child exceptions (2)');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('focused TypeScript pages distinguish returned samples from total diagnostics even on a setup probe', async () => {
  const workspaceRoot = fixture('typescript-project-diagnostics');
  const overlay = new MutableProjectSourceOverlay();
  const sourceFile = { filePath: 'src/typescript-related-information.ts' };
  overlay.write(path.resolve(workspaceRoot, sourceFile.filePath), [
    'export const first: string = 42;',
    'export const second: string = 43;',
    'export const third = missingName;',
  ].join('\n'));
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    for (const kind of ['typescript-diagnostics', 'typescript-diagnostic-summary'] as const) {
      const query = { ...request, kind, sourceFile };
      const empty = await runtime.answerAppQuery({ ...query, page: { size: 0 } });
      expect(empty.value).toMatchObject({
        rows: [], displayText: expect.stringContaining('Severity (all diagnostic rows): error=3'),
      });
      expect(empty.value).toMatchObject({ displayText: expect.not.stringMatching(/Codes:|Samples:|Clusters:/u) });
      const first = await runtime.answerAppQuery({ ...query, page: { size: 1 } });
      expect(first.value).toMatchObject({ displayText: expect.stringContaining('Severity (all diagnostic rows): error=3') });
      if (kind === 'typescript-diagnostic-summary') {
        expect(empty.value).toMatchObject({ totalDiagnosticRows: 3, displayText: expect.stringContaining('covering 0 of 3') });
        expect(first.value).toMatchObject({
          rows: [{ count: 2, code: 2322 }], displayText: expect.stringContaining('covering 2 of 3'),
        });
      } else {
        expect(first.value).toMatchObject({ displayText: expect.stringContaining('returned 1 of 3') });
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('repair continuations retain the exact diagnostic file rather than paging unrelated files', async () => {
  const workspaceRoot = fixture('typescript-project-diagnostics');
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const sourceFile = { filePath: 'src/typescript-related-information.ts' };
  try {
    for (const kind of ['app-diagnostics', 'app-diagnostic-summary'] as const) {
      const diagnostics = await runtime.answerAppQuery({ ...request, kind, sourceFile, page: { size: 1 } });
      const related = diagnostics.continuations!.find(c =>
        c.targetQueryKind === 'typescript-diagnostics' && c.intents.includes('repair')
      )!.targetQuery!;
      expect(related.sourceFile).toEqual(sourceFile);
      const followed = await runtime.answerAppQuery({ ...request, ...related });
      expect(followed).toMatchObject({
        result: 'answered', page: { totalRows: 1 }, value: { rows: [{ source: { path: sourceFile.filePath } }] },
      });
    }
    overlay.write(path.resolve(workspaceRoot, sourceFile.filePath),
      [1, 2, 3, 4].map(n => `export const field${n}: string = 42;`).join('\n'));
    const query = { ...request, kind: 'app-diagnostic-summary', sourceFile } as const;
    const zero = await runtime.answerAppQuery({ ...query, page: { size: 0 } });
    expect(zero.value).toMatchObject({
      rows: [], totalDiagnosticRows: 4, displayText: expect.stringContaining('Severity (all diagnostic rows): error=4'),
    });
    const summary = await runtime.answerAppQuery({ ...query, page: { size: 1 } });
    expect(summary.value).toMatchObject({ rows: [{ count: 4, sampleSources: expect.any(Array) }] });
    const repair = summary.continuations!.find(c => c.targetQueryKind === 'typescript-diagnostics' && c.intents.includes('repair'));
    expect(repair?.blockers.join(' ')).toContain('samples do not cover every diagnostic');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
