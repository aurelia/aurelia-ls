import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticFrameworkProfile } from '../src/framework/versions.js';
import { metadataInstall } from './framework-package-fixture.js';

const releases = ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const;
const provider = '@aurelia/vite-plugin';
const conventions = '@aurelia/plugin-conventions';
const source = [
  'import html from "./panel.html";',
  'import * as other from "./other.html";',
  'import text from "./raw.html?raw";',
  'export const page = [html, other, text];',
].join('\n');
const imports = 'import au from "@aurelia/vite-plugin";\n';
const preset = 'export default { plugins: [au({ transformStandardDecorators: true, useDev: true })] };';

async function fixture(paired = false) {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'ls-vite-versions-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const manifest = (name: string, version: string) => {
    const prefix = 'node_modules/' + provider + (name === provider ? '' : '/node_modules/' + name);
    put(prefix + '/package.json', {
      name, version, main: 'index.js', types: 'index.d.ts',
      dependencies: name === provider ? { [conventions]: version } : {},
    });
    put(prefix + '/index.js', 'throw Error("must not execute the plugin")');
    put(prefix + '/index.d.ts', 'export default function make(options?: object): object[];');
  };
  const install = (plugin: string, nested = plugin) => {
    manifest(provider, plugin);
    manifest(conventions, nested);
  };
  const configure = (config: string) => put('vite.config.ts', imports + config);
  put('package.json', { name: 'review', type: 'module', devDependencies: { [provider]: '^' + releases[0] } });
  put('tsconfig.json', { compilerOptions: { noLib: true, types: [], module: 'ESNext', moduleResolution: 'Bundler' } });
  put('src/main.ts', source);
  put('src/panel.html', '<p>Panel</p>');
  if (paired) {
    put('src/main.ts', 'export { Panel } from "./panel"; export { Spare } from "./spare";');
    put('src/panel.ts', 'export class Panel { draft = ""; }');
    put('src/panel.html', '<input value.bind="draft">');
    put('src/spare.ts', 'export class Spare {}');
    put('src/spare.html', '<p>Spare</p>');
  }
  configure(preset);
  install(releases[0]);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall(),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  return {
    install, configure,
    profile: () => runtime.buildProfile({ projectKey }).value,
    report: (compareTo?: SemanticFrameworkProfile) => runtime.frameworkReport({ projectKey, compareTo }),
    close() {
      runtime.retireWorkspaceIncarnation();
      rmSync(workspaceRoot, { recursive: true, force: true });
    },
  };
}

test('published Vite plugin hooks compare by import and preset site in every direction without changing the saved build', async () => {
  const app = await fixture();
  try {
    const expected = [
      ['html', 'global-condition', 'unsupported'],
      ['virtual', 'global-condition', 'unsupported'],
      ['virtual', 'aurelia-only', 'enabled'],
    ] as const;
    const ids = ['vite-explicit-html', 'vite-dev-resolution', 'vite-standard-decorators'];
    for (const [from, installed] of releases.entries()) {
      app.install(installed);
      for (const [to, target] of releases.entries()) {
        const answer = app.report(target);
        const { active, proposed } = answer.value;
        const values = (side: typeof active) => ids.map(id => side.observations.find(row => row.rule === id)?.value);
        expect(values(active)).toEqual(expected[from]);
        expect(values(proposed!)).toEqual(expected[to]);
        const review = assessFrameworkMigration(answer);
        for (const [index, rule] of ids.entries()) {
          const sites = review.rows.filter(row => row.rule === rule && row.source != null);
          expect(sites).toHaveLength(1);
          const { filePath, start, end } = sites[0]!.source!;
          expect(sites[0]!.status).toBe(expected[from]![index] === expected[to]![index] ? 'unchanged' : 'changed');
          expect(sites[0]!.area).toBe('conventions');
          expect(path.basename(filePath)).toBe(index === 0 ? 'main.ts' : 'vite.config.ts');
          expect((index === 0 ? source : imports + preset).slice(start, end))
            .toBe(['"./panel.html"', 'useDev: true', 'transformStandardDecorators: true'][index]);
        }
        expect(values(app.report().value.active)).toEqual(expected[from]);
      }
    }
    app.install(releases[2], releases[1]);
    const mixed = app.report(releases[0]);
    expect(mixed.value.active.observations.find(row => row.rule === 'vite-explicit-html')?.state).toBe('unknown');
    expect(mixed.value.active.observations.find(row => row.rule === 'vite-dev-resolution')?.value).toBe('aurelia-only');
    expect(assessFrameworkMigration(mixed).rows.find(row => row.rule === 'vite-explicit-html')?.status).toBe('unknown');
  } finally { app.close(); }
}, 90_000);

