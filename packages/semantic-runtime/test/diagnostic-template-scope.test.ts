import { renameSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import type { SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { routerReviewApp } from './support/router-review-app.js';

const owner = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
  import template from './app.html';
  @customElement({ name: 'app-root', template }) export class App {}
  new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`;
const options = { analysisDepth: 'binding-observation', includeAuthoringTemplates: true, appRetention: 'retain-app' } as const;
const file = (filePath: string) => ({ kind: 'app-diagnostics', sourceFile: { filePath } } as const);

test('reports template representation independently of diagnostic count, file extension and page', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', owner.replace('export class App {}', "export class App { count: number = 'text'; }"));
  save('app.html', '<p>Ready</p>');
  save('orphan.html', '<p>${missing}</p>');
  save('index.html', '<html></html>');
  save('notes.txt', 'Not an admitted project source');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp(options);
    const compiled = app.appDiagnostics(file('app.html'));
    const orphan = app.appDiagnostics(file('orphan.html'));
    for (const result of [compiled, orphan]) {
      expect(result).toMatchObject({
        coverage: 'complete', page: { totalRows: 0 },
        value: { templateScope: { request: 'template-file', candidateFiles: 1 } },
      });
    }
    expect(compiled.value.templateScope).toMatchObject({
      representation: 'represented', representedFiles: 1, representedCandidates: 1, appResources: 1,
    });
    expect(orphan.value.templateScope).toMatchObject({
      representation: 'unrepresented', representedFiles: 0, representedCandidates: 0, appResources: 0,
    });
    expect(orphan.value.displayText).toContain('Template checking is not established');
    expect(app.ask({ ...file(path.join(root, 'orphan.html')), kind: 'template-diagnostics' }))
      .toMatchObject({ value: { templateScope: orphan.value.templateScope } });
    expect(app.appDiagnostics(file('index.html')).value.templateScope).toMatchObject({
      request: 'other-file', candidateFiles: 0, representation: 'unknown',
    });
    expect(app.appDiagnostics(file('notes.txt')).value.templateScope.request).toBe('unknown-file');
    const script = app.appDiagnostics(file('app.ts'));
    expect(script.value.rows.some(row => row.diagnosticKind === 'TS2322')).toBe(true);
    expect(script.value.templateScope).toMatchObject({
      request: 'other-file', representation: 'unknown', representedFiles: 0, appResources: 0,
    });
    expect(script.value.displayText).toContain('Templates: unknown');
    const scope = app.appDiagnostics({ kind: 'app-diagnostics' }).value.templateScope;
    expect(scope).toMatchObject({
      request: 'project', representation: 'partial', representedCandidates: 1, candidateFiles: 2,
    });
    expect(app.appDiagnosticSummary({ kind: 'app-diagnostic-summary', page: { size: 0 } })).toMatchObject({
      value: { rows: [], templateScope: scope, displayText: expect.stringContaining('Templates: partial') },
    });
    expect(app.ask({ kind: 'app-diagnostics', page: { size: 1 } })).toMatchObject({ value: { templateScope: scope } });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('counts distinct matched files, shared owner ranges and only the resources selected in this generation', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', owner.replace('import template', "import './author'; import './inline'; import template"));
  save('app.html', '<p>Ready</p>');
  save('author.ts', `import {customElement} from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({name:'extra-card',template}) export class Other {}`);
  save('inline.ts', `import {customElement} from '@aurelia/runtime-html';
    @customElement({name:'first-inline',template:'<p>First</p>'}) export class First {}
    @customElement({name:'second-inline',template:'<b>\${missing}</b>'}) export class Second {}`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const limited = await runtime.openApp({ ...options, authoringTemplateLimit: 0 });
    const partial = limited.appDiagnostics(file('app.html'));
    expect(partial).toMatchObject({
      coverage: 'truncated', diagnosticOmissions: ['authoring-template-limit'],
      value: { templateScope: {
        representation: 'partial', appResources: 1, authoringResources: 0, representedFiles: 1, sharedFiles: 0,
      } },
    });
    const app = await runtime.openApp(options);
    const shared = app.appDiagnostics(file('app.html')).value.templateScope;
    expect(shared).toMatchObject({
      representation: 'represented', appResources: 1, authoringResources: 1, representedFiles: 1, sharedFiles: 1,
    });
    expect(shared.fileSetRevision).not.toBe(partial.value.templateScope.fileSetRevision);
    const inline = app.appDiagnostics({ ...file('inline.ts'), page: { size: 0 } });
    expect(inline).toMatchObject({
      page: { totalRows: 1, returnedRows: 0 },
      value: { templateScope: {
        request: 'other-file', representation: 'represented', appResources: 0,
        authoringResources: 2, candidateFiles: 0, sharedFiles: 0, representedFiles: 1,
      } },
    });
    expect(app.appDiagnostics({ kind: 'app-diagnostics' }).value.templateScope).toMatchObject({
      representation: 'represented', candidateFiles: 1, representedCandidates: 1, representedFiles: 2,
      sharedFiles: 1, appResources: 1, authoringResources: 3, unattributedResources: 0,
    });
    const warm = await runtime.openApp({ ...options, authoringTemplateLimit: 0 });
    expect(warm.appDiagnostics(file('app.html')).value.templateScope).toEqual(shared);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a same-size change of represented file invalidates comparison, a text shift does not, and undo restores it', async () => {
  const { root, save, dispose } = routerReviewApp();
  const markup = '<p>${missing}</p>';
  save('app.ts', owner);
  save('app.html', markup);
  save('next.html', markup);
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const check = () => runtime.answerAppQuery({ ...options, kind: 'app-diagnostics', inquiryProfile: 'mcp-orientation' });
  try {
    const first = await check();
    const before = first.value as SemanticAppDiagnosticsResult;
    expect(before.templateScope).toMatchObject({ candidateFiles: 2, representedCandidates: 1 });
    expect(before.rows.map(row => row.source?.path)).toContain('app.html');
    const repeated = await check();
    expect(repeated.analysisBasis).toEqual(first.analysisBasis);
    expect(repeated.value).toEqual(first.value);
    overlay.write(path.join(root, 'app.ts'), owner.replace('./app.html', './next.html'));
    expect(semanticRuntimeAnalysisReceiptFor(first)?.isCurrent()).toBe(false);
    const second = await check();
    const after = second.value as SemanticAppDiagnosticsResult;
    expect(after.rows.map(row => row.source?.path)).toContain('next.html');
    expect(after.templateScope.fileSetRevision).not.toBe(before.templateScope.fileSetRevision);
    expect(after.templateScope).toEqual({ ...before.templateScope, fileSetRevision: after.templateScope.fileSetRevision });
    overlay.write(path.join(root, 'next.html'), '\n\n' + markup);
    expect(semanticRuntimeAnalysisReceiptFor(second)?.isCurrent()).toBe(false);
    const shifted = await check();
    expect(shifted.analysisBasis?.revision).not.toBe(second.analysisBasis?.revision);
    expect((shifted.value as SemanticAppDiagnosticsResult).templateScope).toEqual(after.templateScope);
    overlay.write(path.join(root, 'next.html'), markup);
    overlay.write(path.join(root, 'app.ts'), owner);
    const restored = await check();
    expect((restored.value as SemanticAppDiagnosticsResult).templateScope).toEqual(before.templateScope);
    expect(semanticRuntimeAnalysisReceiptFor(restored)?.isCurrent()).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('distinguishes candidate sets with identical resources and bounds the receipt to discovered files', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', owner);
  save('app.html', 'Ready');
  save('z-first.html', 'Unused');
  // Source admission changes are reconciled by managed session ingress, not a held app.
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const limited = new ManagedSemanticWorkspaceSession({
    workspaceRoot: root, projects: [{ rootDir: root, sourceDiscoveryOptions: { maxFiles: 4 } }],
  });
  const inspect = (host: ManagedSemanticWorkspaceSession) => host.run(({ runtime }) =>
    runtime.answerAppQuery({ ...options, kind: 'app-diagnostics', page: { size: 0 } }));
  try {
    const first = ((await inspect(session)).value as SemanticAppDiagnosticsResult).templateScope;
    renameSync(path.join(root, 'z-first.html'), path.join(root, 'z-second.html'));
    const second = ((await inspect(session)).value as SemanticAppDiagnosticsResult).templateScope;
    expect(second.fileSetRevision).not.toBe(first.fileSetRevision);
    expect(second).toEqual({ ...first, fileSetRevision: second.fileSetRevision });
    expect(await inspect(limited)).toMatchObject({
      coverage: 'truncated', diagnosticOmissions: ['source-discovery'],
      value: { templateScope: {
        representation: 'partial', discoveryTruncated: true, candidateFiles: 1, representedCandidates: 1,
      } },
    });
  } finally { await session.dispose(); await limited.dispose(); dispose(); }
}, 60_000);
