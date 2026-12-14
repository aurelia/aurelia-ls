import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyCorpus } from './corpus.mjs';

test('a self-consistent snapshot cannot silently lose or change a page', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'installed-docs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'docs/aurelia-user-docs');
  mkdirSync(path.join(dir, 'router'), { recursive: true });
  const revision = 'a'.repeat(40);
  const sources = { 'TOC.md': '# Index\n', 'router/loading.md': '# Café 🚢\n' };
  const blobs = Object.fromEntries(Object.entries(sources).map(([name, text]) => [
    name, createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex'),
  ]));
  function snapshot(entries) {
    let totalBytes = 0;
    const aggregate = createHash('sha256');
    const files = Object.entries(entries).map(([relativePath, text]) => {
      writeFileSync(path.join(dir, relativePath), text);
      const byteLength = Buffer.byteLength(text), sha256 = createHash('sha256').update(text).digest('hex');
      totalBytes += byteLength;
      aggregate.update(relativePath + '\0' + byteLength + '\0' + sha256 + '\0');
      return { relativePath, byteLength, sha256 };
    });
    writeFileSync(dir + '.manifest.json', JSON.stringify({
      files, source: { sourceRevision: revision },
      snapshot: { fileCount: files.length, totalBytes, sha256: aggregate.digest('hex') },
    }));
  }
  snapshot({ 'TOC.md': sources['TOC.md'] });
  assert.throws(() => verifyCorpus(root, { revision, blobs }), /Missing installed documentation: router\/loading.md/);
  snapshot({ ...sources, 'router/loading.md': '# Other\n' });
  assert.throws(() => verifyCorpus(root, { revision, blobs }), /Installed bytes differ from Git/);
  snapshot(sources);
  assert.equal(verifyCorpus(root, { revision, blobs }).count, 2);
  assert.throws(() => verifyCorpus(root, { revision: 'b'.repeat(40), blobs }));
});
