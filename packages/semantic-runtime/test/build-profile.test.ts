import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationContext } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const roots: string[] = [];
const sessions: ManagedSemanticWorkspaceSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.dispose();
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});

const imports = [
  "import { defineConfig } from 'vite';",
  "import { aureliaAot as aot } from '@aurelia-ls/aot-vite';",
  "import { SemanticAotArtifactProvider as Provider } from '@aurelia-ls/aot';",
  "import jit from '@aurelia/vite-plugin';",
].join('\n') + '\n';
const preset = 'aot({provider:new Provider()})';
const config = (plugins: string) => imports + 'export default defineConfig({ plugins:' + plugins + ' });';

async function files(entries: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), 'ls-build-profile-'));
  roots.push(root);
  for (const [file, text] of Object.entries(entries)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  return root;
}

function workspace(workspaceRoot: string, projects = ['.'], overlay = new MutableProjectSourceOverlay()) {
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot,
    projects: projects.map(rootDir => ({ rootDir })),
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  sessions.push(session);
  return session;
}

function read({ runtime }: ManagedSemanticWorkspaceOperationContext, command: 'build' | 'serve' = 'build') {
  const projectKey = runtime.summary({ projectPage: { size: 2 } }).value.projects[0]!.projectKey;
  return runtime.buildProfile({ projectKey, command, inquiryProfile: 'lsp-cursor' }).value;
}

test('derives command-specific presets and exact option sites from one static tooling generation', async () => {
  const text = imports + 'export default defineConfig(({command}) => ({ plugins: command === "serve" ? [jit()] : [' +
    '...aot({provider:new Provider(), compilationMode:"hybrid", runtimeTemplates:["src/panel.html"],' +
    'runtimeConfiguration:"require-replaceable", conventions:{enableConventions:false} })] }));';
  const root = await files({ 'vite.config.ts': text });
  const session = workspace(root);
  const build = await session.run(context => read(context));
  expect(build).toMatchObject({
    projectRoot: root, command: 'build', status: 'aot', configPath: path.join(root, 'vite.config.ts'),
    providerModule: '@aurelia-ls/aot-vite', options: {
      compilationMode: 'hybrid', runtimeConfiguration: 'require-replaceable', compilerTarget: 'rc2',
      conventions: false, runtimeTemplates: ['src/panel.html'], runtimeTemplateCount: 1,
    },
    diagnostics: [{ code: 'AOT_HYBRID_CONFIGURATION', severity: 'error' }],
  });
  expect(text.slice(build.source!.start, build.source!.end)).toMatch(/^aot\(/);
  const source = build.diagnostics[0]!.source!;
  expect(text.slice(source.start, source.end)).toContain('runtimeConfiguration');
  expect(await session.run(context => read(context, 'serve'))).toMatchObject({
    status: 'jit', command: 'serve', options: { conventions: true }, diagnostics: [],
  });
  expect(await session.run(context => read(context))).toEqual(build);
}, 30_000);

test('tracks the exported list, not mere imports, dormant calls, lookalikes or uncertain plugin lists', async () => {
  const root = await files({ 'vite.config.mjs': config('[]') });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const check = (text: string) => {
    overlay.write(path.join(root, 'vite.config.mjs'), text);
    return session.run(context => read(context));
  };
  expect(await check(config('[]'))).toMatchObject({ status: 'inactive', diagnostics: [] });
  expect(await check(imports + preset + '; export default {plugins:[]};')).toMatchObject({
    status: 'inactive', diagnostics: [{ code: 'AURELIA_PROVIDER_INACTIVE' }],
  });
  expect(await check('const aureliaAot = () => ({name:"local"}); export default { plugins:[aureliaAot()] };'))
    .toMatchObject({ status: 'inactive' });
  expect(await check(config('[jit(),' + preset + ']'))).toMatchObject({
    status: 'conflict', diagnostics: [{ code: 'AOT_PROVIDER_CONFLICT' }],
  });
  expect(await check("import {makePlugins} from 'opaque'; export default {plugins: makePlugins()};"))
    .toMatchObject({ status: 'unknown' });
  expect(await check(config('aot({})'))).toMatchObject({
    status: 'aot', diagnostics: [{ code: 'AOT_PROVIDER_REQUIRED' }],
  });
  expect(await check(config('aot({provider:new Provider(), compilationMode:"compatible"})'))).toMatchObject({
    status: 'aot', options: { compilationMode: 'compatible' }, diagnostics: [],
  });
  expect(await check(config('jit({enableConventions:false})'))).toMatchObject({
    status: 'jit', options: { conventions: false }, diagnostics: [],
  });
}, 30_000);

test('rejects partial preset selections and malformed or abrupt configs; honors local import resolution', async () => {
  const root = await files({
    'vite.config.ts': config(preset),
    'fake.ts': 'export function aureliaAot() { return [{name:"local"}]; }',
    'tsconfig.json': '{"compilerOptions":{"moduleResolution":"Bundler","module":"ESNext"}}',
  });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  for (const text of [
    imports + 'export default {plugins:' + preset + ';',
    config(preset) + 'throw new Error("stop");',
    config('[' + preset + '[0]]'),
    imports + 'const [part]=' + preset + ';export default {plugins:[part]};',
    imports + 'export default {root:"../other", plugins:' + preset + '};',
    'import * as p from "@aurelia-ls/aot-vite";export default {plugins:p({})};',
  ]) {
    overlay.write(path.join(root, 'vite.config.ts'), text);
    expect((await session.run(context => read(context))).status, text).toBe('unknown');
  }
  overlay.write(path.join(root, 'vite.config.ts'), config(preset));
  expect((await session.run(context => read(context))).status).toBe('aot');
  overlay.write(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    module: 'ESNext', moduleResolution: 'Bundler', paths: { '@aurelia-ls/aot-vite': ['./fake.ts'] },
  } }));
  expect((await session.run(context => read(context))).status).toBe('inactive');
}, 30_000);

