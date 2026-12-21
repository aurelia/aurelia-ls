// Read packages as data. Both handoff and registry checks use the same
// member names and digests. Nothing is extracted into a working directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { declarationFiles } from './framework-declarations.mjs';
import { checkEntries, entryPath, exportFiles, sha256 } from './release-versions-targets.mjs';

export function inspectArchive(bytes, { name, version, integrity }, { full = false } = {}) {
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), integrity, name + ' integrity');
  const tar = (...args) => execFileSync('tar', args, { input: bytes, windowsHide: true, maxBuffer: 64 << 20 });
  const members = tar('-tzf', '-').toString().trimEnd().split(/\r?\n/);
  assert.equal(new Set(members).size, members.length, name + ' duplicate archive entries');
  const contents = file => tar('-xOzf', '-', file);
  const json = contents('package/package.json');
  const manifest = JSON.parse(json);
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version);
  const selected = new Set([...declarationFiles(name), ...exportFiles(manifest.exports).map(entry => entry.file),
    manifest.types?.replace(/^\.\//, '')]);
  const files = {};
  for (const file of members.sort()) {
    assert.ok(file.startsWith('package/'), name + ' unexpected archive entry');
    const relative = file.slice('package/'.length);
    if (!full && !/^dist\/.*\.[cm]?js$/.test(relative) && !selected.has(relative)) continue;
    assert.match(relative, full ? /^(?:[\w-]+\/)*[\w-][\w.-]*$/ : entryPath);
    files[relative] = sha256(relative === 'package.json' ? json : contents(file));
  }
  const conditions = checkEntries(name, manifest, files);
  const { main, module, types, browser, exports, engines, dependencies, peerDependencies, optionalDependencies } = manifest;
  return { files, conditions,
    manifest: { main, module, types, browser, exports, engines, dependencies, peerDependencies, optionalDependencies } };
}