test('Vite mode, command, transform options and selected filters control reach independently from convention pairing', async () => {
  const app = await fixture();
  try {
    const [zero, one, two] = releases;
    app.install(one);
    const conflict = 'export default { plugins: [au({pre: false, transformStandardDecorators: true})] };';
    app.configure(conflict);
    const profile = app.profile();
    expect(profile.diagnostics).toMatchObject([{ code: 'AURELIA_DECORATOR_ORDER', severity: 'info' }]);
    const at = profile.diagnostics[0]!.source!;
    expect((imports + conflict).slice(at.start, at.end)).toBe('pre: false');
    const rejected = app.report(two).value.proposed!.observations;
    expect(rejected.find(row => row.rule === 'vite-standard-decorators')?.value).toBe('reject');
    expect(rejected.find(row => row.rule === 'vite-explicit-html')?.state).toBe('unknown');
    const custom = 'export default { mode: "staging", plugins: [au({ enableConventions: false, pre: false, transformStandardDecorators: false, useDev: false })] };';
    app.configure(custom);
    expect(app.profile().diagnostics).toMatchObject([{ code: 'AURELIA_HTML_MODE', severity: 'info' }]);
    const staged = app.report(two).value;
    expect(staged.active.observations.filter(row => row.rule.startsWith('vite-')).map(row => row.value))
      .toEqual(['inactive', 'unsupported', 'html', 'html']);
    expect(staged.changes.filter(row => row.rule.startsWith('vite-')).map(row => row.rule).sort())
      .toEqual(['vite-command-html', 'vite-explicit-html', 'vite-standard-decorators']);
    const mode = staged.changes.find(row => row.rule === 'vite-command-html')!;
    expect((imports + custom).slice(mode.start, mode.end)).toBe('mode: "staging"');
    app.configure('export default {plugins: [au({enableConventions:false})]};');
    expect(app.report(zero).value.changes.some(row => row.rule === 'vite-explicit-html')).toBe(true);
    const omitted = app.report(two).value.changes.find(row => row.rule === 'vite-dev-resolution');
    expect(omitted?.before).toContain('with mode omitted');
    expect(omitted?.after).toContain('bare Aurelia imports');
    app.configure('export default {mode:"production",plugins:[au()]};');
    const production = app.report(two);
    expect(production.value.unchanged.find(row => row.rule === 'vite-dev-resolution')?.value).toBe('inactive');
    expect(production.value.changes.find(row => row.rule === 'vite-command-html')?.after).toContain('serve');
    app.configure('export default {mode:"production",plugins:[au({pre:false})]};');
    expect(assessFrameworkMigration(app.report(two)).rows.find(row => row.rule === 'vite-standard-decorators')?.status)
      .toBe('unknown');
    app.configure('export default {plugins:[au({enableConventions:false, include:/x/g})]};');
    expect(app.profile().options?.conventions).toBe(false);
    expect(app.report().value.active.observations.some(row => row.rule === 'vite-explicit-html')).toBe(false);
    app.configure('export default ({command}) => ({plugins:[au({exclude: command === "build" ? "**/*.ts" : "**/*.css"})]});');
    expect(app.report().value.active.observations.some(row => row.rule === 'vite-explicit-html')).toBe(false);
    app.configure('export default {plugins:[au({transformHtmlImportSpecifier: s=>s})]};');
    expect(app.report().value.active.observations.find(row => row.rule === 'vite-explicit-html')?.state).toBe('unknown');
    app.configure('export default ({command})=>({plugins:command==="serve"?[au()]:[]});');
    const serve = app.report(two).value.active.observations.filter(row => row.rule.startsWith('vite-'));
    expect(serve.map(row => row.rule)).toEqual(['vite-dev-resolution']);
    expect(serve[0]?.message).toContain('serve');
    app.configure('export default {plugins:[au({standardDecoratorInclude:"client/**", standardDecoratorExclude:"test/**"})]};');
    expect(app.report(two).value.changes.filter(row => row.rule === 'vite-standard-decorators')).toHaveLength(2);
    for (const config of [
      'const unused=au(); export default { plugins:[] };',
      'export default { root:"../outside", plugins:[au()] };',
      'export default { plugins:[au(),au()] };',
      'export default { plugins:[au(null)] };',
    ]) {
      app.configure(config);
      expect(app.report(two).value.active.observations.some(row => row.rule.startsWith('vite-')), config).toBe(false);
    }
  } finally { app.close(); }
}, 90_000);

