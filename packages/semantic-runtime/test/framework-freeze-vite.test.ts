import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { assessFrameworkMigration, type SemanticMigrationRow } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE, type SemanticFrameworkProfile, type SemanticFrameworkSelection } from '../src/framework/versions.js';
import { metadataInstall } from './framework-package-fixture.js';

const assetRule = 'vite-template-assets';
const modeRule = 'vite-environment-mode';
const releases = ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const;
const rc2 = releases[2];
const provider = '@aurelia/vite-plugin';
const conventions = '@aurelia/plugin-conventions';
const html = 'src/panel.html';
const markup = [
  '<template>🌱',
  '<img src="./logo.svg">',
  '<img srcset="data:image/gif;base64,QQ== 1x, wide%20image.svg 2x, logo.svg&#32;3x">',
  '<svg><use xlink:href="../icons.svg#check"></use></svg>',
  '<meta property="og:image" content="logo.svg">',
  '<img src=missing.svg>',
  '<img src="logo.svg?raw" au-vite-ignore>',
  '<meta name="description" content="logo.svg"><a href="link.html"></a>',
  '<img src="https://example.invalid/ignore.svg"><img src="/public.svg"><img src="#inline">',
  '<img src.bind="data"><img src="${icon}"><img src="invalid%XX">',
  '</template>',
].join('\r\n');

async function app(initial: Readonly<Record<string, string>> = {}) {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'ls-template-assets-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const remove = (file: string) => rmSync(path.join(workspaceRoot, file));
  const install = (name: string, version: string) => {
    const directory = 'node_modules/' + name;
    put(directory + '/package.json', {
      name, version, main: 'index.js', types: 'index.d.ts',
      dependencies: name === provider ? { [conventions]: version } : {},
    });
    put(directory + '/index.js', 'throw Error("must not execute the plugin")');
    put(directory + '/index.d.ts', 'export default function make(options?: object): object[];');
  };
  const configure = (config = '{plugins:[au()]}') =>
    put('vite.config.ts', 'import au from "@aurelia/vite-plugin"; export default ' + config + ';');
  install(provider, rc2);
  install(conventions, rc2);
  put('package.json', { name: 'review', type: 'module', devDependencies: { [provider]: rc2 } });
  put('tsconfig.json', { compilerOptions: { noLib: true, types: [], module: 'ESNext', moduleResolution: 'Bundler' } });
  put('src/main.ts', 'export { Panel } from "./panel";');
  put('src/panel.ts', 'export class Panel { icon = "photo"; }');
  put(html, markup);
  put('src/unrelated.html', '<img src="unrelated.svg">');
  for (const file of ['src/logo.svg', 'src/wide image.svg', 'icons.svg']) put(file, '<svg/>');
  configure();
  for (const [file, text] of Object.entries(initial)) put(file, text);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall(),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  return {
    workspaceRoot,
    configure, put, remove, install,
    compare: (compareTo: SemanticFrameworkProfile = FREEZE_PROFILE) => runtime.frameworkReport({ projectKey, compareTo }),
    close() {
      runtime.retireWorkspaceIncarnation();
      rmSync(workspaceRoot, { recursive: true, force: true });
    },
  };
}

function sites(selection: SemanticFrameworkSelection) {
  return selection.observations.filter(row => row.rule === assetRule);
}

// Do not take the expected source or direction from the raw report: a
// projection can be internally consistent while pointing at another file.
function checkAsset(
  root: string, rows: readonly SemanticMigrationRow[], toPlugin: boolean, placement?: string,
) {
  const url = 'wide%20image.svg';
  const start = markup.indexOf(url);
  const legacy = expect.stringContaining('No built-in template asset pass');
  const imported = expect.stringContaining('URL import relative to the template');
  expect(rows.filter(row => row.source?.start === start && row.placement?.key === placement)).toEqual([
    expect.objectContaining({
      rule: assetRule, status: 'changed',
      source: { filePath: path.join(root, html), start, end: start + url.length },
      before: toPlugin ? legacy : imported,
      after: toPlugin ? imported : legacy,
      why: expect.stringContaining('relative URL'),
      review: expect.stringContaining('deployed base'),
    }),
  ]);
}

