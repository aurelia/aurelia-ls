// Study two. Only the neutral case manifest belongs here, never task sources,
// participant sessions or judge outputs. Preparing a screen runs no client.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
const reference = Object.freeze({
  revision: 'aa1e3cc8b6f2f3e7765808d3e3a1c8a182f2caae',
  serverSha256: '3ba962e2a06870255bef8976adc03890fc74529094b26c1ce677d2b819394992',
  cliSha256: '751b8136e0d5d43aa0fc7dbb50304fd3e006cf4970a8e7e91faeb0254684560a',
});
const digest = file => sha256(readFileSync(file));
const taskServerEntry = pin => pin.layout === 'task-default' ? 'au-mcp.js' : 'au-tasks.js';
const sharedCore = name => /^au-core-[\w-]+\.js$/u.test(name);

// A new pair requires an independent operator decision. Never infer expected
// hashes from the installed package, a Git branch or an unreviewed archive.
function reviewedPin(file, lock) {
  const pinFile = realpathSync(file);
  const raw = readFileSync(pinFile);
  const pin = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/u, ''));
  const keys = ['archive', 'archiveSha256', 'cliSha256', 'revision', 'serverSha256'];
  if (Object.hasOwn(pin, 'layout')) {
    assert.equal(pin.layout, 'task-default', 'Unknown reviewed layout');
    keys.push('layout');
  }
  assert.deepEqual(Object.keys(pin).sort(), keys.sort());
  assert.match(pin.revision, /^[a-f0-9]{40}$/iu);
  for (const key of ['archiveSha256', 'serverSha256', 'cliSha256']) assert.match(pin[key], /^[a-f0-9]{64}$/iu);
  assert.equal(typeof pin.archive, 'string');
  const archive = realpathSync(path.resolve(path.dirname(pinFile), pin.archive));
  const bytes = readFileSync(archive);
  assert.equal(sha256(bytes), pin.archiveSha256.toLowerCase(), 'Reviewed archive changed');
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  assert.equal(read(lock).packages?.['node_modules/@aurelia-ls/mcp']?.integrity, integrity,
    'Install the reviewed archive in the selected npm consumer');
  // Read members from those exact bytes. No unpacking to disk and
  // no code execution from either the package or the operator pin.
  const member = name => sha256(execFileSync('tar', ['-xzOf', '-', 'package/' + name], {
    input: bytes, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  }));
  const serverSha256 = pin.serverSha256.toLowerCase();
  const cliSha256 = pin.cliSha256.toLowerCase();
  assert.equal(member(taskServerEntry(pin)), serverSha256, 'Reviewed archive task MCP mismatch');
  assert.equal(member('au-query.js'), cliSha256, 'Reviewed archive task CLI mismatch');
  // The new entry files are launchers. Check every shared implementation
  // member against the reviewed archive, never the chunk name alone.
  const implementation = {};
  if (pin.layout === 'task-default') {
    const names = execFileSync('tar', ['-tzf', '-'], { input: bytes, windowsHide: true, encoding: 'utf8' })
      .split(/\r?\n/u).filter(name => name.startsWith('package/')).map(name => name.slice('package/'.length));
    const chunks = names.filter(sharedCore);
    assert(chunks.length && new Set(chunks).size === chunks.length, 'Expected distinct shared implementation members');
    implementation.layout = pin.layout;
    implementation.coreSha256 = Object.fromEntries(chunks.map(name => [name, member(name)]));
  }
  return {
    pinFile, pinSha256: sha256(raw), revision: pin.revision.toLowerCase(),
    archive, archiveSha256: pin.archiveSha256.toLowerCase(), serverSha256, cliSha256,
    ...implementation,
  };
}

export function conditions(server, cli, pin = reference) {
  const pointer = transport => 'A local Aurelia analyzer is available via ' + transport + '.';
  const directed = ' Use it to check your work.';
  const mcp = { server, digest: pin.serverSha256 };
  const shell = { cli, digest: pin.cliSha256, ...(pin.layout === 'task-default' ? { defaultTasks: true } : {}) };
  const m = pointer('MCP (au-mcp)');
  const f = pointer('node "' + cli + '"' + (shell.defaultTasks ? '' : ' --tasks'));
  return {
    a: {},
    n: mcp,
    m: { ...mcp, hint: m },
    f: { ...shell, hint: f },
    d: { ...mcp, hint: m + directed },
    l: { ...shell, hint: f + directed },
  };
}

