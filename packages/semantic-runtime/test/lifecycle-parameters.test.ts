import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticNavigationContext } from '../src/api/navigation-context.js';
import type { SemanticNavigationParameterProjection as Projection } from '../src/api/navigation-parameters.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const script = `import { resolve } from '@aurelia/kernel';
import { route, RouterConfiguration, type RouteNode, type Params } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { IRouteContext } from '@aurelia/router';
import template from './app.html';
import layout from './layout.html';

@customElement({name:'ticket-note',template:'Note'})
class Note {
  ctx = resolve(IRouteContext);
  previous = '';
  loadedId = '';
  role = '';
  routeId = '';
  source = '';
  fallback = '';
  canLoad(input:Params, candidate:RouteNode) {
    return input.id !== 'forbidden' && candidate.params.id !== 'locked';
  }
  loading(params:Params, next:RouteNode) {
    this.loadedId = String(params.id ?? '');
    this.role = String(params.ref ?? '');
    this.routeId = String(next.params.id ?? '');
    this.source = String(this.ctx.getRouteParameters().id ?? '');
    this.fallback = String(this.ctx.getRouteParameters({includeQueryParams:false}).id ?? '');
  }
}

@route({routes:[{id:'note',path:'notes/:id?',component:Note}]})
@customElement({name:'account-route',template: layout})
class Account {
  account = '';
  loading(own:Params) { this.account = String(own.id); }
}

class Unrelated {
  loading(data:Params) { return data.id; }
}

@route({routes:[
  {id:'account',path:'accounts/:id',component:Account},
  {id:'tab',path:'desk',component:Note}
]})
@customElement({name:'ticket-app',template})
class App {
  loading(initial:Params) { return initial.id; }
}