test('the frozen preset processes static template URLs, not bindings or every discovered HTML file', async () => {
  const fixture = await app();
  try {
    for (const from of releases) {
      fixture.install(provider, from);
      fixture.install(conventions, from);
      const answer = fixture.compare();
      const { active, proposed } = answer.value;
      const rows = sites(proposed!);
      expect(rows.map(row => [markup.slice(row.start, row.end), row.value])).toEqual([
        ['./logo.svg', 'url'], ['wide%20image.svg', 'url'], ['logo.svg', 'url'],
        ['../icons.svg#check', 'svg-fragment'], ['logo.svg', 'url'], ['missing.svg', 'missing-warning'],
        ['au-vite-ignore', 'remove'],
      ]);
      expect(rows.every(row => row.filePath.endsWith(path.normalize(html)))).toBe(true);
      expect(sites(active).map(row => row.value)).toEqual(rows.map(() => 'literal'));
      const review = assessFrameworkMigration(answer).rows.filter(row => row.rule === assetRule);
      expect(review).toHaveLength(rows.length);
      expect(review.every(row => row.status === 'changed' && row.area === 'conventions')).toBe(true);
      checkAsset(fixture.workspaceRoot, review, true);
      expect(answer.value.changes.find(row => row.rule === modeRule)?.after).toContain('production build');
      const hook = answer.value.changes.find(row => row.rule === 'vite-hmr-command');
      expect(hook?.before).toContain('unless NODE_ENV');
      expect(hook?.after).toContain('for serve, not build');
    }
    fixture.put('aurelia.project.json', { version: 2, frameworkProfile: FREEZE_PROFILE });
    const rollback = fixture.compare(rc2);
    checkAsset(fixture.workspaceRoot, assessFrameworkMigration(rollback).rows, false);
    const reverse = rollback.value;
    expect(reverse.active.profile).toBe(FREEZE_PROFILE);
    expect(reverse.changes.filter(row => row.rule === assetRule)).toHaveLength(7);
    expect(fixture.compare().value.changes).toEqual([]);
    const overlay = fixture.compare('redesign-2595').value;
    expect(sites(overlay.proposed!)).toEqual(sites(overlay.active));
    expect(fixture.compare('master-af62886741').value.changes.filter(row => row.rule === assetRule)).toEqual([]);
  } finally { fixture.close(); }
}, 90_000);

test('missing files, unsupported imports and overrides are distinct; an asset-only addition invalidates review', async () => {
  const fixture = await app();
  try {
    const first = fixture.compare();
    const held = semanticRuntimeAnalysisReceiptFor(first)!;
    const values = () => sites(fixture.compare().value.proposed!).map(row => row.value);
    expect(values()).toContain('missing-warning');
    fixture.put('src/missing.svg', '<svg/>');
    expect(held.isCurrent()).toBe(false);
    expect(values()).not.toContain('missing-warning');
    fixture.remove('src/missing.svg');
    expect(values()).toContain('missing-warning');
    fixture.configure('{plugins:[au({templateAssets:{onMissing:"error"}})]}');
    expect(values()).toContain('missing-error');
    fixture.configure('{plugins:[au({templateAssets:{onMissing:"ignore"}})]}');
    expect(values()).toContain('literal');
    fixture.configure('{plugins:[au({templateAssets:false})]}');
    expect(fixture.compare().value.unchanged.filter(row => row.rule === assetRule)).toHaveLength(7);
    fixture.configure('{plugins:[au({hmr:false})]}');
    expect(fixture.compare().value.unchanged.find(row => row.rule === 'vite-hmr-command')?.value).toBe('disabled');
    fixture.configure('{server:{hmr:false},plugins:[au()]}');
    expect(fixture.compare().value.changes.find(row => row.rule === 'vite-hmr-command')).toBeDefined();
    expect(fixture.compare().value.unchanged.find(row => row.rule === 'vite-hmr-controllers')?.value).toBe('disabled');
    fixture.configure('{plugins:[au({transformHtml: html => html})]}');
    expect(values()).toEqual(Array(7).fill('unknown'));
    fixture.configure();
    fixture.put(html, '<img src="logo.svg?raw">');
    expect(values()).toEqual(['raw-error']);
    fixture.put(html, '<img src="logo.svg"><img src="logo.svg?raw"><img src="missing.svg">');
    expect(values()).toEqual(['unknown', 'raw-error', 'unknown']);
    fixture.put(html, '<img src="missing.svg?raw">');
    expect(values()).toEqual(['missing-warning']);
    fixture.put(html, '<img src="missing.svg?raw"><img src="./missing.svg#icon">');
    expect(values()).toEqual(['missing-warning', 'literal']);
    fixture.put(html, '<img src="../../outside-project.svg">');
    expect(values()).toEqual(['unknown']);
    fixture.put(html, '<img src="logo.svg">');
    fixture.install(conventions, releases[1]);
    expect(sites(fixture.compare().value.active)[0]?.state).toBe('unknown');
  } finally { fixture.close(); }
}, 90_000);

