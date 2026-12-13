import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { collectImperativeNavigation, imperativeRegistrationProblem } from '../src/router/imperative.js';
import type { ImperativeNavigationInput } from '../src/router/imperative-types.js';

function setup() {
  // Resolve the workspace's actual linked runtime-html, kernel and router packages.
  const root = mkdtempSync(path.resolve(import.meta.dirname, '../.tmp-imperative-navigation-'));
  function put(file: string, value: string | object) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
    return target;
  }
  put('package.json', { name: 'review', type: 'module', private: true });
  put('tsconfig.json', {
    compilerOptions: { module: 'ESNext', target: 'ES2022', moduleResolution: 'Bundler', types: [], allowJs: true },
    include: ['src'], exclude: ['src/excluded.ts'],
  });
  return { root, put, dispose: () => rmSync(root, { force: true, recursive: true }) };
}

const declarations = [
  "import { resolve, Registration, lazy } from '@aurelia/kernel';",
  "import { IRouter as Service, IRouteContext as Scope, IContextRouter, route, RouterConfiguration } from '@aurelia/router';",
  "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
  'const fake = { load(name: string) { return name; } };',
  'const target = "reports";',
  "class Commands { readonly router = resolve(Service); back() { return this.router.load('inherited'); } }",
  "@customElement({ name: 'section', template: 'Section' })",
  'class Section extends Commands {',
  '  readonly #local = resolve(IContextRouter);',
  '  readonly context = resolve(Scope);',
  '  async click(flag: boolean, text: string, options: object, key: string) {',
  '    const router = this.router;',
  '    // 🚉 Repeated arguments are independent, even when escaped to the same value.',
  "    fake.load('reports'); router.load('reports'); router.load('reports'); router.load('rep\\u006frts');",
  "    router['load'](target); this.#local.load('local');",
  "    router.generatePath('generate', this); this.#local.isActive('active');",
  "    this.context.generateRootedPath('rooted'); this.context.generateRelativePath('relative');",
  "    router.createViewportInstructions('instruction', null, null);",
  "    router.load('here', { context: this.context });",
  "    router.load('parent', { context: this.context.parent ?? null });",
  "    router.load('root', { context: this.context.root });",
  "    this.#local.load('reset', { context: null }); this.#local.load('clear', { context: undefined });",
  "    const where = { context: this }; router.load('alias', where);",
  "    this.#local.load('spread', { context: this, ...options });",
  "    router.load('callback', { context: options });",
  "    router.load('query', { queryParams: { page: 1 } });",
  "    router.load('history', { historyStrategy:'none' });",
  "    router.createViewportInstructions('traverse', null, '/base');",
  "    [1].map(function () { return router.load('other-this', { context:this }); });",
  "    const selected = flag ? router : fake; selected.load('branch');",
  "    (fake as unknown as Service).load('cast');",
  "    router.load(text); router[key]('method');",
  "    const unbound = router.load; unbound('indirect');",
  "    const { load: open } = router; open('extracted');",
  "    const bound = router.load.bind(router); bound('delegate');",
  "    router.load.call(router, 'call'); router.load.apply(router, ['apply']);",
  "    const forward = (input: string) => router.load(input); forward('forwarded');",
  '  }',
  '}',
  "@customElement({ name:'override', template:'Override' })",
  "class Override extends Commands { back() { return this.router.load('overridden'); } }",
  "@route({ routes: [Section, Override] })",
  "@customElement({ name: 'shell', template: '<au-viewport></au-viewport>' })",
  'class Shell {',
  '  direct = resolve(IContextRouter);',
  '  later = resolve(lazy(IContextRouter));',
  "  click() { this.direct.load('eager-root'); this.later().load('deferred-root'); }",
  '}',
].join('\r\n');
const registration = 'new Aurelia().register(StandardConfiguration,RouterConfiguration).app({ component: Shell, host: document.body });';

