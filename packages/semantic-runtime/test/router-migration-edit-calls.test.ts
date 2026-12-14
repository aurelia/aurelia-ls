import { afterEach, expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const request = { projectKey: 'ops', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;

const dispose: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of dispose.splice(0).reverse()) cleanup();
});

async function open(script: string, template?: string, js?: string) {
  const { root, save, dispose: remove } = routerReviewApp('installed');
  dispose.push(remove);
  save('app.ts', script);
  if (template != null) save('app.html', template);
  if (js != null) {
    save('calls.js', js);
    save('tsconfig.json', JSON.stringify({ compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowJs: true, types: [], strict: true, skipLibCheck: true,
    } }));
  }
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{rootDir: root, projectKey: request.projectKey}] });
  dispose.push(() => runtime.retireWorkspaceIncarnation());
  const { rows, revision } = runtime.routerMigration({ ...request, page: { size: 100 } }).value;
  return {
    rows, runtime,
    plan(anchor: string, source = script) {
      const start = source.indexOf(anchor);
      expect(start).toBeGreaterThanOrEqual(0);
      const file = source === script ? 'app.ts' : source === js ? 'calls.js' : 'app.html';
      const row = rows.find(row => row.source.filePath.endsWith(file)
        && row.source.start >= start && row.source.end <= start + anchor.length);
      expect(row, anchor).toBeDefined();
      return runtime.routerMigrationEdit({ ...request, revision, siteId: row!.siteId }).value;
    },
  };
}