test('the selected Vite invocation owns mode and HTML reach, not a dormant import or custom compiler', async () => {
  const fixture = await app();
  try {
    fixture.put('src/panel.ts', 'export class Other {}');
    fixture.put('src/main.ts', 'import template from "./panel.html"; export const page = template;');
    const values = () => sites(fixture.compare().value.proposed!).map(row => row.value);
    expect(values()).toHaveLength(7);
    fixture.configure('{plugins:[au({enableConventions:false})]}');
    expect(values()).toEqual([]);
    expect(fixture.compare().value.proposed!.observations.find(row => row.rule === 'vite-explicit-html')?.message)
      .toContain('supplies no code');
    fixture.configure('{plugins:[au({exclude:"src/**"})]}');
    expect(values()).toEqual([]);
    fixture.configure('{plugins:[au({useDev:true})]}');
    expect(fixture.compare().value.changes.some(change => change.rule === modeRule)).toBe(false);
    fixture.configure('{mode:"production",plugins:[au()]}');
    expect(fixture.compare().value.changes.some(change => change.rule === modeRule)).toBe(false);
    fixture.configure('({command})=>({plugins:command==="build"?[au()]:[]})');
    const build = fixture.compare().value;
    expect(build.changes.filter(row => row.rule === assetRule)).toHaveLength(7);
    expect(build.changes.find(row => row.rule === modeRule)).toBeDefined();
    fixture.configure('({command})=>({plugins:command==="serve"?[au()]:[]})');
    expect(fixture.compare().value.changes.find(row => row.rule === modeRule)).toBeUndefined();
    fixture.configure('({command})=>({plugins:[au({templateAssets:command==="build"})]})');
    const split = assessFrameworkMigration(fixture.compare()).rows.filter(row => row.rule === assetRule);
    checkAsset(fixture.workspaceRoot, split, true, 'vite:build');
    expect(split.filter(row => row.placement?.key === 'vite:build' && row.status === 'changed')).toHaveLength(7);
    expect(split.filter(row => row.placement?.key === 'vite:serve' && row.status === 'unchanged')).toHaveLength(7);
    expect(split.every(row => row.placement?.filePath.endsWith('vite.config.ts'))).toBe(true);
    fixture.put('src/main.ts', 'import template from "./panel.html?raw"; export const page = template;');
    expect(values()).toEqual([]);
    fixture.configure('{plugins:[]}');
    expect(fixture.compare().value.active.observations.some(row => row.rule.startsWith('vite-'))).toBe(false);
  } finally { fixture.close(); }
}, 90_000);

test('asset review follows emitted relative HTML dependencies through cycles, not ad hoc templates or stopped transforms', async () => {
  const fixture = await app({ 'src/child/slot.html': '', 'src/child/hint.html': '' });
  try {
    fixture.configure('{plugins:[au({templateAssets:{onMissing:"error"}})]}');
    const parent = '<import from="./child/slot.html"></import><require from="./child/hint.html"></require>';
    const child = '<import from="../panel.html"></import><import from="./hint.html"></import>';
    const nested = '<!-- 🌱 -->\r\n<img src="./broken.svg">';
    fixture.put(html, parent);
    fixture.put('src/child/slot.html', child);
    fixture.put('src/child/hint.html', nested);
    const first = fixture.compare();
    const rows = sites(first.value.proposed!);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.filePath.endsWith(path.normalize('src/child/hint.html'))).toBe(true);
    expect(nested.slice(rows[0]!.start, rows[0]!.end)).toEqual('./broken.svg');
    expect(rows[0]?.value).toBe('missing-error');
    expect(sites(first.value.active).map(row => row.value)).toEqual(['literal']);
    const held = semanticRuntimeAnalysisReceiptFor(first)!;
    fixture.put('src/child/broken.svg', '<svg/>');
    expect(held.isCurrent()).toBe(false);
    const values = () => sites(fixture.compare().value.proposed!).map(row => row.value);
    expect(values()).toEqual(['url']);
    fixture.put(html, '<img src="absent.svg">' + parent);
    expect(values()).toEqual(['missing-error']);
    fixture.put(html, '<import from="./child/slot.html"></import>');
    expect(values()).toEqual(['url']);
    fixture.configure('({command})=>({plugins:[au({templateAssets:command==="build"})]})');
    const split = sites(fixture.compare().value.proposed!);
    expect(split.map(row => [row.placement?.key, row.value]).sort())
      .toEqual([['vite:build', 'url'], ['vite:serve', 'literal']]);
    fixture.configure('{plugins:[au({transformHtmlImportSpecifier: s=>s})]}');
    expect(values()).not.toContain('url');
    fixture.configure();
    fixture.put(html, '<import from="./child/hint.html?raw"></import><require from="child/hint.html"></require>');
    expect(values()).toEqual([]);
  } finally { fixture.close(); }
}, 90_000);

