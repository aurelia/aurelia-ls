// Opt-in: native whole-framework installs, not historical router-only overlays.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { digest, read, sha, write } from './release-hosts/install.mjs';
import { measureExample } from './release-migration-browser.mjs';
import { checkFrozenPackage, freezeIdentity, freezeReference } from './release-versions-freeze.mjs';
import { checkPublishedPackage, published, targetKey } from './release-versions-matrix.mjs';
import { checkCandidate, checkCensus } from './release-versions-targets.mjs';
import { versionPackages } from './release-workspace.mjs';

// The larger historical fixture imports IContextRouter, absent from RC.0.
// Use the same entry and route collision, with only APIs shared by all four.
const projectKey = 'report-catalog';
const files = {
  'app.ts': `import { resolve } from '@aurelia/kernel';
import { IRouter, route } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';
import template from './app.html';

@customElement({ name: 'home-page', template: 'Home' })
export class Home {}
@customElement({ name: 'archive-page', template: 'Archive' })
export class Archive {}
@customElement({ name: 'report-page', template: 'Report' })
export class Report {}

@route({ routes: [
  { id: 'home', path: '', component: Home },
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'report-list', path: 'reports', component: Report },
] })
@customElement({ name: 'route-lab', template })
export class App {
  readonly router = resolve(IRouter);
  bare() { return this.router.load('reports'); }
  stable() { return this.router.load('archive'); }
  dynamic(value: string) { return this.router.load(value); }
}
`,
  'app.html': `<a id="bare" load="reports">Reports</a>
<a id="stable" load="archive">Archive</a>
<au-viewport></au-viewport>
`,
};
const sites = [
  { link: 'bare', text: 'load="reports"', replacement: 'load="route: reports"' },
  { method: 'bare', text: "'reports'", replacement: "{ component: 'reports' }" },
  { link: 'stable', text: 'load="archive"' },
  { method: 'stable', text: "'archive'" },
  { method: 'dynamic', text: 'value' },
];
const router = '@aurelia/router';
const entry = root => path.join(root, 'node_modules', router, 'dist/esm/index.mjs');

function stage(base, endpoint, app, census, pin) {
  const { label, profile, version } = endpoint;
  assert.equal(app.version, version);
  assert.equal(app.revision, profile ? pin.rev : null);
  const lockFile = path.join(app.workspace, 'package-lock.json');
  assert.equal(sha(lockFile), app.lockSha256);
  const lock = read(lockFile).packages;
  const root = path.join(base, label);
  const packages = {}, dependencies = {};
  assert.equal(Object.keys(app.packages).length, versionPackages.length);
  for (const name of versionPackages) {
    const id = app.direct[name];
    const record = app.packages[id];
    assert.equal(record.name, name);
    assert.equal(record.version, version);
    assert.equal(lock[id].integrity, record.integrity);
    const source = path.resolve(app.workspace, id);
    assert.ok(source.startsWith(app.workspace + path.sep) && realpathSync(source) === source, source);
    const key = 'node_modules/' + name;
    const directory = path.join(root, key);
    cpSync(source, directory, { recursive: true });
    if (profile) checkFrozenPackage(pin, directory, record);
    else checkPublishedPackage(census, directory, record);
    packages[key] = record;
    dependencies[name] = version;
  }
  write(path.join(root, 'package.json'), { name: projectKey, type: 'module', dependencies });
  mkdirSync(path.join(root, 'src'));
  for (const file of ['tsconfig.json', 'src/main.ts']) {
    cpSync(new URL('../fixtures/release-migration/' + file, import.meta.url), path.join(root, file));
  }
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, 'src', file), text);
  return { root, workspace: root, packages };
}

function siteAt(root, site) {
  const file = site.link ? 'app.html' : 'app.ts';
  const filePath = path.join(root, 'src', file);
  const needle = site.link ? site.text : 'load(' + site.text + ')';
  assert.equal(files[file].split(needle).length, 2, needle);
  const start = files[file].indexOf(needle) + (site.link ? 0 : 'load('.length);
  const end = start + site.text.length;
  assert.equal(files[file].slice(start, end), site.text);
  return { filePath, start, end };
}

