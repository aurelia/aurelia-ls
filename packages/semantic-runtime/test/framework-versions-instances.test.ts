import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { metadataInstall } from './framework-package-fixture.js';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { LetBindingInstruction } from '../src/template/instruction-ir.js';
import { TypeSystemProject } from '../src/type-system/project.js';
import { SemanticRuntimeInputReadScope } from '../src/kernel/project-input.js';

const html = '@aurelia/runtime-html';
const compiler = '@aurelia/template-compiler';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';
const vite = '@aurelia/vite-plugin';
const viteTypes = 'export default function make(options?: object): object[];';
const conventions = '@aurelia/plugin-conventions';
const router = '@aurelia/router';
const recognizer = '@aurelia/route-recognizer';
const runtimeTypes = [
  'export declare class Aurelia { register(...values: unknown[]): this; app(input: object): this; start(): void; }',
  'export declare const StandardConfiguration: unknown;',
  'export declare function customElement(options: object): (value: any) => void;',
].join('\n');

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-owners-'));
  roots.push(root);
  function put(file: string, value: string | object) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  }
  function install(base: string, name: string, version: string, types = 'export {};') {
    const dir = path.join(base, 'node_modules', name);
    put(path.join(dir, 'package.json'), { name, version, type: 'module', types: 'index.d.ts', main: 'index.js' });
    put(path.join(dir, 'index.d.ts'), types);
    put(path.join(dir, 'index.js'), 'throw Error("Never execute the resolved package");');
  }
  function conditional(name: string, version: string, types: string) {
    const base = 'node_modules/' + name;
    put(base + '/package.json', { name, version, exports: { '.': {
      import: { types: './esm/index.d.mts', default: './esm/index.mjs' },
      require: { types: './cjs/index.d.cts', default: './cjs/index.cjs' },
    } } });
    for (const [dir, mode] of [['esm', 'm'], ['cjs', 'c']]) {
      put(base + '/' + dir + '/index.d.' + mode + 'ts', types);
      put(base + '/' + dir + '/index.' + mode + 'js', 'throw Error("Never execute either entry");');
    }
    return { esm: base + '/esm', cjs: base + '/cjs' };
  }
  put('package.json', { name: 'review', type: 'module' });
  put('tsconfig.json', { compilerOptions: {
    target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', noLib: true, types: [],
  }, include: ['src'] });
  return { root, put, install, conditional };
}

