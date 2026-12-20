import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const prelude = `import { resolve } from '@aurelia/kernel';
import { route, RouterConfiguration, IRouter, IRouteContext } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({name:'ticket-view',template:'Ticket'}) class Ticket {}
@customElement({name:'archive-view',template:'Archive'}) class Archive {}
`;
const start = 'new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();';
const viewport = '<au-viewport></au-viewport>';
async function fixture(source: string, markup = viewport) {
  const app = linkedRouterReviewApp();
  app.save('app.html', markup);
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const { rows } = runtime.routerMigration({ projectKey, target: FREEZE_PROFILE, page: { size: 50 } }).value;
  return { runtime, projectKey, rows, at: (text: string, op = 'load') => {
    const row = rows.find(row => row.text === text && row.operation === op);
    if (!row) throw new Error('Expected ' + op + ' call at ' + text);
    return row;
  }, close() { runtime.retireWorkspaceIncarnation(); app.dispose(); } };
}

test('invalid object shapes, array mutation and decoded component data are different from call-site type acceptance', async () => {
  const t = await fixture(prelude + `
    @route({routes:[{id:'desk',path:'x',component:Ticket},{id:'ticket',path:'ticket/:id',component:Archive}]})
    @customElement({name:'root-app',template}) class App {
      readonly r = resolve(IRouter);
      a(){ return this.r.load({component:'desk',path:'x'}); }
      b(){ return this.r.load({route:'other',component:'desk'}); }
      c(){ return this.r.load({}); }
      d(){ return this.r.load({path:'x',children:[]}); }
      e(){ return this.r.load({path:'?page=2',viewport:'inner'}); }
      f(){ return this.r.generatePath(Object.freeze(['x'])); }
      g(){ return this.r.generatePath(['x']); }
      h(){ const shared=['x']; this.r.generatePath(shared); return this.r.load(shared); }
      i(){ return this.r.load({component:'ticket',params:{id:'a%2Fb'}}); }
      j(){ return this.r.load('ticket/a%2Fb'); }
      k(){ return this.r.load({component:'ticket',params:{id:'100%'}}); }
      dynamic(x: string){return this.r.load({component:'desk',path:x});}
      fake(Object:{freeze(v:string[]):string[]}){return this.r.generatePath(Object.freeze(['y']));}
    }
  ` + start, `<a load="route: ticket; params.bind: {id:'a%2Fb'}">Encoded</a>` + viewport);
  try {
    const active = await t.runtime.openApp({ projectKey: t.projectKey, analysisDepth: 'binding-observation' });
    const [ticket] = active.emission.routeRecognition.readRecognizedRoutes();
    expect(ticket?.parameters.find(param => param.name === 'id')?.value).toBe('a/b');
    for (const text of ["{component:'desk',path:'x'}", "{route:'other',component:'desk'}"]) {
      expect(t.at(text)).toMatchObject({ status: 'changed', before: { address: '/x' },
        after: { disposition: 'rejected', summary: expect.stringContaining('AUR3400') }, alternatives: [] });
    }
    for (const text of ['{}', "{path:'x',children:[]}", "{path:'?page=2',viewport:'inner'}"]) {
      expect(t.at(text)).toMatchObject({ status: 'changed', before: { disposition: 'throws' },
        after: { disposition: 'rejected', summary: expect.stringContaining('AUR3400') } });
    }
    expect(t.at("Object.freeze(['x'])", 'generatePath')).toMatchObject({
      status: 'changed', before: { disposition: 'throws', summary: expect.stringContaining('TypeError') },
      after: { address: 'x', disposition: 'generated', destination: null, reload: null },
    });
    expect(t.at("['x']", 'generatePath')).toMatchObject({
      status: 'changed', before: { address: 'x', summary: expect.stringContaining('rewritten') },
      after: { address: 'x', summary: expect.stringContaining('preserved') },
    });
    expect(t.at('shared', 'generatePath')).toMatchObject({ status: 'unknown', reason: expect.stringContaining('reused') });
    expect(t.at('shared').status).toBe('unknown');
    expect(t.at("Object.freeze(['y'])", 'generatePath').status).toBe('unknown');
    expect(t.at("{component:'desk',path:x}").status).toBe('unknown');
    expect(t.at("{component:'ticket',params:{id:'a%2Fb'}}")).toMatchObject({
      status: 'changed', before: { destination: { parameters: { id: 'a/b' } }, reload: { parameters: { id: 'a%2Fb' } } },
      after: { destination: { parameters: { id: 'a%2Fb' } }, address: '/ticket/a%252Fb' },
    });
    expect(t.at("'ticket/a%2Fb'")).toMatchObject({
      status: 'unchanged', after: { destination: { parameters: { id: 'a/b' } }, address: '/ticket/a%2Fb' },
    });
    expect(t.at("{component:'ticket',params:{id:'100%'}}").after?.address).toBe('/ticket/100%25');
  } finally { t.close(); }
}, 90_000);

