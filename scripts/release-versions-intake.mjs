// Offline inspection of a handoff, not a way to select an editing profile.
// Never execute a candidate, install it, or follow its recorded absolute paths.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { inspectArchive } from './release-versions-archive.mjs';
import { freezeReference } from './release-versions-freeze.mjs';
import {
  candidateManifest, candidateProfile, candidateRevision, checkCensus, family, freezeManifest, freezeProfile, freezeRevision,
  packageDelta, published, sha256,
} from './release-versions-targets.mjs';

const read = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const names = rows => Object.keys(rows).sort();
const moduleId = name => 'node_modules/' + name;
const inventory = rows => Object.fromEntries(rows.map(row => [row.from + ':' + row.request + ':' + row.peer, row]));

// For direct, ordered Node exports only. The evidence reports paths, not
// successful execution. A new export form requires a fresh review.
function select(conditions, mode, development) {
  if (typeof conditions === 'string') return conditions.slice(2);
  for (const [condition, value] of Object.entries(conditions)) {
    if (['default', 'node', 'node-addons', mode].includes(condition) || (development && condition === 'development')) {
      const file = select(value, mode, development);
      if (file) return file;
    }
  }
}

function expectedResolutions(name, exports, results) {
  const subpaths = names(exports).some(key => key.startsWith('.')) ? exports : { '.': exports };
  for (const [subpath, conditions] of Object.entries(subpaths)) {
    assert.match(subpath, /^\.(?:\/[\w-]+)*$/, 'Unreviewed subpath for ' + name);
    const request = name + subpath.slice(1);
    for (const [environment, rows] of Object.entries(results)) {
      rows[request] = {};
      for (const mode of ['import', 'require']) {
        const file = select(conditions, mode, environment === 'development');
        assert.ok(file, request + ' has no ' + mode + ' in ' + environment);
        rows[request][mode] = moduleId(name) + '/' + file;
      }
    }
  }
}

// Reconstruct the consumer graph from the declared edges and the actual
// lock. A count alone accepts a missing edge paid for by a duplicate.
export function checkConsumer({ manifest, source, app, lock, graph, resolution }) {
  const packages = manifest.packages;
  const ids = names(packages).map(moduleId);
  assert.ok(ids.length, 'Empty framework packet');
  assert.deepEqual(names(source.inventory), names(packages), 'Source and archive inventories differ');
  assert.deepEqual(source.changed, [], 'Source inventory changed');
  assert.deepEqual(names(graph.packages), ids, 'Unexpected graph owners');
  assert.deepEqual(names(app.dependencies), names(packages), 'Missing fixture root');
  const root = lock.packages[''];
  assert.deepEqual(root.dependencies, app.dependencies, 'Fixture lock roots differ');
  assert.deepEqual(root.devDependencies ?? {}, app.devDependencies ?? {}, 'Fixture tool requests differ');
  // The consumer manifest is outside the hashed lock. npm overrides or a
  // linked package could change what actually gets installed at this path.
  for (const field of ['overrides', 'workspaces', 'optionalDependencies', 'peerDependencies']) {
    assert.ok(!app[field] && !root[field], 'Unreviewed consumer ' + field);
  }
  for (const name of names(app.devDependencies ?? {})) {
    assert.ok(Object.hasOwn(graph.versions, name), 'Missing consumer tool: ' + name);
  }
  assert.deepEqual(names(lock.packages).filter(id => /(?:^|\/)node_modules\/(?:aurelia$|@aurelia\/)/.test(id)),
    ids, 'Unexpected installed framework instance');
  const expected = [];
  const paths = { production: {}, development: {} };
  for (const [name, pkg] of Object.entries(packages)) {
    assert.ok(family(name) && pkg.name === name, 'Unexpected family name: ' + name);
    assert.deepEqual(source.inventory[name], { dir: pkg.source, version: pkg.version }, name);
    const id = moduleId(name);
    const record = lock.packages[id];
    assert.ok(record && !record.link && (!record.name || record.name === name), 'Wrong consumer locator: ' + id);
    const resolved = 'file:../' + pkg.relativeFile;
    assert.equal(app.dependencies[name], resolved, name);
    const instance = { name, version: pkg.version, integrity: pkg.integrity, esmSha256: pkg.esmSha256, resolved };
    for (const field of ['version', 'integrity', 'resolved']) assert.equal(record[field], instance[field], id + ' ' + field);
    const dependencies = {};
    for (const group of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      assert.deepEqual(record[group] ?? {}, pkg[group] ?? {}, id + ' ' + group);
      for (const [request, range] of Object.entries(pkg[group] ?? {})) {
        const internal = family(request);
        const to = moduleId(request);
        const peer = group === 'peerDependencies';
        const selected = lock.packages[to];
        assert.ok(selected && selected.version && !selected.link && !lock.packages[id + '/' + to],
          'Missing or nested consumer dependency: ' + name + ' → ' + request);
        if (internal) {
          assert.equal(range, packages[request]?.version, 'Different internal version: ' + request);
          dependencies[request] = to;
        }
        expected.push({ from: id, request, range, to, version: selected.version, internal, peer });
      }
    }
    assert.deepEqual(graph.packages[id], { ...instance, dependencies }, 'Wrong graph package: ' + name);
    expectedResolutions(name, pkg.exports, paths);
  }
  assert.equal(names(inventory(graph.edges)).length, graph.edges.length, 'Duplicate importer edge');
  assert.deepEqual(inventory(graph.edges), inventory(expected), 'Importer edges disagree with consumer lock');
  for (const [name, version] of Object.entries(graph.versions)) {
    const tool = lock.packages[moduleId(name)];
    assert.ok(tool && !tool.link && typeof version === 'string', 'Missing or linked tool: ' + name);
    assert.equal(tool.version, version, 'Tool version: ' + name);
  }
  assert.deepEqual(resolution.resolutions, paths, 'Consumer resolutions disagree with ordered exports');
  return {
    packages: ids.length, internalEdges: expected.filter(edge => edge.internal).length,
    externalEdges: expected.filter(edge => !edge.internal).length,
    peers: expected.filter(edge => edge.peer), requests: names(paths.production).length,
  };
}