export function screenDesign(manifest, variant, server, cli, pin = reference) {
  assert(['main', 'holdout'].includes(variant));
  assert.deepEqual(manifest.documents, {
    panels: ['rc2'], journeys: ['rc2', 'proposal'], ledger: ['rc2'],
  });
  const selected = table => Object.fromEntries(categories.map(task => {
    const hash = table[task][variant];
    assert.match(hash, /^[a-f0-9]{64}$/u);
    return [task, { [variant]: hash }];
  }));
  const arms = conditions(server, cli, pin);
  const jobs = categories.flatMap(task => order(Object.keys(arms), task, variant, 1, seed)
    .map(name => [task, variant, 1, name].join('.')));
  return {
    seed, arms, documents: manifest.documents, sources: selected(manifest.sources),
    prompts: selected(manifest.prompts), revisions,
    screen: { variant, jobs, control: 'ledger' },
  };
}

export function installedStack(consumer, pinFile) {
  const modules = path.join(consumer, 'node_modules');
  const pkg = path.join(modules, '@aurelia-ls', 'mcp');
  const cli = path.join(pkg, 'au-query.js');
  const lock = path.join(consumer, 'package-lock.json');
  const pin = pinFile === undefined ? reference : reviewedPin(pinFile, lock);
  const server = path.join(pkg, taskServerEntry(pin));
  assert.equal(digest(server), pin.serverSha256, 'Expected frozen task MCP');
  assert.equal(digest(cli), pin.cliSha256, 'Expected matching task CLI');
  if (pin.coreSha256) {
    const chunks = readdirSync(pkg).filter(sharedCore);
    const actual = Object.fromEntries(chunks.map(name => [name, digest(path.join(pkg, name))]));
    assert.deepEqual(actual, pin.coreSha256, 'Installed shared implementation differs from reviewed archive');
  }
  const docs = read(path.join(pkg, 'docs/aurelia-user-docs.manifest.json'));
  assert.equal(docs.source.sourceRevision, revisions.rc2);
  const versions = Object.fromEntries(['typescript', '@modelcontextprotocol/sdk', 'zod']
    .map(key => [key, read(path.join(modules, key, 'package.json')).version]));
  assert.equal(versions.typescript, '5.9.3');
  return {
    consumer, server, cli, pin, node: process.version, versions,
    lockHash: digest(lock),
    // Includes actual dependency JS and docs, not just version declarations.
    installedHash: treeDigest(consumer, true),
  };
}

export function checkPlan(plan, job) {
  if (!plan.screen) return;
  const { variant } = plan.screen;
  const { server, cli, consumer, pin } = plan.stack;
  const expected = screenDesign(plan, variant, server, cli, pin);
  for (const [k, v] of Object.entries(expected)) assert.deepEqual(plan[k], v, 'Screen changed: ' + k);
  assert(expected.screen.jobs.includes(job), 'Unassigned trial: ' + job);
  assert.deepEqual(installedStack(consumer, pin?.pinFile), plan.stack, 'Reviewed pair or installation changed');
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
  if (plan.stack?.pin) {
    const { server, cli, pin } = plan.stack;
    assert.deepEqual(plan.arms, conditions(server, cli, pin), 'Delivery differs from frozen pair');
    assert.equal(input.toolHash, plan.arms[name].digest ?? null);
  }
  assert.equal(definition.sourceDigest, plan.sources[task][variant]);
  assert.equal(sha256(definition.prompt), plan.prompts[task][variant], 'Prompt changed');
  assert.equal(input.initial.instructions, null, 'No additional study instructions');
}

function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: {
      prepare: { type: 'boolean' }, variant: { type: 'string', default: 'main' },
      pin: { type: 'string' },
      client: { type: 'string' }, kit: { type: 'string' }, framework: { type: 'string', default: 'aurelia' },
    },
  });
  assert(positionals.length === 1, 'Expected installed consumer directory');
  const repo = path.resolve(import.meta.dirname, '../..');
  const manifest = read(path.join(repo, 'fixtures/agent-eval/second.json'));
  const stack = installedStack(realpathSync(positionals[0]), values.pin);
  const design = screenDesign(manifest, values.variant, stack.server, stack.cli, stack.pin);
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
