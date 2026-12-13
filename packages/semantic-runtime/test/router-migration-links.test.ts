import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET, type SemanticRouterMigrationTarget } from '../src/framework/versions.js';
import { declarations, parameterLinks, routerReviewApp } from './support/router-review-app.js';

async function review(script: string, template: string) {
  const app = routerReviewApp('installed');
  try {
    app.save('app.html', template);
    app.save('app.ts', script);
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
    try {
      const projectKey = runtime.workspace.projects[0]!.projectKey;
      const read = (target: SemanticRouterMigrationTarget) =>
        runtime.routerMigration({ projectKey, target, page: { size: 50 } }).value.rows;
      const original = read('redesign-2595');
      const current = read(LATEST_ROUTER_MIGRATION_TARGET);
      for (const row of current) {
        expect(template.slice(row.source.start, row.source.end)).toBe(row.text);
      }
      return { original, current };
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { app.dispose(); }
}

test('disabled href belongs to the browser on both pins, but only the later revision stops writing router URLs', async () => {
  const { current, original } = await review(
    declarations.replace(',RouterConfiguration)', ",RouterConfiguration.customize({basePath:'/app/',useHref:false,useUrlFragmentHash:true}))"),
    `<a href="reports">Relative</a>
<a href="/reports">Rooted</a>
<a href.bind="{ component: 'reports' }">Object</a>
<a href="reports" data-external>External</a>
<a load="reports">Intercepted</a>
<au-viewport></au-viewport>`,
  );
  for (const [i, href] of ['reports', '/reports', '[object Object]'].entries()) {
    expect(current[i]).toMatchObject({
      status: 'changed', alternatives: [],
      before: { destination: null, href: i === 2 ? '/app/#/archive' : '/app/#/reports', address: null },
      after: { destination: null, href, address: null, disposition: 'native-literal' },
    });
    expect(original[i]).toMatchObject({
      status: 'unchanged', after: { destination: null, href: current[i]!.before?.href, disposition: 'native-rewritten' },
    });
  }
  expect(current[3]?.status).toBe('not-ours');
  expect(current[4]).toMatchObject({
    status: 'changed',
    before: { address: '/app/#/archive', href: '/app/#/reports' },
    after: { address: '/app/#/reports', href: '/app/#/reports' },
  });
}, 60_000);

test('LegacyUrlSyntax reads the copied href, not the live parameter or the encoded URL after the click', async () => {
  const { current } = await review(declarations, parameterLinks);
  const old = { parameters: { id: '42' } };
  const next = { parameters: { id: '42@main' } };
  expect(current).toHaveLength(3);
  for (const row of current.slice(0, 2)) {
    expect(row).toMatchObject({
      status: 'changed',
      alternatives: [{ value: 'items/42', tradeoff: expect.stringContaining('suffix') }],
      before: { destination: old, href: '/items/42@main', copied: old },
      after: { destination: next, address: '/items/42@main', copied: next, saved: next },
      legacy: { destination: next, href: '/items/42@main', address: '/items/42%40main', copied: old, reload: next, saved: old },
    });
  }
  expect(current[2]).toMatchObject({
    status: 'changed',
    before: { destination: old, href: '/items/42', address: '/items/42@main' },
    after: { destination: old, href: '/items/42', address: '/items/42' },
  });
}, 60_000);

test('history suppression preserves authored quoting and the target, not a fictional reload', async () => {
  const { current } = await review(
    declarations.replace(',RouterConfiguration)', ",RouterConfiguration.customize({ historyStrategy: 'none' }))"),
    "<a load = 'reports'>Report</a><au-viewport></au-viewport>",
  );
  expect(current[0]).toMatchObject({
    status: 'unknown', text: "load = 'reports'", alternatives: [],
    before: { destination: { component: 'Archive' }, href: '/reports', address: null, reload: null },
    after: { destination: { component: 'Report' }, href: '/reports', address: null, reload: null },
  });
}, 60_000);

test('re-entry compares route mounts even when one component supplies different pages', async () => {
  const { current } = await review(declarations
    .replace("id:'reports',path:'archive',component:Archive", "id:'reports',path:'archive',component:Report")
    .replace('class App {}', "class App { destination = 'reports' }"),
  `<a load.bind="{ component: 'report-list' }">Current</a>
<a load.bind="destination">Mutable</a>
<au-viewport></au-viewport>`);
  expect(current[0]).toMatchObject({
    status: 'changed',
    before: { destination: { id: 'report-list' }, reload: { id: 'reports', component: 'Report' } },
    after: { destination: { id: 'report-list' }, reload: { id: 'report-list', component: 'Report' } },
    legacy: { reload: { id: 'reports' } },
  });
  expect(current[1]).toMatchObject({ status: 'unknown', alternatives: [] });
}, 60_000);