new Aurelia().register(StandardConfiguration,RouterConfiguration.customize({
  treatQueryAsParameters:true,
})).app({host:document.body,component:App}).start();`;

const links = [
  '<a load="accounts/A/notes/D?id=one&amp;id=two&amp;ref=x&amp;ref=y">Collision</a>',
  '<a load="accounts/A/notes?id=query">Missing</a>',
  '<a load="accounts/B/notes/forbidden">Denied</a>',
  '<a load="desk?id=query">Desk</a>',
  '<au-viewport></au-viewport>',
].join('\r\n');

const local = [
  '<a load="notes/next?ref=mail">Next</a>',
  '<a load="notes?tag=x">Path</a>',
  `<a load="route: note; params.bind: { tag:'x' }">Identity</a>`,
  '<au-viewport></au-viewport>',
].join('\n');

async function appFor(profile: string | null, source = script, page = links) {
  const app = linkedRouterReviewApp();
  const inputs = { 'app.ts':source, 'app.html':page, 'layout.html':local };
  for (const [file, text] of Object.entries(inputs)) app.save(file, text);
  if (profile) app.save('aurelia.project.json', JSON.stringify({version:2,frameworkProfile:profile}));
  const runtime = await createSemanticRuntime({workspaceRoot:app.root});
  async function ask(file: keyof typeof inputs, marker: string, token = marker, incoming = false) {
    const text = inputs[file];
    const start = text.indexOf(marker);
    expect(start, marker).toBeGreaterThanOrEqual(0);
    expect(marker.indexOf(token), marker).toBeGreaterThanOrEqual(0);
    const offset = start + marker.lastIndexOf(token);
    const filePath = path.join(app.root, file);
    const lines = text.slice(0,offset).split('\n');
    const answer = await runtime.answerAppQuery({
      kind:'navigation-context', analysisDepth:'binding-observation', appRetention:'retain-app', includeIncoming:incoming,
      cursor:{filePath,line:lines.length-1,character:lines.at(-1)!.length,offset},
    });
    const result = answer.value as SemanticNavigationContext;
    if (result.selection) {
      expect(result.selection.filePath).toBe(filePath);
      expect(text.slice(result.selection.start, result.selection.end)).toContain(token);
      expect(text.slice(result.source!.start, result.source!.end)).toBe(result.text);
    }
    return result;
  }
  async function planned(file:'app.html'|'layout.html', marker:string, token = marker) {
    const result = await ask(file,marker,token);
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0]!;
    expect(row.parameters, row.reason ?? token).toBeDefined();
    return {row, reads:row.parameters!.reads};
  }
  return {ask,planned,close(){runtime.retireWorkspaceIncarnation();app.dispose();}};
}

function field(read: Projection, key: string) {
  const result = read.results.find(row=>row.key===key);
  expect(result, read.reason ?? key).toBeDefined();
  return result!;
}

test.each([null,FREEZE_PROFILE])('one node has different hook, next and helper inputs (%s)', async profile => {
  const {ask,planned,close} = await appFor(profile);
  try {
    const {row,reads} = await planned('app.html','accounts/A/notes/D');
    expect(row.parameters!.chain.map(level=>level.component)).toEqual(['App','Account','Note']);
    expect(reads.some(read=>read.owner==='App'||read.owner==='Unrelated')).toBe(false);
    const parent = reads.find(r=>r.owner==='Account' && r.hook==='loading')!;
    expect(field(parent,'id').values).toMatchObject([{origin:'path',value:'A',depth:1}]);
    for (const hook of ['loading','canLoad']) {
      const first = reads.find(r=>r.owner==='Note' && r.hook===hook && r.channel==='params')!;
      const next = reads.find(r=>r.owner==='Note' && r.hook===hook && r.channel==='next.params')!;
      expect(first).toMatchObject({mergeStrategy:'local',includesQuery:true,usedKeys:expect.arrayContaining(['id'])});
      expect(next).toMatchObject({mergeStrategy:'local',includesQuery:false});
      for (const bag of [first,next]) {
        expect(field(bag,'id').values).toEqual([{origin:'path',value:'D',depth:2,routeId:'note'}]);
        expect(script.slice(bag.method!.start,bag.method!.end)).toMatch(/^(params|next|input|candidate)$/);
      }
      expect(field(first,'ref').values).toMatchObject([{origin:'query',value:['x','y'],depth:2}]);
      expect(field(next,'ref').values).toEqual([]);
    }
    const helper = reads.filter(r=>!r.hook);
    expect(helper).toHaveLength(2);
    expect(field(helper.find(r=>r.includesQuery)!,'id').values).toMatchObject([{origin:'query',value:['one','two']}]);
    expect(field(helper.find(r=>!r.includesQuery)!,'id').values).toMatchObject([{origin:'path',value:'D'}]);
    const skipped = await ask('app.ts','this.loadedId','loadedId',true);
    expect(skipped.reader).toBeUndefined();
    for (const marker of ['initial.id','data.id']) expect((await ask('app.ts',marker,'id',true)).reader).toBeUndefined();
    const denied = await planned('app.html','accounts/B/notes/forbidden');
    expect(denied.row.status).toBe('unknown');
    expect(denied.row.reason).toMatch(/guard/i);
    expect(denied.row.outcome?.address).toBeNull();
  } finally { close(); }
},90_000);

test.each([null,FREEZE_PROFILE])('an optional key can be present as undefined for path dispatch but absent for explicit identity (%s)', async profile => {
  const {planned,close} = await appFor(profile);
  try {
    const missing = await planned('app.html','accounts/A/notes?id=query','notes');
    const flat = missing.reads.filter(r=>!r.hook);
    expect(field(flat.find(r=>r.includesQuery)!,'id').values).toMatchObject([{origin:'query',value:'query'}]);
    expect(field(flat.find(r=>!r.includesQuery)!,'id').values).toMatchObject([{origin:'path',value:'A'}]);
    for (const hook of missing.reads.filter(r=>r.owner==='Note' && r.hook)) {
      expect(field(hook,'id')).toEqual({key:'id',reason:null,values:[],ownUndefined:true});
    }
    const path = await planned('layout.html','notes?tag=x','notes');
    const named = await planned('layout.html','route: note; params.bind','note');
    for (const [selection,ownUndefined] of [[path,true],[named,undefined]] as const) {
      const first = selection.reads.find(r=>r.hook==='loading'&&r.channel==='params')!;
      expect(field(first,'id').values).toEqual([]);
      expect(field(first,'id').ownUndefined).toBe(ownUndefined);
      expect(field(first,'tag').values).toMatchObject([{origin:'query',value:'x'}]);
    }
  } finally { close(); }
},90_000);

test('reverse hook examples preserve their channel and do not invent invocations on retained ancestors', async () => {
  const {ask,planned,close} = await appFor(FREEZE_PROFILE);
  try {
    const account = await ask('app.ts','own.id','id',true);
    expect(account.operation).toBe('loading');
    expect(account.reader?.incoming).toHaveLength(3);
    expect(account.reader!.incoming!.every(row=>row.text.includes('accounts/'))).toBe(true);
    const scoped = await planned('layout.html','notes/next');
    expect(scoped.reads.some(read=>read.owner==='Account'&&read.hook)).toBe(false);
    expect(field(scoped.reads.find(read=>read.hook==='loading'&&read.channel==='params')!,'id').values)
      .toMatchObject([{value:'next',depth:2}]);
    for (const [marker,channel,hook] of [
      ['String(params.id','params','loading'],
      ['String(next.params.id','next.params','loading'],
      ['input.id','params','canLoad'],
      ['candidate.params.id','next.params','canLoad'],
    ]) {
      const result = await ask('app.ts',marker!,'id',true);
      expect(result.reader?.read).toMatchObject({channel,hook,mergeStrategy:'local'});
      expect(result.reader?.incoming?.length).toBeGreaterThan(3);
      expect(result.reader?.incoming?.every(ex=>ex.read.channel===channel && ex.read.hook===hook)).toBe(true);
    }
  } finally { close(); }
},90_000);

test.each([null,FREEZE_PROFILE])('a contextual scalar query can be inspected without claiming hook execution (%s)', async profile => {
  const localCall = "this.router.load('notes/new?id=q&ref=a&ref=b',{context:this.scope})";
  const variant = script.replace('import { route,', 'import { IRouter, route,')
    .replace('class Account {', `class Account {
      scope=resolve(IRouteContext);
      router=resolve(IRouter);
      go() { return ${localCall}; }`);
  const {ask,close} = await appFor(profile,variant);
  try {
    const row = (await ask('app.ts',localCall,'notes/new')).rows[0]!;
    expect(row).toMatchObject({
      status:'unknown', reason:expect.stringMatching(/guard/i), explicitContext:true, start:{component:'Account'},
      outcome:{destination:{component:'Note'},address:null},
    });
    const outputs = row.parameters!.reads;
    expect(outputs.some(read=>read.owner==='Account'&&read.hook)).toBe(false);
    const load = outputs.find(read=>read.hook==='loading'&&read.channel==='params')!;
    expect(field(load,'id').values).toMatchObject([{origin:'path',value:'new'}]);
    expect(field(load,'ref').values).toMatchObject([{origin:'query',value:['a','b']}]);
    expect(field(outputs.find(read=>!read.hook&&read.includesQuery)!,'id').values).toMatchObject([{origin:'query',value:'q'}]);
    const incoming = (await ask('app.ts','String(params.id','id',true)).reader!.incoming!;
    expect(incoming.find(example=>example.kind==='imperative')?.read).toEqual(load);
  } finally { close(); }
},90_000);
