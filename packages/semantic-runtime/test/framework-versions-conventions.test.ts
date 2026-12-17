import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import { MetadataFrameworkHost } from './framework-package-fixture.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { HydrateAttributeInstruction } from '../src/template/instruction-ir.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const rc0 = '2.0.0-rc.0';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';
const master = 'master-af62886741';
const vite = 'node_modules/@aurelia/vite-plugin';
const plugin = 'node_modules/@aurelia/plugin-conventions';
const fixtureRoots: string[] = [];

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { force: true, recursive: true });
});

// Keep the app and root plugin-conventions request fixed. Only the Vite plugin
// and its private conventions dependency implement the preprocessing decision.
async function fixture(version = rc2, profile: 'installed' | typeof master = 'installed') {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'ls-versioned-conventions-'));
  fixtureRoots.push(workspaceRoot);
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const manifest = (location: string, version: string) => {
    const provider = location === vite;
    put(location + '/package.json', {
      name: provider ? '@aurelia/vite-plugin' : '@aurelia/plugin-conventions', version,
      main: 'index.js', types: 'index.d.ts',
      dependencies: provider ? { '@aurelia/plugin-conventions': version } : {},
    });
  };
  for (const location of [plugin, vite, vite + '/' + plugin]) {
    manifest(location, location === plugin ? rc2 : version);
    put(location + '/index.js', 'throw new Error("The project must never execute packages");');
    put(location + '/index.d.ts', 'export default function au(options?: object): object[];');
  }
  put('package.json', { name: 'sample', type: 'module', devDependencies: { '@aurelia/vite-plugin': '^' + rc0 } });
  put('aurelia.project.json', { version: 2, frameworkProfile: profile });
  put('tsconfig.json', { compilerOptions: { noLib: true, types: [], module: 'ESNext', moduleResolution: 'Bundler' } });
  put('vite.config.ts', 'import { make } from "./config"; export default { plugins: [make()] };');
  put('config.ts', 'import au from "@aurelia/vite-plugin"; export const make = au;');
  put('src/main.ts', 'import Aurelia from "aurelia"; import { MyApp } from "./my-app"; Aurelia.app(MyApp).start();');
  put('src/my-app.ts', [
    'import { customAttribute } from "aurelia";',
    'export class MyApp {}',
    'class StampCustomAttribute {}',
    'export class DirectCustomAttribute {}',
    'class ColoredCustomAttribute {}',
    'export { ColoredCustomAttribute as Color };',
    'class OtherCustomAttribute {}',
    'export default OtherCustomAttribute;',
    '@customAttribute("pure") class Pure {}',
    'class Own { static $au = { type: "custom-attribute", name: "own" }; }',
    'class WaxCustomAttribute { static $au = { type: "custom-attribute", name: "seal" }; }',
  ].join('\n'));
  put('src/my-app.html', '<p stamp direct colored other pure own wax seal></p>');
  // Paired and unchanged controls from preprocess-resource.spec.ts (#2450, #2455).
  for (const [file, text] of Object.entries({
    token: 'export class Token { query() { return "$authId"; } }',
    instance: 'export class Instance { $au = "instance"; }',
    leading: '/* $auth */ export class Leading {}',
    named: 'import { customElement } from "aurelia"; @customElement("named") export class Named { text = "$auth"; }',
    real: 'export class Real { static $au = { type: "custom-element", name: "real" }; }',
    private: 'class Private {}',
    separate: 'class Separate {} export { Separate };',
    assigned: 'class Assigned {} export default Assigned;',
  })) {
    put('src/' + file + '.ts', text);
    put('src/' + file + '.html', '<span>' + file + '</span>');
  }
  put('src/assigned-view.html', '<span>override</span>');
  put('src/unpaired.ts', 'class Unpaired {}');
  put('src/unpaired-view.html', '<span>standalone</span>');
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new MetadataFrameworkHost(overlay)),
  });
  return {
    runtime,
    changeConfig: (text: string) => overlay.write(path.join(workspaceRoot, 'vite.config.ts'),
      'import au from "@aurelia/vite-plugin"; ' + text),
    changeVersion: (version: string, nested = version) => {
      manifest(vite, version);
      manifest(vite + '/' + plugin, nested);
    },
  };
}

function observations(app: SemanticApp) {
  return app.emission.framework.observations.filter(row => row.rule.startsWith('conventions-')).map(row => {
    const text = readFileSync(row.filePath, 'utf8');
    return [row.rule, text.slice(row.start, row.end), row.value, row.state];
  });
}

function pairedTemplates(app: SemanticApp) {
  return app.emission.resources.readDefinitions().flatMap(definition =>
    definition.type === 'custom-element' && definition.template?.moduleRole === 'definition-module' ? [definition.name] : []
  ).sort();
}

