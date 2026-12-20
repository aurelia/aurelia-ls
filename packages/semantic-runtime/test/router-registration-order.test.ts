import { appendFileSync, cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { copiedRouterReviewApp, declarations, linkedRouterReviewApp } from './support/router-review-app.js';

const start = declarations.slice(0, declarations.indexOf('new Aurelia()'));
const setup = 'new Aurelia().register(StandardConfiguration,RouterConfiguration)';
const mount = '.app({host:document.body, component:App})';
const legacy = '.register(oldURLs)';
const imported = "import { LegacyUrlSyntax as oldURLs } from '@aurelia/router';\n";

// Keep the declaration double isolated. The active profile is explicit;
// no inference from the package version or execution of the project.
function registrationApp() {
  const app = copiedRouterReviewApp();
  app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  app.save('app.html', '<a load="reports">Open</a><au-viewport></au-viewport>');
  return app;
}

function declareLegacy(router: string) {
  appendFileSync(path.join(router, 'dist/types/index.d.ts'),
    '\nexport declare const LegacyUrlSyntax: { register(container: unknown): void };\n');
}

test('only registration before app() supplies the entry grammar captured by the router', async () => {
  const app = registrationApp();
  declareLegacy(app.router);
  const install = (steps: string) => app.save('app.ts', imported + start + setup + steps + '.start();');
  install(legacy + mount);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => runtime.routerMigration({ projectKey, target: FREEZE_PROFILE }).value;
    const early = review();
    expect(early.rows[0]?.before).toMatchObject({
      href: '/reports', destination: { component: 'Report' }, address: '/reports',
      copied: { component: 'Archive' }, reload: { component: 'Archive' },
    });
    install(mount + legacy);
    const late = review();
    expect(late.revision).not.toBe(early.revision);
    expect(late.rows[0]?.before).toMatchObject({
      href: '/reports', destination: { component: 'Report' }, address: '/reports',
      copied: { component: 'Report' }, reload: { component: 'Report' },
    });
    expect(late.rows[0]?.before?.summary).not.toContain('LegacyUrlSyntax is registered for URL entry');
    expect(late.rows[0]?.legacy?.reload?.component).toBe('Archive');
    install(mount); // An import without registration cannot opt in.
    expect(review().rows[0]?.before?.reload?.component).toBe('Report');
    install(legacy + mount);
    expect(review().rows).toEqual(early.rows);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('legacy registration requires a runtime export on the same router instance', async () => {
  const app = registrationApp();
  const inner = path.join(app.root, 'branch/node_modules/@aurelia/router');
  mkdirSync(inner, { recursive: true });
  cpSync(app.router, inner, { recursive: true });
  declareLegacy(inner);
  app.save('branch/entry.ts', "export { LegacyUrlSyntax as oldURLs } from '@aurelia/router';");
  const script = start + setup + legacy + mount + '.start();';
  app.save('app.ts', imported + script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => runtime.routerMigration({ projectKey, target: FREEZE_PROFILE }).value.rows[0];
    expect(review()).toMatchObject({ status: 'unknown', reason: expect.stringContaining('LegacyUrlSyntax') });
    app.save('app.ts', "import { oldURLs } from './branch/entry';\n" + script);
    expect(review()).toMatchObject({ status: 'unknown', reason: expect.stringContaining('router instance') });
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('location and options depend on the winning resolver and the app creation boundary', async () => {
  const app = linkedRouterReviewApp();
  const bootstrap = `import { ILocationManager as LocationKey, ServerLocationManager, IRouterOptions } from '@aurelia/router';
    import { Registration } from '@aurelia/kernel';
    const manager = new ServerLocationManager('/start', '/custom');
    const ILocationManager = Symbol('ILocationManager');
    const IBaseHref = Symbol('IBaseHref');
  `;
  const install = (steps: string) => app.save('app.ts', bootstrap + start + steps + '.start();');
  install(setup + '.register(Registration.instance(LocationKey,manager))' + mount);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => {
      const { revision, rows } = runtime.routerMigration({ projectKey, target: FREEZE_PROFILE }).value;
      const row = rows.find(row => row.text === 'load="reports"')!;
      return { row, request: { projectKey, target: FREEZE_PROFILE, revision, siteId: row.siteId } } as const;
    };
    const first = review();
    expect(first.row).toMatchObject({ status: 'unknown', reason: expect.stringContaining('ILocationManager') });
    expect(runtime.routerMigrationEdit(first.request).value.status).toBe('refused');
    install('new Aurelia().register(StandardConfiguration,Registration.instance(IRouterOptions,{}),RouterConfiguration)' + mount);
    expect(review().row).toMatchObject({ status: 'unknown', reason: expect.stringContaining('IRouterOptions') });
    install('const au = new Aurelia().register(StandardConfiguration); au' + mount + '; au.register(RouterConfiguration)');
    expect(review().row).toMatchObject({ status: 'unknown', reason: expect.stringContaining('after app()') });
    install(setup + '.register(Registration.instance(IRouterOptions,{}),Registration.instance(ILocationManager,manager),'
      + 'Registration.instance(IBaseHref,manager))' + mount);
    expect(review().row).toMatchObject({
      status: 'changed', before: { address: '/archive' }, after: { address: '/reports' },
    });
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

// With inherited container input the original goes to Account on RC.2.
// The explicit id for the local Archive instead fails at the root on
// the freeze (AUR3405). A readonly TS field is still writable by a host.
test('a late service lookup needs the effective component inputs, not only its own class fields', async () => {
  const app = linkedRouterReviewApp();
  const setup = (metadata: string, captured = false) => `
    import { IContainer, resolve } from '@aurelia/kernel';
    import { route, RouterConfiguration, IRouter, IRouteContext } from '@aurelia/router';
    import { Aurelia, StandardConfiguration, customElement, bindable, CustomElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import nested from './section.html';
    @customElement({name:'archive-view',template:'Archive'}) class Archive {}
    @customElement({name:'reports-view',template:'Reports'}) class Reports {}
    @customElement({name:'account-view',template:'Account'}) class Account {}
    class Base { @bindable id = 1; }
    ${metadata}
    class Middle extends Base {}
    @customElement({name:'shared-nav',template:'<button click.trigger="open()">Go</button>'})
    class Nav extends Middle {
      readonly container = resolve(IContainer);
      readonly context = resolve(IRouteContext);
      ${captured ? 'readonly router = this.container.get(IRouter);' : ''}
      open() { return ${captured ? 'this.router' : 'this.container.get(IRouter)'}.load('reports',{context:this.context}); }
    }
    @route({routes:[{id:'reports',path:'archive',component:Archive},{id:'today',path:'reports',component:Reports}]})
    @customElement({name:'layout-view',template:nested,dependencies:[Nav]})
    class Layout {
      readonly router = resolve(IRouter);
      other = {get: () => ({load: (route: string) => this.router.load(route)})};
    }
    @route({routes:[{id:'audit',path:'reports',component:Account},{path:'users',component:Layout}]})
    @customElement({name:'root-app',template}) class App {}
    new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();
  `;
  const host = (attribute: string) => app.save('section.html',
    '<shared-nav ' + attribute + '></shared-nav><au-viewport></au-viewport>');
  const control = 'class Sibling extends Base { container = null; }';
  const inline = 'CustomElement.define({name:"x-base",Type:Base,bindables:["container"]});';
  host('container.bind="other"');
  app.save('app.html', '<au-viewport></au-viewport>');
  app.save('app.ts', setup(control));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = () => {
      const { revision, rows } = runtime.routerMigration({ projectKey, target: FREEZE_PROFILE }).value;
      const row = rows.find(row => row.text === "'reports'")!;
      return { row, request: { projectKey, target: FREEZE_PROFILE, revision, siteId: row.siteId } } as const;
    };
    const positive = review();
    expect(positive.row.before?.address).toBe('/users/archive');
    expect(runtime.routerMigrationEdit(positive.request).value.status).toBe('proposed');
    for (const metadata of [
      inline,
      'CustomElement.annotate(Base, "bindables", {container:true}, null!);',
      'class Sibling extends Base {} CustomElement.define({name:"x-peer",bindables:["container"]},Sibling);',
      '@customElement("x-peer") class Sibling extends Base { @bindable container = null; }',
    ]) {
      app.save('app.ts', setup(metadata));
      const changed = review();
      expect(changed.row, metadata).toMatchObject({
        status: 'unknown', reason: expect.stringContaining('container'), alternatives: [],
      });
      expect(runtime.routerMigrationEdit(changed.request).value.status).toBe('refused');
    }
    expect(runtime.routerMigrationEdit(positive.request).value.status).toBe('stale');
    app.save('app.ts', setup(inline, true));
    expect(runtime.routerMigrationEdit(review().request).value.status).toBe('proposed');
    app.save('app.ts', setup(inline));
    host('id.bind="7"');
    expect(runtime.routerMigrationEdit(review().request).value.status).toBe('proposed');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 180_000);
