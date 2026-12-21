import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidateProfile, candidateRevision, freezeProfile, freezeRevision } from '../release-versions-targets.mjs';
import { sha } from './install.mjs';
import { text } from './lsp.mjs';

export const historicalProfile = 'redesign-2595-a46dfd2565';
const targets = new Map([
  [historicalProfile, 'a46dfd25650105672933a1769d71f0c33fce3a5c'],
  [freezeProfile, freezeRevision],
  [candidateProfile, candidateRevision],
]);

// Don't ask the product being checked to decide which target it meant.
export function reviewTarget(profile) {
  const revision = targets.get(profile);
  assert.ok(revision, 'Unknown review profile: ' + profile);
  return { profile, revision };
}
const name = 'aurelia_project_configurations';
const method = 'aurelia/routerMigration';

export function offset(source, { line, character }) {
  const lines = source.split('\n');
  assert.ok(line >= 0 && line < lines.length);
  assert.ok(character >= 0 && character <= lines[line].replace(/\r$/, '').length);
  return lines.slice(0, line).reduce((n, value) => n + value.length + 1, 0) + character;
}

function comparable(row, app, lsp) {
  function location(source) {
    if (!source) return null;
    const file = lsp ? fileURLToPath(source.uri) : source.filePath;
    const relative = path.relative(app, file).split(path.sep).join('/');
    assert.ok(relative.startsWith('src/'), 'Foreign source: ' + file);
    const contents = text(file);
    const start = lsp ? offset(contents, source.range.start) : source.start;
    const end = lsp ? offset(contents, source.range.end) : source.end;
    if (lsp) {
      assert.equal(source.contentRevision, 'sha256:' + sha(file));
      assert.equal(source.documentVersion, lsp.params(file).documentVersion ?? null);
    }
    assert.ok(start >= 0 && start < end && end <= contents.length);
    return { relative, start, end, token: contents.slice(start, end) };
  }
  // IDs are per session. Compare the actual authored spans and their meaning.
  const { id, siteId, ...result } = row;
  assert.ok(id && siteId && row.source);
  for (const field of ['source', 'ownerSource', 'registration', 'placementSource']) result[field] = location(row[field]);
  for (const phase of ['before', 'after', 'legacy']) {
    if (!row[phase]) continue;
    const effect = result[phase] = { ...row[phase] };
    for (const key of ['destination', 'reload', 'copied', 'saved', 'previousHref', 'previousAddress']) {
      const destination = effect[key];
      if (destination) effect[key] = { ...destination, declaration: location(destination.declaration) };
    }
  }
  return result;
}

async function collect(initial, request, revision) {
  const rows = [], pages = [];
  let input = initial;
  let first;
  do {
    const { report, page, next } = await request(input);
    first ??= report;
    assert.equal(report.revision, first.revision);
    assert.equal(report.targetRevision, revision);
    assert.deepEqual(report.totals, first.totals);
    assert.equal(page.cursorProblem ?? null, null);
    assert.equal(page.returnedRows, report.rows.length);
    assert.ok(!pages.includes(page.cursor));
    rows.push(...report.rows);
    pages.push(page.cursor);
    input = next;
  } while (input);
  assert.equal(rows.length, first.totals.rows);
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.equal(new Set(rows.map(row => row.siteId)).size, first.totals.sites);
  return { first, rows, pages: pages.length };
}

