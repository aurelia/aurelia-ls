// Opt-in npm qualification. Never use a package found in this repository as an app dependency.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { stageVersionApp, stageVersionWorkspace, versionPackages } from './release-workspace.mjs';
import { assertRuns, checkVersionPackage, nativePlan, published, revisions } from './release-versions-matrix.mjs';
import { freezeIdentity, freezeOverrides, localInput } from './release-versions-freeze.mjs';

const { values } = parseArgs({ options: {
  offline: { type: 'boolean' },
  browser: { type: 'boolean' },
  census: { type: 'string' },
  freeze: { type: 'string' }, candidate: { type: 'string' },
  master: { type: 'string' },
  redesign: { type: 'string' },
  corrected: { type: 'string' },
} });
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');
const census = values.census ?? new URL('./release-census.json', import.meta.url);
const censusSha256 = sha256(census);
const previews = Object.keys(revisions).filter(label => values[label] !== undefined);
const local = localInput(values);
const plan = nativePlan(read(census), previews, local?.pin);
const historical = new Map(previews.map(label => [label, candidate(label, values[label])]));

// Check the explicitly supplied test artifacts, not a way of identifying installed releases.
function candidate(label, file) {
  const { rev, packages } = read(file);
  assert.equal(rev, revisions[label], label);
  const overrides = {};
  for (const name of versionPackages) {
    const pack = packages[name];
    assert.ok(pack && path.isAbsolute(pack.file) && pack.file.endsWith('.tgz'), 'Missing tarball for ' + name);
    assert.equal(pack.version, '2.0.0-rc.2');
    assert.equal(sha256(pack.file), pack.sha256, name);
    overrides[name] = 'file:' + pack.file.replaceAll('\\', '/');
  }
  return { rev, packages, overrides };
}

function install(root, localFreeze = false) {
  const flags = ['--ignore-scripts', '--no-fund', '--no-audit', '--loglevel=error',
    values.offline ? '--offline' : '--prefer-offline'];
  const options = { cwd: root, windowsHide: true, stdio: 'inherit' };
  const npm = (...args) => {
    if (process.platform === 'win32') {
      const cli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
      execFileSync(process.execPath, [cli, ...args, ...flags], options);
    } else {
      execFileSync('npm', [...args, ...flags], options);
    }
  };
  if (!localFreeze) return npm('install');
  // npm may initially hoist Vite's Rollup 4 into pluginutils' optional
  // Rollup 1–3 peer slot. Resolve the saved lock again, then require a clean
  // replay without disabling peer checks or changing the manifest.
  const input = sha256(path.join(root, 'package.json'));
  npm('install', '--package-lock-only');
  npm('install', '--package-lock-only');
  const lock = path.join(root, 'package-lock.json');
  const before = sha256(lock);
  npm('ci');
  assert.equal(sha256(path.join(root, 'package.json')), input);
  assert.equal(sha256(lock), before);
}

