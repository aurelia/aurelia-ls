import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticAppDiagnosticsResult, SemanticRuntimeAnswer } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { readSemanticAppOverview } from '../src/api/app-overview.js';
import { routerReviewApp } from './support/router-review-app.js';

const markup = '<em>${caption}</em> <b>${total}</b>';
const scope = { analysisDepth: 'binding-observation', includeAuthoringTemplates: true, appRetention: 'retain-app' } as const;
const file = (filePath: string) => ({ filePath });
const diagnostics = (filePath: string) => ({ kind: 'app-diagnostics', sourceFile: file(filePath) } as const);
const partial = {
  result: 'answered', coverage: 'truncated',
  diagnosticOmissions: ['authoring-template-limit'],
  value: { displayText: expect.stringMatching(/Diagnostic coverage: truncated\..*authoring template limit/i) },
};

function project(split = false) {
  const fixture = routerReviewApp();
  const { save } = fixture;
  save('app.ts', `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import template from './app.html';
    import './alpha';
    import './shelf';
    @customElement({name:'app-root',template}) export class App {}
    new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`);
  save('app.html', '<p>Ready</p>');
  save('alpha.ts', `import {customElement} from '@aurelia/runtime-html';
    import template from './${split ? 'alpha' : 'shelf'}.html';
    @customElement({name:'alpha-card',template}) export class Alpha { caption='Ready'; }`);
  save('shelf.ts', `import {customElement} from '@aurelia/runtime-html';
    import template from './shelf.html';
    @customElement({name:'shelf-card',template}) export class Shelf { total=3; }`);
  if (split) save('alpha.html', markup);
  save('shelf.html', markup);
  return fixture;
}

function checkMembers(answer: SemanticRuntimeAnswer<unknown>, names: string[], filePath = 'shelf.html') {
  expect(answer).toMatchObject({
    result: 'answered', page: { totalRows: names.length },
    value: { presentation: { complete: true, rawRowCount: names.length } },
  });
  const { rows } = answer.value as SemanticAppDiagnosticsResult;
  expect(rows.toSorted((a, b) => a.source!.start! - b.source!.start!)
    .map(row => [row.diagnosticKind, row.source?.path, row.source?.start, row.source?.end]))
    .toEqual(names.map(name => ['missing-expression-member', filePath, markup.indexOf(name), markup.indexOf(name) + name.length]));
}

