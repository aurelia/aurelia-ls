// Compare the public, paged inventory with a *completed* Chromium run. No app JS
// is evaluated here. The test indexes this fixture, not arbitrary applications.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  ManagedSemanticWorkspaceSession, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
} from '../packages/semantic-runtime/out/index.js';
import { verifyMigration } from './release-migration-check.mjs';
import { compareEdits } from './release-migration-edits.mjs';
import { compareSites } from './release-migration-sites.mjs';

const base = path.resolve(process.argv[2] ?? '');
const read = file => JSON.parse(readFileSync(path.join(base, file), 'utf8'));
const { apps } = read('migration.json');
const evidence = read('browser.json');
const examples = read('examples.json');
assert.ok(examples.verified, 'Finish the native examples first');
const { runs } = evidence;
assert.ok(evidence.verified, 'Finish the native run with --browser first');
verifyMigration(evidence);
const targets = { redesign: 'redesign-2595', corrected: 'redesign-2595-a46dfd2565' };
const labels = Object.keys(targets).filter(label => runs[label]);
assert.ok(labels.length > 0, 'Provide at least one pinned proposal installation');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function validateInputs() {
  for (const [label, { proof }] of Object.entries(runs)) {
    const app = apps[label];
    for (const [file, digest] of Object.entries(proof.inputs)) {
      assert.equal(hash(readFileSync(path.join(app.root, file))), digest, label + ': ' + file);
    }
    for (const [id, digest] of Object.entries(proof.closure)) {
      assert.equal(hash(readFileSync(path.join(app.workspace, id, 'dist/esm/index.mjs'))), digest, label + ': ' + id);
    }
  }
}

