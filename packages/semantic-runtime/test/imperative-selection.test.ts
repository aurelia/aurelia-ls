import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { collectImperativeNavigation } from '../src/router/imperative.js';
import { maybeImperativeNavigationTarget } from '../src/router/imperative-selection.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

function filter(file: string, text: string) {
  return text.split('').map((_ch, offset) => maybeImperativeNavigationTarget(file, text, offset));
}

test.each(['ts', 'js', 'mts', 'mjs', 'cts', 'cjs', 'tsx', 'jsx'])('syntax on .%s selects only the authored UTF-16 operand', ext => {
  const file = 'view.' + ext;
  const marked = [
    '\ufeff// 🚉 router.load("comment")',
    '@element("view") class Example { run() {',
    '  this.service.load(/* before */ «"rep\\u006frts"», {context: this, queryParams:{q:"reports"}});',
    "  this.service?.load?.({params:{route:'peer'},route:«'orders'»,children:['child']}, opts);",
    "  this.service['load']({component: Controls.«Orders»,viewport:'main'});",
    "  this.service.load({ ['path']: «target» });",
    "  this.service.generatePath(«''», context);",
    "  this.service.createViewportInstructions(«`/open/`», null, null);",
    "  this.service.isActive(«`/view/»${choose('other')}`);",
    "  this.context.generateRelativePath((«component»));",
    "  this.context.generateRootedPath(«'back'»,);",
    "  this.service.load({component:'first',route:'second'});",
    "  this.service.load({route:'not-final',...more});",
    "  this.service.load({route = 'fallback'}); this.service.load({route?: 'optional'});",
    "  this.service.load('first' + 'last'); this.service.load(...args);",
    "  this.service.load.call(this.service,'not-local'); this.service.load(loadTarget('internal'));",
    "  this.service.load(['one', 'two']); this.service.load({params:{path:'not-target'}});",
    "  this.other('never'); // this.service.load('hidden')",
    ext.endsWith('x') ? "  return <button onClick={() => service.load(«'jsx'»)}>load('label')</button>;" : '',
    '} }',
  ].join('\r\n');
  let active = false;
  const expected: boolean[] = [];
  let text = '';
  for (const unit of marked.split('')) {
    if (unit === '«' || unit === '»') { active = unit === '«'; continue; }
    text += unit;
    expected.push(active);
  }
  expect(filter(file, text)).toEqual(expected);
  for (const offset of [text.length, -1, NaN, 0.1]) expect(maybeImperativeNavigationTarget(file, text, offset)).toBe(false);
});

test('same-length changes, incomplete calls and unrelated source types cannot reuse a syntax hit', () => {
  const file = 'board.ts';
  const text = "route.load({ route: 'users' })";
  const offset = text.indexOf('users');
  for (const hit of [true, false, true]) {
    expect(maybeImperativeNavigationTarget(file, hit ? text : text.replace('route:', 'other:'), offset)).toBe(hit);
  }
  for (const bad of [text.slice(0, -1), "route.load('users' { context: this })", "route.load('users"]) {
    expect(filter(file, bad).some(Boolean)).toBe(false);
  }
  expect(filter('board.html', text).some(Boolean)).toBe(false);
  expect(filter('board.d.ts', text).some(Boolean)).toBe(false);
});

const section = [
  '\ufeff// 🧭 A draft can contain calls that are never executed.',
  "import {resolve} from '@aurelia/kernel';",
  "import {IRouter, IContextRouter, IRouteContext} from '@aurelia/router';",
  "import {customElement} from '@aurelia/runtime-html';",
  "@customElement({ name: 'child-view', template: 'Child' }) class Child {}",
  "@customElement({ name: 'section-view', template: 'Section' }) export class Section {",
  '  root = resolve(IRouter); local = resolve(IContextRouter); routeContext = resolve(IRouteContext);',
  '  go(target, options) {',
  "    const context = this.routeContext;",
  "    const nearby = { context: this };",
  "    this.root.load('bare');",
  "    this.local.load('same-origin', nearby);",
  "    this.local.load('same-shorthand', { context });",
  "    this.root.load('same-root', { context: context.root });",
  "    this.local.load('omitted', null);",
  "    this.local.load('reset', { context: null });",
  "    this.local.load('undefined', { context: undefined });",
  "    const clear = undefined;",
  "    this.local.load('undefined-alias', { context: clear });",
  "    this.local.load('void', { context: void 0 });",
  "    this.local.load('void-bag', void 0);",
  "    { let context = this.routeContext; this.local.load('mutable', { context }); }",
  "    { const undefined = options; this.local.load('shadowed', { context: undefined }); }",
  "    this.root.load('supplied', { context: options });",
  "    this.root.load('unknown', options);",
  "    this.local.load('spread', { context: this, ...options });",
  "    this.local.load('order', { historyStrategy:'none', context: this });",
  "    this.local.createViewportInstructions('traverse', { context: this }, null, true);",
  "    this.local.load('parent', { context: this.routeContext.parent ?? null });",
  "    this.local.load('static-parent', { context: context['parent'] ?? null });",
  "    this.local.load('static-root', { context: context['root'] });",
  "    this.local.load('dynamic-member', { context: context[target] });",
  "    this.local.load('syntax', { context = this });",
  "    this.root.generatePath('direct', this);",
  "    this.local.load({ route: 'rep\\u006frts', params: { id: 'reports' } }, { context: this });",
  "    this.root.load({ component: Child, viewport: 'other' });",
  "    const route = 'reports'; this.root.load({ route });",
  "    const details = { route: 'users' }; this.root.load(details);",
  "    this.root.load('query', { queryParams: { context: 'not-an-origin' } });",
  "    this.root.load(target);",
  "    this.root.load({ path: target });",
  "    this.local.load({ route: target }, { context: options });",
  "    this.local.load(this.destination, { context: this });",
  "    this.root.load(`teams/${target}`);",
  "    this.root.load({ route:'one', path:'two' });",
  "    this.root.load(['a','b']);",
  "    const notRouter = { load(name) { return name; } }; notRouter.load('local-utility');",
  "    const indirect = this.root.load; indirect('lost');",
  '  }',
  '}',
].join('\r\n');

