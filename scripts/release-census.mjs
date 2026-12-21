// Opt-in public release audit. Read registry artifacts as data; never install
// packages or execute lifecycle scripts. This file is not a runtime dependency.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkCensus, entryPath, exportFiles, isRelease } from './release-versions-targets.mjs';
import { declarationFiles } from './framework-declarations.mjs';

const root = fileURLToPath(new URL('../aurelia/', import.meta.url));
const ledger = new URL('./release-census.json', import.meta.url);
const { values } = parseArgs({ options: {
  write: { type: 'boolean' }, candidate: { type: 'string' }, details: { type: 'string' }, organization: { type: 'boolean' },
} });
assert.ok(!values.write || !values.candidate, 'Choose --write or --candidate, not both');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const read = (ref, file) => JSON.parse(git('show', ref + ':' + file));
const sha = data => createHash('sha256').update(data).digest('hex');
const byName = (a, b) => a.localeCompare(b, 'en');
const ordered = map => Object.fromEntries(Object.entries(map).sort(([a], [b]) => byName(a, b)));

async function fetchData(url) {
  assert.equal(new URL(url).origin, 'https://registry.npmjs.org');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
  assert.ok(response.ok, url + ': ' + response.status);
  return response;
}

function inspect(bytes, packageName, version, dist) {
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  assert.equal(integrity, dist.integrity);
  // Stream to stdout, never extract untrusted archive paths to the filesystem.
  const tar = (...args) => execFileSync('tar', args, { input: bytes, maxBuffer: 64 << 20 });
  const members = tar('-tzf', '-').toString().trim().split(/\r?\n/);
  assert.equal(new Set(members).size, members.length);
  const files = {};
  const contents = file => tar('-xOzf', '-', file);
  const manifest = JSON.parse(contents('package/package.json'));
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, version);
  const leaves = [...declarationFiles(packageName), ...exportFiles(manifest.exports).map(entry => entry.file)];
  const entry = manifest.types?.replace(/^\.\//, '');
  for (const file of members.sort()) {
    if (!file.startsWith('package/')) continue;
    const relative = file.slice('package/'.length);
    if (!/^dist\/.*\.[cm]?js$/.test(relative) && relative !== entry && !leaves.includes(relative)) continue;
    assert.match(relative, entryPath);
    files[relative] = sha(contents(file));
  }
  assert.ok(Object.keys(files).some(file => /\.[cm]?js$/.test(file)), packageName + ': no dist JS');
  const { main, module, types, browser, exports, engines, dependencies, peerDependencies, optionalDependencies } = manifest;
  return { files, manifest: { main, module, types, browser, exports, engines, dependencies, peerDependencies, optionalDependencies } };
}

// Use the union of public workspaces at all tagged endpoints. Query *each*
// package's packument, rather than assuming it followed the umbrella version.
const names = new Set(['aurelia']);
const releases = {};
for (const tag of git('tag', '--list', 'v2.*').split('\n').filter(t => isRelease(t.slice(1)))) {
  const revision = git('rev-parse', tag + '^{commit}');
  releases[tag.slice(1)] = { revision, packages: {} };
  for (const folder of read(revision, 'package.json').workspaces) {
    if (!/^packages(?:-tooling)?\/[^/]+$/.test(folder)) continue;
    const pkg = read(revision, folder + '/package.json');
    if (!pkg.private) names.add(pkg.name);
  }
}
assert.ok(Object.keys(releases).length, 'Fetch the Aurelia release tags before auditing.');
// Optional independent check for a retired or separately shipped package.
// The organization also publishes other projects: review a discovery before
// adding it to the framework, rather than automatically blessing its bytes.
if (values.organization) {
  const org = await (await fetchData('https://registry.npmjs.org/-/org/aurelia/package')).json();
  const outside = Object.keys(org).filter(name => !names.has(name));
  const discoveries = [];
  for (const name of outside.sort(byName)) {
    const meta = await (await fetchData('https://registry.npmjs.org/' + name.replace('/', '%2F'))).json();
    for (const version of Object.keys(meta.versions).filter(isRelease)) discoveries.push(name + '@' + version);
  }
  console.log('Additional organization packages checked:', outside.length);
  if (discoveries.length) console.warn('Check the scope of these additional release candidates:', discoveries);
}
const details = {};
for (const name of [...names].sort(byName)) {
  const meta = await (await fetchData('https://registry.npmjs.org/' + name.replace('/', '%2F'))).json();
  const versions = Object.keys(meta.versions).filter(isRelease).sort(byName);
  const packages = {};
  for (const version of versions) {
    const { dist, gitHead, deprecated } = meta.versions[version];
    const bytes = Buffer.from(await (await fetchData(dist.tarball)).arrayBuffer());
    const { files, manifest } = inspect(bytes, name, version, dist);
    const release = releases[version] ??= { revision: null, packages: {} };
    release.packages[name] = { version, integrity: dist.integrity, tarball: dist.tarball, gitHead, files, manifest };
    packages[version] = { published: meta.time?.[version], deprecated, manifest, sha256: sha(bytes) };
  }
  details[name] = { tags: meta['dist-tags'], packages };
  console.log(name, versions.join(', '));
}
const census = JSON.stringify({ schema: 1, releases: ordered(releases) }, null, 2) + '\n';
if (values.details) writeFileSync(values.details, JSON.stringify(details, null, 2) + '\n');
if (values.candidate) {
  // A discovery is a new review artifact, not a support decision.
  writeFileSync(values.candidate, census, { flag: 'wx' });
  console.log('Review candidate; no profile changed:', values.candidate);
} else if (values.write) {
  checkCensus(JSON.parse(census));
  writeFileSync(ledger, census);
}
// A condition moving ahead of another condition changes resolution. Object
// equality would ignore key order, including nested export conditions.
else assert.equal(census, readFileSync(ledger, 'utf8').replaceAll('\r\n', '\n'), 'Release census changed; audit before updating.');
