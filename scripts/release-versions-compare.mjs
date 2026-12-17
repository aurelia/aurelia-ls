// Optional consumer of completed browser evidence. Never ask the analyzer to
// identify the behavior that serves as its own oracle.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, fixtureInputs, read, sha, write } from './release-hosts/install.mjs';
import { checkShift, stageDispatch } from './release-versions-dispatch.mjs';
import { checkPublishedPackage, nativeMatrix, nativePlan, revisions } from './release-versions-matrix.mjs';
import { versionPackages } from './release-workspace.mjs';

const watch = 'observation-watch-immediate';
const repeat = 'repeat-object-reactivity';
const sites = {
  [watch]: { project: '@dispatch/shift', file: 'vendor/shift/index.js', owner: '@aurelia/runtime', effect: 'driver badge' },
  [repeat]: { project: 'dispatch-counter', file: 'vendor/shift/shift.html', owner: '@aurelia/template-compiler', effect: 'submitted fallback' },
};

// Match each side separately, not just "one changed row". In particular a
// reversed explanation could predict the same *number* of changes both ways.
function checkReading(rule, observation, native) {
  assert.equal(observation.state, 'known', rule);
  assert.ok(observation.value, rule);
  if (rule === watch) {
    assert.equal(observation.value, native.edited.badge === 'Driver changed' ? 'enabled' : 'disabled', rule);
    return native.edited.badge;
  }
  assert.equal(rule, repeat);
  assert.equal(observation.value === 'no-row-locals', native.payload.fallback === 'West', rule);
  // A reactive local is not a two-way reference to the original object.
  assert.equal(native.payload.trips[1].destination, 'South');
  return native.payload.fallback;
}

function sourceSite(root, rule) {
  const file = sites[rule].file;
  const filePath = path.join(root, file);
  const text = readFileSync(filePath, 'utf8');
  const needle = rule === watch ? 'this.observation.watch(' : '{ destination: depot } of trips';
  assert.equal(text.split(needle).length, 2, file);
  const start = text.indexOf(needle);
  const end = rule === watch ? text.indexOf(');', start) + 1 : start + needle.length;
  assert.ok(end > start);
  return { filePath, start, end };
}

function one(rows, rule, source) {
  const sites = rows.filter(row => row.rule === rule);
  assert.equal(sites.length, 1, 'Expected one ' + rule + ' site');
  const row = sites[0];
  const { filePath, start, end } = row.source ?? row;
  assert.deepEqual({ filePath, start, end }, source, rule);
  return row;
}

export function checkComparison(rule, source, report, assessment, from, to) {
  const before = one(report.active.observations, rule, source);
  const after = one(report.proposed.observations, rule, source);
  const actual = checkReading(rule, before, from);
  const expected = checkReading(rule, after, to);
  const changed = actual !== expected;
  assert.equal(before.value !== after.value, changed, rule);
  const row = one(assessment.rows, rule, source);
  assert.equal(row.status, changed ? 'changed' : 'unchanged', rule);
  assert.ok(row.before && row.after, 'An actionable reading is missing');
  return {
    rule, ...sites[rule], start: source.start, end: source.end, status: row.status, coverage: assessment.coverage,
    active: { value: before.value, review: row.before, observed: actual },
    proposed: { value: after.value, review: row.after, observed: expected },
  };
}

// A successful run demonstrates what this object did, not what a writable
// service slot must contain. Keep an actual open site, not a missing reading.
export function checkMutableWatch(source, report, assessment) {
  for (const selection of [report.active, report.proposed]) {
    assert.equal(one(selection.observations, watch, source).state, 'unknown', 'Mutable watch receiver');
  }
  const row = one(assessment.rows, watch, source);
  assert.equal(row.status, 'unknown');
  assert.ok(![...report.changes, ...report.unchanged].some(site => site.rule === watch));
  return { status: row.status, active: row.before, proposed: row.after };
}

