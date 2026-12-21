import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import { routerTask } from '../src/tasks/router.js';
import type { AureliaToolOperation } from '../src/tools.js';
import { readRouterMigration } from '../src/router-migration.js';

const taskName = 'aurelia_migration';
type Reply = Awaited<ReturnType<AureliaToolOperation['invoke']>>;

function issued(reply: Reply, kind: 'next' | 'site' | 'proof') {
  const calls = (reply.structuredContent.value as {
    value: Record<string, { name: string; arguments: Record<string, unknown> }>;
  }).value;
  const call = calls[kind + 'Call']!;
  expect(call).toMatchObject({
    name: taskName, arguments: { projectKey: expect.any(String), area: 'routing' },
  });
  const label = { next: 'Next', site: 'Site', proof: 'Proof' }[kind];
  expect(reply.content).toContainEqual({ type: 'text', text: expect.stringContaining(label + ' call: ' + JSON.stringify(call)) });
  return call.arguments;
}

function additionalRoots(count: number) {
  return Array.from({ length: count }, (_, i) => `
@route({routes:[{id:'reports',path:'archive',component:Archive},{id:'other',path:'reports',component:Report}]})
@customElement({name:'other-${i}-app', template}) export class Other${i} {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Other${i}}).start();`).join('');
}

test('a filtered task page keeps other mounts visible without consuming them or repeating the selected site', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const workspaceRoot = app.root;
  const projectKey = 'review';
  const compareTo = 'redesign-2595-a46dfd2565';
  const options = { workspaceRoot, projects: [{ projectKey, rootDir: workspaceRoot }] };
  const ask = (args: Partial<Parameters<typeof routerTask>[2]>) =>
    sessions.run(options, context => routerTask(context, projectKey, { workspaceRoot, compareTo, ...args }));
  try {
    const script = declarations + `
@route({routes:[{id:'other',path:'reports',component:Report}]})
@customElement({name:'second-app',template}) export class Second {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Second}).start();`;
    app.save('app.ts', script);
    app.save('app.html', '<a load="reports">x</a>\n'.repeat(2) + '<au-viewport></au-viewport>');
    const byStatus = { filePath: path.join(workspaceRoot, 'app.html'), status: 'changed' } as const;
    const summary = await ask({ ...byStatus, page: { size: 0 } });
    expect(summary.text).toMatch(/^Router-only preview.*not GA.*framework/);
    expect(summary.text).toContain('Page: 0 placements / 0 sites');
    expect(summary.text).toContain('Project: 2 sites; 4 placements (2 changed, 2 unchanged');
    expect(summary.answer.summary).toMatch(/Router-only preview.*by placement/);
    expect(summary.answer.value).toMatchObject({
      area: 'routing', sites: [], selected: { rows: 2, sites: 2 },
      nextCall: { arguments: { page: { size: 5, cursor: summary.answer.page!.nextCursor } } },
    });
    const first = await ask({ ...byStatus, page: { size: 1 } });
    expect(first.answer.value).toMatchObject({
      editReview: null,
      totals: { sites: 2, rows: 4 }, selected: { sites: 2, rows: 2 }, pageCounts: { sites: 1, rows: 1 },
      sites: [{
        totalPlacements: 2, placements: [{ status: 'changed', alternatives: [] }],
        neighbors: [{ status: 'unchanged', owner: 'Second' }],
      }],
    });
    expect(first.text).toContain('app.html@3..17');
    expect(first.text).toContain('Related (outside page) [unchanged] Second');
    expect(first.text).toContain('No shared alternative is proved');
    expect(first.text).toContain('Keep projectKey and compareTo.');
    const project = JSON.parse(first.text.match(/^All project navigation: (.+)$/m)![1]!);
    expect(project).toEqual({ name: taskName, arguments: { workspaceRoot, projectKey, compareTo, view: 'navigation' } });
    expect((await ask(project.arguments)).answer.value).toMatchObject({
      selected: { sites: 2, rows: 4, changed: 2, unchanged: 2 }, projectCall: null,
    });
    expect(first.answer.value).toMatchObject({ guidance: expect.stringContaining('Replace filters and paging with siteId') });
    const next = JSON.parse(first.text.match(/^Next call: (.+)$/m)![1]!);
    expect(next).toMatchObject({
      name: taskName, arguments: { workspaceRoot, projectKey, compareTo, area: 'routing', ...byStatus },
    });
    expect(first.answer.value).toMatchObject({ nextCall: next });
    const second = await ask(next.arguments);
    expect(second.text).not.toContain('Next call:');
    const siteId = first.text.match(/siteId=(\S+)/u)![1]!;
    expect(second.text).not.toContain(siteId);
    const call = JSON.parse(first.text.match(/^Site call: (.+)$/m)![1]!);
    expect(call).toEqual({
      name: taskName, arguments: { workspaceRoot, projectKey, compareTo, area: 'routing', siteId, page: { size: 8 } },
    });
    // A caller-selected small first page can expand into a review. Its
    // continuation is not another invitation to start the same read.
    const totals = await ask({ siteId, page: { size: 0 } });
    expect(totals.answer.value).toMatchObject({
      siteCall: call, editReview: null, sites: [], nextCall: { arguments: { page: { cursor: expect.any(String) } } },
    });
    expect(totals.text).not.toContain('Use rowId');
    expect(totals.text).toContain('siteCall');
    const short = await ask({ siteId, page: { size: 1 } });
    expect(short.answer.value).toMatchObject({ editReview: null, siteCall: call });
    const tail = await ask({ siteId, page: { size: 1, cursor: short.answer.page!.nextCursor! } });
    expect(tail.answer.value).toMatchObject({ editReview: null, nextCall: null, siteCall: null });
    expect(tail.text).toContain('No change review on a continuation');
    expect(tail.text).not.toContain('Site call:');

    // Exercise both server limits against the very same two issued rows.
    for (const [policy, reason] of [
      [{ maxSize: 1 }, '2 placements exceed'],
      [{ maxSize: 8, maxRowsJsonBytes: 1 }, 'page byte limit'],
    ] as const) {
      const limited = (cursor?: string) => sessions.run(options, context => readRouterMigration(context, {
        projectKey, target: compareTo, siteId, page: { size: policy.maxSize, cursor },
      }, policy));
      const start = await limited();
      expect(start.answer.page).toMatchObject({ totalRows: 2, returnedRows: 1 });
      expect(start).toMatchObject({ editReview: null, site: null, next: { cursor: expect.any(String) } });
      expect(start.guidance).toContain(reason);
      expect(start.guidance).toContain('nextCall');
      const end = await limited(start.next!.cursor);
      expect(end).toMatchObject({ editReview: null, site: null, next: null });
      expect(end.guidance).not.toMatch(/nextCall|Use siteId/u);
      expect(end.answer.value.rows[0]!.id).not.toBe(start.answer.value.rows[0]!.id);
    }
    const site = await ask(call.arguments);
    expect(site.text).toContain('Change review [refused]');
    expect(site.answer.value).toMatchObject({
      proofCall: { name: call.name, arguments: { ...call.arguments, detail: 'full' } },
      editReview: { status: 'refused', siteId, edit: null },
      selected: { rows: 2, sites: 1 }, sites: [{ siteId, neighbors: [], placements: expect.arrayContaining([
        expect.objectContaining({ status: 'changed' }), expect.objectContaining({ status: 'unchanged' }),
      ]) }],
    });
    const evidence = await ask({ ...call.arguments, detail: 'full' });
    expect(evidence.answer.value).toMatchObject({
      proofCall: null, editReview: { status: 'refused', siteId, edit: null },
    });
    expect(evidence.text).not.toContain('Proof call:');
    const rowId = first.text.match(/rowId=(\S+)/u)![1]!;
    const row = await ask({ rowId });
    expect(row.answer.value).toMatchObject({ sites: [{ placements: [{
      id: rowId, before: { destination: { component: 'Archive' } },
      after: { copied: { component: 'Report' } }, legacy: { reload: { component: 'Archive' } },
    }] }] });
    expect(row.text).toContain('app.ts@');
    expect(row.text).toContain('LegacyUrlSyntax');
    // More mounts can fit the semantic proof budget but still overflow a
    // short client response. Keep every placement, not a prefix of them.
    app.save('app.ts', script + additionalRoots(3));
    const wide = await ask({ ...byStatus, offset: 5, page: { size: 1 } });
    const five = await ask({ siteId: wide.text.match(/siteId=(\S+)/u)![1]! });
    expect(five.answer.value).toMatchObject({
      selected: { rows: 5 }, sites: [{ placements: expect.arrayContaining([expect.objectContaining({ owner: 'Second' })]) }],
      editReview: { status: 'refused', edit: null },
      proofCall: { arguments: { detail: 'full' } },
      guidance: expect.stringContaining('Direct navigation only'),
    });
    expect(five.text).toContain('Proof call: ');
    app.save('app.ts', script.replace("id:'reports'", "id:'records'"));
    for (const selector of [{ rowId }, { siteId }, next.arguments]) {
      const stale = await ask(selector);
      expect(stale.answer).toMatchObject({ result: 'invalid', value: { sites: [], nextCall: null } });
      expect(stale.text).not.toMatch(/rowId=|Next call:|Archive|Change review|Site call:/);
    }
    const recheck = await ask({ ...byStatus, offset: 5 });
    expect(recheck.answer.value).toMatchObject({ selected: { rows: 0 }, sites: [] });
    expect(recheck.text).toContain('does not verify compatibility');
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);

test('a task site decision preserves every placement and both historical entries without resending the full proof', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const workspaceRoot = app.root;
  const compareTo = 'redesign-2595-a46dfd2565';
  const task = aureliaTaskOperations(sessions).find(t => t.name === taskName)!;
  try {
    const script = declarations + `
@route({routes:[{id:'reports',path:'archive',component:Archive},{id:'other',path:'reports',component:Report}]})
@customElement({name:'second-app',template}) export class Second {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Second}).start();`;
    app.save('app.ts', script);
    app.save('app.html', '<a load="reports">x</a><au-viewport></au-viewport>');
    const input = { workspaceRoot, compareTo, filePath: 'app.html', offset: 5, kind: 'template', status: 'changed', page: { size: 1 } };
    await expect(task.invoke({ ...input, area: 'templates' })).rejects.toThrow(/routing|router-only/i);
    const first = await task.invoke(input);
    expect(first.structuredContent).toMatchObject({
      tool: taskName, value: { summary: expect.stringContaining('Router-only preview'), value: { area: 'routing', editReview: null } },
    });
    const next = issued(first, 'next');
    expect(next).toMatchObject({
      ...input, filePath: path.join(workspaceRoot, 'app.html'), page: { size: 1, cursor: expect.any(String) },
    });
    const tail = await task.invoke(next);
    expect(tail.structuredContent.value).toMatchObject({
      result: 'answered', value: { area: 'routing', nextCall: null, editReview: null },
    });
    const request = issued(first, 'site');
    expect(request).toEqual(issued(tail, 'site'));
    expect(request).toEqual({
      workspaceRoot, projectKey: next.projectKey, compareTo, area: 'routing', siteId: expect.any(String), page: { size: 8 },
    });
    const site = await task.invoke(request);
    expect(site.structuredContent.value).toMatchObject({ summary: expect.stringMatching(/^Proposed · not applied\./) });
    expect(site.content).toContainEqual({ type: 'text', text: expect.stringMatching(/Edited · target[^]*Saved · target/) });
    const review = {
      status: 'proposed', edit: { oldText: 'load="reports"', newText: 'load="route: reports"' },
      tradeoffs: expect.arrayContaining([expect.stringContaining('rendered href changes')]),
    };
    const proofRequest = issued(site, 'proof');
    expect(proofRequest).toEqual({ ...request, detail: 'full' });
    const placements = ['App', 'Second'].map(owner => expect.objectContaining({
      owner, editedAfter: expect.objectContaining({
        href: '/archive', address: '/archive', destination: expect.objectContaining({ component: 'Archive' }),
        previousHref: expect.objectContaining({ component: 'Report' }),
        previousAddress: expect.objectContaining({ component: 'Archive' }),
      }),
    }));
    expect(site.structuredContent.value).toMatchObject({ value: {
      editReview: { ...review, placements: expect.arrayContaining(placements) },
      sites: [{ totalPlacements: 2 }],
    } });
    const proof = await task.invoke(proofRequest);
    expect(proof.structuredContent.value).toMatchObject({ value: {
      proofCall: null, editReview: { ...review, placements: expect.arrayContaining(placements) },
      sites: [{ placements: expect.arrayContaining([expect.objectContaining({ registration: expect.anything() })]) }],
    } });
    // The short decision must survive as a whole, not rely on key order
    // under head/tail clipping. Compare fixed paths for a portable fixture.
    const bytes = (reply: typeof site) => Buffer.byteLength(JSON.stringify(reply.structuredContent)
      .replaceAll(JSON.stringify(workspaceRoot).slice(1, -1), 'app'));
    expect(bytes(site)).toBeLessThan(12_000);
    expect(bytes(proof)).toBeGreaterThan(bytes(site) * 2);
    await expect(task.invoke({ ...input, detail: 'full' })).rejects.toThrow(/siteId/u);
    app.save('app.ts', script.replace("id:'reports'", "id:'records'"));
    for (const selector of [next, request, proofRequest]) {
      expect((await task.invoke(selector)).structuredContent.value).toMatchObject({
        result: 'invalid', value: { area: 'routing', nextCall: null, siteCall: null, editReview: null, proofCall: null },
      });
    }
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);

test('a wide site keeps an omitted proof distinct from an older pin refusing before trial', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const task = aureliaTaskOperations(sessions).find(t => t.name === taskName)!;
  try {
    app.save('app.ts', declarations + additionalRoots(4));
    app.save('app.html', '<a load="reports">x</a><au-viewport></au-viewport>');
    const start = { workspaceRoot: app.root, area: 'routing', page: { size: 1 } };
    const recent = await task.invoke({ ...start, compareTo: 'redesign-2595-a46dfd2565' });
    const recentSite = issued(recent, 'site');
    const omitted = await task.invoke(recentSite);
    expect(omitted.structuredContent.value).toMatchObject({ result: 'answered', value: {
      selected: { rows: 5, sites: 1 }, editReview: { status: 'omitted', edit: null },
      nextCall: null, siteCall: null, proofCall: null,
    } });
    expect(omitted.content).toContainEqual({ type: 'text', text: expect.stringContaining('Change review [omitted]') });

    const compareTo = 'redesign-2595';
    expect((await task.invoke({ ...recentSite, compareTo })).structuredContent.value).toMatchObject({
      result: 'invalid', value: { editReview: null, proofCall: null },
    });
    const prior = await task.invoke({ ...start, compareTo });
    const priorSite = issued(prior, 'site');
    expect(priorSite.compareTo).toBe(compareTo);
    const refused = await task.invoke(priorSite);
    expect(refused.structuredContent.value).toMatchObject({ result: 'answered', value: {
      editReview: { status: 'refused', edit: null, placements: [] },
      guidance: expect.stringContaining('Direct navigation only'),
    } });
    const placements = (reply: Reply) => (reply.structuredContent.value as {
      value: { sites: { placements: { id: string; before: object }[] }[] };
    }).value.sites[0]!.placements;
    expect(placements(refused)).toHaveLength(5);
    for (const row of placements(refused)) {
      expect(row.before).toMatchObject({ destination: { component: 'Archive' } });
      expect(row.before).not.toHaveProperty('copied');
    }
    const proofRequest = issued(refused, 'proof');
    expect(proofRequest).toEqual({ ...priorSite, detail: 'full' });
    const full = await task.invoke(proofRequest);
    expect(placements(full).map(row => row.id)).toEqual(placements(refused).map(row => row.id));
    for (const row of placements(full)) expect(row.before).toMatchObject({ copied: { component: 'Archive' } });
  } finally { await sessions.disposeAll(); app.dispose(); }
}, 90_000);

test('singleton pages do not read each site again just because another file has shared placements', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const projectKey = 'roster';
  const workspaceRoot = app.root;
  try {
    app.save('app.ts', "import desk from './desk.html';\n" + declarations.replace('@route({routes:[',
      `@customElement({ name: 'desk-page', template: desk }) class Desk {}
@route({routes:[{path:'early',component:Desk},{path:'late',component:Desk},`));
    app.save('desk.html', '<a load="/reports">Staff</a>');
    app.save('app.html', '<a load="reports">List</a>\n'.repeat(4) + '<au-viewport></au-viewport>');
    const options = { workspaceRoot, projects: [{ rootDir: workspaceRoot, projectKey }] };
    const request = { workspaceRoot, compareTo: 'redesign-2595-a46dfd2565', page: { size: 2 } } as const;
    const ask = (file: string) => sessions.run(options, context => {
      let reads = 0;
      const runtime = {
        ...context.runtime,
        routerMigration(input: Parameters<typeof context.runtime.routerMigration>[0]) {
          reads++;
          return context.runtime.routerMigration(input);
        },
      };
      const { answer } = routerTask({ ...context, runtime }, projectKey, { ...request, filePath: path.join(workspaceRoot, file) });
      return { reads, value: answer.value };
    });
    expect(await ask('app.html')).toMatchObject({
      reads: 1, value: { totals: { rows: 6, sites: 5 }, selected: { rows: 4, sites: 4 }, nextCall: { name: taskName } },
    });
    expect(await ask('desk.html')).toMatchObject({ value: { selected: { rows: 2, sites: 1 } } });
  } finally { await sessions.disposeAll(); app.dispose(); }
}, 90_000);