test('places real calls by receiver and options, preserving authored ranges and indirect review boundaries', async () => {
  const fixture = setup();
  const script = declarations + '\r\n' + registration;
  const file = fixture.put('src/main.ts', script);
  const control = "import type { IRouter } from '@aurelia/router'; export function route(r: IRouter) { r.load('uninvoked'); }";
  fixture.put('src/unused.ts', control);
  fixture.put('src/excluded.ts', control);
  fixture.put('src/not-me.spec.ts', control);
  fixture.put('src/ambient.d.ts', 'declare const navigator: { load(text:string): void };');
  fixture.put('src/unrelated.js', "const db = { load(x){return x;} }; db.load('unrelated');");
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root, projectDiscovery: 'single-root' });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const read = (signal?: AbortSignal) => collectImperativeNavigation(runtime.workspace.store, app.emission, signal);
    const rows = read();
    expect(read()).toEqual(rows);
    expect(() => read(AbortSignal.abort(new Error('stop')))).toThrow('stop');
    expect(rows.filter(row => row.source.filePath !== file)).toMatchObject([{
      text: "'uninvoked'", ownership: 'router', contract: true, context: 'root',
    }]);
    const body = rows.filter(row => row.source.filePath === file);
    for (const row of body) {
      expect(script.slice(row.source.start, row.source.end)).toBe(row.text);
      expect(row.ownerIdentity).not.toBeNull();
      expect(script.slice(row.ownerSource!.start, row.ownerSource!.end)).toBe(row.ownerName);
    }
    const at = (name: string) => body.find(row => row.text === "'" + name + "'")!;
    expect(body.filter(row => row.text === "'reports'").map(row => row.ownership)).toEqual(['not-ours', 'router', 'router']);
    const same = body.filter(row => row.value.kind === 'string' && row.value.value === 'reports');
    expect(same.map(row => row.text)).toEqual(["'reports'", "'reports'", "'rep\\u006frts'", 'target']);
    expect(new Set(same.map(row => row.source.start)).size).toBe(4);
    expect(at('inherited').ownerName).toBe('Section');
    expect(at('overridden').ownerName).toBe('Override');
    const exact = {
      owner: ['here', 'local', 'generate', 'active', 'relative', 'rooted', 'alias'],
      root: ['instruction', 'root', 'reset', 'clear'],
      parent: ['parent'],
    };
    for (const [context, names] of Object.entries(exact)) {
      for (const name of names) expect(at(name), name).toMatchObject({ context, reason: null, ownership: 'router' });
    }
    for (const name of ['spread', 'callback', 'query', 'history', 'traverse', 'other-this']) {
      expect(at(name), name).toMatchObject({ context: 'unknown', reason: expect.any(String), ownership: 'router' });
    }
    for (const name of ['branch', 'cast', 'method', 'indirect', 'extracted', 'delegate', 'call', 'forwarded']) {
      expect(at(name), name).toMatchObject({ context: 'unknown', reason: expect.any(String), ownership: 'gap' });
    }
    expect(body.find(row => row.text === "['apply']")?.ownership).toBe('gap');
    for (const name of ['text', 'input']) {
      expect(body.find(row => row.text === name)).toMatchObject({ context: 'root', value: { kind: 'unknown' } });
    }
    const options = app.emission.routerOptions.readRouterOptions()[0]!;
    const problem = (row: ImperativeNavigationInput) => imperativeRegistrationProblem(app.emission, row, options);
    expect(problem(at('local'))).toBeNull();
    expect(problem(at('eager-root'))).toMatch(/after root construction/u);
    expect(problem(at('deferred-root'))).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);

test('the router configuration alone does not prove which provider is injected', async () => {
  const fixture = setup();
  const write = (value: string) => fixture.put('src/main.ts', declarations + '\n'
    + registration.replace(',RouterConfiguration', value));
  write(',Registration.instance(Service, fake),RouterConfiguration');
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root, projectDiscovery: 'single-root' });
  async function check() {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const row = collectImperativeNavigation(runtime.workspace.store, app.emission).find(row => row.text === "'local'")!;
    return imperativeRegistrationProblem(app.emission, row, app.emission.routerOptions.readRouterOptions()[0] ?? null);
  }
  try {
    expect(await check()).toMatch(/provider/u);
    write(',Registration.instance(Scope, fake),RouterConfiguration');
    expect(await check()).toMatch(/IRouteContext/u);
    write('');
    expect(await check()).toMatch(/registration/u);
    write(',RouterConfiguration');
    expect(await check()).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);

test('retains the owner of inline definitions, and marks escaped or uninitialized methods as manual boundaries', async () => {
  const fixture = setup();
  const script = [
    "import { resolve } from '@aurelia/kernel';",
    "import { IRouter, IContextRouter, route, RouterConfiguration } from '@aurelia/router';",
    "import { Aurelia, StandardConfiguration, CustomElement, customElement } from '@aurelia/runtime-html';",
    "declare function consume(method: unknown): void;",
    "const Leaf = CustomElement.define({ name:'inline-route', template:'Inline' }, class Inline {",
    "  #local = resolve(IContextRouter);",
    "  site = resolve(IRouter);",
    "  declared!: IRouter;",
    "  delegate = this.site.load.bind(this.site);",
    "  check(){",
    "    this.#local.load('owned');",
    "    consume(this.site.load);",
    "    consume(this.#local.load.bind(this.#local));",
    "    this.delegate('delegate');",
    "    this.declared.load('type-only');",
    "    return this.site.generatePath;",
    "  }",
    "});",
    "@route({ routes: [Leaf] })",
    "@customElement({ name: 'shell', template: '<au-viewport></au-viewport>' }) class Shell {}",
    registration,
  ].join('\n');
  fixture.put('src/main.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root, projectDiscovery: 'single-root' });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = collectImperativeNavigation(runtime.workspace.store, app.emission);
    const target = app.emission.resourceIndex.lookupByResourceName('inline-route')!.target.identityHandle;
    expect(target).not.toBeNull();
    expect(rows.every(row => row.ownerIdentity === target && row.ownerName === 'Inline')).toBe(true);
    expect(rows.map(row => [row.text, row.ownership])).toEqual([
      ["'owned'", 'router'],
      ['this.site.load', 'gap'],
      ['this.#local.load.bind(this.#local)', 'gap'],
      ["'delegate'", 'gap'],
      ["'type-only'", 'gap'],
      ['this.site.generatePath', 'gap'],
    ]);
    expect(rows[0]?.context).toBe('owner');
    expect(rows.slice(1).every(row => row.reason && row.context === 'unknown')).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 60_000);
