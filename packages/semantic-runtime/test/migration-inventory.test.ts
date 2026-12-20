import path from 'node:path';
import { expect, test, vi } from 'vitest';

import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import * as projections from '../src/api/router-migration-sites.js';
import { migrationSelectorKey, RouterMigrationInventory } from '../src/api/router-migration-inventory.js';
import type { SemanticRouterMigrationRequest, SemanticRouterMigrationRow } from '../src/api/router-migration.js';

const root = path.resolve(import.meta.dirname, 'project');
const file = path.join(root, 'shared.html');
const at = (start: number) => ({ filePath: file, start, end: start + 7 });
const base: SemanticRouterMigrationRow = {
  source: at(1), kind: 'template', operation: 'load', text: 'reports',
  status: 'changed', owner: 'shared', ownerSource: at(42), registration: at(56),
  placement: 'root/shell', placementSource: at(70),
  installedVersion: '2.0.0-rc.2', activeProfile: '2.0.0-rc.2',
  before: null, after: null, legacy: null,
  reason: 'Click changes destination', alternatives: [], manualChecks: ['Verify copied URLs'],
};
const request = { projectKey: 'alpha', target: 'redesign-2595' } as const;
const rows: SemanticRouterMigrationRow[] = [
  base, { ...base, status: 'unchanged', placementSource: at(90) }, { ...base, source: at(10) },
  { ...base, source: at(20), kind: 'imperative', status: 'not-ours' },
  { ...base, source: at(30), kind: 'guard', status: 'unknown' },
  { ...base, source: at(40), kind: 'imperative', status: 'gap' },
];
const build = (candidates = rows, basis = 'first') =>
  new RouterMigrationInventory('alpha', root, 'installed', request.target, basis, candidates);
const ask = (inventory: RouterMigrationInventory, options: Partial<SemanticRouterMigrationRequest> = {}) => {
  const query = { ...request, ...options };
  return inventory.page(query, migrationSelectorKey(query, 'workspace'));
};

test('one authored site can be changed and unchanged in separate placements, without merging repeated text', () => {
  const inventory = build();
  const full = ask(inventory);
  expect(full.value.totals).toEqual({
    rows: 6, sites: 5, changed: 2, unchanged: 1, notOurs: 1, unknown: 1, gap: 1,
    template: 3, imperative: 2, guard: 1,
    sitesByStatus: { changed: 2, unchanged: 1, notOurs: 1, unknown: 1, gap: 1 },
  });
  expect(full.value.rows).toEqual(ask(build([...rows].reverse())).value.rows);
  const [first, second, repeated] = full.value.rows;
  expect(first!.siteId).toBe(second!.siteId);
  expect(first!.siteId).not.toBe(repeated!.siteId);
  expect(first!.placementSource).not.toEqual(second!.placementSource);
  expect(new Set(full.value.rows.map(row => row.id)).size).toBe(6);
  expect(ask(inventory, { rowId: second!.id }).value.rows).toEqual([second]);
  expect(ask(inventory, { siteId: first!.siteId }).value.rows).toEqual([first, second]);
  expect(ask(inventory, { source: { filePath: file, offset: 1 } }).value.rows).toEqual([first, second]);
  expect(ask(inventory, { source: { filePath: file, offset: 8 } }).value.rows).toEqual([]);
  const filtered = ask(inventory, { status: 'changed', kind: 'template', owner: 'shared', page: { size: 1 } });
  expect(filtered.coverage).toBe('open');
  expect(filtered.value.totals).toEqual(full.value.totals);
  expect(filtered.value.selected).toMatchObject({ rows: 2, sites: 2, changed: 2, unknown: 0 });
  expect(filtered.value.pageCounts).toMatchObject({ rows: 1, sites: 1, changed: 1 });
  expect(filtered.page).toMatchObject({ totalRows: 2, returnedRows: 1, exhausted: false });
  expect(filtered.value.manualChecks.length).toBeGreaterThan(0);
});