export async function review({ lsp, mcp, root, app, projectKey, profile }, changed) {
  const { profile: target, revision } = reviewTarget(profile);
  const document = lsp.params(path.join(app, 'src/app.html'));
  const initial = { ...document, target, page: { size: 2 } };
  const editor = await collect(initial, async input => {
    const report = await lsp.ask(method, input);
    assert.equal(report.status, 'review');
    assert.equal(report.projectKey, projectKey);
    assert.equal(fileURLToPath(report.projectRootUri), app);
    const page = report.page;
    return { report, page, next: page.nextCursor &&
      { ...initial, reviewKey: report.reviewKey, page: { size: 2, cursor: page.nextCursor } } };
  }, revision);
  const args = { workspaceRoot: root, projectKey, view: 'router-migration', compareTo: target, page: { size: 3 } };
  const agent = await collect(args, async input => {
    const answer = await mcp.answer(name, input);
    assert.equal(answer.result, 'answered');
    const { value: report, page } = answer;
    assert.equal(report.projectKey, projectKey);
    assert.equal(report.projectRoot, app);
    if (page.nextCursor) {
      assert.equal(report.nextCall.name, name);
      assert.equal(report.nextCall.arguments.compareTo, target);
      assert.equal(report.nextCall.arguments.workspaceRoot, root);
      assert.equal(report.nextCall.arguments.projectKey, projectKey);
      assert.equal(report.nextCall.arguments.page.cursor, page.nextCursor);
    }
    return { report, page, next: page.nextCursor && report.nextCall.arguments };
  }, revision);
  const rows = editor.rows.map(row => comparable(row, app, lsp));
  assert.deepEqual(agent.rows.map(row => comparable(row, app)), rows);
  const totals = editor.first.totals;
  assert.deepEqual(agent.first.totals, totals);
  assert.deepEqual([totals.sites, totals.rows, totals.changed], [6, 8, changed]);
  const shared = rows.filter(row => row.source.relative === 'src/desk.html');
  const effect = row => [row.placement, row.status, row.before.destination.component, row.after.destination.component];
  assert.deepEqual(shared.map(effect).sort(), [
    ['App /north', 'changed', 'NorthArchive', 'NorthLive'],
    ['App /south', 'unchanged', 'SouthLive', 'SouthLive'],
  ]);
  assert.deepEqual(rows.filter(row => row.kind === 'imperative').map(effect).sort(),
    ['App /north', 'App /south'].map(mount => [mount, changed === 4 ? 'changed' : 'unchanged',
      changed === 4 ? 'Archive' : 'Report', 'Report']));
  assert.ok(shared.every(row => row.alternatives.length === 0));
  const first = editor.first;
  const anchor = editor.rows.find(row => row.text === 'load="reports"' && row.owner === 'App');
  assert.ok(anchor);
  assert.deepEqual([anchor.before.href, anchor.before.address, anchor.before.destination.component,
    anchor.after.destination.component], ['/reports', changed === 4 ? '/archive' : '/reports',
    changed === 4 ? 'Archive' : 'Report', 'Report']);
  const grouped = await lsp.ask('aurelia/routerMigrationSites', { ...document, target, page: { size: 10 } });
  assert.equal(grouped.reviewKey, first.reviewKey);
  assert.deepEqual(new Set(grouped.rows.map(r => r.siteId)), new Set(editor.rows.map(r => r.siteId)));
  assert.equal(grouped.rows.length, totals.sites);
  assert.equal(grouped.rows.reduce((n, r) => n + r.counts.rows, 0), totals.rows);
  const selection = { ...document, target, revision: first.revision, reviewKey: first.reviewKey, siteId: anchor.siteId };
  const matched = agent.rows.find(row => row.text === anchor.text && row.owner === anchor.owner);
  return {
    rows, totals, targetRevision: first.targetRevision, pages: { lsp: editor.pages, mcp: agent.pages },
    selection, resume: agent.first.nextCall.arguments, agentSite: matched.siteId,
  };
}

