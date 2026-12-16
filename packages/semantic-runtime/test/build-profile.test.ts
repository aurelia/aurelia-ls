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

test('only an active AOT development server needs server.watch, at the effective option site', async () => {
  const root = await files({ 'vite.config.ts': config(preset) });
  const file = path.join(root, 'vite.config.ts');
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const watch = 'AOT_SERVE_WATCH_DISABLED';
  async function check(source: string, command: 'build' | 'serve' = 'serve') {
    overlay.write(file, imports + source);
    return session.run(context => read(context, command));
  }
  const serve = (server: string) => 'export default {plugins:[' + preset + '], server:' + server + '};';
  const disabled = serve('{watch:null}');
  expect(await check(disabled, 'build')).toMatchObject({ status: 'aot', diagnostics: [] });
  expect(await check(disabled)).toMatchObject({
    status: 'aot', diagnostics: [{ code: watch, severity: 'error', message: expect.stringContaining('server.watch') }],
  });
  for (const setting of ['{}', '{watch:undefined}', '{watch:{}}', '{hmr:false}', '{...{watch:null},watch:{}}']) {
    expect((await check(serve(setting))).diagnostics, setting).toEqual([]);
  }
  expect((await check('export default {plugins:[' + preset + '],build:{watch:null}};')).diagnostics).toEqual([]);
  expect((await check('const server = {}; server.watch=null; export default {server, plugins:[' + preset + ']};'))
    .diagnostics.map(d => d.code)).toEqual([watch]);
  const factory = 'export default defineConfig(({command}) => ({server:{watch:null},plugins:command === "serve" ? [jit()] : [' + preset + ']}));';
  expect(await check(factory)).toMatchObject({ status: 'jit', diagnostics: [] });
  expect(await check(factory, 'build')).toMatchObject({ status: 'aot', diagnostics: [] });
  expect((await check(preset + '; export default {server:{watch:null},plugins:[]};')).diagnostics.map(d => d.code))
    .toEqual(['AURELIA_PROVIDER_INACTIVE']);
  const open = await check(serve('{watch:process.env.WATCH ? {} : null}'));
  expect(open.diagnostics).toMatchObject([{ code: 'AOT_SERVE_WATCH_UNRESOLVED', severity: 'warning' }]);
  expect((await check(serve('{get watch(){ throw Error("not a static value") }}'))).diagnostics)
    .toMatchObject([{ code: 'AOT_SERVE_WATCH_UNRESOLVED', severity: 'warning' }]);
}, 30_000);

test('a saved helper alone can invalidate server watching and undo it without affecting a sibling', async () => {
  const source = imports + 'import {server} from "./settings"; export default {server,plugins:[' + preset + ']};';
  const enabled = 'export const server = {watch:{}};';
  const disabled = '/* 🛠️ */ const off = null; export const server = {watch: off};';
  const root = await files({
    'one/vite.config.ts': source, 'one/settings.ts': enabled,
    'two/vite.config.ts': source, 'two/settings.ts': enabled,
  });
  const session = workspace(root, ['one', 'two']);
  const inspect = (projectKey: string) => ({ runtime }: ManagedSemanticWorkspaceOperationContext) =>
    runtime.buildProfile({ projectKey, command: 'serve' }).value;
  const first = await session.runWithReceipt(inspect('one'));
  const helper = path.join(root, 'one/settings.ts');
  try {
    expect(first.value).toMatchObject({ status: 'aot', diagnostics: [] });
    await writeFile(helper, disabled);
    expect(await session.run(context => context.tryAbsorbReceipt(first.receipt))).toBe(false);
    const changed = await session.run(inspect('one'));
    expect(changed.diagnostics).toMatchObject([{ code: 'AOT_SERVE_WATCH_DISABLED', source: { filePath: helper } }]);
    const span = changed.diagnostics[0]!.source!;
    expect(disabled.slice(span.start, span.end)).toBe('watch: off');
    expect(await session.run(inspect('two'))).toMatchObject({ status: 'aot', diagnostics: [] });
    await writeFile(helper, enabled);
    expect(await session.run(inspect('one'))).toEqual(first.value);
  } finally { first.receipt.dispose(); }
}, 30_000);

