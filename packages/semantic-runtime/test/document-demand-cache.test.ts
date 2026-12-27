import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationAttempt } from '../src/configuration/app-analysis-computation.js';
import { routerReviewApp } from './support/router-review-app.js';

function panels(layout: 'mounted' | 'standalone' | 'interacting') {
  const app = routerReviewApp();
  const names = ['North', 'South', 'West'];
  const files = names.map(name => path.join(app.root, name.toLowerCase() + '.html'));
  const markup = '<p>${title}</p> <p>${missing}</p> <p>${unknown}</p>';
  const position = markup.indexOf('title') + 1;
  for (const name of names) {
    const other = layout === 'interacting' && name === 'South';
    const file = name.toLowerCase();
    app.save(file + '.ts', [
      "import { bindable, customElement } from '@aurelia/runtime-html';",
      other ? "import { North } from './north';" : '',
      `import template from './${file}.html';`,
      `@customElement({ name: '${file}-panel', template, dependencies: [${other ? 'North' : ''}] })`,
      `export class ${name} { @bindable title = '${name}'; }`,
    ].join('\n'));
    app.save(file + '.html', markup + (other ? '<north-panel title.bind="title"></north-panel>' : ''));
  }
  const mounted = layout === 'mounted' ? names : [];
  app.save('app.html', mounted.map(name => `<${name.toLowerCase()}-panel></${name.toLowerCase()}-panel>`).join('') || '<p>Home</p>');
  app.save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...mounted.map(name => `import { ${name} } from './${name.toLowerCase()}';`),
    `@customElement({ name: 'board-app', template, dependencies: [${mounted.join(',')}] }) export class Board {}`,
    'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();',
  ].join('\n'));
  const options = { analysisDepth: 'binding-observation', appRetention: 'retain-app', includeAuthoringTemplates: true } as const;
  const diagnostic = (filePath: string) => ({
    ...options, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', diagnosticProjection: 'type-projection',
    sourceFile: { filePath }, sourceFilePath: filePath, page: { size: 1 },
  } as const);
  const hover = (filePath: string) => ({
    ...options, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', diagnosticProjection: 'type-projection',
    sourceFilePath: filePath, cursor: { filePath, line: 0, character: position, offset: position },
  } as const);
  return { ...app, north: files[0]!, south: files[1]!, west: files[2]!, diagnostic, hover };
}

test('document promotion keeps active siblings warm without lending their page or a partial app', async () => {
  const { root, north, south, diagnostic, hover, dispose } = panels('mounted');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  try {
    const first = await runtime.answerAppQuery(diagnostic(north));
    const generation = authority.current()!;
    const cursor = first.page!.nextCursor;
    expect(cursor).toBeTruthy();
    const next = { ...diagnostic(north), page: { size: 1, cursor } };
    expect(await runtime.answerAppQuery(next)).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });
    const answer = await runtime.answerAppQuery(hover(north));
    expect(answer).toMatchObject({ result: 'answered', value: { selectedMemberName: 'title' } });
    expect(authority.current()).toBe(generation);
    expect(runtime.sessionAnalysisCacheOverview().value.cachedApps).toMatchObject([{ runtimeTemplateFileCount: 1 }]);

    await runtime.answerAppQuery({
      kind: 'template-semantic-tokens', inquiryProfile: 'lsp-cursor',
      sourceFile: { filePath: south }, sourceFilePath: south, appRetention: 'retain-app',
      includeAuthoringTemplates: true, analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
    });
    const pair = authority.current()!;
    expect(generation.isAdmitted()).toBe(false);
    expect(runtime.sessionAnalysisCacheOverview().value.cachedApps).toMatchObject([{
      runtimeTemplateFileCount: 2, analysisDepth: 'binding-observation',
    }]);
    expect(await runtime.answerAppQuery(hover(south))).toMatchObject({ result: 'answered', value: { selectedMemberName: 'title' } });
    expect((await runtime.answerAppQuery(hover(north))).value).toEqual(answer.value);
    expect(await runtime.answerAppQuery(next)).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'stale' } } });
    expect(authority.current()).toBe(pair);

    const full = await runtime.openApp({
      sourceFilePath: south, includeAuthoringTemplates: true, analysisDepth: 'binding-observation',
      templateAnalysisBreadth: 'resource-local',
    });
    expect(pair.isAdmitted()).toBe(false);
    expect(full.emission.templates.runtimeScope).toBeNull();
    expect(full.emission.templates.resources).toHaveLength(4);
    expect((await runtime.answerAppQuery(hover(north))).value).toEqual(answer.value);
    expect(full.isCurrent()).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

function projectReview(projectKey: string) {
  return {
    kind: 'analysis-limitations', projectKey, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    templateAnalysisBreadth: 'resource-local', page: { size: 500 },
  } as const;
}

