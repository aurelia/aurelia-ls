import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { maybeImperativeNavigationTarget } from '../src/router/imperative-selection.js';
import { hookReads, hookTargetAt } from '../src/router/lifecycle-parameter-target.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

function offset(text: string, marker: string) {
  const [before, after] = marker.split('|');
  const found = text.indexOf(before! + after!);
  expect(found, marker).toBeGreaterThanOrEqual(0);
  return found + before!.length;
}

async function setup(body: string, language = 'ts') {
  const fixture = linkedRouterReviewApp();
  const file = 'views.' + language, filePath = path.join(fixture.root, file);
  const original = [
    '\ufeff// 🚚 Aim at the actual routed callback, not every name in the file.',
    "import {customElement, lifecycleHooks} from '@aurelia/runtime-html';",
    language === 'ts' ? "import type {Params, RouteNode} from '@aurelia/router';" : '',
    body,
    "class Unrelated { loading(params, next){ return params.unrelated; } }",
    "@lifecycleHooks() class Global { canLoad(vm, params, next){ return vm.permission && params.external; } }",
    "@customElement({ name:'unmounted-page', template:'Other' }) class Unmounted { loading(params){ return params.hidden; } }",
  ].join('\r\n');
  fixture.save('tsconfig.json', JSON.stringify({
    compilerOptions: { allowJs: true, module: 'ESNext', target: 'ES2022', moduleResolution: 'Bundler', types: [] },
  }));
  fixture.save(file, original);
  fixture.save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import { route, RouterConfiguration } from '@aurelia/router';",
    "import { North, South } from './views.js';",
    "@route({routes:[{path:'north/:id', component:North},{path:'south/:id', component:South}]})",
    "@customElement({name:'host-app',template:'<au-viewport></au-viewport>'}) class App { loading(params){ return params.root; } }",
    "new Aurelia().register(StandardConfiguration,RouterConfiguration).app({component:App, host:document.body});",
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root, projectDiscovery: 'single-root' });
  onTestFinished(() => { runtime.retireWorkspaceIncarnation(); fixture.dispose(); });
  let text = original;
  const open = async () => (await runtime.openApp({ analysisDepth: 'runtime-topology' })).emission;
  let app = await open();
  return {
    original,
    change: async (value: string) => { fixture.save(file, value); text = value; app = await open(); },
    reads: () => hookReads(app),
    hit(marker: string) { return hookTargetAt(app, {filePath,offset: offset(text,marker)}); },
    check(marker: string, token: string, channel: 'params' | 'next.params', key: string | null) {
      const start = offset(text, marker);
      const end = start + token.length;
      const selection = {filePath,start,end};
      const read = this.hit(marker)?.read;
      expect(read, marker).toMatchObject({ channel, reason: null });
      expect(text.slice(start,end)).toBe(token);
      for (const index of [start, end - 1]) {
        expect(maybeImperativeNavigationTarget(filePath,text,index), marker).toBe(true);
        expect(hookTargetAt(app, {filePath,offset:index})).toMatchObject({ selection, key, read });
      }
      for (const index of [start - 1, end]) {
        expect(maybeImperativeNavigationTarget(filePath,text,index), marker).toBe(false);
        expect(hookTargetAt(app, {filePath,offset:index})).toBeNull();
      }
      expect(hookTargetAt(app, {filePath,offset:read!.method.start})?.reads).toContain(read);
    },
  };
}

const north = "@customElement({name:'north-entry',template:'North'}) export class North";
const south = "@customElement({name:'south-entry',template:'South'}) export class South";

test.each(['ts','js'])('the %s view-model slots, not the method spelling, own params and next.params', async language => {
  const args = language === 'js' ? 'input, next, old, options' : 'this: North, input: Params, next: RouteNode, old: RouteNode, options: object';
  const f = await setup(`${north} {
    loading(${args}) {
      const p = input, step = next;
      const route = step.params;
      const key = 'id';
      const { id: selected, tag = 'none' } = p;
      function shadow(p){ return p.fake; }
      return [p.id, input?.ref, next.params.id, step['params']['tag'], route[key], next.queryParams, old.params.id, options.id];
    }
    canLoad({id: item}, {params:{id: path}}) { return item === path; }
    canUnload(input){ return input.id; }
  }
  ${south} {}`, language);
  expect(f.reads()).toHaveLength(4);
  expect(f.reads().every(row => row.owner === 'North' && row.ownership === 'direct')).toBe(true);
  f.check('  |loading(', 'loading', 'params', null);
  f.check(language === 'ts' ? '|input: Params' : 'loading(|input,', 'input', 'params', null);
  f.check('[p.|id', 'id', 'params', 'id');
  f.check('input?.|ref', 'ref', 'params', 'ref');
  f.check('{ |id: selected', 'id', 'params', 'id');
  f.check('selected, |tag', 'tag', 'params', 'tag');
  f.check('next.|params.id', 'params', 'next.params', null);
  f.check('next.params.|id', 'id', 'next.params', 'id');
  f.check("step['params'][|'tag']", "'tag'", 'next.params', 'tag');
  f.check('route[|key]', 'key', 'next.params', 'id');
  f.check('canLoad({|id:', 'id', 'params', 'id');
  f.check('{params:{|id:', 'id', 'next.params', 'id');
  for (const marker of ['p.|fake','next.|queryParams','old.params.|id','options.|id','canUnload(|input','params.|unrelated',
    'vm.|permission','params.|external','params.|hidden','id: |selected']) expect(f.hit(marker), marker).toBeNull();
  if (language === 'ts') expect(f.hit('input: |Params')).toBeNull();
}, 60_000);

