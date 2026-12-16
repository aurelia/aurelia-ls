import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET, type SemanticRouterMigrationTarget } from '../src/framework/versions.js';
import { chained, declarations, links, parameterLinks, routerReviewApp } from './support/router-review-app.js';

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

test('a custom element can receive load on an anchor without ever rendering its href', async () => {
  const app = routerReviewApp('installed');
  const projectKey = 'travel';
  const host = `@customElement({ name: 'ticket-link', template: 'Trip' })
class Ticket { href = ''; }
`;
  const source = declarations.replace('@route(', host + '@route(')
    .replace(',RouterConfiguration)', ',RouterConfiguration,Ticket)')
    .replace('class App {}', 'class App { track() {} }');
  const plain = '<a load="reports">Open</a>';
  const asElement = '<a load="reports" as-element="ticket-link">Trip</a>';
  app.save('app.ts', source);
  const competing = '<a load="reports" click.trigger="track()">Other handler</a>';
  app.save('app.html', asElement + plain + competing + '<au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projects: [{ rootDir: app.root, projectKey }] });
  try {
    const target = LATEST_ROUTER_MIGRATION_TARGET;
    const inspect = () => {
      const inventory = runtime.routerMigration({ projectKey, target }).value;
      const report = runtime.frameworkReport({ projectKey, compareTo: target }).value;
      const states = [report.active, report.proposed!].map(profile => profile.observations
        .filter(row => row.rule === 'router.link').sort((a, b) => a.start - b.start).map(row => row.state));
      return { inventory, states };
    };
    const initial = inspect();
    expect(initial.states).toEqual([['unknown', 'known', 'unknown'], ['unknown', 'known', 'unknown']]);
    expect(initial.inventory.rows[0]).toMatchObject({ status: 'unknown', before: null, after: null, alternatives: [] });
    expect(initial.inventory.rows[1]).toMatchObject({ status: 'changed', before: { href: '/reports' } });
    expect(initial.inventory.rows[2]).toMatchObject({ status: 'unknown', before: null, after: null });
    // The tag need not have an as-element marker: a registered element
    // itself can be called 'a'. The template and route table stay unchanged.
    app.save('app.ts', source.replace("name: 'ticket-link'", "name: 'a'"));
    const next = inspect();
    expect(next.states[0]![1]).toBe('unknown');
    expect(next.states[1]![1]).toBe('unknown');
    const custom = next.inventory.rows[1]!;
    expect(custom).toMatchObject({ status: 'unknown', before: null, after: null, alternatives: [] });
    expect(custom.reason).toContain('view model');
    const review = runtime.routerMigrationEdit({ projectKey, target, siteId: custom.siteId, revision: next.inventory.revision });
    expect(review.value).toMatchObject({ status: 'refused', edit: null, proposalId: null });
    app.save('app.ts', source);
    expect(inspect()).toEqual(initial);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 90_000);

test('the compatibility saved field is a prior href, not evidence for a distinct prior written URL', async () => {
  const { current, original } = await review(chained, links);
  for (const rows of [original, current]) {
    const [bare, explicit] = rows;
    for (const row of [bare!, explicit!]) {
      expect(row).toMatchObject({
        before: { href: '/reports', address: '/archive', destination: { component: 'Archive' },
          copied: { component: 'Archive' }, reload: { component: 'Further' } },
        after: { saved: { component: 'Report' }, previousHref: { component: 'Report' }, previousAddress: { component: 'Archive' } },
        legacy: { saved: { component: 'Archive' }, previousHref: { component: 'Archive' }, previousAddress: { component: 'Further' } },
      });
      expect(row.before).not.toHaveProperty('previousHref');
      expect(row.after?.summary).toContain('Prior written URL /archive → Archive');
      expect(row.legacy?.summary).toContain('Prior written URL /archive → Further');
    }
    // A copy of the newly generated href is not a copy of the old one.
    expect(bare!.legacy?.copied?.component).toBe('Archive');
    expect(explicit!.legacy?.copied?.component).toBe('Further');
  }
}, 60_000);

test('a guard can veto committing an address without removing a separately readable prior href', async () => {
  const script = declarations.replace('class Archive {}', 'class Archive { canLoad() { return false; } }');
  const { current } = await review(script, links);
  expect(current[0]).toMatchObject({
    status: 'unknown',
    before: { href: '/reports', address: null, reload: null },
    after: { destination: { component: 'Report' }, saved: { component: 'Report' } },
  });
  expect(current[0]!.after).not.toHaveProperty('previousAddress');
  expect(current[0]!.manualChecks.join(' ')).toContain('Open /reports');
}, 60_000);

test('a guarded proposal click does not decide which old URLs are still readable', async () => {
  const app = routerReviewApp('installed');
  try {
    app.save('app.ts', `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class Report {}', 'class Report { canLoad() { return false; } }')
      .replace('class App {}', "class App { router = resolve(IRouter); go() { return this.router.load('reports'); } }"));
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
    try {
      const projectKey = runtime.workspace.projects[0]!.projectKey;
      for (const target of ['redesign-2595', LATEST_ROUTER_MIGRATION_TARGET] as const) {
        const input = { projectKey, target, inquiryProfile: 'lsp-cursor' } as const;
        const { rows, revision } = runtime.routerMigration(input).value;
        const bare = rows.find(row => row.text === 'load="reports"')!;
        const archive = { component: 'Archive' };
        const blocked = { disposition: 'conditional', destination: { component: 'Report' }, address: null, reload: null };
        expect(bare).toMatchObject({
          status: 'unknown', alternatives: [],
          before: { href: '/reports', address: '/archive', destination: archive, reload: archive },
          after: { ...blocked, href: '/reports', copied: null, saved: null, previousHref: null, previousAddress: archive },
          legacy: { ...blocked, href: '/reports', copied: archive, saved: archive, previousHref: archive, previousAddress: archive },
        });
        expect(bare.after?.summary).toContain('Prior written URL /archive → Archive');
        const site = runtime.routerMigrationSites({ ...input, siteId: bare.siteId }).value.rows[0]!;
        expect(site.manualChecks.join('\n')).toMatch(/old href \/reports:.*#2595 → unresolved.*LegacyUrlSyntax → Archive/);
        expect(site.manualChecks.join('\n')).toMatch(/old written URL \/archive:.*#2595 → Archive.*LegacyUrlSyntax → Archive/);
        expect(runtime.routerMigrationEdit({ ...input, siteId: bare.siteId, revision }).value)
          .toMatchObject({ status: 'refused', edit: null });

        // A call has no rendered link: its sole prior sample is /archive.
        const call = rows.find(row => row.kind === 'imperative')!;
        expect(call).toMatchObject({
          status: 'unknown', before: { href: null, address: '/archive' },
          after: { ...blocked, saved: archive }, legacy: { ...blocked, saved: archive },
        });
        expect(call.after).not.toHaveProperty('previousHref');
        // With the explicit id the current click and reload still succeed,
        // even though opening the old href on the proposal hits the guard.
        const explicit = rows.find(row => row.text === 'load="route: reports"')!;
        expect(explicit.after).toMatchObject({
          destination: archive, address: '/archive', copied: archive, reload: archive,
          previousHref: null, previousAddress: archive,
        });
      }
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { app.dispose(); }
}, 90_000);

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
    expect(current[i]?.after).not.toHaveProperty('previousAddress');
    expect(current[i]?.after).not.toHaveProperty('saved');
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
    after: { destination: old, href: '/items/42', address: '/items/42', saved: old, previousHref: old, previousAddress: next },
    legacy: { previousHref: old, previousAddress: old },
  });
}, 60_000);

test('history suppression preserves authored quoting and the target, not a fictional reload', async () => {
  const { current } = await review(
    declarations.replace(',RouterConfiguration)', ",RouterConfiguration.customize({ historyStrategy: 'none' }))"),
    "<a load = 'reports'>Report</a><au-viewport></au-viewport>",
  );
  expect(current[0]).toMatchObject({
    status: 'unknown', text: "load = 'reports'", alternatives: [],
    before: { destination: { component: 'Archive' }, href: '/reports', address: null, reload: null, copied: { component: 'Archive' } },
    after: { destination: { component: 'Report' }, href: '/reports', address: null, reload: null, copied: { component: 'Report' } },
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

test('Legacy writes a requested viewport in generated strings, not necessarily in a committed URL', async () => {
  const script = `import { resolve } from '@aurelia/kernel';
import { IRouter } from '@aurelia/router';
` + declarations.replace('class App {}', `class App {
  router = resolve(IRouter);
  generate() { return this.router.generatePath({ component:'item', params:{id:'42'}, viewport:'main' }); }
  load() { return this.router.load({ component:'item', params:{id:'42'}, viewport:'main' }); }
}`);
  const app = routerReviewApp('installed');
  try {
    app.save('app.ts', script);
    app.save('app.html', `<a load.bind="{ component:'item', params:{id:'42'}, viewport:'main' }">link</a>
      <au-viewport name="main"></au-viewport>`);
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
    try {
      const projectKey = runtime.workspace.projects[0]!.projectKey;
      const { rows } = runtime.routerMigration({ projectKey, target: LATEST_ROUTER_MIGRATION_TARGET }).value;
      const generated = rows.find(row => row.operation === 'generatePath')!;
      expect(generated).toMatchObject({
        before: { address: 'items/42@main' },
        after: { address: 'items/42' },
        legacy: { address: 'items/42@main', disposition: 'generated', destination: null, saved: null, reload: null },
      });
      expect(generated.legacy).not.toHaveProperty('previousHref');
      expect(rows.find(row => row.kind === 'template')).toMatchObject({
        before: { href: '/items/42@main', address: '/items/42@main' },
        after: { href: '/items/42', address: '/items/42' },
        legacy: { href: '/items/42@main', address: '/items/42', copied: { parameters: { id: '42' } } },
      });
      expect(rows.find(row => row.operation === 'load' && row.kind === 'imperative')).toMatchObject({
        legacy: { href: null, address: '/items/42', destination: { parameters: { id: '42' } } },
      });
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { app.dispose(); }
}, 60_000);

test('the hash parser can discard a preceding path and query; a history fragment is encoded once', async () => {
  const script = declarations.replace("path:'archive'", "path:'today'");
  const template = '<a load="route: reports?focus=1#today">today</a><au-viewport></au-viewport>';
  const hash = script.replace(',RouterConfiguration)', ',RouterConfiguration.customize({useUrlFragmentHash:true}))');
  const { current } = await review(hash, template);
  expect(current[0]).toMatchObject({
    before: { href: '/#/today', address: '/#/today', destination: { component: 'Archive', match: 'path' } },
    after: { disposition: 'no-href', href: null, destination: null },
  });
  const history = await review(script, template.replace('route: reports?focus=1#today', 'today#foo/bar'));
  expect(history.current[0]?.before?.address).toBe('/today#foo%2Fbar');
  expect(history.current[0]?.after?.address).toBe('/today#foo%2Fbar');
}, 60_000);
