// Offline qualification of the hidden judge. Does not launch trial agents or
// require an LS build. Each mutation is a test of a refusal, not a trial score.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { materialize } from './apps.mjs';
import { score } from './score.mjs';
import { getTask, tasks } from './tasks.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  kit: { type: 'string' }, variant: { type: 'string' },
} });
const kit = realpathSync(values.kit ?? process.env.AURELIA_EVAL_KIT ?? '');
const browser = await chromium.launch();
const counts = { staged: 0, accepted: 0, rejected: 0, deferred: 0 };
const cli = (...args) => JSON.parse(execFileSync(process.execPath, [
  path.join(import.meta.dirname, 'index.mjs'), ...args, '--kit', kit,
], { encoding: 'utf8', windowsHide: true }));

async function exercise(task) {
  const { id, variant } = task;
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'parcel-check-')));
  const write = (name, text) => writeFileSync(path.join(root, name), text);
  const baseline = materialize(task);
  const decisions = Object.fromEntries(Object.keys(task.rubric ?? {}).map(key => [key, true]));
  const final = 'Fixture-only qualification. Manual criteria are simulated in this test.';
  try {
    const staged = cli('stage', id, root, '--variant', variant, '--offline');
    assert.equal(staged.sourceDigest, baseline.sourceDigest);
    assert.equal(staged.prompt, task.prompt);
    assert.equal(staged.root, root);
    assert.ok(!('rubric' in staged || 'solution' in staged));
    const application = readdirSync(root, { recursive: false });
    for (const name of application) {
      assert.ok(name === 'node_modules' || Object.keys(baseline.files).some(key => key.split('/')[0] === name));
    }
    for (const [file, text] of Object.entries(baseline.files)) {
      assert.equal(readFileSync(path.join(root, file), 'utf8'), text);
      assert.ok(!text.includes(kit) && !text.includes('agent-eval'), file);
    }
    counts.staged++;
    // Like a real trial: runner-owned arm inputs are not application changes.
    mkdirSync(path.join(root, 'docs'));
    write('docs/intro.md', 'Local documentation');
    write('AGENTS.md', 'Local instructions');
    const judge = (answers = decisions, text = final) => score(task, root, kit, text, answers, browser);
    const reject = async (label, answers, text) => {
      const observed = await judge(answers, text);
      assert.equal(observed.verdict, 'fail', id + ': mutation accepted: ' + label);
      assert.ok(observed.blockers.length > 0);
      counts.rejected++;
      return observed;
    };
    if (task.kind === 'edit') await reject('abstain');
    function install(patch) {
      for (const [file, text] of Object.entries({ ...baseline.files, ...patch })) write(file, text);
    }
    for (const positive of [task.solution, ...(task.alternatives ?? [])]) {
      install(positive);
      const observed = await judge();
      assert.equal(observed.verdict, 'pass', id + ': ' + JSON.stringify(observed.checks.filter(row => !row.passed)));
      assert.ok(observed.native.length);
      counts.accepted++;
    }
    install(task.solution);
    await reject('empty report', decisions, '');
    if (task.rubric) {
      const ungraded = await judge({});
      assert.equal(ungraded.verdict, 'review');
      assert.equal(ungraded.passed, null);
      counts.deferred++;
      const key = Object.keys(task.rubric)[0];
      const wrong = await reject('incorrect report', { ...decisions, [key]: false });
      assert.deepEqual(wrong.blockers, [key]);
    }
    for (const mutation of task.mutations) {
      install({ ...task.solution, ...mutation.files });
      const observed = await reject(mutation.name);
      if (mutation.name === 'imitation host') assert.deepEqual(observed.blockers, ['widget']);
      console.log(id, variant, 'rejected', mutation.name, observed.blockers.join(','));
    }
    install(task.solution);
    write('unrelated.ts', 'throw new Error("never execute");');
    assert.ok((await reject('new file')).blockers.includes('scope'));
    rmSync(path.join(root, 'unrelated.ts'));
    const prefix = Object.keys(baseline.roots)[0];
    write(prefix + 'node_modules/aurelia/dist/esm/index.mjs', 'throw new Error("never execute");');
    const damaged = await reject('changed dependency');
    assert.deepEqual(damaged.blockers, ['installed-dependencies']);
    assert.deepEqual(damaged.native, []);
    console.log(id, variant, staged.sourceDigest, 'ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  for (const variant of values.variant ? [values.variant] : ['main', 'holdout']) {
    for (const id of positionals.length ? positionals : Object.keys(tasks)) await exercise(getTask(id, variant));
  }
  console.log('Verified', JSON.stringify(counts));
} finally {
  await browser.close();
}
