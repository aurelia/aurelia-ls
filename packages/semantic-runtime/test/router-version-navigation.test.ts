import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const rc0 = '2.0.0-rc.0';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';

// Shared shell and routed owner; neither class name nor the link spelling
// identifies a placement. In production JIT both /sales and /support show a
// Local target in the old router and Company in RC.2 after a rooted click.
const section = `<a load="/target">Home</a>
<a href="/target">Managed</a>
<a load="target">Here</a>
<a load="../../../target">Root</a>
<au-viewport></au-viewport>`;
const shell = '<a load="sales/item/foo%20bar">Booking</a><au-viewport></au-viewport>';
const script = `import { resolve } from '@aurelia/kernel';
import { route, RouterConfiguration, IRouter, IRouteContext } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
import nested from './section.html';
@customElement({name:'hq-page',template:'Company'}) class Company {}
@customElement({name:'local-page',template:'Local'}) class Local {}
@customElement({name:'item-page',template:'Item'}) class Item {}
@route({routes:[{path:'target',component:Local},{path:'item/:id',component:Item}]})
@customElement({name:'local-section',template:nested}) class Section {
  readonly router=resolve(IRouter); readonly context=resolve(IRouteContext);
  go(){return this.router.load('/target',{context:this.context});}
  global(){return this.router.load('/target');}
  unrelated(){return {load: (x:string) => x}.load('/target');}
}
@route({routes:[{path:'sales',component:Section},{path:'support',component:Section},{path:'target',component:Company}]})
@customElement({name:'hq-app',template}) class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration.customize({basePath:'/'}))
  .app({host:document.body, component:App}).start();`;

