// Cheap controls for the opt-in matrix, not a substitute for npm and browser qualification.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { activeControls, assertRuns, checkPublishedPackage, nativeMatrix, nativePlan } from './release-versions-matrix.mjs';
import { checkShift, stageDispatch } from './release-versions-dispatch.mjs';
import { checkComparison, checkDirections, checkMutableWatch } from './release-versions-compare.mjs';

const versions = ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'];
const digest = value => createHash('sha256').update(value).digest('hex');
const owner = '@aurelia/plugin-conventions';
const files = ['dist/cjs/index.cjs', 'dist/esm/index.mjs', 'dist/esm/index.dev.mjs', 'dist/types/index.d.ts'];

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

test('same manifest and lock, but changed or partial files cannot qualify', t => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'version-pin-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = census();
  const pin = c.releases[versions[1]].packages[owner];
  // Synthetic bytes, real package edge. Distinguish declaration, development,
  // build and production file changes without fetching or executing packages.
  pin.files = Object.fromEntries(files.map(file => [file, digest(file)]));
  pin.manifest.exports = { import: './dist/esm/index.mjs', default: './dist/cjs/index.cjs' };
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
  write('package.json', JSON.stringify({ ...manifest, exports: { default: './dist/cjs/index.cjs', import: './dist/esm/index.mjs' } }));
  assert.throws(check, /Changed exports/);
  write('package.json', JSON.stringify({ ...manifest, browser: './other.mjs' }));
  assert.throws(check, /Changed browser/);
  write('package.json', JSON.stringify(manifest));
  rmSync(path.join(dir, 'dist/esm/index.dev.mjs'));
  assert.throws(check, /Different dist JavaScript set/);
});

test('direct comparison is not the union of adjacent changes and a missing reading is not unchanged', () => {
  const plan = nativePlan(census());
  const row = value => ({
    typecheck: { exit: 0 },
    dispatch: Object.fromEntries(['original', 'tracking', 'explicit'].map(phase => [phase, {
      edited: { badge: 'control' }, payload: { driver: 'Jordan' },
    }])),
    active: Object.fromEntries(activeControls.map(key => [key, key === 'compose' ? value : 'control'])),
    disabled: { conventions: 1 }, excluded: { conventions: 2 },
    routed: { panel: 'peer', states: [1], links: { Bare: 'A', Explicit: 'A', Path: 'B' } },
  });
  const runs = { rc0: row(1), rc1: row(2), rc2: row(1), shadow: row(2),
    skew: { routed: { startupError: 'AUR0016:InterfaceSymbol<INode>' } } };
  const { comparisons } = nativeMatrix(plan, runs);
  assert.deepEqual(comparisons, versions.flatMap(from => versions.map(to => ({
    from, to, changed: (from === versions[1]) !== (to === versions[1]) ? ['active.compose'] : [],
  }))));
  delete runs.rc0.active.compose;
  assert.throws(() => nativeMatrix(plan, runs), /Missing native observation: rc0 active.compose/);
});

test('a linked JS edit can be isolated from the row fix, and both can be undone', t => {
  const dispatch = stageDispatch(realpathSync(tmpdir()));
  t.after(() => dispatch.dispose());
  const read = () => ({
    script: readFileSync(dispatch.entry, 'utf8'),
    template: readFileSync(path.join(dispatch.root, 'node_modules/@dispatch/shift/shift.html'), 'utf8'),
  });
  const before = read();
  assert.match(before.script, /\/\*\* @readonly \*\/\r?\n  observation = resolve\(IObservation\);/);
  dispatch.save('mutable');
  assert.deepEqual(read(), { ...before, script: before.script.replace(/  \/\*\* @readonly \*\/\r?\n/, '') });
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

test('a count-preserving reversal, wrong location or missing self observation cannot certify a native site', () => {
  const rule = 'observation-watch-immediate';
  const source = { filePath: 'index.js', start: 5, end: 100 };
  const active = { observations: [{ ...source, rule, value: 'disabled', state: 'known' }] };
  const proposed = { observations: [{ ...source, rule, value: 'enabled', state: 'known' }] };
  const before = { edited: { badge: 'Driver saved' } };
  const after = { edited: { badge: 'Driver changed' } };
  const row = { rule, source, status: 'changed', before: 'old', after: 'new' };
  const compare = (left, right, result = row) => checkComparison(
    rule, source, { active: left, proposed: right }, { rows: [result] }, before, after);
  assert.equal(compare(active, proposed).status, 'changed');
  assert.throws(() => compare(proposed, active), /observation-watch-immediate/);
  assert.throws(() => compare(active, proposed, { ...row, source: { ...source, end: 101 } }), /observation-watch-immediate/);
  const absent = { observations: [] };
  assert.throws(() => checkComparison(rule, source, { active: absent, proposed: absent },
    { rows: [{ ...row, status: 'unchanged' }] }, before, before), /Expected one/);
});

test('a plausible change can still describe a different target than the one installed', () => {
  const pairs = ['a', 'b'].flatMap(from => ['a', 'b'].map(to => ({
    from, to, watch: { active: from, proposed: to }, repeat: { active: from, proposed: to },
  })));
  const native = pairs.map(({ from, to }) => ({ from, to }));
  checkDirections(pairs, native);
  assert.throws(() => checkDirections(pairs.slice(1), native), /Missing or unexpected comparison/);
  pairs[1].repeat.proposed = 'other';
  assert.throws(() => checkDirections(pairs, native), /inconsistent target repeat/);
});

test('a writable watch reference needs evidence of uncertainty on both sides, not silence or a match', () => {
  const rule = 'observation-watch-immediate';
  const source = { filePath: 'index.js', start: 5, end: 100 };
  const open = { observations: [{ ...source, rule, state: 'unknown' }] };
  const assessment = { rows: [{ rule, source, status: 'unknown' }] };
  const report = { active: open, proposed: open, changes: [], unchanged: [] };
  assert.equal(checkMutableWatch(source, report, assessment).status, 'unknown');
  const known = { observations: [{ ...source, rule, state: 'known' }] };
  assert.throws(() => checkMutableWatch(source, { ...report, active: known }, assessment), /Mutable watch/);
  assert.throws(() => checkMutableWatch(source, { ...report, proposed: { observations: [] } }, assessment), /Expected one/);
  assert.throws(() => checkMutableWatch(source, { ...report, unchanged: open.observations }, assessment));
});
