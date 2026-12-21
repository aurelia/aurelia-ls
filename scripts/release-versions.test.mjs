// Cheap controls for the opt-in matrix, not a substitute for npm and browser qualification.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { activeControls, assertRuns, checkPublishedPackage, nativeMatrix, nativePlan } from './release-versions-matrix.mjs';
import { checkConsumer, inspectPacket } from './release-versions-intake.mjs';
import { candidateProfile, checkCensus, checkEntries, checkFreeze, packageDelta, published } from './release-versions-targets.mjs';
import {
  candidateReference, checkFrozenPackage, freezeOverrides, freezeProfile, freezeReference, localInput, readFreeze,
} from './release-versions-freeze.mjs';
import { checkShift, stageDispatch } from './release-versions-dispatch.mjs';
import { checkComparison, checkDirections, checkMutableWatch, checkOwners } from './release-versions-compare.mjs';

const versions = Object.values(published);
const digest = value => createHash('sha256').update(value).digest('hex');
const owner = '@aurelia/plugin-conventions';
const files = ['dist/cjs/index.cjs', 'dist/esm/index.mjs', 'dist/esm/index.dev.mjs', 'dist/types/index.d.ts', 'index.d.mts'];

const census = () => JSON.parse(readFileSync(new URL('./release-census.json', import.meta.url), 'utf8'));

test('the external census, not the set of runs, defines the published endpoints', () => {
  const plan = nativePlan(census());
  const apps = Object.fromEntries(plan.labels.map(key => [key, {}]));
  assertRuns(plan, apps);
  assert.throws(() => assertRuns(plan, {}), /Incomplete/);
  assert.throws(() => assertRuns(nativePlan(census(), ['corrected']), apps), /Incomplete/);
  assert.throws(() => assertRuns(plan, { ...apps, rc3: {} }), /unexpected/);
  delete apps.shadow;
  assert.throws(() => assertRuns(plan, apps), /Incomplete/);
  const c = census();
  c.releases['2.0.0-rc.3'] = {};
  assert.throws(() => nativePlan(c), /RC census/);
  delete c.releases['2.0.0-rc.3'];
  delete c.releases[versions[0]].packages[owner];
  assert.throws(() => nativePlan(c), /Missing package/);
});

test('the offline audit covers packages outside the browser fixture and their dependency pins', () => {
  const name = '@aurelia/validation';
  const corrupt = mutate => {
    const data = census();
    mutate(data.releases[versions[1]].packages);
    return () => nativePlan(data);
  };
  assert.throws(corrupt(packages => { delete packages[name]; }), /Missing package/);
  assert.throws(corrupt(packages => { packages[name].gitHead = '0'.repeat(40); }), /validation/);
  assert.throws(corrupt(packages => {
    packages['@aurelia/runtime'].manifest.dependencies['@aurelia/kernel'] = versions[0];
  }), /Unexpected framework dependency/);
});

test('changing every apparent witness does not rewrite a reviewed publication or preview', () => {
  const dropped = census();
  for (const release of Object.values(dropped.releases)) delete release.packages['@aurelia/babel-jest'];
  assert.throws(() => nativePlan(dropped), /Changed public release record/);
  const retagged = census();
  const rc = retagged.releases[versions[1]];
  rc.revision = 'b'.repeat(40);
  for (const pkg of Object.values(rc.packages)) pkg.gitHead = rc.revision;
  assert.throws(() => checkCensus(retagged, { discovery: true }), /Changed public release record/);
  const drift = census();
  const row = drift.releases[versions[0]].packages.aurelia;
  row.manifest.exports['.'] = Object.fromEntries(Object.entries(row.manifest.exports['.']).reverse());
  assert.throws(() => nativePlan(drift), /Changed public release record/);
  const preview = freezeReference();
  preview.packages[owner].files['dist/esm/index.mjs'] = digest('modified');
  assert.throws(() => checkFreeze(preview), /Changed freeze ledger/);
});