const views = { 'archive-page': 'Archive', 'report-page': 'Report', 'home-page': 'Home' };
function component(snapshot) {
  if (!snapshot) return null;
  assert.deepEqual(snapshot.faults, []);
  assert.deepEqual(snapshot.errors ?? [], []);
  assert.deepEqual(snapshot.events, ['start', 'end']);
  assert.equal(snapshot.views.length, 1);
  const name = views[snapshot.views[0]];
  assert.ok(name, snapshot.views[0]);
  return name;
}

const addresses = ['/reports', '/archive'];
const requests = sites.filter(site => site.method !== 'dynamic').map(({ link, method }) => ({ link, method }));
async function measure(browser, app, full, legacy = false, change = null) {
  const controls = [];
  if (change) {
    const { filePath, start, end } = siteAt(app.root, change);
    const original = readFileSync(filePath, 'utf8');
    controls.push({ file: filePath, text: original.slice(0, start) + change.replacement + original.slice(end) });
  }
  const run = await measureExample(browser, app, controls, [...requests, ...addresses.map(start => ({ start }))], { legacy });
  for (const { file, text } of controls) assert.equal(run.proof.inputs['src/' + path.basename(file)], digest(text));
  run.cold = Object.fromEntries(run.rows.slice(requests.length).map(row => [row.start, component(row.before)]));
  assert.deepEqual(run.cold, { '/reports': full && !legacy ? 'Report' : 'Archive', '/archive': 'Archive' });
  for (const [index, site] of sites.slice(0, requests.length).entries()) {
    const row = run.rows[index];
    const report = full && site !== change && !!site.replacement;
    assert.equal(component(row.before), 'Home');
    assert.equal(component(row.after), report ? 'Report' : 'Archive');
    assert.equal(row.after.url, report ? '/reports' : '/archive');
    assert.equal(component(row.reload), run.cold[row.after.url]);
    if (site.link) {
      assert.equal(row.documentNavigation, false);
      assert.equal(row.href, site.link === 'bare' && !(full && change === site) ? '/reports' : '/archive');
      assert.equal(component(row.copied), run.cold[row.href]);
    } else assert.deepEqual(row.result, { kind: 'fulfilled', value: true });
  }
  return run;
}

// Compile independently authored controls before asking for edits. Never
// execute or write text supplied by an LS response. One file changes at a time.
async function trials(browser, app, { label, profile }) {
  const run = { original: await measure(browser, app, !!profile), edits: {} };
  if (profile) run.legacy = await measure(browser, app, true, true);
  if (profile || label === 'rc2') {
    for (const site of sites.filter(site => site.replacement)) {
      const result = run.edits[site.text] = { original: await measure(browser, app, !!profile, false, site) };
      if (profile) result.legacy = await measure(browser, app, true, true, site);
    }
  }
  return run;
}

// Framework review supports both directions and self. Check what is actually
// shown, not just that the two endpoints have different hashes or rule sets.
function review(sr, runtime, app, from, to, runs) {
  const answer = runtime.frameworkReport({ projectKey, compareTo: targetKey(to) });
  assert.equal(answer.result, 'answered');
  const assessment = sr.assessFrameworkMigration(answer);
  assert.equal(assessment.active.profile, from.profile ?? 'installed');
  assert.equal(assessment.active.revision, from.profile ? from.revision : null);
  assert.equal(assessment.target.profile, targetKey(to));
  assert.equal(assessment.target.revision, to.revision);
  assert.equal(assessment.coverage, 'open');
  const edges = answer.value.active.packages.filter(edge => edge.name === router && edge.kind === 'value');
  assert.ok(edges.length);
  for (const edge of edges) {
    assert.equal(edge.version, from.version);
    assert.equal(edge.runtimeFile, entry(app.root));
    assert.equal(edge.build.state, from.profile ? 'conflict' : 'matched');
    assert.ok(edge.build.matches.includes(targetKey(from)));
  }
  const rows = assessment.rows.filter(row => ['router.link', 'router.path-normalization'].includes(row.rule));
  assert.equal(rows.length, sites.length);
  for (const [index, site] of sites.entries()) {
    const source = siteAt(app.root, site);
    const row = rows.find(row => row.source?.filePath === source.filePath && row.source.start === source.start);
    assert.deepEqual(row?.source, source);
    assert.equal(row.rule, site.link ? 'router.link' : 'router.path-normalization');
    if (site.method === 'dynamic') {
      assert.equal(row.status, 'unknown');
      continue;
    }
    const before = runs[from.label].original.rows[index], after = runs[to.label].original.rows[index];
    const changed = component(before.after) !== component(after.after);
    assert.equal(row.status, changed ? 'changed' : 'unchanged');
    for (const [text, native] of [[row.before, before], [row.after, after]]) {
      const expected = [
        (site.link ? 'click ' : 'load ') + component(native.after) + ' via ',
        'writes ' + native.after.url + ' ', 'reload → ' + component(native.reload),
      ];
      if (site.link) expected.push('href ' + native.href + ';', 'copy → ' + component(native.copied));
      for (const phrase of expected) assert.ok(text.includes(phrase), phrase + ' not in ' + text);
    }
    if (changed) {
      const prior = before.after.url;
      assert.ok(row.after.includes('URL ' + prior + ' → ' + runs[to.label].original.cold[prior]), row.after);
    }
  }
  return { from: targetKey(from), to: targetKey(to), rows };
}