test('a conventional class can generate a decorator with no authored syntax; hot updates are a separate policy', async () => {
  const app = await fixture(true);
  const decorators = 'vite-convention-decorators';
  const controllers = 'vite-hmr-controllers';
  const ordinary = 'export default { plugins: [au()] };';
  const [zero, one, two] = releases;
  try {
    app.configure(ordinary);
    const early = app.report(one).value;
    expect(early.unchanged.find(row => row.rule === decorators)?.value).toBe('no-pass');
    const hmr = early.changes.find(row => row.rule === controllers)!;
    expect(hmr.before).toContain('second');
    expect(hmr.after).toContain('retains');
    expect((imports + ordinary).slice(hmr.start, hmr.end)).toBe('au()');
    app.install(one);
    const later = app.report(two).value;
    expect(later.unchanged.find(row => row.rule === controllers)?.value).toBe('retain');
    const pass = later.changes.find(row => row.rule === decorators)!;
    expect(pass.before).toContain('@customElement for panel.ts');
    expect(pass.after).toContain('With Vite 8 Oxc');
    app.install(two);
    const reverse = app.report(zero).value;
    expect(reverse.changes.find(row => row.rule === decorators)?.after).toContain('replacement transform');
    expect(reverse.changes.find(row => row.rule === controllers)?.after).toContain('second');
    app.configure('export default {plugins:[au({transformStandardDecorators:false, hmr:false})]};');
    const off = app.report(zero).value;
    expect(off.unchanged.find(row => row.rule === decorators)?.value).toBe('no-pass');
    expect(off.unchanged.find(row => row.rule === controllers)?.value).toBe('disabled');
    app.configure('export default {server:{hmr:false},plugins:[au({standardDecoratorExclude:"src/**"})]};');
    const excluded = app.report(zero).value.unchanged;
    expect(excluded.find(row => row.rule === decorators)?.value).toBe('no-pass');
    expect(excluded.find(row => row.rule === controllers)?.value).toBe('disabled');
    app.configure('export default {plugins:[au({standardDecoratorExclude:"src/panel.ts"})]};');
    const mixed = app.report(zero).value;
    expect(mixed.unchanged.find(row => row.rule === decorators)?.message).toContain('panel.ts');
    expect(mixed.changes.find(row => row.rule === decorators)?.before).toContain('spare.ts');
    app.configure('export default {server:{watch:null},plugins:[au()]};');
    expect(app.report().value.active.observations.some(row => row.rule === controllers)).toBe(false);
    app.configure('export default {plugins:[au({enableConventions:false})]};');
    expect(app.report().value.active.observations.some(row => row.rule === controllers || row.rule === decorators)).toBe(false);
  } finally { app.close(); }
}, 90_000);

test.runIf(process.platform === 'win32')('only filters sensitive to a real same-drive spelling need a Windows ID check', async () => {
  const app = await fixture(true);
  try {
    const drive = (options: string) => {
      app.configure('export default {plugins:[au({' + options + '})]};');
      return app.report(releases[2]).value.changes.find(row => row.rule === 'vite-drive-casing');
    };
    expect(drive('')?.before).toContain('can miss the transform');
    expect(drive('include:"**/*.ts"')).toBeUndefined();
    const exclusion = drive('include:"**/*.ts",exclude:"src/panel.ts"');
    expect(exclusion?.before).toContain('can bypass exclusion');
    expect(exclusion?.after).toContain('working-directory drive');
    expect(drive('enableConventions:false')).toBeUndefined();
  } finally { app.close(); }
}, 60_000);
