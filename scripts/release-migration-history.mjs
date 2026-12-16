// Saved inputs only. Use a disposable mixed workspace from release-migration.mjs.
// Hold each checkpoint for the consumer's own inspection, e.g.
//   const h = migrationHistory(mixed); h.save('link'); h.save('pair'); h.save('link'); h.save('base');
// No product imports, proposed edits, browser predictions or arbitrary replacement text.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stageVersionWorkspace, versionPackages } from './release-workspace.mjs';

const seed = new URL('../fixtures/release-migration/', import.meta.url);
const inputs = ['tsconfig.json', 'src/app.html', 'src/app.ts', 'src/branches.ts', 'src/calls.js',
  'src/leaf.html', 'src/main.ts', 'src/views.d.ts'];
const versions = { alpha: '2.0.0-rc.1', beta: '2.0.0-rc.2' };
const link = 'id="bare" load="reports"';
const call = "bare() { return this.router.load('reports'); }";
const report = "{ id: 'branch-list', path: 'reports', component: BranchReport }";
const south = "{ path: 'new', component: Leaf },\n  " + report;
// Anchor both the insertion and its reversal to South, even when both branches agree.
const southEnd = report + ",\n] })\n@customElement({ name: 'south-layout'";
const matched = "{ id: 'reports', path: 'archive', component: BranchArchive },\n  " + southEnd;
const edits = {
  link: ['app.html', link, 'id="bare" load="route: reports"'],
  call: ['app.ts', call, "bare() { return this.router.load({ component: 'reports' }); }"],
  path: ['app.html', link, 'id="bare" load="archive"'],
  pathCall: ['app.ts', call, "bare() { return this.router.load('archive'); }"],
  wrong: ['app.html', link, 'id="bare" load="route: report-list"'],
  wrongCall: ['app.ts', call, "bare() { return this.router.load({ component: 'report-list' }); }"],
  leaf: ['leaf.html', 'id="parent" load="../reports"', 'id="parent" load="route: ../reports"'],
  sibling: ['branches.ts', "sibling() { return this.local.load('../reports'); }",
    "sibling() { return this.local.load({ component: '../reports' }); }"],
  south: ['branches.ts', south, south.replace("path: 'reports'", "path: 'exports'")],
  matched: ['branches.ts', southEnd, matched],
  dissent: ['branches.ts', matched, matched.replace("id: 'reports'", "id: 'records'")],
  label: ['app.html', '>Outside</a>', '>Offsite</a>'],
  named: ['app.html', '<au-viewport></au-viewport>', '<au-viewport name="main"></au-viewport>'],
  moved: ['app.ts', "id: 'reports', path: 'archive'", "id: 'reports', path: 'vault'"],
};
const states = {
  base: [], link: ['link'], call: ['call'], pair: ['link', 'call'],
  path: ['path'], pathCall: ['pathCall'], pathPair: ['path', 'pathCall'],
  wrong: ['wrong'], wrongPair: ['wrong', 'wrongCall'],
  leaf: ['leaf'], sibling: ['sibling'], south: ['south'], named: ['named'],
  matched: ['matched'], dissent: ['matched', 'dissent'],
  dissentLabel: ['matched', 'dissent', 'label'], matchedLabel: ['matched', 'label'],
  moved: ['moved'], movedPair: ['link', 'call', 'moved'], movedPathPair: ['path', 'pathCall', 'moved'],
};

function replaceOnce(text, before, after) {
  assert.equal(text.split(before).length, 2, 'Expected exactly one occurrence of ' + JSON.stringify(before));
  return text.replace(before, () => after);
}

function original(app, name) {
  const text = readFileSync(new URL(name, seed), 'utf8');
  return app === 'alpha' && name === 'src/app.ts'
    ? replaceOnce(text, "id: 'reports'", "id: 'records'") : text;
}

// An editable source-only workspace, without the qualification guide or browser controls.
// Callers own cleanup. For installed comparisons start from release-migration.mjs instead.
export function stageMigrationSources() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'saved review ')));
  const fixture = path.join(root, 'inputs');
  mkdirSync(path.join(fixture, 'src'), { recursive: true });
  try {
    for (const name of inputs) writeFileSync(path.join(fixture, name), original('beta', name));
    const { alphaRoot, betaRoot } = stageVersionWorkspace(root, {
      alpha: { fixture, version: versions.alpha }, beta: { fixture, version: versions.beta },
    });
    writeFileSync(path.join(alphaRoot, 'src/app.ts'), original('alpha', 'src/app.ts'));
    return { root, alphaRoot, betaRoot };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

// This is an authored-input digest, not a package integrity or installation check.
function snapshot(root) {
  const files = Object.create(null);
  function visit(dir) {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.name === 'node_modules' && ['', 'apps/alpha', 'apps/beta'].includes(dir)) continue;
      const name = path.posix.join(dir, entry.name);
      const file = path.join(root, name);
      if (entry.isDirectory()) visit(name);
      else {
        assert(entry.isFile() && lstatSync(file).nlink === 1, 'Expected private file: ' + name);
        files[name] = sha(readFileSync(file));
      }
    }
  }
  visit('');
  return { ...files };
}
const sha = value => createHash('sha256').update(value).digest('hex');
const delta = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => a[k] !== b[k]).sort();

export function migrationHistory(mixed) {
  const root = realpathSync(mixed);
  for (const [app, version] of Object.entries(versions)) {
    const pkg = JSON.parse(readFileSync(path.join(root, 'apps', app, 'package.json'), 'utf8'));
    for (const name of versionPackages) assert.equal(pkg.dependencies[name], version, app + ': ' + name);
  }
  const base = snapshot(root);
  for (const app of Object.keys(versions)) {
    const prefix = 'apps/' + app + '/';
    for (const name of inputs) {
      assert.equal(base[prefix + name], sha(original(app, name)), 'Unexpected initial input: ' + prefix + name);
    }
  }

  let state = 'base', expected = base;
  function inspect() {
    const files = snapshot(root);
    const tree = sha(JSON.stringify(Object.keys(files).sort().map(key => [key, files[key]])));
    return { files, tree, changed: delta(base, files), unexpected: delta(expected, files) };
  }

  function save(next) {
    assert(Object.hasOwn(states, next), 'Unknown migration checkpoint: ' + next);
    const toggled = Object.keys(edits).filter(key => states[state].includes(key) !== states[next].includes(key));
    assert.equal(toggled.length, 1, 'Save or reverse exactly one change at a time.');
    const [key] = toggled, [file, before, after] = edits[key];
    const touched = 'apps/beta/src/' + file;
    const dest = path.join(root, touched);
    assert.deepEqual(inspect().unexpected, [], 'Saved workspace changed outside the history.');
    const text = readFileSync(dest, 'utf8');
    assert.equal(sha(text), expected[touched], 'Input changed while reading ' + touched);
    const changed = states[next].includes(key)
      ? replaceOnce(text, before, after) : replaceOnce(text, after, before);
    writeFileSync(dest, changed);
    expected = next === 'base' ? base : { ...expected, [touched]: sha(changed) };
    const result = inspect();
    assert.deepEqual(result.unexpected, [], 'Unexpected post-save file delta.');
    state = next;
    return { state, touched, ...result };
  }
  return { inspect, save };
}