function checkOutcome(plan, run, index, prior) {
  const row = run.rows[index];
  assert.equal(plan.destination.component, component(row.after));
  assert.equal(plan.href, row.href ?? null);
  assert.equal(plan.address, row.after.url);
  assert.equal(plan.reload.component, component(row.reload));
  assert.equal(plan.copied?.component ?? null, component(row.copied));
  assert.equal(plan.previousAddress.component, run.cold[prior.after.url]);
  assert.equal(plan.previousHref?.component ?? null, prior.href ? run.cold[prior.href] : null);
}

function refused(plan, status = 'refused') {
  assert.equal(plan.status, status);
  assert.equal(plan.edit, null);
  assert.equal(plan.proposalId, null);
  assert.ok(plan.reason);
}

const inventory = (runtime, target) => runtime.routerMigration({ projectKey, target, page: { size: 10 } }).value;
const edit = (runtime, { target, revision }, { siteId }) =>
  runtime.routerMigrationEdit({ projectKey, target, revision, siteId }).value;

function checkOpen(runtime, target, state) {
  const { active } = runtime.frameworkReport({ projectKey, compareTo: target }).value;
  assert.equal(active.profile, 'installed');
  assert.equal(active.rules.find(rule => rule.id === 'router.link').state, 'unknown');
  const build = active.packages.find(edge => edge.name === router && edge.kind === 'value').build;
  assert.equal(build.state, state);
  const report = inventory(runtime, target);
  assert.equal(report.rows.length, sites.length);
  const refusedSites = report.rows.map(row => {
    assert.ok(['unknown', 'gap'].includes(row.status));
    const plan = edit(runtime, report, row);
    refused(plan);
    return { text: row.text, status: row.status, reason: plan.reason };
  });
  return { build, revision: report.revision, refusedSites };
}

// Navigation edits are narrower: only RC.2 → a supported preview can earn
// a proposal here. A changed comparison is not, by itself, permission to edit.
function proposals(runtime, app, from, to, runs, controls) {
  const target = targetKey(to);
  const report = inventory(runtime, target);
  assert.equal(report.rows.length, sites.length);
  const plans = [];
  for (const [index, site] of sites.entries()) {
    const row = report.rows.find(row => row.text === site.text);
    const source = siteAt(app.root, site);
    assert.deepEqual(row?.source, source);
    const changed = site.replacement && !from.profile;
    assert.equal(row.status, site.method === 'dynamic' ? 'unknown' : changed ? 'changed' : 'unchanged');
    const plan = edit(runtime, report, row);
    plans.push(plan);
    assert.equal(plan.targetRevision, to.revision);
    if (!changed || from.label !== 'rc2') {
      refused(plan);
      continue;
    }
    assert.equal(plan.status, 'proposed');
    assert.ok(plan.proposalId);
    assert.deepEqual(plan.edit, { source, oldText: site.text, newText: site.replacement });
    assert.equal(plan.placements.length, 1);
    const placement = plan.placements[0], active = runs[from.label], next = runs[to.label];
    const prior = active.original.rows[index];
    for (const [key, run] of Object.entries({
      before: active.original, after: next.original, legacy: next.legacy,
      editedBefore: active.edits[site.text].original, editedAfter: next.edits[site.text].original,
      editedLegacy: next.edits[site.text].legacy,
    })) checkOutcome(placement[key], run, index, prior);
  }
  if (from.label === 'rc2') {
    // Change only a *copy* after every browser run. The altered file is
    // neither imported nor bundled. Restore it in this same LS incarnation.
    const file = entry(app.root), bytes = readFileSync(file);
    try {
      writeFileSync(file, Buffer.concat([bytes, Buffer.from('\n// unrecognized build\n')]));
      controls.unknown = checkOpen(runtime, target, 'unrecognized');
      assert.notEqual(controls.unknown.revision, report.revision);
      for (const row of report.rows) refused(edit(runtime, report, row), 'stale');
    } finally { writeFileSync(file, bytes); }
    const restored = inventory(runtime, target);
    controls.restored = restored.rows.map(row => edit(runtime, restored, row).edit);
    assert.deepEqual(controls.restored, report.rows.map(row => plans.find(plan => plan.siteId === row.siteId).edit));
  }
  return plans;
}

