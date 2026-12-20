import assert from 'node:assert/strict';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, filesUnder, sha } from '../release-hosts/install.mjs';
import { checkPackageEntries, published } from '../release-versions-matrix.mjs';
import { stageDispatchHistory } from './dispatch.mjs';

const packages = fileURLToPath(new URL('../../aurelia/packages/', import.meta.url));
const read = file => readFileSync(file, 'utf8');
const pins = JSON.parse(read(new URL('../release-census.json', import.meta.url))).releases[published.rc2].packages;

/** Give each replay its own physical packages. Sharing the framework
 * checkout via symlinks would change the very resolution being tested. */
export function createDispatchWorld() {
  const parent = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'dispatch-trial-'));
  const dispose = () => rmSync(parent, { recursive: true, force: true });
  try {
    const pending = new Set(['@aurelia/runtime-html']);
    for (const name of pending) {
      assert.match(name, /^@aurelia\/[a-z0-9-]+$/);
      const source = path.join(packages, name.split('/')[1]);
      const pkg = JSON.parse(read(path.join(source, 'package.json')));
      assert.equal(pkg.name, name);
      assert.equal(pkg.version, published.rc2, 'Use the RC.2 framework control');
      const target = path.join(parent, 'node_modules', name);
      const dist = filesUnder(path.join(source, 'dist')).filter(file => !file.endsWith('.map'));
      for (const relative of ['package.json', ...dist.map(file => 'dist/' + file)]) {
        const output = path.join(target, relative);
        mkdirSync(path.dirname(output), { recursive: true });
        copyFileSync(path.join(source, relative), output);
      }
      checkPackageEntries(target, name, published.rc2, pins[name]);
      for (const dependency of Object.keys(pkg.dependencies ?? {})) pending.add(dependency);
    }
    const app = stageDispatchHistory(parent);
    // Hash only the shared input set. A profile that adds another consumer,
    // overlay or link must check those extra inputs separately.
    return { ...app, inputs: Object.freeze(filesUnder(app.root, true)), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Read the real directory entry, not Node's cached result for a specifier
 * that may have been resolved before a link swap. Never hash a temp path. */
export function observeDispatch(h) {
  const entry = lstatSync(h.link, { throwIfNoEntry: false });
  let provider = 'detached';
  if (entry) {
    assert.ok(entry.isSymbolicLink());
    const linked = realpathSync.native(h.link);
    if (linked === path.dirname(h.entry)) provider = 'day';
    else if (linked === path.dirname(h.night)) provider = 'night';
    else throw new Error('Unrecognized dispatch provider');
  }
  const dir = path.dirname(h.night);
  const script = read(h.night).match(/^ {2}(driver|leader) = 'Noah';/m)?.[1];
  const view = read(path.join(dir, 'shift.html')).match(/id="driver">\$\{(driver|leader)\}/)?.[1];
  const policy = read(h.config).match(/preserveSymlinks: (true|false)/)?.[1];
  const project = JSON.parse(read(path.join(dir, 'package.json'))).name;
  assert.ok(script && view && policy && ['@dispatch/night', '@dispatch/relief'].includes(project),
    'Incomplete dispatch input');
  return {
    provider, script, view, preserve: policy === 'true', project,
    digest: digest(JSON.stringify([provider, Object.fromEntries(
      h.inputs.map(file => [file, sha(path.join(h.root, file))]),
    )])),
  };
}
