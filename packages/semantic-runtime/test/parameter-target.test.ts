import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, onTestFinished, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { maybeImperativeNavigationTarget } from '../src/router/imperative-selection.js';
import {
  parameterReadKeys, parameterReadProblem, parameterReadReceiver, parameterStorageReads, parameterTargetAt,
} from '../src/router/parameter-target.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

function offset(text: string, marker: string): number {
  const [before, after] = marker.split('|');
  const start = text.indexOf(before! + after!);
  expect(start, marker).toBeGreaterThanOrEqual(0);
  return start + before!.length;
}

test('published call identity, owned method and use ranges stay separate on the account/detail application', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/router-route-parameter-aggregation');
  const filePath = path.join(root, 'src/routes/detail-route.ts');
  const text = readFileSync(filePath, 'utf8');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const { emission } = await runtime.openApp({ analysisDepth: 'runtime-topology' });
    const all = emission.routeContextParameterReads.readRouteContextParameterReads();
    expect(all).toHaveLength(5);
    for (const [label, key, strategy] of [
      ['routeParams', 'id', 'child-first'], ['parentFirstParams', 'id', 'parent-first'],
      ['appendParams', 'id', 'append'], ['byRouteParams', 'id', 'by-route'],
      ['queryParams', 'mode', 'child-first'], ['queryParams', 'tag', 'child-first'],
    ] as const) {
      const expected = all.find(read => read.label === label)!;
      const call = offset(text, label + ' = resolve(IRouteContext).|getRouteParameters');
      const use = offset(text, 'this.' + label + '.|' + key);
      for (const start of [call, use]) {
        const method = start === call;
        const token = method ? 'getRouteParameters' : key;
        const at = (index: number) => parameterTargetAt(runtime.workspace.store, emission, { filePath, offset: index });
        const hit = at(start)!;
        expect(hit.read).toBe(expected);
        expect(hit.read.method).toEqual({ filePath, start: call, end: call + 18 });
        expect(hit.read.mergeStrategy).toEqual(strategy);
        expect(hit.key).toBe(method ? null : key);
        expect(hit.selection).toEqual({ filePath, start, end: start + token.length });
        expect(text.slice(hit.source.start, hit.source.end)).toBe(method
          ? text.slice(expected.call!.start, expected.call!.end) : 'this.' + label + '.' + key);
        expect(hit.storageMembers).toEqual(method ? undefined : [label]);
        for (const index of [start - 1, start, start + token.length - 1, start + token.length]) {
          const selected = index >= start && index < start + token.length;
          expect(maybeImperativeNavigationTarget(filePath, text, index)).toBe(selected);
          expect(!!at(index)).toBe(selected);
        }
      }
      expect(parameterReadProblem(emission, expected)).toBeNull();
      expect(parameterReadKeys(emission, expected)).toEqual(label === 'queryParams' ? ['mode', 'tag'] : ['id']);
      expect(parameterReadReceiver(emission, expected)?.receiver).toBe('IRouteContext');
    }
    for (const marker of ['<{ |id:', '|mergeStrategy:', 'mergeStrategy: \'|append', 'byRouteParams.id.|detail', '|includeQueryParams']) {
      const index = offset(text, marker);
      expect(maybeImperativeNavigationTarget(filePath, text, index)).toBe(false);
      expect(parameterTargetAt(runtime.workspace.store, emission, { filePath, offset: index })).toBeNull();
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

async function fixture(fields: string, ext = 'ts') {
  const app = linkedRouterReviewApp();
  const leaf = 'receipt.' + ext;
  const filePath = path.join(app.root, leaf);
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions: { allowJs: true, module: 'ESNext', target: 'ES2022', moduleResolution: 'Bundler', types: [] },
  }));
  const original = [
    '\ufeff// 🧭',
    "import {resolve as get} from '@aurelia/kernel';",
    "import {IRouteContext as Context} from '@aurelia/router';",
    "import {customElement} from '@aurelia/runtime-html';",
    "@customElement({ name: 'receipt-view', template: 'Receipt' }) export class Receipt {",
    fields,
    '}',
  ].join('\r\n');
  app.save(leaf, original);
  app.save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import { route, RouterConfiguration } from '@aurelia/router';",
    "import { Receipt } from './receipt.js';",
    "@route({ routes:[{path:'receipt/:id', component: Receipt}] }) @customElement({ name: 'host-app', template: '<au-viewport></au-viewport>' }) class App {}",
    "new Aurelia().register(StandardConfiguration,RouterConfiguration).app({component:App, host:document.body});",
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'single-root' });
  onTestFinished(() => { runtime.retireWorkspaceIncarnation(); app.dispose(); });
  let text = original;
  const open = async () => (await runtime.openApp({ analysisDepth: 'runtime-topology' })).emission;
  let emission = await open();
  function at(marker: string) {
    return parameterTargetAt(runtime.workspace.store, emission, { filePath, offset: offset(text, marker) });
  }
  return {
    at, original,
    storage(name: string) {
      const file = emission.typeSystem.readProgramSourceFileByHostPath(filePath)!;
      const owner = file.statements.find(ts.isClassDeclaration)!;
      const field = owner.members.filter(ts.isPropertyDeclaration).find(row => row.name.getText() === name)!;
      const read = emission.routeContextParameterReads.readRouteContextParameterReads()[0]!;
      return parameterStorageReads(emission, field, (read.component?.resolvedIdentityHandle ?? read.component?.identityHandle)!);
    },
    values: () => emission.routeContextParameterReads.readRouteContextParameterReads(),
    problem: (marker: string) => parameterReadProblem(emission, at(marker)!.read),
    async change(source: string) { app.save(leaf, source); text = source; emission = await open(); },
    token(marker: string) {
      const selection = at(marker)!.selection;
      expect(maybeImperativeNavigationTarget(filePath, text, selection.start)).toBe(true);
      return text.slice(selection.start, selection.end);
    },
  };
}

