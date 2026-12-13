import path from 'node:path';
import { expect, test } from 'vitest';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { routerTask } from '../src/tasks/router.js';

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
    const site = await ask({ siteId });
    expect(site.answer.value).toMatchObject({
      selected: { rows: 2, sites: 1 }, sites: [{ siteId, neighbors: [], placements: expect.arrayContaining([
        expect.objectContaining({ status: 'changed' }), expect.objectContaining({ status: 'unchanged' }),
      ]) }],
    });
    const rowId = first.text.match(/rowId=(\S+)/u)![1]!;
    const row = await ask({ rowId });
    expect(row.answer.value).toMatchObject({ sites: [{ placements: [{
      id: rowId, before: { destination: { component: 'Archive' } },
      after: { copied: { component: 'Report' } }, legacy: { reload: { component: 'Archive' } },
    }] }] });
    expect(row.text).toContain('app.ts@');
    expect(row.text).toContain('LegacyUrlSyntax');
    app.save('app.ts', script.replace("id:'reports'", "id:'records'"));
    for (const selector of [{ rowId }, { siteId }, next.arguments]) {
      const stale = await ask(selector);
      expect(stale.answer).toMatchObject({ result: 'invalid', value: { sites: [], nextCall: null } });
      expect(stale.text).not.toMatch(/rowId=|Next call:|Archive/);
    }
    const recheck = await ask({ ...byStatus, offset: 5 });
    expect(recheck.answer.value).toMatchObject({ selected: { rows: 0 }, sites: [] });
    expect(recheck.text).toContain('does not verify compatibility');
  } finally {
    await sessions.disposeAll();
    app.dispose();
  }
}, 90_000);
