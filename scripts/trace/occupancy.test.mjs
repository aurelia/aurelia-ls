import test from 'node:test';
import assert from 'node:assert/strict';
import { occupancy } from './occupancy.mjs';
import { partition } from './intervals.mjs';

const event = (start, end, kind = 'scope') => ({ start, end, kind, name: kind });

test('activity finishing after dispatch is visible but suspended lifetimes are not execution', () => {
  const measure = occupancy([
    event(4, 9), event(3, 25, 'async'), event(6, 8, 'fs'), event(7, 9, 'phase'), event(12, 14, 'fs'),
  ]);
  assert.deepEqual(measure(), { observedMs: 22, syncMs: 7, fsMs: 4 });
  assert.deepEqual(measure([event(0, 7)]), { observedMs: 4, syncMs: 3, fsMs: 1 });
  assert.deepEqual(measure([event(7, 15), event(0, 9), event(2, 8)]), { observedMs: 12, syncMs: 7, fsMs: 4 });
  assert.deepEqual(measure([event(15, 25)]), { observedMs: 10, syncMs: 0, fsMs: 0 });
  assert.deepEqual(measure([]), { observedMs: 0, syncMs: 0, fsMs: 0 });
  assert.throws(() => measure([event(1, null)]));
  assert.throws(() => occupancy([event(4, 2)]));
});

test('detached owner overlaps the next request, but only part coincides with a gap', () => {
  const events = [event(1, 23, 'async'), event(5, 6), event(6, 8, 'fs'), event(9, 12, 'phase')];
  const next = { start: 5, end: 15 };
  const p = partition({ ...next, events: [event(6, 10, 'async'), event(12, 14)] });
  const measure = occupancy(events);
  assert.deepEqual(measure([next]), { observedMs: 10, syncMs: 6, fsMs: 2 });
  assert.deepEqual(measure(p.timeline.filter(x => x.kind === 'gap')), { observedMs: 4, syncMs: 3, fsMs: 0 });
  assert.deepEqual(measure([event(0, 1), event(23, 24)]), { observedMs: 0, syncMs: 0, fsMs: 0 });
});
