// Pin documentation at the exact releases represented in the judge. No
// fetching, checkout switches, user configuration changes or model calls.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { revision } from '../agent-eval/kit.mjs';
import { stageBooks } from './books.mjs';
import { order, sha256 } from './design.mjs';

const [client, kit, server, framework = 'aurelia'] = process.argv.slice(2);
assert(client && kit && server, 'Expected Codex executable, judge kit, installed au-mcp.js and optional framework tree');
const base = mkdtempSync(path.join(tmpdir(), 'aurelia-study-'));
const docs = path.join(base, 'books');
const records = path.join(base, 'records');
mkdirSync(records);
const versions = {
  rc2: '4ff60906593bdedc9f9dc6003606ba138df87f0e',
  rc1: 'df25c70f86355288b0ba1da7da5112bd30b25d1a',
  proposal: revision,
};
const digests = stageBooks(framework, docs, versions);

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