test.each(['ts', 'js'])('a .%s property use needs a real reader and a stable binding, not the same name', async ext => {
  const f = await fixture(`scope = get(Context);
  params = this.scope.getRouteParameters();
  byKey = this.scope['getRouteParameters']({mergeStrategy:'append'});
  go() {
    const p = this.params, copy = p;
    const key = 'id';
    const arbitrary = { getRouteParameters(){ return { id: 'local' }; } };
    let moving = this.params;
    const fake = arbitrary.getRouteParameters();
    const direct = this.scope.getRouteParameters().id;
    const { id } = this.params;
    const { id: selected = 'unknown', ...rest } = copy;
    const { 'id': named } = this.scope.getRouteParameters();
    const { id: other } = fake;
    return [copy.id, this.params?.id, this.byKey['id'], this.params[key], moving.id, fake.id,
      this.params.id.extra, this.params['i\\x64'], this.params[key + 'x']];
  }
  other() { const copy = { id: 'shadow' }; return copy.id; }
  setValue() { this.params.id = 'write'; }
  `, ext);
  expect(f.values()).toHaveLength(4);
  const primary = f.at('params = this.scope.|getRouteParameters')!.read;
  for (const marker of ['[copy.|id', 'this.params?.|id', 'this.params[|key]', "this.params[|'i\\x64']"]) {
    expect(f.at(marker)?.key, marker).toBe('id');
    expect(f.at(marker)?.read).toBe(primary);
    expect(f.token(marker)).not.toBe('');
  }
  expect(f.at("this.byKey[|'id']")!.read.mergeStrategy).toBe('append');
  expect(f.token("scope[|'getRouteParameters']")).toBe("'getRouteParameters'");
  expect(f.at('getRouteParameters().|id')!.read).not.toBe(primary);
  expect(f.at('const { |id }')?.read).toBe(primary);
  expect(f.at('{ |id: selected')?.read).toBe(primary);
  expect(f.at("const { |'id': named")?.key).toBe('id');
  for (const marker of ['arbitrary.|getRouteParameters', 'fake.|id', 'moving.|id', 'return copy.|id',
    'params.id.|extra', 'params.|id =', "this.params[|key + 'x']", 'id: |selected', "...|rest", "id: selected = '|unknown", "{ |id: other"]) {
    expect(f.at(marker), marker).toBeNull();
  }
  await f.change(f.original.replace('setValue() {', 'setValue() { this.params = {};'));
  expect(f.at('[copy.|id')).toBeNull();
  expect(f.at('this.params?.|id')).toBeNull();
  await f.change(f.original);
  expect(f.at('[copy.|id')?.key).toBe('id');
}, 90_000);

