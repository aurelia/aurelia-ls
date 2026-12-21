import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, LATEST_ROUTER_MIGRATION_TARGET, frameworkRevision, semanticFrameworkProfileLabel } from '../src/framework/versions.js';
import { declarations, linkedRouterReviewApp } from './support/router-review-app.js';

const target = FREEZE_PROFILE;
const selected = JSON.stringify({ version: 2, frameworkProfile: target });
const rc2 = '2.0.0-rc.2';
const service = `import { resolve } from '@aurelia/kernel';
import { IRouter, IRouteContext } from '@aurelia/router';
`;

test('the 2.0 preview has a user-facing name without changing existing settings or implying publication', () => {
  expect(target).toBe('freeze-5ca34bb1f0');
  expect(frameworkRevision(target)).toBe('5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d');
  expect(semanticFrameworkProfileLabel(target)).toBe('Aurelia 2.0 preview (5ca34bb1f0, unreleased)');
  expect(semanticFrameworkProfileLabel(rc2)).toBe('Aurelia 2.0.0-rc.2');
});

test.each([FREEZE_PROFILE, CANDIDATE_PROFILE])('%s trials use the target compiler and do not transfer to another target or capture', async target => {
  const app = linkedRouterReviewApp();
  const source = service + declarations.replace('class App {}', `class App {
    readonly router = resolve(IRouter);
    visit() { return this.router.load('reports'); }
  }`);
  app.save('app.ts', source);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const query = { projectKey, target, inquiryProfile: 'lsp-cursor' } as const;
    const { rows, revision } = runtime.routerMigration(query).value;
    const row = rows.find(row => row.text === 'load="reports"')!;
    const report = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: target }));
    const at = (text: string) => report.rows.find(r => r.rule === 'router.link'
      && r.source?.start === rows.find(row => row.text === text)!.source.start);
    expect(at('load="reports"')?.impact).toBe('Click: Archive → Report · same href');
    expect(at('load="route: reports"')?.impact).toBe('Click: Archive · href /reports → /archive');
    expect(report.rows.some(r => r.status !== 'changed' && r.impact)).toBe(false);
    expect(row).toMatchObject({
      status: 'changed', before: { href: '/reports', address: '/archive' },
      after: { address: '/reports', previousHref: { component: 'Report' }, previousAddress: { component: 'Archive' } },
      legacy: { destination: { component: 'Report' }, previousHref: { component: 'Archive' } },
    });
    const request = { ...query, revision, siteId: row.siteId };
    const trial = runtime.routerMigrationEdit(request).value;
    expect(trial, trial.reason).toMatchObject({
      status: 'proposed', target, edit: { newText: 'load="route: reports"' }, placements: [{
        editedBefore: { href: '/reports', address: '/archive' },
        editedAfter: { href: '/archive', address: '/archive', previousHref: { component: 'Report' } },
        editedLegacy: { href: '/archive', previousHref: { component: 'Archive' } },
      }],
    });
    expect(trial.reason).toContain(frameworkRevision(target)!.slice(0, 10));
    const call = rows.find(row => row.text === "'reports'")!;
    const command = runtime.routerMigrationEdit({ ...request, siteId: call.siteId }).value;
    expect(command, command.reason).toMatchObject({ status: 'proposed', edit: { newText: "{ component: 'reports' }" } });
    expect(runtime.routerMigrationEdit({ ...request, target: LATEST_ROUTER_MIGRATION_TARGET }).value.status).toBe('stale');
    const other = target === FREEZE_PROFILE ? CANDIDATE_PROFILE : FREEZE_PROFILE;
    expect(runtime.routerMigrationEdit({ ...request, target: other }).value.status).toBe('stale');
    app.save('app.ts', source.replace("id:'reports'", "id:'other'"));
    expect(runtime.routerMigrationEdit(request).value.status).toBe('stale');
    app.save('app.ts', source);
    expect(runtime.routerMigration(query).value.rows).toEqual(rows);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 180_000);

