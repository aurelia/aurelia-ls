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
