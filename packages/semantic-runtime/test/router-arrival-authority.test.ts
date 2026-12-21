import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const prelude = `import {resolve} from '@aurelia/kernel';
import {IRouter,route,RouterConfiguration} from '@aurelia/router';
import {Aurelia,StandardConfiguration,customElement} from '@aurelia/runtime-html';
import template from './app.html';
@customElement({name:'shop-page',template:'Shop'}) class Shop {}
@customElement({name:'archive-page',template:'Archive'}) class Archive {}
`;
function shell(routes: string, register = '', options = '') {
  return `@route({routes:[${routes}]})
@customElement({name:'root-app',template}) class App {
  readonly router=resolve(IRouter);
  visit(){return this.router.load('jump');}
}
new Aurelia().register(StandardConfiguration,${register}RouterConfiguration${options}).app({host:document.body,component:App}).start();`;
}
const markup = '<a load="jump">Jump</a><a load="gate/tab">Tab</a><au-viewport></au-viewport>';
const collision = "{id:'jump',path:'gate',component:Section},{id:'other',path:'jump',component:Shop}";
async function review(script: string, html = markup) {
  const app = linkedRouterReviewApp();
  app.save('app.ts', script);
  app.save('app.html', html);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const query = { projectKey: runtime.workspace.projects[0]!.projectKey, target: FREEZE_PROFILE, inquiryProfile: 'lsp-cursor' } as const;
  const rows = () => runtime.routerMigration(query).value;
  const row = (text = 'load="jump"') => rows().rows.find(row => row.text === text)!;
  const request = (text?: string) => ({ ...query, revision: rows().revision, siteId: row(text).siteId });
  const edit = (text?: string) => runtime.routerMigrationEdit(request(text)).value;
  return { ...app, runtime, query, rows, row, request, edit, close() { runtime.retireWorkspaceIncarnation(); app.dispose(); } };
}

test('discovery can introduce an id even after a visible match; an explicit distinct mount remains safe', async () => {
  const script = (early: boolean, explicit: boolean) => {
    const hidden = `{${explicit ? "id:'elsewhere'," : ''}path:'hidden',component:()=>Extra}`;
    const known = "{id:'jump',path:'archive/year',component:Archive},{id:'other',path:'jump',component:Shop}";
    return prelude + `@route({id:'jump'}) @customElement({name:'later-view',template:'Hidden'}) class Extra {}\n`
      + shell(early ? hidden + ',' + known : known + ',' + hidden);
  };
  const app = await review(script(true, false));
  try {
    for (const early of [true, false]) {
      app.save('app.ts', script(early, false));
      for (const text of ['load="jump"', "'jump'"]) {
        const row = app.row(text);
        expect(row, text).toMatchObject({ status: 'unknown', reason: expect.stringContaining('discovery'), alternatives: [] });
        expect(row.after?.destination?.component).toBe('Shop');
        expect(app.edit(text)).toMatchObject({ status: 'refused', edit: null });
      }
    }
    app.save('app.ts', script(false, true));
    expect(app.row().before?.destination?.component).toBe('Archive');
    expect(app.edit().status).toBe('proposed');
  } finally { app.close(); }
}, 120_000);

function section(child: string, veto = false, global = '') {
  return prelude + `
@customElement({name:'child-page',template:'Child'}) class Child { ${veto ? 'canLoad(){return false;}' : ''} }
@route({routes:[${child}]})
@customElement({name:'the-section',dependencies:[Child],template:'<au-viewport></au-viewport>'}) class Section {}
` + shell(collision, global);
}

test('an unqualified viewport can select a guarded child by empty id rather than empty path', async () => {
  const child = "{id:'',path:'main',component:Child}";
  const app = await review(section(child));
  try {
    expect(app.row().before).toMatchObject({
      href: '/jump', address: '/gate/main', destination: { component: 'Child' }, reload: { component: 'Child' },
    });
    expect(app.edit()).toMatchObject({ status: 'refused', edit: null });
    app.save('app.ts', section(child, true));
    expect(app.row()).toMatchObject({
      status: 'unknown', before: { address: null, copied: null }, reason: expect.stringContaining('canLoad'),
    });
    expect(app.edit().status).toBe('refused');
  } finally { app.close(); }
}, 90_000);