test('the installed Vite importer and its private conventions package select static $au pairing without source edits', async () => {
  const { runtime, changeVersion } = await fixture(rc0);
  try {
    for (const version of [rc0, rc1, rc2, rc1]) {
      if (version !== rc0) changeVersion(version);
      const app = await runtime.openApp();
      const tooling = app.emission.framework.packages.filter(edge => edge.role === 'tooling');
      const provider = tooling.find(edge => edge.name === '@aurelia/vite-plugin')!;
      expect(path.basename(provider.importer)).toBe('config.ts');
      expect(tooling.find(edge => edge.name === '@aurelia/plugin-conventions'))
        .toMatchObject({ importer: provider.runtimeFile, version, status: 'resolved' });
      const paired = version === rc2;
      const expected = ['assigned', 'my-app', 'private', 'real', 'separate'];
      if (paired) expected.push('instance', 'leading', 'named', 'token');
      expect(pairedTemplates(app), version).toEqual(expected.sort());
      const rows = observations(app).filter(([id]) => id === 'conventions-static-au');
      expect(rows.sort()).toEqual(['Instance', 'Leading', 'Named', 'Token'].map(name =>
        ['conventions-static-au', name, paired ? 'paired' : 'not-paired', 'known']));
    }
    changeVersion(rc2, rc1);
    const mixed = await runtime.openApp();
    expect(observations(mixed)).toEqual([]);
    expect(mixed.emission.framework.rules.filter(rule => rule.id.startsWith('conventions-'))
      .map(rule => rule.state)).toEqual(['unknown', 'unknown']);
    const report = runtime.frameworkReport({ projectKey: mixed.emission.project.projectKey, compareTo: master }).value;
    expect(report.proposed?.observations.some(row => row.rule === 'conventions-export')).toBe(true);
    expect(report.changes.filter(row => row.rule.startsWith('conventions-'))).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test.each(['installed', master] as const)('private peers, explicit metadata and local export forms under %s', async profile => {
  const { runtime } = await fixture(rc2, profile);
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const attributes = app.emission.templates.resources.flatMap(resource =>
      resource.compilation.compiledTemplate.instructions.flatMap(instruction =>
        instruction instanceof HydrateAttributeInstruction ? [instruction.resourceName] : []));
    const preview = profile === master;
    expect(attributes).toEqual(preview ? ['direct', 'colored', 'other'] : ['stamp', 'direct', 'colored', 'other', 'pure', 'wax']);
    const definitions = app.emission.resources.readDefinitions().flatMap(row => 'name' in row ? [row.name] : []);
    expect(definitions).toEqual(expect.arrayContaining(['pure', 'own', 'real', 'assigned', 'separate']));
    expect(definitions).not.toContain('unpaired');
    expect(app.emission.resources.readDefinitions().find(row => 'name' in row && row.name === 'assigned'))
      .toMatchObject({ template: { markup: expect.stringContaining('override') } });
    expect(definitions.includes('private')).toBe(!preview);
    expect(definitions.includes('stamp')).toBe(!preview);
    expect(definitions.includes('seal')).toBe(preview);
    expect(definitions.includes('wax')).toBe(!preview);
    const rows = observations(app).filter(([id]) => id === 'conventions-export');
    expect(rows.sort()).toEqual([
      ['conventions-export', 'Private', preview ? 'missing-export' : 'private-accepted', 'known'],
      ['conventions-export', 'Pure', preview ? 'skipped' : 'included', 'known'],
      ['conventions-export', 'StampCustomAttribute', preview ? 'skipped' : 'included', 'known'],
      ['conventions-export', 'WaxCustomAttribute', preview ? 'skipped' : 'included', 'known'],
    ]);
    const report = runtime.frameworkReport({
      projectKey: app.emission.project.projectKey, compareTo: preview ? 'installed' : master,
    }).value;
    expect(report.active.packages).toEqual(report.proposed?.packages);
    expect(report.unchanged.filter(change => change.rule === 'conventions-static-au')).toHaveLength(4);
    expect(report.changes.filter(change => change.rule === 'conventions-export')).toHaveLength(4);
    const stamp = report.changes.find(change => change.before?.includes('StampCustomAttribute'));
    expect(stamp?.kind).toBe('changed');
    expect(stamp?.before).toContain(preview ? 'skips private' : 'adds private');
    expect(stamp?.after).toContain(preview ? 'adds private' : 'skips private');
    expect(observations(app).filter(([id]) => id === 'conventions-export').sort()).toEqual(rows);
  } finally { runtime.retireWorkspaceIncarnation(); }
});

test('an explicit preview cannot establish a Vite transform outside the selected root, command or source filters', async () => {
  const { runtime, changeConfig } = await fixture(rc2, master);
  try {
    for (const config of [
      'export default { plugins:[au({enableConventions:false})] };',
      'export default { plugins:[au({exclude:"**/src/**"})] };',
      'export default ({command}) => ({plugins: command === "build" ? [au()] : []});',
      'au(); export default { plugins:[] };',
      'export default { root:"../outside", plugins:[au()] };',
      'export default { plugins:[au(),au()] };',
      'declare const plugins: object[]; export default { plugins:[au(),...plugins] };',
    ]) {
      changeConfig(config);
      expect(observations(await runtime.openApp()), config).toEqual([]);
    }
    for (const flag of ['g', 'y']) {
      changeConfig(`export default { plugins: [au({ include: /.+\\.ts$/${flag} })] };`);
      const app = await runtime.openApp();
      expect(observations(app)).toEqual([]);
      expect(runtime.buildProfile({ projectKey: app.emission.project.projectKey }).value.options?.conventions).toBeNull();
    }
    changeConfig('export default { plugins:[au({include:"**/src/my-app.*"})] };');
    expect(observations(await runtime.openApp()).map(row => row[1])).toEqual(['StampCustomAttribute', 'Pure', 'WaxCustomAttribute']);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