test('HTML anchors, image maps, SVG links and same-document resources do not all own router clicks', async () => {
  const t = await fixture(prelude + `
    @route({routes:[{id:'desk',path:'x',component:Ticket},{id:'new',path:'desk',component:Archive}]})
    @customElement({name:'root-app',template}) class App {}
  ` + start, `<area href="desk"><a href="desk">Main</a><svg><use href="#icon"></use><a href="desk">SVG</a></svg>
    <button load="desk">Go</button>
    <A HrEf="desk">Main</A><AREA HREF="desk"><svg><A HREF="desk">SVG</A></svg>
    <A load="desk">Click</A><a href="desk" TaRgEt="_blank">New</a><A load="desk" TARGET="_blank">New</A>
    <A href="desk" TARGET="_self">Same</A><a load="desk" DoWnLoAd>Save</a>` + viewport);
  try {
    const [area, link, reference, svg, button, capital, map, vector, managed, targetHref, targetLoad, self, download] = t.rows;
    for (const row of [area, svg]) {
      expect(row).toMatchObject({ status: 'unchanged', alternatives: [],
        before: { destination: null, address: null, href: '/desk' },
        after: { destination: null, address: null, href: '/desk', summary: expect.stringContaining('No router click') },
      });
    }
    expect(reference).toMatchObject({ status: 'changed', before: { href: '/#icon' }, after: { href: '#icon', destination: null } });
    for (const row of [link, button]) {
      expect(row).toMatchObject({ status: 'changed', before: { address: '/x' }, after: { address: '/desk' } });
    }
    expect(button?.after?.href).toBeNull();
    for (const row of [capital, managed, self]) {
      expect(row).toMatchObject({ status: 'changed', before: { href: '/desk', address: '/x' },
        after: { href: '/desk', address: '/desk' } });
    }
    for (const row of [map, vector]) {
      expect(row).toMatchObject({ status: 'unchanged', after: { href: '/desk', destination: null } });
    }
    for (const row of [targetHref, targetLoad, download]) {
      expect(row).toMatchObject({ status: 'unknown', after: { destination: null, summary: expect.stringContaining('browser') } });
    }
  } finally { t.close(); }
}, 90_000);

test('a viewport on a path selects its first receiving parent and generation does not establish a receiving host', async () => {
  const t = await fixture(prelude + `
    @route({routes:[{id:'start',path:'leaf',component:Ticket}]})
    @customElement({name:'folder-view',template:'<au-viewport name="inner"></au-viewport>'}) class Folder {}
    @route({routes:[{id:'folder',path:'folder',component:Folder}]})
    @customElement({name:'root-app',template}) class App {
      readonly r = resolve(IRouter);
      wrong(){return this.r.load({path:'folder/leaf',viewport:'inner'});}
      generated(){return this.r.generatePath({path:'folder/leaf',viewport:'inner'});}
      right(){return this.r.load({route:'folder',children:[{path:'leaf',viewport:'inner'}]});}
      bare(){return this.r.load({path:'folder/leaf'});}
      child(){return this.r.load({route:'folder',children:['leaf']});}
      named(){return this.r.load({route:'folder',children:['start']});}
    }
  ` + start);
  try {
    const path = "{path:'folder/leaf',viewport:'inner'}";
    expect(t.at(path).after).toMatchObject({
      address: null, destination: null, disposition: 'rejected', summary: expect.stringContaining('AUR3174'),
    });
    expect(t.at(path, 'generatePath').after).toMatchObject({ disposition: 'generated', address: 'folder/leaf', destination: null });
    for (const call of [
      "{route:'folder',children:[{path:'leaf',viewport:'inner'}]}", "{path:'folder/leaf'}", "{route:'folder',children:['start']}",
    ]) {
      expect(t.at(call).after).toMatchObject({
        address: '/folder/leaf', destination: { component: 'Ticket', viewport: 'inner' }, reload: { component: 'Ticket' },
      });
    }
    expect(t.at("{route:'folder',children:['leaf']}").after?.summary).toContain('AUR3405');
  } finally { t.close(); }
}, 90_000);

