import { routerReviewApp } from './support/router-review-app.js';
import { beforeAll, expect, test } from 'vitest';

import type { SemanticRouterMigrationEntry, SemanticRouterMigrationSite } from '../src/api/router-migration.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';

// The same string is an id and an unrelated path at two levels. Keep these
// expectations independent of the recognizer: they follow RC.2 / #2595 navigation.
const source = `import { resolve } from '@aurelia/kernel';
import { IContextRouter, IRouteContext, IRouter, RouterConfiguration, route } from '@aurelia/router';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';

@customElement({ name: 'company-archive', template: 'Archive' }) class Archive {}
@customElement({ name: 'company-report', template: 'Report' }) class Report {}
@customElement({ name: 'company-item', template: 'Item' }) class Item {}
@customElement({ name: 'private-page', template: 'Private' }) class Gate {
  canLoad() { return 'reports'; }
}
@customElement({ name: 'denied-page', template: 'Denied' }) class Denied {
  canLoad() { return false; }
}
@customElement({ name: 'branch-archive', template: 'Local archive' }) class BranchArchive {}
@customElement({ name: 'branch-report', template: 'Local report' }) class BranchReport {}
@customElement({ name: 'branch-leaf', template: 'New' }) class Leaf {
  readonly local = resolve(IContextRouter);
  readonly context = resolve(IRouteContext);
  parentPath() { return this.local.generatePath('../reports'); }
  relative() { return this.context.generateRelativePath({ component: 'reports' }); }
  rooted() { return this.context.generateRootedPath({ component: 'reports' }); }
}
@route({ fallback: 'reports', routes: [
  { path: 'new', component: Leaf },
  { path: 'guard', component: Gate },
  { id: 'reports', path: 'archive', component: BranchArchive },
  { id: 'current', path: 'reports', component: BranchReport },
] })
@customElement({ name: 'north-layout', template: '<au-viewport></au-viewport>' }) class North {}
@route({ routes: [
  { path: 'new', component: Leaf },
  { id: 'current', path: 'reports', component: BranchReport },
] })
@customElement({ name: 'south-layout', template: '<au-viewport></au-viewport>' }) class South {}
@route({ routes: [
  { id: 'reports', path: 'shared', component: Archive },
  { id: 'current', path: 'reports', component: Report },
  { path: 'north', component: North },
  { path: 'south', component: South },
  { path: 'denied', component: Denied },
  { id: 'item', path: 'items/:id', component: Item },
  { id: 'constrained', path: 'tickets/:id{{^[0-9]+$}}', component: Item },
] })
@customElement({ name: 'company-shell', template: '<au-viewport></au-viewport>' })
class App {
  readonly router = resolve(IRouter);
  scalar() { return this.router.load('reports'); }
  explicit() { return this.router.load({ component: 'reports' }); }
  scalarArray() { return this.router.load(['reports']); }
  objectArray() { return this.router.load([{ component: 'reports' }]); }
  child() { return this.router.load({ component: 'north', children: ['reports'] }); }
  objectChild() { return this.router.load({ component: 'north', children: [{ component: 'reports' }] }); }
  paramsChild() { return this.router.load({ component: 'north', children: [{ component: 'reports', params: { a: 'x' } }] }); }
  named() { return this.router.load('item(id=42)'); }
  childRoot() { return this.router.load({ component: 'north', children: [{path:'/reports'}] }); }
  childParent() { return this.router.load({ component: 'north', children: [{path:'../reports'}] }); }
  childQuery() { return this.router.load({ component: 'north', children: [{path:'reports?x=alpha#day'}] }); }
  omitted() { return this.router.load({ path: 'items/:id' }); }
  nullKey() { return this.router.load({ path: 'items/:id', params: null }); }
  viaPath() { return this.router.load({ path: 'items/:id', params: { id: '42' } }); }
  generatePattern() { return this.router.generatePath({ path: 'items/:id', params: { id: '42' } }); }
  generateRoute() { return this.router.generatePath({ route: 'missing' }); }
  fallback() { return this.router.load('north/lost/path'); }
  generatedArray() { return this.router.generatePath(['/reports']); }
  generatedChild() { return this.router.generatePath({ component: 'north', children: ['reports'] }); }
  generated() { return this.router.generatePath('reports'); }
  missing() { return this.router.generatePath({ component: 'missing' }); }
  guarded() { return this.router.load('north/guard'); }
  denied() { return this.router.load('denied'); }
  item() { return this.router.load({ component: 'item', params: { id: '42' } }); }
  encoded() { return this.router.load({ component: 'item', params: { id: 'a%2Fb' } }); }
  malformed() { return this.router.load({ component: 'item', params: { id: '100%' } }); }
  dots() { return this.router.load({ component: 'item', params: { id: '..' } }); }
  constrained() { return this.router.load({ component: 'constrained', params: { id: '42' } }); }
}
new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host: document.body, component: App }).start();
`;

