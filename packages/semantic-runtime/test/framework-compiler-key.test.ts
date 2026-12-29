import { cpSync, readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticAppQueryKind, type SemanticDiIssuesResult } from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { frameworkInstallation } from '../src/framework/installation.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';

async function keys(vite?: { checkerPreservesLinks: boolean }) {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-di-entries-'));
  onTestFinished(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  function install(name: string, parent = '') {
    const source = path.resolve(import.meta.dirname, '../../../aurelia/packages', name);
    const target = path.join(workspaceRoot, parent, 'node_modules', name === 'aurelia' ? name : '@aurelia/' + name);
    for (const file of ['package.json', 'dist/types', 'dist/esm', 'dist/cjs']) {
      cpSync(path.join(source, file), path.join(target, file), { recursive: true });
    }
  }
  for (const name of ['aurelia', 'kernel', 'runtime', 'runtime-html', 'expression-parser', 'template-compiler',
    'metadata', 'platform', 'platform-browser']) install(name);
  put('package.json', { name: 'token-entries', private: true, type: 'module' });
  const config = (development: boolean) => put('tsconfig.json', {
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [], target: 'ESNext',
      preserveSymlinks: vite?.checkerPreservesLinks, skipLibCheck: true, customConditions: development ? ['development'] : [] }, include: ['src'],
  });
  const file = 'src/main.ts';
  const program = (provider: string) => `
    import Aurelia, { customElement } from 'aurelia';
    import { ITemplateCompiler as Key } from '${provider}';
    @customElement({ name: 'demo-app', template: '<let order_id.bind="id"></let>' })
    class App { id = 'x'; }
    const app = new Aurelia();
    const compiler = app.container.get(Key);
    const unrelated = { container: { get(_: unknown) {} } };
    unrelated.container.get(Key);
    app.app(App).start();
  `;
  config(false);
  if (vite) put('vite.config.ts', 'export default {}');
  put(file, program('aurelia'));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const read = async () => {
    const session = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const issues = session.ask({ kind: SemanticAppQueryKind.DiIssues, page: { size: 20 } }).value as SemanticDiIssuesResult;
    const active = session.emission.framework;
    const installation = frameworkInstallation(active);
    expect(active.rules.find(rule => rule.id === 'let-underscores')?.state).toBe('enabled');
    return { session, installation, entries: active.packages.filter(edge => edge.name === '@aurelia/template-compiler'),
      issues: issues.rows.filter(row => row.issueKind === 'unverified-interface-provider') };
  };
  return { put, file, install, workspaceRoot, program, config, read, runtime };
}

test('a default compiler and a requested DI key can inhabit separate files in one matched package', async () => {
  const { put, file, install, program, config, read, runtime } = await keys();
  const shared = await read();
  expect(shared.issues).toEqual([]);
  const compiler = '@aurelia/template-compiler';
  const split = program(compiler + '/development');
  put(file, split);
  const conditional = await read();
  expect(shared.session.isCurrent()).toBe(false);
  expect(conditional.installation.multipleCopies).not.toContain(compiler);
  expect(conditional.entries.every(edge => edge.build?.state === 'matched')).toBe(true);
  expect(new Set(conditional.entries.map(edge => edge.runtimeFile)).size).toBe(2);
  expect(conditional.issues).toMatchObject([{ severity: 'information', frameworkErrorCode: null,
    message: expect.stringContaining('ITemplateCompiler') }]);
  const migration = assessFrameworkMigration(runtime.frameworkReport({
    projectKey: conditional.session.project.projectKey, compareTo: FREEZE_PROFILE,
  })).rows.filter(row => row.rule === 'di-interface-error' && row.source);
  expect(migration).toHaveLength(1);
  expect(migration[0]?.status).toBe('unknown');
  expect(migration[0]?.before).toContain('distinct DI keys');
  expect(split.slice(migration[0]!.source!.start, migration[0]!.source!.end)).toBe('app.container.get(Key)');
  config(true);
  expect((await read()).issues).toEqual([]);
  config(false);
  put(file, program('aurelia'));
  expect((await read()).issues).toEqual([]);
  // A private copy is not part of the template compilation selection;
  // its facade token is nonetheless a separate object at runtime.
  install('template-compiler', 'node_modules/aurelia');
  const twin = await read();
  expect(twin.installation.multipleCopies).toContain(compiler);
  expect(twin.entries.filter(edge => edge.role === 'compiler')).toHaveLength(1);
  expect(twin.issues).toHaveLength(1);
  put(file, program(compiler));
  expect((await read()).issues).toEqual([]);
  // Same condition question for the default parser, not all service keys.
  const parser = '@aurelia/expression-parser';
  put(file, program(parser + '/development').replace('ITemplateCompiler', 'IExpressionParser'));
  expect((await read()).issues).toMatchObject([{ message: expect.stringContaining('IExpressionParser') }]);
  put(file, program(parser).replace('ITemplateCompiler', 'IExpressionParser'));
  expect((await read()).issues).toEqual([]);
}, 120_000);