test('retains the importer and exact helper reads; an edit rejects an old receipt and a revert restores the answer', async () => {
  const helper = imports + 'export const active = ' + preset + ';';
  const root = await files({ 'vite.config.ts': "import {active} from './shared'; export default {plugins:[active]};",
    'shared.ts': helper });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const first = await session.runWithReceipt(context => read(context));
  try {
    expect(first.value).toMatchObject({
      status: 'aot', configPath: path.join(root, 'vite.config.ts'),
      providerImport: { filePath: path.join(root, 'shared.ts') }, source: { filePath: path.join(root, 'shared.ts') },
    });
    overlay.write(path.join(root, 'shared.ts'), imports + 'export const active = jit();');
    expect(await session.run(c => c.tryAbsorbReceipt(first.receipt))).toBe(false);
    expect(await session.run(context => read(context))).toMatchObject({ status: 'jit' });
    overlay.write(path.join(root, 'shared.ts'), helper);
    expect(await session.run(context => read(context))).toEqual(first.value);
  } finally { first.receipt.dispose(); }
}, 30_000);

test('diagnoses invalid option values, incompatible guarantees and duplicate normalized template paths', async () => {
  const root = await files({ 'vite.config.ts': config(preset) });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const options = async (text: string) => {
    const source = config('aot({provider:new Provider(),' + text + '})');
    overlay.write(path.join(root, 'vite.config.ts'), source);
    return (await session.run(context => read(context))).diagnostics.map(issue => [
      issue.code, issue.severity, source.slice(issue.source!.start, issue.source!.end),
    ]);
  };
  for (const setting of ['compilationMode:null', 'compilerTarget:"ga"', 'runtimeConfiguration:false']) {
    expect(await options(setting)).toEqual([['AOT_INVALID_OPTION', 'error', setting]]);
  }
  const hybrid = 'compilationMode:"hybrid",runtimeTemplates:';
  expect(await options(hybrid + '["src/a.html"],conventions:{defaultShadowOptions:{mode:"open"}}'))
    .toEqual([['AOT_HYBRID_SHADOW', 'error', 'defaultShadowOptions:{mode:"open"}']]);
  expect(await options(hybrid + '["src/a.html","./src/a.html"]'))
    .toEqual([['AOT_DUPLICATE_RUNTIME_TEMPLATE', 'error', '"./src/a.html"']]);
  expect(await options(hybrid + 'null')).toEqual([['AOT_HYBRID_TEMPLATES', 'error', 'runtimeTemplates:null']]);
  expect(await options(hybrid + '["../a.html"]')).toEqual([['AOT_HYBRID_TEMPLATES', 'error', 'runtimeTemplates:["../a.html"]']]);
  expect(await options(hybrid + '["src/a.html","./src/b.html"]')).toEqual([]);
}, 30_000);