test('release reviews follow a contextual link and method per authored mount without changing the live project', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.ts', script);
  app.save('app.html', shell);
  app.save('section.html', section);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: typeof rc0 | typeof rc1 | typeof rc2) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows.filter(r => r.area === 'routing');
    const before = review(rc2);
    expect(before.some(row => row.status === 'changed')).toBe(false);
    for (const target of [rc0, rc1] as const) {
      const rows = review(target);
      const links = rows.filter(r => r.rule === 'router.link' && r.source?.start === section.indexOf('load="/target"')
        && r.source.filePath.endsWith('section.html'));
      expect(links).toHaveLength(2);
      expect(new Set(links.map(row => row.id)).size).toBe(2);
      expect(new Set(links.map(row => row.placement?.key)).size).toBe(2);
      for (const mount of ['sales','support']) {
        const link = links.find(row => row.placement?.label === 'App /' + mount)!;
        expect(link).toMatchObject({ status: 'changed', before: expect.stringContaining('click Company'),
          after: expect.stringContaining('writes /' + mount + '/target') });
        expect(link.after).toContain('Prior href and written URL /target → Company');
        const { start, end } = link.placement!;
        expect(script.slice(start, end)).toBe("{path:'" + mount + "',component:Section}");
        const call = rows.find(row => row.placement?.key === link.placement?.key && row.source?.start === script.indexOf("'/target'"))!;
        expect(call).toMatchObject({ status: 'changed', after: expect.stringContaining('load Local') });
        expect(call.after).toContain('Prior written URL /target → Company');
        expect(call.after).not.toContain('Prior href');
        expect(rows.find(row => row.placement?.key === link.placement?.key
          && row.source?.start === script.indexOf("'/target'", script.indexOf('global()')))?.status).toBe('unchanged');
        expect(rows.find(row => row.placement?.key === link.placement?.key
          && row.source?.start === section.indexOf('load="target"'))?.status).toBe('unchanged');
        const href = rows.find(row => row.placement?.key === link.placement?.key && row.source?.start === section.indexOf('href='))!;
        expect(href.after).toContain('href ' + (target === rc1 ? '/' : '') + mount + '/target;');
        expect(rows.find(row => row.placement?.key === link.placement?.key
          && row.source?.start === section.indexOf('load="..'))?.after).toContain('href /../../target;');
      }
      expect(rows.some(row => row.source?.start === script.lastIndexOf("'/target'"))).toBe(false);
      // #2401: correct click and rendered href are NOT evidence of a good written URL.
      const nested = rows.find(row => row.rule === 'router.link' && row.source?.filePath.endsWith('app.html'))!;
      expect(nested.status).toBe('changed');
      expect(nested.before).toContain('writes /sales/item/foo%20bar if navigation succeeds; reload → Item id=foo bar');
      expect(nested.after).toContain('href /sales/item/foo%20bar; click Item id=foo bar');
      expect(nested.after).toContain(target === rc0 ? 'writes /sales/i/item/foo%20bar' : 'writes /sales/item/foo%20bar/item/foo%20bar');
      expect(nested.after).not.toContain('reload → Item');
    }
    expect(review(rc2)).toEqual(before);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('replay keeps earlier href and written URL distinct, does not navigate a generator, and retires stale targets', async () => {
  const app = linkedRouterReviewApp();
  const source = script.replace("{path:'target',component:Company}",
    "{id:'target',path:'archive',component:Company},{id:'current',path:'target',component:Item}")
    .replace('class App {}', `class App {
      router = resolve(IRouter);
      generated() {return this.router.generatePath('target');}
    }`);
  const markup = '<a load="target">Offer</a><au-viewport></au-viewport>';
  app.save('app.ts', source);
  app.save('app.html', markup);
  app.save('section.html', '<au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const request = { projectKey, compareTo: 'redesign-2595-a46dfd2565' as const };
    const rows = () => assessFrameworkMigration(runtime.frameworkReport(request)).rows;
    const first = rows();
    const link = first.find(r => r.rule === 'router.link' && r.source?.filePath.endsWith('app.html'))!;
    expect(link.before).toContain('href /target; click Company');
    expect(link.after).toContain('copy → Item');
    expect(link.after).toContain('Prior written URL /archive → Company');
    const generator = first.find(row => row.source?.start === source.indexOf("'target'", source.indexOf('generated()')))!;
    expect(generator.after).toContain('Generates');
    expect(generator.after).not.toContain('Prior ');
    // Same authored link, different prior address after an unedited
    // dependency changes. Do not retain it across reads or mutate first.
    app.save('app.ts', source.replace("path:'archive'", "path:'previous'"));
    const changed = rows().find(row => row.rule === 'router.link' && row.source?.filePath.endsWith('app.html'))!;
    expect(changed.after).toContain('Prior written URL /previous → Company');
    expect(changed.after).not.toContain('/archive');
    expect(link.after).not.toContain('/previous');
    app.save('app.ts', source);
    expect(rows()).toEqual(first);
    // Same component, address and explicit identity. Opening the address
    // selects a different mount on the active release, not on the snapshot.
    const shared = source.replace("path:'archive',component:Company", "path:'archive',component:Item")
      .replace('generated() {', "show() { return this.router.load({component:'current'}); } generated() {");
    app.save('app.ts', shared);
    const reopened = rows().find(row => row.source?.start === shared.indexOf("{component:'current'}"))!;
    expect(reopened.status).toBe('changed');
    expect(reopened.before).toContain('reload → Item (different mount, id "target")');
    expect(reopened.after).not.toContain('different mount');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('returning to older location handling can reinterpret a saved URL twice, not just remove its base once', async () => {
  const app = linkedRouterReviewApp();
  const source = script.replace("{path:'target',component:Company}",
    "{path:'apple',component:Company},{path:'le',component:Item}").replace("basePath:'/'", "basePath:'/app/'");
  app.save('app.ts', source);
  app.save('section.html', '<au-viewport></au-viewport>');
  app.save('app.html', '<a load="/apple">Apple</a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    for (const compareTo of [rc0, rc1] as const) {
      const { rows } = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }));
      const row = rows.find(row => row.rule === 'router.link')!;
      expect(row.before).toContain('href /app/apple; click Company');
      expect(row.after).toContain('href /app/le; click Item');
      expect(row.after).toContain('Prior href and written URL /app/apple → Item');
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('eager recognition ranks the entire chain instead of swallowing a child as a parameter', async () => {
  const app = linkedRouterReviewApp();
  const source = script.replace("{path:'sales',component:Section}", "{path:['sales','sales/:id'],component:Section}")
    .replace("{basePath:'/'}", "{useEagerLoading:true}");
  app.save('app.ts', source);
  app.save('section.html', '<au-viewport></au-viewport>');
  app.save('app.html', '<a load="sales/target">Child</a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const opened = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    expect(opened.emission.routeRecognition.readRecognizedRoutes().map(row => row.path)).toEqual(['sales','target']);
    expect(opened.emission.routeTree.readRouteNodes().filter(row => row.parent).map(row => row.component?.localName))
      .toEqual(['Section','Local']);
    const review = (compareTo: typeof rc0 | typeof rc1) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows;
    const old = review(rc0);
    expect(old.find(row => row.rule === 'router.eager-loading')).toMatchObject({
      status: 'changed', after: expect.stringContaining('unsupported'),
    });
    expect(old.find(row => row.rule === 'router.link')).toMatchObject({
      status: 'changed', before: expect.stringContaining('click Local'), after: expect.stringContaining('click Section id=target'),
    });
    expect(review(rc1).find(row => row.rule === 'router.link')?.status).toBe('unchanged');
    app.save('app.ts', source.replace('useEagerLoading:true', 'useEagerLoading:false'));
    expect(review(rc0).find(row => row.rule === 'router.link')).toMatchObject({
      status: 'unchanged', before: expect.stringContaining('click Section id=target'),
    });
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('a named import can lose its API before any click; an unrelated service does not', async () => {
  const app = linkedRouterReviewApp();
  const source = script.replace('IRouter, IRouteContext', 'IRouter, IRouteContext, IContextRouter as Context')
    .replace('go(){', "ctx = resolve(Context); scoped(){return this.ctx.load('target');} go(){")
    + "\nimport { IContextRouter as Unrelated } from './mock';";
  app.save('app.ts', source);
  app.save('mock.ts', 'export const IContextRouter = 1;');
  app.save('section.html', section);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const compare = (compareTo: typeof rc0 | typeof rc1) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows.filter(r => r.rule === 'router.context');
    const old = compare(rc0);
    expect(old.find(row => row.source?.start === source.indexOf('IContextRouter'))).toMatchObject({
      status: 'changed', after: expect.stringContaining('No IContextRouter export'),
    });
    expect(old.some(row => row.source?.start === source.lastIndexOf('IContextRouter'))).toBe(false);
    expect(compare(rc1).some(row => row.status === 'changed')).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('a hash under a deployment base, disabled href and a custom receiver have independent consequences', async () => {
  const app = linkedRouterReviewApp();
  const source = script
    .replace("{path:'sales',component:Section}", "{path:'',component:Section}")
    .replace("{basePath:'/'}", "{basePath:'/book/', useUrlFragmentHash:true, useHref:false}")
    .replace('@route({routes:[', "@customElement({name:'ticket-link',template:'Ticket'}) class Ticket {href='';}\n@route({routes:[")
    .replace('StandardConfiguration,RouterConfiguration.customize', 'StandardConfiguration,Ticket,RouterConfiguration.customize')
    .replace('class App {}', `class App {
      router = resolve(IRouter);
      go() { return this.router.load('/target?via=a%20b',{queryParams:{z:'q &r'}}); }
    }`);
  app.save('app.ts', source);
  app.save('section.html', '<au-viewport></au-viewport>');
  const markup = '<a as-element="ticket-link" load="target">Ticket</a>\n<a href="target">Native</a>\n<au-viewport></au-viewport>';
  app.save('app.html', markup);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const compare = (compareTo: typeof rc0 | typeof rc1) =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows;
    const old = compare(rc0);
    expect(old.find(row => row.rule === 'router.hash-root')).toMatchObject({
      status: 'changed', after: expect.stringContaining('AUR3500'),
    });
    expect(old.find(row => row.rule === 'router.empty-parent')?.status).toBe('changed');
    expect(old.find(row => row.rule === 'router.load-receiver')).toMatchObject({
      status: 'changed', after: expect.stringContaining('instruction tree'),
    });
    expect(old.find(row => row.rule === 'router.link' && row.source?.start === markup.indexOf('load='))?.status).toBe('unknown');
    expect(old.find(row => row.rule === 'router.link' && row.source?.start === markup.indexOf('href='))).toMatchObject({
      status: 'changed', before: expect.stringContaining('/book/#/target'), after: expect.stringContaining('writes /#/target'),
    });
    expect(old.find(row => row.source?.start === source.indexOf("'/target?via"))).toMatchObject({
      status: 'unchanged', after: expect.stringContaining('/book/#/target?via=a+b&z=q+%26r'),
    });
    const middle = compare(rc1);
    expect(middle.find(row => row.rule === 'router.load-receiver')?.status).toBe('unchanged');
    expect(middle.find(row => row.rule === 'router.hash-root')?.status).toBe('changed');
    app.save('app.ts', source.replace("'/book/'", "'/'"));
    expect(compare(rc1).find(row => row.rule === 'router.hash-root')?.source).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);