function checkArchive(bytes, pkg) {
  const name = pkg.name;
  assert.equal(bytes.length, pkg.size, name + ' archive size');
  assert.equal(sha256(bytes), pkg.sha256, name + ' archive digest');
  const { files, manifest, conditions } = inspectArchive(bytes, pkg, { full: true });
  assert.deepEqual(files, pkg.files, name + ' archive contents');
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(manifest[field] ?? {}, pkg[field] ?? {}, name + ' ' + field);
  }
  assert.equal(JSON.stringify(manifest.exports), JSON.stringify(pkg.exports), name + ' ordered exports');
  assert.deepEqual(conditions, pkg.conditions, name + ' export conditions');
  assert.deepEqual(pkg.types, Object.fromEntries(names(files).filter(file => /\.d\.[cm]?ts$/.test(file))
    .map(file => [file, pkg.files[file]])), name + ' declaration inventory');
  for (const [key, file] of [['esm', 'dist/esm/index.mjs'], ['cjs', 'dist/cjs/index.cjs'], ['types', 'dist/types/index.d.ts']]) {
    assert.equal(pkg[key + 'Sha256'], pkg.files[file], name + ' ' + key);
  }
  return names(files).length;
}

export function inspectPacket(directory, expectedManifest, expectedSource) {
  const root = realpathSync.native(directory);
  function bytes(file) {
    const target = path.join(root, file);
    assert.equal(realpathSync.native(target), target, 'Unexpected packet link: ' + file);
    return readFileSync(target);
  }
  const json = file => read(bytes(file));
  const raw = bytes('manifest.json');
  assert.equal(sha256(raw), expectedManifest, 'Require the independent manifest SHA-256 from the handoff');
  const manifest = read(raw);
  assert.equal(manifest.schema, 1);
  assert.equal(manifest.kind, 'local-unreleased-framework-preview');
  assert.match(manifest.label, /^[a-z][a-z0-9-]+$/);
  for (const key of ['rev', 'tree', 'lockBlob']) assert.match(manifest[key], /^[a-f0-9]{40}$/);
  if (manifest.rev === freezeRevision || manifest.label === freezeProfile) {
    assert.equal(expectedManifest, freezeManifest, 'Refusing to reuse the freeze identity');
  }
  if (manifest.rev === candidateRevision || manifest.label === candidateProfile) {
    assert.equal(expectedManifest, candidateManifest, 'Refusing to reuse the candidate identity');
  }
  // A consistent set of self-reports is not an independent source check.
  if (expectedSource !== undefined) {
    for (const key of ['rev', 'tree', 'lockBlob', 'sourceLockSha256']) {
      assert.ok(expectedSource[key] && manifest[key] === expectedSource[key], 'Different reviewed source ' + key);
    }
  }
  const source = json('source.json'), graph = json('graph.json'), resolution = json('resolution.json');
  const lockBytes = bytes('app/package-lock.json');
  const preview = json('preview.json');
  assert.equal(preview.schema, manifest.schema);
  assert.equal(preview.kind, manifest.kind);
  assert.equal(preview.label, manifest.label);
  for (const key of ['sourceLockSha256', 'consumerLockSha256', 'notPublishedRc2', 'versionLabelOnly', 'toolchain']) {
    assert.deepEqual(preview[key], manifest[key], 'Different preview ' + key);
  }
  for (const row of [source, preview]) for (const key of ['rev', 'tree', 'lockBlob']) {
    assert.equal(row[key], manifest[key], 'Source identity mismatch: ' + key);
  }
  for (const row of [graph, resolution]) assert.equal(row.rev, manifest.rev);
  assert.match(manifest.sourceLockSha256, /^[a-f0-9]{64}$/);
  assert.equal(source.sourceLockSha256, manifest.sourceLockSha256);
  assert.equal(sha256(lockBytes), manifest.consumerLockSha256, 'Different consumer lock');
  assert.equal(graph.packageLockSha256, manifest.consumerLockSha256);
  const consumer = checkConsumer({ manifest, source, app: json('app/package.json'), lock: read(lockBytes), graph, resolution });
  assert.deepEqual(names(preview.packages), names(manifest.packages), 'Different preview inventory');
  const packs = Object.values(manifest.packages).map(pkg => pkg.relativeFile);
  for (const file of packs) assert.match(file, /^packs\/[\w-][\w.-]*\.tgz$/);
  assert.deepEqual(readdirSync(path.join(root, 'packs')).sort(), packs.map(file => path.basename(file)).sort());
  let payloads = 0;
  for (const [name, pkg] of Object.entries(manifest.packages)) {
    const view = preview.packages[name];
    for (const key of ['name', 'version', 'integrity', 'sha256', 'size', 'source', 'relativeFile', 'esmSha256', 'cjsSha256', 'typesSha256']) {
      assert.equal(view[key], pkg[key], 'Different preview ' + key + ': ' + name);
    }
    payloads += checkArchive(bytes(pkg.relativeFile), pkg);
  }
  return {
    label: manifest.label, revision: manifest.rev, tree: manifest.tree, lockBlob: manifest.lockBlob,
    manifestSha256: expectedManifest, consumerLockSha256: manifest.consumerLockSha256,
    sourceLockSha256: manifest.sourceLockSha256, comparedToReviewedSource: expectedSource !== undefined,
    payloads, ...consumer, comparedToFreeze: packageDelta(freezeReference().packages, manifest.packages),
  };
}

function main() {
  const { values } = parseArgs({ options: {
    census: { type: 'string' }, packet: { type: 'string' }, 'manifest-sha256': { type: 'string' },
    'reviewed-source': { type: 'string' },
  } });
  assert.equal(Boolean(values.packet), Boolean(values['manifest-sha256']), 'Pair --packet with --manifest-sha256');
  assert.ok(values.packet || !values['reviewed-source'], 'Use --reviewed-source with --packet');
  const census = read(readFileSync(values.census ?? new URL('./release-census.json', import.meta.url)));
  const discoveries = checkCensus(census, { discovery: true });
  const historical = freezeReference();
  const reviewed = values['reviewed-source'] ? read(readFileSync(values['reviewed-source'])) : undefined;
  const packet = values.packet ? inspectPacket(values.packet, values['manifest-sha256'], reviewed) : undefined;
  console.log(JSON.stringify({
    purpose: 'Offline evidence review only: no package installation, behavioral qualification or profile promotion.',
    published, historical: historical.label, discoveries, packet,
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