test.each(['ts', 'js'])('template-only storage in .%s follows declarations, not the shape or the spelling of a key', async ext => {
  const f = await fixture(`child = get(Context).getRouteParameters();
  parent = get(Context).getRouteParameters({mergeStrategy:'parent-first'});
  alias = this.parent;
  unrelated = { id: 'local' };
  change() { /* replace */ }`, ext);
  expect(f.storage('child')?.reads[0]?.mergeStrategy).toBe('child-first');
  expect(f.storage('parent')?.reads[0]?.mergeStrategy).toBe('parent-first');
  expect(f.storage('alias')?.reads[0]).toBe(f.storage('parent')?.reads[0]);
  expect(f.storage('alias')?.storageMembers).toEqual(['alias', 'parent']);
  expect(f.storage('unrelated')).toBeNull();
  await f.change(f.original.replace('/* replace */', "Object.assign(this, { parent: {id:'local'} });"));
  expect(f.storage('parent')).toBeNull();
  expect(f.storage('alias')).toBeNull();
  expect(f.storage('child')?.reads[0]?.mergeStrategy).toBe('child-first');
  await f.change(f.original);
  expect(f.storage('alias')?.reads[0]?.mergeStrategy).toBe('parent-first');
}, 90_000);

test('runtime options, not type arguments, decide merge and query authority', async () => {
  const f = await fixture(`scope = get(Context);
  read(useChild:boolean) {
    const policy = useChild ? {mergeStrategy:'child-first' as const} : {};
    const spread = this.scope.getRouteParameters({mergeStrategy:'parent-first', ...policy});
    const dynamic = this.scope.getRouteParameters({includeQueryParams:useChild});
    const omitted = this.scope.getRouteParameters();
    const typed = this.scope.getRouteParameters<{id:string},'append'>();
    const explicit = this.scope.getRouteParameters({mergeStrategy:'by-route', includeQueryParams:false});
    const clear = this.scope.getRouteParameters({mergeStrategy:undefined, includeQueryParams:undefined});
    const opts = {mergeStrategy:'parent-first',includeQueryParams:true} as const;
    const alias = this.scope.getRouteParameters(opts);
  }`);
  const row = (name: string) => f.at(name + ' = this.scope.|getRouteParameters')!.read;
  expect(row('spread')).toMatchObject({ mergeStrategy: 'unknown', runtimeOptionsProblem: expect.any(String) });
  expect(row('dynamic')).toMatchObject({ mergeStrategy: 'child-first', runtimeOptionsProblem: expect.stringMatching(/includeQueryParams/) });
  for (const name of ['omitted', 'typed', 'clear']) {
    expect(row(name)).toMatchObject({ mergeStrategy: 'child-first', includeQueryParams: null });
    expect(row(name).runtimeOptionsProblem).toBeUndefined();
  }
  expect(row('explicit')).toMatchObject({ mergeStrategy: 'by-route', includeQueryParams: false });
  expect(row('alias')).toMatchObject({ mergeStrategy: 'parent-first', includeQueryParams: true });
}, 60_000);

test('a fresh helper call in loading is never labeled as the hook argument or its enclosing method', async () => {
  const f = await fixture(`scope = get(Context);
  stored = this.scope.getRouteParameters();
  first = this.scope.getRouteParameters().id;
  loading(params) {
    const row = (this.scope.getRouteParameters() as {id: string});
    const value = this.scope.getRouteParameters().id;
    this.fresh = String(this.scope.getRouteParameters().id);
  }`);
  expect(f.values().map(read => read.label)).toEqual(['stored', undefined, 'row', undefined, undefined]);
}, 60_000);