test('recheck actual TS and JS receiver calls, nested options and canLoad return types after replacing one expression', async () => {
  const js = `import { resolve as inject } from '@aurelia/kernel';
import { IRouter as Nav } from '@aurelia/router';
export class Actions {
  static $au = { type: 'custom-element', name: 'action-page', template: 'Actions' };
  router = inject(Nav);
  go() { const target = this.router; return target.load('reports'); }
}
const cache = { load: u => u };
cache.load('reports');`;
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
import { Actions } from './calls';
` + declarations.replace('@route({routes:[', `
@customElement({name:'gate-page',template:'gate'}) class Gate { canLoad = () => 'reports'; }
@customElement({name:'bad-gate',template:'bad'}) class Narrow {
  canLoad(): string { return 'reports'; }
}
@route({routes:[
  {path:'start',component:Gate},
  {path:'bad',component:Narrow},
  {path:'actions',component:Actions},
`).replace('class App {}', `class App {
  router = resolve(IRouter);
  narrow: {load(path: string):unknown} = resolve(IRouter);
  one() { return this.router.load("reports"); }
  two() { return this.router.load({ component: 'items/42' }); }
  three() { return this.narrow.load('reports'); }
  four() { return this.router.load({component: 'items/42', viewport: 'default'}); }
  five() { return this.router.load('item(id=42)'); }
  six() { return this.router.load(['reports']); }
  seven() { return this.router.load('reports?sort=up'); }
  query() { return this.router.load('?sort=up'); }
  literal() { const target = 'reports'; return this.router.load(target); }
}`);
  const { plan } = await open(script, undefined, js);
  for (const [site, expected, source] of [
    ['this.router.load("reports")', '{ component: "reports" }', script],
    ["this.router.load({ component: 'items/42' })", "'items/42'", script],
    ["this.router.load('item(id=42)')", "'items/42'", script],
    ["target.load('reports')", "{ component: 'reports' }", js],
    ["canLoad = () => 'reports'", "({ component: 'reports' })", script],
  ] as const) {
    const result = plan(site, source);
    expect(result, result.reason).toMatchObject({ status: 'proposed', edit: { newText: expected } });
    const row = result.placements[0]!;
    if (site.startsWith('canLoad')) {
      const current = row.before?.destination?.declaration;
      expect(current?.start).toBeGreaterThan(result.edit!.source.end);
      expect(row.editedAfter?.destination?.declaration).toEqual(current);
    }
    expect(row.editedAfter?.address).toBe(row.before?.address);
    expect(row.editedAfter?.destination?.parameters).toEqual(row.before?.destination?.parameters);
  }
  for (const site of ["this.narrow.load('reports')", "canLoad(): string { return 'reports'"]) {
    const refusal = plan(site);
    expect(refusal, site).toMatchObject({ status: 'refused', edit: null, proposalId: null });
    expect(refusal.reason).toMatch(/type|receiver/i);
  }
  for (const site of [
    "this.router.load({component: 'items/42', viewport: 'default'})", "this.router.load(['reports'])",
    "this.router.load('reports?sort=up')", "this.router.load('?sort=up')", 'this.router.load(target)',
  ]) expect(plan(site), site).toMatchObject({ status: 'refused', edit: null });
  expect(plan("cache.load('reports')", js)).toMatchObject({ status: 'refused', edit: null });
}, 180_000);

test('a super call keeps the overridden contextual body reachable under both routed owners', async () => {
  const script = `import { resolve } from '@aurelia/kernel';
import { IContextRouter } from '@aurelia/router';
` + declarations.replace('@route({routes:[', `
class Shared {
  readonly local = resolve(IContextRouter);
  go() { return this.local.load('reports'); }
}
@customElement({name:'north-area', template:'<au-viewport></au-viewport>'})
class North extends Shared {}
@customElement({name:'south-area', template:'<au-viewport></au-viewport>'})
class South extends Shared { go() { return super.go(); } }
@route({routes:[
  {path:'north',component:North,routes:[
    {id:'reports',path:'north-only',component:Archive},
    {id:'current',path:'reports',component:Report}
  ]},
  {path:'south',component:South,routes:[{id:'current',path:'reports',component:Report}]},
`);
  const { plan, rows, runtime } = await open(script);
  expect(rows.filter(row => row.text === "'reports'").map(row => row.owner).sort()).toEqual(['North', 'South']);
  const changedCalls = { ...request, kind: 'imperative', status: 'changed' } as const;
  const north = runtime.routerMigrationSites({ ...changedCalls, owner: 'North' });
  expect(north.value).toMatchObject({
    selected: { rows: 1, sites: 1 },
    rows: [{
      owners: expect.arrayContaining(['North', 'South']),
      counts: { rows: 2, changed: 1, unchanged: 1 }, matching: { rows: 1, changed: 1 },
    }],
  });
  const south = runtime.routerMigrationSites({ ...changedCalls, owner: 'South' });
  expect(south.value).toMatchObject({ rows: [], selected: { rows: 0, sites: 0 } });
  const refusal = plan("this.local.load('reports')");
  expect(refusal).toMatchObject({ status: 'refused', edit: null });
  expect(refusal.placements).toHaveLength(2);
}, 90_000);

test('a change in the inferred return type can break an unedited caller', async () => {
  const app = routerReviewApp('installed');
  dispose.push(app.dispose);
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  bare() { return this.router.load('reports'); }
}`);
  app.save('app.ts', script);
  const consumer = "import type { App } from './app'; export function call(a: App){return a.bare().then(()=>true);}";
  app.save('use.ts', consumer);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projects: [{rootDir: app.root, projectKey: request.projectKey}] });
  dispose.push(() => runtime.retireWorkspaceIncarnation());
  const inspect = () => {
    const { rows, revision } = runtime.routerMigration(request).value;
    const siteId = rows.find(row => row.kind === 'imperative')!.siteId;
    return runtime.routerMigrationEdit({ ...request, revision, siteId }).value;
  };
  expect(inspect()).toMatchObject({ status: 'refused', edit: null, reason: expect.stringMatching(/TypeScript/) });
  app.save('use.ts', consumer.replace('a.bare().then(()=>true)', 'a.bare()'));
  expect(inspect().status).toBe('proposed');
  app.save('use.ts', consumer);
  expect(inspect().status).toBe('refused');
}, 120_000);

test('inherited dispatch cannot assume a base receiver after the derived owner replaces it', async () => {
  const script = `import { resolve } from '@aurelia/kernel';
import { IContextRouter, IRouter } from '@aurelia/router';
` + declarations.replace('@route({routes:[', `
class Shared {
  readonly target: Pick<IRouter, 'load'> = resolve(IRouter);
  go() { return this.target.load('reports'); }
}
@customElement({name:'north-area', template:'north'})
class North extends Shared {}
@customElement({name:'south-area', template:'south'})
class South extends Shared { override readonly target = resolve(IContextRouter); }
@route({routes:[
  {path:'north',component:North}, {path:'south',component:South},
`);
  const { rows, plan } = await open(script);
  expect(rows.find(row => row.owner === 'South')).toMatchObject({
    status: 'unknown', reason: expect.stringMatching(/overridden service/),
  });
  expect(plan("this.target.load('reports')")).toMatchObject({ status: 'refused', edit: null });
}, 90_000);

test('a DI registration inside the containing component can override the app router for a panel', async () => {
  const script = `import { resolve, Registration } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('@route({routes:[', `
@customElement({name:'nested-panel', template:'panel'})
class Panel {
  readonly target = resolve(IRouter);
  cross() { return this.target.load('reports'); }
}
const fake = {load(input:string){ return input.toUpperCase(); }};
@customElement({name:'panel-host', dependencies: [Panel, Registration.instance(IRouter, fake as any)],
  template: '<nested-panel></nested-panel>'})
class Host {}
@route({routes:[
  {path:'panel',component:Host},
`);
  const { rows, plan } = await open(script);
  expect(rows.find(row => row.owner === 'Panel')).toMatchObject({
    status: 'unknown', reason: expect.stringMatching(/provider|registry/),
  });
  expect(plan("this.target.load('reports')")).toMatchObject({ status: 'refused', edit: null });
  // This registry is not in the host of the independent root link.
  expect(rows.find(row => row.text === 'load="reports"')?.status).toBe('changed');
}, 90_000);

test('a named parent outlet makes the written prefix uncertain independently of the visible link', async () => {
  const script = declarations.replace('@route({routes:[', `
@customElement({name:'north-area', template:'<a load="reports">Reports</a><au-viewport></au-viewport>'})
class North {}
@route({routes:[
  {path:'north',component:North,routes:[
    {id:'reports',path:'north-only',component:Archive},
    {id:'current',path:'reports',component:Report}
  ]},
`);
  const { rows, plan } = await open(script, '<au-viewport name="main"></au-viewport>');
  expect(rows[0]).toMatchObject({
    status: 'unknown',
    before: { href: '/north/reports', address: null, destination: { component: 'Archive' } },
  });
  expect(plan('load="reports"')).toMatchObject({ status: 'refused', edit: null, reason: expect.stringMatching(/ancestor viewport/) });
}, 90_000);
