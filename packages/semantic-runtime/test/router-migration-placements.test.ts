import { routerReviewApp } from './support/router-review-app.js';
import { beforeAll, expect, test } from 'vitest';
import type { SemanticRouterMigrationEntry } from '../src/api/router-migration.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';

// The same Section is mounted twice. Only sales shadows the root's reports id.
// Both departments have a reports path, and neither is the company reports page.
const script = `import { resolve } from '@aurelia/kernel';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration, IRouter, IRouteContext, IContextRouter } from '@aurelia/router';
import section from './section.html';
import shell from './app.html';

@customElement({ name: 'company-archive', template: 'Archive' }) class CompanyArchive {}
@customElement({ name: 'company-reports', template: 'Reports' }) class CompanyReports {}
@customElement({ name: 'sales-archive', template: 'Archive' }) class SalesArchive {}
@customElement({ name: 'sales-reports', template: 'Reports' }) class SalesReports {}
@customElement({ name: 'staff-reports', template: 'Reports' }) class StaffReports {}

@customElement({ name: 'company-section', template: section })
export class Section {
  readonly root = resolve(IRouter);
  readonly local = resolve(IContextRouter);
  readonly context = resolve(IRouteContext);
  active = false;
  company() { return this.root.load('reports'); }
  department() { return this.local.load('reports'); }
  here() { return this.root.load('reports', {context: this.context}); }
  byName() { return this.local.load({component: 'reports'}); }
}

@route({routes: [
  { id: 'reports', path: 'shared', component: CompanyArchive },
  { id: 'company-list', path: 'reports', component: CompanyReports },
  { path: 'sales', component: Section, routes: [
    { id: 'reports', path: 'archive', component: SalesArchive },
    { id: 'sales-list', path: 'reports', component: SalesReports }
  ] },
  { path: 'staff', component: Section, routes: [
    { id: 'staff-list', path: 'reports', component: StaffReports }
  ] }
]})
@customElement({ name: 'company-shell', template: shell })
export class App { active = false; }
new Aurelia().register(StandardConfiguration, RouterConfiguration).app({host:document.body, component:App}).start();
`;
const shell = `<a load="route: reports; attribute: data-go">Custom attribute</a>
<a load="route: reports; active.bind: active">Active</a>
<au-viewport></au-viewport>`;
const section = `<a load="reports">Reports</a>
<a load="route: reports">By id</a>
<a load="route: reports; context.bind: null">Company</a>
<a load="route: reports; context.bind: null; active.bind: active">Company and active</a>
<au-viewport></au-viewport>`;

const request = { projectKey: 'company', target: LATEST_ROUTER_MIGRATION_TARGET } as const;
let runtime: Awaited<ReturnType<typeof createSemanticRuntime>>;
let rows: readonly SemanticRouterMigrationEntry[];
beforeAll(async () => {
  const app = routerReviewApp('installed');
  try {
    app.save('app.ts', script);
    app.save('app.html', shell);
    app.save('section.html', section);
    runtime = await createSemanticRuntime({
      workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey: request.projectKey }],
    });
    rows = runtime.routerMigration({ ...request, page: { size: 50 } }).value.rows;
    return () => { runtime.retireWorkspaceIncarnation(); app.dispose(); };
  } catch (error) {
    runtime?.retireWorkspaceIncarnation();
    app.dispose();
    throw error;
  }
}, 60_000);

function mounts(site: string) {
  const pair = rows.filter(row => {
    if (row.owner !== 'Section') return false;
    if (row.kind === 'template') return row.text === site;
    const callStart = row.source.start - site.indexOf('(') - 1;
    return script.startsWith(site, callStart);
  });
  expect(pair, site).toHaveLength(2);
  expect(pair[0]!.siteId).toBe(pair[1]!.siteId);
  expect(pair[0]!.id).not.toBe(pair[1]!.id);
  const at = (name: string) => {
    const row = pair.find(({ placementSource: span }) => span && script.slice(span.start, span.end).includes("path: '" + name + "'"));
    expect(row, name).toBeDefined();
    return row!;
  };
  const sales = at('sales');
  const staff = at('staff');
  expect(sales.placement).not.toBe(staff.placement);
  return { sales, staff };
}

test('a shared link changes in one placement; copied and reloaded addresses are not clicks', () => {
  const { sales, staff } = mounts('load="reports"');
  const archive = { component: 'SalesArchive' };
  const reports = { component: 'SalesReports' };
  const local = { component: 'StaffReports' };
  expect(sales).toMatchObject({
    status: 'changed', alternatives: [],
    before: { destination: archive, href: '/sales/reports', address: '/sales/archive', copied: archive, reload: archive },
    after: { destination: reports, href: '/sales/reports', address: '/sales/reports', copied: reports, reload: reports, saved: reports },
    legacy: { destination: reports, address: '/sales/reports', copied: archive, reload: archive, saved: archive },
  });
  expect(staff).toMatchObject({
    status: 'unchanged',
    before: { destination: local, href: '/staff/reports', address: '/staff/reports' },
    after: { destination: local, href: '/staff/reports', address: '/staff/reports', copied: local, reload: local },
  });
  // Filtering out the unchanged counterexample must not make a shared edit look safe.
  const changed = runtime.routerMigration({ ...request, siteId: sales.siteId, status: 'changed' });
  expect(changed.value.rows).toEqual([sales]);
  const explicit = mounts('load="route: reports"');
  expect(explicit.sales).toMatchObject({
    status: 'changed', before: { destination: archive, href: '/sales/reports' },
    after: { destination: archive, href: '/sales/archive' },
  });
  expect(explicit.staff).toMatchObject({
    status: 'changed', before: { destination: local },
    after: { destination: { component: 'CompanyArchive' }, href: '/shared', address: '/shared' },
  });
});