test('release discovery reports missing heads and changed package sets without authorizing another target', () => {
  const data = census();
  const version = '2.0.0-rc.3';
  const next = data.releases[version] = JSON.parse(JSON.stringify(data.releases[versions[2]]).replaceAll(versions[2], version));
  delete next.packages['@aurelia/babel-jest'];
  delete next.packages.aurelia.gitHead;
  const [discovery] = checkCensus(data, { discovery: true });
  assert.equal(discovery.version, version);
  assert.deepEqual(discovery.missingGitHead, ['aurelia']);
  assert.deepEqual(discovery.removed, ['@aurelia/babel-jest']);
  assert.throws(() => nativePlan(data), /RC census/);
  next.packages.aurelia.gitHead = 'f'.repeat(40);
  assert.throws(() => checkCensus(data, { discovery: true }), /Conflicting gitHead/);
});

test('a root declaration wrapper and a tooling subpath are both part of release intake', () => {
  const pin = freezeReference();
  for (const [name, file] of [['@aurelia/vite-plugin', 'index.d.mts'], [owner, 'dist/esm/node.mjs']]) {
    const { manifest, files } = pin.packages[name];
    assert.ok(checkEntries(name, manifest, files).some(entry => entry.file === file));
    delete files[file];
    assert.throws(() => checkEntries(name, manifest, files), /missing/);
  }
});

test('an offline handoff must agree on every importer, peer and condition, not just totals', () => {
  const version = versions[2];
  const app = { dependencies: {} };
  const manifest = { packages: {} };
  const source = { inventory: {}, changed: [] };
  const lock = { packages: { '': app, 'node_modules/vite': { version: '7.3.8' } } };
  const graph = { packages: {}, edges: [], versions: { vite: '7.3.8' } };
  const resolution = { resolutions: { production: {}, development: {} } };
  const root = 'node_modules/aurelia';
  const kernel = '@aurelia/kernel';
  const dependency = 'node_modules/' + kernel;
  for (const name of ['aurelia', kernel]) {
    const id = 'node_modules/' + name;
    const relativeFile = 'packs/' + name.split('/').at(-1) + '.tgz';
    const resolved = app.dependencies[name] = 'file:../' + relativeFile;
    const integrity = 'sender-' + name;
    const esmSha256 = digest(name);
    const dir = 'packages/' + name.split('/').at(-1);
    source.inventory[name] = { dir, version };
    manifest.packages[name] = { name, version, relativeFile, integrity, esmSha256, source: dir,
      exports: { types: './dist/types/index.d.ts', development: { import: './dist/esm/index.dev.mjs' },
        import: './dist/esm/index.mjs', require: './dist/cjs/index.cjs' } };
    lock.packages[id] = { version, integrity, resolved };
    graph.packages[id] = { name, version, integrity, resolved, esmSha256, dependencies: {} };
    const production = { import: id + '/dist/esm/index.mjs', require: id + '/dist/cjs/index.cjs' };
    resolution.resolutions.production[name] = production;
    resolution.resolutions.development[name] = { ...production, import: id + '/dist/esm/index.dev.mjs' };
  }
  lock.packages[root].dependencies = manifest.packages.aurelia.dependencies = { [kernel]: version };
  lock.packages[root].peerDependencies = manifest.packages.aurelia.peerDependencies = { vite: '^7' };
  graph.packages[root].dependencies[kernel] = dependency;
  graph.edges.push({ from: root, request: kernel, range: version, to: dependency, version, internal: true, peer: false },
    { from: root, request: 'vite', range: '^7', to: 'node_modules/vite', version: '7.3.8', internal: false, peer: true });
  const control = { manifest, source, app, lock, graph, resolution };
  assert.deepEqual(checkConsumer(control), {
    packages: 2, requests: 2, internalEdges: 1, externalEdges: 1, peers: [graph.edges[1]],
  });
  const altered = change => () => {
    const variant = structuredClone(control);
    change(variant);
    checkConsumer(variant);
  };
  assert.throws(altered(({ graph }) => graph.edges[1] = graph.edges[0]), /Duplicate importer/);
  assert.throws(altered(({ graph }) => graph.edges[1].version = '8.0.0'), /Importer edges/);
  assert.throws(altered(({ graph }) => graph.edges[0].to = root), /Importer edges/);
  assert.throws(altered(({ lock }) => lock.packages[root].link = true), /locator/);
  assert.throws(altered(({ lock }) => lock.packages['node_modules/vite'].link = true), /consumer dependency/);
  assert.throws(altered(({ app }) => app.overrides = { vite: '6.0.0' }), /overrides/);
  assert.throws(altered(({ lock }) => lock.packages[''] = { ...app, devDependencies: { vite: '6.0.0' } }), /tool requests/);
  assert.throws(altered(({ app, graph }) => {
    app.devDependencies = { vite: '^7' };
    delete graph.versions.vite;
  }), /Missing consumer tool/);
  assert.throws(altered(({ lock }) => lock.packages[root + '/' + dependency] = lock.packages[dependency]), /instance/);
  assert.throws(altered(({ lock }) => lock.packages[dependency].integrity = 'other'), /integrity/);
  assert.throws(altered(({ resolution }) => resolution.resolutions.development = resolution.resolutions.production),
    /ordered exports/);
});

