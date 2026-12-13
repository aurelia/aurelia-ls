import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';

const shared = [
  "import { resolve } from '@aurelia/kernel';",
  "import { IRouter, IContextRouter, route } from '@aurelia/router';",
  "import { customElement } from '@aurelia/runtime-html';",
  "@customElement({ name: 'branch-old', template: 'Before' }) class Before {}",
  "@customElement({ name: 'branch-new', template: 'After' }) class After {}",
  "@route({ routes: [{ id:'reports', path:'old', component: Before }, { id:'live', path:'reports', component: After }] })",
  "@customElement({ name: 'shared-view', template: '<au-viewport></au-viewport>' })",
  'export class Shared {',
  '  readonly site = resolve(IRouter); readonly local = resolve(IContextRouter);',
  "  neverCalled() { /* 📎 */ this.site.load('reports'); this.local.load('reports'); }",
  '}',
].join('\r\n');
const helper = [
  "import { resolve } from '@aurelia/kernel';",
  "import { IRouter } from '@aurelia/router';",
  'export class Commands {',
  '  router = resolve(IRouter);',
  "  submit() { return this.router.load('reports'); }",
  '}',
].join('\n');

function sources() {
  const workspaceRoot = mkdtempSync(path.resolve(import.meta.dirname, '../.tmp-imp-owners-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
    return target;
  };
  const sharedFile = put('shared/commands.ts', shared);
  const projects = ['North', 'South'].map(name => {
    put(name + '/package.json', { name: name.toLowerCase(), type: 'module', private: true });
    put(name + '/tsconfig.json', { compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], skipLibCheck: true,
    }, include: ['src', '../shared'] });
    put(name + '/src/features/service.ts', helper);
    put(name + '/src/main.ts', [
      "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
      "import { RouterConfiguration, route } from '@aurelia/router';",
      "import { Shared } from '../../shared/commands';",
      "import { Commands } from './features/service';",
      "@customElement({name:'site-old',template:'Past'}) class " + name + "Archive {}",
      "@customElement({name:'site-new',template:'Live'}) class " + name + "Now {}",
      "@route({routes:[",
      "{ id:'reports', path:'archive', component:" + name + 'Archive },',
      "{ id:'now', path:'reports', component:" + name + 'Now },',
      "{ path:'one', component:Shared },",
      name === 'North' ? "{ path:'two', component:Shared }," : '',
      ']})',
      "@customElement({ name:'shell-app', template:'<au-viewport></au-viewport>' })",
      'class Shell {}',
      'new Aurelia().register(StandardConfiguration, RouterConfiguration, Commands)',
      '  .app({ host: document.body, component: Shell }).start();',
    ].join('\n'));
    return { rootDir: name, projectKey: name };
  });
  const split = (module: 'kernel' | 'router') => {
    const pkg = 'North/src/features/node_modules/@aurelia/' + module;
    put(pkg + '/package.json', {
      name: '@aurelia/' + module, version: '2.0.0-rc.2', type: 'module', main: 'index.js', types: 'index.d.ts',
    });
    put(pkg + '/index.js', 'throw Error("The migration review must not evaluate imports");');
    put(pkg + '/index.d.ts', module === 'router'
      ? 'export interface IRouter { load(target: string): void; } export declare const IRouter: unknown;'
      : 'export declare function resolve(key: unknown): any;');
    return () => rmSync(path.join(workspaceRoot, pkg), { recursive: true, force: true });
  };
  return { workspaceRoot, projects, sharedFile, split, dispose: () => rmSync(workspaceRoot, { recursive: true, force: true }) };
}

test('the same workspace method has separate project, placement and root navigation identities', async () => {
  const fixture = sources();
  const runtime = await createSemanticRuntime(fixture);
  try {
    const inspect = (projectKey: string) => runtime.routerMigration({
      projectKey, kind: 'imperative', target: LATEST_ROUTER_MIGRATION_TARGET,
      source: { filePath: fixture.sharedFile }, page: { size: 20 },
    }).value;
    const north = inspect('North');
    const south = inspect('South');
    expect(north.selected).toMatchObject({ rows: 4, sites: 2, changed: 4 });
    expect(south.selected).toMatchObject({ rows: 2, sites: 2, changed: 2 });
    expect(new Set([...north.rows, ...south.rows].map(row => row.siteId)).size).toBe(4);
    for (const [result, name] of [[north, 'North'], [south, 'South']] as const) {
      expect(result.rows.every(row => row.owner === 'Shared' && row.registration != null)).toBe(true);
      for (const row of result.rows) {
        expect(shared.slice(row.source.start, row.source.end)).toBe("'reports'");
        const root = row.source.start === shared.indexOf("'reports'", shared.indexOf('neverCalled'));
        expect(row.before?.destination?.component).toBe(root ? name + 'Archive' : 'Before');
        expect(row.after?.destination?.component).toBe(root ? name + 'Now' : 'After');
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);

test('a same-version nested token or resolver replacement withdraws imperative authority until restored', async () => {
  const fixture = sources();
  const runtime = await createSemanticRuntime(fixture);
  try {
    const inspect = (projectKey: string) => runtime.routerMigration({
      projectKey, kind: 'imperative', owner: 'Commands', target: LATEST_ROUTER_MIGRATION_TARGET,
      page: { size: 20 }, inquiryProfile: 'mcp-orientation',
    });
    const sibling = inspect('South');
    const other = semanticRuntimeAnalysisReceiptFor(sibling)!;
    const control = inspect('North');
    expect(control.value.rows).toMatchObject([{ status: 'changed', text: "'reports'" }]);
    for (const dependency of ['router', 'kernel'] as const) {
      const prior = inspect('North');
      const restore = fixture.split(dependency);
      expect(semanticRuntimeAnalysisReceiptFor(prior)?.isCurrent()).toBe(false);
      expect(other.isCurrent()).toBe(true);
      const split = inspect('North');
      expect(split.value.rows).toMatchObject([{
        status: 'unknown', before: null, after: null, alternatives: [], reason: expect.stringMatching(/different .*instances/u),
      }]);
      restore();
      expect(semanticRuntimeAnalysisReceiptFor(split)?.isCurrent()).toBe(false);
      const restored = inspect('North');
      expect(restored.value.rows.map(row => [row.status, row.before, row.after]))
        .toEqual(control.value.rows.map(row => [row.status, row.before, row.after]));
      expect(other.isCurrent()).toBe(true);
    }
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);
