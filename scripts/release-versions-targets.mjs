// Discovery (registry), admission (this list) and behavior (native observations)
// are independent. Never infer support from a manifest, digest hit or green run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { versionPackages } from './release-workspace.mjs';

// Each digest covers the complete reviewed release record, including the tag
// commit, all packages, tarball integrity and ordered conditional exports.
const accepted = {
  rc0: { version: '2.0.0-rc.0', receipt: '4a27fb84f97edc43d0f5724753c25d7e20bcce240e184072fa12ea0cd3a9e014' },
  rc1: { version: '2.0.0-rc.1', receipt: 'c0a54b601acecfd96f420d7faaa710a949946b90858be67aa586d75d94abee93' },
  rc2: { version: '2.0.0-rc.2', receipt: '082be69b5866dc24f94f961ace0f6c2102e2d0b9ef5fe9e7989a443898448334' },
};
export const published = Object.freeze(Object.fromEntries(
  Object.entries(accepted).map(([label, row]) => [label, row.version])));
export const freezeRevision = '5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d';
export const freezeProfile = 'freeze-' + freezeRevision.slice(0, 10);
export const freezeManifest = '60754d7f8e89d0cf5a48837a6af65ac11c831d6e910aef73f36199cfc0f1c489';
export const candidateRevision = '5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48';
export const candidateProfile = 'candidate-' + candidateRevision.slice(0, 10);
export const candidateManifest = '5198165ee572a092ca2d4160788c6c370235480cb7a64bf8e704d11c633e03ba';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const receipt = record => sha256(JSON.stringify(record));
export const family = name => name === 'aurelia' || name.startsWith('@aurelia/');
export const isRelease = value => /^2\.\d+\.\d+(?:-rc(?:[.-].+)?)?$/i.test(value);

export function checkFreeze(pin) {
  assert.equal(pin.schema, 1);
  assert.equal(pin.rev, freezeRevision);
  assert.equal(pin.label, freezeProfile);
  assert.equal(pin.manifestSha256, freezeManifest);
  assert.equal(receipt(pin), '7deddac65f863ceb5986d7b0a59df312609d9004e332d625aa7454b60269544b',
    'Changed freeze ledger; a successor must have a separate identity');
}

export function checkCandidate(pin) {
  assert.equal(pin.schema, 1);
  assert.equal(pin.rev, candidateRevision);
  assert.equal(pin.label, candidateProfile);
  assert.equal(pin.manifestSha256, candidateManifest);
  assert.equal(receipt(pin), 'c69587118f68325ca5acb7eae4bfa09e740652f576f355b670855cd9f3fecdca',
    'Different candidate ledger; retain the reviewed source and archive identities');
}

// Static direct exports only. Surface changes in shape for review rather
// than treating an unfamiliar condition or missing leaf as an entry match.
export const entryPath = /^(?:dist\/(?:[\w-]+\/)*[\w-][\w.-]+|index\.d\.[cm]?ts)$/;
export function exportFiles(exports, conditions = []) {
  if (typeof exports === 'string') {
    assert.ok(exports.startsWith('./') && entryPath.test(exports.slice(2)), 'Unexpected export: ' + exports);
    return [{ conditions, file: exports.slice(2) }];
  }
  assert.ok(exports && typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports).length,
    'Unreviewed exports shape: ' + conditions.join('/'));
  return Object.entries(exports).flatMap(([key, target]) => exportFiles(target, [...conditions, key]));
}