test('the packet needs an independent digest before any path in it can be used', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'version-handoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'manifest.json'), 'not even JSON');
  assert.throws(() => inspectPacket(dir, digest('different')), /independent manifest/);
  const pin = freezeReference();
  const renamed = JSON.stringify({ ...pin, kind: 'local-unreleased-framework-preview', rev: '5'.repeat(40) });
  writeFileSync(path.join(dir, 'manifest.json'), renamed);
  assert.throws(() => inspectPacket(dir, digest(renamed)), /reuse the freeze/);
  const repurposed = JSON.stringify({ ...JSON.parse(renamed), label: candidateProfile });
  writeFileSync(path.join(dir, 'manifest.json'), repurposed);
  assert.throws(() => inspectPacket(dir, digest(repurposed)), /reuse the candidate/);
  const different = JSON.stringify({ ...JSON.parse(renamed), label: 'private-test' });
  writeFileSync(path.join(dir, 'manifest.json'), different);
  assert.throws(() => inspectPacket(dir, digest(different), pin), /Different reviewed source rev/);
});

test('a shared entry is not authority for an entire frozen archive or its alternate conditions', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'freeze-owner-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pin = freezeReference();
  const released = census().releases[versions[2]].packages.aurelia;
  const frozen = pin.packages.aurelia;
  assert.equal(frozen.version, released.version);
  assert.equal(frozen.files['dist/esm/index.mjs'], released.files['dist/esm/index.mjs']);
  assert.notEqual(frozen.integrity, released.integrity);
  const item = { name: 'aurelia', version: frozen.version, integrity: released.integrity,
    resolved: 'file:repacked.tgz', esmSha256: released.files['dist/esm/index.mjs'] };
  assert.throws(() => checkFrozenPackage(pin, dir, item), /Wrong freeze integrity/);

  const preview = path.join(dir, 'preview.json');
  writeFileSync(preview, JSON.stringify({ ...pin, label: 'master-af62886741' }));
  assert.throws(() => readFreeze(preview), /Wrong preview label/);
  const missing = { ...pin, packages: { ...pin.packages } };
  delete missing.packages[owner];
  writeFileSync(preview, JSON.stringify(missing));
  assert.throws(() => readFreeze(preview), /package set/);
  assert.throws(() => freezeOverrides({ overrides: {} }, 'freezeTools'), /Missing frozen archive/);
  const overrides = Object.fromEntries(Object.keys(pin.packages).map(name => [name, 'file:' + name]));
  assert.deepEqual(Object.keys(freezeOverrides({ overrides }, 'freezeTools')).sort(),
    ['@aurelia/plugin-conventions', '@aurelia/vite-plugin']);
  const first = Object.keys(pin.packages)[0];
  const { files, ...pkg } = pin.packages[first];
  const fake = path.join(dir, 'wrong.tgz');
  writeFileSync(fake, 'not a frozen archive');
  writeFileSync(preview, JSON.stringify({
    ...pin, kind: 'local-unreleased-framework-preview', notPublishedRc2: true,
    packages: { ...pin.packages, [first]: {
      ...pkg, name: first, file: fake, esmSha256: files['dist/esm/index.mjs'],
      cjsSha256: files['dist/cjs/index.cjs'], typesSha256: files['dist/types/index.d.ts'],
    } },
  }));
  assert.throws(() => readFreeze(preview), error => error.message.includes(first));
});

