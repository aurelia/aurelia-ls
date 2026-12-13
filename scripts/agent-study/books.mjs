import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { treeDigest } from './design.mjs';

// Resolve only local Git objects; never check out the framework or fetch.
export function stageBooks(framework, docs, versions) {
  const git = (args, input) => execFileSync('git', ['-C', framework, ...args], {
    windowsHide: true, input, maxBuffer: 64 * 1024 * 1024,
  });

  const digests = {};
  for (const [label, ref] of Object.entries(versions)) {
    const prefix = 'docs/user-docs/';
    const files = git(['ls-tree', '-r', '-z', ref, '--', prefix]).toString().split('\0').filter(Boolean)
      .map(line => line.split('\t'))
      .filter(([, file]) => file.endsWith('.md') && (label !== 'proposal' || file.startsWith(prefix + 'router/')
        || file === prefix + 'developer-guides/migrating-to-aurelia-2/router-from-release-candidates.md'));
    assert(files.length, 'Expected framework documentation at ' + ref);
    const objects = git(['cat-file', '--batch'], files.map(([entry]) => entry.split(' ').pop()).join('\n') + '\n');
    const folder = path.join(docs, label);
    let cursor = 0;
    for (const [, file] of files) {
      const end = objects.indexOf(10, cursor);
      const [, type, size] = objects.subarray(cursor, end).toString().split(' ');
      assert(type === 'blob' && /^\d+$/u.test(size));
      const output = path.join(folder, file.slice(prefix.length));
      assert(output.startsWith(folder + path.sep));
      mkdirSync(path.dirname(output), { recursive: true });
      writeFileSync(output, objects.subarray(end + 1, end + 1 + Number(size)), { flag: 'wx' });
      cursor = end + 2 + Number(size);
    }
    assert.equal(cursor, objects.length);
    digests[label] = treeDigest(folder);
  }
  return digests;
}
