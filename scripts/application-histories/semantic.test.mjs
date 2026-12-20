import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchPaths } from './dispatch.mjs';
import { initialState } from './generate.mjs';
import { discrepancy, replay } from './semantic.mjs';

test('a stale but consistent analysis cannot substitute for the selected provider', () => {
  const state = { ...initialState(), provider: 'night', script: 'leader' };
  const source = '<p>${trips[0].destination}</p>\r\n<div>🚌 ${driver}</div>';
  const file = 'vendor/night/shift.html';
  const start = source.indexOf('trips[0]');
  const driver = source.indexOf('driver');
  const expected = {
    owners: [['@dispatch/night'], ['@dispatch/shift']],
    bindings: 13, coverage: ['complete', 'complete'],
    sites: [[file, start, start + 8, 'unchanged']], missing: [[file, driver, driver + 6]],
  };
  assert.equal(discrepancy(state, source, expected), null);
  for (const [failure, altered] of [
    ['lost-template:night', { bindings: 0, sites: [], missing: [] }],
    ['project-ownership', { owners: expected.owners.toReversed() }],
    ['linked-reader', { sites: [['vendor/shift/shift.html', start, start + 8, 'unchanged']] }],
    ['missing-read', { missing: [[file, driver - 1, driver + 5]] }],
    ['missing-read', { missing: [] }],
    ['incomplete-analysis', { coverage: ['complete', 'open'] }],
  ]) assert.equal(discrepancy(state, source, { ...expected, ...altered }), failure);
  assert.equal(discrepancy({ ...state, provider: 'detached' }, source, expected), 'detached-provider');
});

test('a retained dispatch app converges across attach-first, edit-first and a fresh canonical route', async () => {
  const [a, b] = [dispatchPaths.attachFirst, dispatchPaths.editFirst];
  const result = await replay([
    'inspect', ...a.slice(0, 2), 'inspect', ...a.slice(2), 'inspect',
    ...dispatchPaths.restore, 'inspect', ...b.slice(0, -1), 'inspect', 'night', 'inspect',
  ]);
  assert.equal(result.status, 'pass', JSON.stringify(result));
  const [start, broken, first, restored, inactive, second] = result.evidence;
  assert.deepEqual(restored.warm, start.warm);
  assert.equal(restored.digest, start.digest);
  assert.equal(broken.warm.missing.length, 1);
  assert.equal(broken.reused, false);
  assert.equal(inactive.warm.missing.length, 0);
  assert.notEqual(inactive.digest, first.digest);
  assert.equal(second.digest, first.digest);
  assert.deepEqual(second.warm, first.warm);
  assert.equal(second.reused, false);
});
