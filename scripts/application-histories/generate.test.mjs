import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advance, canonicalSteps, defaultHistory, generateHistory, initialState, profiles, validHistory } from './generate.mjs';

test('the default run observes live providers and actually uses each profile', () => {
  const steps = profile => generateHistory(profile, defaultHistory.seed, defaultHistory.length);
  const browser = steps('browser');
  assert.deepEqual(browser, steps('semantic'));
  const inspected = new Set();
  let state = initialState();
  for (const step of browser) {
    state = advance(state, step);
    if (step === 'inspect') inspected.add(state.provider);
  }
  assert(inspected.has('day') && inspected.has('night'));
  assert.match(steps('editor').join(','), /open,.*draft,night,inspect/);
  assert.match(steps('migration').join(','), /hold,.*night,page/);
  assert.match(steps('topology').join(','), /extend,inspect,rekey,undoExtend,inspect/);
});

test('a saved seed reproduces the order, including a real held-page challenge', () => {
  assert.deepEqual(generateHistory('migration', 73, 9), [
    'rekey', 'hold', 'night', 'page', 'hold', 'inspect', 'restart', 'restart', 'inspect',
  ]);
  for (const profile of profiles) {
    const seen = new Set();
    for (let seed = 0; seed < 100; seed++) {
      const steps = generateHistory(profile, seed, 24);
      assert.deepEqual(steps, generateHistory(profile, seed, 24));
      assert.equal(steps.length, 24);
      assert(validHistory(profile, steps), profile + ' ' + seed);
      for (const step of steps) seen.add(step);
    }
    assert.deepEqual([...seen].sort(), [
      'day', 'night', 'detach', 'rename', 'undoRename', 'repair', 'undoRepair',
      'preserve', 'follow', 'rekey', 'undoRekey', 'inspect', 'restart',
      ...(profile === 'editor' ? ['open', 'draft', 'close'] : profile === 'migration' ? ['hold', 'page'] : []),
      ...(profile === 'topology' ? ['extend', 'undoExtend'] : []),
    ].sort());
  }
});

test('the alternate route preserves disk state but cannot carry a cursor or unsaved draft', () => {
  for (const steps of [
    ['open', 'draft', 'rekey', 'preserve', 'rename', 'night'],
    ['hold', 'night', 'repair', 'detach', 'undoRepair', 'page'],
    ['rename', 'repair', 'rekey', 'preserve', 'night', 'undoRekey', 'follow'],
  ]) {
    const state = steps.reduce(advance, initialState());
    const route = canonicalSteps(state);
    assert.equal(new Set(route).size, route.length);
    assert.deepEqual(route.reduce(advance, initialState()), { ...state, held: false, open: false, dirty: false });
  }
});

test('a reduction cannot invent the missing issuer, buffer or observation', () => {
  for (const [profile, steps] of [
    ['editor', ['draft', 'inspect']], ['editor', ['open', 'restart', 'close', 'inspect']],
    ['migration', ['hold', 'restart', 'page']], ['migration', ['detach', 'hold', 'page']],
    ['semantic', ['hold', 'page']], ['browser', ['day']], ['editor', ['detach', 'open', 'inspect']],
    ['semantic', ['toString', 'inspect']], ['other', ['inspect']],
  ]) assert.equal(validHistory(profile, steps), false);
  assert.equal(validHistory('editor', ['open', 'draft', 'night', 'inspect']), true);
  assert.equal(validHistory('migration', ['hold', 'detach', 'page']), true);
  assert.throws(() => generateHistory('browser', -1, 3));
  assert.throws(() => generateHistory('browser', 42, 0));
});