test('same manifest and lock, but changed or partial files cannot qualify', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'version-pin-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = census();
  const pin = c.releases[versions[1]].packages[owner];
  // Synthetic bytes, real package edge. Distinguish declaration, development,
  // build and production file changes without fetching or executing packages.
  pin.files = Object.fromEntries(files.map(file => [file, digest(file)]));
  const imported = { types: './index.d.mts', default: './dist/esm/index.mjs' };
  pin.manifest.exports = { import: imported, default: './dist/cjs/index.cjs' };
  const pkg = { name: owner, version: pin.version, resolved: pin.tarball, integrity: pin.integrity,
    esmSha256: pin.files['dist/esm/index.mjs'] };
  const manifest = { name: pkg.name, version: pkg.version, ...pin.manifest };
  const write = (file, contents) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), contents);
  };
  write('package.json', JSON.stringify(manifest));
  for (const file of files) write(file, file);
  const check = () => checkPublishedPackage(c, dir, pkg);
  check();
  for (const file of files) {
    write(file, 'replaced');
    assert.throws(check, /Installed file differs from RC census/);
    write(file, file);
    check();
  }
  assert.throws(() => checkPublishedPackage(c, dir, { ...pkg, integrity: 'sha512-else' }), /Archive integrity/);
  write('package.json', JSON.stringify({ ...manifest, exports: { default: './dist/cjs/index.cjs', import: imported } }));
  assert.throws(check, /Changed exports/);
  write('package.json', JSON.stringify({ ...manifest, browser: './other.mjs' }));
  assert.throws(check, /Changed browser/);
  write('package.json', JSON.stringify(manifest));
  rmSync(path.join(dir, 'dist/esm/index.dev.mjs'));
  assert.throws(check, /Different dist JavaScript set/);
});

function comparisonInputs() {
  const row = value => ({
    typecheck: { exit: 0 },
    dispatch: Object.fromEntries(['original', 'tracking', 'explicit'].map(phase => [phase, {
      edited: { badge: 'control' }, payload: { driver: 'Jordan' },
    }])),
    active: Object.fromEntries(activeControls.map(key => [key, key === 'compose' ? value : 'control'])),
    disabled: { conventions: 1 }, excluded: { conventions: 2 },
    routed: { panel: 'peer', states: [1], links: { Bare: 'A', Explicit: 'A', Path: 'B' } },
  });
  return { rc0: row(1), rc1: row(2), rc2: row(1), shadow: row(2),
    skew: { routed: { startupError: 'AUR0016:InterfaceSymbol<INode>' } } };
}

test('direct comparison is not the union of adjacent changes and a missing reading is not unchanged', () => {
  const plan = nativePlan(census());
  const runs = comparisonInputs();
  const { comparisons } = nativeMatrix(plan, runs);
  assert.deepEqual(comparisons, versions.flatMap(from => versions.map(to => ({
    from, to, changed: (from === versions[1]) !== (to === versions[1]) ? ['active.compose'] : [],
  }))));
  delete runs.rc0.active.compose;
  assert.throws(() => nativeMatrix(plan, runs), /Missing native observation: rc0 active.compose/);
});

test('freeze adds seven directed cells, never RC.2 again, a historical overlay or the tooling-only control', () => {
  const input = freezeReference();
  const plan = nativePlan(census(), ['corrected'], input);
  const runs = comparisonInputs();
  runs.corrected = {};
  runs.freeze = structuredClone(runs.rc2);
  runs.freezeTools = structuredClone(runs.rc2);
  runs.freeze.revision = input.rev;
  runs.freezeTools.revision = null;
  for (const [label, app] of Object.entries(runs)) {
    if (!['rc0', 'rc1', 'rc2', 'freeze', 'freezeTools'].includes(label)) continue;
    app.stops = { itinerary: { states: label === 'freeze' ? 'fresh' : 'stale' }, continuous: { states: 'fresh' } };
    if (!['rc2', 'freeze', 'freezeTools'].includes(label)) continue;
    app.routed.links.Bare = { href: '/reports' };
    app.repair = { proof: { sourceSha256: digest('same repair') }, direct: ['/archive', 'Archive'],
      bookmark: { issued: '/reports', arrival: label === 'freeze' ? ['/reports', 'Report'] : ['/archive', 'Archive'] },
      panel: ['Review', 'Stamped'], links: {} };
    app.restored = app.routed;
  }
  runs.freeze.active.conventions = runs.freezeTools.active.conventions = 'frozen tooling';
  runs.freeze.active.counts = 'fresh';
  const matrix = nativeMatrix(plan, runs);
  const keys = [...versions, freezeProfile];
  const { comparisons } = matrix;
  assert.deepEqual(comparisons.map(pair => [pair.from, pair.to]), keys.flatMap(a => keys.map(b => [a, b])));
  assert.equal(comparisons.filter(p => p.from === freezeProfile || p.to === freezeProfile).length, 7);
  assert.equal(matrix.endpoints.at(-1).version, versions[2]);
  assert.deepEqual(comparisons.at(-1).changed, []);
  const wrong = comparisons.map(p => ({ ...p, to: p.to === freezeProfile ? versions[2] : p.to }));
  assert.throws(() => checkDirections(wrong, comparisons), /Missing or unexpected comparison/);
  const bookmark = runs.freeze.repair.bookmark;
  runs.freeze.repair.bookmark = runs.rc2.repair.bookmark;
  assert.throws(() => nativeMatrix(plan, runs), /Report/);
  runs.freeze.repair.bookmark = bookmark;
  assert.throws(() => assertRuns(plan, { ...runs, extra: runs.freeze }), /unexpected/);
  runs.freezeTools.active.counts = 'fresh';
  assert.throws(() => nativeMatrix(plan, runs));
  delete runs.freeze;
  assert.throws(() => nativeMatrix(plan, runs), /Incomplete/);
});

