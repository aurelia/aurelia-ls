import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { SemanticResourceInventoryResult, SemanticRuntimeAnswer } from '../src/api/contracts.js';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationAttempt } from '../src/configuration/app-analysis-computation.js';
import { NodeSemanticRuntimeProjectInputHost } from '../src/kernel/project-input.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { canonicalTypeSystemPath } from '../src/type-system/source-file-path.js';
import { routerReviewApp } from './support/router-review-app.js';

function panels(layout: 'mounted' | 'standalone' | 'interacting', resolution: 'declarations' | 'installed' = 'declarations') {
  const app = routerReviewApp(resolution);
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

test('spelling verification keeps the app root authority for another standalone document', async () => {
  const { root, north, south, diagnostic, hover, save, dispose } = panels('standalone', 'installed');
  save('north.html', readFileSync(north, 'utf8') + '<let value.bind="title"></let>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    expect(await runtime.answerAppQuery(diagnostic(north))).toMatchObject({ result: 'answered' });
    expect(await runtime.answerAppQuery(hover(south))).toMatchObject({
      result: 'answered',
      value: {
        selectedMemberName: 'title',
        selectedMember: { typeDisplay: 'string', source: { path: 'south.ts' } },
      },
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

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

type ProjectCatalog = SemanticRuntimeAnswer<SemanticResourceInventoryResult>;

function inventory(projectKey: string, size = 500, cursor: string | null = null) {
  return {
    kind: 'resource-inventory', projectKey, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    templateAnalysisBreadth: 'resource-local', includeTypeSurfaces: false, page: { size, cursor },
  } as const;
}

test('editor inventory covers the complete compiler order and open visibility without authorizing other template reads', async () => {
  const { root, north, hover, save, dispose } = panels('mounted');
  const opaque = 'node_modules/@acme/opaque-plugin';
  mkdirSync(path.join(root, opaque), { recursive: true });
  save(opaque + '/package.json', JSON.stringify({ name: '@acme/opaque-plugin', types: './index.d.ts' }));
  save(opaque + '/index.d.ts', "import type { IRegistry } from '@aurelia/kernel'; export declare const OpaquePlugin: IRegistry;");
  const original = readFileSync(path.join(root, 'app.ts'), 'utf8');
  save('app.ts', "import {OpaquePlugin} from '@acme/opaque-plugin';\n"
    + original.replace('.register(StandardConfiguration)', '.register(StandardConfiguration, OpaquePlugin)'));
  save('west.html', '<template as-custom-element="inside-west"><span>local</span></template><inside-west></inside-west>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const key = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(key);
  try {
    const first = await runtime.answerAppQuery(inventory(key, 3)) as ProjectCatalog;
    const complete = await runtime.answerAppQuery(inventory(key)) as ProjectCatalog;
    const cold = authority.ownership()!;
    expect(authority.current()).toBeNull();
    expect(cold.emission.mountedCatalog).not.toBeNull();
    const coldRows = [...first.value.rows];
    let remaining = first.page!.nextCursor;
    expect(remaining).toBeTruthy();
    while (remaining != null) {
      const page = await runtime.answerAppQuery(inventory(key, 3, remaining)) as ProjectCatalog;
      expect(page.result).toBe('answered');
      expect(page.value.completeness).toEqual(complete.value.completeness);
      coldRows.push(...page.value.rows);
      remaining = page.page!.nextCursor;
    }
    expect(coldRows).toEqual(complete.value.rows);
    const coldReview = await runtime.answerAppQuery(projectReview(key));
    expect(authority.ownership()).toBe(cold);
    // Keep an independent unpruned inventory as the control, not a
    // round-trip comparison of two views of the same compiler-only answer.
    const ordinary = await runtime.answerAppQuery({ ...inventory(key), inquiryProfile: 'mcp-orientation' });
    expect(ordinary.value).toEqual(complete.value);
    expect(ordinary.coverage).toBe(complete.coverage);
    expect((await runtime.answerAppQuery(projectReview(key))).value).toEqual(coldReview.value);
    expect(cold.isAdmitted()).toBe(false);
    expect(await runtime.answerAppQuery(inventory(key, 3, first.page!.nextCursor))).toMatchObject({
      result: 'invalid', page: { cursorProblem: { kind: 'stale' } },
    });
    const full = authority.current()!.emission.templates;
    const order = full.resources.map(resource => resource.compilation.localKey);
    const worlds = full.compilerWorlds.map(world => world.world.productHandle);
    expect(complete.coverage).toBe('open');
    expect(complete.value.completeness).toMatchObject({ openVisibility: 1, localTemplates: 1 });
    expect(complete.value.rows).toContainEqual(expect.objectContaining({ name: 'inside-west' }));
    const answer = await runtime.answerAppQuery(hover(north));
    const active = authority.current()!;
    const templates = active.emission.templates;
    expect(templates.resources.length).toBeLessThan(templates.frontDoor.appCompilations.length);
    const catalog = templates.mountedCatalog!;
    expect(catalog.compilations.map(c => c.localKey)).toEqual(order);
    expect(catalog.worlds.map(c => c.world.productHandle)).toEqual(worlds);
    expect(catalog.worlds.length).toBeGreaterThan(templates.compilerWorlds.length);
    expect(catalog.compilations.map(c => c.definition)).toEqual(templates.runtimeScope!.ownershipDefinitions);
    for (const compilation of catalog.compilations) {
      expect(templates.frontDoor.appCompilations.includes(compilation)).toBe(true);
    }
    const rows: SemanticResourceInventoryResult['rows'][number][] = [];
    let cursor: string | null = null;
    do {
      const current = await runtime.answerAppQuery(inventory(key, 3, cursor)) as ProjectCatalog;
      expect(current.result).toBe('answered');
      expect(current.coverage).toBe(complete.coverage);
      expect(current.value.completeness).toEqual(complete.value.completeness);
      if (!cursor) expect(current.value.rows).toEqual(first.value.rows);
      rows.push(...current.value.rows);
      cursor = current.page!.nextCursor;
    } while (cursor != null);
    expect(rows).toEqual(complete.value.rows);
    expect((await runtime.answerAppQuery(hover(north))).value).toEqual(answer.value);
    expect(authority.current()).toBe(active);

    // Typed surfaces are not part of this inventory projection.
    await runtime.answerAppQuery({ ...inventory(key), includeTypeSurfaces: true });
    expect(active.isAdmitted()).toBe(false);
    expect(authority.current()!.emission.templates.runtimeScope).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a configured service and its inherited dialog metadata survive catalog reads, an unrelated declaration edit and Undo', async () => {
  const { root, north, hover, save, dispose } = panels('mounted');
  const original = readFileSync(path.join(root, 'app.ts'), 'utf8');
  save('app.ts', [
    "import { DialogConfigurationClassic, IDialogService } from '@aurelia/dialog';",
    "import { resolve } from '@aurelia/kernel';",
    "class DialogBase { heading = 'Hello'; }",
    "@customElement({ name: 'notice-dialog', template: '<p>${heading}</p>' }) class Notice extends DialogBase {}",
    original.replace('class Board {}', `class Board {
      service = resolve(IDialogService);
      show() { return this.service.open({ component: () => Notice }); }
    }`).replace('.register(StandardConfiguration)', `.register(StandardConfiguration,
      DialogConfigurationClassic.withChild('notices', () => ({ component: () => Notice })))`),
  ].join('\n'));
  const peer = readFileSync(path.join(root, 'west.ts'), 'utf8');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const key = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(key);
  try {
    let previous: ReturnType<typeof authority.current> = null;
    for (const name of ['west-panel', 'west-edited', 'west-panel']) {
      save('west.ts', peer.replace('west-panel', name));
      const current = await runtime.answerAppQuery(inventory(key)) as ProjectCatalog;
      if (previous != null) expect(previous.isAdmitted()).toBe(false);
      expect(current.value.rows.map(row => row.name)).toEqual(expect.arrayContaining([name, 'notice-dialog']));
      expect(current.value.rows.some(row => row.name === (name === 'west-panel' ? 'west-edited' : 'west-panel'))).toBe(false);
      await runtime.answerAppQuery(hover(north));
      previous = authority.current()!;
      expect(previous.emission.templates.runtimeScope).not.toBeNull();
      const active = await runtime.answerAppQuery(inventory(key)) as ProjectCatalog;
      expect(active.value).toEqual(current.value);
      expect(active.coverage).toBe(current.coverage);
      expect(authority.current()).toBe(previous);
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a silent peer edit retires a cold catalog, its cursor and its no-finding proof before any editor opens', async () => {
  const { root, save, dispose } = panels('mounted');
  const peer = readFileSync(path.join(root, 'west.ts'), 'utf8');
  const entry = [
    "import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
    'declare const plugins: readonly unknown[];',
    'new Aurelia().register(StandardConfiguration, ...plugins);',
  ].join('\n');
  save('other.ts', entry.replace('...plugins', '...[]     '));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const key = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(key);
  try {
    const first = await runtime.answerAppQuery(inventory(key, 3));
    const cold = authority.ownership()!;
    expect(first.page?.nextCursor).toBeTruthy();
    expect(await runtime.answerAppQuery(projectReview(key))).toMatchObject({ value: { candidateCount: 0 } });
    expect(authority.ownership()).toBe(cold);
    save('west.ts', peer.replace('west-panel', 'west-edits'));
    const next = await runtime.answerAppQuery(inventory(key, 3, first.page!.nextCursor));
    expect(next).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'stale' } } });
    expect(cold.isAdmitted()).toBe(false);
    const changed = await runtime.answerAppQuery(inventory(key)) as ProjectCatalog;
    expect(changed.value.rows.some(row => row.name === 'west-edits')).toBe(true);
    expect(changed.value.rows.some(row => row.name === 'west-panel')).toBe(false);
    const replacement = authority.ownership()!;
    save('other.ts', entry);
    expect(await runtime.answerAppQuery(projectReview(key))).toMatchObject({ value: { candidateCount: 1 } });
    expect(replacement.isAdmitted()).toBe(false);
    expect(authority.current()!.emission.templates.runtimeScope).toBeNull();
    expect((await runtime.answerAppQuery(inventory(key))).value).toEqual(changed.value);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a supplemental authoring world cannot leak a standalone local declaration into project inventory', async () => {
  const { root, north, diagnostic, save, dispose } = panels('standalone');
  save('north.html', '<template as-custom-element="standalone-only">Private</template><standalone-only></standalone-only>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const key = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(key);
  try {
    const ordinary = await runtime.answerAppQuery(inventory(key)) as ProjectCatalog;
    await runtime.answerAppQuery(diagnostic(north));
    const active = authority.current()!;
    expect(active.emission.templates.frontDoor.authoringCompilations.length).toBeGreaterThan(0);
    expect(active.emission.templates.mountedCatalog).toBeNull();
    const result = await runtime.answerAppQuery(inventory(key)) as ProjectCatalog;
    expect(active.isAdmitted()).toBe(false);
    expect(result.value).toEqual(ordinary.value);
    expect(result.value.rows.some(r => r.name === 'standalone-only')).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a new independent application cannot inherit a mounted catalog through a retained read', async () => {
  const { root, north, diagnostic, save, dispose } = panels('mounted');
  save('second.ts', 'export {};');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const key = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(key);
  try {
    await runtime.answerAppQuery(diagnostic(north));
    const first = authority.current()!;
    await runtime.answerAppQuery(inventory(key));
    expect(authority.current()).toBe(first);
    save('second.ts', [
      "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
      "@customElement({name:'second-app', template:'Other'}) export class Second {}",
      'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Second }).start();',
    ].join('\n'));
    await expect(runtime.answerAppQuery(inventory(key))).rejects.toMatchObject({
      code: 'SEMANTIC_RUNTIME_APP_ENTRYPOINT_SELECTION_REQUIRED',
    });
    expect(first.isAdmitted()).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

function projectReview(projectKey: string) {
  return {
    kind: 'analysis-limitations', projectKey, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    templateAnalysisBreadth: 'resource-local', page: { size: 500 },
  } as const;
}

test.each(['mounted', 'standalone', 'installed', 'checked'] as const)('a negative project review preserves active %s runtime and diagnostic pages', async layout => {
  const installed = layout === 'installed' || layout === 'checked';
  const { root, north, diagnostic, hover, save, dispose } = panels(
    layout === 'standalone' ? layout : 'mounted', installed ? 'installed' : 'declarations',
  );
  if (layout === 'checked') save('north.html', readFileSync(north, 'utf8') + '<let value.bind="title"></let>');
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
    const deferred = generation.emission.preTemplate.appWorld.framework?.pendingSpelling?.size;
    const broad = await runtime.answerAppQuery({ ...query, inquiryProfile: 'mcp-orientation' });
    expect(generation.isAdmitted()).toBe(false);
    expect(broad.value).toEqual(review.value);
    expect(broad.page).toEqual(review.page);
    if (layout === 'standalone') return;
    // The configuration alone excludes every review finding. A full app
    // additionally verifies alternate compiler entries, unless the active
    // template already needed that evidence (e.g. a let instruction).
    const narrow = receipt(review)!;
    const full = receipt(broad)!;
    const revisions = (reads: readonly { readKey: string; observedRevision: string }[]) =>
      reads.map(read => [read.readKey, read.observedRevision]);
    expect(full.basis.semanticWorkspaceKey).toBe(narrow.basis.semanticWorkspaceKey);
    expect(full.basis.sourceWorldRevision).toBe(narrow.basis.sourceWorldRevision);
    expect(revisions(full.semanticFactReads)).toEqual(revisions(narrow.semanticFactReads));
    const seen = new Set(narrow.projectInputReads.map(read => read.readKey));
    expect(revisions(full.projectInputReads.filter(read => seen.has(read.readKey))))
      .toEqual(revisions(narrow.projectInputReads));
    const extra = full.projectInputReads.filter(read => !seen.has(read.readKey));
    if (layout === 'installed') expect(deferred).toBeTruthy();
    if (layout === 'checked') expect(deferred).toBeFalsy();
    if (!deferred) {
      expect(extra).toEqual([]);
      expect(broad.analysisBasis).toEqual(review.analysisBasis);
      return;
    }
    const variants = new Set(authority.current()!.emission.preTemplate.framework.packages.flatMap(row =>
      row.manifest && row.build?.variantFiles
        ? row.build.variantFiles.map(file => canonicalTypeSystemPath(path.resolve(path.dirname(row.manifest!), file)))
        : []));
    expect(variants.size).toBeGreaterThan(0);
    expect(extra.map(({ kind, descriptor }) => [kind,
      'fileName' in descriptor ? canonicalTypeSystemPath(descriptor.fileName) : null,
    ]).sort()).toEqual([...variants].flatMap(file => [['file-content', file], ['realpath', file]]).sort());
    expect(full.basis.semanticModelRevision).not.toBe(narrow.basis.semanticModelRevision);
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
    await runtime.answerAppQuery(inventory(projectKey));
    const cold = authority.current()!;
    expect(authority.ownership()).toBeNull();
    const coldReview = await runtime.answerAppQuery(projectReview(projectKey));
    expect(authority.current()).toBe(cold);
    expect(authority.current()!.emission.templates.runtimeScope).toBeNull();
    await runtime.answerAppQuery(hover(north));
    const previous = authority.current()!;
    expect(previous.emission.templates.runtimeScope?.files).toHaveLength(1);
    await runtime.answerAppQuery(inventory(projectKey));
    expect(authority.current()).toBe(previous);
    const review = await runtime.answerAppQuery(projectReview(projectKey));
    expect(coldReview.value).toEqual(review.value);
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

test('a widening request proves the shared ambient input once during acquisition and anew at publication', async () => {
  const { root, north, south, hover, save, dispose } = panels('mounted');
  save('ambient.d.ts', 'interface Invoice { total: number }');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    expect(await runtime.answerAppQuery(hover(north))).toMatchObject({ result: 'answered' });
    const read = vi.spyOn(NodeSemanticRuntimeProjectInputHost.prototype, 'readFile');
    const prepare = vi.spyOn(runtime.appAnalysisComputations, 'prepare');
    const commit = vi.spyOn(AureliaAppWorldProjectComputationAttempt.prototype, 'commit');
    expect(await runtime.answerAppQuery(hover(south))).toMatchObject({
      result: 'answered', value: { selectedMemberName: 'title' },
    });
    const start = prepare.mock.invocationCallOrder[0]!;
    const publish = commit.mock.invocationCallOrder[0]!;
    const pulls = read.mock.calls.flatMap(([file], index) =>
      path.basename(file) === 'ambient.d.ts' ? [read.mock.invocationCallOrder[index]!] : []);
    expect(pulls.filter(n => n > start && n < publish)).toHaveLength(1);
    expect(pulls.some(n => n > publish)).toBe(true);
  } finally { vi.restoreAllMocks(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a silent edit after a successful probe prevents publishing the widened app', async () => {
  const { root, north, south, hover, save, dispose } = panels('mounted');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    await runtime.answerAppQuery(hover(north));
    const key = runtime.workspace.projects[0]!.projectKey;
    const owner = runtime.appAnalysisComputations.authorityFor(key);
    const incumbent = owner.admitted();
    const acquire = runtime.projectEvaluations.acquire.bind(runtime.projectEvaluations);
    vi.spyOn(runtime.projectEvaluations, 'acquire').mockImplementationOnce((...args) => {
      save('south.html', '<p>${unknown}</p>');
      return acquire(...args);
    });
    await expect(runtime.answerAppQuery(hover(south))).rejects.toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
    expect(owner.admitted()).toBe(incumbent);
    save('south.html', '<p>${title}</p>');
    expect(await runtime.answerAppQuery(hover(south))).toMatchObject({
      result: 'answered', value: { selectedMemberName: 'title' },
    });
  } finally { vi.restoreAllMocks(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