test('validate both ids before intersecting a point, including noncontiguous source aliases', () => {
  const alias = path.dirname(file) + path.sep + '.' + path.sep + path.basename(file);
  const other = path.join(root, 'second.html');
  const inventory = build([
    base,
    { ...base, status: 'unknown', source: { ...at(1), filePath: alias } },
    { ...base, source: { filePath: file, start: 5, end: 9 } },
    { ...base, source: { ...at(1), filePath: other } },
  ]);
  const point = { filePath: file, offset: 5 };
  const shared = ask(inventory, { source: point });
  expect(shared.value.rows).toHaveLength(3);
  const first = shared.value.rows.find(row => row.status === 'unknown')!;
  const second = shared.value.rows.find(row => row.source.start === 5)!;
  const selection = { rowId: first.id, siteId: second.siteId };
  expect(ask(inventory, selection)).toMatchObject({ result: 'answered', value: { rows: [], selectionProblem: null } });
  expect(ask(inventory, { rowId: 'stale', siteId: 'stale' }).value.selectionProblem).toBe('row-not-found');
  expect(ask(inventory, { ...selection, siteId: 'stale' }).value.selectionProblem).toBe('site-not-found');
  expect(ask(inventory, { rowId: first.id, source: point }).value.rows).toEqual([first]);
  expect(ask(inventory, { rowId: first.id, source: { filePath: other } }).value.rows).toEqual([]);
  expect(ask(inventory, { siteId: first.siteId, source: point }).value.rows).toHaveLength(2);
  expect(ask(inventory, { source: { filePath: alias, offset: 8 } }).value.rows).toEqual([second]);
  const query = { ...request, siteId: second.siteId, source: { filePath: path.join(root, 'unobserved.html') } };
  const key = migrationSelectorKey(query, 'workspace');
  expect(inventory.page(query, key, true).value.rows).toEqual([]);
  expect(() => inventory.page(query, key, false)).toThrow(/observed dependency/);
});

test('points select all and only overlapping placements, including an outer expression', () => {
  const sources = [
    { ...at(0), end: 100 }, at(1), at(4), at(12), at(56), at(97), at(97), at(111),
  ];
  for (const spans of [sources, sources.slice(1)]) {
    const inventory = build(spans.map(source => ({ ...base, source })));
    const full = ask(inventory).value.rows;
    for (const offset of [0, 1, 4, 8, 11, 64, 97, 99, 100, 103, 104, 112, 121]) {
      const expected = full.filter(row => row.source.start <= offset && offset < row.source.end);
      const source = { filePath: file, offset };
      expect(ask(inventory, { source }).value.rows).toEqual(expected);
      expect(sites(inventory, { source }).value.rows.map(row => row.siteId)).toEqual([...new Set(expected.map(row => row.siteId))]);
    }
  }
});

test('wire evidence and site history stay distinct even when placements otherwise repeat', () => {
  const after = { href: null, address: null, destination: null, copied: null, reload: null, summary: 'open', disposition: 'open' };
  const items = [1, 10, 20].map(start => ({
    ...base, source: at(start), after: start === 20 ? { ...after, previousHref: null } : after,
  }));
  const inventory = new RouterMigrationInventory('alpha', root, 'installed', request.target, 'first', items,
    undefined, undefined, new Map(items.map(item => [item, { differences: [], history: ['Check ' + item.source.start] }])));
  const entries = ask(inventory).value.rows;
  expect(entries[0]).not.toHaveProperty('evidence');
  expect(entries[0]!.after).not.toHaveProperty('previousHref');
  expect(entries[2]!.after).toHaveProperty('previousHref', null);
  const bySite = sites(inventory).value.rows;
  for (const [i, site] of bySite.entries()) {
    expect(site.rowId).toBe(entries[i]!.id);
    expect(site.manualChecks).toEqual(['Check ' + site.source.start, 'Verify copied URLs']);
  }
});

