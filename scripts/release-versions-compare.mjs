// Optional consumer of completed browser evidence. Never ask the analyzer to
// identify the behavior that serves as its own oracle.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { digest, fixtureInputs, read, sha, write } from './release-hosts/install.mjs';
import { checkShift, checkStops, stageDispatch } from './release-versions-dispatch.mjs';
import { assertRuns, checkVersionPackage, nativeMatrix, nativePlan, revisions, targetKey } from './release-versions-matrix.mjs';
import { candidateReference, freezeIdentity, freezeProfile, freezeReference, fullEndpoint } from './release-versions-freeze.mjs';
import { candidateProfile } from './release-versions-targets.mjs';
import { versionPackages } from './release-workspace.mjs';

const watch = 'observation-watch-immediate';
const repeat = 'repeat-object-reactivity';
const index = 'array-index-resubscribe';
const runtimeOwner = '@aurelia/runtime';
const compiler = '@aurelia/template-compiler';
const sites = {
  [watch]: { project: '@dispatch/shift', file: 'vendor/shift/index.js', owners: [runtimeOwner], effect: 'driver badge' },
  [repeat]: {
    project: 'dispatch-counter', file: 'vendor/shift/shift.html', effect: 'submitted fallback',
    owners: ['@aurelia/expression-parser', runtimeOwner, '@aurelia/runtime-html'],
  },
  [index]: { project: 'dispatch-counter', file: 'vendor/shift/shift.html', owners: [runtimeOwner], effect: 'first stop after reversing again' },
};
const browserOwners = new Set([compiler, ...Object.values(sites).flatMap(site => site.owners)]);

// The linked editor has three separate consumers. Anchor each interpretation
// to the corresponding browser result, including the distinction the reader
// must see. Self-consistency alone accepts a reversed explanation everywhere.
function checkReading(rule, observation, review, native) {
  assert.equal(observation.state, 'known', rule);
  if (rule === watch) {
    const { badge } = native.edited;
    assert.ok(badge === 'Driver changed' || badge === 'Driver saved', rule);
    const subscribed = badge === 'Driver changed';
    assert.equal(observation.value, subscribed ? 'enabled' : 'disabled', rule);
    assert.match(review, subscribed ? /subscribes at creation.*skips the initial callback/i : /does not subscribe until run\(\)/i, rule);
    return badge;
  }
  if (rule === index) {
    assert.deepEqual(native.manifest, ['North', 'South'], rule);
    assert.ok(native.manifest.includes(native.stop), rule);
    const fresh = native.stop === native.manifest[0];
    assert.equal(observation.value, fresh ? 'enabled' : 'disabled', rule);
    assert.match(review, fresh ? /index 0:.*refreshes.*on subscription/i : /index 0:.*restored item can be missed/i, rule);
    return native.stop;
  }
  assert.equal(rule, repeat);
  // The actual sourceSite is { destination: depot } of trips. In neither
  // case does writing depot alias the destination on the second trip.
  const { fallback, trips } = native.payload;
  assert.deepEqual(trips, [{ destination: 'North' }, { destination: 'South' }], rule);
  if (fallback === 'West') {
    assert.equal(observation.value, 'no-row-locals', rule);
    assert.match(review, /no row locals/i, rule);
  } else {
    assert.equal(fallback, 'Central', rule);
    assert.equal(observation.value, '["destination → depot"]', rule);
    assert.match(review, /destination → depot\b.*reactive row locals/i, rule);
    assert.match(review, /does not write back/i, rule);
  }
  return fallback;
}

function sourceSite(root, rule) {
  const file = sites[rule].file;
  const filePath = path.join(root, file);
  const text = readFileSync(filePath, 'utf8');
  const needle = rule === watch ? 'this.observation.watch(' : rule === index ? 'trips[0]' : '{ destination: depot } of trips';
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
  const { filePath, start, end } = 'source' in row ? row.source ?? {} : row;
  assert.deepEqual({ filePath, start, end }, source, rule);
  return row;
}

export function checkComparison(rule, source, report, assessment, from, to) {
  const before = one(report.active.observations, rule, source);
  const after = one(report.proposed.observations, rule, source);
  const row = one(assessment.rows, rule, source);
  const actual = checkReading(rule, before, row.before, from);
  const expected = checkReading(rule, after, row.after, to);
  const changed = actual !== expected;
  assert.equal(before.value !== after.value, changed, rule);
  assert.equal(row.status, changed ? 'changed' : 'unchanged', rule);
  // These dispatch projects have unresolved registrations on installed
  // releases, or an explicit freeze over conflicting RC.2 labels.
  assert.equal(assessment.coverage, 'open', 'Overstated dispatch coverage');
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
  assert.equal(assessment.coverage, 'open', 'Mutable watch coverage');
  assert.ok(![...report.changes, ...report.unchanged].some(site => site.rule === watch));
  return { status: row.status, active: row.before, proposed: row.after };
}