test('a dependency class does not establish a string registration when entering the parent', async () => {
  const child = "{path:'tab',component:'child-page'}";
  const app = await review(section(child));
  try {
    for (const text of ['load="jump"', 'load="gate/tab"']) {
      expect(app.row(text)).toMatchObject({ status: 'unknown', reason: expect.stringContaining('AUR3552') });
    }
    expect(app.edit()).toMatchObject({ status: 'refused', edit: null });
    app.save('app.ts', section(child, false, 'Child,'));
    expect(app.row().before?.address, app.row().reason).toBe('/gate');
    expect(app.row('load="gate/tab"').before?.address).toBe('/gate/tab');
    const pending = app.request();
    expect(app.runtime.routerMigrationEdit(pending).value.status).toBe('proposed');
    app.save('app.ts', section(child));
    expect(app.runtime.routerMigrationEdit(pending).value.status).toBe('stale');
  } finally { app.close(); }
}, 120_000);

test('a cached parent with no default can fail only at the RC.2 eager boundary', async () => {
  const script = prelude + `
    @route({routes:[{path:'tab',component:Shop}]})
    @customElement({name:'section-view',template:'<au-viewport></au-viewport>'}) class Section {}
  ` + shell("{path:'gate/:id',component:Section}", '', '.customize({useEagerLoading:true})');
  const app = await review(script, '<a load="gate/1">Parent</a><a load="gate/1/tab">Leaf</a><au-viewport></au-viewport>');
  try {
    const report = app.runtime.frameworkReport({ projectKey: app.query.projectKey, compareTo: '2.0.0-rc.1' }).value;
    for (const [input, state, detail] of [
      [report.active, 'unknown', 'TypeError'], [report.proposed!, 'known', 'Section'],
    ] as const) {
      const links = input.observations.filter(r => r.rule === 'router.link');
      expect(links[0]).toMatchObject({ state, message: expect.stringContaining(detail) });
      expect(links[1]).toMatchObject({ state: 'known', message: expect.stringContaining('Shop') });
    }
  } finally { app.close(); }
}, 90_000);

test('cold entry normalizes the base independently of a click and a shell-only change revokes the proof', async () => {
  const script = (options = '') => prelude + shell(
    "{id:'jump',path:'app/archive',component:Archive},{id:'other',path:'jump',component:Shop},{path:'archive',component:Shop}", '', options);
  const app = await review(script(), '<a load="jump">Jump</a><au-viewport></au-viewport>');
  try {
    // A previous address exists before the change. The edit need not
    // cause a bad reload to be unable to certify a safe one.
    const pending = app.request();
    expect(app.runtime.routerMigrationEdit(pending).value.status).toBe('proposed');
    app.save('index.html', '<!doctype html><base href="/app/">');
    expect(app.runtime.routerMigrationEdit(pending).value.status).toBe('stale');
    const check = (matchedBy: 'id' | 'path' = 'id') => {
      const refusal = app.edit();
      expect(refusal).toMatchObject({ status: 'refused', edit: null });
      expect(refusal.reason).toMatch(/Reloading the written address "\/app\/app\/archive".*RC\.2.*Shop.*instead of Archive/u);
      expect(refusal.reason).toContain('base path');
      expect(refusal.reason.includes('shadowing id')).toBe(matchedBy === 'id');
      expect(app.row()).toMatchObject({
        before: { href: '/app/jump', address: '/app/app/archive',
          destination: { component: 'Archive' }, reload: { component: 'Shop', match: matchedBy } },
        after: { address: '/app/jump', previousAddress: { component: 'Archive' } },
      });
    };
    check();
    // HTML element and attribute names are case-insensitive, URL data is not.
    for (const html of [
      '<HTML><HEAD><BASE HREF="/app/"></HEAD></HTML>',
      '<hTmL><HeAd><BaSe HrEf="/app/"><base href="/other/"></HeAd></hTmL>',
    ]) {
      app.save('index.html', html);
      check();
    }
    app.save('index.html', '<HTML><Head><BASE HREF="/Other/"></Head></HTML>');
    const configured = script(".customize({basePath:'/app/index.html'})");
    app.save('app.ts', configured);
    check();
    // A distinct explicit id leaves the same wrong reload, this time by path.
    app.save('app.ts', configured.replace("{path:'archive'", "{id:'shop',path:'archive'"));
    check('path');
    app.save('app.ts', script());
    expect(app.row().before?.address).toBe('/Other/app/archive');
    expect(app.edit().status).toBe('proposed');
    app.save('index.html', '<base href="./">');
    expect(app.row().status).toBe('unknown');
    expect(app.edit().status).toBe('refused');
  } finally { app.close(); }
}, 180_000);