test('separates build watch from development links and checks the client-only SSR guard', async () => {
  const root = await files({ 'vite.config.ts': config(preset) });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  async function codes(command: 'build' | 'serve', fields: string, options = '') {
    overlay.write(path.join(root, 'vite.config.ts'),
      imports + 'export default {plugins:aot({provider:new Provider(),' + options + '}),' + fields + '};');
    return (await session.run(context => read(context, command))).diagnostics.map(d => d.code);
  }
  const recipe = 'frameworkLinks:{protocol:1,graphFingerprint:"' + 'a'.repeat(64)
    + '",policy:"require-applied",mapPosture:"mapped",modules:[{role:"target",packageName:"aurelia",'
    + 'packageRelativePath:"dist/esm/index.mjs",resolvedId:' + JSON.stringify(path.join(root, 'entry.mjs'))
    + ',expectedSha256:"' + 'b'.repeat(64) + '"}]}';
  expect(await codes('serve', 'build:{watch:{}}', recipe)).toEqual(['AOT_SERVE_LINKS']);
  expect(await codes('build', 'build:{watch:{}}', recipe)).toEqual(['AOT_WATCH_LINKS']);
  expect(await codes('build', 'build:{watch:null}', recipe)).toEqual([]);
  for (const command of ['build', 'serve'] as const) {
    expect(await codes(command, 'build:{ssr:null}')).toEqual(['AOT_SSR_UNSUPPORTED']);
    expect(await codes(command, 'build:{ssr:false}')).toEqual([]);
  }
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

test('presets capture their own invocation inputs while a later server setting remains live', async () => {
  const text = imports + [
    'const conventions = {enableConventions:false};',
    'const options = {provider:new Provider(), compilationMode:"strict", conventions};',
    'const dev = aot(options);',
    'options.compilationMode = "hybrid";',
    'options.runtimeTemplates = ["src/queue.html"];',
    'conventions.enableConventions = true;',
    'const prod = aot(options);',
    'options.runtimeTemplates.push(2);',
    'options.provider = null;',
    'const server = {watch:{}};',
    'export default defineConfig(({command}) => ({plugins:command==="build" ? prod : dev, server}));',
    'server.watch = null;',
  ].join('\n');
  const session = workspace(await files({ 'vite.config.ts': text }));
  const build = await session.run(context => read(context));
  expect(build).toMatchObject({
    status: 'aot', diagnostics: [], options: {
      compilationMode: 'hybrid', runtimeTemplates: ['src/queue.html'], conventions: true,
    },
  });
  const serve = await session.run(context => read(context, 'serve'));
  expect(serve).toMatchObject({
    status: 'aot', diagnostics: [{ code: 'AOT_SERVE_WATCH_DISABLED' }],
    options: { compilationMode: 'strict', runtimeTemplates: [], conventions: false },
  });
  const at = serve.diagnostics[0]!.source!;
  expect(text.slice(at.start, at.end)).toContain('server.watch');
  expect(await session.run(context => read(context))).toEqual(build);
}, 30_000);

test('a late edit to a supplied object cannot retroactively repair a preset guard or enable JIT conventions', async () => {
  const root = await files({ 'vite.config.ts': config(preset) });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const inspect = (body: string) => {
    overlay.write(path.join(root, 'vite.config.ts'), imports + body + 'export default {plugins};');
    return session.run(context => read(context));
  };
  expect(await inspect('const receipt={fileName:false}; const plugins=aot({provider:new Provider(),receipt}); '
    + 'receipt.onReceipt=()=>{};')).toMatchObject({ diagnostics: [{ code: 'AOT_RECEIPT_CALLBACK_REQUIRED' }] });
  expect(await inspect('const options={provider:new Provider(),compilationMode:"hybrid"}; const plugins=aot(options); '
    + 'options.compilationMode="strict";')).toMatchObject({ diagnostics: [{ code: 'AOT_HYBRID_TEMPLATES' }] });
  expect(await inspect('const options={enableConventions:false}; const plugins=jit(options); options.enableConventions=true;'))
    .toMatchObject({ status: 'jit', options: { conventions: false } });
}, 30_000);

test('callback-only receipts require a callable handler, not receipt emission or a callback invocation', async () => {
  const root = await files({ 'vite.config.ts': config(preset) });
  const file = path.join(root, 'vite.config.ts');
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const inspect = async (receipt: string, command: 'build' | 'serve' = 'build') => {
    const text = config('aot({provider:new Provider(),receipt:{' + receipt + '}})');
    overlay.write(file, text);
    const result = await session.run(context => read(context, command));
    expect(result.status).toBe('aot');
    return result.diagnostics.map(({ code, severity, source }) => [code, severity, text.slice(source!.start, source!.end)]);
  };
  for (const command of ['build', 'serve'] as const) {
    expect(await inspect('fileName:false', command)).toEqual([['AOT_RECEIPT_CALLBACK_REQUIRED', 'error', 'fileName:false']]);
    expect(await inspect('fileName:false, onReceipt:null', command))
      .toEqual([['AOT_RECEIPT_CALLBACK_REQUIRED', 'error', 'onReceipt:null']]);
  }
  expect(await inspect('fileName:false, onReceipt:globalThis.report'))
    .toEqual([['AOT_RECEIPT_CALLBACK_UNRESOLVED', 'warning', 'onReceipt:globalThis.report']]);
  expect(await inspect('fileName:false, onReceipt:()=>{}')).toEqual([]);
  expect(await inspect('fileName:false, async onReceipt(receipt, decision) { throw Error("not called"); }')).toEqual([]);
  expect(await inspect('fileName:"report.json"')).toEqual([]);
  expect(await inspect('')).toEqual([]);
}, 30_000);

test('distinguishes known invalid preset inputs from unresolved runtime values', async () => {
  const root = await files({ 'vite.config.ts': config(preset) });
  const overlay = new MutableProjectSourceOverlay();
  const session = workspace(root, ['.'], overlay);
  const inspect = async (fields: string) => {
    const text = config('aot({' + fields + '})');
    overlay.write(path.join(root, 'vite.config.ts'), text);
    const result = await session.run(context => read(context));
    return result.diagnostics.map(({ code, severity, source }) => [code, severity, text.slice(source!.start, source!.end)]);
  };
  expect(await inspect('provider:{}')).toEqual([['AOT_PROVIDER_REQUIRED', 'error', 'provider:{}']]);
  expect(await inspect('provider:{openBuild:42}')).toEqual([['AOT_PROVIDER_REQUIRED', 'error', 'openBuild:42']]);
  expect(await inspect('provider:{openBuild:globalThis.build}')).toMatchObject([['AOT_PROVIDER_UNRESOLVED', 'warning', expect.any(String)]]);
  const provider = 'provider:new Provider(),';
  expect(await inspect(provider + 'runtimeTemplates:null')).toEqual([['AOT_RUNTIME_TEMPLATES_MODE', 'error', 'runtimeTemplates:null']]);
  expect(await inspect(provider + 'frameworkLinks:false')).toEqual([['AOT_INVALID_OPTION', 'error', 'frameworkLinks:false']]);
  expect(await inspect(provider + 'frameworkLinks:{protocol:2}')).toEqual([['AOT_INVALID_OPTION', 'error', 'protocol:2']]);
  expect(await inspect(provider + 'frameworkLinks:globalThis.recipe')).toEqual([['AOT_LINKS_UNRESOLVED', 'warning', 'frameworkLinks:globalThis.recipe']]);
  const hybrid = provider + 'compilationMode:"hybrid",runtimeTemplates:';
  expect(await inspect(hybrid + '["src/root.html",3]')).toEqual([['AOT_HYBRID_TEMPLATES', 'error', '3']]);
  expect(await inspect(hybrid + '[{}]')).toEqual([['AOT_HYBRID_TEMPLATES', 'error', '{}']]);
  for (const selectors of ['[, "src/app.html"]', '"src/app.html"']) {
    expect(await inspect(hybrid + selectors)).toEqual([['AOT_HYBRID_TEMPLATES', 'error', 'runtimeTemplates:' + selectors]]);
  }
  expect(await inspect(hybrid + '[globalThis.html]'))
    .toEqual([['AOT_RUNTIME_TEMPLATES_UNRESOLVED', 'warning', 'runtimeTemplates:[globalThis.html]']]);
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
    // Editor reach uses the include filter captured by the factory.
    for (const [first, later, paired] of [['**/src/**', '**/other/**', true], ['**/other/**', '**/src/**', false]] as const) {
      overlay.write(path.join(workspaceRoot, 'vite.config.ts'), imports
        + 'const include = ["' + first + '"]; const plugins = jit({include}); '
        + 'include[0] = "' + later + '"; export default {plugins};');
      const app = await runtime.openApp();
      expect(app.emission.resources.definitionSelections.some(row =>
        'name' in row.definition && row.definition.name === 'my-app')).toBe(paired);
    }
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