test('child-generated query parameters and the parent query travel in different trees for a contextual load', async () => {
  const t = await fixture(prelude + `
    @route({routes:[{id:'tab',path:'tab',component:Ticket}]})
    @customElement({name:'detail-view',template:'<au-viewport></au-viewport>'}) class Detail {}
    @route({routes:[{id:'detail',path:'item/:id',component:Detail}]})
    @customElement({name:'orders-view',template:'<au-viewport></au-viewport>'}) class Orders {
      readonly router = resolve(IRouter);
      readonly context = resolve(IRouteContext);
      child(){return this.router.load({component:'detail',params:{id:'7'},children:[{component:'tab',params:{sort:'price'}}]},{context:this.context});}
      parent(){return this.router.load({component:'detail',params:{id:'7',sort:'price'}},{context:this.context});}
    }
    @route({routes:[{path:'orders',component:Orders}]})
    @customElement({name:'root-app',template}) class App {}
  ` + start);
  try {
    expect(t.rows[0]).toMatchObject({
      status: 'changed', before: { address: '/orders/item/7/tab' }, after: { address: '/orders/item/7/tab?sort=price' },
    });
    expect(t.rows[1]).toMatchObject({
      status: 'unchanged', before: { address: '/orders/item/7?sort=price' }, after: { address: '/orders/item/7?sort=price' },
    });
  } finally { t.close(); }
}, 90_000);

test('generation, errors and redirects preserve their distinct reasons on both review surfaces', async () => {
  const t = await fixture(prelude + `
    @customElement({name:'denied-view',template:'Denied'}) class Gate { canLoad(){return '?page=2';} }
    @route({routes:[
      {path:'foo:id/:id',id:'code',component:Ticket},
      {path:'opt/:id?',id:'opt',component:Ticket},
      {path:'filter/:id{{[0-9]+}}',id:'filter',component:Ticket},
      {path:'one',id:'duplicate',component:Ticket},{path:'two',id:'duplicate',component:Archive},
      {path:'denied',component:Gate}
    ]})
    @customElement({name:'root-app',template}) class App {
      readonly r=resolve(IRouter);
      code(){return this.r.load({component:'code',params:{id:'33'}});}
      pattern(){return this.r.generatePath({component:'filter',params:{id:'33'}});}
      literal(){return this.r.generatePath({path:'items/:id',params:{id:'x(y)!'}});}
    }
  ` + start, `<a load="route: opt">Optional</a><a load="route: missing">Missing</a>
    <a load="route: filter">Incomplete</a><a load="route: duplicate">Duplicate</a>` + viewport);
  try {
    expect(t.at("{component:'code',params:{id:'33'}}")).toMatchObject({
      status: 'changed', before: { address: '/foo33/:id', reload: null },
      after: { address: '/foo:id/33', reload: { parameters: { id: '33' } } },
    });
    expect(t.at("{component:'filter',params:{id:'33'}}", 'generatePath').after?.address).toBe('filter/33');
    expect(t.at("{path:'items/:id',params:{id:'x(y)!'}}", 'generatePath')).toMatchObject({
      after: { address: 'items/x(y)!' }, legacy: { address: 'items/x%28y%29%21' },
    });
    expect(t.at('load="route: opt"')).toMatchObject({ status: 'unchanged', after: { address: '/opt' } });
    const report = t.runtime.frameworkReport({ projectKey: t.projectKey, compareTo: FREEZE_PROFILE }).value;
    for (const [id, code] of [['missing', 'AUR3405'], ['filter', 'AUR3166'], ['duplicate', 'AUR3406']] as const) {
      const row = t.at('load="route: ' + id + '"');
      expect(row.after).toMatchObject({ href: null, summary: expect.stringContaining(code) });
      expect(report.proposed!.observations.find(o => o.rule === 'router.link' && o.start === row.source.start)?.message).toContain(code);
    }
    const guard = t.rows.find(row => row.kind === 'guard')!;
    expect(guard.after?.summary).toContain('Guard redirects start at the root');
    expect(guard.after?.summary).not.toContain('applies a query or fragment alone to the displayed page');
  } finally { t.close(); }
}, 120_000);