test('authored paths, generated paths, and startup normalize suffixes at different boundaries', async () => {
  const source = prelude + shell("{id:'group',path:'items',component:Shop},{id:'letters',path:'items/index.html',component:Archive}")
    .replace("this.router.load('jump');", "this.router.load('items/#notes?expanded'); } identity(){return this.router.load({component:'letters'});");
  const app = await review(source, '<a load="items/index.html/">Letters</a><au-viewport></au-viewport>');
  try {
    expect(app.row('load="items/index.html/"')).toMatchObject({
      status: 'changed',
      before: { destination: { component: 'Archive' }, address: '/items/index.html', reload: { component: 'Shop' } },
      after: { destination: { component: 'Shop' }, address: '/items', saved: { component: 'Shop' } },
    });
    expect(app.row("{component:'letters'}")).toMatchObject({
      status: 'unchanged', after: { address: '/items/index.html', destination: { component: 'Archive' }, reload: { component: 'Shop' } },
    });
    expect(app.row("'items/#notes?expanded'")).toMatchObject({
      status: 'changed', before: { summary: expect.stringContaining('AUR3500'), destination: null },
      after: { address: '/items#notes%3Fexpanded', destination: { component: 'Shop' } },
    });
  } finally { app.close(); }
}, 90_000);

test('redirect patterns migrate by whole segment on the freeze without retiring genuine misses', async () => {
  const script = prelude + shell(`
    {path:'number/:id{{[0-9]+}}',redirectTo:'items/:id'},
    {path:'past/:id',redirectTo:'item+plus/:id'},
    {path:'old/:id',redirectTo:'items/:id'},
    {path:'gone/:id',redirectTo:'nowhere/:id'},
    {path:'items/:id',component:Shop},
    {path:'item+plus/:id',component:Archive}
  `);
  const urls = ['number/4', 'past/4', 'old/4', 'gone/4'];
  const app = await review(script, urls.map(path => '<a load="' + path + '">Open</a>').join('') + '<au-viewport></au-viewport>');
  const diagnostics = async (runtime: typeof app.runtime) => {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const evidence = [];
    for (const kind of ['router-issues', 'app-diagnostics'] as const) {
      const result = await runtime.answerAppQuery({ projectKey, kind, appRetention: 'retain-app', inquiryProfile: 'mcp-orientation' });
      evidence.push(JSON.stringify(result.value));
    }
    return evidence;
  };
  try {
    for (const evidence of await diagnostics(app.runtime)) {
      expect(evidence).toContain('AUR3502');
      expect(evidence).toContain('AUR3402');
    }
    const calls = app.rows().rows.filter(row => row.kind === 'template');
    expect(calls[0]).toMatchObject({
      status: 'changed', before: { summary: expect.stringContaining('AUR3502') },
      after: { address: '/items/4', destination: { component: 'Shop', parameters: { id: '4' } } },
    });
    expect(calls[1]?.after?.address).toBe('/item+plus/4');
    expect(calls[2]?.status).toBe('unchanged');
    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
    const frozen = await createSemanticRuntime({ workspaceRoot: app.root });
    try {
      for (const evidence of await diagnostics(frozen)) {
        expect(evidence).not.toContain('AUR3502');
        expect(evidence).toContain('AUR3402');
      }
    } finally { frozen.retireWorkspaceIncarnation(); }
  } finally { app.close(); }
}, 120_000);
