// Run the hidden behavior checks on completed disposable trials. Never ask a
// participant to grade its own patch or let it see this directory.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { getTask } from '../agent-eval/tasks.mjs';
import { score } from '../agent-eval/score.mjs';
import { read, sha256, treeDigest } from './design.mjs';
import { checkAssignment } from './screen.mjs';
import { outside, trialWorkspace } from './workspace.mjs';

const { values, positionals: [file, ...jobs] } = parseArgs({
  allowPositionals: true, options: {
    recheck: { type: 'boolean' }, kit: { type: 'string' }, records: { type: 'string' },
  },
});
const plan = read(file);
assert(values.recheck || (values.kit === undefined && values.records === undefined),
  'Only --recheck can relocate a recorded study');
// Keep the frozen inputs (including the original plan hash) independent of
// the operator's current physical storage. Kit identity is checked per job.
const dir = realpathSync(values.records ?? plan.records);
const kit = realpathSync(values.kit ?? plan.kit);
const checkout = path.resolve(import.meta.dirname, '../..');
const seen = new Set();
const pending = new Set(jobs);
let browser;
try {
  for (const job of readdirSync(dir).sort()) {
    if (jobs.length && !jobs.includes(job)) continue;
    const at = part => path.join(dir, job, part);
    if (!existsSync(at('outcome.json'))) continue;
    const previous = existsSync(at('score.json')) ? read(at('score.json')) : undefined;
    if (previous && !values.recheck) continue;
    if (values.recheck) assert(previous, job + ': no existing score to recheck');
    const run = read(at('input.json'));
    checkAssignment(plan, run);
    if (!Object.hasOwn(plan.arms, run.name)) continue;
    const outcome = read(at('outcome.json'));
    assert.equal(run.job, job);
    if (outcome.inputHash || plan.screen) assert.equal(sha256(readFileSync(at('input.json'))), outcome.inputHash);
    const root = trialWorkspace(run);
    for (const other of [checkout, dir, kit]) {
      outside(root, other);
      outside(other, root);
    }
    const identity = process.platform === 'win32' ? root.toLowerCase() : root;
    assert(!seen.has(identity), 'Reused workspace: ' + job);
    seen.add(identity);
    if (outcome.submission != null) {
      assert.equal(treeDigest(root, true), outcome.submission, 'Trial contents changed after the client exited');
    }
    assert.equal(sha256(readFileSync(path.join(kit, 'kit.json'))), run.kitHash);
    const task = getTask(run.task, run.variant);
    assert.equal(run.definition.prompt, task.prompt);
    browser ??= await chromium.launch();
    const result = await score(task, root, kit, readFileSync(at('answer.md'), 'utf8'), {}, browser);
    assert.equal(result.sourceDigest, run.definition.sourceDigest, 'Task changed after staging');
    const judgeBlockers = result.blockers.length;
    if (outcome.submission === null) result.blockers.push('submission-not-isolated');
    let same = false;
    const instructions = path.join(root, 'AGENTS.md');
    try {
      same = treeDigest(path.join(root, 'docs')) === run.initial.docs
        && (existsSync(instructions) ? treeDigest(instructions) : null) === run.initial.instructions;
    } catch { /* Missing or replaced. */ }
    if (!outcome.protectedUnchanged || !same) result.blockers.push('support-material-changed');
    if (!outcome.turnCompleted || outcome.code !== 0) result.blockers.push(outcome.timedOut ? 'timeout' : 'no-completed-turn');
    if (plan.screen) result.runnerIssues = result.blockers.slice(judgeBlockers);
    if (result.blockers.length) {
      result.passed = false;
      result.verdict = 'fail';
    }
    if (previous) {
      for (const key of ['verdict', 'blockers', 'sourceDigest', 'answerDigest', 'review', 'changed', 'submittedDigest', 'effect', 'runnerIssues']) {
        if (key in previous) assert.deepEqual(result[key], previous[key], job + ': score drift for ' + key);
      }
      pending.delete(job);
      console.log(job, 'verified', result.verdict);
      continue;
    }
    const scored = { ...result, ticket: randomUUID() };
    writeFileSync(at('score.json'), JSON.stringify(scored, null, 2) + '\n', { flag: 'wx' });
    console.log(job, result.verdict, result.blockers.join(','));
  }
  if (values.recheck) {
    assert.equal(pending.size, 0, 'Unverified trial(s): ' + [...pending].join(', '));
    assert(seen.size > 0, 'No completed trials to recheck');
  }
} finally {
  await browser?.close();
}
