// Run one authorized trial from a private plan. See README for the plan schema.
// The independent judge is separate; never pass its arguments to the client.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { advice, instructions, read, sha256, treeDigest } from './design.mjs';
import { attempt, clientArgs, clientEnv } from './client.mjs';
import { checkAssignment, checkPlan } from './screen.mjs';
import { outside } from './workspace.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true, options: { 'run-agent': { type: 'boolean' } },
});
const [file, name, task, rep, variant = 'main'] = positionals;
assert(file && name && task && rep && positionals.length <= 5, 'Expected plan.json arm task repetition [variant]');
const plan = read(file);
for (const part of [name, task, variant]) assert.match(part, /^[a-z0-9-]+$/u);
assert.match(rep, /^[1-9][0-9]*$/u);
const arm = Object.hasOwn(plan.arms, name) ? plan.arms[name] : null;
assert(arm, 'Unknown trial condition');
assert(Number.isSafeInteger(plan.timeout) && plan.timeout > 0);
const here = path.resolve(import.meta.dirname, '..', '..');
const client = realpathSync(plan.client);
const kit = realpathSync(plan.kit);
const dir = realpathSync(plan.records);
const docs = realpathSync(plan.docs);
const job = [task, variant, rep, name].join('.');
checkPlan(plan, job);
const authorized = Boolean(values['run-agent']);
const output = path.join(dir, (authorized ? '' : 'stage-') + job);

outside(dir, here);
outside(dir, kit);
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'work-')));
for (const external of [here, kit, dir, docs]) {
  outside(root, external);
  outside(external, root);
}
mkdirSync(output);
const write = (key, value) => writeFileSync(path.join(output, key), value, { flag: 'wx' });
const json = (key, data) => write(key, JSON.stringify(data, null, 2) + '\n');
const exec = { encoding: 'utf8', windowsHide: true };
const definition = JSON.parse(execFileSync(process.execPath, [
  path.join(here, 'scripts/agent-eval/index.mjs'), 'stage', task, root, '--variant', variant, '--kit', kit, '--offline',
], exec));
assert.equal(definition.root, root);
assert.equal(definition.task, task);
assert.equal(definition.variant, variant);
if (plan.sources?.[task]?.[variant]) assert.equal(definition.sourceDigest, plan.sources[task][variant]);
const revisionFolders = plan.documents[task] ?? plan.documents.default;
for (const key of revisionFolders) {
  assert.match(key, /^[a-z0-9-]+$/u);
  const from = path.join(docs, key);
  assert.equal(treeDigest(from), plan.digests[key]);
  cpSync(from, path.join(root, 'docs', key), { recursive: true, errorOnExist: true, force: false });
}
if (arm.advice) writeFileSync(path.join(root, 'AGENTS.md'), arm.advice === true ? advice : arm.advice, { flag: 'wx' });
const prompt = instructions(definition, arm);
const companion = arm.server ?? arm.cli;
let toolHash = null;
if (companion) {
  assert(path.isAbsolute(companion));
  outside(realpathSync(companion), root);
  toolHash = sha256(readFileSync(companion));
  assert.equal(toolHash, arm.digest);
}
const protectedState = () => ({
  docs: treeDigest(path.join(root, 'docs')),
  instructions: existsSync(path.join(root, 'AGENTS.md')) ? treeDigest(path.join(root, 'AGENTS.md')) : null,
});
const initial = protectedState();
const data = {
  job, name, rep: Number(rep), variant, task, workspaceId: path.basename(root), root, definition, initial,
  prompt, toolHash, client: authorized ? execFileSync(client, ['--version'], { ...exec, env: clientEnv() }).trim() : null,
  planHash: sha256(JSON.stringify(plan)),
  stack: plan.stack, kitHash: sha256(readFileSync(path.join(kit, 'kit.json'))),
  clientHash: sha256(readFileSync(client)), args: clientArgs(root, arm),
  condition: sha256(JSON.stringify(arm)),
  runAgent: authorized, timeout: plan.timeout, started: new Date().toISOString(),
};
checkAssignment(plan, data);
json('input.json', data);
console.log(job, root, definition.sourceDigest);
if (authorized) {
  const track = path.join(output, 'trace.jsonl');
  const start = Date.now();
  function record(event) {
    appendFileSync(track, JSON.stringify({ ms: Date.now() - start, ...event }) + '\n');
  }
  // Record file identity and order, not file contents, even for a reverted experiment.
  const previous = new Map();
  function snapshot(name, baseline = false) {
    const file = path.resolve(root, name);
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (!relative || relative.startsWith('../') || path.isAbsolute(relative)
      || /(^|\/)(?:node_modules|dist|\.git|docs)\//u.test(relative)) return;
    let hash = null;
    try {
      if (!lstatSync(file).isFile()) return;
      if (realpathSync(file) !== file) return;
      hash = sha256(readFileSync(file));
    } catch (e) {
      if (e.code !== 'ENOENT') return;
    }
    const before = previous.get(relative) ?? (plan.screen ? null : undefined);
    if (before === hash) return;
    previous.set(relative, hash);
    if (!baseline) record({ type: 'source', relative, hash, ...(plan.screen ? { before } : {}) });
  }
  function seed(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      // snapshot checks the entry itself. Windows may list a regular
      // deduplicated file as a link; never descend through a directory link.
      if (entry.isFile() || entry.isSymbolicLink()) snapshot(file, true);
      else if (entry.isDirectory() && !['node_modules', 'docs', '.git', 'dist'].includes(entry.name)) seed(file);
    }
  }
  if (plan.screen) seed(root);
  const watcher = watch(root, { recursive: true }, (_kind, name) => { if (name) snapshot(name); });
  let result;
  try {
    result = await attempt({ client, root, arm, prompt, timeout: data.timeout, record, audit: !!plan.screen });
  } finally {
    watcher.close();
  }
  const { final, ...outcome } = result;
  write('answer.md', final);
  let protectedUnchanged = false;
  try { protectedUnchanged = JSON.stringify(initial) === JSON.stringify(protectedState()); } catch { /* Missing or replaced. */ }
  let submission;
  try { submission = treeDigest(root, true); } catch { submission = null; }
  json('outcome.json', {
    ...outcome, protectedUnchanged, submission, ended: new Date().toISOString(),
    traceHash: sha256(existsSync(track) ? readFileSync(track) : ''),
    inputHash: sha256(readFileSync(path.join(output, 'input.json'))),
  });
  console.log(job, outcome.code, protectedUnchanged, JSON.stringify(outcome.metrics));
}