let rows: readonly SemanticRouterMigrationEntry[];
let summaries: readonly SemanticRouterMigrationSite[];
beforeAll(async () => {
  const app = routerReviewApp('installed');
  try {
    app.save('app.ts', source);
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projects: [{ projectKey: 'one', rootDir: app.root }] });
    try {
      const options = { projectKey: 'one', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor', page: { size: 50 } } as const;
      rows = runtime.routerMigration(options).value.rows;
      summaries = runtime.routerMigrationSites(options).value.rows;
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally {
    app.dispose();
  }
}, 60_000);

function site(method: string, branch?: string): SemanticRouterMigrationEntry {
  const start = source.indexOf('  ' + method + '()');
  const end = source.indexOf('\n', start);
  const matching = rows.filter(row => row.source.start >= start && row.source.end <= end
    && (branch == null || row.placement?.endsWith('/' + branch + '/new')));
  expect(matching, method).toHaveLength(1);
  const entry = matching[0]!;
  expect(source.slice(entry.source.start, entry.source.end)).toBe(entry.text);
  return entry;
}

test('triage distinguishes new lookup, direct change, generated text and failure without inventing a prior URL', () => {
  const item = (method: string) => summaries.find(row => row.siteId === site(method).siteId)!;
  const array = item('scalarArray');
  expect(array.differences).toEqual(['reentry']);
  expect(array.summary).toMatch(/Reload Archive.*→ Report/);
  const child = item('child');
  expect(child.summary).toMatch(/BranchReport → BranchArchive/);
  expect(child.manualChecks.join(' ')).toMatch(/old written URL \/north\/reports: active → BranchArchive.*#2595 → BranchReport.*LegacyUrlSyntax → BranchArchive/);
  expect(item('generated').differences).toEqual(['generation']);
  expect(item('generateRoute').differences).toEqual(expect.arrayContaining(['failure', 'generation']));
  for (const method of ['denied', 'guarded', 'generated', 'missing', 'generateRoute']) {
    expect(item(method).manualChecks.join(' '), method).not.toContain('Reopen old');
  }
});

test('scalar, object, singleton array and nested instructions have different eager lookup rules', () => {
  for (const [method, status, oldTarget, newTarget] of [
    ['scalar', 'changed', 'Archive', 'Report'],
    ['explicit', 'unchanged', 'Archive', 'Archive'],
    ['scalarArray', 'changed', 'Report', 'Report'],
    ['objectArray', 'changed', 'Report', 'Archive'],
    ['child', 'changed', 'BranchReport', 'BranchArchive'],
    ['objectChild', 'changed', 'BranchReport', 'BranchArchive'],
    ['paramsChild', 'unchanged', 'BranchArchive', 'BranchArchive'],
  ] as const) {
    expect(site(method), method).toMatchObject({
      status,
      before: { destination: { component: oldTarget } },
      after: { destination: { component: newTarget } },
    });
  }
  // The singleton string array still selects Report. It is the *reload*
  // of that URL that changes; Legacy restores just that part.
  expect(site('scalarArray')).toMatchObject({
    before: { address: '/reports', reload: { component: 'Archive' } },
    after: { address: '/reports', reload: { component: 'Report' } },
    legacy: { address: '/reports', reload: { component: 'Archive' } },
  });
  expect(site('objectArray').before).toMatchObject({ address: '/reports', reload: { component: 'Archive' } });
  expect(site('child').before).toMatchObject({ address: '/north/reports', reload: { component: 'BranchArchive' } });
  expect(site('child').after?.address).toBe('/north/archive');
  expect(site('child').after?.saved?.component).toBe('BranchReport');
  expect(site('child').legacy?.saved?.component).toBe('BranchArchive');
  expect(site('child').after).not.toHaveProperty('previousHref');
  expect(site('paramsChild').before?.address).toBe('/north/archive?a=x');
  expect(site('paramsChild').after?.address).toBe('/north/archive?a=x');
});

test('generators resolve prefixes and ancestor ids per placement without predicting navigation', () => {
  for (const [method, branch, before, after] of [
    ['generated', undefined, 'shared', 'reports'],
    ['parentPath', 'north', 'archive', 'reports'],
    ['parentPath', 'south', 'reports', 'reports'],
    ['relative', 'north', 'reports', 'archive'],
    ['relative', 'south', 'reports', 'shared'],
    ['rooted', 'north', 'north/new/reports', 'north/archive'],
    ['rooted', 'south', 'south/new/reports', 'shared'],
  ] as const) {
    const row = site(method, branch);
    const generated = { disposition: 'generated', destination: null, href: null, reload: null, copied: null };
    expect(row.before, method).toMatchObject({ ...generated, address: before });
    expect(row.after, method).toMatchObject({ ...generated, address: after });
    for (const result of [row.before, row.after, row.legacy]) {
      expect(result?.saved).toBeNull();
      expect(result).not.toHaveProperty('previousAddress');
      expect(result).not.toHaveProperty('previousHref');
    }
    expect(row.manualChecks.join(' ')).toMatch(/synchronous/iu);
    expect(row.manualChecks.join(' ')).not.toContain('Open ' + before + ' directly');
  }
  expect(site('missing')).toMatchObject({
    status: 'changed',
    before: { disposition: 'generated', address: 'missing' },
    after: { disposition: 'throws', address: null, summary: expect.stringContaining('AUR3405') },
  });
});

test('redirect returns start at the root; entering either guarded route does not prove a committed URL', () => {
  const guards = rows.filter(row => row.kind === 'guard');
  expect(guards).toMatchObject([{
    owner: 'Gate', status: 'changed',
    before: { destination: { component: 'Archive' }, address: '/shared' },
    after: { destination: { component: 'Report' }, address: '/reports', reload: { component: 'Report' } },
    legacy: { destination: { component: 'Report' }, address: '/reports', reload: { component: 'Archive' } },
  }]);
  for (const method of ['guarded', 'denied']) {
    const row = site(method);
    expect(row, method).toMatchObject({ status: 'unknown', alternatives: [] });
    expect(row.manualChecks.join(' ')).toMatch(/guard|canLoad/iu);
    for (const result of [row.before, row.after, row.legacy]) {
      expect(result).toMatchObject({ address: null, reload: null });
    }
  }
});

test('compare named RC parameters with proposed path substitution and distinguish generation failure codes', () => {
  expect(site('named')).toMatchObject({
    status: 'changed',
    before: { destination: { component: 'Item', parameters: { id: '42' } }, address: '/items/42' },
    after: { destination: null, disposition: 'no-match' },
  });
  const path = site('viaPath');
  expect(path.before?.summary).toContain('AUR3400');
  expect(path.after).toMatchObject({ destination: { component: 'Item', parameters: { id: '42' } }, address: '/items/42' });
  expect(site('generatePattern').after).toMatchObject({ destination: null, disposition: 'generated', address: 'items/42' });
  const missing = site('generateRoute');
  expect(missing.status).toBe('changed');
  expect(missing.before?.summary).toContain('AUR3404');
  expect(missing.after?.summary).toContain('AUR3405');
});

test('a child path cannot leave its parent; null requests substitution, omission does not', () => {
  for (const method of ['childRoot', 'childParent']) {
    expect(site(method).before?.summary).toContain('AUR3400');
    expect(site(method).after).toMatchObject({ disposition: 'rejected', destination: null, address: null });
    expect(site(method).after?.summary).toContain('AUR3408');
  }
  expect(site('childQuery').after).toMatchObject({
    destination: { component: 'BranchReport' }, address: '/north/reports?x=alpha#day',
  });
  expect(site('omitted').after).toMatchObject({ destination: { parameters: { id: ':id' } }, address: '/items/:id' });
  expect(site('nullKey').after).toMatchObject({ disposition: 'rejected', destination: null });
  expect(site('nullKey').after?.summary).toContain('AUR3166');
});

test('identity fallback consumes an RC instruction but the proposed fallback receives the full unmatched path', () => {
  expect(site('fallback')).toMatchObject({
    status: 'changed',
    before: { destination: { component: 'BranchArchive', match: 'fallback' }, address: '/north/lost' },
    after: { destination: { component: 'BranchArchive', match: 'fallback' }, address: '/north/lost/path' },
  });
});

test('generating arrays and children makes them eager, unlike dispatch', () => {
  expect(site('generatedArray')).toMatchObject({
    status: 'changed', before: { address: 'shared' }, after: { address: 'reports' },
  });
  expect(site('generatedChild')).toMatchObject({
    status: 'unchanged', before: { address: 'north/archive' }, after: { address: 'north/archive' },
  });
});

test('a generated pattern or tricky parameter cannot silently certify equivalent decoded values and addresses', () => {
  const item = site('item');
  expect(item.status).toBe('unchanged');
  for (const result of [item.before, item.after]) {
    expect(result).toMatchObject({ destination: { component: 'Item', parameters: { id: '42' } }, address: '/items/42' });
  }
  expect(site('encoded')).toMatchObject({
    status: 'changed', alternatives: [],
    before: { address: '/items/a%252Fb', destination: { parameters: { id: 'a/b' } }, reload: { parameters: { id: 'a%2Fb' } } },
    after: { address: '/items/a%252Fb', destination: { parameters: { id: 'a%2Fb' } } },
  });
  expect(site('malformed')).toMatchObject({
    status: 'changed', alternatives: [],
    before: { disposition: 'throws', summary: expect.stringContaining('URIError') },
    after: { address: '/items/100%25', destination: { parameters: { id: '100%' } } },
  });
  // Dots can be normalized and RC.2 retains constraint syntax in the URL.
  for (const method of ['dots', 'constrained']) {
    const row = site(method);
    expect(row, method).toMatchObject({ status: 'unknown', alternatives: [] });
    expect(row.manualChecks.length).toBeGreaterThan(0);
  }
});