// Explanations may be normalized for the author. A proposal must describe
// the same thing the installed target says, without pinning English strings.
export function checkDirections(pairs, nativePairs) {
  const keys = rows => rows.map(({ from, to }) => [from, to]);
  assert.ok(nativePairs.length, 'Empty native comparison set');
  assert.deepEqual(keys(pairs), keys(nativePairs), 'Missing or unexpected comparison');
  const self = new Map(pairs.filter(p => p.from === p.to).map(p => [p.from, p]));
  for (const pair of pairs) {
    for (const key of ['watch', 'repeat']) {
      assert.deepEqual(pair[key].active, self.get(pair.from)?.[key].active, 'Inconsistent installed ' + key);
      assert.deepEqual(pair[key].proposed, self.get(pair.to)?.[key].active, 'Reversed or inconsistent target ' + key);
    }
  }
}

// Use a fresh copy. Do not edit the native run, regenerate its outcomes or
// install the analyzer's framework into these applications.
function copyInputs(parent, app, census, proof) {
  const lockFile = path.join(app.workspace, 'package-lock.json');
  assert.equal(sha(lockFile), app.lockSha256);
  const lock = read(lockFile).packages;
  for (const name of versionPackages) {
    const id = app.direct[name];
    const record = app.packages[id];
    assert.equal(record.name, name);
    assert.equal(record.version, app.version);
    assert.equal(lock[id].integrity, record.integrity);
    const source = path.resolve(app.workspace, id);
    assert.ok(source.startsWith(app.workspace + path.sep) && realpathSync(source) === source, source);
    const dir = path.join(parent, 'node_modules', name);
    cpSync(source, dir, { recursive: true });
    checkPublishedPackage(census, dir, record);
    if (['@aurelia/runtime', '@aurelia/runtime-html', '@aurelia/template-compiler'].includes(name)) {
      assert.ok(proof.closure.includes(id + '/dist/esm/index.mjs'), 'Missing browser owner: ' + name);
    }
  }
}

function sameSources(app, native) {
  const files = fixtureInputs(app.root);
  const actual = digest(JSON.stringify(Object.keys(files).sort().map(key => [key, files[key]])));
  assert.equal(actual, native.proof.sourceSha256, 'Rerun the browser matrix: dispatch sources changed');
}

// Exercise evidence changes only on the newly copied packages. The native
// receipt and the installations it describes stay read-only. No modified
// code is executed. Do not rely on mtime, a file notification or a restart.
function checkEntryChanges(parent, runtime, sr, target, root) {
  const request = { projectKey: sites[repeat].project, compareTo: target.version };
  const entry = name => path.join(parent, 'node_modules', name, 'dist/esm/index.mjs');
  const compiler = entry('@aurelia/template-compiler');
  const alternate = path.join(path.dirname(compiler), 'index.dev.mjs');
  const owner = entry('@aurelia/runtime');
  const site = sourceSite(root, repeat);
  function capture() {
    const answer = runtime.frameworkReport(request);
    assert.equal(answer.result, 'answered');
    const { active } = answer.value;
    const assessment = sr.assessFrameworkMigration(answer);
    const selected = file => active.packages.find(row => row.runtimeFile === file).build;
    return {
      basis: assessment.analysisBasis.revision,
      status: one(assessment.rows, repeat, site).status,
      runtime: selected(owner).state,
      compiler: selected(compiler).state,
      variants: selected(compiler).variantIssues ?? [],
      openSpelling: !!active.rules.find(row => row.id === 'let-underscores').unverifiedTarget,
    };
  }
  const clean = capture();
  assert.equal(clean.status, 'changed');
  assert.equal(clean.runtime, 'matched');
  assert.equal(clean.compiler, 'matched');
  assert.deepEqual(clean.variants, []);
  assert.equal(clean.openSpelling, false);
  function patch(file) {
    const stat = statSync(file);
    assert.equal(realpathSync(file), file);
    const original = readFileSync(file);
    const changed = Buffer.from(original);
    changed[0] = original[0] === 32 ? 9 : 32;
    try {
      writeFileSync(file, changed);
      utimesSync(file, stat.atime, stat.mtime);
      const after = capture();
      assert.notEqual(after.basis, clean.basis, 'Stale analysis basis after a same-size replacement');
      return after;
    } finally {
      writeFileSync(file, original);
      utimesSync(file, stat.atime, stat.mtime);
      assert.deepEqual(capture(), clean, 'Restoring the file must restore the evidence');
    }
  }
  const dev = patch(alternate);
  assert.equal(dev.compiler, 'matched');
  assert.deepEqual(dev.variants, ['dist/esm/index.dev.mjs']);
  assert.equal(dev.status, clean.status);
  assert.equal(dev.openSpelling, true);
  const selected = patch(owner);
  assert.equal(selected.runtime, 'unrecognized');
  assert.equal(selected.status, 'unknown');
  assert.equal(selected.openSpelling, false);
  return { clean, dev, selected };
}

