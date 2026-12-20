import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { fixtureInputs } from '../release-hosts/install.mjs';
import { stageDispatchHistory } from './dispatch.mjs';
import { reduceHistory } from './reduce.mjs';

const pass = { status: 'pass' };
const invalid = { status: 'invalid' };
const stale = { status: 'fail', signature: 'migration:held-page-became-fresh-absence' };
const other = { status: 'fail', signature: 'migration:missing-peer' };

// Model a faulty oracle, not the product. A missing page issuer isn't a
// shorter reproduction. Nor is the failure of a different check.
function replay(steps) {
  if (!steps.includes('hold') || !steps.includes('next')) return invalid;
  if (!steps.includes('relink')) return other;
  return { ...stale, evidence: { issuer: 'day', target: 'night' } };
}

test('the 80-action history loses noise without losing the held page or changing the failure', async () => {
  const input = Array(80).fill('read');
  input[18] = 'hold';
  input[49] = 'relink';
  input[76] = 'next';
  const report = await reduceHistory(input, replay);
  assert.equal(report.status, 'minimal');
  assert.equal(report.minimal, true);
  assert.equal(report.signature, stale.signature);
  assert.deepEqual(report.original, input);
  assert.deepEqual(report.indices, [18, 49, 76]);
  assert.deepEqual(report.smallest, ['hold', 'relink', 'next']);
  assert.deepEqual(await reduceHistory(input, replay), report);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  // Reconstruct every candidate from the reported input, including trials
  // which were invalid or failed for another reason.
  for (const [index, trial] of report.trials.entries()) {
    const { trial: id, phase, indices, ...observation } = trial;
    assert.equal(id, index + 1);
    assert.ok(['original', 'shrink', 'verify', 'final'].includes(phase));
    assert.deepEqual(observation, replay(indices.map(i => report.original[i])));
  }
  for (const removed of report.indices) {
    const subset = report.indices.filter(i => i !== removed);
    const checks = report.trials.filter(t => t.phase === 'verify' && String(t.indices) === String(subset));
    assert.ok(checks.length >= 2);
    for (const check of checks) {
      if (removed === 49) assert.equal(check.signature, other.signature);
      else assert.equal(check.status, 'invalid');
    }
  }
  assert.deepEqual(report.trials.slice(-2).map(t => [t.phase, t.indices]), [
    ['final', report.indices], ['final', report.indices],
  ]);
});

test('an authored-files-only comparison loses a real provider switch', async t => {
  const parent = mkdtempSync(path.join(realpathSync(tmpdir()), 'reduce dispatch-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const r = await reduceHistory(['rename', 'rekey', 'hold', 'night', 'compare', 'day'], steps => {
    const h = stageDispatchHistory(parent);
    try {
      const current = () => ({ files: fixtureInputs(h.root), provider: realpathSync.native(h.link) });
      let held;
      for (const step of steps) {
        if (step === 'hold') held = current();
        else if (step === 'compare') {
          if (!held) return invalid;
          const now = current();
          // Deliberately incomplete check: node_modules is outside the authored tree.
          return isDeepStrictEqual(now.files, held.files) && now.provider !== held.provider
            ? { status: 'fail', signature: 'wrong-provider' } : pass;
        } else h.apply(step);
      }
      return invalid;
    } finally { h.dispose(); }
  });
  assert.equal(r.status, 'minimal');
  assert.deepEqual(r.smallest, ['hold', 'night', 'compare']);
  assert.deepEqual(r.indices, [2, 3, 4]);
});

test('a later deletion makes an earlier step dispensable; revisit it before declaring 1-minimality', async () => {
  const result = await reduceHistory(['A', 'B', 'C'], steps => {
    switch (steps.join('')) {
      case 'ABC': case 'AB': case 'B': return stale;
      default: return pass;
    }
  });
  assert.equal(result.minimal, true);
  assert.deepEqual(result.smallest, ['B']);
  assert.deepEqual(result.indices, [1]);
});

test('a repeated action can be an observation barrier even without a file delta', async () => {
  const result = await reduceHistory(['open', 'night', 'night', 'next'], steps => {
    if (!steps.includes('open') || !steps.includes('next')) return invalid;
    return steps.filter(step => step === 'night').length === 2 ? stale : pass;
  });
  assert.ok(result.minimal);
  assert.deepEqual(result.smallest, result.original);
  for (const i of [1, 2]) {
    const attempts = result.trials.filter(t => t.phase === 'verify' && !t.indices.includes(i));
    assert.deepEqual(attempts.map(t => t.status), ['pass', 'pass']);
  }
});