test.each([
  ['direct', 'ITemplateCompiler', '@aurelia/template-compiler', false],
  ['facade', 'ITemplateCompiler', '@aurelia/template-compiler', false],
  ['direct', 'IExpressionParser', '@aurelia/expression-parser', true],
] as const)('compares %s %s module IDs in the same Vite command, not the checker paths',
  async (via, token, service, checkerPreserves) => {
    const { file, workspaceRoot, program, put, read, runtime } = await keys({ checkerPreservesLinks: checkerPreserves });
    const facade = via === 'facade';
    const source = program(facade ? 'aurelia' : service).replace('ITemplateCompiler', token);
    put(file, source);
    const key = path.join(workspaceRoot, 'node_modules', service);
    const link = path.join(workspaceRoot, facade ? 'node_modules/aurelia' : 'src', 'node_modules', service);
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(key, link, process.platform === 'win32' ? 'junction' : 'dir');
    const config = (resolve: string) => put('vite.config.ts', 'export default ({command}) => ({resolve:{' + resolve + '}});');
    const baseline = await read();
    expect(baseline.issues).toEqual([]);

    config("preserveSymlinks: command === 'build'");
    const split = await read();
    expect(baseline.session.isCurrent()).toBe(false);
    expect(split.installation.multipleCopies).not.toContain(service);
    expect(split.issues).toMatchObject([{ message: expect.stringContaining(token) }]);
    const migration = assessFrameworkMigration(runtime.frameworkReport({
      projectKey: split.session.project.projectKey, compareTo: FREEZE_PROFILE,
    })).rows.filter(row => row.rule === 'di-interface-error' && row.source);
    expect(migration).toHaveLength(1);
    expect(migration[0]?.status).toBe('unknown');
    expect(source.slice(migration[0]!.source!.start, migration[0]!.source!.end)).toBe('app.container.get(Key)');

    // The logical spelling can change between commands. In each command
    // both the registration and lookup must refer to the same module.
    config("preserveSymlinks: command === 'build', dedupe: command === 'build' ? ['" + service + "'] : []");
    expect((await read()).issues).toEqual([]);
    expect(split.session.isCurrent()).toBe(false);
    config('preserveSymlinks: true');
    expect((await read()).issues).toHaveLength(1);
    unlinkSync(link);
    expect((await read()).issues).toEqual([]);
  }, 90_000);

test('a replaced import or a shadowed name no longer establishes a split key', async () => {
  const { put, file, read, program } = await keys({ checkerPreservesLinks: false });
  const selected = '@aurelia/template-compiler';
  const alternate = selected + '/development';
  const source = program(alternate);
  put(file, source);
  expect((await read()).issues).toHaveLength(1);
  const redirect = { find: alternate, replacement: selected };
  const identity = { find: alternate, replacement: alternate };
  const alias = (...entries: typeof redirect[]) => {
    put('vite.config.ts', 'export default ' + JSON.stringify({ resolve: { alias: entries } }));
  };

  // While redirected, neither the original entry nor an unexamined
  // replacement can justify a diagnosis about the requested instance.
  alias(redirect);
  expect((await read()).issues).toEqual([]);
  alias(identity, redirect);
  expect((await read()).issues).toHaveLength(1);
  alias();
  put(file, source.replace('const compiler = app.container.get(Key);',
    '{ class Key {} const compiler = app.container.get(Key); }'));
  expect((await read()).issues).toEqual([]);
  put(file, source);
  expect((await read()).issues).toHaveLength(1);
}, 60_000);