test('a selected frozen compiler contradicts both older build targets even when it advertises RC.2', async () => {
  const { root, put, install } = fixture();
  install('.', html, rc2, runtimeTypes);
  const parent = path.join('node_modules', html);
  install(parent, compiler, rc2);
  put('src/main.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    @customElement({ name: 'my-app', template: '<p>Ready</p>' }) class App {}
    new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();`);
  const { packages } = JSON.parse(readFileSync(new URL('../../../scripts/framework-freeze.json', import.meta.url), 'utf8'));
  const targetFile = path.join(root, parent, 'node_modules', compiler, 'index.js');
  const actual = SemanticRuntimeInputReadScope.prototype.readFileContentDigest;
  vi.spyOn(SemanticRuntimeInputReadScope.prototype, 'readFileContentDigest').mockImplementation(function (
    this: SemanticRuntimeInputReadScope, file: string,
  ) {
    return path.resolve(file) === targetFile
      ? Buffer.from(packages[compiler].files['dist/esm/index.mjs'], 'hex').toString('base64url')
      : actual.call(this, file);
  });
  for (const target of ['rc2', 'post-rc2-preview'] as const) {
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    try {
      runtime.frameworkSupport.selectBuildCompilerTarget(target);
      const app = await runtime.openApp({ telemetry: { inquiryProfile: 'aot' } });
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      expect(batch.resources).toMatchObject([{ state: 'ineligible', value: null, reasons: [{
        reasonKind: 'compiler-target-unsupported', summary: expect.stringContaining('freeze-5ca34bb1f0'),
      }] }]);
    } finally { runtime.retireWorkspaceIncarnation(); }
  }
}, 60_000);

test('the admitted import selects its own compiler even if the same file also requires the same package', async () => {
  const { root, put, install, conditional } = fixture();
  const { esm, cjs } = conditional(html, rc2, runtimeTypes);
  install(esm, compiler, rc1);
  install(cjs, compiler, rc2);
  const primary = "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';";
  const secondary = "import helper = require('@aurelia/runtime-html'); export const decorator = helper.customElement;";
  function source(first: string, second: string) {
    put('src/main.ts', [
      first, second,
      "@customElement({ name: 'example', template: '<let order_id.bind=\"value\"></let>' })",
      "export class App { value = 'ok'; }",
      'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
    ].join('\n'));
  }
  source(primary, secondary);
  for (let index = 0; index < 12; ++index) {
    put('src/peer' + index + '.ts', "export { customElement } from '@aurelia/runtime-html';");
  }

  const reads = vi.spyOn(TypeSystemProject.prototype, 'readImplementationPackageEdge');
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  async function check(version: string, commonJs = false) {
    reads.mockClear();
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation', telemetry: { inquiryProfile: 'aot' }, includeCompilerOccurrencePrecedents: true,
    });
    const selection = app.emission.preTemplate.framework;
    const inputs = selection.packages.filter(row => row.name === html && row.importer === path.join(root, 'src/main.ts'));
    expect(inputs.map(row => [row.mode, row.role]).sort()).toEqual(commonJs ? [['require', 'compiler']] : [
      ['import', 'compiler'], ['require', 'other'],
    ]);
    expect(selection.packages.filter(row => row.name === compiler && row.role === 'compiler')).toMatchObject([
      { importer: commonJs ? path.join(root, cjs, 'index.cjs') : path.join(root, esm, 'index.mjs'), version },
    ]);
    const targets = app.emission.templates.resources.flatMap(resource =>
      resource.compilation.compiledTemplate.instructions.filter(i => i instanceof LetBindingInstruction).map(i => i.target));
    expect(targets).toEqual([version === rc1 ? 'orderId' : 'order_id']);
    const handoff = materializeSemanticAppTemplateCompilerHandoffs({ app }).resources[0]!;
    if (version === rc1) {
      expect(handoff.reasons).toMatchObject([{
        reasonKind: 'compiler-target-unsupported', summary: expect.stringContaining(compiler + '@' + rc1),
      }]);
    } else {
      expect(handoff.reasons).toEqual([]);
    }
    return semanticRuntimeAnalysisReceiptFor(app.summary())!;
  }
  try {
    const receipt = await check(rc1);
    // All 13 ESM sites and the CJS site keep their direct edges. Only downstream
    // resolution from an already-selected implementation may be shared.
    const probes = reads.mock.calls.filter(([, name]) => name === compiler);
    expect(probes.map(([importer]) => importer).sort()).toEqual([
      path.join(root, cjs, 'index.cjs'), path.join(root, esm, 'index.mjs'),
    ]);
    install(esm, compiler, rc2);
    expect(receipt.isCurrent()).toBe(false);
    await check(rc2);
    install(esm, compiler, rc1);
    await check(rc1);
    source(secondary, primary);
    await check(rc1);
    // NodeNext now selects the require condition for the admitted import itself.
    put('package.json', { name: 'review', type: 'commonjs' });
    await check(rc2, true);
    put('package.json', { name: 'review', type: 'module' });
    await check(rc1);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('router compatibility follows each registration, not a product of every importer and every root', async () => {
  const { root, put, install } = fixture();
  function branch(base: string, name: string) {
    install(base, html, rc2, runtimeTypes);
    install(base, router, rc2, 'export declare const RouterConfiguration: unknown; export declare function route(): void;');
    install(base, recognizer, rc2);
    put(base + '/main.ts', [
      "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
      "import { RouterConfiguration as Config } from '@aurelia/router';",
      "@customElement({ name: '" + name.toLowerCase() + "-app', template: '<au-viewport></au-viewport>' })",
      'class ' + name + ' {}',
      'new Aurelia().register(StandardConfiguration, Config).app({ component: ' + name + ', host: document.body });',
    ].join('\n'));
  }
  branch('src/a', 'Alpha');
  branch('src/b', 'Beta');
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  async function check() {
    const app = await runtime.openApp({ applicationEntrypointPolicy: 'aggregate-independent-graphs' });
    const { framework, routerOptions } = app.emission;
    return {
      selection: framework.rules.find(row => row.id === 'router.link'),
      summary: framework.summary,
      problems: routerOptions.readRouterOptions().map(row => row.registrationProblem),
      receipt: semanticRuntimeAnalysisReceiptFor(app.summary())!,
    };
  }
  try {
    const independent = await check();
    expect(independent.problems).toEqual([null, null]);
    expect(independent.selection?.state).toBe('disabled');
    expect(independent.summary).toContain('multiple physical');
    // Same version and same files, but now Beta's router sees a different
    // runtime-html from the one providing its compiler and services.
    const nested = 'src/b/node_modules/' + router;
    install(nested, html, rc2, runtimeTypes);
    expect(independent.receipt.isCurrent()).toBe(false);
    const split = await check();
    expect(split.problems.filter(Boolean)).toHaveLength(1);
    expect(split.selection).toMatchObject({
      state: 'unknown', explanation: expect.stringContaining('runtime-html'),
    });
    rmSync(path.join(root, nested, 'node_modules'), { recursive: true, force: true });
    expect(split.receipt.isCurrent()).toBe(false);
    expect((await check()).selection).toEqual(independent.selection);
    // A decorator-only import has no corresponding registration.
    put('src/b/main.ts', "import { route } from '@aurelia/router'; export const decorate = route;");
    const dormant = await check();
    expect(dormant.problems).toEqual([null]);
    expect(dormant.selection?.state).toBe('disabled');
    install('src/b', html, rc1, runtimeTypes);
    expect((await check()).selection).toEqual(dormant.selection);
    // Sharing a physical runtime is not enough to qualify a mixed release.
    install('src/a', html, rc1, runtimeTypes);
    const mixed = await check();
    expect(mixed.selection).toMatchObject({
      state: 'unknown', explanation: expect.stringContaining('mixed'),
    });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

function viteFixture() {
  const project = fixture();
  project.put('src/token.ts', 'export class Token { query() { return "$authId"; } }');
  project.put('src/token.html', '<p>Token</p>');
  return { ...project, ...project.conditional(vite, rc1, viteTypes) };
}

function expectPairing(app: SemanticApp, expected: 'disabled' | 'enabled' | 'unknown', source?: string) {
  const { framework, resources } = app.emission;
  expect(framework.rules.find(row => row.id === 'conventions-static-au')?.state, source).toBe(expected);
  expect(framework.observations.filter(row => row.rule === 'conventions-static-au').map(row => row.value))
    .toEqual(expected === 'unknown' ? [] : [expected === 'enabled' ? 'paired' : 'not-paired']);
  if (expected !== 'unknown') {
    const paired = resources.readDefinitions().some(definition =>
      definition.type === 'custom-element' && definition.name === 'token' && definition.template != null);
    expect(paired).toBe(expected === 'enabled');
  }
  return framework;
}

test('only the selected Vite factory and its own conventions dependency fund pairing', async () => {
  const { root, put, install, esm, cjs } = viteFixture();
  install(esm, conventions, rc1);
  install(cjs, conventions, rc2);
  install('src/other', vite, rc2, viteTypes);
  install('src/other', conventions, rc2);
  put('src/other/index.ts', 'import au from "@aurelia/vite-plugin"; export const unused = au;');
  put('vite.config.ts', [
    'import au from "@aurelia/vite-plugin";',
    'const spare = require("@aurelia/vite-plugin");',
    'export default () => ({ plugins: [au()] });',
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  async function check(expected: 'disabled' | 'unknown') {
    const app = await runtime.openApp({ projectKey: runtime.workspace.projects[0]!.projectKey });
    const selection = expectPairing(app, expected);
    expect(selection.packages.filter(row => row.name === vite && row.kind === 'value')).toHaveLength(3);
    return semanticRuntimeAnalysisReceiptFor(app.summary())!;
  }
  try {
    const first = await check('disabled');
    // The active ESM pair is now skewed. Neither other installation can lend its version.
    install(esm, conventions, rc2);
    expect(first.isCurrent()).toBe(false);
    await check('unknown');
    install(cjs, conventions, rc1);
    await check('unknown');
    install(esm, conventions, rc1);
    await check('disabled');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('build and serve may use different bindings of one Vite provider, not different entries of one release', async () => {
  const { root, put, install, esm, cjs } = viteFixture();
  install(esm, conventions, rc1);
  install(cjs, conventions, rc1);
  put('tools/helper.ts', 'import prod from "@aurelia/vite-plugin"; export { prod };');
  const command = 'export default ({command}) => ({plugins:[command === "build" ? prod() : dev()]});';
  const dev = 'import dev from "@aurelia/vite-plugin"; ';
  const aliases = 'import dev, {default as prod} from "@aurelia/vite-plugin"; ';
  const split = dev + 'const prod = require("@aurelia/vite-plugin").default; ';
  const helper = dev + 'import { prod } from "./tools/helper.js"; ';
  put('vite.config.ts', aliases + command);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  async function check(bindings: string, shared: boolean) {
    put('vite.config.ts', bindings + command);
    expectPairing(await runtime.openApp({ projectKey }), shared ? 'disabled' : 'unknown', bindings);
  }
  try {
    await check(aliases, true);
    await check(dev + 'import prod from "@aurelia/vite-plugin"; ', true);
    await check(dev + 'const prod = dev; ', true);
    await check(helper, true);
    install('tools', vite, rc1, viteTypes);
    install('tools', conventions, rc1);
    await check(helper, false);
    await check(split, false);
    install(cjs, conventions, rc2);
    await check(split, false);
    await check(aliases, true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('CommonJS convention pairing follows the admitted require, including member and inline calls', async () => {
  const { root, put, install, conditional, esm, cjs } = viteFixture();
  put('package.json', { name: 'review', type: 'commonjs' });
  install(esm, conventions, rc2);
  install(cjs, conventions, rc1);
  const load = 'require("@aurelia/vite-plugin")';
  const indirect = 'module.exports = { plugins: [au()] };';
  const inline = 'module.exports = { plugins: [' + load + '.default()] };';
  const dormant = 'const unused = ' + load + '; ';
  const config = 'vite.config.cjs';
  put(config, inline);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    for (const source of [
      inline,
      'const au = ' + load + '.default; ' + indirect,
      dormant + inline,
      'const { default: au } = ' + load + '; ' + indirect,
      'const plugin = ' + load + '; const au = plugin.default; ' + indirect,
      'const provider = "@aurelia/vite-plugin"; const au = require(provider).default; ' + indirect,
      'module.exports = ({command}) => ({plugins:[command === "build" ? ' + load + '.default() : ' + load + '.default()]});',
      'module.exports = () => ({ plugins: [' + load + '.default()] });',
    ]) {
      put(config, source);
      const framework = expectPairing(await runtime.openApp({ projectKey }), 'disabled', source);
      expect(framework.packages.filter(row => row.name === conventions)).toMatchObject([{
        importer: path.join(root, cjs, 'index.cjs'), version: rc1, mode: 'require',
      }]);
    }
    install(cjs, conventions, rc2);
    expectPairing(await runtime.openApp({ projectKey }), 'unknown');
    conditional(vite, rc2, viteTypes);
    expectPairing(await runtime.openApp({ projectKey }), 'enabled');
    put(config, dormant + 'module.exports = { plugins: [] };');
    expectPairing(await runtime.openApp({ projectKey }), 'unknown');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('pairing after a config-only change captures competitors on the current input generation', async () => {
  const { root, put, install, conditional, esm } = viteFixture();
  conditional(vite, rc2, viteTypes);
  install(esm, conventions, rc2);
  const preset = 'import au from "@aurelia/vite-plugin"; export default {plugins: [au()]};';
  put('vite.config.ts', preset);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  async function check(paired: boolean) {
    const app = await runtime.openApp({ projectKey });
    expect(app.emission.resources.readDefinitions().some(definition =>
      definition.type === 'custom-element' && definition.name === 'token' && definition.template != null)).toBe(paired);
    const receipt = semanticRuntimeAnalysisReceiptFor(app.summary())!;
    expect(receipt.isCurrent()).toBe(true);
    return receipt;
  }
  try {
    const first = await check(true);
    put('vite.config.ts', preset.replace('au()', 'au({ hmr: false })'));
    expect(first.isCurrent()).toBe(false);
    const changed = await check(true);
    put('src/token.haml', 'p other');
    expect(changed.isCurrent()).toBe(false);
    const displaced = await check(false);
    rmSync(path.join(root, 'src/token.haml'));
    expect(displaced.isCurrent()).toBe(false);
    await check(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