test('replays receive fresh data; mutable workspaces and trial-specific evidence are not the signature', async () => {
  const input = [{ kind: 'rekey', extra: { name: 'night' } }, { kind: 'preserve' }];
  const scratch = { viewed: 0 };
  const report = await reduceHistory(input, (steps, { trial }) => {
    const key = steps.find(s => s.kind === 'rekey');
    if (!key) return pass;
    assert.equal(key.extra.name, 'night');
    key.extra.name = 'changed';
    scratch.viewed = trial;
    return { ...stale, evidence: scratch };
  });
  assert.equal(report.minimal, true);
  input[0].extra.name = 'next scenario';
  assert.equal(report.original[0].extra.name, 'night');
  assert.deepEqual(report.smallest, [report.original[0]]);
  assert.equal(report.trials[0].evidence.viewed, 1);
  assert.equal(report.trials.at(-1).evidence.viewed, report.trials.length);
});

test('the caller decides whether an empty history is a valid observation', async () => {
  const setup = await reduceHistory(['unrelated'], () => stale);
  assert.deepEqual(setup.smallest, []);
  assert.ok(setup.minimal);
  const dependent = await reduceHistory(['hold'], steps => steps.length ? stale : invalid);
  assert.deepEqual(dependent.smallest, ['hold']);
  assert.ok(dependent.minimal);
});

test('budget counts every replay and never promotes an unconfirmed candidate', async () => {
  const steps = ['noise', 'relink'];
  for (const maxTrials of [1, 3, 4, 6, 7, 8]) {
    let calls = 0;
    const r = await reduceHistory(steps, candidate => {
      calls++;
      return candidate.includes('relink') ? stale : pass;
    }, { maxTrials });
    assert.equal(r.trials.length, calls);
    assert.equal(calls, maxTrials);
    assert.equal(r.status, maxTrials === 8 ? 'minimal' : 'exhausted');
    assert.equal(r.minimal, maxTrials === 8);
    assert.deepEqual(r.smallest, maxTrials < 4 ? steps : ['relink']);
  }
});

test('no false success for invalid originals, unrelated outcomes, flaky answers or unavailable trials', async () => {
  for (const [status, run] of [
    ['invalid', () => invalid],
    ['not-failing', () => pass],
    ['unstable', (_, { trial }) => trial === 1 ? stale : other],
    ['unstable', (_, { phase }) => phase === 'final' ? pass : stale],
    ['unstable', (_, { trial }) => trial === 4 ? invalid : stale],
    ['unavailable', () => ({ status: 'fail', signature: ' ' })],
    ['unavailable', () => ({ ...stale, evidence: { missing: undefined } })],
    ['unavailable', () => undefined],
    ['unavailable', (_, { phase }) => phase === 'verify' ? { status: 'unavailable' } : stale],
    ['unavailable', async (_, { phase }) => {
      if (phase === 'verify') throw new Error('client disconnected');
      return stale;
    }],
  ]) {
    const r = await reduceHistory(['relink'], run);
    assert.equal(r.status, status);
    assert.equal(r.minimal, false);
    assert.ok(r.trials.length > 0);
    assert.equal(r.trials[0].phase, 'original');
  }
});

test('even a one-confirmation exploration reruns the final answer and checks repeated candidates', async () => {
  const calls = [];
  const repeated = await reduceHistory(['same', 'same'], steps => {
    if (steps.length === 2) return stale;
    calls.push(steps);
    return calls.length === 1 ? pass : other;
  }, { confirmations: 1 });
  assert.equal(repeated.status, 'unstable');
  assert.deepEqual(calls, [['same'], ['same']]);
  const final = await reduceHistory(['same'], (steps, { phase }) =>
    phase === 'final' ? pass : steps.length ? stale : invalid, { confirmations: 1 });
  assert.equal(final.status, 'unstable');
  assert.equal(final.trials.at(-1).phase, 'final');
});

test('reject invalid plans and non-replayable data before opening a workspace', async () => {
  let calls = 0;
  const observe = () => { calls++; return stale; };
  const cycle = {};
  cycle.ref = cycle;
  for (const steps of [[], null, 'night', [undefined], [NaN], [Infinity], [1n], [{ ref: undefined }], [new Date(0)], [cycle]]) {
    await assert.rejects(reduceHistory(steps, observe));
  }
  for (const options of [{ confirmations: 0 }, { confirmations: 1.5 }, { maxTrials: -1 }, { maxTrials: Infinity }]) {
    await assert.rejects(reduceHistory(['a'], observe, options));
  }
  assert.equal(calls, 0);
});
