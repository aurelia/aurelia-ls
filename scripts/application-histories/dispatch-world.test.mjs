import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fixtureInputs } from '../release-hosts/install.mjs';
import { checkPackageEntries, published } from '../release-versions-matrix.mjs';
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

test('the same release label does not admit a different staged compiler', t => {
  const world = createDispatchWorld();
  t.after(world.dispose);
  const name = '@aurelia/template-compiler';
  const directory = path.resolve(world.root, '../node_modules', name);
  const census = JSON.parse(readFileSync(new URL('../release-census.json', import.meta.url), 'utf8'));
  const check = () => checkPackageEntries(directory, name, published.rc2, census.releases[published.rc2].packages[name]);
  check();
  appendFileSync(path.join(directory, 'dist/esm/index.mjs'), '\n// changed\n');
  assert.throws(check, /Installed file differs from RC census/);
});