test('receiver proof stays separate from a valid Aurelia declaration and can be restored', async () => {
  const f = await fixture(`scope = get(Context);
  route = this.scope.getRouteParameters();
  get id() { return this.route.id; }
  read(other: Context) {
    const external = other.getRouteParameters();
    const parent = this.scope.parent?.getRouteParameters();
    return [external.id, parent?.id];
  }
  update(other: Context) { /* source */ }`);
  expect(f.problem('this.route.|id')).toBeNull();
  expect(f.problem('external.|id')).toMatch(/suppl|caller|instance/);
  expect(f.problem('parent?.|id')).toMatch(/context/);
  for (const text of ['this.scope = other;', "Reflect.set(this, 'scope', other);"]) {
    await f.change(f.original.replace('/* source */', text));
    expect(f.problem('this.route.|id')).toMatch(/reassigned/);
    await f.change(f.original);
    expect(f.problem('this.route.|id')).toBeNull();
  }
}, 90_000);

test('a later JS field cannot supply a context or stored record to an earlier initializer', async () => {
  const f = await fixture(`early = this.scope.getRouteParameters();
  scope = get(Context);
  first = this.params.id;
  params = this.scope.getRouteParameters();
  second = this.params.id;
  get read() { return this.params.id; }`, 'js');
  expect(f.problem('early = this.scope.|getRouteParameters')).toMatch(/initializ/);
  expect(f.problem('params = this.scope.|getRouteParameters')).toBeNull();
  expect(f.at('first = this.params.|id')).toBeNull();
  expect(f.at('second = this.params.|id')?.key).toBe('id');
  expect(f.at('return this.params.|id')?.key).toBe('id');
}, 60_000);

test.each(['ts', 'js'])('an early context alias in .%s stays uninitialized through later copies, not delayed readers', async ext => {
  const f = await fixture(`lost = this.future;
  lazy = () => this.future.getRouteParameters().id;
  future = get(Context);
  live = this.future;
  copies = this['lost'];
  copied = this.copies;
  positive = this.live?.getRouteParameters();
  negative = this.lost?.getRouteParameters();
  chained = this.copied?.getRouteParameters();
  miss = this.negative?.id;
  hit = this.positive?.id;
  later() { return this.future.getRouteParameters().id; }`, ext);
  const failures = ['this.lost?.|getRouteParameters', 'this.copied?.|getRouteParameters', 'this.negative?.|id'];
  const healthy = ['this.live?.|getRouteParameters', 'this.positive?.|id', '=> this.future.|getRouteParameters',
    'later() { return this.future.|getRouteParameters'];
  for (const marker of failures) expect(f.problem(marker), marker).toMatch(/initializ/);
  for (const marker of healthy) expect(f.problem(marker), marker).toBeNull();
  await f.change(f.original.replace('future = get(Context);', '').replace('lost =', 'future = get(Context); lost ='));
  for (const marker of [...failures, ...healthy]) expect(f.problem(marker), marker).toBeNull();
  await f.change(f.original);
  for (const marker of failures) expect(f.problem(marker), marker).toMatch(/initializ/);
}, 90_000);

