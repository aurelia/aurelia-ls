// Study two. Only the neutral case manifest belongs here, never task sources,
// participant sessions or judge outputs. Preparing a screen runs no client.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { stageBooks } from './books.mjs';
import { order, read, sha256, treeDigest } from './design.mjs';

const seed = 'aurelia-edit-2';
const categories = ['panels', 'journeys', 'ledger'];
const revisions = {
  rc2: '4ff60906593bdedc9f9dc6003606ba138df87f0e',
  proposal: 'a46dfd25650105672933a1769d71f0c33fce3a5c',
};
const pinned = {
  server: '3ba962e2a06870255bef8976adc03890fc74529094b26c1ce677d2b819394992',
  cli: '751b8136e0d5d43aa0fc7dbb50304fd3e006cf4970a8e7e91faeb0254684560a',
};
const digest = file => sha256(readFileSync(file));

export function conditions(server, cli) {
  const pointer = transport => 'A local Aurelia analyzer is available via ' + transport + '.';
  const directed = ' Use it to check your work.';
  const mcp = { server, digest: pinned.server };
  const shell = { cli, digest: pinned.cli };
  const m = pointer('MCP (au-mcp)');
  const f = pointer('node "' + cli + '" --tasks');
  return {
    a: {},
    n: mcp,
    m: { ...mcp, hint: m },
    f: { ...shell, hint: f },
    d: { ...mcp, hint: m + directed },
    l: { ...shell, hint: f + directed },
  };
}

export function screenDesign(manifest, variant, server, cli) {
  assert(['main', 'holdout'].includes(variant));
  assert.deepEqual(manifest.documents, {
    panels: ['rc2'], journeys: ['rc2', 'proposal'], ledger: ['rc2'],
  });
  const selected = table => Object.fromEntries(categories.map(task => {
    const hash = table[task][variant];
    assert.match(hash, /^[a-f0-9]{64}$/u);
    return [task, { [variant]: hash }];
  }));
  const arms = conditions(server, cli);
  const jobs = categories.flatMap(task => order(Object.keys(arms), task, variant, 1, seed)
    .map(name => [task, variant, 1, name].join('.')));
  return {
    seed, arms, documents: manifest.documents, sources: selected(manifest.sources),
    prompts: selected(manifest.prompts), revisions,
    screen: { variant, jobs, control: 'ledger' },
  };
}

export function installedStack(consumer) {
  const modules = path.join(consumer, 'node_modules');
  const pkg = path.join(modules, '@aurelia-ls', 'mcp');
  const server = path.join(pkg, 'au-tasks.js');
  const cli = path.join(pkg, 'au-query.js');
  assert.equal(digest(server), pinned.server, 'Expected frozen task MCP, not the pilot');
  assert.equal(digest(cli), pinned.cli, 'Expected matching task CLI');
  const docs = read(path.join(pkg, 'docs/aurelia-user-docs.manifest.json'));
  assert.equal(docs.source.sourceRevision, revisions.rc2);
  const versions = Object.fromEntries(['typescript', '@modelcontextprotocol/sdk', 'zod']
    .map(key => [key, read(path.join(modules, key, 'package.json')).version]));
  assert.equal(versions.typescript, '5.9.3');
  return {
    consumer, server, cli, node: process.version, versions,
    lockHash: digest(path.join(consumer, 'package-lock.json')),
    // Includes actual dependency JS and docs, not just version declarations.
    installedHash: treeDigest(consumer, true),
  };
}

export function checkPlan(plan, job) {
  if (!plan.screen) return;
  const { variant } = plan.screen;
  const { server, cli, consumer } = plan.stack;
  const expected = screenDesign(plan, variant, server, cli);
  for (const [k, v] of Object.entries(expected)) assert.deepEqual(plan[k], v, 'Screen changed: ' + k);
  assert(expected.screen.jobs.includes(job), 'Unassigned trial: ' + job);
  assert.deepEqual(installedStack(consumer), plan.stack);
  assert.equal(digest(plan.client), plan.clientHash);
  assert.equal(digest(path.join(plan.kit, 'kit.json')), plan.kitHash);
}

export function checkAssignment(plan, input) {
  if (!plan.screen) return;
  const { task, variant, rep, name, job, definition } = input;
  assert.equal(job, [task, variant, rep, name].join('.'));
  assert(plan.screen.jobs.includes(job), 'Unassigned trial: ' + job);
  assert.equal(input.planHash, sha256(JSON.stringify(plan)), 'Private plan changed');
  assert.equal(input.clientHash, plan.clientHash);
  assert.equal(input.kitHash, plan.kitHash);
  assert.deepEqual(input.stack, plan.stack);
  assert.equal(definition.sourceDigest, plan.sources[task][variant]);
  assert.equal(sha256(definition.prompt), plan.prompts[task][variant], 'Prompt changed');
  assert.equal(input.initial.instructions, null, 'No additional study instructions');
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: {
      prepare: { type: 'boolean' }, variant: { type: 'string', default: 'main' },
      client: { type: 'string' }, kit: { type: 'string' }, framework: { type: 'string', default: 'aurelia' },
    },
  });
  assert(positionals.length === 1, 'Expected installed consumer directory');
  const repo = path.resolve(import.meta.dirname, '../..');
  const manifest = read(path.join(repo, 'fixtures/agent-eval/second.json'));
  const stack = installedStack(realpathSync(positionals[0]));
  const design = screenDesign(manifest, values.variant, stack.server, stack.cli);
  if (!values.prepare) {
    console.log(JSON.stringify({ mode: 'preview', ...design, stack }, null, 2));
    return;
  }
  assert(values.client && values.kit, '--prepare needs --kit and --client');
  const relative = path.relative(repo, stack.consumer);
  assert(relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
    'Keep the disclosed tool installation outside the study checkout');
  const client = realpathSync(values.client);
  const kit = realpathSync(values.kit);
  const base = mkdtempSync(path.join(tmpdir(), 'aurelia-screen-'));
  const docs = path.join(base, 'books');
  const records = path.join(base, 'records');
  mkdirSync(records);
  const plan = {
    ...design, stack, client, kit, docs, records, timeout: 300000,
    clientHash: digest(client), kitHash: digest(path.join(kit, 'kit.json')),
    digests: stageBooks(values.framework, docs, revisions),
  };
  const file = path.join(base, 'plan.json');
  writeFileSync(file, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
  console.log(file);
  for (const job of plan.screen.jobs) {
    const [task, variant, rep, name] = job.split('.');
    console.log([name, task, rep, variant].join(' '));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
