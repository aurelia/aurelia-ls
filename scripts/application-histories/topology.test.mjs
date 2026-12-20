import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay } from './topology.mjs';

test('a project rekey and a config move reach the same active dependencies in either order', async () => {
  const rekeyFirst = await replay(['inspect', 'rekey', 'inspect', 'extend', 'inspect']);
  const extendFirst = await replay(['inspect', 'extend', 'inspect', 'rekey', 'inspect']);
  for (const result of [rekeyFirst, extendFirst]) {
    assert.equal(result.status, 'pass', result.signature);
    assert.deepEqual(result.evidence.map(row => row.reused), [null, false, false]);
    const [first, , last] = result.evidence;
    assert.deepEqual(first.dependencies, ['day', 'first']);
    assert.deepEqual(last.dependencies, ['day', 'second']);
    assert.deepEqual(first.owners, [['@dispatch/shift'], ['@dispatch/night']]);
    assert.deepEqual(last.owners, [['@dispatch/shift'], ['@dispatch/relief']]);
  }
  assert.notDeepEqual(rekeyFirst.evidence[1].state, extendFirst.evidence[1].state);
  assert.deepEqual(rekeyFirst.evidence[2], extendFirst.evidence[2]);
});

test('restart forgets the issuer but retains the physical package, settings and provider', async () => {
  const result = await replay([
    'inspect', 'night', 'preserve', 'rekey', 'extend', 'inspect',
    'restart', 'inspect', 'undoExtend', 'undoRekey', 'follow', 'day', 'inspect',
  ]);
  assert.equal(result.status, 'pass', result.signature);
  const [initial, changed, reopened, restored] = result.evidence;
  assert.equal(changed.state.provider, 'night');
  assert.equal(changed.state.base, 'second');
  assert.deepEqual(reopened, { ...changed, reused: null });
  assert.deepEqual(restored, { ...initial, reused: false });
});