async function compareEndpoint(endpoint, inputs, sr) {
  const { label, version } = endpoint;
  const { endpoints, apps, runs, census } = inputs;
  const history = runs[label].dispatch;
  assert.equal(apps[label].version, version);
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia-compare-')));
  let runtime;
  try {
    copyInputs(parent, apps[label], census, history.linked.proof);
    const app = stageDispatch(parent);
    app.start('linked');
    sameSources(app, history.linked);
    runtime = await sr.createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'project-markers' });
    function review(rule, target) {
      const { project: projectKey, owner: name } = sites[rule];
      const answer = runtime.frameworkReport({ projectKey, compareTo: target.version });
      assert.equal(answer.result, 'answered');
      const report = answer.value;
      assert.equal(report.projectKey, projectKey);
      assert.equal(report.active.profile, 'installed');
      assert.equal(report.proposed?.profile, target.version);
      const assessment = sr.assessFrameworkMigration(answer);
      assert.deepEqual(assessment.installed.versions, [version]);
      assert.equal(assessment.installed.conflicts, 0);
      assert.equal(assessment.installed.unverified, 0);
      const owner = report.active.packages.find(row => row.name === name && row.kind !== 'type');
      assert.equal(owner?.build?.state, 'matched', name);
      assert.equal(owner.runtimeFile, path.join(parent, 'node_modules', name, 'dist/esm/index.mjs'));
      return { report, assessment };
    }
    function join(rule, target) {
      const { report, assessment } = review(rule, target);
      return checkComparison(rule, sourceSite(app.root, rule), report, assessment,
        history.linked, runs[target.label].dispatch.linked);
    }

    const pairs = endpoints.map(target => ({
      from: version, to: target.version, watch: join(watch, target), repeat: join(repeat, target),
    }));
    // Compare the same physical module through both static imports on an
    // actual write-target change. Don't let a self-comparison satisfy it.
    const contrast = pairs.find(pair => pair.repeat.status === 'changed');
    const subscription = pairs.find(pair => pair.watch.status === 'changed');
    assert.ok(contrast && subscription, 'Missing a contrasting write or subscription');
    const target = endpoints.find(item => item.version === contrast.to);
    const watchTarget = endpoints.find(item => item.version === subscription.to);
    app.save('mutable');
    sameSources(app, history.mutable);
    const open = review(watch, watchTarget);
    const mutable = checkMutableWatch(sourceSite(app.root, watch), open.report, open.assessment);
    app.save('original');
    sameSources(app, history.linked);
    assert.deepEqual(join(watch, watchTarget), subscription.watch, 'Restoring the declared service did not restore the site');
    app.start('relative');
    sameSources(app, history.relative);
    assert.deepEqual(join(repeat, target), contrast.repeat, 'Import spelling changed the review');

    // The separately loaded editor really was activated in the browser. A
    // missing static site here must not become an affirmative unchanged row.
    app.start('lazy');
    sameSources(app, history.original);
    const { report, assessment } = review(repeat, target);
    let late;
    if (report.active.observations.some(row => row.rule === repeat)) {
      late = checkComparison(repeat, sourceSite(app.root, repeat), report, assessment,
        history.original, runs[target.label].dispatch.original);
    } else {
      assert.equal(assessment.coverage, 'open');
      assert.deepEqual(assessment.rows.filter(row => row.rule === repeat).map(row => row.status), ['gap']);
      late = { status: 'manual', reason: 'No observed repeat site at late activation; verify the submitted record.' };
    }
    app.save('tracking');
    sameSources(app, history.tracking);
    const guarded = review(watch, watchTarget);
    assert.ok(!guarded.report.changes.some(row => row.rule === watch), 'Watch difference survived the tracking edit');
    app.save('explicit');
    sameSources(app, history.explicit);
    const repaired = review(repeat, target);
    assert.ok(!repaired.report.changes.some(row => row.rule === repeat), 'Stale site after removing the alias');
    app.save('original');
    sameSources(app, history.restored);
    app.start('linked');
    sameSources(app, history.linked);
    assert.deepEqual(join(repeat, target), contrast.repeat, 'The static site did not return');
    assert.deepEqual(join(watch, watchTarget), subscription.watch, 'The watch did not return');
    const snapshot = ({ edited, payload }) => ({ edited, payload });
    return {
      pairs,
      control: {
        from: version, repeatTarget: target.version, watchTarget: watchTarget.version, mutable, late,
        entryChanges: checkEntryChanges(parent, runtime, sr, target, app.root),
        // The application, not the disappearance of a row, verifies the repair.
        original: snapshot(history.original), tracking: snapshot(history.tracking), repaired: snapshot(history.explicit),
      },
    };
  } finally {
    runtime?.retireWorkspaceIncarnation();
    rmSync(parent, { recursive: true, force: true });
  }
}

