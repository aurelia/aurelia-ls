import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { SemanticAppDiagnosticsResult, SemanticRouterIssuesResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import * as imperative from '../src/router/imperative.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const kind = 'non-callable-route-hook';
const mount = "{ path:'items/:id', component:Item }";
const registration = (routes = mount, router = true) => `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { RouterConfiguration, route } from '@aurelia/router';
import { Item } from './views.js';
@route({routes:[${routes}]})
@customElement({name:'root-app',template:'<au-viewport></au-viewport>'})
class App { loaded = 'app'; }
new Aurelia().register(StandardConfiguration${router ? ',RouterConfiguration' : ''}).app({component:App,host:document.body}).start();`;

async function fixture(body: string, language = 'ts', routes = mount, additional: Record<string, string> = {}) {
  const app = linkedRouterReviewApp();
  const file = 'views.' + language;
  const source = (body: string) => [
    "import { customElement } from '@aurelia/runtime-html';",
    "import { route } from '@aurelia/router';",
    '/* 🚚 exact UTF-16 ranges */',
    body,
    "@customElement({name:'unmounted-card',template:'Other'}) class Other { loaded = ''; }",
    "@route({path:'not-in-the-app'}) @customElement({name:'orphan-view',template:'Orphan'}) class Orphan { loading = false; }",
  ].join('\r\n');
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions: { allowJs: true, module: 'ESNext', target: 'ES2022', moduleResolution: 'Bundler', types: [], skipLibCheck: true },
  }));
  app.save('app.ts', registration(routes));
  app.save(file, source(body));
  for (const [fileName, text] of Object.entries(additional)) app.save(fileName, text);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'single-root' });
  onTestFinished(() => { runtime.retireWorkspaceIncarnation(); app.dispose(); });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const common = { projectKey, appRetention: 'retain-app', page: { size: 100 } } as const;
  const diagnostics = async (target?: string) => {
    const filePath = target && path.join(app.root, target);
    const answer = await runtime.answerAppQuery({ ...common, kind: 'app-diagnostics',
      ...(filePath && { sourceFile: { filePath }, sourceFilePath: filePath }) });
    return (answer.value as SemanticAppDiagnosticsResult).rows.filter(row => row.diagnosticKind === kind);
  };
  const issues = async () => {
    const answer = await runtime.answerAppQuery({ ...common, kind: 'router-issues' });
    return (answer.value as SemanticRouterIssuesResult).rows.filter(row => row.issueKind === kind);
  };
  return { app, file, source, diagnostics, issues, change: (body: string) => app.save(file, source(body)) };
}

const item = (body: string) => `@customElement({name:'item-page', template:'Item'}) export class Item { ${body} }`;

test('check the provider only for a possible collision, once for all paths and fields of one registration', async () => {
  const providers = vi.spyOn(imperative, 'routerProviderProblem');
  onTestFinished(() => { providers.mockRestore(); });
  const paths = mount + ", { path:'orders/:id', component:Item }";
  const t = await fixture(item("loading() {} loaded() {}"), 'ts', paths);
  expect(await t.issues()).toEqual([]);
  expect(providers).not.toHaveBeenCalled();

  t.change(item("loading = false; loaded = '';"));
  expect((await t.issues()).map(row => row.property).sort()).toEqual(['loaded', 'loading']);
  expect(providers).toHaveBeenCalledTimes(1);

  const custom = "import { Registration } from '@aurelia/kernel';\nimport { IRouter } from '@aurelia/router';\n"
    + registration(paths).replace('StandardConfiguration,RouterConfiguration',
      'StandardConfiguration,Registration.instance(IRouter, {} as IRouter),RouterConfiguration');
  t.app.save('app.ts', custom);
  expect(await t.issues()).toEqual([]);
  expect(providers).toHaveBeenCalledTimes(2);
  t.app.save('app.ts', registration(paths));
  expect(await t.issues()).toHaveLength(2);
}, 90_000);

