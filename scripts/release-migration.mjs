// Fresh installs from a trusted release-versions.mjs receipt. Never write into the original apps.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true, options: { offline: { type: 'boolean' }, browser: { type: 'boolean' } },
});
assert.equal(positionals.length, 1, 'Provide the installed.json from release-versions.mjs');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const fixture = fileURLToPath(new URL('../fixtures/release-migration/', import.meta.url));
const previous = read(positionals[0]).apps;
const revisions = {
  master: 'af62886741e5f4fbf6a7ca386565c163cd03e374',
  redesign: '1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423',
  corrected: 'a46dfd25650105672933a1769d71f0c33fce3a5c',
};
const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aurelia-migration-')));
const apps = {};
console.log('Migration fixture:', base);

function install(name, labels) {
  const workspace = path.join(base, name);
  mkdirSync(workspace);
  const input = previous[labels[0]];
  const lock = path.join(input.workspace, 'package-lock.json');
  assert.equal(sha(lock), input.lockSha256);
  const snapshot = read(lock);
  for (const pkg of Object.values(snapshot.packages)) {
    if (pkg.resolved?.startsWith('file:')) {
      const pack = path.resolve(input.workspace, pkg.resolved.slice(5));
      assert.equal(pkg.integrity, 'sha512-' + createHash('sha512').update(readFileSync(pack)).digest('base64'));
      pkg.resolved = 'file:' + pack.replaceAll('\\', '/');
    }
  }
  writeFileSync(path.join(workspace, 'package-lock.json'), JSON.stringify(snapshot, null, 2));
  copyFileSync(path.join(input.workspace, 'package.json'), path.join(workspace, 'package.json'));
  for (const label of labels) {
    const app = previous[label];
    assert.equal(app.workspace, input.workspace);
    assert.equal(app.revision, revisions[label] ?? null);
    assert.equal(Object.keys(app.packages).length, 14);
    const root = path.join(workspace, label === 'rc1' ? 'apps/alpha' : label === 'rc2' ? 'apps/beta' : '');
    mkdirSync(root, { recursive: true });
    copyFileSync(path.join(app.root, 'package.json'), path.join(root, 'package.json'));
    for (const entry of ['src', 'tsconfig.json']) cpSync(path.join(fixture, entry), path.join(root, entry), { recursive: true });
    if (label === 'rc1') {
      const file = path.join(root, 'src/app.ts');
      const text = readFileSync(file, 'utf8');
      assert.equal(text.split("id: 'reports'").length, 2);
      writeFileSync(file, text.replace("id: 'reports'", "id: 'records'"));
    }
    apps[label] = { root, workspace, revision: app.revision, packages: app.packages };
  }
  const args = ['ci', '--legacy-peer-deps', '--ignore-scripts', '--no-fund', '--no-audit', '--loglevel=error', values.offline ? '--offline' : '--prefer-offline'];
  const options = { cwd: workspace, windowsHide: true, stdio: 'inherit' };
  if (process.platform === 'win32') {
    execFileSync(process.execPath, [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), ...args], options);
  } else {
    execFileSync('npm', args, options);
  }
  for (const label of labels) {
    const app = apps[label];
    for (const [id, info] of Object.entries(app.packages)) {
      const folder = path.join(workspace, id);
      assert.equal(realpathSync(folder), folder);
      assert.equal(info.version, label === 'rc1' ? '2.0.0-rc.1' : '2.0.0-rc.2');
      assert.equal(read(path.join(folder, 'package.json')).version, info.version);
      assert.equal(sha(path.join(folder, 'dist/esm/index.mjs')), info.esmSha256);
      assert.equal(snapshot.packages[id].integrity, info.integrity);
    }
  }
}

install('mixed', ['rc1', 'rc2']);
if (previous.master) install('master', ['master']);
if (previous.redesign) install('redesign', ['redesign']);
if (previous.corrected) install('corrected', ['corrected']);
writeFileSync(path.join(base, 'migration.json'), JSON.stringify({ apps }, null, 2));
if (values.browser) {
  const { qualify } = await import('./release-migration-browser.mjs');
  await qualify(apps, base);
}