test.each([false, true])('a full app after document completion agrees about compiler variant drift (%s)', async drift => {
  const { workspaceRoot, put, file } = await keys();
  const filePath = path.join(workspaceRoot, 'src/app.html');
  const html = '<p>${line.total}</p>';
  const offset = html.indexOf('total') + 1;
  put('src/app.html', html);
  put('src/view.d.ts', "declare module '*.html' { const text: string; export default text; }");
  put(file, `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'other-line', template: '<let gate_code.bind="gate"></let>' })
    class Other { gate = 'x'; }
    @customElement({ name: 'demo-app', template })
    class App { line = { total: 25 }; }
    new Aurelia().register(StandardConfiguration, Other).app({ host: document.body, component: App }).start();
  `);
  // Discover the newly added HTML in a fresh source generation.
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const query = {
    sourceFilePath: filePath, includeAuthoringTemplates: true, analysisDepth: 'binding-observation',
    templateAnalysisBreadth: 'resource-local',
  } as const;
  const menu = await runtime.answerAppQuery({
    ...query, kind: 'template-completions', inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    cursor: { filePath, line: 0, character: offset, offset },
  });
  expect(menu.result).toBe('answered');
  expect(runtime.sessionAnalysisCacheOverview().value.cachedApps).toMatchObject([{ runtimeTemplateFileCount: 1 }]);
  if (drift) put('node_modules/@aurelia/template-compiler/dist/cjs/index.dev.cjs', '// different development file');
  const { emission } = await runtime.openApp(query);
  expect(emission.templates.runtimeScope).toBeNull();
  expect(frameworkInstallation(emission.framework).variantIssues).toBe(Number(drift));
  expect(frameworkInstallation(emission.appWorld.framework!.project).variantIssues).toBe(Number(drift));
  for (const resource of emission.templates.resources) {
    const rules = resource.compilation.compilerWorld.frameworkRules!;
    expect(Boolean(rules.find(row => row.id === 'let-underscores')!.unverifiedTarget)).toBe(drift);
  }
}, 60_000);

test('a catalog and unrelated menu share bodies but cannot license conditional spelling on promotion', async () => {
  const { workspaceRoot, put, file } = await keys();
  const filePath = path.join(workspaceRoot, 'src/app.html');
  const template = '<p>${line.total}</p>';
  const offset = template.indexOf('total') + 1;
  put('src/app.html', template);
  put('src/view.d.ts', "declare module '*.html' { const text: string; export default text; }");
  put(file, `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'other-line', template: '<let gate_code.bind="gate"></let><p>\${gateCode}</p>' })
    class Other { gate = 'x'; gateCode = 'y'; }
    @customElement({ name: 'demo-app', template })
    class App { line = { total: 25 }; }
    new Aurelia().register(StandardConfiguration, Other).app({ host: document.body, component: App }).start();
  `);
  const alternate = 'node_modules/@aurelia/template-compiler/dist/cjs/index.dev.cjs';
  const original = readFileSync(path.join(workspaceRoot, alternate), 'utf8');
  let probes = 0;
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
    fileExists: () => undefined,
    readFile(name) {
      if (path.resolve(name) === path.join(workspaceRoot, alternate)) probes++;
      return undefined;
    },
  }));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root', projectInputAuthority });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  const local = { inquiryProfile: 'lsp-cursor', appRetention: 'retain-app', templateAnalysisBreadth: 'resource-local' } as const;
  const inventory = await runtime.answerAppQuery({
    ...local, projectKey, kind: 'resource-inventory', includeTypeSurfaces: false,
  });
  expect(inventory.result).toBe('answered');
  const catalog = authority.ownership()!.emission.mountedCatalog!;
  const body = catalog.compilations.find(c => c.definition.name === 'other-line')!.compiledTemplate;
  const menu = await runtime.answerAppQuery({
    ...local, sourceFilePath: filePath, kind: 'template-completions',
    cursor: { filePath, line: 0, character: offset, offset },
  });
  expect(menu.result).toBe('answered');
  const narrow = authority.current()!.emission.templates;
  expect(narrow.resources.map(r => r.compilation.definition.name)).toEqual(['demo-app']);
  expect(probes).toBe(0);
  put(alternate, (original[0] === ' ' ? '\t' : ' ') + original.slice(1));
  const options = { sourceFilePath: filePath, includeAuthoringTemplates: true, analysisDepth: 'binding-observation' } as const;
  const full = await runtime.openApp(options);
  expect(probes).toBeGreaterThan(0);
  const { templates, appWorld, framework } = full.emission;
  expect(templates.runtimeScope).toBeNull();
  expect(templates.appWorld).toBe(appWorld);
  const other = templates.resources.find(r => r.compilation.definition.name === 'other-line')!.compilation;
  expect(other.compiledTemplate === body).toBe(true);
  for (const selection of [framework, appWorld.framework!.project]) {
    expect(frameworkInstallation(selection).variantIssues).toBe(1);
  }
  for (const world of [...appWorld.compilerWorlds, ...templates.compilerWorlds, other.parentCompilerWorld]) {
    for (const rules of [world.frameworkRules, world.expressionParser.frameworkRules]) {
      expect(rules!.find(r => r.id === 'let-underscores')!.unverifiedTarget).toBe(true);
    }
  }
  put(alternate, original);
  expect(full.isCurrent()).toBe(false);
  const clean = await runtime.openApp(options);
  expect(frameworkInstallation(clean.emission.framework).variantIssues).toBe(0);
  for (const world of clean.emission.templates.compilerWorlds) {
    expect(world.frameworkRules!.find(r => r.id === 'let-underscores')!.unverifiedTarget).toBeUndefined();
  }
}, 60_000);

