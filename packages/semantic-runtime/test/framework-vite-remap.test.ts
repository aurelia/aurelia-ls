import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { frameworkInstallation } from '../src/framework/installation.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MetadataFrameworkHost } from './framework-package-fixture.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { copiedRouterReviewApp, declarations, links } from './support/router-review-app.js';

const compiler = '@aurelia/template-compiler';
const release = '2.0.0-rc.2';
const intro = "import { defineConfig } from 'vite';\nimport au from '@aurelia/vite-plugin';\n";
const html = '@aurelia/runtime-html';

async function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'ls-vite-alias-'));
  const overlay = new MutableProjectSourceOverlay();
  function write(name: string, value: string | object) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  write('package.json', { name: 'desk', type: 'module', dependencies: { [html]: release } });
  write('tsconfig.json', { compilerOptions: { types: [], module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'] });
  for (const name of [html, compiler, '@aurelia/kernel', '@aurelia/vite-plugin']) {
    const prefix = 'node_modules/' + name;
    write(prefix + '/package.json', { name, version: release, type: 'module', main: 'index.js', types: 'index.d.ts' });
    write(prefix + '/index.js', 'throw Error("Do not execute the installation")');
    write(prefix + '/index.d.ts', name === html ? [
      'export declare class Aurelia { register(...args: unknown[]): this; app(args: object): this; start(): this; }',
      'export declare const StandardConfiguration: object;',
      'export declare function customElement(x: object): (...args: unknown[]) => void;',
    ].join('\n') : 'export interface Options {}');
  }
  write('src/main.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import type { Options } from '@aurelia/template-compiler';",
    "@customElement({ name: 'parcel-desk', template: '<let customer_code.bind=\"value\"></let>' })",
    'class Desk { value = "Hello"; }',
    'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();',
  ].join('\n'));
  const config = path.join(root, 'vite.config.ts');
  write('vite.config.ts', intro + 'export default defineConfig({ plugins:[au()] });');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new MetadataFrameworkHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  return {
    root, runtime, overlay, config, projectKey, write,
    build: (command: 'build' | 'serve') => runtime.buildProfile({ projectKey, command }).value,
    edges: () => runtime.frameworkReport({ projectKey }).value.active.packages,
    close() {
      runtime.retireWorkspaceIncarnation();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('dedupe changes only commands whose root lookup selects another owner', async () => {
  const app = await fixture();
  try {
    const text = `export default ({command}) => ({resolve:{dedupe:command==='serve'?['${html}']:['unrelated']}});`;
    app.overlay.write(app.config, text);
    expect(app.edges().filter(row => row.viteRemap)).toEqual([]);
    for (const file of ['index.d.ts', 'index.js', 'package.json']) {
      const relative = 'node_modules/' + html + '/' + file;
      app.write('src/' + relative, readFileSync(path.join(app.root, relative), 'utf8'));
    }
    const read = () => app.runtime.frameworkReport({ projectKey: app.projectKey }).value.active;
    const selected = read();
    expect(selected.packages.filter(row => row.viteRemap)).toMatchObject([{ name: html, viteRemap: 'serve' }]);
    expect(selected.rules.find(rule => rule.id === 'let-underscores')).toMatchObject({ state: 'unknown' });
    expect(selected.observations.find(row => row.rule === 'let-underscores')).toMatchObject({ state: 'unknown' });
    app.overlay.write(app.config, text.replace(html, html + '-extra'));
    expect(read().rules.find(rule => rule.id === 'let-underscores')?.state).toBe('enabled');
    app.overlay.write(app.config, text.replace("command==='serve'", "command==='build'"));
    expect(app.edges().filter(row => row.viteRemap)).toMatchObject([{ name: html, viteRemap: 'build' }]);
  } finally { app.close(); }
}, 90_000);

test('the actual command and alias site survive from the exported preset to the implementing import', async () => {
  const app = await fixture();
  try {
    const { config, overlay, runtime, projectKey } = app;
    const site = "'@aurelia/template-compiler': 'private-replacement'";
    const text = intro + 'export default defineConfig(({command}) => ({ plugins:[au({useDev:false})], '
      + 'resolve: { alias: command === "build" ? { ' + site + ' } : {} } }));';
    const spelling = () => runtime.frameworkReport({ projectKey }).value.active.rules.find(rule => rule.id === 'let-underscores');
    expect(spelling()?.state).toBe('enabled');
    expect(app.edges().filter(row => row.viteRemap)).toEqual([]);
    overlay.write(config, text);
    const build = app.build('build');
    expect(build.status).toBe('jit');
    expect(build.diagnostics).toMatchObject([{ code: 'AURELIA_RESOLUTION_REVIEW', severity: 'warning',
      source: { filePath: config, start: text.indexOf(site), end: text.indexOf(site) + site.length } }]);
    expect(JSON.stringify(build)).not.toContain('private-replacement');
    expect(build.diagnostics[0]?.message).toContain(compiler);
    expect(app.build('serve').diagnostics).toEqual([]);

    const opened = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const framework = opened.emission.appWorld.framework!;
    const marked = framework.project.packages.filter(edge => edge.viteRemap);
    expect(marked).toMatchObject([{ specifier: compiler, role: 'compiler', kind: 'dependency',
      viteRemap: 'build', status: 'resolved', version: release }]);
    expect(framework.project.packages.some(edge => edge.specifier === compiler && edge.kind === 'type')).toBe(true);
    expect(framework.packagesByRoot.size).toBe(1);
    expect([...framework.packagesByRoot.values()][0]!.find(edge => edge.viteRemap)).toBe(marked[0]);
    expect([...framework.roots.values()][0]!.find(rule => rule.id === 'let-underscores')?.state).toBe('unknown');
    const review = runtime.frameworkReport({ projectKey, compareTo: release });
    expect(frameworkInstallation(review.value.active).remapped).toEqual([compiler]);
    expect(spelling()).toMatchObject({ state: 'unknown', explanation: expect.stringContaining(compiler) });
    expect(review.value.active.observations).toContainEqual(expect.objectContaining({ rule: 'let-underscores', state: 'unknown' }));
    expect(review.value.proposed!.rules.find(rule => rule.id === 'let-underscores')).toMatchObject({ basis: 'explicit', state: 'enabled' });
    expect(app.edges().filter(edge => edge.viteRemap)).toMatchObject([{ specifier: compiler, viteRemap: 'build' }]);

    overlay.write(config, text.replace('=== "build"', '=== "serve"'));
    expect(app.edges().filter(edge => edge.viteRemap)).toMatchObject([{ specifier: compiler, viteRemap: 'serve' }]);
    expect(app.build('build').diagnostics).toEqual([]);
    expect(app.build('serve').diagnostics[0]?.code).toBe('AURELIA_RESOLUTION_REVIEW');
    overlay.write(config, intro + 'export default defineConfig({ plugins:[au()] });');
    expect(app.edges().filter(row => row.viteRemap)).toEqual([]);
    expect(spelling()?.state).toBe('enabled');
    expect(app.build('serve').diagnostics).toEqual([]);
  } finally { app.close(); }
}, 60_000);

test('Vite aliases respect ordered matching, package boundaries and the selected root, without a preset', async () => {
  const app = await fixture();
  try {
    const set = (alias: string, root = '.') => app.write('vite.config.ts',
      "const unused = { '@aurelia/runtime-html': 'elsewhere' };\n"
      + 'export default { root: ' + JSON.stringify(root) + ', resolve: { alias: ' + alias + ' } };');
    const replacements = () => app.edges().filter(row => row.viteRemap);
    const first = "{ find: '@aurelia/runtime-html', replacement: '@aurelia/runtime-html' }";
    const second = "{ find: '@aurelia', replacement: '/opt/vendor' }";
    set('[' + first + ', ' + second + ']');
    const rows = replacements();
    expect(rows.some(edge => edge.specifier === compiler && edge.viteRemap === 'both')).toBe(true);
    expect(rows.some(edge => edge.specifier === html || edge.role === 'tooling' || edge.kind === 'type')).toBe(false);
    expect(app.build('build')).toMatchObject({ status: 'inactive', diagnostics: [{ code: 'AURELIA_RESOLUTION_REVIEW' }] });
    set('[' + second + ', ' + first + ']');
    expect(replacements().some(edge => edge.specifier === html)).toBe(true);

    set(String.raw`[{find:/^@aurelia\/template-compiler$/, replacement:'other'}]`);
    expect(replacements()).toMatchObject([{ specifier: compiler, viteRemap: 'both' }]);
    // The RC.1 compatibility compiler here can shadow customerCode even
    // with an unaltered default RC.2 implementation. The first finder
    // deliberately looks like a prefix but stops at a package boundary.
    const boundary = String.raw`[
      {find:/^@aurelia\/template(?=\/|$)/, replacement:'unrelated'},
      {find:/^@aurelia\/template-compiler(?=\/|$)/, replacement:'parcel-compat-compiler'}
    ]`;
    set(boundary);
    expect(replacements()).toMatchObject([{ specifier: compiler, viteRemap: 'both' }]);
    const warning = app.build('build').diagnostics;
    expect(warning).toMatchObject([{ code: 'AURELIA_RESOLUTION_REVIEW' }]);
    const { start, end } = warning[0]!.source!;
    expect(readFileSync(app.config, 'utf8').slice(start, end)).toContain('parcel-compat-compiler');
    const report = app.runtime.frameworkReport({ projectKey: app.projectKey });
    expect(report.value.active.observations).toContainEqual(expect.objectContaining({ rule: 'let-underscores', state: 'unknown' }));
    set("{ '@aurelia/template': 'not-the-compiler', '@aurelia-ls/foo':'not-a-runtime-import' }");
    expect(replacements()).toEqual([]);
    expect(app.build('build').diagnostics).toEqual([]);
    set("{ '@aurelia/template-compiler': 'other' }", 'elsewhere');
    expect(replacements()).toEqual([]);
    expect(app.build('build').diagnostics).toEqual([]);
  } finally { app.close(); }
}, 60_000);

test('unsupported alternatives flag only anchored candidate families, without promoting them to matches', async () => {
  const app = await fixture();
  try {
    for (const pattern of [
      '^(?:@aurelia/template-compiler|other)$',
      '^other$|^@aurelia/template-compiler$',
      '^@aurelia/(template-compiler|unrelated)$',
    ]) {
      app.write('vite.config.ts', "export default {resolve:{alias:[{find: /" + pattern.replaceAll('/', '\\/')
        + "/, replacement: 'elsewhere'}]}};");
      const edges = app.edges();
      expect(edges.filter(edge => edge.viteRemap)).toEqual([]);
      expect(edges.filter(edge => edge.viteAliasRisk)).toMatchObject([
        { specifier: compiler, kind: 'dependency', viteAliasRisk: 'both' },
      ]);
      expect(app.build('build').diagnostics.map(d => d.code)).toEqual(['VITE_ALIASES_UNRESOLVED']);
    }
  } finally { app.close(); }
}, 60_000);

test('only reachable aliases count; keep conditional evidence separate from unknown patterns and replacements', async () => {
  const app = await fixture();
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: app.root, projects: [{ rootDir: '.' }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new MetadataFrameworkHost()),
  });
  const read = () => session.run(({ runtime }) => {
    const projectKey = runtime.summary({ projectPage: { size: 2 } }).value.projects[0]!.projectKey;
    return {
      build: runtime.buildProfile({ projectKey }).value,
      changed: runtime.frameworkReport({ projectKey }).value.active.packages.filter(edge => edge.viteRemap),
    };
  });
  try {
    const entry = "'@aurelia/template-compiler': selectModule()";
    app.write('resolver.ts', 'export const aliases = { ' + entry + ' };');
    app.write('vite.config.ts', "import {aliases} from './resolver'; export default { resolve: { alias: aliases } };");
    const first = await read();
    expect(first.changed).toMatchObject([{ specifier: compiler, viteRemap: 'both' }]);
    expect(first.build.diagnostics[0]).toMatchObject({
      code: 'AURELIA_RESOLUTION_REVIEW', source: { filePath: path.join(app.root, 'resolver.ts') },
    });
    app.write('vite.config.js', 'export default {};');
    const second = await read();
    expect(second.build.diagnostics.map(d => d.code)).toEqual(['VITE_CONFIG_SHADOWED']);
    expect(second.changed).toEqual([]);
    app.write('vite.config.js', "export default {resolve:{alias:[{find:getPattern(),replacement:'elsewhere'}]}};");
    const last = await read();
    expect(last.changed).toEqual([]);
    expect(last.build.diagnostics.map(d => d.code)).toContain('VITE_ALIASES_UNRESOLVED');
  } finally { await session.dispose(); app.close(); }
}, 60_000);

test('unsupported anchored alias tails narrow edit authority without claiming a matched remap', async () => {
  const app = copiedRouterReviewApp();
  const projectKey = 'travel';
  const script = declarations.replace('class App {}', "class App { customerCode = 'Aster'; name = 'Basil'; }");
  app.save('app.ts', script);
  app.save('app.html', '<let customer_code.bind="name"></let><p>${customerCode}</p>' + links);
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey }] });
  const read = async (target: string) => {
    // This tail is outside the static matcher. An opaque, unanchored
    // finder is also present and must not veto unrelated edits.
    const find = target.replace('/', '\\/');
    app.save('vite.config.ts', 'export default ({command}) => ({resolve:{alias: command === "serve" ? ['
      + "{ find: /^" + find + "(?!-demo)/, replacement: 'elsewhere' },"
      + "{ find: /[0-9]+/, replacement: 'opaque' }] : []}})");
    return session.run(async ({ runtime }) => {
      const active = runtime.frameworkReport({ projectKey }).value.active;
      const { rules, packages } = active;
      const query = { projectKey, target: LATEST_ROUTER_MIGRATION_TARGET };
      const { revision, rows } = runtime.routerMigration(query).value;
      const row = rows.find(row => row.text === 'load="reports"')!;
      expect(row.status).toBe('changed');
      const route = runtime.routerMigrationEdit({ ...query, revision, siteId: row.siteId }).value;
      const prefix = script.slice(0, script.indexOf('customerCode') + 1).split('\n');
      const rename = await runtime.answerAppQuery({
        kind: 'template-rename-from-typescript', projectKey, newName: 'backupLabel',
        cursor: { filePath: path.join(app.root, 'app.ts'), line: prefix.length - 1, character: prefix.at(-1)!.length },
      });
      expect(frameworkInstallation(active).remapped).toEqual([]);
      return {
        risk: packages.filter(p => p.viteAliasRisk).map(p => [p.specifier, p.viteAliasRisk]),
        rule: rules.find(r => r.id === 'let-underscores'), rename: rename.value, route,
      };
    });
  };
  try {
    const compilerRisk = await read(compiler);
    expect(compilerRisk.risk).toEqual([[compiler, 'serve']]);
    expect(compilerRisk.rule).toMatchObject({ state: 'enabled', unverifiedTarget: true, explanation: expect.stringContaining(compiler) });
    expect(compilerRisk.rename).toMatchObject({ status: 'not-available', editBlocker: 'let-target-unverified', edits: [] });
    expect(compilerRisk.route.status).toBe('proposed');
    for (const owner of ['@aurelia/router', '@aurelia/route-recognizer']) {
      const routerRisk = await read(owner);
      expect(routerRisk.risk).toContainEqual([owner, 'serve']);
      expect(routerRisk.rule).not.toHaveProperty('unverifiedTarget');
      expect(routerRisk.rename).toMatchObject({ status: 'available' });
      expect(routerRisk.route).toMatchObject({ status: 'refused', edit: null, reason: expect.stringContaining(owner) });
    }
    const other = await read('@other/router');
    expect(other.risk).toEqual([]);
    expect(other.rename).toMatchObject({ status: 'available' });
    expect(other.route.status).toBe('proposed');
  } finally { await session.dispose(); app.dispose(); }
}, 90_000);