test('a candidate must carry its own identity, archives, runtime and mixed tooling controls', t => {
  const previous = freezeReference(), candidate = candidateReference();
  const changed = ['@aurelia/fetch-client', '@aurelia/router', '@aurelia/runtime', '@aurelia/runtime-html'];
  const delta = packageDelta(previous.packages, candidate.packages);
  assert.deepEqual(delta.changed, changed);
  assert.deepEqual(delta.changedExports, []);
  assert.deepEqual(delta.changedDeclarations, {});
  assert.deepEqual(Object.keys(delta.changedJavaScript), changed);
  for (const files of Object.values(delta.changedJavaScript)) assert.equal(files.length, 4);
  const plan = nativePlan(census(), [], candidate);
  assert.deepEqual(plan.labels.slice(-2), ['candidate', 'candidateTools']);
  const prior = nativePlan(census(), [], previous);
  assert.throws(() => assertRuns(plan, Object.fromEntries(prior.labels.map(label => [label, {}]))), /Incomplete/);
  const overrides = Object.fromEntries(Object.keys(candidate.packages).map(name => [name, 'file:' + name]));
  assert.deepEqual(Object.keys(freezeOverrides({ overrides }, 'candidateTools')).sort(),
    ['@aurelia/plugin-conventions', '@aurelia/vite-plugin']);
  const dir = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'version-candidate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'preview.json');
  writeFileSync(file, JSON.stringify(candidate));
  assert.throws(() => localInput({ freeze: file }), /Wrong preview label/);
  writeFileSync(file, JSON.stringify(previous));
  assert.throws(() => localInput({ candidate: file }), /Wrong preview label/);
  assert.throws(() => localInput({ freeze: file, candidate: file }), /separate runs/);
  const forged = { ...candidate, packages: { ...candidate.packages, [changed[0]]: previous.packages[changed[0]] } };
  assert.throws(() => nativePlan(census(), [], forged), /candidate ledger/);
});

test('a linked JS edit can be isolated from the row fix, and both can be undone', t => {
  const dispatch = stageDispatch(realpathSync(tmpdir()));
  t.after(() => dispatch.dispose());
  const read = () => ({
    script: readFileSync(dispatch.entry, 'utf8'),
    template: readFileSync(path.join(dispatch.root, 'node_modules/@dispatch/shift/shift.html'), 'utf8'),
  });
  const before = read();
  assert.match(before.script, /\/\*\* @readonly \*\/\r?\n {2}observation = resolve\(IObservation\);/);
  dispatch.save('mutable');
  assert.deepEqual(read(), { ...before, script: before.script.replace(/ {2}\/\*\* @readonly \*\/\r?\n/, '') });
  dispatch.save('original');
  assert.deepEqual(read(), before);
  dispatch.save('tracking');
  assert.deepEqual(read(), { ...before, script: before.script.replace('immediate: false', 'immediate: true') });
  const tracking = read();
  dispatch.save('explicit');
  assert.equal(read().script, tracking.script);
  assert.match(read().template, /value.two-way="trip\.destination"/);
  dispatch.save('original');
  assert.deepEqual(read(), before);
});