test('command-independent ownership is common per-file reach, never union of the two plugin lists', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)) });
  const check = async (build: string, serve: string) => {
    overlay.write(path.join(workspaceRoot, 'vite.config.ts'), imports +
      'export default defineConfig(({command}) => ({ plugins: command === "build" ? ' + build + ' : ' + serve + ' }));');
    const app = await runtime.openApp();
    return app.emission.resources.definitionSelections.some(row =>
      'name' in row.definition && row.definition.name === 'my-app'
    );
  };
  try {
    const build = 'aot({provider:new Provider(),conventions:{include:"**/src/**/*.{ts,js,html}"}})';
    const exclude = 'exclude:"**/src/my-app.*"';
    expect(await check(build, '[jit()]')).toBe(true);
    expect(await check(build.replace('include:', exclude + ',include:'), '[jit()]')).toBe(false);
    expect(await check(build, '[jit({' + exclude + '})]')).toBe(false);
    expect(await check(build, '[]')).toBe(false);
    expect(await check(build, '[jit()]')).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('matches Vite default config order for each selected root, without executing top-level project code', async () => {
  const root = await files({
    'a/vite.config.ts': config('jit()'),
    'a/vite.config.js': "import {writeFileSync} from 'node:fs'; writeFileSync(new URL('./ran', import.meta.url), 'no');\n" + config(preset),
    'b/vite.config.cts': config('jit()'),
    'b/nested/vite.config.js': config(preset),
  });
  const session = workspace(root, ['a', 'b']);
  const rows = await session.run(({ runtime }) => runtime.summary({ projectPage: { size: 2 } }).value.projects.map(project =>
    runtime.buildProfile({ projectKey: project.projectKey }).value));
  expect(rows.find(row => row.projectRoot === path.join(root, 'a'))).toMatchObject({
    status: 'aot', configPath: path.join(root, 'a/vite.config.js'), diagnostics: [{ code: 'VITE_CONFIG_SHADOWED' }],
  });
  expect(rows.find(row => row.projectRoot === path.join(root, 'b'))).toMatchObject({
    status: 'jit', configPath: path.join(root, 'b/vite.config.cts'), diagnostics: [],
  });
  expect(existsSync(path.join(root, 'a/ran'))).toBe(false);
}, 30_000);

test('app overview uses the same profile and keeps build policy separate from app diagnostics', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(workspaceRoot, 'vite.config.ts'), config(preset));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)) });
  try {
    const app = await runtime.openApp();
    const overview = app.overview().value;
    expect(overview.buildProfile).toMatchObject({ status: 'aot', options: { compilationMode: 'strict' } });
    expect(overview.buildProfile).toEqual(runtime.buildProfile({ projectKey: app.project.projectKey }).value);
    expect(overview.displayText).toContain('static configuration, not execution');
    expect(app.isCurrent()).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);