test('a project can inspect an observed dependency but cannot borrow its edit scope', async () => {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  try {
    for (const name of ['alpha', 'beta']) {
      mkdirSync(path.join(app.root, name));
      for (const file of ['tsconfig.json', 'typings.d.ts']) {
        app.save(name + '/' + file, readFileSync(path.join(app.root, file), 'utf8'));
      }
      app.save(name + '/package.json', JSON.stringify({
        name, type: 'module', dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' },
      }));
    }
    app.save('alpha/unrelated.ts', 'export const x = 1;');
    app.save('alpha/page.ts', `import { customElement } from '@aurelia/runtime-html';
import { IRouter } from '@aurelia/router';
@customElement({ name: 'demo-page', template: '<let review_name.bind="value"></let>' })
export class Page { jump(r: IRouter) { return r.load('reports'); } }`);
    app.save('beta/app.html', '<au-viewport></au-viewport>');
    app.save('beta/app.ts', "import { Page } from '../alpha/page';\n"
      + declarations.replace('routes:[', "routes:[{path:'shop',component:Page},"));
    const operation = aureliaTaskOperations(sessions).find(tool => tool.name === taskName)!;
    const request = {
      workspaceRoot: app.root, projectKey: 'beta', compareTo: 'redesign-2595-a46dfd2565', filePath: 'alpha/page.ts',
    };
    const result = await operation.invoke(request);
    expect(result.structuredContent.value).toMatchObject({
      result: 'answered', value: { projectKey: 'beta', sites: [{ kind: 'imperative' }], editReview: null },
    });
    const next = issued(result, 'site');
    const framework = { ...request, compareTo: '2.0.0-rc.1', area: 'templates' };
    expect((await operation.invoke(framework)).structuredContent.value).toMatchObject({
      result: 'answered', value: { projectKey: 'beta', rows: [{ rule: 'let-underscores', status: 'changed' }] },
    });
    expect((await operation.invoke({ ...framework, status: 'unchanged' })).structuredContent.value).toMatchObject({
      value: { projectKey: 'beta', rows: [] },
    });
    expect((await operation.invoke({ ...framework, filePath: 'alpha/unrelated.ts' })).structuredContent.value).toMatchObject({
      selection: 'absent', coverage: 'not-applicable',
    });
    expect(next).toMatchObject({ projectKey: 'beta', compareTo: request.compareTo });
    expect(next).not.toHaveProperty('filePath');
    expect((await operation.invoke(next)).structuredContent.value).toMatchObject({
      value: { projectKey: 'beta', editReview: { status: 'refused', edit: null } },
    });
    await expect(operation.invoke({ ...request, filePath: 'alpha/unrelated.ts' })).rejects.toThrow(/observed dependency/);
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);