test('a plausible RC.2 display does not certify the write to the second trip', () => {
  const screen = {
    initial: { driver: 'Alex', badge: 'Driver saved', stops: ['North', 'South'] },
    edited: { driver: 'Jordan', badge: 'Driver changed', stops: ['North', 'West'] },
    payload: { driver: 'Jordan', fallback: 'Central', trips: [{ destination: 'North' }, { destination: 'South' }] },
  };
  checkShift('rc2', 'original', screen);
  assert.throws(() => checkShift('unreviewed', 'original', screen), /Missing dispatch expectations/);
  assert.throws(() => checkShift('rc2', 'explicit', screen), /destination/);
  screen.payload.trips[1].destination = 'West';
  checkShift('rc2', 'explicit', screen);
});

test('static linked and relative controls differ only in the import, not in activation or the template', t => {
  const editor = stageDispatch(realpathSync(tmpdir()));
  t.after(() => editor.dispose());
  const main = () => readFileSync(editor.main, 'utf8');
  const lazy = main();
  const view = path.join(editor.root, 'vendor/shift/shift.html');
  const template = readFileSync(view, 'utf8');
  editor.start('linked');
  const linked = main();
  assert.match(linked, /^import \{ Shift \} from '@dispatch\/shift';/);
  assert.match(linked, /^await new Aurelia\(\).*component: Shift/m);
  editor.start('relative');
  assert.equal(main(), linked.replace('@dispatch/shift', '../vendor/shift/index.js'));
  assert.equal(readFileSync(view, 'utf8'), template);
  editor.start('lazy');
  assert.equal(main(), lazy);
  writeFileSync(editor.main, '// user edit');
  assert.throws(() => editor.start('linked'), /Unexpected edits/);
  assert.equal(main(), '// user edit');
});

test('the first-stop control changes only rendering lifetime and keeps a distinct live ticket', t => {
  const editor = stageDispatch(realpathSync(tmpdir()));
  t.after(() => editor.dispose());
  const template = () => readFileSync(path.join(editor.root, 'vendor/shift/shift.html'), 'utf8');
  const original = template();
  editor.start('linked');
  editor.save('itinerary');
  const before = template();
  assert.match(before, /if\.bind="expanded".*trips\[0\]\.destination/);
  assert.match(before, /show\.bind="expanded".*tickets\[0\]/);
  const source = readFileSync(editor.entry, 'utf8');
  editor.save('continuous');
  assert.equal(template(), before.replace('if.bind', 'show.bind'));
  assert.equal(readFileSync(editor.entry, 'utf8'), source);
  editor.save('original');
  assert.equal(template(), original);
});

test('the first-stop prediction must distinguish the stale screen even when both manifests are right', () => {
  const rule = 'array-index-resubscribe';
  const source = { filePath: 'shift.html', start: 5, end: 13 };
  const site = value => ({ observations: [{ ...source, rule, state: 'known', value }] });
  const report = { active: site('disabled'), proposed: site('enabled') };
  const assessment = { coverage: 'open', rows: [{
    rule, source, status: 'changed',
    before: 'Index 0: a restored item can be missed.',
    after: 'Index 0: the first listener refreshes on subscription.',
  }] };
  const stale = { stop: 'South', manifest: ['North', 'South'] };
  const fresh = { ...stale, stop: 'North' };
  const compare = (from, to) => checkComparison(rule, source, report, assessment, from, to);
  assert.equal(compare(stale, fresh).status, 'changed');
  assert.throws(() => compare(fresh, stale), /array-index-resubscribe/);
  assert.throws(() => compare(stale, stale), /array-index-resubscribe/);
  assert.throws(() => compare({ ...stale, stop: null }, fresh), /array-index-resubscribe/);
  assessment.rows[0].before = assessment.rows[0].after;
  assert.throws(() => compare(stale, fresh), /array-index-resubscribe/);
});

