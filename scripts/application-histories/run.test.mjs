import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runHistory } from './run.mjs';

const profile = 'migration';
const steps = ['inspect', 'hold', 'night', 'page', 'inspect'];
const failure = { status: 'fail', signature: 'migration:orphaned-cursor:answered-absent' };

test('a later failure cannot stand in for the one that prompted reduction', async () => {
  for (const later of [{ ...failure, signature: 'migration:active:wrong-source' }, { status: 'pass' }]) {
    let runs = 0;
    const result = await runHistory({ profile, steps }, {}, async () => runs++ ? later : failure);
    assert.equal(runs, 2);
    assert.equal(result.reduction.status, 'unstable');
    assert.equal(result.reduction.signature, failure.signature);
    assert.equal(result.reduction.minimal, false);
    assert.deepEqual(result.reduction.smallest, steps);
  }
});

test('the replay boundary distinguishes no issuer, bad setup, and a real failed observation', async () => {
  const missing = await runHistory({ profile, steps: ['night', 'page'] }, {}, () => assert.fail('Unexpected replay'));
  assert.equal(missing.initial.status, 'invalid');
  for (const execute of [() => { throw new Error('incomplete setup'); }, () => ({ status: 'fail' }), () => null]) {
    const result = await runHistory({ profile, steps }, {}, execute);
    assert.equal(result.initial.status, 'unavailable');
    assert.equal(result.reduction, undefined);
  }
  const result = await runHistory({ profile, steps }, {}, (name, actions) => {
    assert.equal(name, profile);
    return actions.join(' ').includes('hold night page') ? failure : { status: 'pass' };
  });
  assert(result.reduction.minimal);
  assert.deepEqual(result.reduction.smallest, ['hold', 'night', 'page']);
  assert.deepEqual(result.reduction.indices, [1, 2, 3]);
  assert(result.reduction.trials.some(row => row.status === 'invalid'));
});

test('the CLI rejects impossible or ambiguous traces before opening an application', () => {
  for (const args of [
    ['--profile', 'migration', '--actions', 'page'],
    ['--profile', 'editor', '--actions', 'open,restart,draft,inspect'],
    ['--actions', 'day,inspect', '--seed', '7'],
    ['--profile', 'unknown'], ['--steps', '0'], ['--count', '1.2'], ['--smallest'],
  ]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('explore.mjs', import.meta.url)), ...args],
      { encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /No valid history|Choose generated|Unknown history profile|Invalid --|needs --replay/);
  }
});