test.each(['mounted', 'standalone'] as const)('a negative project review preserves active %s runtime and diagnostic pages', async layout => {
  const { root, north, diagnostic, hover, dispose } = panels(layout);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  try {
    const first = await runtime.answerAppQuery(diagnostic(north));
    const next = first.page!.nextCursor;
    expect(next).toBeTruthy();
    const generation = authority.current()!;
    expect(generation.emission.templates.runtimeScope?.files).toHaveLength(1);
    const query = projectReview(projectKey);
    const review = await runtime.answerAppQuery(query);
    expect(review).toMatchObject({
      result: 'answered', coverage: 'complete', analysisDepth: 'binding-observation',
      value: { candidateCount: 0, suppressedCandidateCount: 0, rows: [] },
    });
    expect(authority.current()).toBe(generation);
    expect(await runtime.answerAppQuery({
      ...diagnostic(north), page: { size: 1, cursor: next },
    })).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });
    expect(await runtime.answerAppQuery(hover(north))).toMatchObject({ value: { selectedMemberName: 'title' } });
    expect(authority.current()).toBe(generation);
    const broad = await runtime.answerAppQuery({ ...query, inquiryProfile: 'mcp-orientation' });
    expect(generation.isAdmitted()).toBe(false);
    expect(broad.value).toEqual(review.value);
    expect(broad.page).toEqual(review.page);
    if (layout === 'mounted') expect(broad.analysisBasis).toEqual(review.analysisBasis);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a project review cannot reuse a negative after a silent change to an unrelated registration', async () => {
  const { root, north, hover, save, dispose } = panels('standalone');
  const entry = [
    "import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
    'declare const plugins: readonly unknown[];',
    'new Aurelia().register(StandardConfiguration, ...plugins);',
  ].join('\n');
  save('other.ts', entry.replace('...plugins', '...[]     '));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  try {
    await runtime.answerAppQuery(hover(north));
    const active = authority.current()!;
    expect(await runtime.answerAppQuery(projectReview(projectKey))).toMatchObject({ value: { candidateCount: 0 } });
    expect(authority.current()).toBe(active);
    save('other.ts', entry);
    expect(await runtime.answerAppQuery(projectReview(projectKey))).toMatchObject({ value: { candidateCount: 1 } });
    expect(active.isAdmitted()).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test.each(['off', 'warning'])('a spread outside the active component still needs project evidence (%s)', async disposition => {
  const { root, north, hover, save, dispose } = panels('mounted');
  const entry = [
    "import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
    'declare const plugins: readonly unknown[];',
    'new Aurelia().register(StandardConfiguration, ...plugins);',
  ].join('\n');
  save('other.ts', entry);
  save('aurelia.project.json', JSON.stringify({
    version: 1, findings: { 'aurelia.analysis.dynamic-registration-spread': disposition },
  }));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  try {
    await runtime.answerAppQuery(hover(north));
    const previous = authority.current()!;
    expect(previous.emission.templates.runtimeScope?.files).toHaveLength(1);
    const review = await runtime.answerAppQuery(projectReview(projectKey));
    expect(previous.isAdmitted()).toBe(false);
    expect(authority.current()!.emission.templates.runtimeScope).toBeNull();
    expect(review).toMatchObject({
      result: 'answered', coverage: 'complete',
      value: {
        candidateCount: 1, suppressedCandidateCount: disposition === 'off' ? 1 : 0,
        rows: disposition === 'off' ? [] : [{
          source: { path: 'other.ts', start: entry.lastIndexOf('...plugins'), end: entry.lastIndexOf('...plugins') + 10 },
        }],
      },
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('standalone files retain the last requested sibling rather than lexical or historical selection', async () => {
  const { root, north, south, west, diagnostic, hover, dispose } = panels('standalone');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const files = () => authority.current()!.emission.templates.runtimeScope?.authoringFiles.map(file => path.basename(file)).sort();
  try {
    const first = await runtime.answerAppQuery(hover(south));
    expect(first).toMatchObject({ result: 'answered', value: { selectedMemberName: 'title' } });
    await runtime.answerAppQuery(hover(north));
    const pair = authority.current()!;
    expect(files()).toEqual(['north.html', 'south.html']);
    expect((await runtime.answerAppQuery(hover(south))).value).toEqual(first.value);
    // Neither a rejected page nor a project-selection hint makes North the
    // most recently answered document. Its data must not replace South's.
    expect(await runtime.answerAppQuery({
      ...diagnostic(north), page: { size: 1, cursor: 'not-an-issued-cursor' },
    })).toMatchObject({ result: 'invalid' });
    expect(await runtime.answerAppQuery({
      kind: 'template-document-ownership', sourceFilePath: north,
      analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
      inquiryProfile: 'lsp-cursor', includeAuthoringTemplates: false, appRetention: 'retain-app',
    })).toMatchObject({ result: 'answered' });
    expect(authority.current()).toBe(pair);
    await runtime.answerAppQuery(hover(west));
    expect(files()).toEqual(['south.html', 'west.html']);
    const second = authority.current()!;
    expect(pair.isAdmitted()).toBe(false);
    expect((await runtime.answerAppQuery(hover(south))).value).toEqual(first.value);
    expect(authority.current()).toBe(second);
    expect(runtime.sessionAnalysisCacheOverview().value.cachedApps).toMatchObject([{
      runtimeTemplateFileCount: 2, authoringTemplateSourceFileCount: 2,
    }]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a newly introduced standalone writer cannot be published merely to warm its sibling', async () => {
  const { root, north, south, hover, dispose } = panels('interacting');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const discard = vi.spyOn(AureliaAppWorldProjectComputationAttempt.prototype, 'discard');
  try {
    const expected = await runtime.answerAppQuery(hover(north));
    await runtime.answerAppQuery(hover(south));
    expect(discard).toHaveBeenCalledOnce();
    expect(runtime.sessionAnalysisCacheOverview().value.cachedApps).toMatchObject([{ authoringTemplateSourceFileCount: 1 }]);
    expect((await runtime.answerAppQuery(hover(north))).value).toEqual(expected.value);
  } finally { discard.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
