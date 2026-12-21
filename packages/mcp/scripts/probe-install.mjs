import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDocsPin, readDocsPin } from './release-docs.mjs';

const packageName = '@aurelia-ls/mcp';
const hash = data => createHash('sha256').update(data).digest('hex');
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

export function releaseArchive(filename, env = process.env) {
  const { AURELIA_MCP_PROBE_TARBALL: packed, AURELIA_MCP_PROBE_SHA256: expected } = env;
  const version = env.AURELIA_MCP_RELEASE_VERSION ?? readJson(new URL('../package.json', import.meta.url)).version;
  const dir = env.AURELIA_MCP_RELEASE_DIR ?? fileURLToPath(new URL('../.release/', import.meta.url));
  const pinned = packed != null || expected != null;
  if (pinned) assert(packed && path.isAbsolute(packed), 'Missing absolute archive path from release:pack');
  const file = realpathSync(filename ?? packed ?? path.join(dir, `aurelia-ls-mcp-${version}.tgz`));
  const bytes = readFileSync(file);
  const sha256 = hash(bytes);
  if (pinned) assert.equal(sha256, expected, 'Archive SHA-256 differs from release:pack');
  return {
    // npm encodes local paths itself. A file URL makes a space a literal "%20".
    file, specifier: 'file:' + file.split(path.sep).join('/'), sha256,
    expectedVersion: filename == null ? version : undefined,
    integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
  };
}

// No path supplied by a caller reaches cmd.exe. Put the literal file spec in package.json.
export function npmInstall(cwd, { ignoreScripts = true } = {}) {
  const args = ['install', '--no-fund', '--no-audit', ...(ignoreScripts ? ['--ignore-scripts'] : [])];
  const options = { cwd, encoding: 'utf8', windowsHide: true };
  const result = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'npm ' + args.join(' ')], options)
    : spawnSync('npm', args, options);
  assert.equal(result.status, 0, ['npm install failed', result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'));
}

export function inspectInstall(cwd, archive) {
  const modules = path.join(cwd, 'node_modules');
  const root = path.join(modules, packageName);
  const pkg = readJson(path.join(root, 'package.json'));
  const lock = readJson(path.join(cwd, 'package-lock.json')).packages['node_modules/' + packageName];
  assert.equal(lock.integrity, archive.integrity, 'npm did not install the requested archive');
  assert.equal(pkg.name, packageName);
  assert.equal(pkg.version, lock.version);
  if (archive.expectedVersion != null) assert.equal(pkg.version, archive.expectedVersion, 'Wrong MCP release version');
  assert.deepEqual(pkg.bin, { 'au-mcp': './au-mcp.js' }, 'One unambiguous npx launcher');
  const bin = path.join(modules, '.bin', process.platform === 'win32' ? 'au-mcp.cmd' : 'au-mcp');
  assert(statSync(bin).isFile(), 'Missing npm launcher');
  const files = readdirSync(root).filter(name => name.endsWith('.js')).sort();
  for (const name of ['au-mcp.js', 'au-query.js']) assert(files.includes(name), 'Missing installed ' + name);
  assert(!files.includes('au-tasks.js'), 'The public install should not ship a second server');
  const scripts = {};
  // The executable alone no longer identifies all of the implementation:
  // server and CLI can share chunks. Bind both launchers and every chunk.
  for (const name of files) {
    const file = path.join(root, name);
    assert.equal(realpathSync(file), file);
    const bytes = execFileSync('tar', ['-xOf', archive.file, 'package/' + name], { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    scripts[name] = hash(readFileSync(file));
    assert.equal(scripts[name], hash(bytes), 'Archive/install mismatch: ' + name);
  }
  assert.equal(hash(readFileSync(archive.file)), archive.sha256, 'Archive changed during installation');
  const entry = path.join(root, 'au-mcp.js');
  const cli = path.join(root, 'au-query.js');
  return { root, entry, cli, bin, cwd, version: pkg.version, scripts };
}

export function verifyDocs(root, pin = readDocsPin()) {
  const snapshotRoot = 'docs/aurelia-user-docs';
  const manifest = readJson(path.join(root, snapshotRoot + '.manifest.json'));
  const { snapshot, files } = manifest;
  checkDocsPin(manifest, pin);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(snapshot.manifestRelativePath, snapshotRoot + '.manifest.json');
  assert.equal(manifest.corpusId, 'aurelia-user-docs');
  assert.equal(manifest.source.sourceRootDir, '.', 'The release must not include the build machine path');
  assert.equal(snapshot.rootRelativePath, snapshotRoot);
  const dir = path.join(root, snapshotRoot);
  const installed = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => {
      assert(lstatSync(path.join(entry.parentPath, entry.name)).isFile());
      return path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    }).sort();
  assert.deepEqual(files.map(f => f.relativePath), installed, 'Expected every bundled doc in ordinal path order');
  assert(installed.includes('TOC.md'));
  assert.equal(files.length, snapshot.fileCount);
  assert.equal(installed.filter(name => name.endsWith('.md')).length, snapshot.markdownFileCount);
  assert(snapshot.markdownFileCount >= 600, 'Expected full bundled docs, not a sample');
  let total = 0;
  const aggregate = createHash('sha256');
  for (const { relativePath, sha256, byteLength } of files) {
    const bytes = readFileSync(path.join(dir, relativePath));
    assert.equal(bytes.length, byteLength, relativePath);
    assert.equal(hash(bytes), sha256, relativePath);
    total += byteLength;
    aggregate.update(relativePath + '\0' + byteLength + '\0' + sha256 + '\0');
  }
  assert.equal(total, snapshot.totalBytes);
  assert.equal(aggregate.digest('hex'), snapshot.sha256);
  return { files: files.length, sha256: snapshot.sha256, revision: pin.sourceRevision, sample: pin.sample };
}