test('a template-only alias in a second script keeps its actual backing field and concrete owner', async () => {
  const app = linkedRouterReviewApp();
  const source = `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import {route, RouterConfiguration} from '@aurelia/router';
    import {Common} from './common';
    @customElement({name:'north-entry',template:'North'}) class North extends Common {
      preview = this.shared;
    }
    @customElement({name:'south-entry',template:'South'}) class South extends Common {
      preview = this.shared;
    }
    @route({routes:[{path:'north/:id', component:North},{path:'south/:id', component:South}]})
    @customElement({name:'root-app',template:'<au-viewport></au-viewport>'}) class App {}
    new Aurelia().register(StandardConfiguration,RouterConfiguration).app({component:App, host:document.body});`;
  app.save('common.ts', `import { resolve } from '@aurelia/kernel'; import { IRouteContext } from '@aurelia/router';
    export class Common { shared = resolve(IRouteContext).getRouteParameters<{id:string}>(); }`);
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'single-root' });
  try {
    for (const change of ['', "override shared = {id:'local'};", "reset(){this.preview={id:'local'};}", '']) {
      app.save('app.ts', source.replace('preview =', change + ' preview ='));
      const { emission } = await runtime.openApp({ analysisDepth: 'runtime-topology' });
      const reads = emission.routeContextParameterReads.readRouteContextParameterReads();
      expect(reads).toHaveLength(2);
      const file = emission.typeSystem.readProgramSourceFileByHostPath(path.join(app.root, 'app.ts'))!;
      for (const component of file.statements.filter(ts.isClassDeclaration).slice(0, 2)) {
        const field = component.members.filter(ts.isPropertyDeclaration).find(x => x.name.getText() === 'preview')!;
        for (const read of reads) {
          const owner = (read.component?.resolvedIdentityHandle ?? read.component?.identityHandle)!;
          const hit = parameterStorageReads(emission, field, owner);
          const name = component.name!.text;
          if (name !== read.component?.localName || change && name === 'North') expect(hit).toBeNull();
          else {
            expect(hit?.reads[0]).toBe(read);
            expect(hit?.storageMembers).toEqual(['preview', 'shared']);
          }
        }
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('inherited consumers consult the selected member on each concrete routed owner', async () => {
  const app = linkedRouterReviewApp();
  const filePath = path.join(app.root, 'app.ts');
  const source = `import {resolve} from '@aurelia/kernel';
    import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import {route, RouterConfiguration, IRouteContext} from '@aurelia/router';
    class Common {
      shared = resolve(IRouteContext).getRouteParameters<{id:string}>();
      other = resolve(IRouteContext).getRouteParameters<{id:string}>();
      get sharedId(){return this.shared.id;}
      get otherId(){return this.other.id;}
    }
    @customElement({name:'north-entry',template:'North'}) class North extends Common { /* override */ }
    @customElement({name:'south-entry',template:'South'}) class South extends Common {}
    @route({ routes:[{path:'north/:id', component:North},{path:'south/:id', component:South}] })
    @customElement({name:'root-app',template:'<au-viewport></au-viewport>'}) class App {}
    new Aurelia().register(StandardConfiguration,RouterConfiguration).app({component:App, host:document.body});`;
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'single-root' });
  try {
    for (const change of ['', "override shared = {id:'local'};", "constructor(){super(); this.shared={id:'local'};}", '']) {
      const current = source.replace('/* override */', change);
      app.save('app.ts', current);
      const { emission } = await runtime.openApp({ analysisDepth: 'runtime-topology' });
      const hit = (marker: string) => parameterTargetAt(runtime.workspace.store, emission,
        { filePath, offset: offset(current, marker) })!;
      const declaration = hit('shared = resolve(IRouteContext).|getRouteParameters');
      const consumed = hit('this.shared.|id');
      expect(declaration.reads).toHaveLength(2);
      expect(declaration.reads.map(read => parameterReadProblem(emission, read))).toEqual([null, null]);
      expect(hit('this.other.|id').reads).toHaveLength(2);
      const file = emission.typeSystem.readProgramSourceFileByHostPath(filePath)!;
      const base = file.statements.find(ts.isClassDeclaration)!;
      const [shared, other] = base.members.filter(ts.isPropertyDeclaration);
      for (const read of declaration.reads) {
        const owner = (read.component?.resolvedIdentityHandle ?? read.component?.identityHandle)!;
        const masked = !!change && read.component?.localName === 'North';
        expect(parameterReadKeys(emission, read)).toEqual(masked ? [] : ['id']);
        expect(parameterStorageReads(emission, shared!, owner)?.reads[0]).toBe(masked ? undefined : read);
        expect(parameterStorageReads(emission, other!, owner)?.reads[0]?.label).toBe('other');
      }
      expect(consumed.reads.map(read => read.component?.localName).sort()).toEqual(change ? ['South'] : ['North', 'South']);
      expect(!!consumed.partial).toBe(!!change);
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
