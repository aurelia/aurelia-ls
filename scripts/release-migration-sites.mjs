// The placement ledger has already been checked against the authored fixture
// and Chromium. Reconstruct the expected site membership from that ledger,
// *not* from the site's own counts, representative row or ordering.
import assert from 'node:assert/strict';
import path from 'node:path';

function counts(rows) {
  const grouped = Map.groupBy(rows, row => row.siteId);
  const result = { rows: rows.length, sites: grouped.size, sitesByStatus: {} };
  for (const status of ['changed', 'unchanged', 'unknown', 'not-ours', 'gap']) {
    const field = status === 'not-ours' ? 'notOurs' : status;
    const selected = rows.filter(row => row.status === status);
    result[field] = selected.length;
    result.sitesByStatus[field] = new Set(selected.map(row => row.siteId)).size;
  }
  for (const kind of ['template', 'imperative', 'guard']) {
    result[kind] = rows.filter(row => row.kind === kind).length;
  }
  return result;
}

export function compareSites(runtime, report) {
  const { projectKey, target, revision, rows } = report;
  const scope = { projectKey, target };
  const members = Map.groupBy(rows, row => row.siteId);
  const totals = counts(rows);
  const checks = [];
  let firstCursor;
  function collect(filter, selected, size) {
    const expected = Map.groupBy(selected, row => row.siteId);
    const seen = new Map(), cursors = new Set();
    let cursor = null;
    do {
      const { page, value } = runtime.routerMigrationSites({
        ...scope, ...filter, page: { size, cursor },
        pagePolicy: { maxSize: 50, maxRowsJsonBytes: 128 * 1024 },
      });
      assert.equal(page.cursorProblem ?? null, null);
      assert.equal(value.selectionProblem, null);
      assert.equal(value.revision, revision);
      assert.equal(value.targetRevision, report.targetRevision);
      assert.deepEqual(value.totals, totals);
      assert.deepEqual(value.selected, counts(selected));
      assert.ok(value.inventoryBasisRevision);
      assert.equal(page.totalRows, expected.size);
      assert.equal(page.returnedRows, value.rows.length);
      assert.ok(value.rows.length <= size);
      const matches = [];
      for (const site of value.rows) {
        const all = members.get(site.siteId), matching = expected.get(site.siteId);
        assert.ok(matching && !seen.has(site.siteId), 'Missing, unexpected or repeated site: ' + site.text);
        seen.set(site.siteId, site);
        matches.push(...matching);
        assert.equal(site.rowId, matching[0].id);
        assert.deepEqual(site.counts, counts(all));
        assert.deepEqual(site.matching, counts(matching));
        for (const field of ['kind', 'operation', 'text', 'source']) {
          assert.deepEqual(site[field], all[0][field]);
        }
        assert.ok(site.summary);
      }
      assert.deepEqual(value.pageCounts, counts(matches));
      assert.equal(page.exhausted, page.nextCursor == null);
      cursor = page.nextCursor;
      assert.ok(!cursors.has(cursor));
      cursors.add(cursor);
      if (!firstCursor) firstCursor = cursor;
    } while (cursor);
    assert.equal(seen.size, expected.size);
    checks.push({ filter, size, pages: cursors.size, sites: seen.size, matching: selected.length,
      placements: [...seen.values()].reduce((sum, site) => sum + site.counts.rows, 0) });
    return [...seen.values()];
  }

  const sites = collect({}, rows, 50);
  assert.deepEqual(collect({}, rows, 13), sites);
  for (const status of ['unchanged', 'unknown', 'gap', 'not-ours']) {
    collect({ status }, rows.filter(row => row.status === status), 25);
  }
  const changed = collect({ status: 'changed' }, rows.filter(r => r.status === 'changed'), 25);
  assert.deepEqual([changed.length, checks.at(-1).matching, checks.at(-1).placements], [34, 41, 46]);
  // Leaf.sibling straddles the old 25-placement page boundary. Both mounts
  // must be present even when the changed-only list matches just North.
  const calls = rows.filter(row => row.kind === 'imperative');
  assert.equal(calls[24].siteId, calls[25].siteId);
  assert.deepEqual(calls.slice(24, 26).map(r => r.status), ['changed', 'unchanged']);
  const imperative = collect({ kind: 'imperative' }, calls, 25);
  const siteId = calls[24].siteId;
  assert.equal(imperative.find(site => site.siteId === siteId).matching.rows, 2);
  const shared = changed.find(site => site.siteId === siteId);
  assert.equal(shared.matching.rows, 1);
  assert.equal(shared.counts.unchanged, 1);
  const detail = runtime.routerMigration({ ...scope, siteId }).value;
  assert.deepEqual(detail.rows, members.get(siteId));
  assert.deepEqual(detail.rows.map(r => r.placement), ['App /north/new', 'App /south/new']);

  const app = path.join(report.projectRoot, 'src/app.html');
  const links = collect({ source: { filePath: app } }, rows.filter(r => r.source.filePath === app), 7);
  const copies = links.filter(site => site.text === 'load="reports"');
  assert.equal(new Set(copies.map(site => site.siteId)).size, 2);
  assert.equal(new Set(copies.map(site => site.source.start)).size, 2);
  for (const link of copies) {
    assert.ok(link.differences.includes('destination'));
    // The old copy goes to Report on #2595 and Archive with compatibility;
    // the old written URL continues to open Archive on both.
    const oldLink = link.manualChecks.find(line => line.includes('/reports') && line.includes('LegacyUrlSyntax'));
    const oldAddress = link.manualChecks.find(line => line.includes('/archive') && line.includes('LegacyUrlSyntax'));
    assert.match(oldLink, /#2595.*\bReport\b.*LegacyUrlSyntax.*\bArchive\b/u);
    assert.match(oldAddress, /#2595.*\bArchive\b.*LegacyUrlSyntax.*\bArchive\b/u);
  }
  const explicit = links.find(site => site.text === 'load="route: reports"');
  assert.ok(explicit.differences.includes('href') && !explicit.differences.includes('destination'));

  const flatCursor = runtime.routerMigration({ ...scope, page: { size: 50 } }).page.nextCursor;
  assert.ok(flatCursor && firstCursor);
  assert.ok(runtime.routerMigrationSites({ ...scope, page: { size: 50, cursor: flatCursor } }).page.cursorProblem);
  assert.ok(runtime.routerMigration({ ...scope, page: { size: 50, cursor: firstCursor } }).page.cursorProblem);
  console.log(sites.length, 'source sites;', changed.length, 'changed sites include 5 hidden unchanged placements');
  return { checks, rows: sites };
}
