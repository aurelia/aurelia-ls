import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';
import { routerTask } from '../src/tasks/router.js';
import { readRouterMigration } from '../src/router-migration.js';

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
    expect(summary.text).toContain('Page: 0 placements / 0 sites');
    expect(summary.answer.value).toMatchObject({
      sites: [], selected: { rows: 2, sites: 2 },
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
    const next = JSON.parse(first.text.match(/^Next call: (.+)$/m)![1]!);
    expect(next).toMatchObject({
      name: 'aurelia_router_migration', arguments: { workspaceRoot, projectKey, compareTo, ...byStatus },
    });
    expect(first.answer.value).toMatchObject({ nextCall: next });
    const second = await ask(next.arguments);
    expect(second.text).not.toContain('Next call:');
    const siteId = first.text.match(/siteId=(\S+)/u)![1]!;
    expect(second.text).not.toContain(siteId);
    const call = JSON.parse(first.text.match(/^Site call: (.+)$/m)![1]!);
    expect(call).toEqual({
      name: 'aurelia_router_migration', arguments: { workspaceRoot, projectKey, compareTo, siteId, page: { size: 8 } },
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
    const extra = Array.from({ length: 3 }, (_, i) => `
@route({routes:[{id:'reports',path:'archive',component:Archive},{id:'other',path:'reports',component:Report}]})
@customElement({name:'other-${i}-app',template}) export class Other${i} {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Other${i}}).start();`).join('');
    app.save('app.ts', script + extra);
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
  const task = aureliaTaskOperations(sessions).find(t => t.name === 'aurelia_router_migration')!;
  try {
    const script = declarations + `
@route({routes:[{id:'reports',path:'archive',component:Archive},{id:'other',path:'reports',component:Report}]})
@customElement({name:'second-app',template}) export class Second {}
new Aurelia().register(StandardConfiguration,RouterConfiguration).app({host:document.body, component:Second}).start();`;
    app.save('app.ts', script);
    app.save('app.html', '<a load="reports">x</a><au-viewport></au-viewport>');
    const input = { workspaceRoot, compareTo, status: 'changed', page: { size: 1 } };
    const first = await task.invoke(input);
    const call = (first.structuredContent.value as { value: { siteCall: { arguments: object } } }).value.siteCall;
    const site = await task.invoke(call.arguments);
    const review = {
      status: 'proposed', edit: { oldText: 'load="reports"', newText: 'load="route: reports"' },
      tradeoffs: expect.arrayContaining([expect.stringContaining('rendered href changes')]),
    };
    const requests = { ...call.arguments, detail: 'full' };
    const placements = ['App', 'Second'].map(owner => expect.objectContaining({
      owner, editedAfter: expect.objectContaining({
        href: '/archive', address: '/archive', destination: expect.objectContaining({ component: 'Archive' }),
        previousHref: expect.objectContaining({ component: 'Report' }),
        previousAddress: expect.objectContaining({ component: 'Archive' }),
      }),
    }));
    expect(site.structuredContent.value).toMatchObject({ value: {
      editReview: { ...review, placements: expect.arrayContaining(placements) },
      proofCall: { name: task.name, arguments: requests }, sites: [{ totalPlacements: 2 }],
    } });
    expect(site.content).toContainEqual({ type: 'text', text: expect.stringContaining('Proof call: ') });
    const proof = await task.invoke(requests);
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
    expect((await task.invoke(requests)).structuredContent.value).toMatchObject({
      result: 'invalid', value: { editReview: null, proofCall: null },
    });
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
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
@customElement({ name: 'demo-page', template: 'Demo' })
export class Page { jump(r: IRouter) { return r.load('reports'); } }`);
    app.save('beta/app.html', '<au-viewport></au-viewport>');
    app.save('beta/app.ts', "import { Page } from '../alpha/page';\n"
      + declarations.replace('routes:[', "routes:[{path:'shop',component:Page},"));
    const operation = aureliaTaskOperations(sessions).find(tool => tool.name === 'aurelia_router_migration')!;
    const request = {
      workspaceRoot: app.root, projectKey: 'beta', compareTo: 'redesign-2595-a46dfd2565', filePath: 'alpha/page.ts',
    };
    const result = await operation.invoke(request);
    expect(result.structuredContent.value).toMatchObject({
      result: 'answered', value: { projectKey: 'beta', sites: [{ kind: 'imperative' }], editReview: null },
    });
    const next = (result.structuredContent.value as { value: { siteCall: { arguments: unknown } } }).value.siteCall;
    expect((await operation.invoke(next.arguments)).structuredContent.value).toMatchObject({
      value: { projectKey: 'beta', editReview: { status: 'refused', edit: null } },
    });
    await expect(operation.invoke({ ...request, filePath: 'alpha/unrelated.ts' })).rejects.toThrow(/observed dependency/);
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);