test.each(['ts', 'js'])('a loaded field updated from route data breaks a routed %s component, not the app or its peers', async language => {
  const body = item("loaded = ''; loading(params) { this.loaded = String(params.id ?? ''); }");
  const t = await fixture(body, language, mount + ", { path:'orders/:id', component:Item }");
  const rows = await t.diagnostics(t.file);
  const start = t.source(body).indexOf('loaded');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    diagnosticDomain: 'router', diagnosticKind: kind, diagnosticAuthority: 'framework-runtime-behavior',
    severity: 'warning', frameworkErrorCode: null, suggestion: null, relatedQueryKind: 'router-issues',
    source: { path: t.file, start, end: start + 'loaded'.length },
  });
  expect(rows[0]!.summary).toContain('loaded');
  expect(rows[0]!.summary).toContain('Item');
  expect(rows[0]!.summary).toContain('Rename');
  expect(rows[0]!.relatedInformation).toHaveLength(2);
  expect(rows[0]!.relatedInformation.map(row => row.source?.path)).toEqual(['app.ts', 'app.ts']);
  expect(await t.diagnostics()).toHaveLength(1);
  expect(await t.diagnostics('app.ts')).toHaveLength(0);
  expect(await t.issues()).toMatchObject([{ property: 'loaded', actual: 'string', component: 'Item' }]);
  t.change(body.replaceAll('loaded', 'loadedId'));
  expect(await t.diagnostics(t.file)).toEqual([]);
  t.change(body);
  expect(await t.diagnostics(t.file)).toHaveLength(1);
  t.app.save('app.ts', registration(''));
  expect(await t.diagnostics(t.file)).toEqual([]);
  t.app.save('app.ts', registration(mount, false));
  expect(await t.diagnostics(t.file)).toEqual([]);
  t.app.save('app.ts', registration());
  expect(await t.diagnostics(t.file)).toHaveLength(1);
}, 150_000);

test('all five instance hooks are callable contracts, not arbitrary fields or similarly named configuration keys', async () => {
  const body = item("canLoad = false; loading = true; 'loaded' = 0; ['canUnload'] = null; unloading = []; getRouteConfig = 1;");
  const t = await fixture(body);
  const names = ['canLoad', 'loading', 'loaded', 'canUnload', 'unloading'];
  const issues = await t.issues();
  expect(issues.map(row => row.property).sort()).toEqual(names.sort());
  for (const { property, source } of issues) {
    expect(t.source(body).slice(source!.start!, source!.end!)).toBe(property);
  }
  t.app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  expect((await t.diagnostics(t.file)).length).toBe(5);
  t.change(item(`canLoad() {return true;} loading = function () {}; loaded = async () => {};
    canUnload = () => true; unloading() {} loadedId = ''; #loaded = 0; static loading = true;`));
  expect(await t.issues()).toEqual([]);
}, 100_000);

test('honor effective instance members, function replacements and uncertainty', async () => {
  const t = await fixture("class Base { loaded = ''; } " + item('').replace('class Item', 'class Item extends Base'));
  expect(await t.issues()).toMatchObject([{ component: 'Item', property: 'loaded' }]);
  t.change("class Base { loaded = ''; } " + item('loaded = () => {};').replace('class Item', 'class Item extends Base'));
  expect(await t.issues()).toEqual([]);
  t.change(item(`
    loaded = '';
    constructor() { this.loaded = () => {}; }
    loading = maybeHook();
    declare canLoad: string;
    canUnload!: boolean;
    get unloading() { return maybeHook(); }
  `));
  expect(await t.issues()).toEqual([]);
  t.change(item(`loaded = '';
    loading() { this.loaded = this.callback; }
    callback() {}
  `));
  expect(await t.issues()).toEqual([]);
  t.change(item("loaded = ''; constructor() {Object.assign(this, {loaded() {}});}"));
  expect(await t.issues()).toEqual([]);
  t.change(item('loaded: boolean; constructor() {this.loaded = false;}'));
  expect(await t.issues()).toMatchObject([{ property: 'loaded', actual: 'boolean' }]);
}, 120_000);