test('a different key, local or write cannot stand in for the dispatch repeat on either side', () => {
  const rule = 'repeat-object-reactivity';
  const file = new URL('../fixtures/release-versions/dispatch/vendor/shift/shift.html', import.meta.url);
  const pattern = '{ destination: depot } of trips';
  const start = readFileSync(file, 'utf8').indexOf(pattern);
  assert.ok(start >= 0);
  const source = { filePath: file.pathname, start, end: start + pattern.length };
  const trips = [{ destination: 'North' }, { destination: 'South' }];
  const outer = {
    value: 'no-row-locals', review: 'No row locals are created.',
    payload: { fallback: 'West', trips },
  };
  const local = {
    value: '["destination → depot"]', review: 'Projects destination → depot into reactive row locals. Assignment does not write back.',
    payload: { fallback: 'Central', trips },
  };
  const site = reading => ({ observations: [{ ...source, rule, state: 'known', value: reading.value }] });
  const compare = (left, right, coverage = 'open') => checkComparison(
    rule, source, { active: site(left), proposed: site(right) },
    { coverage, rows: [{
      rule, source, status: left === right ? 'unchanged' : 'changed', before: left.review, after: right.review,
    }] }, left, right);
  const forward = compare(outer, local);
  assert.deepEqual(forward.owners, ['@aurelia/expression-parser', '@aurelia/runtime', '@aurelia/runtime-html']);
  assert.deepEqual(compare(local, outer).active, forward.proposed);
  assert.equal(compare(local, local).status, 'unchanged');
  assert.equal(compare(outer, outer).status, 'unchanged');
  assert.throws(() => compare(local, local, 'complete'), /Overstated dispatch coverage/);
  for (const wrong of [
    { value: '["driver → depot"]', review: local.review.replace('destination', 'driver') },
    { value: '["destination → driver"]', review: local.review.replace('depot', 'driver') },
    { value: 'nullish-item:possible', review: 'Filter nullish items.' },
    { review: local.review.replace('does not write back', 'writes back') },
    { review: outer.review },
    { payload: { fallback: 'Central', trips: [trips[0], { destination: 'West' }] } },
  ]) {
    const broken = { ...local, ...wrong };
    // Even the self control has the same fault. No cross-pair equality test can catch it.
    for (const [from, to] of [[outer, broken], [broken, outer], [broken, broken]]) {
      assert.throws(() => compare(from, to), /repeat-object-reactivity/);
    }
  }
});

test('one verified compiler edge cannot vouch for a missing parser or a second runtime', () => {
  const rule = 'repeat-object-reactivity';
  const parent = tmpdir();
  const version = versions[2];
  const edge = name => ({
    name, kind: 'dependency', version, status: 'resolved',
    runtimeFile: path.join(parent, 'node_modules', name, 'dist/esm/index.mjs'),
    build: { state: 'matched', matches: [version] },
  });
  const runtime = edge('@aurelia/runtime');
  const parser = edge('@aurelia/expression-parser');
  const other = [runtime, edge('@aurelia/runtime-html'), edge('@aurelia/template-compiler')];
  const check = entries => checkOwners(rule, entries, { version }, parent);
  checkOwners('observation-watch-immediate', [runtime], { version }, parent);
  assert.throws(() => checkOwners('observation-watch-immediate', other.slice(1), { version }, parent), /Missing dispatch dependency/);
  check([...other, parser, runtime]);
  assert.throws(() => check([...other, { ...parser, kind: 'type' }]), /Missing dispatch dependency/);
  assert.throws(() => check([...other, parser, { ...runtime, runtimeFile: 'other/index.mjs' }]), /@aurelia\/runtime/);
  const preview = [...other, parser].map(input => ({
    ...input, build: { state: 'conflict', matches: input === runtime || input.name === '@aurelia/runtime-html'
      ? [freezeProfile] : [freezeProfile, candidateProfile] },
  }));
  checkOwners(rule, preview, { version, profile: freezeProfile }, parent);
  assert.throws(() => checkOwners(rule, preview, { version, profile: candidateProfile }, parent), /@aurelia\/runtime/);
  preview[0].build.matches = [version];
  assert.throws(() => checkOwners(rule, preview, { version, profile: freezeProfile }, parent), /@aurelia\/runtime/);
});

