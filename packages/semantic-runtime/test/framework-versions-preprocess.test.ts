import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MetadataFrameworkHost } from './framework-package-fixture.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const rc2 = '2.0.0-rc.2';
const provider = '@aurelia/plugin-conventions';
const hostRule = 'conventions-file-host';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'ls-preprocess-'));
  roots.push(workspaceRoot);
  const overlay = new MutableProjectSourceOverlay();
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'preprocess-tools', private: true, type: 'module' });
  put('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] }, include: ['src'] });
  const plugin = 'node_modules/' + provider;
  const vite = 'node_modules/@aurelia/vite-plugin';
  function install(location: string, name: string) {
    put(location + '/package.json', { name, version: rc2, main: 'index.js', types: 'dist/types/index.d.ts' });
    put(location + '/index.js', 'throw Error("The project must never execute packages");');
  }
  install(plugin, provider);
  install(vite, '@aurelia/vite-plugin');
  install(vite + '/' + plugin, provider);
  put(vite + '/' + plugin + '/dist/types/index.d.ts', 'export interface Options {}');
  put(vite + '/dist/types/index.d.ts', 'export default function au(options?: object): object[];');
  const activate = (config: string) => 'import au from "@aurelia/vite-plugin"; export default { plugins: [au()], ' + config + ' };';
  put('vite.config.ts', activate(''));
  const api = plugin + '/dist/types/';
  put(api + 'index.d.ts', `
    export * from './preprocess';
    export * from './preprocess-resource';
    export * from './preprocess-html-template';
    export * from './options';`);
  put(api + 'preprocess.d.ts',
    'export declare function preprocess(unit: object, options: object, exists?: Function, read?: Function): unknown;');
  put(api + 'preprocess-resource.d.ts',
    'export declare function preprocessResource(unit: object, options: object): unknown;');
  put(api + 'preprocess-html-template.d.ts',
    'export declare function preprocessHtmlTemplate(unit: object, options: object, paired?: boolean, exists?: Function): unknown;');
  put(api + 'options.d.ts', 'export declare function preprocessOptions(options: object): object;');
  const open = () => createSemanticRuntime({
    workspaceRoot, projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new MetadataFrameworkHost(overlay)),
  });
  return { put, open, overlay, workspaceRoot, api, activate };
}