test('constructor-created JS slots need a real write and must survive later replacements', async () => {
  const body = item("constructor() { this['loaded'] = false; }");
  const t = await fixture(body, 'js');
  const start = t.source(body).indexOf('loaded');
  expect(await t.diagnostics(t.file)).toMatchObject([{ source: { start, end: start + 'loaded'.length } }]);
  t.change(item('constructor() { this.loaded = false; } loading() { this.loaded = () => {}; }'));
  expect(await t.issues()).toEqual([]);
  t.change(item("loaded = ''; loading() { const vm = this; const key = 'loaded'; vm[key] = () => {}; }"));
  expect(await t.issues()).toEqual([]);
  t.change(item("loaded = ''; loading() { function String() { return () => {}; } this.loaded = String(); }"));
  expect(await t.issues()).toEqual([]);
}, 100_000);

test('do not assume an instance slot survives a computed override, parameter property, escape or missing declaration', async () => {
  const t = await fixture("const key = 'loaded'; " + item("loaded = ''; [key] = () => {};"));
  expect(await t.issues()).toEqual([]);
  t.change("class Base { loaded = ''; } " + item('constructor(public loaded: () => void) { super(); }')
    .replace('class Item', 'class Item extends Base'));
  expect(await t.issues()).toEqual([]);
  t.change('function install(vm) { vm.loaded = () => {}; } ' + item("loaded = ''; loading() { install(this); }"));
  expect(await t.issues()).toEqual([]);
  t.change(item("constructor() { this.loaded = ''; } loading() { this.loaded = () => {}; }"));
  expect(await t.issues()).toEqual([]);
  t.change(item("loaded = ''; loading(params) { this.loaded = params.id; }"));
  expect(await t.issues()).toEqual([]);
}, 120_000);

test('join inherited slots to the actual mount, not the name of the class, and retract when the base changes', async () => {
  const body = "import { Base } from './base.js'; " + item('').replace('class Item', 'class Item extends Base');
  const t = await fixture(body, 'ts', mount, {
    'base.ts': "export class Base { loaded = ''; }",
    'other.ts': "import { customElement } from '@aurelia/runtime-html'; " + item("loaded = 'different';").replace('item-page', 'other-page'),
  });
  expect(await t.diagnostics('base.ts')).toMatchObject([{ source: { path: 'base.ts', start: 20, end: 26 } }]);
  expect(await t.diagnostics('other.ts')).toEqual([]);
  t.app.save('base.ts', 'export class Base { loaded() {} }');
  expect(await t.diagnostics('base.ts')).toEqual([]);
  t.app.save('app.ts', registration().replace('./views.js', './other.js'));
  expect(await t.diagnostics('other.ts')).toHaveLength(1);
  t.app.save('app.ts', registration());
  expect(await t.diagnostics('other.ts')).toEqual([]);
}, 120_000);

test('a replaced table or a string resolved through competing local dependencies cannot establish an instance', async () => {
  const t = await fixture(item("loaded = '';"));
  expect(await t.issues()).toHaveLength(1);
  // The runtime prefers the returned table, not the decorator's children.
  t.app.save('app.ts', registration().replace("loaded = 'app';", 'getRouteConfig() { return { routes: [] }; }'));
  expect(await t.issues()).toEqual([]);
  // Even registering Item at the root cannot prove the instance: a local
  // partial definition with the same name wins during string resolution.
  t.app.save('app.ts', registration("{ path:'items/:id', component:'item-page' }")
    .replace(',RouterConfiguration)', ',Item,RouterConfiguration)')
    .replace("name:'root-app'", "name:'root-app',dependencies:[{name:'item-page',template:'Local'}]"));
  expect(await t.issues()).toEqual([]);
  t.app.save('app.ts', registration());
  expect(await t.issues()).toHaveLength(1);
}, 100_000);
