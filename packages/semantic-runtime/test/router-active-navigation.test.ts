import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import type { SemanticNavigationContext } from '../src/api/navigation-context.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const source = `import { resolve } from '@aurelia/kernel';
import { IRouter, IContextRouter, IRouteContext, route, RouterConfiguration } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
import layout from './layout.html';
import page from './page.html';

@customElement({ name: 'company-security', template: 'Public' }) class Public {}
@customElement({ name: 'sign-in', template: 'Security' }) class Security {}
@customElement({ name: 'profile-page', template: page }) class Profile {
  context = resolve(IRouteContext);
  router = resolve(IRouter);
  local = resolve(IContextRouter);
  go() { return this.local.load('../security'); }
  home() { return this.router.load('security'); }
  scope() { return this.router.load('security', {context: this.context}); }
  pick(next: string) { return this.router.load(next); }
  named() { return this.local.load({ route: 'sign-in' }); }
  generate() { return this.local.generatePath('../security'); }
  tab() { return other.load('security'); }
}
const other = { load(name: string) { return name; } };
@route({routes:[
  { path: 'profile', component: Profile },
  { id: 'sign-in', path: 'security', component: Security },
]})
@customElement({ name: 'user-account', template: layout }) class Account {}
@route({routes:[
  { path: 'account', component: Account },
  { path: 'security', component: Public },
]})
@customElement({ name: 'branch-app', template }) class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body,component:App}).start();`;

const viewport = '<au-viewport></au-viewport>';
const files = {
  'app.ts': source,
  'app.html': viewport,
  'layout.html': '<a load="security">Settings</a>' + viewport,
  'page.html': [
    '📦 <a load="security">Local</a>',
    '<a load="../security">Sibling</a>',
    '<a load="route: sign-in">Identity</a>',
    '<a load="/security">Company</a>',
    '<a load="route: security; context.bind: null">Override</a>',
    '<a load.bind="destination">Dynamic</a>',
  ].join('\r\n'),
};

async function fixture(profile: string | null = FREEZE_PROFILE, overrides: Partial<typeof files> = {}) {
  const app = linkedRouterReviewApp();
  const inputs = { ...files, ...overrides };
  for (const [file, text] of Object.entries(inputs)) app.save(file, text);
  if (profile) app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: profile }));
  const runtime = await createSemanticRuntime({workspaceRoot: app.root});
  const read = async (file: keyof typeof files, marker: string, token: string, compareCursor = false) => {
    const text = inputs[file];
    const start = text.indexOf(marker);
    expect(start, marker).toBeGreaterThanOrEqual(0);
    expect(marker.indexOf(token), marker).toBeGreaterThanOrEqual(0);
    const offset = start + marker.indexOf(token);
    const lines = text.slice(0, offset).split('\n');
    const filePath = path.join(app.root, file);
    const request = {
      analysisDepth: 'binding-observation', appRetention: 'retain-app',
      cursor: { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset },
    } as const;
    const answer = await runtime.answerAppQuery({ kind: 'navigation-context', ...request });
    const result = answer.value as SemanticNavigationContext;
    if (compareCursor) {
      const cursor = await runtime.answerAppQuery({ kind: 'template-cursor-info', ...request });
      const hover = (cursor.value as SemanticTemplateCursorInfoResult).navigationContext;
      expect(hover?.selection ?? null, token).toEqual(result.selection);
    }
    if (result.selection) {
      expect(result.selection.filePath).toBe(filePath);
      expect(text.slice(result.selection.start, result.selection.end)).toContain(token);
      expect(text.slice(result.source!.start, result.source!.end)).toBe(result.text);
    }
    return result;
  };
  return {
    read,
    async one(file: keyof typeof files, marker: string, token = marker) {
      const result = await read(file, marker, token);
      expect(result.rows, result.reason ?? marker).toHaveLength(1);
      return result.rows[0]!;
    },
    close() { runtime.retireWorkspaceIncarnation(); app.dispose(); },
  };
}

test('the receiver, start and actual table can all differ on the same screen', async () => {
  const { one, read, close } = await fixture();
  try {
    const layout = await one('layout.html', 'security');
    expect(layout).toMatchObject({
      status: 'planned', receiver: 'template', activeProfile: FREEZE_PROFILE,
      origin: {component:'Account'}, start: {component:'Account'}, mode: 'path',
      matched: {component:'Account'}, outcome: {destination:{component:'Security'}, href:'/account/security'},
    });
    const local = await one('page.html', 'security');
    expect(local.chain.map(level => level.component)).toEqual(['App', 'Account', 'Profile']);
    expect(local).toMatchObject({
      status:'failure', failureCode:'AUR3401', origin:{component:'Profile'}, start:{component:'Profile'},
      matched:null, outcome:{href:'/account/profile/security',address:null,destination:null},
    });
    for (const sibling of [await one('page.html','../security'), await one('app.ts','../security')]) {
      expect(sibling).toMatchObject({
        origin:{component:'Profile'}, start:{component:'Account'}, matched:{component:'Account'},
        prefix:'parent', parentSteps:1, ancestor:false, outcome:{destination:{component:'Security'},address:'/account/security'},
      });
    }
    for (const named of [await one('page.html','sign-in'), await one('app.ts',"route: 'sign-in'",'sign-in')]) {
      expect(named).toMatchObject({
        origin:{component:'Profile'}, start:{component:'Profile'}, matched:{component:'Account'}, ancestor:true,
        mode:'id', outcome:{destination:{component:'Security',match:'id'}},
      });
      const declaration = named.outcome!.destination!.declaration!;
      expect(source.slice(declaration.start, declaration.end)).toContain('sign-in');
      expect(source.slice(named.matched!.source!.start, named.matched!.source!.end)).toContain('component: Account');
    }
    const root = await one('app.ts',"home() { return this.router.load('security'",'security');
    expect(root).toMatchObject({receiver:'IRouter',context:'root',origin:{component:'App'},outcome:{destination:{component:'Public'}}});
    const override = await one('app.ts',"scope() { return this.router.load('security'",'security');
    expect(override).toMatchObject({explicitContext:true, origin:{component:'Profile'},status:'failure'});
    expect((await read('app.ts',"{context: this.context}",'context')).rows).toEqual([]);
    expect((await read('app.ts',"other.load('security'",'security')).rows).toEqual([]);
    expect((await read('page.html',"context.bind: null",'null')).rows).toEqual([]);
    expect(await one('page.html','route: security','security')).toMatchObject({explicitContext:true,origin:{component:'App'}});
    const dynamic = await one('app.ts','this.router.load(next)','next');
    expect(dynamic).toMatchObject({status:'unknown',receiver:'IRouter',origin:{component:'App'},start:null,matched:null,failureCode:null});
    expect(await one('page.html','destination')).toMatchObject({status:'unknown',origin:{component:'Profile'},start:null,matched:null});
    expect(await one('app.ts',"generatePath('../security'",'../security')).toMatchObject({
      status:'generated', outcome:{destination:null,href:null,reload:null},
    });
  } finally { close(); }
}, 90_000);

test.each([null, FREEZE_PROFILE])('empty children count for clicks but RC and freeze render different hrefs (%s)', async profile => {
  const { one, close } = await fixture(profile, {
    'app.ts': source.replace("path: 'account'", "path: 'accounts/42'").replace("path: 'profile'", "path: ''"),
  });
  try {
    const direct = await one('layout.html', 'security');
    const local = await one('page.html', 'security');
    const sibling = await one('page.html', '../security');
    expect(direct).toMatchObject({
      start:{component:'Account'}, status:'planned', outcome:{
        destination:{component:'Security'}, href:'/accounts/42/security', copied:{component:'Security'},
      },
    });
    expect(sibling).toMatchObject({
      parentSteps:1, start:{component:'Account'}, matched:{component:'Account'}, status:'planned',
      outcome:{destination:{component:'Security'}, href:'/accounts/42/security', address:'/accounts/42/security'},
    });
    expect(local).toMatchObject({
      start:{component:'Profile'}, status:'failure', failureCode:'AUR3401', matched:null,
      outcome: {
        destination:null, address:null, reload:null,
        href: profile ? '/accounts/42/security' : '/accounts/42//security',
        copied: profile ? {component:'Security'} : null,
      },
    });
    const identity = await one('page.html', 'sign-in');
    expect(identity.outcome?.href).toBe(profile ? '/accounts/42/security' : '/accounts/42//sign-in');
    expect(identity.outcome?.copied?.component ?? null).toBe(profile ? 'Security' : null);
  } finally { close(); }
}, 90_000);

test.each([true, false])('the registered attribute pattern, not the written name, selects a router link (%s)', async shorthand => {
  const { read, one, close } = await fixture(FREEZE_PROFILE, {
    'app.ts': shorthand ? source
      .replace('StandardConfiguration, customElement', 'StandardConfiguration, ShortHandBindingSyntax, customElement')
      .replace('register(StandardConfiguration,', 'register(StandardConfiguration,ShortHandBindingSyntax,') : source,
    'page.html': `<a :load="'../security'">Link</a>
      <a :href="'../security'">Anchor</a>
      <a :target="'_blank'" load="../security">Target</a>
      <a load="../security" :download="filename">Download</a>`,
  });
  try {
    for (const operation of ['load', 'href']) {
      const row = await read('page.html', `:${operation}="'../security'"`, '../security');
      if (!shorthand) expect(row.selection).toBeNull();
      else {
        expect(row.rows).toHaveLength(1);
        expect(row.rows[0]).toMatchObject({
          status:'planned', start:{component:'Account'}, outcome:{destination:{component:'Security'}, href:'/account/security'},
        });
      }
    }
    for (const tail of ['>Target', ' :download']) {
      const row = await one('page.html', 'load="../security"' + tail, '../security');
      if (!shorthand) expect(row.status).toBe('planned');
      else expect(row).toMatchObject({status:'unknown', reason:expect.stringContaining('bound target'), outcome:null});
    }
  } finally { close(); }
}, 90_000);

test('only the compiler-selected object target is an instruction, even beside identical decoded strings', async () => {
  const { read, one, close } = await fixture(FREEZE_PROFILE, {
    'page.html': `📦 <a load.bind="{params: {user:'sign-in'}, route: 'sign&#45;in', viewport: 'default'}">Named</a>
      <a load.bind="this.destination">Dynamic</a>
      <a load.bind="getDestination('security')">Computed</a>`,
  });
  try {
    expect((await read('page.html', 'sign-in', 'sign-in')).selection).toBeNull();
    expect((await read('page.html', 'default', 'default')).selection).toBeNull();
    const named = await one('page.html', 'sign&#45;in');
    expect(named).toMatchObject({
      mode:'id', start:{component:'Profile'}, matched:{component:'Account'}, outcome:{destination:{component:'Security'}},
    });
    expect((await read('page.html', 'this.destination', 'this')).selection).toBeNull();
    expect(await one('page.html', 'destination')).toMatchObject({
      status:'unknown', origin:{component:'Profile'}, start:null, matched:null,
    });
    expect((await read('page.html', 'getDestination', 'getDestination')).selection).toBeNull();
    expect((await read('page.html', 'security', 'security')).selection).toBeNull();
  } finally { close(); }
}, 90_000);

test('a literal id with punctuation beats the prefix retry; a sibling path still ascends one level', async () => {
  const { one, close } = await fixture(FREEZE_PROFILE, {
    'app.ts': source.replace("@customElement({ name: 'profile-page'", `@customElement({name:'my-key',template:'Key'}) class Key {}
