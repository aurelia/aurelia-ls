import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fixtureInputs } from '../release-hosts/install.mjs';
import { dispatchPaths } from './dispatch.mjs';
import { createDispatchWorld, observeDispatch } from './dispatch-world.mjs';

test('a link-only change has its own identity, and a restored app matches a separately staged app', t => {
  const first = createDispatchWorld();
  t.after(first.dispose);
  const second = createDispatchWorld();
  t.after(second.dispose);
  assert.notEqual(first.root, second.root);
  const before = observeDispatch(first);
  assert.deepEqual(observeDispatch(second), before);
  const files = fixtureInputs(first.root);
  first.apply('night');
  const attached = observeDispatch(first);
  assert.equal(attached.provider, 'night');
  first.apply('detach');
  assert.equal(new Set([before, attached, observeDispatch(first)].map(x => x.digest)).size, 3);
  assert.deepEqual(fixtureInputs(first.root), files);
  first.apply('day');
  for (const step of dispatchPaths.attachFirst) first.apply(step);
  for (const step of dispatchPaths.editFirst) second.apply(step);
  assert.deepEqual(observeDispatch(first), observeDispatch(second));
  assert.deepEqual({ ...observeDispatch(first), digest: null }, {
    provider: 'night', script: 'leader', view: 'leader', preserve: true, project: '@dispatch/relief', digest: null,
  });
  for (const step of dispatchPaths.restore) first.apply(step);
  assert.deepEqual(observeDispatch(first), before);
  first.dispose();
  assert.equal(existsSync(first.root), false);
  assert.equal(observeDispatch(second).provider, 'night');
});
