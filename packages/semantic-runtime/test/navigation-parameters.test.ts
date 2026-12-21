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