@route({routes:[{id:'../security',path:'own-key',component:Key}]})
@customElement({ name: 'profile-page'`),
    'page.html': '<a load="route: ../security">Named</a><a load="../security">Path</a>' + viewport,
  });
  try {
    expect(await one('page.html', 'route: ../security', '../security')).toMatchObject({
      status:'planned', mode:'id', prefix:'relative', parentSteps:0, ancestor:false,
      start:{component:'Profile'}, matched:{component:'Profile'}, outcome:{destination:{component:'Key'}, href:'/account/profile/own-key'},
    });
    expect(await one('page.html', 'load="../security"', '../security')).toMatchObject({
      status:'planned', mode:'path', prefix:'parent', parentSteps:1, ancestor:false,
      start:{component:'Account'}, matched:{component:'Account'}, outcome:{destination:{component:'Security'}},
    });
  } finally { close(); }
}, 90_000);

test('the path range follows decoded UTF-16 boundaries without swallowing the query or fragment', async () => {
  const cases = [
    ['../security', '?ref=featured#details', '?ref=featured#details'],
    ['../s&#101;curity', '?ref=featured#details', '?ref=featured#details'],
    ['../se&#x63;urity', '#details', '#details'],
    ['../security', '&#63;ref=featured#details', '?ref=featured#details'],
    ['../security', '?ref=featured&amp;tab=panel#details', '?ref=featured&tab=panel#details'],
  ] as const;
  const page = cases.map(([path, tail]) => '📦 <a load="' + path + tail + '">Open</a>').join('\r\n');
  const { read, close } = await fixture(null, { 'page.html': page });
  try {
    for (const [path, tail, suffix] of cases) {
      const link = await read('page.html', path + tail, path, true);
      expect(page.slice(link.selection!.start, link.selection!.end)).toBe(path);
      expect(link.rows[0]?.outcome?.href).toBe('/account/security' + suffix);
      for (const token of [tail, 'ref', 'details']) {
        if (tail.includes(token)) expect((await read('page.html', path + tail, token, true)).selection).toBeNull();
      }
    }
  } finally { close(); }
}, 90_000);

test('unverified JS authority keeps the path, not its suffix, even with hash routing configured', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'active-route-catalog-'));
  const catalog = path.join(import.meta.dirname, '../fixtures/pressure/app-pattern-routed-catalog-storefront');
  try {
    cpSync(catalog, root, {recursive:true});
    const filePath = path.join(root, 'src/app.html');
    const page = readFileSync(filePath, 'utf8');
    const start = page.indexOf('items/item-1?ref=featured#details');
    expect(start).toBeGreaterThanOrEqual(0);
    const runtime = await createSemanticRuntime({workspaceRoot: root});
    try {
      for (const token of ['item-1', 'ref', 'details']) {
        const offset = page.indexOf(token, start);
        const lines = page.slice(0, offset).split('\n');
        const request = {
          analysisDepth:'binding-observation', appRetention:'retain-app',
          cursor:{filePath, offset, line:lines.length - 1, character:lines.at(-1)!.length},
        } as const;
        const direct = (await runtime.answerAppQuery({kind:'navigation-context',...request})).value as SemanticNavigationContext;
        const hover = (await runtime.answerAppQuery({kind:'template-cursor-info',...request})).value as SemanticTemplateCursorInfoResult;
        expect(hover.navigationContext?.selection ?? null).toEqual(direct.selection);
        if (token === 'item-1') {
          expect(direct.selection).toMatchObject({start, end:start + 'items/item-1'.length});
          expect(direct.rows[0]).toMatchObject({status:'unknown', origin:null, outcome:null});
        } else expect(direct.selection).toBeNull();
      }
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { rmSync(root, {recursive:true, force:true}); }
}, 90_000);

test('RC load combines the authored literal id and params before writing a named viewport', async () => {
  const { one, read, close } = await fixture(null, {
    'app.ts': source
      .replace("{ path: 'account', component: Account },", "{ id:'item-detail', path:'items/:itemId', component:Account, viewport:'main' },")
      .replace('class App {}', 'class App { alternateContext!: unknown; selected = "item-1"; }')
      .replace('StandardConfiguration,RouterConfiguration)', 'StandardConfiguration,RouterConfiguration.customize({useUrlFragmentHash:true}))'),
    'app.html': `<a load="route.bind: 'item-detail'; params.bind: { itemId: 'item-1' }">Detail by id</a>
      <a load="route: item-detail; context.bind: alternateContext; params.bind: { itemId: 'item-1' }">Open detail</a>
      <a load="route: item-detail; params.bind: { itemId: selected }">Latest</a>
      <au-viewport name="main"></au-viewport>`,
  });
  try {
    expect(await one('app.html', "route.bind: 'item-detail'", 'item-detail')).toMatchObject({
      status:'planned', origin:{component:'App'}, start:{component:'App'}, matched:{component:'App'},
      outcome:{
        destination:{component:'Account', match:'id', parameters:{itemId:'item-1'}, viewport:'main'},
        href:'/#/items/item-1', address:'/#/items/item-1@main',
      },
    });
    expect((await read('app.html', "itemId: 'item-1'", 'item-1')).selection).toBeNull();
    expect(await one('app.html','route: item-detail; context','item-detail')).toMatchObject({
      status:'unknown', explicitContext:true, origin:null, start:null, matched:null,
    });
    expect(await one('app.html','route: item-detail; params','item-detail')).toMatchObject({
      status:'unknown', start:null, matched:null,
    });
  } finally { close(); }
}, 90_000);