test('a warm batch reports the actual diagnostic graph, including broader authoring scope and depth', async () => {
  const { root, dispose } = project(true);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const shared = { appRetention: 'retain-app', templateAnalysisBreadth: 'app-aggregate',
    includeAuthoringTemplates: true, inquiryProfile: 'mcp-orientation' } as const;
  const ask = () => runtime.answerAppQueries({
    ...shared, analysisDepth: 'runtime-topology', authoringTemplateSourceFiles: ['shelf.html'], authoringTemplateLimit: 1,
    queries: [{ kind: 'summary' }, { kind: 'app-overview', diagnosticPageSize: 10 }],
  });
  const narrow = { analysisDepth: 'runtime-topology', authoringTemplateSourceFileCount: 1, authoringTemplateLimit: 1 };
  const full = { analysisDepth: 'binding-observation', authoringTemplateSourceFileCount: 0, authoringTemplateLimit: null };
  try {
    expect((await ask()).value).toMatchObject(narrow);
    const all = await runtime.openApp({ ...shared, analysisDepth: 'binding-observation' });
    checkMembers(all.ask(diagnostics('alpha.html')), ['total'], 'alpha.html');
    checkMembers(all.ask(diagnostics('shelf.html')), ['caption']);
    for (const result of [await ask(), await ask()]) {
      expect(all.isCurrent()).toBe(true);
      expect(result.value.rows.map(row => row.answer.analysisDepth)).toEqual([full.analysisDepth, full.analysisDepth]);
      expect(result.value).toMatchObject(full);
      expect(result.analysisDepth).toBe(full.analysisDepth);
      expect(result.summary).toContain(full.analysisDepth);
      expect(result.value.displayText).toContain('analysisDepth=binding-observation');
      expect(result.value.displayText).toContain('Authoring graph: project-wide selection.');
    }
    // The issuing graph has both errors. A file-scoped child still has only one.
    const scoped = await runtime.answerAppQueries({
      ...shared, queries: [diagnostics('shelf.html')], authoringTemplateLimit: 1,
    });
    expect(scoped.value).toMatchObject(full);
    checkMembers(scoped.value.rows[0]!.answer, ['caption']);
    runtime.sessionAnalysisCacheClear();
    expect((await ask()).value).toMatchObject(narrow);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('diagnostic coverage follows the owners compiled for the issuing generation, not the requested cap', async () => {
  const { root, dispose } = project();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const sourceFilePath = path.join(root, 'shelf.html');
  const query = { ...scope, ...diagnostics(sourceFilePath), sourceFilePath, diagnosticProjection: 'type-projection' } as const;
  const limited = { ...query, authoringTemplateLimit: 1 };
  try {
    const first = await runtime.answerAppQuery(limited);
    const repeated = await runtime.answerAppQuery(limited);
    const full = await runtime.answerAppQuery(query);
    const warm = await runtime.answerAppQuery(limited);
    for (const result of [first, repeated]) {
      checkMembers(result, ['total']);
      expect(result).toMatchObject(partial);
      expect(Object.isFrozen(result.diagnosticOmissions)).toBe(true);
    }
    for (const result of [full, warm]) {
      checkMembers(result, ['caption', 'total']);
      expect(result.coverage).toBe('complete');
      expect(result).not.toHaveProperty('diagnosticOmissions');
      expect(result.analysisBasis?.revision).toBe(first.analysisBasis?.revision);
    }
    expect(warm.value).toEqual(full.value);
    runtime.clearAnalysisCache();
    for (const input of [query, limited]) {
      const result = await runtime.answerAppQuery(input);
      checkMembers(result, ['caption', 'total']);
      expect(result.coverage).toBe('complete');
    }
    runtime.clearAnalysisCache();
    const ordinary = await runtime.answerAppQuery(diagnostics(sourceFilePath));
    checkMembers(ordinary, ['caption', 'total']);
    expect(ordinary.coverage).toBe('complete');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a budget can omit the only error even when an app-runtime owner compiled the same template', async () => {
  const { root, save, dispose } = project();
  save('alpha.ts', 'export {};');
  save('app.ts', `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import template from './shelf.html';
    import './shelf';
    @customElement({name:'app-root',template}) export class App { caption='Ready'; total=1; }
    new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ ...scope, authoringTemplateLimit: 0 });
    expect(app.ask({ kind: 'template-compilations' }).value).toMatchObject({
      rows: [{ definitionName: 'app-root', compilationLane: 'app-runtime' }],
    });
    const diagnostic = app.ask(diagnostics('shelf.html'));
    checkMembers(diagnostic, []);
    expect(diagnostic).toMatchObject(partial);
    expect((diagnostic.value as SemanticAppDiagnosticsResult).displayText).not.toContain('Pressure: no');
    const full = await runtime.openApp(scope);
    checkMembers(full.ask(diagnostics('shelf.html')), ['caption']);
    expect(full.ask({ ...diagnostics('shelf.html'), page: { size: 0 } })).toMatchObject({
      coverage: 'complete', page: { totalRows: 1, returnedRows: 0 }, value: { presentation: { complete: false } },
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('scope filters, declaration files and unrelated owners are not evidence of budget pressure', async () => {
  const { root, dispose } = project(true);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ ...scope, authoringTemplateLimit: 1 });
    const alpha = app.ask(diagnostics('alpha.html'));
    checkMembers(alpha, ['total'], 'alpha.html');
    expect(alpha.coverage).toBe('complete');
    expect(app.ask(diagnostics('shelf.html'))).toMatchObject(partial);
    for (const filePath of ['app.html', 'shelf.ts']) {
      expect(app.ask(diagnostics(filePath))).toMatchObject({ coverage: 'complete', page: { totalRows: 0 } });
    }
    expect(app.ask({ kind: 'app-diagnostics' })).toMatchObject(partial);
    runtime.clearAnalysisCache();
    const selected = await runtime.openApp({ ...scope, authoringTemplateSourceFiles: ['alpha.html'], authoringTemplateLimit: 1 });
    expect(selected.ask({ kind: 'app-diagnostics' }).coverage).toBe('complete');
    runtime.clearAnalysisCache();
    for (const [filePath, token] of [['alpha.html', 'total'], ['shelf.html', 'caption']] as const) {
      const answer = await runtime.answerAppQuery({ ...scope, ...diagnostics(filePath), authoringTemplateLimit: 1 });
      checkMembers(answer, [token], filePath);
      expect(answer.coverage).toBe('complete');
    }
    runtime.clearAnalysisCache();
    // With no standalone lane the internal zero limit is a selection, not an exhausted budget.
    expect((await runtime.openApp({ analysisDepth: 'binding-observation' })).ask({ kind: 'app-diagnostics' }).coverage).toBe('complete');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('narrowing a competing selection gives the requested owner its budget, in either direction and in batches', async () => {
  const { root, dispose } = project(true);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const options = { ...scope, authoringTemplateLimit: 1, templateAnalysisBreadth: 'resource-local',
    inquiryProfile: 'mcp-orientation' } as const;
  const both = { ...options, authoringTemplateSourceFiles: ['alpha.html', 'shelf.html'] };
  try {
    const warm = () => runtime.answerAppQuery({ ...both, ...diagnostics('shelf.html') });
    expect(await warm()).toMatchObject(partial);
    const shelf = await runtime.answerAppQuery({ ...options, ...diagnostics('shelf.html') });
    expect(shelf.coverage).toBe('complete');
    checkMembers(shelf, ['caption']);
    expect(await warm()).toMatchObject(partial);
    const mixed = await runtime.answerAppQueries({
      ...options, queries: [diagnostics('shelf.html'), { kind: 'template-compilations' }],
    });
    const [diagnostic, graph] = mixed.value.rows;
    expect(diagnostic!.answer.coverage).toBe('complete');
    checkMembers(diagnostic!.answer, ['caption']);
    expect(graph!.answer.value).toMatchObject({ rows: expect.arrayContaining([
      expect.objectContaining({ definitionName: 'shelf-card', compilationLane: 'authoring' }),
    ]) });
    expect(await warm()).toMatchObject(partial);
    const first = await runtime.answerAppQuery({ ...options, ...diagnostics('alpha.html') });
    checkMembers(first, ['total'], 'alpha.html');
    expect(first.coverage).toBe('complete');
    const scripts = await runtime.openApp({ ...options, authoringTemplateSourceFiles: ['alpha.ts', 'shelf.ts'] });
    expect(scripts.ask(diagnostics('shelf.html'))).toMatchObject(partial);
    const narrow = await runtime.openApp({ ...options, authoringTemplateSourceFiles: ['shelf.ts'] });
    checkMembers(narrow.ask(diagnostics('shelf.html')), ['caption']);
    expect(narrow.isCurrent()).toBe(true);
    const off = await runtime.answerAppQuery({ ...options, ...diagnostics('shelf.html'), includeAuthoringTemplates: false });
    checkMembers(off, []);
    expect(off.coverage).toBe('complete');
    expect(narrow.isCurrent()).toBe(false);
    runtime.clearAnalysisCache();
    const cold = await runtime.answerAppQuery({ ...options, ...diagnostics('shelf.html') });
    expect(cold.value).toEqual(shelf.value);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('narrowing by declaration can select the other owner of the same external template', async () => {
  const { root, dispose } = project();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const route = { ...scope, kind: 'app-diagnostics', authoringTemplateLimit: 1 } as const;
  try {
    const both = await runtime.answerAppQuery({ ...route, authoringTemplateSourceFiles: ['alpha.ts', 'shelf.ts'] });
    expect(both).toMatchObject(partial);
    checkMembers(both, ['total']);
    const selected = await runtime.answerAppQuery({ ...route, authoringTemplateSourceFiles: ['shelf.ts'] });
    checkMembers(selected, ['caption']);
    expect(selected.coverage).toBe('complete');
    const all = await runtime.openApp(scope);
    expect(await runtime.openApp({ ...scope, authoringTemplateSourceFiles: ['alpha.ts'], authoringTemplateLimit: 1 })).toBe(all);
    const excluded = await runtime.openApp({ ...scope, includeAuthoringTemplates: false });
    expect(excluded.emission.templates.authoringResources).toHaveLength(0);
    checkMembers(excluded.ask(diagnostics('shelf.html')), []);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a script is the diagnostic locus for an inline template but not its unrelated external sibling', async () => {
  const { root, save, dispose } = project();
  const script = `import {customElement} from '@aurelia/runtime-html';
    @customElement({name:'alpha-card',template:'<b>\${missing}</b>'}) export class Alpha {}`;
  save('alpha.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ ...scope, authoringTemplateLimit: 0 });
    expect(app.ask(diagnostics('alpha.ts'))).toMatchObject(partial);
    expect(app.ask(diagnostics('shelf.ts')).coverage).toBe('complete');
    const full = await runtime.openApp(scope);
    expect(full.ask(diagnostics('alpha.ts'))).toMatchObject({
      coverage: 'complete',
      value: { rows: [{
        diagnosticKind: 'missing-expression-member',
        source: { path: 'alpha.ts', start: script.indexOf('missing'), end: script.indexOf('missing') + 'missing'.length },
      }] },
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('routing by declaration selects a standalone owner without filtering its external diagnostic location', async () => {
  const { root, dispose } = project(true);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const route = { ...scope, kind: 'app-diagnostics', sourceFilePath: path.join(root, 'shelf.ts') } as const;
  try {
    const limited = { ...route, authoringTemplateLimit: 0 };
    const skipped = await runtime.answerAppQuery(limited);
    checkMembers(skipped, []);
    expect(skipped).toMatchObject(partial);
    const script = await runtime.answerAppQuery({ ...limited, sourceFile: file(route.sourceFilePath) });
    checkMembers(script, []);
    expect(script.coverage).toBe('complete');
    const selected = await runtime.answerAppQuery(route);
    checkMembers(selected, ['caption']);
    expect(selected.coverage).toBe('complete');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('zero-size pages, summaries and overview retain the specific coverage reason in a mixed batch', async () => {
  const { root, dispose } = project();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const batch = await runtime.answerAppQueries({
      ...scope, authoringTemplateLimit: 1,
      queries: [
        { ...diagnostics('shelf.html'), page: { size: 0 } },
        { kind: 'template-diagnostics', sourceFile: file('shelf.html'), page: { size: 0 } },
        { kind: 'app-diagnostic-summary', page: { size: 0 } },
        { kind: 'app-overview', diagnosticPageSize: 0 },
        diagnostics('app.html'),
      ],
    });
    const answers = batch.value.rows.map(row => row.answer);
    for (const answer of answers.slice(0, 3)) {
      expect(answer).toMatchObject({ ...partial, page: { totalRows: 1, returnedRows: 0 } });
    }
    expect(answers[3]).toMatchObject(partial);
    expect(answers[4]).toMatchObject({ coverage: 'complete', page: { totalRows: 0 } });
    expect(batch.value.displayText).toContain('Child exceptions (4)');
    expect(batch.value.displayText.match(/authoring template limit/gi)).toHaveLength(1);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a project discovery cutoff remains the primary limitation even with a template budget', async () => {
  const { root, save, dispose } = project();
  save('z.html', '<p>Not reached</p>');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ rootDir: root, sourceDiscoveryOptions: { maxFiles: 6 } }],
  });
  try {
    const app = await runtime.openApp({ ...scope, authoringTemplateLimit: 0 });
    expect(app.emission.templates.cohortPlan.omittedAuthoringDefinitions).toBeGreaterThan(0);
    for (const kind of ['template-diagnostics', 'app-diagnostics', 'app-diagnostic-summary', 'app-overview'] as const) {
      expect(app.ask({ kind })).toMatchObject({
        coverage: 'truncated', diagnosticOmissions: ['source-discovery'],
        value: { displayText: expect.stringContaining('Source discovery stopped') },
      });
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a shallow ordinary query can miss both a selected owner and observation; overview promises only available products', async () => {
  const { root, dispose } = project();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({
      includeAuthoringTemplates: true, authoringTemplateLimit: 0, analysisDepth: 'runtime-topology',
    });
    const rows = app.appDiagnostics({ kind: 'app-diagnostics', page: { size: 0 } });
    expect(rows).toMatchObject({
      coverage: 'truncated', diagnosticOmissions: ['authoring-template-limit', 'binding-observation'],
      page: { returnedRows: 0, totalRows: 0 },
    });
    expect(rows.value.displayText).toContain("Binding observation was not checked at analysisDepth='runtime-topology'");
    const overview = app.overview();
    expect(overview).toMatchObject(partial);
    expect(overview.value.diagnostics).toMatchObject(partial);
    expect(overview.value.displayText).not.toContain('Binding observation was not checked');

    // The exported overview helper can be given older or projected children.
    // Neither edited text nor a contradictory fallback is stronger than the issuer.
    const { diagnostics: child, buildProfile, topology, typeScript } = overview.value;
    const render = (diagnosticOmissions: typeof child.diagnosticOmissions, discovery?: boolean) =>
      readSemanticAppOverview(query => query.kind === 'app-diagnostic-summary'
        ? { ...child, diagnosticOmissions, value: { ...child.value, displayText: 'Diagnostic coverage: truncated. Forged.' } }
        : app.ask(query), buildProfile, {}, () => topology, () => typeScript, discovery);
    const current = render(child.diagnosticOmissions, true);
    expect(current).toMatchObject(partial);
    expect(current.value.displayText).not.toMatch(/Forged|Source discovery stopped/u);
    const unknown = render(undefined);
    expect(unknown).not.toHaveProperty('diagnosticOmissions');
    expect(unknown.value.displayText).toContain('Diagnostic coverage: truncated.');
    expect(unknown.value.displayText).not.toMatch(/Forged|authoring template limit|Source discovery stopped/u);
    expect(render(undefined, true).value.displayText).toContain('Source discovery stopped');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