test('size zero keeps counts; one-byte steps progress and replay through a fresh ordering with no lost lookahead', () => {
  const inventory = build();
  const first = ask(inventory, { page: { size: 0 } });
  expect(first.value.pageCounts.rows).toBe(0);
  expect(first.value.rows).toEqual([]);
  expect(first.value.manualChecks.length).toBeGreaterThan(0);
  expect(first.page?.totalRows).toBe(6);
  let cursor = first.page!.nextCursor;
  const traversed: string[] = [];
  for (let i = 0; i < 6; i++) {
    expect(cursor).toBeTruthy();
    const step = ask(build([...rows].reverse()), { page: { size: 20, cursor }, pagePolicy: { maxRowsJsonBytes: 1, maxSize: 4 } });
    expect(step.page).toMatchObject({ returnedRows: 1, totalRows: 6, clamped: true, size: 4 });
    expect(step.page!.estimatedRowsJsonBytes).toBe(Buffer.byteLength(JSON.stringify(step.value.rows)));
    traversed.push(step.value.rows[0]!.id);
    cursor = step.page!.nextCursor;
  }
  expect(cursor).toBeNull();
  expect(traversed).toEqual(ask(inventory).value.rows.map(r => r.id));
});

test('invalid, foreign and stale cursors or identifiers cannot authorize site advice', () => {
  const inventory = build();
  const first = ask(inventory, { page: { size: 1 } });
  const page = { cursor: first.page!.nextCursor };
  const newer = build(rows, 'changed declaration, unchanged sites');
  for (const [result, reason] of [
    [ask(newer, { page }), 'stale'],
    [ask(inventory, { page, owner: 'shared' }), 'query-mismatch'],
    [ask(inventory, { page, projectKey: 'other' }), 'query-mismatch'],
    [ask(inventory, { page, status: 'unknown' }), 'query-mismatch'],
    [ask(inventory, { page: { cursor: 'bad' } }), 'malformed'],
    [ask(inventory, { page: { cursor: page.cursor!.replace(/\.1$/, '.77') } }), 'offset-out-of-range'],
  ] as const) {
    expect(result.result).toBe('invalid');
    expect(result.page?.cursorProblem?.kind).toBe(reason);
    expect(result.value).toMatchObject({ rows: [], manualChecks: [] });
  }
  for (const selection of [{ siteId: first.value.rows[0]!.siteId }, { rowId: first.value.rows[0]!.id }]) {
    expect(ask(newer, selection)).toMatchObject({ result: 'invalid', value: { rows: [], manualChecks: [] } });
  }
  expect(ask(newer).result).toBe('answered');
  expect(() => ask(inventory, { target: 'master-af62886741' as never })).toThrow(
    /redesign-2595, redesign-2595-a46dfd2565, freeze-5ca34bb1f0/,
  );
  expect(() => ask(inventory, { page: { cursor: 'x'.repeat(513) } })).toThrow(RangeError);
});

test('bounded fields name omissions and never pass abbreviated values off as exact owner keys, fixes or outcomes', () => {
  const huge = '🚲'.repeat(9000);
  const large = {
    ...base, text: huge, installedVersion: huge, reason: huge, manualChecks: [huge],
    alternatives: [{ value: huge, preserves: 'click', tradeoff: 'URL changes' }],
    after: { address: huge, destination: null, href: null, reload: null, copied: null, disposition: 'open', summary: huge },
  };
  const inventory = build([{ ...large, owner: huge + 'A' }, { ...large, owner: huge + 'B' }]);
  const full = ask(inventory);
  expect(full.coverage).toBe('truncated');
  const first = full.value.rows[0]!;
  expect(first).toMatchObject({ after: null, installedVersion: null, alternatives: [] });
  expect(first).not.toHaveProperty('ownerDigest');
  expect(first.omissions).toEqual(expect.arrayContaining(['owner', 'reason', 'text', 'manualChecks', 'after', 'alternatives', 'installedVersion']));
  expect(first.text.endsWith('…')).toBe(true);
  expect(ask(inventory, { owner: first.owner! }).value.rows).toEqual([]);
  expect(ask(inventory, { owner: huge + 'B' }).value.rows).toHaveLength(1);
  expect(ask(inventory, { rowId: first.id }).value.rows).toEqual([first]);
  expect(ask(build(Array.from({ length: 205 }, () => base)), { page: { size: 10000 } }).page?.returnedRows).toBeLessThanOrEqual(200);
});