test('instance arrow fields mask prototypes and non-callable replacements cannot inherit a method', async () => {
  const f = await setup(`class Base { loading(model) { return model.inherited; } }
  ${north} extends Base { loading = (row) => row.direct; }
  ${south} extends Base {}`);
  expect(f.hit('row.|direct')?.read).toMatchObject({owner:'North',ownership:'direct',keys:['direct']});
  expect(f.hit('model.|inherited')?.reads.map(r=>r.owner)).toEqual(['South']);
  await f.change(f.original.replace('loading = (row) => row.direct;', 'loading = false;'));
  expect(f.reads().map(r=>r.owner)).toEqual(['South']);
  await f.change(f.original.replace('loading = (row) => row.direct;', ''));
  expect(f.hit('model.|inherited')?.reads.map(r=>r.owner).sort()).toEqual(['North','South']);
  await f.change(f.original);
  expect(f.hit('model.|inherited')?.reads.map(r=>r.owner)).toEqual(['South']);
}, 60_000);

test('shadowed JavaScript hooks and later replacements never claim the earlier callback', async () => {
  const f = await setup(`const name = 'loading';
  ${north} {
    loading(old) { return old.old; }
    loading(fresh) { return fresh.fresh; }
    constructor() {
      this.canLoad = init => !!init.first;
      Object.assign(this, {canLoad: actual => !!actual.last});
    }
  }
  ${south} {
    loading(ordinary) { return ordinary.label; }
    [name](computed) { return computed.selected; }
    constructor() {
      this.canLoad = ok => !!ok.healthy;
      /* replace */
    }
  }`, 'js');
  for (const marker of ['old.|old', 'init.|first', 'ordinary.|label']) {
    const target = f.hit(marker);
    expect.soft(target == null || !!target.read.reason, marker).toBe(true);
  }
  f.check('fresh.|fresh', 'fresh', 'params', 'fresh');
  f.check('ok.|healthy', 'healthy', 'params', 'healthy');
  await f.change(f.original.replace('/* replace */', "const field = 'canLoad'; this[field] = other => !!other.active;"));
  expect(f.hit('ok.|healthy')?.read.reason).toMatch(/replace/);
  await f.change(f.original);
  f.check('ok.|healthy', 'healthy', 'params', 'healthy');
}, 60_000);

test('a replaced argument, a write to its bag, or a replaced callback cannot authorize a value', async () => {
  const f = await setup(`${north} {
    loading(params, next) {
      const alias = params;
      alias.id = 'local';
      return [params.read, next.params.original];
    }
    canLoad(route) { route = {}; return route.denied; }
  }
  ${south} {
    loading(params){ return params.peer; }
    install() { this.loading = other; }
  }`);
  expect(f.hit('alias.|id')).toBeNull();
  expect(f.hit('params.|read')?.read.reason).toMatch(/changes/);
  expect(f.hit('next.params.|original')?.read.reason).toMatch(/changes/);
  expect(f.hit('route.|denied')?.read.reason).toMatch(/changes/);
  expect(f.hit('params.|peer')?.read.reason).toMatch(/replace/);
}, 60_000);

test('destructuring writes, computed mutators and an alias shadow stay distinct from healthy reads', async () => {
  const f = await setup(`${north} {
    canLoad(params) {
      ({params} = {params:{id:'local'}});
      return params.changed;
    }
    loading(input) {
      const op = 'assign';
      Object[op](input, {id:'local'});
      return input.replaced;
    }
  }
  ${south} {
    canLoad(params) {
      const shadow = {params};
      function dispatch(Object) { Object.assign(params, {id:'ok'}); }
      return params.untouched;
    }
    loading(params, next) {
      const node = next;
      function f(){ const node = params; return node.inner; }
      const k = 'params';
      return [node.params.right, next[k].value];
    }
  }`);
  expect(f.hit('params.|changed')?.read.reason).toMatch(/changes/);
  expect(f.hit('input.|replaced')?.read.reason).toMatch(/changes/);
  f.check('params.|untouched', 'untouched', 'params', 'untouched');
  f.check('node.|inner', 'inner', 'params', 'inner');
  f.check('node.params.|right', 'right', 'next.params', 'right');
  f.check('next[k].|value', 'value', 'next.params', 'value');
}, 60_000);
