import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { declarations, parameterLinks, routerReviewApp } from './support/router-review-app.js';

const request = { projectKey: 'harbor', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor' } as const;

test('identical historical addresses resolve under the exact app root and reading', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  const app = (owner: string) => `
@customElement({ name: '${owner.toLowerCase()}-archive', template: 'Archive' }) class ${owner}Archive {}
@customElement({ name: '${owner.toLowerCase()}-report', template: 'Report' }) class ${owner}Report {}
@route({routes: [
  { id: 'reports', path: 'archive', component: ${owner}Archive },
  { id: 'list', path: 'reports', component: ${owner}Report }
]})
@customElement({ name: '${owner.toLowerCase()}-app', template: ${owner.toLowerCase()} }) class ${owner} {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:${owner}}).start();
`;
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import east from './app.html';
import west from './west.html';
${app('East')}${app('West')}`);
  const links = '<a load="reports">x</a><a load="reports">y</a><au-viewport></au-viewport>';
  save('app.html', links);
  save('west.html', links);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }] });
  try {
    const { rows } = runtime.routerMigration(request).value;
    expect(rows.map(row => row.owner)).toEqual(['East', 'East', 'West', 'West']);
    for (const { owner, before, after, legacy } of rows) {
      expect(before).toMatchObject({ href: '/reports', address: '/archive', destination: { component: owner + 'Archive' } });
      expect(after?.previousHref?.component).toBe(owner + 'Report');
      expect(legacy?.previousHref?.component).toBe(owner + 'Archive');
      expect(after?.previousAddress?.component).toBe(owner + 'Archive');
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('two reviewed changes leave a shared disagreement and a residual href change, not two more edits', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  const overlay = new MutableProjectSourceOverlay();
  const app = `import { Desk } from './desk';
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import template from './app.html';

@customElement({ name: 'fleet-archive', template: 'Archive' }) class Archive {}
@customElement({ name: 'fleet-report', template: 'Report' }) class Report {}
@customElement({ name: 'north-archive', template: 'North Archive' }) class NorthArchive {}
@customElement({ name: 'north-report', template: 'North Report' }) class NorthReport {}
@customElement({ name: 'south-report', template: 'South Report' }) class SouthReport {}

@route({routes: [
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'live', path: 'reports', component: Report },
  { path: 'north', component: Desk, routes: [
    { id: 'reports', path: 'summary', component: NorthArchive },
    { id: 'today', path: 'reports', component: NorthReport }
  ] },
  { path: 'south', component: Desk, routes: [
    { id: 'today', path: 'reports', component: SouthReport }
  ] }
]})
@customElement({ name: 'harbor-board', template }) export class App {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:App}).start();
`;
  const markup = `<a load="reports">Shift recap</a>