test('the first selected template extension wins; an independent explicit import can still load its HTML sibling', async () => {
  const fixture = await app();
  try {
    fixture.put(html, '<img src="missing.svg">');
    fixture.configure('{plugins:[au({templateAssets:{onMissing:"error"}})]}');
    const values = () => sites(fixture.compare().value.proposed!).map(row => row.value);
    const first = fixture.compare();
    expect(sites(first.value.proposed!).map(row => row.value)).toEqual(['missing-error']);
    const held = semanticRuntimeAnalysisReceiptFor(first)!;
    fixture.put('src/panel.haml', 'other');
    expect(held.isCurrent()).toBe(false);
    expect(values()).toEqual([]);
    fixture.put('src/main.ts', 'import t from "./panel.html"; export { Panel } from "./panel";');
    expect(values()).toEqual(['missing-error']);
    fixture.put('src/main.ts', 'export { Panel } from "./panel";');
    fixture.remove('src/panel.haml');
    fixture.put('src/panel.pug', 'later');
    expect(values()).toEqual(['missing-error']);
    fixture.put('src/panel-view.md', 'other');
    expect(values()).toEqual([]);
  } finally { fixture.close(); }
  const both = await app({ 'src/panel-view.html': '<img src="./logo.svg">', 'src/panel-view.md': 'later' });
  try {
    expect(sites(both.compare().value.proposed!).map(row => row.value)).toEqual(['url']);
  } finally { both.close(); }
}, 90_000);

test('an earlier comment can consume the preprocessor’s first matching HTML import text', async () => {
  const fixture = await app();
  try {
    fixture.put('src/panel.ts', 'export class Other {}');
    const statement = 'import t from "./panel.html"; export const page = t;';
    fixture.put('src/main.ts', '// see ./panel.html\n' + statement);
    const first = fixture.compare().value.proposed!;
    expect(first.observations.find(row => row.rule === 'vite-explicit-html')?.state).toBe('unknown');
    expect(sites(first).some(row => row.state === 'known')).toBe(false);
    fixture.put('src/main.ts', '// see ./different.html\n' + statement);
    expect(fixture.compare().value.proposed!.observations.find(row => row.rule === 'vite-explicit-html')?.value).toBe('virtual');
  } finally { fixture.close(); }
});

test('build-only pairing supplies a template asset site, not a component available in both commands', async () => {
  const fixture = await app();
  try {
    fixture.put(html, '<img src="logo.svg">');
    fixture.configure('({command})=>({plugins:command==="build"?[au()]:[]})');
    const findings = fixture.compare().value;
    expect(sites(findings.proposed!).map(row => [row.placement?.key, row.value])).toEqual([['vite:build', 'url']]);
    expect(sites(findings.active).map(row => [row.placement?.key, row.value])).toEqual([['vite:build', 'literal']]);
    expect(findings.proposed!.observations.some(row => row.rule === 'vite-hmr-controllers')).toBe(false);
    fixture.put('src/panel.ts', 'export class Other {}');
    expect(sites(fixture.compare().value.proposed!)).toEqual([]);
    fixture.put('src/panel.ts', 'export class Panel {}');
    fixture.configure('({command})=>({plugins:command==="serve"?[au()]:[]})');
    expect(sites(fixture.compare().value.proposed!).map(row => row.placement?.key)).toEqual(['vite:serve']);
    fixture.put('src/panel.haml', 'other');
    expect(sites(fixture.compare().value.proposed!)).toEqual([]);
  } finally { fixture.close(); }
}, 90_000);