// In addition to checkReading's independent expectations, proposals must
// agree with the installed target, including when both readings are equal.
export function checkDirections(pairs, nativePairs) {
  const keys = rows => rows.map(({ from, to }) => [from, to]);
  assert.ok(nativePairs.length, 'Empty native comparison set');
  assert.deepEqual(keys(pairs), keys(nativePairs), 'Missing or unexpected comparison');
  const self = new Map(pairs.filter(p => p.from === p.to).map(p => [p.from, p]));
  const fields = { watch: 'dispatch.original.edited.badge', repeat: 'dispatch.original.payload' };
  if (self.has(freezeProfile) || self.has(candidateProfile)) fields.firstStop = 'stops.itinerary.states';
  for (const [i, pair] of pairs.entries()) {
    for (const [key, effect] of Object.entries(fields)) {
      assert.ok(pair[key]?.active && pair[key].proposed, 'Missing ' + key + ' evidence');
      assert.equal(pair[key].status, nativePairs[i].changed.includes(effect) ? 'changed' : 'unchanged', effect);
      assert.deepEqual(pair[key].active, self.get(pair.from)?.[key].active, 'Inconsistent installed ' + key);
      assert.deepEqual(pair[key].proposed, self.get(pair.to)?.[key].active, 'Reversed or inconsistent target ' + key);
    }
  }
}

// Check every importer, not just the first row with a matching package name.
// The compiler is a build sentinel, not the owner of the repeat projection.
export function checkOwners(rule, packages, endpoint, parent) {
  const names = rule === repeat ? [...sites[rule].owners, compiler] : sites[rule].owners;
  for (const name of names) {
    const edges = packages.filter(row => row.name === name && row.kind !== 'type');
    assert.ok(edges.length, 'Missing dispatch dependency: ' + name);
    for (const edge of edges) {
      assert.equal(edge.status, 'resolved', name);
      assert.equal(edge.version, endpoint.version, name);
      assert.equal(edge.runtimeFile, path.join(parent, 'node_modules', name, 'dist/esm/index.mjs'), name);
      assert.equal(edge.build?.state, endpoint.profile ? 'conflict' : 'matched', name);
      if (endpoint.profile) {
        // The compiler and parser are identical in both previews. The
        // app runtime is not. Never verify the wrong runtime by overlap.
        const shared = name === compiler || name === '@aurelia/expression-parser';
        assert.deepEqual(edge.build.matches, shared ? [freezeProfile, candidateProfile] : [endpoint.profile], name);
      }
      else assert.ok(edge.build.matches.includes(endpoint.version), name);
    }
  }
}

// Use a fresh copy. Do not edit the native run, regenerate its outcomes or
// install the analyzer's framework into these applications.
function copyInputs(parent, app, plan, label, proof) {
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
    checkVersionPackage(plan, label, dir, record);
    if (browserOwners.has(name)) {
      assert.ok(proof.closure.includes(id + '/dist/esm/index.mjs'), 'Missing browser owner: ' + name);
    }
  }
}

// This is *analysis* configuration, not part of the inputs to Vite. Verify
// these two additions separately; the entire authored tree must still match.
function configureReview(app, profile) {
  const config = JSON.stringify({ version: 2, frameworkProfile: profile });
  const settings = profile ? ['aurelia.project.json', 'vendor/shift/aurelia.project.json'] : [];
  for (const file of settings) writeFileSync(path.join(app.root, file), config, { flag: 'wx' });
  return native => {
    const files = fixtureInputs(app.root);
    for (const file of settings) {
      assert.equal(files[file], digest(config));
      delete files[file];
    }
    const actual = digest(JSON.stringify(Object.keys(files).sort().map(key => [key, files[key]])));
    assert.equal(actual, native.proof.sourceSha256, 'Rerun the browser matrix: dispatch sources changed');
  };
}