test('direct preprocessing spends its import and call signature, independently of the active Vite factory', async () => {
  const { put, open, overlay, workspaceRoot, api, activate } = fixture();
  const source = `
    import { preprocess as compile, preprocessOptions as options } from '@aurelia/plugin-conventions';
    import * as p from '@aurelia/plugin-conventions';
    import { nodeFileUnitHost as nodeHost } from '@aurelia/plugin-conventions/node';
    const unit = { path: 'example.ts', contents: 'export class Example {}' };
    const html = { path: 'example.html', contents: '<import from="./peer"></import>' };
    declare const extra: object[];
    const exists = () => false;
    compile(unit, {});
    compile(unit, {}, exists, () => '');
    p.preprocess(unit, {}, nodeHost);
    compile(unit, ...extra);
    p.preprocessHtmlTemplate(html, options({ transformHtml: (text: string) => text }));
    p.preprocessHtmlTemplate(html, options({}), false, exists);
    p.preprocessHtmlTemplate(html, options({ getHmrCode() { return ''; } }), true, exists);
    p.preprocessHtmlTemplate(html, options({}), false, undefined);
    p.preprocessResource(unit, options({ getHmrCode: () => '/* update */' }));
    p.preprocessResource(unit, options({ hmr: false, getHmrCode() { return ''; } }));
    const other = { preprocess(a: object,b: object) {} };
    other.preprocess(unit, {});
    function unrelated(compile: (a: object,b: object) => void) { compile(unit, {}); }
  `;
  put('src/generate.ts', source);
  const runtime = await open();
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    const review = (compareTo: typeof FREEZE_PROFILE | typeof rc2) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows
        .filter(row => row.source && row.rule.startsWith('conventions-'));
    const sites = review(FREEZE_PROFILE);
    const hits = sites.filter(row => row.status === 'changed');
    expect(hits.every(row => row.area === 'conventions')).toBe(true);
    expect(hits.map(row => source.slice(row.source!.start, row.source!.end))).toEqual([
      'compile', 'compile', 'preprocess', 'preprocessHtmlTemplate', 'transformHtml', 'preprocessHtmlTemplate', 'getHmrCode',
    ]);
    expect(hits[0]?.after).toContain('requires a file host');
    expect(hits[2]?.before).toContain('/node');
    expect(hits[3]?.after).toContain('fourth');
    expect(sites.filter(row => row.status === 'unknown')).toHaveLength(1);
    expect(review(rc2).filter(row => row.status === 'unchanged')).toHaveLength(7);

    // Replacing a type without touching the manifest must not certify the old contract.
    const declaration = path.join(workspaceRoot, api, 'preprocess.d.ts');
    overlay.write(declaration, 'interface IFileUnitHost {}\nexport declare function preprocess(unit: object, options: object, host: IFileUnitHost): unknown;');
    const replaced = review(FREEZE_PROFILE);
    expect(replaced.filter(row => row.rule === hostRule && row.status === 'unknown')).toHaveLength(4);
    expect(replaced.filter(row => row.status === 'changed')).toHaveLength(4);

    // A redirect makes this exact imported provider uncertain even when the
    // declaration is present. No borrowing the Vite plugin's private install.
    overlay.write(path.join(workspaceRoot, 'vite.config.ts'),
      activate('resolve: { alias: { "@aurelia/plugin-conventions": "./replacement.ts" } }'));
    expect(review(FREEZE_PROFILE).every(row => row.status === 'unknown')).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a same-label checker redirect cannot erase a second direct call or lend its file-host signature', async () => {
  const { put, open } = fixture();
  const peer = 'src/peer/node_modules/' + provider;
  put(peer + '/package.json', { name: provider, version: rc2, main: 'index.js', types: 'dist/types/index.d.ts' });
  put(peer + '/index.js', 'throw Error("Never execute a dependency");');
  put(peer + '/dist/types/index.d.ts', "export * from './preprocess';");
  put(peer + '/dist/types/preprocess.d.ts',
    'interface IFileUnitHost {}\nexport declare function preprocess(unit: object, options: object, host: IFileUnitHost): unknown;');
  const script = `import { preprocess } from '@aurelia/plugin-conventions';
    export function run() { return preprocess({}, {}); }`;
  put('src/main.ts', script + "\nimport './peer/use';");
  put('src/peer/use.ts', script);
  const runtime = await open();
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const rows = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }))
      .rows.filter(row => row.source && row.rule === hostRule);
    expect(rows.map(row => [path.basename(row.source!.filePath), row.status]).sort())
      .toEqual([['main.ts', 'changed'], ['use.ts', 'unknown']]);
    expect(rows.find(row => row.status === 'unknown')?.before).toContain('different copy');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('the last eligible matching class receives the pair, and standalone private suffixes can lose their decorator', async () => {
  const { put, open, overlay, workspaceRoot } = fixture();
  const config = path.join(workspaceRoot, 'aurelia.project.json');
  const script = 'export class OrderCard {}\nclass OrderCardCustomElement {}';
  const peer = 'class RenderValueConverter {}\nexport class MarkCustomAttribute {}';
  put('src/main.ts', 'import Aurelia from "aurelia"; import {OrderCard} from "./order-card"; Aurelia.app(OrderCard).start();');
  put('src/order-card.ts', script);
  put('src/order-card.html', '<p>order</p>');
  put('src/solo.ts', peer);
  put('src/stable.ts', 'class Stable {}\nclass StableCustomElement {}\nexport { StableCustomElement as Component };');
  put('src/stable.html', '<b>stable</b>');
  const runtime = await open();
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  try {
    async function check(frozen: boolean) {
      const app = await runtime.openApp({ projectKey });
      expect(app.emission.framework.rules.find(rule => rule.id === 'conventions-export')?.state)
        .toBe(frozen ? 'enabled' : 'disabled');
      const definitions = app.emission.resources.readDefinitions();
      const names = definitions.map(d => d.target.localName);
      expect(names).toContain('MarkCustomAttribute');
      expect(names.includes('RenderValueConverter')).toBe(!frozen);
      const paired = definitions.flatMap(d => d.type === 'custom-element' && d.template ? [d.target.localName] : []);
      expect(paired.sort()).toEqual([frozen ? 'OrderCard' : 'OrderCardCustomElement', 'StableCustomElement']);
      const report = runtime.frameworkReport({ projectKey, compareTo: frozen ? 'installed' : FREEZE_PROFILE });
      const results = assessFrameworkMigration(report).rows.filter(row => row.source && row.rule === 'conventions-export');
      expect(results.filter(row => row.status === 'unchanged')).toHaveLength(1);
      expect(results.filter(row => row.status === 'changed')).toHaveLength(2);
      expect(results.find(row => row.source?.filePath.endsWith('order-card.ts'))?.before)
        .toContain(frozen ? 'OrderCard is the last' : 'OrderCardCustomElement is the last');
      expect(results.find(row => row.source?.filePath.endsWith('solo.ts'))?.before)
        .toContain(frozen ? 'does not decorate' : 'decorates');
      expect(app.isCurrent()).toBe(true);
      return report.value.active.observations;
    }
    const before = await check(false);
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
    await check(true);
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: 'installed' }));
    expect(await check(false)).toEqual(before);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
