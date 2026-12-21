// Trusted local input for an opt-in fixture, never release discovery or a way
// to set an editor profile. RC.2 and this snapshot advertise the same version.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { filesUnder } from './release-hosts/install.mjs';
import { versionPackages } from './release-workspace.mjs';
import { candidateProfile, checkCandidate, checkFreeze, freezeProfile, freezeRevision } from './release-versions-targets.mjs';

export { freezeProfile, freezeRevision };
const tooling = ['@aurelia/vite-plugin', '@aurelia/plugin-conventions'];

export function fullEndpoint(label) {
  return label === 'freeze' || label === 'candidate';
}

export function toolsEndpoint(label) {
  return label === 'freezeTools' || label === 'candidateTools';
}

export function frozenOwner(label, name) {
  return fullEndpoint(label) || (toolsEndpoint(label) && tooling.includes(name));
}

export function freezeReference() {
  const pin = JSON.parse(readFileSync(new URL('./framework-freeze.json', import.meta.url), 'utf8'));
  checkFreeze(pin);
  return pin;
}

export function candidateReference() {
  const pin = JSON.parse(readFileSync(new URL('./framework-candidate.json', import.meta.url), 'utf8'));
  checkCandidate(pin);
  return pin;
}

export function localInput({ freeze, candidate }) {
  assert.ok(freeze === undefined || candidate === undefined, 'Use --candidate and --freeze in separate runs');
  if (candidate !== undefined) return readFreeze(candidate, candidateReference());
  return freeze === undefined ? null : readFreeze(freeze);
}

export function localLabel(pin) {
  if (!pin) return null;
  if (pin.label === candidateProfile) {
    checkCandidate(pin);
    return 'candidate';
  }
  checkFreeze(pin);
  return 'freeze';
}

export function freezeIdentity(pin) {
  return { profile: pin.label, revision: pin.rev, manifestSha256: pin.manifestSha256 };
}

export function readFreeze(file, pin = freezeReference()) {
  const preview = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  localLabel(pin);
  for (const key of ['schema', 'label', 'rev', 'tree', 'lockBlob']) {
    assert.equal(preview[key], pin[key], 'Wrong preview ' + key);
  }
  assert.deepEqual(Object.keys(preview.packages).sort(), Object.keys(pin.packages).sort(), 'Wrong freeze package set');
  assert.equal(preview.kind, 'local-unreleased-framework-preview');
  assert.equal(preview.notPublishedRc2, true);
  const overrides = {};
  for (const name of Object.keys(pin.packages)) {
    const item = preview.packages[name];
    const expected = pin.packages[name];
    assert.equal(item.name, name);
    for (const key of ['version', 'integrity', 'sha256']) {
      assert.equal(item[key], expected[key], 'Wrong ' + key + ' for ' + name);
    }
    assert.equal(item.esmSha256, expected.files['dist/esm/index.mjs'], name);
    assert.equal(item.cjsSha256, expected.files['dist/cjs/index.cjs'], name);
    assert.equal(item.typesSha256, expected.files['dist/types/index.d.ts'], name);
    assert.ok(path.isAbsolute(item.file) && item.file.endsWith('.tgz'), name);
    const archive = realpathSync(item.file);
    const bytes = readFileSync(archive);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256, name);
    assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), expected.integrity, name);
    overrides[name] = 'file:' + archive.split(path.sep).join('/');
  }
  return { pin, overrides };
}

export function checkFrozenPackage(pin, directory, record) {
  const { name, version, resolved, integrity, esmSha256 } = record;
  const expected = pin.packages[name];
  assert.equal(version, expected.version, name);
  assert.match(resolved, /^file:/, 'Expected a local archive for ' + name);
  assert.equal(integrity, expected.integrity, 'Wrong freeze integrity for ' + name);
  assert.equal(esmSha256, expected.files['dist/esm/index.mjs'], 'Unexpected module for ' + name);
  assert.deepEqual(filesUnder(directory, true), Object.keys(expected.files).sort(), 'Different frozen payload for ' + name);
  for (const [file, hash] of Object.entries(expected.files)) {
    const target = path.resolve(directory, file);
    assert.ok(target.startsWith(directory + path.sep) && realpathSync(target) === target, target);
    assert.equal(createHash('sha256').update(readFileSync(target)).digest('hex'), hash,
      'Installed file differs from freeze: ' + name + ' ' + file);
  }
}

export function freezeOverrides(input, label) {
  const selected = versionPackages.filter(name => frozenOwner(label, name));
  return Object.fromEntries(selected.map(name => {
    assert.match(input.overrides[name], /^file:/, 'Missing frozen archive for ' + name);
    return [name, input.overrides[name]];
  }));
}
