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

const { values } = parseArgs({ options: {
  offline: { type: 'boolean' },
  browser: { type: 'boolean' },
  master: { type: 'string' },
  redesign: { type: 'string' },
  corrected: { type: 'string' },
} });
const revisions = {
  master: 'af62886741e5f4fbf6a7ca386565c163cd03e374',
  redesign: '1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423',
  corrected: 'a46dfd25650105672933a1769d71f0c33fce3a5c',
};
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');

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

function install(root) {
  const args = ['install', '--ignore-scripts', '--no-fund', '--no-audit', '--loglevel=error',
    values.offline ? '--offline' : '--prefer-offline'];
  const options = { cwd: root, windowsHide: true, stdio: 'inherit' };
  if (process.platform === 'win32') {
    const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    execFileSync(process.execPath, [npm, ...args], options);
  } else {
    execFileSync('npm', args, options);
  }
}

function inspect(workspace, root, version, { preview, skew, shadow, overrides } = {}) {
  const lockFile = path.join(workspace, 'package-lock.json');
  const lock = read(lockFile).packages;
  const packages = {};
  // Follow each package's own dependencies, not just the first matching lockfile entry.
  function resolve(importer, name, expected) {
    const entry = createRequire(importer).resolve(name);
    const directory = path.resolve(path.dirname(entry), '../..');
    const id = relative(workspace, directory);
    const record = lock[id];
    assert.ok(record && !record.link && !id.startsWith('..'), 'External or linked package: ' + entry);
    assert.equal(record.version, expected, importer + ' -> ' + name);
    if (packages[id]) return id;
    const manifest = read(path.join(directory, 'package.json'));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, expected);
    const esm = path.join(directory, manifest.module);
    const esmSha256 = sha256(esm);
    const { resolved, integrity } = record;
    assert.match(integrity, /^sha512-/);
    if (preview) {
      const pack = preview.packages[name];
      assert.match(resolved, /^file:/);
      assert.equal(integrity, 'sha512-' + createHash('sha512').update(readFileSync(pack.file)).digest('base64'));
      assert.equal(esmSha256, pack.esmSha256);
    } else {
      assert.ok(resolved.startsWith('https://registry.npmjs.org/' + name + '/-/'), resolved);
    }
    const dependencies = {};
    packages[id] = { name, version: expected, resolved, integrity, esmSha256, dependencies };
    for (const [dependency, request] of Object.entries(manifest.dependencies ?? {})) {
      if (dependency.startsWith('@aurelia/')) dependencies[dependency] = resolve(esm, dependency, request);
    }
    return id;
  }
  const direct = {};
  for (const name of versionPackages) {
    const importer = name === '@aurelia/vite-plugin' ? 'vite.config.ts' : 'src/main.ts';
    const target = preview ? version : overrides?.[name] ?? version;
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
  return { workspace, root, revision: preview?.rev ?? null, lockSha256: sha256(lockFile), direct, packages };
}

const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia-versions-')));
assert.ok(relative(path.resolve(import.meta.dirname, '..'), base).startsWith('..') ||
  path.isAbsolute(path.relative(import.meta.dirname, base)), 'Use a temporary directory outside the checkout');
console.log('Version fixtures:', base);
const mixed = path.join(base, 'mixed');
const { alphaRoot, betaRoot } = stageVersionWorkspace(mixed);
// Same files, unrelated root: declarations alone must not supply an installed version.
const missing = stageVersionApp(path.join(base, 'missing'), { version: '2.0.0-rc.2' });
const unresolved = createRequire(path.join(missing, 'src/main.ts'));
for (const name of versionPackages) {
  assert.throws(() => unresolved.resolve(name), { code: 'MODULE_NOT_FOUND' });
}
install(mixed);
const apps = {
  rc1: inspect(mixed, alphaRoot, '2.0.0-rc.1'),
  rc2: inspect(mixed, betaRoot, '2.0.0-rc.2'),
};
assert.notEqual(apps.rc1.direct['@aurelia/router'], apps.rc2.direct['@aurelia/router']);
for (const label of ['rc0', 'skew', 'shadow', 'master', 'redesign', 'corrected']) {
  if (revisions[label] && !values[label]) continue;
  const preview = revisions[label] && candidate(label, values[label]);
  const skew = label === 'skew';
  const shadow = label === 'shadow';
  const version = label === 'rc0' ? '2.0.0-rc.0' : shadow ? '2.0.0-rc.1' : '2.0.0-rc.2';
  const overrides = skew ? { '@aurelia/router': '2.0.0-rc.1' }
    : shadow ? { '@aurelia/template-compiler': '2.0.0-rc.2', '@aurelia/plugin-conventions': '2.0.0-rc.2' }
    : preview?.overrides;
  const root = stageVersionApp(path.join(base, label), { version, overrides });
  install(root);
  apps[label] = inspect(root, root, version, { preview, skew, shadow, overrides });
}
const receipt = path.join(base, 'installed.json');
writeFileSync(receipt, JSON.stringify({ node: process.version, missing, apps }, null, 2) + '\n');
console.log('Verified', Object.keys(apps).join(', '), receipt);
if (values.browser) {
  const { verifyVersions } = await import('./release-versions-browser.mjs');
  await verifyVersions(apps, path.join(base, 'browser.json'));
  console.log('Verified installed browser outcomes.');
}