export async function plan({ lsp, tasks, root, projectKey, profile }, { selection }) {
  const { profile: target, revision } = reviewTarget(profile);
  assert.equal(selection.target, target);
  const proposed = await lsp.ask('aurelia/routerMigrationEdit', selection);
  assert.equal(proposed.status, 'proposed');
  assert.ok(proposed.planKey);
  assert.equal(proposed.workspaceEdit.documentChanges.length, 1);
  assert.equal(proposed.workspaceEdit.changes, undefined);
  const [change] = proposed.workspaceEdit.documentChanges;
  assert.equal(change.textDocument.uri, selection.uri);
  assert.equal(change.textDocument.version, selection.documentVersion);
  assert.equal(change.edits.length, 1);
  const source = text(fileURLToPath(selection.uri));
  const { range, newText } = change.edits[0];
  assert.deepEqual(range, proposed.source.range);
  assert.equal(offset(source, range.start), source.indexOf('load="reports"'));
  assert.equal(source.slice(offset(source, range.start), offset(source, range.end)), 'load="reports"');
  assert.equal(proposed.oldText, 'load="reports"');
  assert.equal(newText, 'load="route: reports"');
  assert.equal(newText, proposed.newText);
  assert.equal(proposed.placements[0].editedAfter.destination.component, 'Archive');
  const replay = { ...selection, planKey: proposed.planKey };
  assert.deepEqual(await lsp.ask('aurelia/routerMigrationEdit', replay), proposed);

  // Follow the public task's own selectors, never the editor or expert IDs.
  const scope = { workspaceRoot: root, projectKey };
  const framework = await tasks.task('aurelia_framework', scope);
  const pin = framework.value.targets.find(row => row.profile === target);
  assert.ok(pin, 'The default menu did not offer the reviewed target');
  const tool = 'aurelia_migration';
  const filePath = path.relative(root, fileURLToPath(selection.uri)).split(path.sep).join('/');
  let args = { ...scope, compareTo: pin.profile };
  if (target !== historicalProfile) {
    // A full comparison opens the rule review, not the navigation inventory.
    const { value } = await tasks.task(tool, { ...args, page: { size: 0 } });
    assert.equal(value.target.revision, revision);
    assert.deepEqual(value.navigationCall, { name: tool, arguments: { ...args, view: 'navigation' } });
    args = value.navigationCall.arguments;
  }
  const located = await tasks.task(tool, { ...args, filePath, offset: offset(source, range.start) });
  assert.equal(located.value.targetRevision, revision);
  const site = located.value.siteCall;
  assert.equal(site.name, tool);
  assert.equal(site.arguments.projectKey, projectKey);
  assert.equal(site.arguments.workspaceRoot, root);
  assert.equal(site.arguments.compareTo, target);
  if (target !== historicalProfile) assert.equal(site.arguments.view, 'navigation');
  assert.equal(site.arguments.siteId, located.value.sites[0].siteId);
  const { value: decision, text: message } = await tasks.task(site.name, site.arguments);
  assert.equal(decision.editReview.status, proposed.status);
  const edit = decision.editReview.edit;
  assert.equal(edit.oldText, proposed.oldText);
  assert.equal(edit.newText, newText);
  assert.equal(edit.source.filePath, fileURLToPath(selection.uri));
  assert.equal(edit.source.start, offset(source, range.start));
  assert.equal(edit.source.end, offset(source, range.end));
  assert.ok(message.includes(JSON.stringify(edit.oldText)) && message.includes(JSON.stringify(edit.newText)));
  assert.ok(decision.editReview.tradeoffs.length && decision.editReview.tradeoffs.every(note => message.includes(note)));
  assert.deepEqual(decision.proofCall, { name: tool, arguments: { ...site.arguments, detail: 'full' } });
  const proof = await tasks.task(tool, decision.proofCall.arguments);
  const [placement] = proof.value.editReview.placements;
  assert.equal(placement.editedAfter.destination.component, 'Archive');
  assert.equal(placement.editedAfter.previousHref.component, 'Report');
  assert.equal(placement.editedAfter.previousAddress.component, 'Archive');
  return { replay, edit: change.edits[0], oldText: proposed.oldText, taskSite: site };
}

async function invalid(mcp, args) {
  const answer = await mcp.answer(name, args);
  assert.equal(answer.result, 'invalid');
  assert.deepEqual(answer.value.rows, []);
  assert.equal(answer.value.nextCall ?? null, null);
  return answer.page.cursorProblem?.kind ?? answer.value.selectionProblem;
}

export async function cross({ mcp }, { resume }) {
  const results = [];
  for (const change of [{ projectKey: 'review-alpha' }, { compareTo: 'redesign-2595' }, { page: { cursor: 'garbage' } }]) {
    results.push(await invalid(mcp, { ...resume, ...change }));
  }
  assert.deepEqual(results, ['query-mismatch', 'query-mismatch', 'malformed']);
  return results;
}

export async function stale({ lsp, mcp, tasks }, previous, { replay, taskSite }) {
  const response = await lsp.ask(method, previous.selection);
  assert.equal(response.status, 'stale');
  const proposed = await lsp.ask('aurelia/routerMigrationEdit', replay);
  assert.deepEqual(proposed, { status: 'stale' });
  const cursor = await invalid(mcp, previous.resume);
  assert.equal(cursor, 'stale');
  const site = await invalid(mcp, { ...previous.resume, page: { size: 3 }, siteId: previous.agentSite });
  assert.equal(site, 'site-not-found');
  const expired = await tasks.answer(taskSite.name, taskSite.arguments);
  assert.equal(expired.result, 'invalid');
  assert.equal(expired.value.editReview, null);
  assert.equal(expired.value.proofCall, null);
  return { editor: response.status, edit: proposed.status, cursor, site, taskSite: expired.result };
}
