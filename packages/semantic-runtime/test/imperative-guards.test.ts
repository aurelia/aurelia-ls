import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import type { IdentityHandle, ProductHandle } from '../src/kernel/handles.js';
import { collectImperativeNavigation } from '../src/router/imperative.js';
import { collectGuardNavigation } from '../src/router/imperative-guards.js';
import { canonicalTypeSystemPath } from '../src/type-system/source-file-path.js';

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'navigation-guards-'));
  mkdirSync(path.join(root, 'node_modules/@aurelia'), { recursive: true });
  for (const name of ['router', 'runtime-html']) {
    symlinkSync(realpathSync(path.resolve(import.meta.dirname, '../node_modules/@aurelia', name)),
      path.join(root, 'node_modules/@aurelia', name), process.platform === 'win32' ? 'junction' : 'dir');
  }
  function put(file: string, value: string) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, value);
    return target;
  }
  put('tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [],
      strict: true, skipLibCheck: true, allowJs: true, checkJs: true,
    },
  }));
  const main = (children: string, registration = '') => [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import { RouterConfiguration, route } from '@aurelia/router';",
    children,
    "@route({routes:[{id:'one',path:'',component:Page},{id:'two',path:'two',component:Page}, Other]})",
    "@customElement({name:'root-app', template:'<au-viewport></au-viewport>'})",
    "export class Root { canLoad() {return 'root should not be a guard';} }",
    'new Aurelia().register(StandardConfiguration,RouterConfiguration' + registration +
      ').app({host:document.body, component:Root}).start();',
  ].join('\r\n');
  async function inspect(source: string, guarded?: Map<string, number>) {
    put('app.ts', source);
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    try {
      const app = await runtime.openApp({ analysisDepth: 'binding-observation', applicationEntrypointPolicy: 'aggregate-independent-graphs' });
      if (guarded == null) return collectGuardNavigation(runtime.workspace.store, app.emission);
      const owners = new Map<IdentityHandle, Set<ProductHandle>>();
      const inputs = collectImperativeNavigation(runtime.workspace.store, app.emission, undefined, owners);
      for (const [identity, roots] of owners) {
        const definition = app.emission.resourceIndex.lookupByTargetIdentity(identity)!;
        guarded.set(definition.target.localName!, roots.size);
      }
      return inputs.filter(input => input.kind === 'guard');
    } finally { runtime.retireWorkspaceIncarnation(); }
  }
  return { root, put, main, inspect, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

test('guard inputs are real routed redirects, not every return inside canLoad or canUnload', async () => {
  const { root, put, main, inspect, dispose } = setup();
  try {
    put('contracts.ts', "export type { IRouteViewModel as Guarded } from '@aurelia/router';");
    const source = main([
      "import type { Guarded } from './contracts';",
      "const value = 'repor\\u0074s';",
      "class Cache { canLoad() { return 'unrelated'; } }",
      "interface IRouteViewModel {}",
      "class Fake implements IRouteViewModel { canLoad() {return 'fake';} }",
      "export class Unmounted implements Guarded { canLoad() {return 'unplaced';} }",
      "@customElement({name:'my-page',template:'Page 🌱'})",
      "export class Page {",
      " static canLoad() {return 'static';}",
      " canUnload() {return 'not-a-redirect';}",
      " loading() {return 'wrong-hook';}",
      " async canLoad(params: {a:boolean; b:string; c:boolean}) {",
      "   const log = [1].map(() => { return 'nested-return'; });",
      "   if (params.a) return 'reports'; if (params.c) return 'reports';",
      "   if (false) return 'never';",
      "   if (params.b) return params.b;",
      "   if (params.a) return false;",
      "   if (params.c) return log.length > 0;",
      "   if (params.b) return await Promise.resolve({ component:'reports' });",
      "   return params.a ? true : value;",
      "   return 'unreachable';",
      " }",
      "}",
      "@customElement({name:'my-other',template:'Other'})",
      "export class Other { canLoad = () => 'field'; }",
    ].join('\r\n'));
    const rows = await inspect(source);
    expect(rows.map(row => row.text)).toEqual([
      "'unplaced'", "'reports'", "'reports'", 'params.b', "{ component:'reports' }", 'value', "'field'",
    ]);
    const [unplaced, first, second, dynamic, object, alias, field] = rows;
    expect(unplaced).toMatchObject({ ownership: 'gap', ownerName: 'Unmounted' });
    expect(first).toMatchObject({ ownership: 'router', operation: 'canLoad', context: 'root', ownerName: 'Page' });
    expect(first!.source.start).toBeLessThan(second!.source.start);
    expect(dynamic).toMatchObject({ ownership: 'router', value: {kind: 'unknown'} });
    expect(object!.value).toMatchObject({ kind: 'object', slot: 'component', value: 'reports' });
    expect(alias!.value).toEqual({ kind: 'string', value: 'reports' });
    expect(field!.ownerName).toBe('Other');
    for (const row of rows) {
      expect(canonicalTypeSystemPath(row.source.filePath)).toBe(canonicalTypeSystemPath(path.join(root, 'app.ts')));
      expect(source.slice(row.source.start, row.source.end)).toBe(row.text);
    }
  } finally { dispose(); }
}, 60_000);

test('inherited guards stay attached to the routed owner, and an override shadows the base even in JS', async () => {
  const { put, main, inspect, dispose } = setup();
  try {
    const script = [
      "class Policy { canLoad() { return 'old-home'; } }",
      "export class Page extends Policy { static $au={type:'custom-element',name:'js-page',template:'Page'}; }",
      "export class Other extends Policy {",
      " static $au={type:'custom-element',name:'js-other',template:'Other'};",
      " canLoad() { return true; }",
      "}",
    ].join('\n');
    const file = put('views.js', script);
    const guarded = new Map<string, number>();
    const rows = await inspect(main("import { Page, Other } from './views.js';"), guarded);
    // The boolean-only override can veto navigation but is not a redirect site.
    expect(Object.fromEntries(guarded)).toEqual({ Page: 1, Other: 1 });
    expect(rows).toMatchObject([{
      ownerName: 'Page', ownership: 'router', operation: 'canLoad', context: 'root',
      source: { filePath: file, start: script.indexOf("'old-home'") }, text: "'old-home'",
    }]);
  } finally { dispose(); }
}, 60_000);

test('a lifecycle registry is not globally visible from a dependency or merely from its decorator', async () => {
  const { put, main, inspect, dispose } = setup();
  try {
    put('hooks.ts', [
      "import { lifecycleHooks as hook } from '@aurelia/runtime-html';",
      "@hook() export class Global { canLoad() { return 'global'; } }",
      "@hook() export class Local { canLoad() { return 'local'; } }",
      "@hook() export class Dormant { canLoad() { return 'dormant'; } }",
      "@hook() export class Field { canLoad = () => 'not-on-prototype'; }",
      "function lifecycleHooks() { return (T: any) => T; }",
      "@lifecycleHooks() export class Fake { canLoad() {return 'impostor';} }",
    ].join('\n'));
    const pages = [
      "import { Global, Local, Dormant, Field, Fake } from './hooks';",
      "@customElement({name:'page-view',template:'Page',dependencies:[Local,Fake,Field]}) export class Page {}",
      "@customElement({name:'other-view',template:'Other'}) export class Other {}",
    ].join('\n');
    const rows = await inspect(main(pages, ', Global'));
    expect(rows.every(row => row.ownership === 'router')).toBe(true);
    expect(rows.map(row => [row.ownerName, row.text]).sort()).toEqual([
      ['Other', "'global'"], ['Page', "'global'"], ['Page', "'local'"],
    ]);
    const without = await inspect(main(pages));
    expect(without.map(row => [row.ownerName, row.text])).toEqual([['Page', "'local'"]]);
  } finally { dispose(); }
}, 60_000);

test('one global hook registration does not leak to a second application mounting the same component', async () => {
  const { main, inspect, dispose } = setup();
  try {
    const source = main([
      "import { lifecycleHooks } from '@aurelia/runtime-html';",
      "@lifecycleHooks() export class Gate { canLoad() {return 'gate';} }",
      "@customElement({name:'one-page',template:'Page'}) export class Page { canLoad() {return 'member';} }",
      "@customElement({name:'other-page',template:'Other'}) export class Other {}",
      "@route({routes:[Page]})",
      "@customElement({name:'second-app',template:'<au-viewport></au-viewport>'}) class Second {}",
      "new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Second}).start();",
    ].join('\n'), ', Gate');
    const guarded = new Map<string, number>();
    const rows = await inspect(source, guarded);
    expect(Object.fromEntries(guarded)).toEqual({ Page: 2, Other: 1 });
    expect(rows.filter(row => row.text === "'gate'")).toHaveLength(2);
    const global = rows.find(row => row.text === "'gate'" && row.ownerName === 'Page')!;
    expect(global.ownership).toBe('router');
    expect(global.guardRoots).toHaveLength(1);
    expect(rows.find(row => row.text === "'member'")?.guardRoots).toBeUndefined();
  } finally { dispose(); }
}, 60_000);

test('a base declaration outside the app can limit navigation, but cannot supply a redirect site', async () => {
  const { put, main, inspect, dispose } = setup();
  try {
    put('node_modules/policy/package.json', JSON.stringify({ name: 'policy', version: '1.0.0', types: 'index.d.ts' }));
    put('node_modules/policy/index.d.ts', "export declare class External { canLoad(): 'reports' | false; }");
    const source = main([
      "import { External } from 'policy';",
      "@customElement({name:'one-page',template:'Page'}) export class Page extends External {}",
      "@customElement({name:'other-page',template:'Other'}) export class Other { static canLoad() {return false;} }",
    ].join('\n'));
    const guarded = new Map<string, number>();
    expect(await inspect(source, guarded)).toEqual([]);
    expect(Object.fromEntries(guarded)).toEqual({ Page: 1 });
  } finally { dispose(); }
}, 60_000);

test('assignment in a real constructor can supply an instance guard, but an opaque getter is not evaluated', async () => {
  const { main, inspect, dispose } = setup();
  try {
    const source = main([
      "import type { IRouteViewModel } from '@aurelia/router';",
      "class Base implements IRouteViewModel { canLoad() { return 'shadowed'; } }",
      "@customElement({name:'one-page',template:'Page'}) export class Page extends Base {",
      "  constructor() {super(); this.canLoad = () => 'assigned';}",
      "}",
      "@customElement({name:'other-page',template:'Other'}) export class Other {",
      "  get canLoad() { throw Error('not executed'); }",
      "}",
    ].join('\n'));
    const guarded = new Map<string, number>();
    const rows = await inspect(source, guarded);
    expect(Object.fromEntries(guarded)).toEqual({ Page: 1, Other: 1 });
    expect(rows).toMatchObject([
      { ownerName: 'Page', ownership: 'router', text: "'assigned'" },
      { ownerName: 'Other', ownership: 'gap', text: 'canLoad' },
    ]);
  } finally { dispose(); }
}, 60_000);

test('a same-version second runtime or declarations alone cannot prove lifecycle hook registration', async () => {
  const { put, main, inspect, dispose } = setup();
  try {
    const source = main([
      "import { Local } from './nested/hook';",
      "@customElement({name:'one-page',template:'Page',dependencies:[Local]}) export class Page {}",
      "@customElement({name:'other-page',template:'Other'}) export class Other {}",
    ].join('\n'));
    put('nested/hook.ts', [
      "import { lifecycleHooks } from '@aurelia/runtime-html';",
      "@lifecycleHooks() export class Local { canLoad() {return 'wrong-instance';} }",
    ].join('\n'));
    const dir = 'nested/node_modules/@aurelia/runtime-html/';
    put(dir + 'package.json', JSON.stringify({
      name: '@aurelia/runtime-html', version: '2.0.0-rc.2', types: 'index.d.ts', main: 'index.js',
    }));
    put(dir + 'index.d.ts', 'export declare function lifecycleHooks(): (value: any) => any;');
    expect(await inspect(source)).toMatchObject([{
      ownerName: 'Page', ownership: 'gap', text: "'wrong-instance'", reason: expect.stringMatching(/declarations|package/i),
    }]);
    put(dir + 'index.js', 'throw Error("project code must not execute");');
    expect(await inspect(source)).toMatchObject([{
      ownerName: 'Page', ownership: 'gap', text: "'wrong-instance'", reason: expect.stringMatching(/runtime-html instance/),
    }]);
  } finally { dispose(); }
}, 60_000);