test('retained query review is scoped to the matching id/path, not every history write', async () => {
  const script = prelude + `
    @route({routes:[{id:'items',path:'items',component:Ticket},{id:'other',path:'orders',component:Archive}]})
    @customElement({name:'root-app',template}) class App {
      readonly r = resolve(IRouter);
      one(){return this.r.load('items',{queryParams:{page:'1'}});}
      two(){return this.r.load('items',{queryParams:{page:'2'}});}
      orders(){return this.r.load('orders',{queryParams:{page:'2'}});}
    }
  ` + start;
  const t = await fixture(script);
  try {
    expect(t.at("'items'").manualChecks.join(' ')).toContain('ICurrentRoute.query');
    expect(t.at("'orders'").manualChecks.join(' ')).not.toContain('ICurrentRoute.query');
    const changes = t.runtime.frameworkReport({ projectKey: t.projectKey, compareTo: FREEZE_PROFILE })
      .value.changes.filter(x => x.rule === 'router.navigation-state');
    expect(changes).toHaveLength(2);
    for (const change of changes) {
      expect(script.slice(change.start, change.end)).toBe("'items'");
      expect(change.before).toContain('ICurrentRoute.query');
      expect(change.after).toContain('checks the query');
    }
  } finally { t.close(); }
}, 90_000);

test('a written id outranks traversal; the deprecated prefix retry is not path fallback', async () => {
  const t = await fixture(prelude + `
    @customElement({name:'local-view',template:'<au-viewport></au-viewport>'})
    class Local {
      readonly router = resolve(IRouter);
      readonly context = resolve(IRouteContext);
      exact(){return this.router.load({route:'../jump'},{context:this.context});}
      retry(){return this.router.load({route:'./../jump'},{context:this.context});}
      missing(){return this.router.load({route:'../..'},{context:this.context});}
      dots(){return this.router.load({path:'x/../jump'},{context:this.context});}
      query(){return this.router.load({path:'?sort=1'},{context:this.context});}
    }
    @route({routes:[{path:'local',component:Local},{id:'../jump',path:'prior',component:Archive},
      {id:'jump',path:'active',component:Ticket}]})
    @customElement({name:'root-app',template}) class App {}
  ` + start);
  try {
    expect(t.at("{route:'../jump'}").after).toMatchObject({ address: '/prior', reload: { component: 'Archive' } });
    expect(t.at("{route:'./../jump'}").after).toMatchObject({ address: '/active', reload: { component: 'Ticket' } });
    expect(t.at("{route:'../..'}").after?.summary).toContain('AUR3405');
    for (const path of ['x/../jump', '?sort=1']) {
      expect(t.at("{path:'" + path + "'}").after).toMatchObject({ address: null, destination: null, disposition: 'unknown' });
    }
  } finally { t.close(); }
}, 90_000);

test('an uppercase anchor can still deliver load to a custom element view model', async () => {
  const script = prelude + `
    @customElement({name:'a',template:'Own link'}) class OwnAnchor { href = ''; }
    @route({routes:[{id:'desk',path:'x',component:Ticket},{id:'new',path:'desk',component:Archive}]})
    @customElement({name:'root-app',template}) class App {}
  ` + start.replace(',RouterConfiguration)', ',RouterConfiguration,OwnAnchor)');
  const t = await fixture(script, '<a load="desk">One</a><A load="desk">Two</A>' + viewport);
  try {
    expect(t.rows).toHaveLength(2);
    for (const row of t.rows) expect(row).toMatchObject({
      status: 'unknown', before: null, after: null, alternatives: [], reason: expect.stringContaining('view model'),
    });
  } finally { t.close(); }
}, 90_000);