// Exercise evidence changes only on the newly copied packages. The native
// receipt and the installations it describes stay read-only. No modified
// code is executed. Do not rely on mtime, a file notification or a restart.
function checkEntryChanges(parent, runtime, sr, target, root) {
  const request = { projectKey: sites[repeat].project, compareTo: targetKey(target) };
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
  const { endpoints, apps, runs, plan } = inputs;
  const from = targetKey(endpoint);
  const history = runs[label].dispatch;
  assert.equal(apps[label].version, version);
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia-compare-')));
  let runtime;
  try {
    copyInputs(parent, apps[label], plan, label, history.linked.proof);
    const app = stageDispatch(parent);
    app.start('linked');
    let activation;
    if (endpoint.profile) {
      // These actual files still advertise RC.2. The identical umbrella
      // must not make the preview a verified RC.2 or activate it implicitly.
      runtime = await sr.createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'project-markers' });
      const unconfigured = {};
      for (const [id, site] of Object.entries(sites)) {
        const answer = runtime.frameworkReport({ projectKey: site.project });
        assert.equal(answer.result, 'answered');
        const { active } = answer.value;
        assert.equal(active.profile, 'installed');
        unconfigured[id] = active.rules.find(rule => rule.id === id)?.state;
        assert.equal(unconfigured[id], 'unknown', id + ' inferred without an explicit profile');
      }
      activation = { unconfigured, explicit: endpoint.profile };
      runtime.retireWorkspaceIncarnation();
      runtime = null;
    }
    const sameSources = configureReview(app, endpoint.profile);
    sameSources(history.linked);
    runtime = await sr.createSemanticRuntime({ workspaceRoot: app.root, projectDiscovery: 'project-markers' });
    function review(rule, target) {
      const { project: projectKey } = sites[rule];
      const answer = runtime.frameworkReport({ projectKey, compareTo: targetKey(target) });
      assert.equal(answer.result, 'answered');
      const report = answer.value;
      assert.equal(report.projectKey, projectKey);
      assert.equal(report.active.profile, endpoint.profile ?? 'installed');
      assert.equal(report.proposed?.profile, targetKey(target));
      const assessment = sr.assessFrameworkMigration(answer);
      assert.equal(assessment.projectKey, projectKey);
      assert.equal(assessment.scope, 'framework');
      assert.equal(assessment.active.profile, report.active.profile);
      assert.equal(assessment.active.revision, endpoint.profile ? endpoint.revision : null);
      assert.equal(assessment.target.profile, targetKey(target));
      assert.equal(assessment.target.revision, target.revision);
      assert.deepEqual(assessment.installed.versions, [version]);
      assert.equal(assessment.installed.unverified, 0);
      checkOwners(rule, report.active.packages, endpoint, parent);
      if (endpoint.profile) {
        const { installed } = assessment;
        const candidate = endpoint.profile === candidateProfile;
        assert.ok(installed.conflicts > 0 && (candidate ? installed.candidateEntries : installed.freezeEntries) > 0);
        assert.deepEqual((candidate ? installed.differentFromCandidate : installed.differentFromFreeze) ?? [], [],
          'Unexpectedly mixed preview installation');
      } else {
        assert.equal(assessment.installed.conflicts, 0);
      }
      return { report, assessment };
    }
    function join(rule, target) {
      const { report, assessment } = review(rule, target);
      return checkComparison(rule, sourceSite(app.root, rule), report, assessment,
        history.linked, runs[target.label].dispatch.linked);
    }

    const pairs = endpoints.map(target => ({
      from, to: targetKey(target), watch: join(watch, target), repeat: join(repeat, target),
    }));
    // Compare the same physical module through both static imports on an
    // actual write-target change. Don't let a self-comparison satisfy it.
    const contrast = pairs.find(pair => pair.repeat.status === 'changed');
    const subscription = pairs.find(pair => pair.watch.status === 'changed');
    assert.ok(contrast && subscription, 'Missing a contrasting write or subscription');
    const target = endpoints.find(item => targetKey(item) === contrast.to);
    const watchTarget = endpoints.find(item => targetKey(item) === subscription.to);
    app.save('mutable');
    sameSources(history.mutable);
    const open = review(watch, watchTarget);
    const mutable = checkMutableWatch(sourceSite(app.root, watch), open.report, open.assessment);
    app.save('original');
    sameSources(history.linked);
    assert.deepEqual(join(watch, watchTarget), subscription.watch, 'Restoring the declared service did not restore the site');
    app.start('relative');
    sameSources(history.relative);
    assert.deepEqual(join(repeat, target), contrast.repeat, 'Import spelling changed the review');

    // The separately loaded editor really was activated in the browser. A
    // missing static site here must not become an affirmative unchanged row.
    app.start('lazy');
    sameSources(history.original);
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
    sameSources(history.tracking);
    const guarded = review(watch, watchTarget);
    assert.ok(!guarded.report.changes.some(row => row.rule === watch), 'Watch difference survived the tracking edit');
    app.save('explicit');
    sameSources(history.explicit);
    const repaired = review(repeat, target);
    assert.ok(!repaired.report.changes.some(row => row.rule === repeat), 'Stale site after removing the alias');
    app.save('original');
    sameSources(history.restored);
    app.start('linked');
    sameSources(history.linked);
    assert.deepEqual(join(repeat, target), contrast.repeat, 'The static site did not return');
    assert.deepEqual(join(watch, watchTarget), subscription.watch, 'The watch did not return');
    const firstStop = plan.pin && compareFirstStop(app, sameSources, review, runs, label, pairs, endpoints);
    const snapshot = ({ edited, payload }) => ({ edited, payload });
    return {
      pairs,
      control: {
        from, repeatTarget: targetKey(target), watchTarget: targetKey(watchTarget), mutable, late,
        ...(firstStop && { firstStop }),
        ...(activation ? { activation } : { entryChanges: checkEntryChanges(parent, runtime, sr, target, app.root) }),
        // The application, not the disappearance of a row, verifies the repair.
        original: snapshot(history.original), tracking: snapshot(history.tracking), repaired: snapshot(history.explicit),
      },
    };
  } finally {
    runtime?.retireWorkspaceIncarnation();
    rmSync(parent, { recursive: true, force: true });
  }
}

