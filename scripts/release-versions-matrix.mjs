// Neither the analyzer's profile catalog nor the successful runs define the denominator.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { versionPackages } from './release-workspace.mjs';

// A row means there is an explicit native oracle. Keep previews out of this table.
export const published = {
  rc0: '2.0.0-rc.0',
  rc1: '2.0.0-rc.1',
  rc2: '2.0.0-rc.2',
};
export const revisions = {
  master: 'af62886741e5f4fbf6a7ca386565c163cd03e374',
  redesign: '1f1641b78b8b0eb275c96f7ff66f57f2c8d1e423',
  corrected: 'a46dfd25650105672933a1769d71f0c33fce3a5c',
};

export function nativePlan(census, previews = []) {
  assert.equal(census.schema, 1, 'Expected a release census');
  const versions = Object.keys(census.releases);
  assert.deepEqual(versions.sort(), Object.values(published).sort(),
    'RC census and native fixtures differ. Review missing versions and all incoming and outgoing comparisons.');
  // This is the union of the audited distributions, not the smaller set
  // installed in the browser app. A new or retired package needs a decision.
  const packages = new Set([...versionPackages,
    ...Object.values(census.releases).flatMap(release => Object.keys(release.packages))]);
  for (const [version, release] of Object.entries(census.releases)) {
    assert.match(release.revision, /^[a-f0-9]{40}$/, version);
    for (const name of packages) {
      const row = release.packages[name];
      assert.equal(row?.version, version, 'Missing package in release census: ' + name + '@' + version);
      assert.equal(row.gitHead, release.revision, name);
      assert.match(row.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
      assert.equal(row.tarball, 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz');
      assert.ok(row.manifest?.exports, 'Missing package entry conditions: ' + name);
      for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        for (const [dependency, requested] of Object.entries(row.manifest[group] ?? {})) {
          if (dependency !== 'aurelia' && !dependency.startsWith('@aurelia/')) continue;
          assert.equal(requested, version, 'Unexpected framework dependency: ' + name + ' → ' + dependency);
          assert.ok(packages.has(dependency), 'Missing framework dependency: ' + dependency);
        }
      }
      for (const file of ['dist/esm/index.mjs', 'dist/cjs/index.cjs', 'dist/types/index.d.ts']) {
        assert.match(row.files[file], /^[a-f0-9]{64}$/, name + ' missing ' + file);
      }
    }
  }
  for (const label of previews) assert.ok(Object.hasOwn(revisions, label), label);
  return { census, labels: [...Object.keys(published), 'skew', 'shadow', ...previews] };
}

export function assertRuns(plan, runs) {
  assert.ok(plan?.labels?.length, 'A release census and native plan are required');
  assert.deepEqual(Object.keys(runs).sort(), [...plan.labels].sort(),
    'Incomplete or unexpected native fixture set (including mixed controls and requested snapshots)');
}

// The npm lock attests the tarball, not what remains on disk. Check the actual
// entries *before* tsc, Vite or the browser gets them, including build tools
// that never occur in the client bundle. This is a controlled test install,
// not an inference that a similarly named customer package is the release.
export function checkPublishedPackage(census, directory, record) {
  const { name, version, integrity, resolved } = record;
  const pin = census.releases[version]?.packages[name];
  assert.ok(pin, 'Outside the RC census: ' + name + '@' + version);
  assert.equal(integrity, pin.integrity, 'Archive integrity mismatch for ' + name);
  assert.equal(resolved, pin.tarball, 'Archive origin mismatch for ' + name);
  const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version);
  for (const key of ['main', 'module', 'browser', 'types', 'dependencies', 'peerDependencies', 'optionalDependencies']) {
    assert.deepEqual(manifest[key], pin.manifest[key], 'Changed ' + key + ' for ' + name);
  }
  // Unlike ordinary object equality, export condition matching depends on key order.
  assert.equal(JSON.stringify(manifest.exports), JSON.stringify(pin.manifest.exports), 'Changed exports for ' + name);
  const js = file => /\.[cm]?js$/.test(file);
  const installed = readdirSync(path.join(directory, 'dist'), { recursive: true })
    .filter(js).map(file => 'dist/' + file.split(path.sep).join('/')).sort();
  assert.deepEqual(installed, Object.keys(pin.files).filter(js).sort(), 'Different dist JavaScript set for ' + name);
  for (const [file, hash] of Object.entries(pin.files)) {
    assert.match(file, /^dist\/(?:[\w-]+\/)*[\w.-]+$/);
    const target = path.join(directory, file);
    const physical = realpathSync(target);
    assert.ok(physical === target && physical.startsWith(directory + path.sep), 'Unexpected package link: ' + target);
    assert.equal(createHash('sha256').update(readFileSync(physical)).digest('hex'), hash,
      'Installed file differs from RC census: ' + name + '@' + version + ' ' + file);
  }
  assert.equal(record.esmSha256, pin.files['dist/esm/index.mjs'], 'Unexpected module entry: ' + name);
}

export const activeControls = [
  'conventions', 'route', 'lazy', 'parser', 'bareNew', 'explicitNew', 'compose', 'invalid', 'reserved',
  'compact', 'simple', 'linked', 'ancestor', 'present', 'text', 'array', 'counts',
];

// Compare only behavior, never bundler hashes, origins or error-free process
// exits. The values are kept once in runs; the keys below point back there.
export function nativeMatrix(plan, runs) {
  assertRuns(plan, runs);
  assert.equal(runs.skew.routed?.startupError, 'AUR0016:InterfaceSymbol<INode>', 'Missing split-runtime control');
  assert.deepEqual(runs.shadow.routed?.states, runs.rc1.routed?.states, 'Shadow must follow its owner');
  assert.deepEqual(runs.shadow.active?.conventions, runs.rc1.active?.conventions, 'Shadow must follow its build owner');
  const observations = [
    'routed.panel', 'routed.states', 'routed.links.Bare', 'routed.links.Explicit', 'routed.links.Path',
    ...['original', 'tracking', 'explicit'].flatMap(phase =>
      ['edited.badge', 'payload'].map(value => 'dispatch.' + phase + '.' + value)),
    'disabled.conventions', 'excluded.conventions', ...activeControls.map(key => 'active.' + key),
  ];
  const endpoints = Object.entries(published).map(([label, version]) => {
    const run = runs[label];
    assert.equal(run.typecheck?.exit, 0, 'Missing typecheck: ' + label);
    for (const key of observations) {
      assert.notEqual(read(run, key), undefined, 'Missing native observation: ' + label + ' ' + key);
    }
    return { label, version, revision: plan.census.releases[version].revision };
  });
  const comparisons = endpoints.flatMap(from => endpoints.map(to => ({
    from: from.version, to: to.version,
    changed: observations.filter(key => !isDeepStrictEqual(read(runs[from.label], key), read(runs[to.label], key))),
  })));
  return { endpoints, observations, comparisons };

  function read(run, key) {
    return key.split('.').reduce((value, part) => value?.[part], run);
  }
}