const { positionals, values } = parseArgs({ options: { freeze: { type: 'boolean' } }, allowPositionals: true });
assert.equal(positionals.length, 1, 'Provide installed.json from release-versions.mjs --candidate (or --freeze)');
const installed = read(positionals[0]);
const ledger = new URL('./release-census.json', import.meta.url);
const census = read(ledger);
checkCensus(census);
assert.equal(installed.censusSha256, sha(ledger));
const selected = values.freeze ? 'freeze' : 'candidate';
const pin = values.freeze ? freezeReference() : read(new URL('./framework-candidate.json', import.meta.url));
if (!values.freeze) checkCandidate(pin);
assert.deepEqual(installed[selected], freezeIdentity(pin), 'Wrong full-framework input: expected ' + pin.label);
const endpoints = Object.entries(published).map(([label, version]) => ({
  label, version, revision: census.releases[version].revision,
}));
const preview = { label: selected, version: published.rc2, profile: pin.label, revision: pin.rev };
endpoints.push(preview);
const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia-route-directions-')));
console.log('Route fixture:', base);
const apps = {}, runs = {};
const browser = await chromium.launch();
try {
  for (const endpoint of endpoints) {
    const { label } = endpoint;
    apps[label] = stage(base, endpoint, installed.apps[label], census, pin);
    runs[label] = await trials(browser, apps[label], endpoint);
  }
} finally { await browser.close(); }
const sr = await import('../packages/semantic-runtime/out/index.js');
const comparisons = [], edits = {}, controls = {};
for (const from of endpoints) {
  const app = apps[from.label];
  const open = () => sr.createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'project-markers' });
  if (from.profile) {
    // A matched preview entry under an RC.2 label must not activate the profile.
    const unconfigured = await open();
    try { controls.unconfigured = checkOpen(unconfigured, from.profile, 'conflict'); }
    finally { unconfigured.retireWorkspaceIncarnation(); }
    write(path.join(app.root, 'aurelia.project.json'), { version: 2, frameworkProfile: from.profile });
  }
  const runtime = await open();
  try {
    for (const to of endpoints) comparisons.push(review(sr, runtime, app, from, to, runs));
    edits[from.label] = proposals(runtime, app, from, preview, runs, controls);
    const { inputs, closure } = runs[from.label].original.proof;
    for (const [file, hash] of Object.entries(inputs)) assert.equal(sha(path.join(app.root, file)), hash);
    for (const [id, hash] of Object.entries(closure)) assert.equal(sha(path.join(app.root, id, 'dist/esm/index.mjs')), hash);
    console.log(targetKey(from), 'verified against', endpoints.length, 'endpoints');
  } finally { runtime.retireWorkspaceIncarnation(); }
}
const file = path.join(base, 'directions.json');
write(file, { installedSha256: sha(positionals[0]), node: process.version, endpoints, runs, comparisons, edits, controls });
console.log('Verified', comparisons.length, 'ordered navigation comparisons and forward-only edit decisions:', file);