test('router receiver and context, not the enclosing class, select the starting scope', () => {
  for (const site of ["this.local.load('reports')", "this.root.load('reports', {context: this.context})"]) {
    const { sales, staff } = mounts(site);
    expect(sales).toMatchObject({
      status: 'changed', alternatives: [],
      before: { destination: { component: 'SalesArchive' }, address: '/sales/archive', href: null },
      after: { destination: { component: 'SalesReports' }, address: '/sales/reports', href: null },
    });
    expect(staff).toMatchObject({
      status: 'unchanged', before: { address: '/staff/reports' }, after: { address: '/staff/reports' },
    });
  }
  const explicit = mounts("this.local.load({component: 'reports'})");
  expect(explicit.sales).toMatchObject({ status: 'unchanged', after: { address: '/sales/archive' } });
  expect(explicit.staff).toMatchObject({ status: 'changed', before: { address: '/staff/reports' }, after: { address: '/shared' } });
  for (const row of Object.values(mounts("this.root.load('reports')"))) {
    expect(row).toMatchObject({
      status: 'changed', before: { destination: { component: 'CompanyArchive' }, address: '/shared' },
      after: { destination: { component: 'CompanyReports' }, address: '/reports' },
      legacy: { destination: { component: 'CompanyReports' }, reload: { component: 'CompanyArchive' } },
    });
    expect(row.alternatives.map(option => option.value)).toContain("{ component: 'reports' }");
  }
});

test('a replacement cannot discard context, active binding or a non-href output attribute', () => {
  for (const active of ['', '; active.bind: active']) {
    for (const row of Object.values(mounts(`load="route: reports; context.bind: null${active}"`))) {
      expect(row).toMatchObject({
        status: 'changed', alternatives: [],
        before: { href: '/reports', address: '/shared' }, after: { href: '/shared', address: '/shared' },
      });
    }
  }
  const active = rows.find(row => row.text === 'load="route: reports; active.bind: active"');
  expect(active).toMatchObject({ status: 'changed', alternatives: [], before: { href: '/reports' }, after: { href: '/shared' } });
  const attribute = rows.find(row => row.text === 'load="route: reports; attribute: data-go"');
  expect(attribute).toMatchObject({ alternatives: [], before: { href: null, copied: null }, after: { href: null, copied: null } });
});

test('plan every placement even from a changed-only page; expose a failed mount without an edit', () => {
  for (const site of ['load="reports"', "this.local.load('reports')"]) {
    const { sales, staff } = mounts(site);
    expect(sales.reason).toContain('No shared alternative is proved across all 2 placements.');
    expect(sales.reason).not.toContain('staff');
    expect(sales.manualChecks.join(' ')).toMatch(/staff.*CompanyArchive.*StaffReports/);
    const filtered = runtime.routerMigration({ ...request, siteId: sales.siteId, status: 'changed', page: { size: 1 } });
    expect(filtered.value.rows).toEqual([sales]);
    const refusal = runtime.routerMigrationEdit({ ...request, siteId: sales.siteId, revision: filtered.value.revision }).value;
    expect(refusal).toMatchObject({ status: 'refused', edit: null, proposalId: null });
    expect(refusal.placements).toHaveLength(2);
    expect(refusal.placements.find(row => row.rowId === staff.id)).toMatchObject({
      before: { destination: { component: 'StaffReports' } }, editedBefore: null, editedAfter: null, editedLegacy: null,
    });
    const form = site.startsWith('load=') ? 'explicit route field' : 'component instruction';
    expect(refusal.reason).toContain(`In App /staff on the #2595 proposal, the tested ${form}`);
    expect(refusal.reason).toContain('CompanyArchive at the app root (written URL "/shared")');
    expect(refusal.reason).toContain('original RC.2 destination StaffReports (written URL "/staff/reports")');
    expect(refusal.reason).not.toMatch(/route:|component:|load=/);
  }
  const { sales, staff } = mounts("this.root.load('reports')");
  const { revision } = runtime.routerMigration({ ...request, page: { size: 0 } }).value;
  const result = runtime.routerMigrationEdit({ ...request, revision, siteId: sales.siteId }).value;
  expect(result).toMatchObject({ status: 'proposed', edit: { newText: "{ component: 'reports' }" } });
  expect(result.placements.map(row => row.rowId).sort()).toEqual([sales.id, staff.id].sort());
  expect(result.placements.every(row => row.editedAfter?.address === '/shared')).toBe(true);
}, 120_000);

test('a same-named destination at the app root is not the original child mount', async () => {
  const app = routerReviewApp('installed');
  app.save('app.ts', script.replace('component: StaffReports', 'component: CompanyArchive'));
  app.save('app.html', shell);
  app.save('section.html', section);
  const review = await createSemanticRuntime({
    workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey: request.projectKey }],
  });
  try {
    const { rows, revision } = review.routerMigration({ ...request, kind: 'template', status: 'changed' }).value;
    const site = rows.find(row => row.text === 'load="reports"')!;
    const decision = review.routerMigrationEdit({ ...request, siteId: site.siteId, revision }).value;
    expect(decision).toMatchObject({ status: 'refused', edit: null, proposalId: null });
    expect(decision.reason).toContain('CompanyArchive at the app root (written URL "/shared")');
    expect(decision.reason).toContain('original RC.2 destination CompanyArchive (written URL "/staff/reports")');
    expect(decision.reason).toContain('The component name is the same');
    expect(decision.placements.every(row => row.editedAfter == null)).toBe(true);
  } finally { review.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