// Independently identify each call by the actual method exercised in Chromium.
// One return per command in this fixture. Argument ranges include string quotes.
function manifest(root) {
  const sites = new Map();
  function add(file, start, end, owner, operation, kind, key) {
    const id = [file, start, end].join(':');
    assert.ok(!sites.has(id));
    sites.set(id, { file, start, end, owner, operation, kind, key });
  }
  for (const file of ['app.ts', 'branches.ts', 'calls.js']) {
    const source = ts.createSourceFile(file, readFileSync(path.join(root, 'src', file), 'utf8'), ts.ScriptTarget.Latest);
    for (const type of source.statements.filter(ts.isClassDeclaration)) {
      for (const member of type.members.filter(ts.isMethodDeclaration)) {
        const statement = member.body.statements.at(-1);
        if (!ts.isReturnStatement(statement)) continue;
        const expr = statement.expression;
        const method = member.name.text;
        if (method === 'canLoad' && ts.isStringLiteral(expr)) {
          add(file, expr.getStart(source), expr.end, type.name.text, method, 'guard', 'guard');
        } else if (ts.isCallExpression(expr)) {
          const arg = expr.arguments[0];
          add(file, arg.getStart(source), arg.end, type.name.text, expr.expression.name.text, 'imperative', method);
        }
      }
    }
  }
  const markup = {
    'app.html': ['bare', 'copy', 'explicit', 'stable', 'address', 'alias', 'item', 'pending', 'outside'].map(key => ['App', key]),
    'leaf.html': ['child', 'parent', 'from-root', 'by-name', 'leaf-href'].map(key => ['Leaf', key]),
    'branches.ts': [['Local', 'button'], ['North', 'local'], ['South', 'local']],
  };
  for (const [file, expected] of Object.entries(markup)) {
    const text = readFileSync(path.join(root, 'src', file), 'utf8');
    const attributes = [...text.matchAll(/\b(load|href)(?:\.bind)?="[^"]*"/gu)];
    assert.equal(attributes.length, expected.length, file);
    attributes.forEach((match, i) => {
      const [owner, key] = expected[i];
      add(file, match.index, match.index + match[0].length, owner, match[1], 'template', key);
    });
  }
  assert.equal(sites.size, 65);
  return sites;
}

function inventory(runtime, projectKey, target) {
  const rows = [], cursors = new Set();
  let first, cursor;
  do {
    const answer = runtime.routerMigration({ projectKey, target, page: { size: 13, cursor } });
    const { page, value } = answer;
    assert.equal(page.cursorProblem ?? null, null);
    assert.equal(value.selectionProblem, null);
    first ??= value;
    assert.equal(value.revision, first.revision);
    assert.deepEqual(value.totals, first.totals);
    assert.deepEqual(value.selected, first.totals);
    assert.equal(value.pageCounts.rows, value.rows.length);
    rows.push(...value.rows);
    cursor = page.nextCursor;
    assert.ok(!cursors.has(cursor));
    cursors.add(cursor);
  } while (cursor);
  assert.equal(new Set(rows.map(row => row.id)).size, first.totals.rows);
  assert.equal(new Set(rows.map(row => row.siteId)).size, first.totals.sites);
  assert.equal(first.totals.rows, rows.length);
  for (const status of ['changed', 'unchanged', 'unknown', 'gap', 'not-ours']) {
    const group = rows.filter(row => row.status === status);
    const field = status === 'not-ours' ? 'notOurs' : status;
    assert.equal(group.length, first.totals[field]);
    assert.equal(new Set(group.map(row => row.siteId)).size, first.totals.sitesByStatus[field]);
  }
  return { ...first, rows, pages: cursors.size };
}

function trial(run, site, branch) {
  const owner = { Actions: 'action-page', Leaf: 'leaf-page', North: 'north-layout', LostAndFound: 'lost-layout' }[site.owner];
  const rows = run.rows.filter(row => {
    if (branch && !row.start.startsWith('/' + branch + '/')) return false;
    if (site.kind === 'template') return row.link === site.key && !row.destination;
    return row.owner === owner && row.method === site.key;
  });
  assert.equal(rows.length, 1, 'Expected one native witness: ' + JSON.stringify({ site, branch }));
  return rows[0];
}

const components = {
  'home-page': 'Home', 'archive-page': 'Archive', 'report-page': 'Report', 'digest-page': 'Digest',
  'item-page': 'Item', 'branch-archive': 'BranchArchive', 'branch-report': 'BranchReport',
  'north-layout': 'North', 'south-layout': 'South', 'leaf-page': 'Leaf',
};

function checkEffects(outcome, witness, inbound, prior, check) {
  if (!outcome || outcome.disposition === 'unknown') return;
  function destination(field, state) {
    const target = outcome[field];
    if (!target) return;
    check(field, target.component, components[state?.views.at(-1)]);
    if (state?.item) check(field + '.id', target.parameters.id, state.item.slice(5));
  }
  if (outcome.disposition === 'generated') {
    check('generated', outcome.address, witness.result?.value);
    return;
  }
  if (outcome.disposition === 'throws') check('throw', witness.result?.kind, 'threw');
  if (outcome.disposition === 'rejected' || outcome.disposition === 'no-match') {
    if (witness.method) check('rejection', witness.result?.kind, 'rejected');
    else check('cancel', witness.after?.events.includes('cancel'), true);
  }
  if (witness.link) check('href', outcome.href, witness.href);
  if (outcome.address != null) check('written', outcome.address, witness.after?.url);
  destination('destination', witness.after);
  destination('reload', witness.reload);
  destination('copied', witness.copied);
  // For a link, 'saved' denotes the old rendered address, not the subsequently
  // committed URL. The native run also reads the latter independently.
  if (inbound) destination('saved', inbound[prior.href ?? prior.after?.url]);
}

function behavior(row) {
  const views = state => [state?.views, state?.item];
  return JSON.stringify([
    row.href, row.result?.value, row.result?.error?.match(/AUR\d+/)?.[0],
    row.after?.url, views(row.after), views(row.reload), views(row.copied),
  ]);
}

function compare(report, label) {
  const root = apps.rc2.root;
  const sites = manifest(root);
  const bySite = new Map(), mismatches = [];
  const expected = runs[label];
  let checked = 0, alternatives = 0;
  function check(name, actual, wanted) {
    checked++;
    if (actual !== wanted) mismatches.push({ name, actual, wanted });
  }
  check('pin', report.targetRevision, expected.revision);
  check('workspace', report.projectRoot, root);
  for (const row of report.rows) {
    const id = [path.relative(path.join(root, 'src'), row.source.filePath), row.source.start, row.source.end].join(':');
    const site = sites.get(id);
    if (!site) {
      mismatches.push({ name: 'Unexpected site', id, text: row.text });
      continue;
    }
    if (!bySite.has(id)) bySite.set(id, []);
    bySite.get(id).push(row);
    const name = site.owner + '.' + site.key + ' ' + (row.placement ?? '');
    const expect = (key, actual, wanted) => check(name + ' ' + key, actual, wanted);
    expect('operation', row.operation, site.operation);
    expect('kind', row.kind, site.kind);
    expect('owner', row.owner, site.owner);
    const example = examples.runs[label][site.owner + (site.kind === 'template' ? '.link.' : '.') + site.key];
    for (const alternative of row.alternatives) {
      expect('example', alternative.value, example?.value);
      expect('preserves across mounts', example?.cases.every(test => test.preserves), true);
      if (example?.cases.some(test => test.hrefChanged)) expect('href caveat', /href/i.test(alternative.tradeoff), true);
      alternatives++;
    }
    if (['button', 'outside', 'cached', 'selected'].includes(site.key)) {
      expect('status', row.status, 'not-ours');
      continue;
    }
    if (['ambiguous', 'maybe'].includes(site.key)) {
      expect('status', row.status, 'gap');
      continue;
    }
    expect('version', row.installedVersion, '2.0.0-rc.2');
    expect('registration', row.registration?.filePath, path.join(root, 'src/main.ts'));
    if (site.operation === 'isActive' || site.key === 'dynamic' || site.key === 'pending') {
      expect('status', row.status, 'unknown');
      continue;
    }
    // A planned call into a guard is not the final page. The guard return
    // itself has its own ledger entry linked to the observed redirect.
    if (site.owner === 'App' && ['guard', 'deny'].includes(site.key)) {
      expect('status', row.status, 'unknown');
      expect('alternative count', row.alternatives.length, 0);
      for (const phase of ['before', 'after', 'legacy']) {
        expect(phase + ' guard address', row[phase]?.address ?? null, null);
        expect(phase + ' guard reload', row[phase]?.reload ?? null, null);
      }
      continue;
    }
    const branch = site.owner === 'Leaf' ? row.placement?.match(/\/(north|south)\//u)?.[1]
      : ['North', 'South'].includes(site.owner) ? site.owner.toLowerCase() : null;
    if (site.owner === 'Leaf' && !branch) {
      mismatches.push({ name, error: 'Missing mount' });
      continue;
    }
    const old = trial(runs.rc2, site, branch);
    const next = trial(expected, site, branch);
    // The test chooses a current page for query-only calls and can execute a
    // malformed JS object or parent-only traversal. A static review may not.
    const open = ['query', 'fragment', 'conflict'].includes(site.key) ||
      (site.key === 'parent' && site.kind === 'imperative');
    if (!open || row.status !== 'unknown') {
      expect('classification', row.status, behavior(old) === behavior(next) ? 'unchanged' : 'changed');
    }
    for (const [phase, run] of [['before', runs.rc2], ['after', expected], ['legacy', expected.legacy]]) {
      if (!open) expect(phase + ' outcome', !!row[phase], true);
      checkEffects(row[phase], trial(run, site, branch), run.inbound, old,
        (key, actual, wanted) => expect(phase + '.' + key, actual, wanted));
    }
  }
  for (const [id, site] of sites) {
    const rows = bySite.get(id) ?? [];
    check(id + ' placement count', rows.length, site.owner === 'Leaf' ? 2 : 1);
    check(id + ' site id', new Set(rows.map(row => row.siteId)).size, 1);
    if (site.owner === 'Leaf') {
      check(id + ' distinct mounts', new Set(rows.map(row => row.placement)).size, 2);
      check(id + ' mount sources', new Set(rows.map(row => row.placementSource?.start)).size, 2);
    }
  }
  check('witnessed alternatives', alternatives > 0, true);
  check('bare link alternative', report.rows.some(row => row.kind === 'template' && row.owner === 'App' &&
    row.text === 'load="reports"' && row.alternatives.some(item => item.value === 'route: reports')), true);
  return { checked, alternatives, mismatches };
}

validateInputs();
const main = path.join(apps.rc2.root, 'src/main.ts');
let overlay;
const host = new NodeSemanticRuntimeProjectInputHost({
  readFile: file => path.resolve(file) === main ? overlay : undefined,
  fileExists: () => undefined,
});
const session = new ManagedSemanticWorkspaceSession({
  workspaceRoot: apps.rc2.workspace, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
});
const receipt = {};
const save = () => writeFileSync(path.join(base, 'comparison.json'), JSON.stringify(receipt, null, 2));
const review = target => session.run(({ runtime }) => inventory(runtime, 'review-beta', target));
async function sibling(target) {
  const report = await session.run(({ runtime }) => inventory(runtime, 'review-alpha', target));
  assert.equal(report.projectRoot, apps.rc1.root);
  const links = report.rows.filter(row => row.owner === 'App' && row.text === 'load="reports"');
  assert.equal(links.length, 2);
  for (const row of links) {
    assert.equal(row.installedVersion, '2.0.0-rc.1');
    assert.equal(row.source.filePath, path.join(apps.rc1.root, 'src/app.html'));
    assert.equal(row.before.destination.component, components[runs.rc1.rows.find(r => r.link === 'bare').after.views.at(-1)]);
  }
  return links;
}
try {
  for (const label of labels) {
    const report = await review(targets[label]);
    const proof = compare(report, label);
    const sites = await session.run(({ runtime }) => compareSites(runtime, report));
    receipt[label] = { ...proof, report, sites };
    console.log(report.summary, proof.checked, 'checks,', proof.mismatches.length, 'mismatches');
    save();
    if (label === 'corrected') {
      const edits = await session.run(({ runtime }) => compareEdits(runtime, report, runs, examples.runs, components));
      receipt[label].edits = edits;
      save();
      assert.deepEqual(edits.mismatches, []);
      assert.deepEqual(await review(report.target), report, 'A proposal changed the live inventory');
    }
  }
  const target = targets[labels[0]];
  const otherApp = await sibling(target);
  const old = receipt[labels[0]].report;
  for (const [projectKey, selection] of [['review-alpha', target], ...labels.slice(1).map(label => ['review-beta', targets[label]])]) {
    const foreign = await session.run(({ runtime }) => runtime.routerMigration({
      projectKey, target: selection, siteId: old.rows[0].siteId,
    }));
    assert.equal(foreign.value.selectionProblem, 'site-not-found');
    assert.deepEqual(foreign.value.rows, []);
  }
  // Change only the registration, as an unsaved overlay. The same address
  // now belongs to the browser. Pin and revision must travel with the row.
  overlay = readFileSync(main, 'utf8').replace('StandardConfiguration, RouterConfiguration);',
    'StandardConfiguration, RouterConfiguration.customize({ useHref: false }));');
  for (const label of labels) {
    const target = targets[label];
    const report = await review(target);
    const previous = receipt[label].report;
    assert.notEqual(report.revision, previous.revision);
    if (label === 'corrected') {
      const { siteId } = receipt[label].edits.decisions.find(d => d.key === 'App.link.bare').plan;
      const stale = await session.run(({ runtime }) => runtime.routerMigrationEdit({
        projectKey: report.projectKey, target, siteId, revision: previous.revision,
      }));
      assert.equal(stale.value.status, 'stale');
      assert.equal(stale.value.edit, null);
      assert.equal(stale.value.proposalId, null);
    }
    const stale = await session.run(({ runtime }) => runtime.routerMigration({
      projectKey: report.projectKey, target, rowId: previous.rows[0].id,
    }));
    assert.equal(stale.value.selectionProblem, 'row-not-found');
    const oldSite = await session.run(({ runtime }) => runtime.routerMigrationSites({
      projectKey: report.projectKey, target, siteId: previous.rows[0].siteId,
    }));
    assert.equal(oldSite.value.selectionProblem, 'site-not-found');
    assert.deepEqual(oldSite.value.rows, []);
    const address = report.rows.find(row => row.text === 'href="reports"');
    assert.ok(address);
    for (const [side, key] of [['before', 'rc2'], ['after', label]]) {
      const native = examples.runs[key].disabled;
      assert.equal(hash(overlay), native.proof.inputs['src/main.ts']);
      const attribute = native.rows[0].attribute;
      const href = attribute.startsWith('https:') ? new URL(attribute).pathname : attribute;
      assert.equal(address[side].href, href);
      assert.equal(address[side].destination, null);
    }
    assert.equal(address.status, label === 'corrected' ? 'changed' : 'unchanged');
    receipt[label].disabled = address;
    save();
  }
  const unchanged = await sibling(target);
  assert.deepEqual(unchanged.map(row => row.before), otherApp.map(row => row.before));
  overlay = undefined;
  const restored = await review(target);
  const outcomes = report => report.rows.map(({ status, source, placement, before, after }) => ({ status, source, placement, before, after }));
  assert.deepEqual(outcomes(restored), outcomes(old));
  validateInputs();
  for (const result of Object.values(receipt)) assert.deepEqual(result.mismatches, []);
  receipt.verified = true;
  save();
  console.log('Verified source sites, mounted outcomes, examples, disabled href, stale selections and reversal.');
} finally {
  await session.dispose();
}