test('a count-preserving reversal, wrong location or missing self observation cannot certify a native site', () => {
  const rule = 'observation-watch-immediate';
  const source = { filePath: 'index.js', start: 5, end: 100 };
  const active = { observations: [{ ...source, rule, value: 'disabled', state: 'known' }] };
  const proposed = { observations: [{ ...source, rule, value: 'enabled', state: 'known' }] };
  const before = { edited: { badge: 'Driver saved' } };
  const after = { edited: { badge: 'Driver changed' } };
  const row = {
    rule, source, status: 'changed',
    before: 'Watch does not subscribe until run().',
    after: 'Watch subscribes at creation but skips the initial callback.',
  };
  const compare = (left, right, result = row) => checkComparison(
    rule, source, { active: left, proposed: right }, { coverage: 'open', rows: [result] }, before, after);
  assert.equal(compare(active, proposed).status, 'changed');
  assert.throws(() => compare(proposed, active), /observation-watch-immediate/);
  assert.throws(() => compare(active, proposed, { ...row, before: row.after, after: row.before }), /observation-watch-immediate/);
  assert.throws(() => compare(active, proposed, { ...row, ...source, source: null }), /observation-watch-immediate/);
  assert.throws(() => compare(active, proposed, { ...row, source: { ...source, filePath: 'other/index.js' } }), /observation-watch-immediate/);
  assert.throws(() => compare(active, proposed, { ...row, source: { ...source, end: 101 } }), /observation-watch-immediate/);
  const absent = { observations: [] };
  assert.throws(() => checkComparison(rule, source, { active: absent, proposed: absent },
    { rows: [{ ...row, status: 'unchanged' }] }, before, before), /Expected one/);
});

test('a plausible change can still describe a different target than the one installed', () => {
  const pairs = ['a', 'b'].flatMap(from => ['a', 'b'].map(to => {
    const status = from === to ? 'unchanged' : 'changed';
    return { from, to, watch: { active: from, proposed: to, status }, repeat: { active: from, proposed: to, status } };
  }));
  const native = pairs.map(({ from, to }) => ({
    from, to, changed: from === to ? [] : ['dispatch.original.edited.badge', 'dispatch.original.payload'],
  }));
  checkDirections(pairs, native);
  assert.throws(() => checkDirections(pairs.slice(1), native), /Missing or unexpected comparison/);
  pairs[1].repeat.status = 'unchanged';
  assert.throws(() => checkDirections(pairs, native), /dispatch\.original\.payload/);
  pairs[1].repeat.status = 'changed';
  pairs[1].repeat.proposed = 'other';
  assert.throws(() => checkDirections(pairs, native), /inconsistent target repeat/);
});

test('a same-label freeze must still explain the independently observed first stop', () => {
  const keys = [versions[2], freezeProfile];
  const native = keys.flatMap(from => keys.map(to => ({
    from, to, changed: from === to ? [] : ['stops.itinerary.states'],
  })));
  const match = { active: 'same', proposed: 'same', status: 'unchanged' };
  const pairs = native.map(({ from, to }) => ({
    from, to, watch: match, repeat: match,
    firstStop: { active: from, proposed: to, status: from === to ? 'unchanged' : 'changed' },
  }));
  checkDirections(pairs, native);
  pairs[2].firstStop = match;
  assert.throws(() => checkDirections(pairs, native), /stops\.itinerary\.states/);
  delete pairs[2].firstStop;
  assert.throws(() => checkDirections(pairs, native), /Missing firstStop evidence/);
});

test('a writable watch reference needs evidence of uncertainty on both sides, not silence or a match', () => {
  const rule = 'observation-watch-immediate';
  const source = { filePath: 'index.js', start: 5, end: 100 };
  const open = { observations: [{ ...source, rule, state: 'unknown' }] };
  const assessment = { coverage: 'open', rows: [{ rule, source, status: 'unknown' }] };
  const report = { active: open, proposed: open, changes: [], unchanged: [] };
  assert.equal(checkMutableWatch(source, report, assessment).status, 'unknown');
  assert.throws(() => checkMutableWatch(source, report, { ...assessment, coverage: 'complete' }), /Mutable watch coverage/);
  const known = { observations: [{ ...source, rule, state: 'known' }] };
  assert.throws(() => checkMutableWatch(source, { ...report, active: known }, assessment), /Mutable watch/);
  assert.throws(() => checkMutableWatch(source, { ...report, proposed: { observations: [] } }, assessment), /Expected one/);
  assert.throws(() => checkMutableWatch(source, { ...report, unchanged: open.observations }, assessment));
});