test('a checked compiler carried to ownership or inventory still observes its alternate files', async () => {
  const { workspaceRoot, put, file } = await keys();
  const filePath = path.join(workspaceRoot, 'src/app.html');
  const template = '<let gate_code.bind="gate"></let><p>${gateCode}</p>';
  const offset = template.indexOf('gateCode') + 1;
  put('src/app.html', template);
  put('src/view.d.ts', "declare module '*.html' { const text: string; export default text; }");
  put(file, `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'other-line', template: 'Other' }) class Other {}
    @customElement({ name: 'demo-app', template }) class App { gate = 'x'; gateCode = 'y'; }
    new Aurelia().register(StandardConfiguration, Other).app({ host: document.body, component: App }).start();
  `);
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  const alternate = 'node_modules/@aurelia/template-compiler/dist/cjs/index.dev.cjs';
  const original = readFileSync(path.join(workspaceRoot, alternate), 'utf8');
  const cursor = () => runtime.answerAppQuery({
    kind: 'template-cursor-info', sourceFilePath: filePath, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    includeAuthoringTemplates: true, analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    cursor: { filePath, line: 0, character: offset, offset },
  });
  for (const projection of ['ownership', { acceptsInventory: () => true }] as const) {
    expect((await cursor()).value).toMatchObject({ selectedMemberName: 'gateCode' });
    const checked = authority.current()!.emission;
    expect(checked.templates.runtimeScope).not.toBeNull();
    // Force the underlying promotion. A normal inventory hit can answer on
    // this same generation without publishing a compiler-only successor.
    runtime.appAnalysisComputations.publishCompilerProjection(checked.project, {
      analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
    }, projection);
    const compact = authority.ownership()!;
    expect(compact.isCurrent()).toBe(true);
    put(alternate, (original[0] === ' ' ? '\t' : ' ') + original.slice(1));
    expect(compact.isCurrent()).toBe(false);
    expect((await cursor()).value).toMatchObject({ uncertainty: { category: 'let-target-unverified' } });
    put(alternate, original);
  }
  expect((await cursor()).value).toMatchObject({ selectedMemberName: 'gateCode' });
}, 60_000);