// Unlike the service and row controls, this read distinguishes even RC.2
// from the freeze. Compare the next reversal, not the initial reattachment.
function compareFirstStop(app, sameSources, review, runs, label, pairs, endpoints) {
  const history = runs[label].stops;
  const returned = key => checkStops(runs[key].stops.itinerary.states, { frozen: fullEndpoint(key), continuous: false });
  const installed = returned(label);
  app.save('itinerary');
  sameSources(history.itinerary);
  function join(target) {
    const { report, assessment } = review(index, target);
    return checkComparison(index, sourceSite(app.root, index), report, assessment, installed, returned(target.label));
  }
  for (const [i, target] of endpoints.entries()) pairs[i].firstStop = join(target);
  const contrast = pairs.findIndex(pair => pair.firstStop.status === 'changed');
  assert.ok(contrast >= 0, 'No contrasting first-stop delivery');
  const target = endpoints[contrast];
  app.save('continuous');
  sameSources(history.continuous);
  const continuous = checkStops(history.continuous.states, { frozen: fullEndpoint(label), continuous: true });
  const { report } = review(index, target);
  for (const side of [report.active, report.proposed]) {
    assert.ok(!side.observations.some(row => row.rule === index), 'Continuous read reported as a detached subscription');
  }
  app.save('itinerary');
  sameSources(history.restored);
  assert.deepEqual(join(target), pairs[contrast].firstStop, 'Conditional index reading did not return');
  app.save('original');
  sameSources(runs[label].dispatch.linked);
  return { target: targetKey(target), installed, continuous };
}

async function main(file, requireFreeze, requireCandidate) {
  const browser = read(file);
  assert.equal(browser.verified, true, 'Require a completed native run');
  if (requireFreeze) assert.ok(browser.freeze, 'Expected a browser run with --freeze');
  if (requireCandidate) assert.ok(browser.candidate, 'Expected a browser run with --candidate');
  const install = path.join(path.dirname(file), 'installed.json');
  assert.equal(sha(install), browser.installedSha256);
  const installed = read(install);
  const ledger = new URL('./release-census.json', import.meta.url);
  assert.equal(sha(ledger), browser.censusSha256);
  assert.equal(installed.censusSha256, browser.censusSha256);
  const census = read(ledger);
  const previews = Object.keys(revisions).filter(key => Object.hasOwn(installed.apps, key));
  assert.ok(!(installed.freeze && installed.candidate), 'Cannot combine independent preview runs');
  const pin = installed.candidate ? candidateReference() : installed.freeze ? freezeReference() : null;
  if (pin) assert.deepEqual(installed.candidate ?? installed.freeze, freezeIdentity(pin));
  assert.deepEqual(browser.freeze, installed.freeze);
  assert.deepEqual(browser.candidate, installed.candidate);
  const plan = nativePlan(census, previews, pin);
  assertRuns(plan, installed.apps);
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
      endpoints, apps: installed.apps, runs: browser.runs, plan,
    }, sr);
    result.comparisons.push(...pairs);
    result.controls.push(control);
    for (const pair of pairs) {
      console.log(pair.from, '→', pair.to, 'watch:', pair.watch.status, 'repeat:', pair.repeat.status,
        pair.firstStop ? 'first stop: ' + pair.firstStop.status : '');
    }
    console.log('Mutable watch:', control.mutable.status, 'Late activation:', control.late.status, control.late.reason ?? '');
  }
  checkDirections(result.comparisons, browser.matrix.comparisons);
  const receipt = path.join(mkdtempSync(path.join(tmpdir(), 'aurelia-reviewed-')), 'comparison.json');
  write(receipt, result);
  console.log('Verified dispatch sites across', result.comparisons.length, 'ordered pairs:', receipt);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const { positionals, values } = parseArgs({ options: {
    'require-freeze': { type: 'boolean' }, 'require-candidate': { type: 'boolean' },
  }, allowPositionals: true });
  assert.equal(positionals.length, 1, 'Provide browser.json from release-versions.mjs --browser');
  await main(positionals[0], values['require-freeze'], values['require-candidate']);
}
