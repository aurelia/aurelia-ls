import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE, LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const prelude = `import { resolve } from '@aurelia/kernel';
import { route, RouterConfiguration, IRouter, IRouteContext } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
import nested from './section.html';
@customElement({name:'archive-view',template:'Archive'}) class Archive {}
@customElement({name:'reports-view',template:'Reports'}) class Reports {}
@customElement({name:'account-view',template:'Account'}) class Account {}
`;
const start = 'new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();';
const collision = "{id:'reports',path:'archive',component:Archive},{id:'today',path:'reports',component:Reports}";
const unique = "{id:'audit',path:'reports',component:Account}";
const viewport = '<au-viewport></au-viewport>';
const target = FREEZE_PROFILE;

// In the browser the overwritten context starts at the app root. The
// original string opens Account under both profiles. Switching it to an
// identity for the local Archive fails there with AUR3405 on the freeze.
test('a host binding defeats the injected context or receiver even through an alias and a base class', async () => {
  const app = linkedRouterReviewApp();
  const script = prelude + `
    class Base {
      readonly router = resolve(IRouter);
      context = resolve(IRouteContext);
      open() { const origin = this.context; return this.router.load('reports', {context:origin}); }
    }
    @customElement({name:'shared-nav',template:'Navigate',
      bindables:{context:{attribute:'use-context'},router:{},caption:{}}})
    class Nav extends Base {}
    @route({routes:[${collision}]})
    @customElement({name:'layout-view',template:nested,dependencies:[Nav]})
    class Layout { readonly context = resolve(IRouteContext); other = { load() {} }; }
    @route({routes:[${unique},{path:'users',component:Layout}]})
    @customElement({name:'root-app',template}) class App {}
  ` + start;
  app.save('app.ts', script);
  app.save('app.html', viewport);
  const host = (input: string) => app.save('section.html', '<shared-nav ' + input + '></shared-nav>' + viewport);
  host('caption="View"');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (pin: typeof target | typeof LATEST_ROUTER_MIGRATION_TARGET = target) => {
      const { revision, rows } = runtime.routerMigration({ projectKey, target: pin }).value;
      const row = rows.find(row => row.text === "'reports'")!;
      return { row, request: { projectKey, target: pin, revision, siteId: row.siteId } };
    };
    const original = review();
    expect(original.row.before?.address).toBe('/users/archive');
    expect(runtime.routerMigrationEdit(original.request).value.status).toBe('proposed');
    host('use-context.bind="context.root"');
    expect(runtime.routerMigrationEdit(original.request).value.status).toBe('stale');
    for (const pin of [target, LATEST_ROUTER_MIGRATION_TARGET]) {
      const { row, request } = review(pin);
      expect(row).toMatchObject({
        status: 'unknown', reason: expect.stringContaining('context'), before: null, after: null, alternatives: [],
      });
      expect(runtime.routerMigrationEdit(request).value).toMatchObject({ status: 'refused', edit: null });
    }
    host('router.bind="other"');
    expect(review().row).toMatchObject({ status: 'unknown', reason: expect.stringContaining('“router”') });
    host('');
    expect(runtime.routerMigrationEdit(review().request).value.status).toBe('proposed');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 180_000);

// In both literal and constructor cases the second link opens Account
// before and after the upgrade, until an unsafe explicit id looks through
// the parent and selects Archive. Direct child placement alone misses it.
test('a shared link may have a second composed host; do not extend the edit beyond proved placements', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.ts', prelude + `
    @customElement({name:'shared-nav',template:'<a load="reports">Go</a>'}) class Nav {}
    @customElement({name:'wrapped-nav',template:'<shared-nav></shared-nav>',dependencies:[Nav]}) class Wrapper {}
    @customElement({name:'unrelated-help',template:'Help'}) class Help {}
    @route({routes:[${unique}]})
    @customElement({name:'layout-view',template:nested,dependencies:[Nav,Wrapper,Help]})
    class Layout { readonly widget = Nav; readonly showNav = true; }
    @route({routes:[${collision},{path:'users',component:Layout}]})
    @customElement({name:'root-app',template,dependencies:[Nav]}) class App {}
  ` + start);
  app.save('app.html', '<shared-nav></shared-nav>' + viewport);
  const host = (element: string) => app.save('section.html', element + viewport);
  const compose = (source: string) => host('<au-compose ' + source + '></au-compose>');
  compose('component="unrelated-help"');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => {
      const { revision, rows } = runtime.routerMigration({ projectKey, target }).value;
      const row = rows.find(row => row.text === 'load="reports"')!;
      return { rows, request: { projectKey, target, revision, siteId: row.siteId } };
    };
    const original = review();
    expect(runtime.routerMigrationEdit(original.request).value.status).toBe('proposed');
    for (const component of [
      'component="shared-nav"', 'component.bind="widget"', 'component="wrapped-nav"',
      'component.bind="showNav ? \'shared-nav\' : \'unrelated-help\'"',
    ]) {
      compose(component);
      const { rows, request } = review();
      expect(rows.find(row => row.text === 'load="reports"'), component).toMatchObject({
        status: 'unknown', reason: expect.stringContaining('au-compose'), alternatives: [],
      });
      expect(runtime.routerMigrationEdit(request).value.status).toBe('refused');
    }
    expect(runtime.routerMigrationEdit(original.request).value.status).toBe('stale');
    host('<shared-nav></shared-nav>');
    const direct = review();
    expect(direct.rows.map(r => r.status).sort()).toEqual(['changed', 'unchanged']);
    expect(runtime.routerMigrationEdit(direct.request).value.status).toBe('refused');
    host('<wrapped-nav></wrapped-nav>');
    const indirect = review();
    expect(indirect.rows.map(r => r.placement)).toEqual(expect.arrayContaining(['App /', 'App /users']));
    expect(runtime.routerMigrationEdit(indirect.request).value.status).toBe('refused');
    compose('component="unrelated-help"');
    expect(runtime.routerMigrationEdit(review().request).value.status).toBe('proposed');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 240_000);

// A late .get() reads the container left by the parent, not necessarily
// the one resolve(IContainer) supplied while constructing this component.
test('container calls follow host inputs on the router and context without losing pre-binding captures', async () => {
  const app = linkedRouterReviewApp();
  const script = prelude.replace('import { resolve }', 'import { resolve, IContainer }') + `
    @customElement({name:'shared-nav',template:'Navigate',bindables:['provider']})
    class Nav {
      readonly provider = resolve(IContainer);
      readonly router = this.provider.get(IRouter);
      readonly context = resolve(IRouteContext);
      direct() { return this.provider.get(IRouter).load('reports', {context:this.context}); }
      alias() { const router = this.provider.get(IRouter); return router.load('reports', {context:this.context}); }
      contextual() { return this.router.load('reports', {context:this.provider.get(IRouteContext)}); }
      captured() { return this.router.load('reports', {context:this.context}); }
    }
    @route({routes:[${collision}]})
    @customElement({name:'layout-view',template:nested,dependencies:[Nav]})
    class Layout {
      readonly context = resolve(IRouteContext);
      readonly router = resolve(IRouter);
      readonly other = {get:(key: unknown) => key===IRouteContext
        ? this.context.root : {load:(target:string) => this.router.load(target)}};
    }
    @route({routes:[${unique},{path:'users',component:Layout}]})
    @customElement({name:'root-app',template}) class App {}
  ` + start;
  app.save('app.ts', script);
  app.save('app.html', viewport);
  const local = '<shared-nav></shared-nav>' + viewport;
  app.save('section.html', local);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => {
      const { revision, rows } = runtime.routerMigration({ projectKey, target }).value;
      const calls = rows.filter(row => row.text === "'reports'").sort((a, b) => a.source.start - b.source.start);
      expect(calls).toHaveLength(4);
      return calls.map(row => ({ row, request: { projectKey, target, revision, siteId: row.siteId } }));
    };
    const clean = review();
    expect(clean.every(({ row }) => row.status === 'changed')).toBe(true);
    expect(runtime.routerMigrationEdit(clean[0]!.request).value.status).toBe('proposed');
    app.save('section.html', '<shared-nav provider.bind="other"></shared-nav>' + viewport);
    expect(runtime.routerMigrationEdit(clean[0]!.request).value.status).toBe('stale');
    const changed = review();
    for (const { row, request } of changed.slice(0, 3)) {
      expect(row).toMatchObject({ status: 'unknown', reason: expect.stringContaining('“provider”'), before: null, after: null });
      expect(runtime.routerMigrationEdit(request).value).toMatchObject({ status: 'refused', edit: null });
    }
    expect(runtime.routerMigrationEdit(changed[3]!.request).value.status).toBe('proposed');
    app.save('section.html', local);
    expect(runtime.routerMigrationEdit(review()[0]!.request).value.status).toBe('proposed');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 180_000);
