import assert from 'node:assert/strict';
import { Dirent, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hash } from './kit.mjs';
import { validateKit } from './oracle.mjs';
import { capture } from './score.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'judge-capture-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'participant');
  const kit = path.join(dir, 'kit');
  const trusted = path.join(kit, 'rc2/node_modules');
  const installed = path.join(root, 'node_modules');
  const entry = 'aurelia/dist/esm/index.mjs';
  const content = 'export const value = 1;';
  for (const modules of [trusted, installed]) {
    mkdirSync(path.dirname(path.join(modules, entry)), { recursive: true });
    writeFileSync(path.join(modules, entry), content);
  }
  writeFileSync(path.join(kit, 'kit.json'), JSON.stringify({ rc2: { entries: { aurelia: { esm: hash(content) } } } }));
  writeFileSync(path.join(root, 'app.ts'), 'export class App {}');
  return { root, kit, trusted, installed, entry, read: () => capture(root, { '': 'rc2' }, kit) };
}

test('deduplicated regular files still contribute to source and dependency comparisons', t => {
  const { root, kit, installed, trusted, entry, read } = fixture(t);
  // On Windows readdir can report regular reparse files as links. lstat
  // still sees the file itself, without following a participant's links.
  t.mock.method(Dirent.prototype, 'isSymbolicLink', function () { return !this.isDirectory(); });
  t.mock.method(Dirent.prototype, 'isFile', () => false);
  const clean = read();
  assert.deepEqual(clean.problems, []);
  assert.deepEqual(clean.dependencies, []);
  assert.equal(clean.files['app.ts'], 'export class App {}');
  writeFileSync(path.join(root, 'app.ts'), 'export class App2 {}');
  assert.equal(read().files['app.ts'], 'export class App2 {}');
  writeFileSync(path.join(installed, entry), 'export const value = 2;');
  assert.equal(read().dependencies.length, 1);
  validateKit(kit, ['rc2']);
  writeFileSync(path.join(trusted, entry), 'export const value = 2;');
  assert.throws(() => validateKit(kit, ['rc2']), /Trusted module changed/u);
});

test('source junctions and a nested dependency junction to identical files remain disallowed', t => {
  const { root, installed, trusted, read } = fixture(t);
  symlinkSync(trusted, path.join(root, 'linked'), 'junction');
  mkdirSync(path.join(trusted, 'nested'));
  symlinkSync(path.join(trusted, 'nested'), path.join(installed, 'nested'), 'junction');
  const result = read();
  assert.deepEqual(result.problems, ['linked']);
  assert.deepEqual(Object.keys(result.files), ['app.ts']);
  assert.deepEqual(result.dependencies, ['node_modules/nested']);
});

test('only identical relative package links survive the dependency check', t => {
  const { root, installed, trusted, entry, read } = fixture(t);
  try {
    symlinkSync('app.ts', path.join(root, 'alias.ts'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Windows file symlinks unavailable');
    throw error;
  }
  for (const modules of [installed, trusted]) symlinkSync(entry, path.join(modules, 'bin'), 'file');
  assert.deepEqual(read().problems, ['alias.ts']);
  assert.deepEqual(read().dependencies, []);
  // Neither an absolute .bin link nor replacing an installed regular file
  // with a direct link to the judge is an independent copy.
  rmSync(path.join(installed, 'bin'));
  symlinkSync(path.join(installed, entry), path.join(installed, 'bin'), 'file');
  assert.deepEqual(read().dependencies, ['bin']);
  rmSync(path.join(installed, entry));
  symlinkSync(path.join(trusted, entry), path.join(installed, entry), 'file');
  assert.deepEqual(read().dependencies.sort(), ['bin', 'node_modules/' + path.normalize(entry)]);
});
