import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

function setup() {
  const app = routerReviewApp();
  const sessions = new SemanticRuntimeSessionRegistry();
  const menu = aureliaTaskOperations(sessions);
  const scope = { workspaceRoot: app.root };
  const ask = async <T>(name: string, args: object) => {
    const task = menu.find(t => t.name === name)!;
    const result = await task.invoke({ ...scope, ...args });
    const text = result.content.filter(row => row.type === 'text').map(row => row.text).join('\n');
    return { text, ...result.structuredContent.value as SemanticRuntimeAnswer<T> };
  };
  return {
    ...app, ask,
    async close() { await sessions.disposeAll(); app.dispose(); },
  };
}

interface Check {
  readonly baselineId?: string;
  readonly compareCall: { arguments: object };
  readonly totals: { added: number };
  readonly count: number;
  readonly templateScope: { representation: string };
}

test('compare saved diagnostics across all pages, without certifying lost template coverage or pairing moved reports as fixes', async () => {
  const app = setup();
  const check = (args: object) => app.ask<Check>('aurelia_check', args);
  try {
    const filePath = 'app.html';
    const html = '<p>${absent}</p>\n'.repeat(12);
    app.save(filePath, html);
    const summary = await check({ filePath, view: 'summary' });
    expect(summary.value).toMatchObject({
      templateScope: { request: 'template-file', representation: 'represented' },
      totalDiagnosticRows: expect.any(Number), groups: expect.arrayContaining([expect.objectContaining({ count: 12 })]),
    });
    const first = await check({ filePath, view: 'baseline' });
    expect(first.value.count, first.text).toBeGreaterThan(8);
    expect(first.value).not.toHaveProperty('rows');
    const since = first.value.baselineId!;
    const after = first.value.compareCall.arguments;
    expect(after).toMatchObject({ since });
    expect((await check({ since })).value).toMatchObject({ comparison: 'unavailable' });

    app.save(filePath, html + '<div>${lost} ${other}</div>');
    const added = await check({ ...after, page: { size: 1 } });
    expect(added.value).toMatchObject({
      comparison: 'reported', totals: { unchanged: first.value.count, absent: 0, relocated: 0 },
      rows: [{ kind: 'added', finding: { source: { path: filePath } } }],
      nextCall: { name: 'aurelia_check', arguments: { since } },
    });
    expect(added.value.totals.added).toBeGreaterThanOrEqual(2);
    const cursor = { size: 1, cursor: added.page!.nextCursor! };
    expect((await check({ ...after, page: cursor })).page?.returnedRows).toBe(1);

    app.save(filePath, '<!-- 🌱 -->' + html);
    expect((await check({ ...after, page: cursor })).result).toBe('invalid');
    const moved = await check(after);
    expect(moved.value, moved.text).toMatchObject({ totals: { added: 0, absent: 0, relocated: first.value.count } });
    expect(moved.text).toContain('Duplicate reports');
    app.save(filePath, '<p>OK</p>');
    const noLonger = await check(after);
    expect(noLonger.value).toMatchObject({ totals: { added: 0, absent: first.value.count } });
    expect(noLonger.text).toContain('not proof');
    app.save('app.ts', declarations.replace("import template from './app.html';", "const template = '<main>OK</main>';"));
    const loose = await check({ filePath });
    expect(loose.value).toMatchObject({ rows: [], templateScope: { representation: 'unrepresented' } });
    expect(loose.text).toContain('no compiled template resource');
    expect((await check(after)).value).toMatchObject({ comparison: 'unavailable' });
    expect((await check({ filePath, view: 'baseline' })).value).not.toHaveProperty('baselineId');
  } finally { await app.close(); }
}, 90_000);

test('one migration task distinguishes release rule sites from router proposals and rejects stale or mixed selectors', async () => {
  const app = setup();
  const migration = (args: object) => app.ask<{ rows: { id: string }[] }>('aurelia_migration', args);
  const compareTo = '2.0.0-rc.1';
  const router = 'redesign-2595-a46dfd2565';
  try {
    const html = '<let review_name.bind="x" next_id.bind="y"></let>';
    app.save('app.html', html);
    const active = await app.ask('aurelia_framework', { page: { size: 0 } });
    expect(active.text).toContain('aurelia_migration');
    expect(active.text).toContain(router);
    const filter = { compareTo, status: 'changed', area: 'templates', filePath: 'app.html' };
    const exact = await migration({ ...filter, page: { size: 1 } });
    expect(exact.value, exact.text).toMatchObject({
      scope: 'framework', target: { profile: compareTo },
      rows: [{ rule: 'let-underscores', status: 'changed', before: expect.stringContaining('review_name'),
        after: expect.stringContaining('reviewName') }],
      nextCall: { name: 'aurelia_migration', arguments: { area: 'templates' } },
    });
    expect(exact.page?.totalRows).toBe(2);
    const rowId = exact.value.rows[0]!.id;
    const more = { ...filter, page: { cursor: exact.page!.nextCursor! } };
    expect((await migration(more)).text).toContain('nextId');
    expect((await migration({ ...more, area: 'expressions' })).result).toBe('invalid');
    expect((await migration({ compareTo, rowId })).value.rows).toEqual(exact.value.rows);
    expect((await migration({ compareTo: '2.0.0-rc.2', rowId })).result).toBe('invalid');
    await expect(migration({ compareTo, siteId: rowId })).rejects.toThrow(/router-only/);
    await expect(migration({ compareTo: router, area: 'expressions' })).rejects.toThrow(/routing only/);
    expect((await migration({ compareTo: router })).value).toMatchObject({ area: 'routing', sites: expect.any(Array) });
    app.save('app.html', '<!-- save -->' + html);
    expect((await migration({ compareTo, rowId })).result).toBe('invalid');
    expect((await migration(more)).result).toBe('invalid');
  } finally { await app.close(); }
}, 90_000);
