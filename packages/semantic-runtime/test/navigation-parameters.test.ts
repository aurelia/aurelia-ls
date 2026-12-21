import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticNavigationContext } from '../src/api/navigation-context.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const source = `import { resolve } from '@aurelia/kernel';
import { IRouter, IRouteContext, route, RouterConfiguration } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';

@customElement({ name: 'detail-page', template: 'Detail' })
class Detail {
  current = resolve(IRouteContext).getRouteParameters<{id:string}>();
  billing = resolve(IRouteContext).getRouteParameters({mergeStrategy:'parent-first'});
  trail = resolve(IRouteContext).getRouteParameters({mergeStrategy:'append',includeQueryParams:true});
  sources = resolve(IRouteContext).getRouteParameters({mergeStrategy:'by-route',includeQueryParams:true});
  filters = resolve(IRouteContext).getRouteParameters<{mode:string;tag:string[]}>({includeQueryParams:true});
  first = this.current.id;
  mode = this.filters.mode;
}

@route({routes:[{id:'detail',path:'details/:id',component:Detail}]})
@customElement({ name:'account-route', template:'<au-viewport></au-viewport>' })
class Account {
  head = resolve(IRouteContext).getRouteParameters();
}

@route({routes:[
  {id:'account',path:'accounts/:id',component:Account},
  {id:'direct',path:'requests/:request',component:Detail},
]})
@customElement({ name:'account-desk',template })
class App {
  router = resolve(IRouter);
  visit() { return this.router.load('accounts/b/details/d?mode=edit'); }
}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body,component:App}).start();`;

const links = [
  '<a load="accounts/a/details/d?mode=compact&amp;tag=b&amp;tag=a">First</a>',
  '<a load="accounts/b/details/e?id=t&amp;id=u">Collision</a>',
  '<a load="requests/x">Direct</a>',
  '<a load.bind="dynamic">Open</a>',
  '<au-viewport></au-viewport>',
].join('\n');

async function fixture(profile: string | null, script = source, page = links) {
  const app = linkedRouterReviewApp();
  app.save('app.ts', script);
  app.save('app.html', page);
  if (profile) app.save('aurelia.project.json', JSON.stringify({version:2,frameworkProfile:profile}));
  const runtime = await createSemanticRuntime({workspaceRoot:app.root});
  async function inspect(marker: string, token = marker, incoming = false) {
    const ts = script.includes(marker);
    const text = ts ? script : page;
    const at = text.indexOf(marker);
    const offset = at + marker.indexOf(token);
    expect(at, marker).toBeGreaterThanOrEqual(0);
    expect(marker.indexOf(token), marker).toBeGreaterThanOrEqual(0);
    const filePath = path.join(app.root, ts ? 'app.ts' : 'app.html');
    const lines = text.slice(0, offset).split('\n');
    const answer = await runtime.answerAppQuery({
      kind:'navigation-context', analysisDepth:'binding-observation', appRetention:'retain-app',
      cursor:{filePath,line:lines.length-1,character:lines.at(-1)!.length,offset}, includeIncoming:incoming,
    });
    const result = answer.value as SemanticNavigationContext;
    if (result.selection) {
      expect(result.selection.filePath).toBe(filePath);
      expect(text.slice(result.selection.start, result.selection.end)).toContain(token);
      expect(text.slice(result.source!.start, result.source!.end)).toBe(result.text);
    }
    return result;
  }
  return {inspect, close(){runtime.retireWorkspaceIncarnation();app.dispose();}};
}

test.each([null, FREEZE_PROFILE])('parameter provenance belongs to the navigation and reader placements (%s)', async profile => {
  const { inspect, close } = await fixture(profile);
  try {
    const first = await inspect('accounts/a/details/d');
    expect(first.rows[0]?.outcome?.destination?.component).toBe('Detail');
    const planned = first.rows[0]!.parameters!;
    expect(planned.chain.map(item=>item.component)).toEqual(['App','Account','Detail']);
    expect(planned.query).toEqual([{key:'mode',value:'compact'},{key:'tag',value:'b'},{key:'tag',value:'a'}]);
    expect(planned.reason).toBeNull();
    for (const [label, depth, value] of [['head',1,'a'],['current',2,'d'],['billing',1,'a']] as const) {
      const read = planned.reads.find(item=>item.label===label)!;
      expect(read.results.find(result=>result.key==='id')?.values).toEqual([
        {depth,value,origin:'path',routeId: depth === 1 ? 'account':'detail'},
      ]);
      expect(source.slice(read.method!.start,read.method!.end)).toBe('getRouteParameters');
      expect(source.slice(planned.chain[depth]!.source!.start,planned.chain[depth]!.source!.end))
        .toContain(depth===1?'accounts/:id':'details/:id');
    }
    const viaId = await inspect('this.current.id','id');
    expect(viaId.reader?.key).toBe('id');
    expect(viaId.reader?.incoming).toBeNull();
    expect(viaId.reader?.owners.map(item=>item.chain.at(-1)?.pattern).sort()).toEqual(['details/:id','requests/:request']);
    const reverse = await inspect('this.current.id','id',true);
    expect(reverse.reader?.incoming).toHaveLength(4);
    for (const example of reverse.reader!.incoming!) {
      const text = example.kind==='imperative'? source: links;
      const selection = example.selection!;
      const operand = text.slice(selection.start,selection.end);
      expect((await inspect(operand)).rows[0]?.parameters?.reads.find(r=>r.label==='current')).toEqual(example.read);
      expect(example.read.results.find(row=>row.key==='id')?.values?.map(row=>row.value))
        .toEqual(operand.includes('requests')? [] : [operand.includes('details/e')?'e':'d']);
    }
    const collision = (await inspect('accounts/b/details/e')).rows[0]!.parameters!;
    const values = (label:string,key:string) => collision.reads.find(row=>row.label===label)!
      .results.find(entry=>entry.key===key)?.values?.map(entry=>entry.value);
    expect(values('filters','id')).toEqual([['t','u']]);
    expect(values('filters','mode')).toEqual([]);
    expect(values('trail','id')).toEqual([['t','u'],'b',['t','u'],'e',['t','u']]);
    expect(values('current','id')).toEqual(['e']);
    expect(values('billing','id')).toEqual(['b']);
    expect(values('sources','id')).toEqual(['e','b',['t','u']]);
    expect((await inspect('current = resolve(IRouteContext).getRouteParameters','getRouteParameters',true)).reader?.incoming).toEqual(reverse.reader?.incoming);
    expect((await inspect('current = resolve','current',true)).reader).toBeUndefined();
    expect((await inspect('dynamic')).rows[0]?.parameters).toBeUndefined();
  } finally { close(); }
},90_000);

test('a consumed JS key can be absent without appearing in a generic or the selected route', async () => {
  const app = linkedRouterReviewApp();
  const script = source.replace('getRouteParameters<{id:string}>', 'getRouteParameters')
    .replace('getRouteParameters<{mode:string;tag:string[]}>', 'getRouteParameters');
  app.save('app.ts', '');
  app.save('app.js', script);
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions:{allowJs:true, checkJs:false, module:'ESNext', moduleResolution:'Bundler', target:'ES2022', types:[]},
    include:['app.js'],
  }));
  app.save('app.html', '<a load="requests/x">Direct</a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({workspaceRoot:app.root});
  try {
    const filePath = path.join(app.root, 'app.js');
    const offset = script.indexOf('this.current.id') + 'this.current.'.length;
    const lines = script.slice(0, offset).split('\n');
    const result = await runtime.answerAppQuery({
      kind:'navigation-context', analysisDepth:'binding-observation', appRetention:'retain-app', includeIncoming:true,
      cursor:{filePath,line:lines.length-1,character:lines.at(-1)!.length,offset},
    });
    const reader = (result.value as SemanticNavigationContext).reader!;
    expect(reader.key).toBe('id');
    expect(reader.read.declaredKeys).toEqual([]);
    const direct = reader.incoming!.find(item=>item.kind==='template')!;
    expect(direct.read.results.find(item=>item.key==='id')).toEqual({key:'id',values:[],reason:null});
    expect(direct.read.results.find(item=>item.key==='request')?.values).toMatchObject([{depth:1,origin:'path',value:'x'}]);
    const cursor = {filePath:path.join(app.root, 'app.html'), line:0, character:10, offset:10};
    const answer = await runtime.answerAppQuery({
      kind:'navigation-context', analysisDepth:'binding-observation', appRetention:'retain-app', cursor,
    });
    const forward = (answer.value as SemanticNavigationContext).rows[0]!.parameters!;
    expect(forward.reads.find(item=>item.label==='current')?.results).toEqual(direct.read.results);
    expect(forward.reads.find(item=>item.label==='filters')?.results.find(row=>row.key==='mode'))
      .toEqual({key:'mode',values:[],reason:null});
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
},90_000);

test('the query default, duplicate ids and omitted optional values preserve the actual merge order', async () => {
  const script = source.replace("id:'detail',path:'details/:id'", "id:'account',path:'details/:id?'")
    .replace('StandardConfiguration,RouterConfiguration)', 'StandardConfiguration,RouterConfiguration.customize({treatQueryAsParameters:true}))')
    .replace('class Detail {', 'class Detail { own = resolve(IRouteContext).getRouteParameters({includeQueryParams:false});');
  const {inspect,close} = await fixture(FREEZE_PROFILE, script, links.replace('accounts/a/details/d?', 'accounts/a/details?'));
  try {
    const first = (await inspect('accounts/a/details?mode','accounts/a/details')).rows[0]!.parameters!;
    const omitted = first.reads.find(item=>item.label==='current')!;
    expect(omitted.includesQuery).toBe(true);
    expect(omitted.results.find(item=>item.key==='id')?.values).toMatchObject([{depth:1,origin:'path',value:'a'}]);
    const collision = (await inspect('accounts/b/details/e')).rows[0]!.parameters!;
    const ids = (label:string) => collision.reads.find(r=>r.label===label)!.results.find(item=>item.key==='id')!.values;
    expect(ids('current')).toMatchObject([{depth:2,origin:'query',value:['t','u']}]);
    expect(ids('own')).toMatchObject([{depth:2,origin:'path',value:'e'}]);
    expect(ids('billing')).toMatchObject([{depth:0,origin:'query',value:['t','u']}]);
    expect(ids('sources')).toMatchObject([
      {depth:1,routeId:'account',origin:'path',value:'b'},
      {depth:0,routeId:'account-desk',origin:'query',value:['t','u']},
    ]);
  } finally { close(); }
},90_000);

test('a duplicate key in one path is not a pair of route levels, and an empty incoming search is not an absent read', async () => {
  const script = source.replace('details/:id', 'details/:id/to/:id').replace("accounts/b/details/d?mode=edit","unrelated");
  const {inspect,close} = await fixture(null, script, '<a load="accounts/a/details/d/to/e">Ambiguous</a><au-viewport></au-viewport>');
  try {
    const planned = (await inspect('accounts/a/details/d/to/e')).rows[0]!.parameters!;
    expect(planned.reason).toMatch(/repeats/);
    expect(planned.reads.find(read=>read.label==='current')?.results.find(r=>r.key==='id')?.values).toBeNull();
    expect(planned.reads.find(read=>read.label==='head')?.results.find(r=>r.key==='id')?.values).toMatchObject([{value:'a'}]);
  } finally { close(); }
  const empty = await fixture(null, script, '<a load.bind="dynamic">Open</a><au-viewport></au-viewport>');
  try {
    const selected = (await empty.inspect('this.current.id','id',true)).reader!;
    expect(selected.incoming).toEqual([]);
    expect(selected.reason).toMatch(/No static incoming/);
  } finally { empty.close(); }
},90_000);

test.each([null, FREEZE_PROFILE])('structured input, activation and re-entry are not interchangeable (%s)', async profile => {
  const script = source.replace("accounts/b/details/d?mode=edit", "accounts/b/details/d")
    .replace("requests/:request", "requests/:id")
    .replace("this.router.load('accounts/b/details/d')", "this.router.load({component:'direct',params:{id:'a%2Fb',mode:'preview'}})");
  const {inspect,close} = await fixture(profile, script);
  try {
    const row = (await inspect("component:'direct'", 'direct')).rows[0]!;
    expect(row.outcome?.destination?.parameters).toEqual({id:profile ? 'a%2Fb':'a/b'});
    expect(row.outcome?.reload?.parameters).toEqual({id:'a%2Fb'});
    const parameters = row.parameters!;
    expect(parameters.query).toEqual([{key:'mode',value:'preview'}]);
    expect(parameters.reads.find(item=>item.label==='current')?.results.find(item=>item.key==='id')?.values)
      .toMatchObject([{depth:1,origin:'path',value:profile ? 'a%2Fb':'a/b'}]);
    expect(parameters.reads.find(item=>item.label==='filters')?.results.find(item=>item.key==='mode')?.values)
      .toMatchObject([{depth:1,origin:'query',value:'preview'}]);
  } finally { close(); }
},90_000);

test.each([null, FREEZE_PROFILE])('a nested instruction supplies different ids to its parent, child and query readers (%s)', async profile => {
  const operation = "{component:'account',params:{id:'A'},children:[{component:'detail',params:{id:'B',mode:'audit'}}]}";
  const script = source.replace("'accounts/b/details/d?mode=edit'", operation);
  const { inspect, close } = await fixture(profile, script, '<au-viewport></au-viewport>');
  try {
    const row = (await inspect(operation, 'account')).rows[0]!;
    expect(row.outcome?.address).toBe('/accounts/A/details/B?mode=audit');
    const read = (field: string, key: string) => row.parameters!.reads.find(item => item.label === field)!
      .results.find(item => item.key === key)?.values;
    expect(read('head', 'id')).toEqual([{ origin: 'path', depth: 1, routeId: 'account', value: 'A' }]);
    expect(read('billing', 'id')).toEqual(read('head', 'id'));
    expect(read('current', 'id')).toEqual([{ origin: 'path', depth: 2, routeId: 'detail', value: 'B' }]);
    expect(read('filters', 'mode')).toMatchObject([{ origin: 'query', value: 'audit' }]);
    const examples = (await inspect('this.current.id', 'id', true)).reader?.incoming;
    expect(examples).toHaveLength(1);
    expect(examples![0]!.read.results.find(result => result.key === 'id')?.values).toEqual(read('current', 'id'));
  } finally { close(); }
}, 90_000);

test('a retained parent supplies an unknown id but does not displace a newly planned child-first winner', async () => {
  const script = source.replace("template:'<au-viewport></au-viewport>'", "template:'<a load=\"details/local\">Detail</a><au-viewport></au-viewport>'");
  const {inspect,close} = await fixture(FREEZE_PROFILE,script);
  try {
    const row = (await inspect('details/local')).rows[0]!;
    expect(row.outcome?.destination?.component).toBe('Detail');
    expect(row.outcome?.address).toBeNull();
    const parameters = row.parameters!;
    expect(parameters.chain[1]?.path).toEqual([{key:'id',value:null}]);
    const ids = (label:string) => parameters.reads.find(item=>item.label===label)!.results.find(item=>item.key==='id')!;
    expect(ids('current')).toMatchObject({reason:null,values:[{depth:2,origin:'path',value:'local'}]});
    expect(ids('billing')).toMatchObject({reason:expect.stringMatching(/retained/),values:[{depth:1,origin:'path',value:null}]});
    expect(ids('trail').values?.map(item=>item.value)).toEqual([null,'local']);
  } finally { close(); }
},90_000);
