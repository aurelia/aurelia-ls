// Pin documentation at the exact releases represented in the judge. No
// fetching, checkout switches, user configuration changes or model calls.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { revision } from '../agent-eval/kit.mjs';
import { order, sha256, treeDigest } from './design.mjs';

const [client, kit, server, framework = 'aurelia'] = process.argv.slice(2);
assert(client && kit && server, 'Expected Codex executable, judge kit, installed au-mcp.js and optional framework tree');
const base = mkdtempSync(path.join(tmpdir(), 'aurelia-study-'));
const docs = path.join(base, 'books');
const records = path.join(base, 'records');
mkdirSync(records);
const git = (args, input) => execFileSync('git', ['-C', framework, ...args], {
  windowsHide: true, input, maxBuffer: 64 * 1024 * 1024,
});

const versions = {
  rc2: '4ff60906593bdedc9f9dc6003606ba138df87f0e',
  rc1: 'df25c70f86355288b0ba1da7da5112bd30b25d1a',
  proposal: revision,
};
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

const router = ['rc2', 'proposal'];
const seed = 'aurelia-13-dec-cold-1';
const arms = {
  a: {},
  b: { advice: true },
  c: { server: realpathSync(server), digest: sha256(readFileSync(server)) },
};
const plan = {
  client: realpathSync(client), kit: realpathSync(kit), docs, records, timeout: 300000,
  documents: { default: ['rc2'], compiler: ['rc1', 'rc2'], silent: router, shared: router, imperative: router, stale: router },
  revisions: versions, digests, arms, seed,
};
const file = path.join(base, 'plan.json');
writeFileSync(file, JSON.stringify(plan, null, 2) + '\n');
console.log(file);
console.log('First rename block:', order(Object.keys(arms), 'rename', 'main', 1, seed).join(' '));