async function main(file) {
  const browser = read(file);
  assert.equal(browser.verified, true, 'Require a completed native run');
  const install = path.join(path.dirname(file), 'installed.json');
  assert.equal(sha(install), browser.installedSha256);
  const installed = read(install);
  const ledger = new URL('./release-census.json', import.meta.url);
  assert.equal(sha(ledger), browser.censusSha256);
  assert.equal(installed.censusSha256, browser.censusSha256);
  const census = read(ledger);
  const previews = Object.keys(revisions).filter(key => Object.hasOwn(installed.apps, key));
  const plan = nativePlan(census, previews);
  assert.deepEqual(nativeMatrix(plan, browser.runs), browser.matrix);
  const { endpoints } = browser.matrix;
  const sr = await import('../packages/semantic-runtime/out/index.js');
  const result = { browserSha256: sha(file), node: process.version, comparisons: [], controls: [] };
  for (const endpoint of endpoints) {
    const history = browser.runs[endpoint.label].dispatch;
    assert.ok(history.mutable?.proof, 'Rerun the browser matrix with the mutable watch control');
    for (const control of [history.mutable, history.relative]) {
      assert.deepEqual(history.linked.proof.assets, control.proof.assets);
      checkShift(endpoint.label, 'original', control);
    }
    checkShift(endpoint.label, 'original', history.linked);
    for (const phase of ['original', 'tracking', 'explicit']) {
      checkShift(endpoint.label, phase, history[phase]);
    }
    const { pairs, control } = await compareEndpoint(endpoint, {
      endpoints, apps: installed.apps, runs: browser.runs, census,
    }, sr);
    result.comparisons.push(...pairs);
    result.controls.push(control);
    for (const pair of pairs) {
      console.log(pair.from, '→', pair.to, 'watch:', pair.watch.status, 'repeat:', pair.repeat.status);
    }
    console.log('Mutable watch:', control.mutable.status, 'Late activation:', control.late.status, control.late.reason ?? '');
  }
  checkDirections(result.comparisons, browser.matrix.comparisons);
  const receipt = path.join(mkdtempSync(path.join(tmpdir(), 'aurelia-reviewed-')), 'comparison.json');
  write(receipt, result);
  console.log('Verified dispatch sites:', receipt);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  assert.equal(process.argv.length, 3, 'Provide browser.json from release-versions.mjs --browser');
  await main(process.argv[2]);
}