test('empty scans and an already active proposal do not claim compatibility', () => {
  expect(ask(build([]))).toMatchObject({ coverage: 'open', value: { totals: { sites: 0 }, manualChecks: expect.any(Array) } });
  const current = new RouterMigrationInventory('alpha', root, 'redesign-2595', request.target, 'current', [base]);
  expect(ask(current).value.manualChecks.join(' ')).toContain('already active');
});

test('a later proposal tip never reuses ids, cursors or revision of the prior target on identical evidence', () => {
  const prior = ask(build(), { page: { size: 1 } });
  const target = LATEST_ROUTER_MIGRATION_TARGET;
  const current = new RouterMigrationInventory('alpha', root, 'installed', target, 'first', rows);
  expect(prior.value.targetRevision).toMatch(/^1f1641b78b/);
  expect(ask(current, { target }).value.targetRevision).toMatch(/^a46dfd2565/);
  expect(ask(current, { target }).value.revision).not.toBe(prior.value.revision);
  expect(ask(current, { target, page: { cursor: prior.page!.nextCursor } }).page?.cursorProblem?.kind).toBe('query-mismatch');
  expect(ask(current, { target, rowId: prior.value.rows[0]!.id }).value.selectionProblem).toBe('row-not-found');
  for (const size of [NaN, Infinity, -1]) expect(() => ask(current, { target, page: { size } })).toThrow(RangeError);
});

const sites = (inventory: RouterMigrationInventory, options: Partial<SemanticRouterMigrationRequest> = {}) => {
  const query = { ...request, ...options };
  return inventory.sitePage(query, 'sites:' + migrationSelectorKey(query, 'workspace'));
};

function pressure(length: number, distinct: number, width: number, distinctFiles = false) {
  return build(Array.from({ length }, (_, i) => ({
    source: distinctFiles
      ? { filePath: path.join(path.parse(file).root, 'dashboard', 'views', 'app' + String(i).padStart(4, '0') + '.html'), start: 3, end: 17 }
      : at(i * 20),
    kind: 'template', operation: 'load', text: 'reports', status: 'unknown',
    owner: 'App', ownerSource: null, registration: null, installedVersion: null, activeProfile: null,
    after: null, legacy: null, reason: 'control', alternatives: [], manualChecks: ['verify'],
    before: { summary: 'x'.repeat(width) + i % distinct, address: null, destination: null, href: null,
      reload: null, copied: null, disposition: 'unknown' },
  })));
}