export function checkEntries(name, manifest, files) {
  assert.ok(manifest?.exports, 'Missing package entry conditions: ' + name);
  const conditions = exportFiles(manifest.exports);
  for (const [file, hash] of Object.entries(files)) {
    assert.match(hash, /^[a-f0-9]{64}$/, name + ' invalid digest for ' + file);
  }
  for (const file of ['dist/esm/index.mjs', 'dist/cjs/index.cjs', 'dist/types/index.d.ts',
    ...conditions.map(row => row.file), ...['main', 'module', 'types'].map(k => manifest[k]?.replace(/^\.\//, ''))]) {
    assert.ok(file && Object.hasOwn(files, file), name + ' missing ' + file);
  }
  return conditions;
}

function publication(version, release) {
  assert.match(release.revision, /^[a-f0-9]{40}$/, 'Missing tag commit for ' + version);
  const { packages } = release;
  const missingGitHead = [];
  let internalEdges = 0;
  for (const name of new Set([...versionPackages, ...Object.keys(packages)])) {
    const row = packages[name];
    assert.equal(row?.version, version, 'Missing package in release census: ' + name + '@' + version);
    if (row.gitHead === undefined) missingGitHead.push(name);
    else assert.equal(row.gitHead, release.revision, 'Conflicting gitHead: ' + name);
    assert.match(row.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
    assert.equal(row.tarball, 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz');
    checkEntries(name, row.manifest, row.files);
    for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [dependency, requested] of Object.entries(row.manifest[group] ?? {})) {
        if (!family(dependency)) continue;
        assert.equal(requested, version, 'Unexpected framework dependency: ' + name + ' → ' + dependency);
        assert.ok(Object.hasOwn(packages, dependency), 'Missing framework dependency: ' + dependency);
        ++internalEdges;
      }
    }
  }
  return { version, revision: release.revision, receipt: receipt(release), packages: Object.keys(packages).length,
    internalEdges, missingGitHead };
}

export function checkCensus(census, { discovery = false } = {}) {
  assert.equal(census.schema, 1, 'Expected a release census');
  const { releases } = census;
  const versions = Object.values(published);
  assert.equal(new Set(versions).size, versions.length, 'Duplicate reviewed version');
  if (!discovery) assert.deepEqual(Object.keys(releases).sort(), [...versions].sort(),
    'RC census and native fixtures differ. Review missing versions and all incoming and outgoing comparisons.');
  for (const { version, receipt: pin } of Object.values(accepted)) {
    assert.ok(Object.hasOwn(releases, version), 'Missing historical release: ' + version);
    // A changed inventory deserves a useful diagnosis. Never require
    // old releases to contain packages first added by a reviewed successor.
    if (receipt(releases[version]) !== pin) {
      const historical = new Set(versions.flatMap(id => Object.keys(releases[id]?.packages ?? {})));
      for (const name of historical) assert.ok(Object.hasOwn(releases[version].packages, name),
        'Missing package in release census: ' + name + '@' + version);
    }
    const review = publication(version, releases[version]);
    assert.deepEqual(review.missingGitHead, [], 'Unresolved public gitHead evidence for ' + version);
    assert.equal(review.receipt, pin, 'Changed public release record: ' + version);
  }
  const baseline = releases[versions.at(-1)].packages;
  return Object.keys(releases).filter(version => !versions.includes(version)).map(version => {
    assert.ok(isRelease(version), 'Unexpected release: ' + version);
    const candidate = releases[version];
    return { ...publication(version, candidate), ...packageDelta(baseline, candidate.packages) };
  });
}

export function packageDelta(before, after) {
  const absent = (left, right) => Object.keys(left).filter(k => !Object.hasOwn(right, k)).sort();
  const common = Object.keys(before).filter(k => Object.hasOwn(after, k)).sort();
  // Compare only like-for-like artifacts. A registry census does not
  // include every declaration leaf retained by a full source packet.
  const changes = match => Object.fromEntries(common.flatMap(name => {
    const a = before[name].files, b = after[name].files;
    const files = Object.keys(b).filter(file => match.test(file) && Object.hasOwn(a, file) && b[file] !== a[file]).sort();
    return files.length ? [[name, files]] : [];
  }));
  const layout = item => JSON.stringify(item.manifest?.exports ?? item.exports);
  return {
    added: absent(after, before), removed: absent(before, after),
    changed: common.filter(k => before[k].integrity !== after[k].integrity),
    sameMainEsm: common.filter(k => before[k].files['dist/esm/index.mjs'] === after[k].files['dist/esm/index.mjs']),
    changedExports: common.filter(k => layout(before[k]) !== layout(after[k])),
    changedJavaScript: changes(/\.[cm]?js$/u),
    changedDeclarations: changes(/\.d\.[cm]?ts$/u),
  };
}