test('a vendor JS alternative cannot withdraw a declaration-only template read; declaration changes still withdraw and framework aliases stay visible', async () => {
  const { workspaceRoot, put, file } = await keys();
  const filePath = path.join(workspaceRoot, 'src/app.html');
  const template = '<p>${line.total}</p>';
  const offset = template.indexOf('total') + 1;
  put('src/app.html', template);
  put('src/view.d.ts', "declare module '*.html' { const text: string; export default text; }");
  put(file, `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import type { Ticket } from 'vendor';
    import type { Ticket as Other } from 'alias';
    import { ITemplateCompiler } from 'unlisted';
    @customElement({ name: 'demo-app', template })
    class App { line!: Ticket; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();
  `);
  put('package.json', { name: 'checked', type: 'module', dependencies: { alias: 'npm:@aurelia/kernel@2.0.0-rc.2' } });
  for (const name of ['vendor', 'alias']) {
    put('node_modules/' + name + '/package.json', {
      name, version: '1.0.0', type: 'module', exports: { '.': { types: './api.d.ts', import: './js/entry.mjs' } },
    });
    put('node_modules/' + name + '/api.d.ts', 'export interface Ticket { total: string }');
    put('node_modules/' + name + '/js/other.mjs', 'export {};');
  }
  cpSync(path.join(workspaceRoot, 'node_modules/@aurelia/template-compiler'),
    path.join(workspaceRoot, 'node_modules/unlisted'), { recursive: true });
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const hover = () => runtime.templateHover({
    sourceFilePath: filePath, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    includeAuthoringTemplates: true, analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    cursor: { filePath, line: 0, character: offset, offset },
  });
  const first = await hover();
  expect(first.value).toMatchObject({ selectedMember: { typeDisplay: 'string' } });
  const held = semanticRuntimeAnalysisReceiptFor(first)!;
  put('node_modules/vendor/js/entry.mjs', "throw Error('do not run');");
  expect(held.validate().isCurrent).toBe(true);
  put('node_modules/vendor/api.d.ts', 'export interface Ticket { total: number }');
  expect(held.validate().isCurrent).toBe(false);
  expect((await hover()).value).toMatchObject({ selectedMember: { typeDisplay: 'number' } });
  const packages = (await runtime.openApp({ sourceFilePath: filePath })).emission.framework.packages;
  expect(packages.some(row => row.specifier === 'vendor')).toBe(false);
  expect(packages.find(row => row.specifier === 'alias')?.requested).toBe('npm:@aurelia/kernel@2.0.0-rc.2');
  expect(packages.find(row => row.specifier === 'unlisted')).toMatchObject({
    name: '@aurelia/template-compiler', runtimeFile: expect.stringMatching(/index\.mjs$/),
  });
}, 60_000);

test('an unresolved alias element keeps its own cause until the provider becomes available', async () => {
  const { workspaceRoot, put, file } = await keys();
  put('src/app.html', '<cargo-chip></cargo-chip>');
  put('src/view.d.ts', "declare module '*.html' { const text: string; export default text; }");
  put(file, `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import { card } from 'vendor';
    @customElement({ name: 'price-card', aliases: ['order-line', card], template: '' }) class Summary {}
    @customElement({ name: 'demo-app', template }) class App {}
    new Aurelia().register(StandardConfiguration, Summary).app({ host: document.body, component: App }).start();
  `);
  put('node_modules/vendor/package.json', {
    name: 'vendor', version: '1.0.0', type: 'module',
    exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' }, './source': './src/index.ts' },
  });
  put('node_modules/vendor/dist/index.d.ts', 'export declare const card: string;');
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  const filePath = path.join(workspaceRoot, 'src/app.html');
  const hover = () => runtime.templateHover({
    sourceFilePath: filePath, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    includeAuthoringTemplates: true, analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    cursor: { filePath, line: 0, character: 2, offset: 2 },
  });
  const first = await hover();
  expect(first.value.selectedDefinition).toBeNull();
  expect(runtime.workspace.store.readOpenSeams()).toContainEqual(expect.objectContaining({
    seamKindKey: 'resource.open-alias-expression', reasonKinds: ['external-module-value'],
  }));
  put('node_modules/vendor/src/index.ts', "export const card = 'cargo-chip';");
  expect(semanticRuntimeAnalysisReceiptFor(first)!.isCurrent()).toBe(false);
  expect((await hover()).value.selectedDefinition).toMatchObject({ name: 'price-card', matchedName: 'cargo-chip' });
  unlinkSync(path.join(workspaceRoot, 'node_modules/vendor/src/index.ts'));
  expect((await hover()).value.selectedDefinition).toBeNull();
}, 60_000);

test('incompatible alias and controller fields stay open instead of publishing an empty cause', async () => {
  const { file, put, runtime } = await keys();
  put(file, `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    @customElement({ name: 'demo-app', aliases: [123], template: '' }) class Demo {}
    class Maybe { static $au = { type: 'custom-attribute', name: 'maybe', isTemplateController: 123 }; }
    new Aurelia().register(StandardConfiguration, Maybe).app({ host: document.body, component: Demo }).start();
  `);
  await runtime.openApp();
  for (const seamKindKey of ['resource.open-alias-expression', 'resource.open-kind-expression']) {
    expect(runtime.workspace.store.readOpenSeams()).toContainEqual(expect.objectContaining({
      seamKindKey, reasonKinds: ['resource-definition-field-open'],
    }));
  }
}, 60_000);