test('small pages stay bounded when a retained review nearly fills the placement budget', () => {
  const limit = 4 * 1024 * 1024;
  const flat = pressure(880, 880, 4096);
  expect(flat.bytes).toBeLessThanOrEqual(limit);
  expect(pressure(888, 888, 4096, true).bytes).toBeLessThanOrEqual(limit);
  expect(ask(flat, { page: { size: 50 } }).value.rows[49]!.before?.summary).toBe('x'.repeat(4096) + '49');

  const project = vi.spyOn(projections, 'projectMigrationSite');
  try {
    for (const distinct of [600, 644]) {
      const inventory = pressure(2400, distinct, 5150);
      const controller = new AbortController();
      const first = sites(inventory, { status: 'unknown', signal: controller.signal, page: { size: 50 } });
      expect(inventory.retainedView()).toBe(inventory);
      expect(inventory.bytes).toBeLessThanOrEqual(limit);
      controller.abort();
      let cursor = first.page!.nextCursor;
      for (const start of [50, 100]) {
        project.mockClear();
        const next = sites(inventory, { status: 'unknown', page: { size: 50, cursor } });
        expect(project.mock.calls.length).toBeLessThanOrEqual(distinct === 600 ? 0 : 51);
        expect(next.value.rows).toHaveLength(50);
        expect(next.value.rows[0]!.source.start).toBe(start * 20);
        expect(next.value.rows[0]!.counts.rows).toBe(1);
        expect(next.value.pageCounts.unknown).toBe(50);
        const detail = ask(inventory, { siteId: next.value.rows[0]!.siteId });
        expect(detail.value.rows[0]!.id).toBe(next.value.rows[0]!.rowId);
        expect(detail.value.rows[0]!.before?.summary).toBe('x'.repeat(5150) + start);
        cursor = next.page!.nextCursor;
      }
    }
  } finally { project.mockRestore(); }
});

test('construction stops interning once even the detached records cannot be retained', () => {
  const records = new projections.MigrationRecords<{ proof: string }>(2048);
  const proof = 'x'.repeat(512);
  const one = records.record({ id: 1 }, { proof });
  expect(records.record({ id: 2 }, { proof }).body).toBe(one.body);
  for (let id = 3; id <= 10; id++) records.record({ id }, { proof: proof + id });
  expect(records.bytes).toBeGreaterThan(2048);
  const over = records.bytes;
  expect(records.record({ id: 11 }, { proof }).body).not.toBe(one.body);
  expect(records.bytes).toBe(over);
});

test('a site filter must match the same placement without hiding dissent or grouping distinct spellings by value', () => {
  const inventory = build([
    { ...base, owner: 'North', placement: 'App /north' },
    { ...base, owner: 'South', placement: 'App /south', status: 'unchanged' },
    { ...base, owner: 'West', placement: 'App /west', status: 'unknown', reason: 'Unresolved service' },
    { ...base, owner: 'East', placement: 'App /east', status: 'gap' },
    { ...base, owner: 'North', placement: 'App /north', source: at(10) },
  ]);
  const all = sites(inventory);
  expect(all.page).toMatchObject({ returnedRows: 2, totalRows: 2 });
  expect(all.value.rows[0]!.text).toBe(all.value.rows[1]!.text);
  expect(all.value.rows[0]!.siteId).not.toBe(all.value.rows[1]!.siteId);
  const { siteId } = all.value.rows[0]!;
  const selected = sites(inventory, { status: 'changed', owner: 'North', siteId });
  expect(selected.coverage).toBe('open');
  expect(selected.value).toMatchObject({
    revision: ask(inventory).value.revision, inventoryBasisRevision: 'first',
    totals: { sites: 2, rows: 5 }, selected: { sites: 1, rows: 1 }, pageCounts: { sites: 1, changed: 1 },
    rows: [{
      siteId, matching: { rows: 1, changed: 1 }, counts: { rows: 4, changed: 1, unchanged: 1, gap: 1, unknown: 1 },
      owners: expect.arrayContaining(['North', 'South', 'West', 'East']),
    }],
  });
  const detail = ask(inventory, { siteId });
  expect(detail.value.rows).toHaveLength(4);
  expect(selected.value.rows[0]!.counts).toEqual(detail.value.selected);
  expect(detail.value.rows.find(row => row.id === selected.value.rows[0]!.rowId)?.owner).toBe('North');
  const none = sites(inventory, { owner: 'South', status: 'changed' });
  expect(none).toMatchObject({ result: 'answered', value: { selected: { rows: 0, sites: 0 }, rows: [] } });
  expect(sites(inventory, { siteId: 'stale' })).toMatchObject({
    result: 'invalid', value: { selectionProblem: 'site-not-found', rows: [], manualChecks: [] },
  });
});