test('turning off conventions and HMR does not prevent an indirect export from acquiring a decorator', async () => {
  const fixture = await app();
  try {
    fixture.configure('{plugins:[au({enableConventions:false,hmr:false})]}');
    const source = 'class WordValueConverter {} export { WordValueConverter };';
    fixture.put('src/panel.ts', source);
    const answer = fixture.compare();
    const site = assessFrameworkMigration(answer).rows.find(row => row.rule === 'conventions-export' && row.source);
    expect(site?.source?.filePath.endsWith(path.normalize('src/panel.ts'))).toBe(true);
    expect(site?.source?.start).toBe(source.indexOf('WordValueConverter'));
    expect(site?.status).toBe('changed');
    expect(site?.before).toContain('does not add');
    expect(site?.after).toContain('@valueConverter');
    expect(site?.after).toContain('without importing');
    fixture.configure('({command})=>({plugins:command==="build"?[au({enableConventions:false,hmr:false})]:[]})');
    const scoped = fixture.compare().value.proposed!.observations.filter(row => row.rule === 'conventions-export');
    expect(scoped.map(row => row.placement?.key)).toEqual(['vite:build']);
    fixture.configure('{plugins:[au({enableConventions:false,hmr:false})]}');
    const indirect = () => fixture.compare().value.proposed!.observations.find(row => row.rule === 'conventions-export');
    fixture.put('src/panel.ts', 'export class WordValueConverter {}');
    expect(indirect()).toBeUndefined(); // both compilers already decorate a direct export
    fixture.put('src/panel.ts', 'class WordValueConverter {}');
    expect(indirect()).toBeUndefined();
    fixture.put('src/panel.ts', source);
    fixture.configure('{plugins:[au({enableConventions:false,hmr:false,exclude:"src/panel.ts"})]}');
    expect(indirect()).toBeUndefined();
  } finally { fixture.close(); }
}, 90_000);

test('an eager default expression reads the component before a peer-driven reorder, unlike a live export', async () => {
  const fixture = await app();
  try {
    const source = 'class Panel {} export default Panel; class WordValueConverter {}';
    fixture.put('src/panel.ts', source);
    const read = () => assessFrameworkMigration(fixture.compare()).rows.find(row => row.rule === 'conventions-export' && row.source);
    expect(read()?.before).toContain('export default Panel');
    expect(read()?.before).toContain('before initialization');
    const after = fixture.compare().value.proposed!.observations.find(row => row.rule === 'conventions-export');
    expect(after?.message).not.toContain('Export it');
    expect(after?.value).toBe('skipped');
    fixture.put('src/panel.ts', source.replace('export default Panel', 'export { Panel as default }'));
    expect(read()?.before).not.toContain('before initialization');
  } finally { fixture.close(); }
}, 90_000);

test('the standard decorator pass can reject a generated decorator under an explicitly legacy tsconfig', async () => {
  const fixture = await app({
    'tsconfig.json': JSON.stringify({ compilerOptions: { experimentalDecorators: true, noLib: true, types: [] }, include: ['src'] }),
  });
  try {
    fixture.put('src/panel.ts', 'class Panel {} export default Panel;');
    fixture.configure('{plugins:[au({transformStandardDecorators:true})]}');
    const read = () => fixture.compare().value.proposed!.observations.find(row => row.rule === 'vite-convention-decorators');
    expect(read()?.message).toContain('experimentalDecorators');
    expect(read()?.message).toContain('reject');
    fixture.configure('{plugins:[au({transformStandardDecorators:false})]}');
    expect(read()?.value).toBe('no-pass');
    fixture.configure('{plugins:[au({transformStandardDecorators:true,standardDecoratorExclude:"src/panel.ts"})]}');
    expect(read()?.value).toBe('no-pass');
  } finally { fixture.close(); }
}, 90_000);

test('uncertain plugin settings do not confirm a file, an HMR transport or an asset policy', async () => {
  const fixture = await app();
  try {
    fixture.put(html, '<img src="logo.svg">');
    fixture.configure('{plugins:[au({templateAssets:{onMissing:"invalid"}})]}');
    expect(sites(fixture.compare().value.proposed!).map(row => row.state)).toEqual(['unknown']);
    for (const options of ['templateExtensions:[".abc"]', 'useProcessedFilePairFilename:true']) {
      fixture.configure('{plugins:[au({' + options + '})]}');
      expect(sites(fixture.compare().value.proposed!)).toEqual([]);
    }
    const hooks = () => fixture.compare().value.proposed!.observations
      .filter(row => row.rule.startsWith('vite-hmr-')).map(row => row.rule).sort();
    fixture.configure('{plugins:[au({getHmrCode:undefined})]}');
    expect(hooks()).toEqual([]);
    fixture.configure('{server:{hmr:null},plugins:[au()]}');
    expect(hooks()).toEqual(['vite-hmr-command']);
    fixture.configure('{server:{hmr:{}},plugins:[au()]}');
    expect(hooks()).toEqual(['vite-hmr-command', 'vite-hmr-controllers']);
    fixture.configure('{plugins:[au({transformStandardDecorators:true})]}');
    fixture.install(provider, '2.0.0-rc.3');
    const unresolved = fixture.compare().value.active.observations.find(row => row.rule === 'vite-standard-decorators');
    expect(unresolved?.state).toBe('unknown');
  } finally { fixture.close(); }
}, 90_000);
