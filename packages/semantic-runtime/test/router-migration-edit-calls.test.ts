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
    rows,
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
  const { plan, rows } = await open(script);
  expect(rows.filter(row => row.text === "'reports'").map(row => row.owner).sort()).toEqual(['North', 'South']);
  const refusal = plan("this.local.load('reports')");
  expect(refusal).toMatchObject({ status: 'refused', edit: null });
  expect(refusal.placements).toHaveLength(2);
}, 90_000);