function inspect(label, workspace, root, version, { preview, skew, shadow, overrides } = {}) {
  const lockFile = path.join(workspace, 'package-lock.json');
  const lock = read(lockFile).packages;
  const packages = {};
  // Follow each package's own dependencies, not just the first matching lockfile entry.
  function resolve(importer, name, expected) {
    const entry = createRequire(importer).resolve(name);
    const directory = path.resolve(path.dirname(entry), '../..');
    const id = relative(workspace, directory);
    const record = lock[id];
    assert.ok(record && !record.link && !id.startsWith('..') && !path.isAbsolute(id)
      && realpathSync(directory) === directory, 'External or linked package: ' + entry);
    assert.equal(record.version, expected, importer + ' -> ' + name);
    if (packages[id]) return id;
    const manifest = read(path.join(directory, 'package.json'));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, expected);
    assert.equal(entry, path.join(directory, 'dist/cjs/index.cjs'));
    const esm = path.join(directory, manifest.module);
    assert.equal(esm, path.join(directory, 'dist/esm/index.mjs'));
    const esmSha256 = sha256(esm);
    const { resolved, integrity } = record;
    assert.match(integrity, /^sha512-/);
    if (preview) {
      const pack = preview.packages[name];
      assert.match(resolved, /^file:/);
      assert.equal(integrity, 'sha512-' + createHash('sha512').update(readFileSync(pack.file)).digest('base64'));
      assert.equal(esmSha256, pack.esmSha256);
    }
    const dependencies = {};
    const pkg = packages[id] = { name, version: expected, resolved, integrity, esmSha256, dependencies };
    checkVersionPackage(plan, label, directory, pkg);
    for (const [dependency, request] of Object.entries(manifest.dependencies ?? {})) {
      if (dependency.startsWith('@aurelia/')) dependencies[dependency] = resolve(esm, dependency, request);
    }
    return id;
  }
  const direct = {};
  for (const name of versionPackages) {
    const importer = name === '@aurelia/vite-plugin' ? 'vite.config.ts' : 'src/main.ts';
    const target = overrides?.[name]?.startsWith('file:') ? version : overrides?.[name] ?? version;
    direct[name] = resolve(path.join(root, importer), name, target);
  }
  if (skew) {
    const router = packages[direct['@aurelia/router']];
    assert.notEqual(router.dependencies['@aurelia/runtime-html'], direct['@aurelia/runtime-html']);
  } else if (shadow) {
    for (const [owner, dependency] of [['runtime-html', 'template-compiler'], ['vite-plugin', 'plugin-conventions']]) {
      const selected = packages[direct['@aurelia/' + owner]].dependencies['@aurelia/' + dependency];
      assert.notEqual(selected, direct['@aurelia/' + dependency]);
      assert.equal(packages[selected].version, version);
    }
  } else {
    assert.equal(Object.keys(packages).length, versionPackages.length, 'Duplicate framework instance');
  }
  const revision = label === plan.local ? plan.pin.rev : preview?.rev ?? null;
  return { workspace, root, revision, version, lockSha256: sha256(lockFile), direct, packages };
}

const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia-versions-')));
const location = relative(realpathSync(path.resolve(import.meta.dirname, '..')), base);
assert.ok(location.startsWith('../') || path.isAbsolute(location), 'Use a temporary directory outside the checkout');
console.log('Version fixtures:', base);
const mixed = path.join(base, 'mixed');
const { alphaRoot, betaRoot } = stageVersionWorkspace(mixed, {
  alpha: { version: published.rc1 }, beta: { version: published.rc2 },
});
// Same files, unrelated root: declarations alone must not supply an installed version.
const missing = stageVersionApp(path.join(base, 'missing'), { version: '2.0.0-rc.2' });
const unresolved = createRequire(path.join(missing, 'src/main.ts'));
for (const name of versionPackages) {
  assert.throws(() => unresolved.resolve(name), { code: 'MODULE_NOT_FOUND' });
}
install(mixed);
const apps = {
  rc1: inspect('rc1', mixed, alphaRoot, published.rc1),
  rc2: inspect('rc2', mixed, betaRoot, published.rc2),
};
assert.notEqual(apps.rc1.direct['@aurelia/router'], apps.rc2.direct['@aurelia/router']);
for (const label of plan.labels) {
  if (label === 'rc1' || label === 'rc2') continue; // Already installed together.
  const preview = historical.get(label);
  const skew = label === 'skew';
  const shadow = label === 'shadow';
  const localFreeze = plan.local && (label === plan.local || label === plan.local + 'Tools');
  const version = published[label] ?? (shadow ? published.rc1 : published.rc2);
  const overrides = skew ? { '@aurelia/router': published.rc1 }
    : shadow ? { '@aurelia/template-compiler': published.rc2, '@aurelia/plugin-conventions': published.rc2 }
    : localFreeze ? freezeOverrides(local, label) : preview?.overrides;
  const root = stageVersionApp(path.join(base, label), { version, overrides });
  install(root, localFreeze);
  apps[label] = inspect(label, root, root, version, { preview, skew, shadow, overrides });
}
assertRuns(plan, apps);
const receipt = path.join(base, 'installed.json');
assert.equal(sha256(census), censusSha256, 'Release census changed during installation');
const identity = { censusSha256, ...(local && { [plan.local]: freezeIdentity(local.pin) }) };
writeFileSync(receipt, JSON.stringify({ node: process.version, ...identity, missing, apps }, null, 2) + '\n');
console.log('Verified', Object.keys(apps).join(', '), receipt);
if (values.browser) {
  const { verifyVersions } = await import('./release-versions-browser.mjs');
  await verifyVersions(apps, path.join(base, 'browser.json'), plan, { ...identity, installedSha256: sha256(receipt) });
  console.log('Verified installed browser outcomes and directed native comparisons.');
}