test.each([FREEZE_PROFILE, CANDIDATE_PROFILE])('active %s binds path as the primary, rejects path plus route and resolves a literal id before its prefix', async target => {
  const app = linkedRouterReviewApp();
  app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: target }));
  app.save('app.ts', declarations.replace("id:'reports'", "id:'../reports'"));
  app.save('app.html', `<a load="reports">Path</a>
    <a load="route: ../reports">Id</a>
    <a load="path: items/:id; params.bind: {id:'42'}">Item</a>
    <a load="path: reports; route: reports">Conflict</a>
    <a load.bind="{route: '../reports'}">Object</a>
    <a load.bind="late">Unknown</a>
    <au-viewport></au-viewport>`);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const opened = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const routes = opened.emission.routeRecognition.readRecognizedRoutes();
    expect(routes.map(row => row.path).sort()).toEqual(['archive', 'reports']);
    const { rows, revision } = runtime.routerMigration({ projectKey, target }).value;
    expect(rows.map(row => row.before?.href)).toEqual(['/reports', '/archive', '/items/42', null, '/archive', null]);
    expect(rows.map(row => row.status)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unknown', 'unchanged', 'unknown']);
    expect(rows[3]?.reason).toContain('one path or route');
    expect(runtime.routerMigrationEdit({ projectKey, target, revision, siteId: rows[0]!.siteId }).value.status).toBe('refused');
    const older = runtime.routerMigration({ projectKey, target: LATEST_ROUTER_MIGRATION_TARGET }).value;
    expect(older.rows[0]).toMatchObject({ status: 'unknown', reason: expect.stringContaining('historical router-only') });
    const reverse = runtime.frameworkReport({ projectKey, compareTo: rc2 }).value;
    expect(reverse.active.profile).toBe(target);
    expect(reverse.active.observations.some(row => row.rule === 'router.link' && row.value.includes('/items/42'))).toBe(true);
    expect(reverse.changes.some(row => row.before?.includes('/items/42') && row.after?.includes('AUR0707'))).toBe(true);
    expect(runtime.frameworkReport({ projectKey, compareTo: target }).value.changes).toHaveLength(0);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('a miss on a page with no outlet cancels on the freeze rather than trying the inherited fallback', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.ts', service + `import nested from './section.html';\n` + declarations.replace('@route(', `
    @customElement({name:'members-view',template:nested}) class Members {
      readonly router = resolve(IRouter); readonly context = resolve(IRouteContext);
      visit() { return this.router.load('reports', {context:this.context}); }
    }
    @route(`).replace('routes:[', "fallback:'reports',routes:[{path:'members',component:Members},"));
  app.save('app.html', '<au-viewport></au-viewport>');
  app.save('section.html', '<a load="reports">Local</a><a load="../reports">Parent</a><a load="route: reports">Identity</a>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const { rows } = runtime.routerMigration({ projectKey, target }).value;
    const local = rows.filter(row => row.text === 'load="reports"' || row.text === "'reports'");
    expect(local).toHaveLength(2);
    for (const row of local) {
      expect(row.status, row.reason).toBe('changed');
      expect(row.before?.summary).toContain('tries the fallback');
      expect(row.after?.summary).toContain('AUR3401');
      expect(row.after?.destination).toBeNull();
    }
    expect(rows.find(row => row.text === 'load="../reports"')?.after).toMatchObject({
      address: '/reports', lookup: expect.stringContaining('starts at App / (path from App /members)'),
    });
    expect(local.find(row => row.kind === 'imperative')?.after?.lookup).toContain('explicit context');
    const ancestor = rows.find(row => row.text === 'load="route: reports"')!.after;
    expect(ancestor?.address).toBe('/archive');
    expect(ancestor?.lookup).toContain('App /members');
    expect(ancestor?.lookup).toContain('ancestor');
    expect(runtime.frameworkReport({ projectKey, compareTo: target }).value.changes
      .filter(row => row.rule === 'router.page-no-fallback' && row.kind === 'changed')).toHaveLength(2);
    const opened = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    expect(opened.emission.routeRecognition.readIssues().some(row => row.message.includes('No fallback applies'))).toBe(false);
    app.save('aurelia.project.json', selected);
    const frozen = await createSemanticRuntime({ workspaceRoot: app.root });
    try {
      const current = await frozen.openApp({ projectKey, analysisDepth: 'binding-observation' });
      expect(current.emission.routeRecognition.readIssues().filter(row => row.message.includes('No fallback applies'))).toHaveLength(1);
      expect(current.emission.routeRecognition.readRecognizedRoutes().map(row => row.path)).toContain('archive');
    } finally { frozen.retireWorkspaceIncarnation(); }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('a failed release binding can acquire a destination but never authorize a repair or hide a local namesake', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.html', `<a load="path: items/:id; params.bind: {id:'42'}">Item</a>
    <a load="reports">Reports</a><au-viewport></au-viewport>`);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const { rows, revision } = runtime.routerMigration({ projectKey, target }).value;
    expect(rows.filter(row => row.text.startsWith('load="path:'))).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'changed', before: { disposition: 'compile-error', summary: expect.stringContaining('AUR0707') },
      after: { address: '/items/42', destination: { parameters: { id: '42' } } },
    });
    const proposal = runtime.routerMigrationEdit({ projectKey, target, revision, siteId: rows[1]!.siteId }).value;
    expect(proposal.status).toBe('refused');
    expect(proposal.reason).toContain('non-bindable');
    app.save('app.ts', declarations.replace('@route(', `@customAttribute({name:'load',bindables:['path','params']})
      class OwnLoad {}
      @route(`).replace("name:'router-app', template", "name:'router-app', dependencies:[OwnLoad], template"));
    expect(runtime.routerMigration({ projectKey, target }).value.rows[0]?.status).toBe('not-ours');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 120_000);

test('query-only navigation and browser interception change without promising a live destination', async () => {
  const app = linkedRouterReviewApp();
  app.save('app.html', '<a load="?page=2">More</a><a download load="reports">Save</a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const report = runtime.frameworkReport({ projectKey, compareTo: target }).value;
    expect(report.changes.find(row => row.rule === 'router.query-only')).toMatchObject({
      before: expect.stringContaining('default route'), after: expect.stringContaining('keeps the displayed page'),
    });
    expect(report.changes.find(row => row.rule === 'router.native-click')).toMatchObject({
      before: expect.stringContaining('intercept'), after: expect.stringContaining('browser handles'),
    });
    const rows = runtime.routerMigration({ projectKey, target }).value.rows;
    expect(rows[0]?.status).toBe('unknown');
    expect(rows[1]?.after?.destination).toBeNull();
    expect(rows.some(row => row.alternatives.length)).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);