test('a source with hundreds of placements is paged once with bounded summaries and complete drill-down', () => {
  const large = Array.from({ length: 205 }, (_, i) => ({
    ...base, placementSource: at(i + 100), placement: 'mount ' + i,
    owner: 'Owner ' + i, manualChecks: ['Check ' + i],
  }));
  const inventory = build([...large, { ...base, source: at(10) }]);
  const start = sites(inventory, { page: { size: 0 } });
  expect(start.page).toMatchObject({ totalRows: 2, returnedRows: 0 });
  expect(start.value.selected).toMatchObject({ rows: 206, sites: 2 });
  const next = sites(inventory, { page: { size: 10, cursor: start.page!.nextCursor }, pagePolicy: { maxRowsJsonBytes: 1 } });
  expect(next.page).toMatchObject({ returnedRows: 1, totalRows: 2, exhausted: false });
  expect(next.page?.estimatedRowsJsonBytes).toBe(Buffer.byteLength(JSON.stringify(next.value.rows)));
  const summary = next.value.rows[0]!;
  expect(summary.counts.rows).toBe(205);
  expect(next.coverage).toBe('truncated');
  expect(next.value.manualChecks.join(' ')).toContain('abbreviated');
  expect(summary.omissions).toEqual(expect.arrayContaining(['owners', 'placements', 'manualChecks']));
  expect(summary.omissions).not.toContain('text');
  const first = ask(inventory, { siteId: summary.siteId, page: { size: 200 } });
  const last = ask(inventory, { siteId: summary.siteId, page: { size: 200, cursor: first.page!.nextCursor } });
  expect(new Set([...first.value.rows, ...last.value.rows].map(row => row.id)).size).toBe(205);
  const replay = sites(build([{ ...base, source: at(10) }, ...large.reverse()]), {
    page: { cursor: next.page!.nextCursor, size: 1 },
  });
  expect(replay.page).toMatchObject({ totalRows: 2, returnedRows: 1, exhausted: true });
  expect(replay.value.rows[0]!.source.start).toBe(10);
});

test('placement cursors and site cursors have independent domains and preserve the original target', () => {
  const inventory = build();
  const placement = ask(inventory, { page: { size: 1 } }).page!.nextCursor;
  const site = sites(inventory, { page: { size: 1 } }).page!.nextCursor;
  expect(placement).not.toBe(site);
  for (const result of [
    sites(inventory, { page: { cursor: placement } }),
    ask(inventory, { page: { cursor: site } }),
    sites(inventory, { page: { cursor: site }, status: 'changed' }),
    sites(build(rows, 'new basis'), { page: { cursor: site } }),
    sites(inventory, { page: { cursor: 'garbage' } }),
  ]) {
    expect(result.result).toBe('invalid');
    expect(result.value).toMatchObject({ rows: [], manualChecks: [] });
    expect(result.page?.cursorProblem).toBeDefined();
  }
  expect(() => sites(inventory, { rowId: 'not-a-site-selector' })).toThrow(/placement/);
});

test('unowned operations do not invent an unknown installation; incomplete registrations remain explicit', () => {
  const unknown = { ...base, installedVersion: null, activeProfile: null, status: 'unknown' } as const;
  const inventory = build([
    { ...unknown, registration: null, status: 'gap' },
    { ...unknown, source: at(11), registration: at(88) },
    { ...base, source: at(21) },
    { ...unknown, source: at(21), owner: 'unowned', registration: null, status: 'not-ours' },
  ]);
  const rows = sites(inventory).value.rows;
  const atOffset = (offset: number) => rows.find(row => row.source.start === offset);
  expect(atOffset(1)).toMatchObject({ installedVersions: [], activeProfiles: [] });
  expect(atOffset(11)).toMatchObject({ installedVersions: [null], activeProfiles: [null] });
  expect(atOffset(21)).toMatchObject({ installedVersions: ['2.0.0-rc.2'], activeProfiles: ['2.0.0-rc.2'] });
});