test.each(['ts', 'js'])('a .%s navigation keeps its migration anchor, explicit origin and narrow hover span', async extension => {
  const app = linkedRouterReviewApp();
  const file = 'section.' + extension;
  app.save('tsconfig.json', JSON.stringify({
    compilerOptions: { allowJs: true, module: 'ESNext', target: 'ES2022', moduleResolution: 'Bundler', types: [] },
  }));
  app.save(file, section);
  app.save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import { route, RouterConfiguration } from '@aurelia/router';",
    "import { Section } from './section.js';",
    "@route({ routes:[Section] }) @customElement({ name: 'host-app', template: '<au-viewport></au-viewport>' }) class App {}",
    "new Aurelia().register(StandardConfiguration,RouterConfiguration).app({component:App, host:document.body});",
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'single-root' });
  try {
    const snapshot = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const read = () => collectImperativeNavigation(runtime.workspace.store, snapshot.emission);
    const rows = read();
    const at = (text: string) => {
      const row = rows.find(row => row.text === text);
      expect(row, text).toBeDefined();
      return row!;
    };
    for (const row of rows) {
      expect(row.source.filePath).toBe(path.join(app.root, file));
      expect(section.slice(row.source.start, row.source.end)).toBe(row.text);
      if (row.selection) {
        const { filePath, start, end } = row.selection;
        expect(filePath).toBe(row.source.filePath);
        expect(start).toBeGreaterThanOrEqual(row.source.start);
        expect(end).toBeLessThanOrEqual(row.source.end);
        expect(maybeImperativeNavigationTarget(filePath, section, start)).toBe(true);
        expect(maybeImperativeNavigationTarget(filePath, section, end - 1)).toBe(true);
        expect(maybeImperativeNavigationTarget(filePath, section, end)).toBe(false);
      }
    }
    for (const [label, origin, explicit] of [
      ['bare', 'root', undefined], ['same-origin', 'owner', true], ['same-shorthand', 'owner', true],
      ['same-root', 'root', true], ['omitted', 'owner', undefined], ['reset', 'root', true],
      ['undefined-alias', 'root', true], ['void', 'root', true], ['void-bag', 'owner', undefined],
      ['mutable', 'unknown', true], ['shadowed', 'unknown', true], ['traverse', 'unknown', true],
      ['static-parent', 'parent', true], ['static-root', 'root', true], ['dynamic-member', 'unknown', true],
      ['syntax', 'unknown', undefined],
      ['query', 'root', undefined],
      ['undefined', 'root', true], ['supplied', 'unknown', true], ['unknown', 'unknown', undefined],
      ['spread', 'unknown', true], ['order', 'unknown', true], ['parent', 'parent', true], ['direct', 'owner', true],
    ] as const) {
      const row = at("'" + label + "'");
      expect([row.context, row.explicitContext], label + ': ' + row.reason).toEqual([origin, explicit]);
      expect(row.selection).toEqual(row.source);
      if (origin === 'unknown') expect(row.reason).toBeTruthy();
    }
    const token = (text: string) => {
      const location = at(text).selection!;
      return section.slice(location.start, location.end);
    };
    const exact = "{ route: 'rep\\u006frts', params: { id: 'reports' } }";
    expect(token(exact)).toBe("'rep\\u006frts'");
    expect(at(exact)).toMatchObject({ context: 'owner', explicitContext: true,
      value: { kind: 'object', slot: 'route', value: 'reports' } });
    expect(token("{ component: Child, viewport: 'other' }")).toBe('Child');
    expect(token('{ route }')).toBe('route');
    expect(at('{ route }').value).toMatchObject({ kind: 'object', slot: 'route', value: 'reports' });
    expect(token('details')).toBe('details');
    expect(at('details').value).toMatchObject({ kind: 'object', slot: 'route', value: 'users' });
    expect(at("'query'").queryParams).toEqual({ context: 'not-an-origin' });
    expect(token('target')).toBe('target');
    expect(at('target')).toMatchObject({ dynamicTargetOnly: true, context: 'root', value: { kind: 'unknown' } });
    expect(at('{ route: target }').dynamicTargetOnly).toBeUndefined();
    expect(at('{ route: target }')).toMatchObject({ explicitContext: true, context: 'unknown' });
    expect(at('this.destination')).toMatchObject({ dynamicTargetOnly: true, context: 'owner', explicitContext: true });
    expect(token('this.destination')).toBe('destination');
    expect(token('{ path: target }')).toBe('target');
    expect(token('`teams/${target}`')).toBe('`teams/');
    for (const text of ["{ route:'one', path:'two' }", "['a','b']", "'local-utility'", "'lost'"]) {
      expect(at(text).selection, text).toBeUndefined();
    }
    const selected = at(exact).selection!;
    const scoped = collectImperativeNavigation(runtime.workspace.store, snapshot.emission, undefined, undefined, selected);
    expect(scoped.find(row => row.text === exact)).toEqual(at(exact));
    expect(read()).toEqual(rows);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
