import assert from 'node:assert/strict';
import test from 'node:test';
import { measureEffect } from './effect.mjs';

const task = { goals: ['requested'], safeguards: ['existing'] };
function observe(overrides) {
  const checks = {
    implementation: true, 'typescript:.': true, requested: true, existing: true, ...overrides,
  };
  return measureEffect(task, Object.entries(checks)
    .filter(([, value]) => value !== undefined).map(([id, passed]) => ({ id, passed })));
}

test('a completed change with a broken control is not a clean result', () => {
  assert.deepEqual(observe({ existing: false }), {
    essential: true, harmful: true, missed: [], harms: ['existing'], unverified: [],
  });
  assert.deepEqual(observe({ requested: false }), {
    essential: false, harmful: false, missed: ['requested'], harms: [], unverified: [],
  });
});

test('no change, no observation and a regression are different states', () => {
  const abstained = observe({ implementation: false });
  assert.equal(abstained.essential, false);
  assert.equal(abstained.harmful, false);
  const partial = observe({ existing: undefined });
  assert.equal(partial.essential, true);
  assert.equal(partial.harmful, null);
  assert.deepEqual(partial.unverified, ['existing']);
  const broken = observe({ 'typescript:.': false, existing: undefined, requested: undefined });
  assert.equal(broken.harmful, true);
  assert.equal(broken.essential, null);
});

test('explanatory failures cannot change the measured effect', () => {
  assert.deepEqual(observe({ answer: false }), observe({ answer: true }));
  const failed = observe({ runtime: false });
  assert.equal(failed.essential, null);
  assert.equal(failed.harmful, null);
  assert.deepEqual(failed.unverified, ['runtime']);
});

test('ambiguous and duplicate measurement ids fail qualification', () => {
  assert.throws(() => measureEffect(task, [{ id: 'existing', passed: true }, { id: 'existing', passed: false }]));
  assert.throws(() => measureEffect({ goals: ['existing'], safeguards: ['existing'] }, []));
});
