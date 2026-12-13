import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const revision = 'a46dfd25650105672933a1769d71f0c33fce3a5c';
export const hash = data => createHash('sha256').update(data).digest('hex');
export const read = file => JSON.parse(readFileSync(file, 'utf8'));
export const json = data => JSON.stringify(data, null, 2) + '\n';
export const dependencies = version => ({
  dependencies: { aurelia: version, '@aurelia/router': version },
  devDependencies: { typescript: '5.9.3', vite: '7.3.8' },
});

export function emptyDirectory(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  assert.equal(readdirSync(dir).length, 0, 'Use an empty directory');
  return realpathSync(dir);
}

// Only this operation installs packages; it never runs install scripts. No links
// into the LS repo, other trials or the test harness are needed in the apps.
export function prepare(dir, { preview, offline }) {
  const root = emptyDirectory(dir);
  const kit = {};
  const stage = preview && read(preview);
  if (stage) assert.equal(stage.rev, revision);
  for (const name of ['rc2', 'rc1', ...(stage ? ['proposal'] : [])]) {
    const version = name === 'rc1' ? '2.0.0-rc.1' : '2.0.0-rc.2';
    const folder = path.join(root, name);
    mkdirSync(folder);
    const pkg = { name: 'parcel-desk', private: true, type: 'module', ...dependencies(version) };
    if (name === 'proposal') {
      for (const [key, pack] of Object.entries(stage.packages)) {
        assert.equal(hash(readFileSync(pack.file)), pack.sha256, key);
        pkg.dependencies[key] = 'file:' + pack.file.replaceAll('\\', '/');
      }
    }
    writeFileSync(path.join(folder, 'package.json'), json(pkg));
    const args = ['install', '--ignore-scripts', '--no-fund', '--no-audit', '--loglevel=error',
      offline ? '--offline' : '--prefer-offline'];
    const options = { cwd: folder, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] };
    if (process.platform === 'win32') {
      const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
      execFileSync(process.execPath, [npm, ...args], options);
    } else {
      execFileSync('npm', args, options);
    }
    const packages = read(path.join(folder, 'package-lock.json')).packages;
    const entries = {};
    for (const [key, entry] of Object.entries(packages)) {
      if (!/node_modules\/(?:aurelia|@aurelia\/[^/]+)$/.test(key)) continue;
      const specifier = key.split('node_modules/').at(-1);
      assert.equal(key, 'node_modules/' + specifier, 'Unexpected nested package: ' + key);
      assert.equal(entry.version, version);
      assert.ok(!entry.link);
      const file = path.join(folder, key, 'dist/esm/index.mjs');
      assert.equal(realpathSync(file), file);
      const esm = hash(readFileSync(file));
      if (name === 'proposal') {
        const pack = stage.packages[specifier];
        assert.equal(esm, pack.esmSha256);
        assert.equal(entry.integrity, 'sha512-' + createHash('sha512').update(readFileSync(pack.file)).digest('base64'));
      } else {
        assert.ok(entry.resolved.startsWith('https://registry.npmjs.org/' + specifier + '/-/'));
      }
      entries[specifier] = { version, integrity: entry.integrity, esm };
    }
    for (const key of ['aurelia', '@aurelia/router', '@aurelia/runtime-html', '@aurelia/template-compiler', '@aurelia/route-recognizer']) {
      assert.ok(entries[key], key);
    }
    kit[name] = { version, revision: name === 'proposal' ? revision : null, entries };
  }
  writeFileSync(path.join(root, 'kit.json'), json(kit));
  return { root, cohorts: Object.keys(kit) };
}
