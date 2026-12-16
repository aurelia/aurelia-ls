import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { outside, trialWorkspace } from './workspace.mjs';

function scratch(t) {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'study paths '));
  const temp = path.join(dir, 'new scratch');
  mkdirSync(temp);
  const saved = new Map(['TMP', 'TEMP', 'TMPDIR'].map(key => [key, process.env[key]]));
  for (const key of saved.keys()) process.env[key] = temp;
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const id = 'work-Abc123';
  const current = path.join(temp, id);
  const old = path.join(dir, 'old', id);
  mkdirSync(old, { recursive: true });
  return { dir, id, current, old, input: { root: old, definition: { root: old } } };
}

test('historical and current workspace IDs resolve only under physical OS temp', t => {
  const { current, old, input, id } = scratch(t);
  assert.throws(() => trialWorkspace(input), /ENOENT/u); // do not select even a real stale copy
  mkdirSync(current);
  assert.equal(trialWorkspace(input), current);
  assert.equal(trialWorkspace({ ...input, workspaceId: id }), current);
  assert.equal(input.root, old);
  assert.throws(() => trialWorkspace({ ...input, workspaceId: 'work-Abc456' }), /identifier/u);
  assert.throws(() => trialWorkspace({ ...input, root: current }), /recorded trial roots/u);
  for (const root of [id, old + path.sep, old + path.sep + '..' + path.sep + id, old + 'x', old + '.']) {
    assert.throws(() => trialWorkspace({ root, definition: { root } }));
  }
  assert.throws(() => outside(current, current));
  assert.throws(() => outside(path.join(current, 'records'), current));
  outside(current + '-sibling', current);
});

test('an identically named linked participant is not an isolated workspace', t => {
  const { old, current, input } = scratch(t);
  symlinkSync(old, current, 'junction');
  assert.throws(() => trialWorkspace(input), /physical trial/u);
});

test('recheck can locate moved records but cannot create or replace a missing score', t => {
  const { dir } = scratch(t);
  const plan = path.join(dir, 'plan.json');
  const records = path.join(dir, 'records');
  const kit = path.join(dir, 'kit');
  const job = path.join(records, 'task.main.1.a');
  mkdirSync(kit);
  mkdirSync(job, { recursive: true });
  writeFileSync(plan, JSON.stringify({ records: 'missing', kit: 'missing' }));
  const run = (...args) => spawnSync(process.execPath, [
    path.join(import.meta.dirname, 'assess.mjs'), plan, '--records', records, '--kit', kit, ...args,
  ], { encoding: 'utf8', windowsHide: true });
  assert.match(run().stderr, /Only --recheck/u);
  assert.match(run('--recheck').stderr, /No completed trials/u);
  assert.match(run('--recheck', 'missing').stderr, /Unverified trial/u);
  writeFileSync(path.join(job, 'outcome.json'), '{}');
  assert.match(run('--recheck').stderr, /no existing score/u);
  assert(!existsSync(path.join(job, 'score.json')));
});