<a load="north">North desk</a><a load="south">South desk</a><a load="archive">Archive</a>
<au-viewport></au-viewport>`;
  const desk = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';
import template from './desk.html';
@customElement({ name: 'harbor-desk', template })
export class Desk {
  readonly router = resolve(IRouter);
  fleet() { return this.router.load('reports'); }
}
`;
  save('app.ts', app);
  save('app.html', markup);
  save('desk.ts', desk);
  save('desk.html', '<a load="reports">Desk reports</a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const changed = () => runtime.routerMigrationSites({ ...request, status: 'changed' });
    const first = changed();
    expect(first.value.totals).toMatchObject({ rows: 8, sites: 6, changed: 4, sitesByStatus: { changed: 3 } });
    expect(first.value.selected).toMatchObject({ sites: 3, rows: 4 });
    expect(first.page?.totalRows).toBe(3);
    const shared = first.value.rows.find(row => row.source.filePath.endsWith('desk.html'))!;
    const shift = first.value.rows.find(row => row.source.filePath.endsWith('app.html'))!;
    expect(shift.text).toBe(shared.text);
    expect(shift.siteId).not.toBe(shared.siteId);
    expect(shift.summary).toContain('Archive → Report');
    expect(shared.counts).toMatchObject({ rows: 2, changed: 1, unchanged: 1 });
    expect(shared.matching).toMatchObject({ rows: 1, changed: 1 });
    expect(shared.searchTerms).toEqual(expect.arrayContaining(['NorthArchive', 'NorthReport', 'SouthReport', '/south/reports']));
    const detail = runtime.routerMigration({ ...request, siteId: shared.siteId });
    expect(detail.value.rows).toHaveLength(2);
    expect(detail.analysisBasis).toEqual(first.analysisBasis);
    expect(detail.value.rows.find(row => row.id === shared.rowId)?.status).toBe('changed');
    const original = { ...request, revision: first.value.revision };
    const plan = runtime.routerMigrationEdit({ ...original, siteId: shift.siteId });
    expect(plan.value).toMatchObject({ status: 'proposed', edit: { newText: 'load="route: reports"' } });
    expect(runtime.routerMigrationEdit({ ...original, siteId: shared.siteId }).value.status).toBe('refused');

    // Replay independently authored changes, not a bulk edit of all occurrences.
    overlay.write(path.join(root, 'app.html'), markup.replace('load="reports"', 'load="route: reports"'));
    overlay.write(path.join(root, 'desk.ts'), desk.replace("load('reports')", "load({ component: 'reports' })"));
    const next = changed();
    expect(next.value).toMatchObject({
      totals: { sites: 6, rows: 8, changed: 2 }, selected: { sites: 2, rows: 2 },
    });
    const remaining = next.value.rows.find(row => row.source.filePath.endsWith('app.html'))!;
    expect(remaining.differences).toEqual(['href']);
    expect(remaining.summary).toContain('Archive · href /reports → /archive');
    const checks = remaining.manualChecks.join('\n');
    expect(checks).toMatch(/old href \/reports:.*#2595 → Report.*LegacyUrlSyntax → Archive/);
    expect(checks).toMatch(/old written URL \/archive:.*#2595 → Archive/);
    expect(next.value.rows.find(row => row.source.filePath.endsWith('desk.html'))?.counts.unchanged).toBe(1);
    expect(runtime.routerMigrationSites({ ...request, siteId: shared.siteId }).result).toBe('invalid');
    expect(runtime.routerMigrationEdit({ ...original, siteId: shift.siteId }).value.status).toBe('stale');
    overlay.write(path.join(root, 'app.html'), markup);
    overlay.write(path.join(root, 'desk.ts'), desk);
    expect(changed().value).toEqual(first.value);

    // North now only changes its preferred alias. A different destination
    // in the later South mount must still lead this grouped description.
    overlay.write(path.join(root, 'app.ts'), app
      .replace("path: 'summary', component: NorthArchive", "path: ['summary', 'reports'], component: NorthArchive")
      .replace("{ id: 'today', path: 'reports', component: NorthReport }", '')
      .replace("{ id: 'today', path: 'reports', component: SouthReport }",
        "{ id: 'reports', path: 'summary', component: Archive }, { id: 'today', path: 'reports', component: SouthReport }"));
    const mixed = changed().value.rows.find(row => row.source.filePath.endsWith('desk.html'))!;
    expect(mixed.counts.changed).toBe(2);
    expect(mixed.differences).toEqual(expect.arrayContaining(['destination', 'address']));
    expect(mixed.summary).toMatch(/^Archive → SouthReport/);
    expect(mixed.searchTerms).toContain('NorthArchive');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 120_000);

test('a plain link can have a previously written viewport suffix even without a parameter change on click', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  save('app.ts', declarations);
  save('app.html', parameterLinks);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ rootDir: root, projectKey: request.projectKey }],
  });
  try {
    const { rows } = runtime.routerMigrationSites(request).value;
    const plain = rows.find(row => row.text === 'load="items/42"')!;
    const qualified = rows.find(row => row.text === 'load="items/42@main"')!;
    expect(qualified.differences).toContain('parameters');
    expect(qualified.summary).toContain('42 → 42@main');
    expect(plain.differences).toContain('address');
    expect(plain.differences).not.toContain('parameters');
    expect(plain.manualChecks.join('\n')).toMatch(/old written URL \/items\/42@main:.*#2595 → Item.*id=42@main.*LegacyUrlSyntax → Item.*id=42 /);
    expect(plain.manualChecks.join('\n')).toMatch(/old href \/items\/42:.*#2595 → Item.*id=42 /);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
