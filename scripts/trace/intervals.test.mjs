import assert from 'node:assert/strict';
import test from 'node:test';
import { partition } from './intervals.mjs';

const span = (name, start, end, kind = 'scope') => ({ name, start, end, kind });
const owners = p => p.timeline.map(s => [s.start, s.end, s.kind, s.name, s.fsMs]);
const total = (p, name, kind = 'scope') => p.totals.find(t => t.name === name && t.kind === kind);
const sum = (rows, key) => rows.reduce((v, r) => v + r[key], 0);
const near = (a, b) => assert(Math.abs(a - b) <= 1e-10 * Math.max(1, Math.abs(b)), a + ' vs ' + b);

function conserved(p, start, end) {
  let at = start;
  for (const s of p.timeline) {
    assert.equal(s.start, at);
    assert(s.end > s.start);
    assert(s.fsMs >= 0 && s.fsMs <= s.end - s.start + 1e-9);
    at = s.end;
  }
  assert.equal(at, end);
  near(p.elapsedMs, p.coveredMs + p.gapMs + p.ambiguousMs);
  near(p.fsMs, sum(p.timeline, 'fsMs'));
  near(p.fsMs, sum(p.fsConsumers, 'ms'));
  assert.equal(sum(p.fsConsumers, 'calls'), sum(p.totals.filter(r => r.kind === 'fs'), 'calls'));
  near(p.fsMs, sum(p.totals.filter(r => r.kind === 'fs'), 'exclusiveMs') + p.fsAmbiguousMs);
  near(p.coveredMs, sum(p.totals.filter(r => r.kind !== 'fs'), 'exclusiveMs'));
  for (const r of p.totals) {
    assert(r.exclusiveMs <= r.inclusiveMs + 1e-9);
    assert(r.fsMs <= r.inclusiveMs + 1e-9);
    assert(r.exclusiveFsMs <= r.exclusiveMs + 1e-9);
  }
}

test('retrospective phase, recursion and FS are not three additive charges', () => {
  const events = [
    span('query', 1, 13, 'async'), span('work', 2, 12), span('work', 3, 10),
    span('read', 4, 9, 'fs'), span('stat', 5, 6, 'fs'), span('work', 4, 7, 'phase'),
  ];
  const p = partition({ start: 0, end: 15, events });
  assert.deepEqual(owners(p), [
    [0, 1, 'gap', null, 0], [1, 2, 'async', 'query', 0], [2, 4, 'scope', 'work', 0],
    [4, 7, 'phase', 'work', 3], [7, 12, 'scope', 'work', 2], [12, 13, 'async', 'query', 0],
    [13, 15, 'gap', null, 0],
  ]);
  assert.deepEqual(total(p, 'work'), {
    kind: 'scope', name: 'work', calls: 2, inclusiveMs: 10, exclusiveMs: 7, fsMs: 5, exclusiveFsMs: 2,
  });
  assert.equal(total(p, 'query', 'async').exclusiveMs, 2);
  assert.equal(total(p, 'read', 'fs').exclusiveMs, 4);
  assert.equal(p.fsMs, 5);
  assert.equal(p.complete, true);
  conserved(p, 0, 15);
});

test('same-start and same-end children beat their containing event, not the last published value', () => {
  const events = Object.freeze([
    span('prepare', 0, 3, 'phase'), span('publish', 3, 8), span('outer', 0, 8),
    span('prepare', 0, 3, 'phase'),
  ].map(Object.freeze));
  const p = partition({ start: 0, end: 8, events });
  assert.deepEqual(owners(p), [[0, 3, 'phase', 'prepare', 0], [3, 8, 'scope', 'publish', 0]]);
  assert.equal(total(p, 'prepare', 'phase').calls, 2);
  assert.equal(total(p, 'outer').exclusiveMs, 0);
  assert.deepEqual(partition({ start: 0, end: 8, events: [...events].reverse() }), p);
});

test('a crossing is not resolved by duration, clipping, priority or opening order', () => {
  const events = [
    span('X', -4, 8, 'async'), span('Y', -1, 9), span('inner', 1, 3, 'phase'),
    span('stat', 2, 5, 'fs'), span('short', 4, 4.5),
  ];
  const p = partition({ start: 0, end: 6, events });
  assert.deepEqual(owners(p), [
    [0, 1, 'ambiguous', null, 0], [1, 3, 'phase', 'inner', 1], [3, 4, 'ambiguous', null, 1],
    [4, 4.5, 'scope', 'short', 0.5], [4.5, 6, 'ambiguous', null, 0.5],
  ]);
  assert.equal(p.clipped, 2);
  assert.equal(p.ambiguousMs, 3.5);
  assert.equal(p.complete, false);
  conserved(p, 0, 6);
  assert.equal(partition({ start: 0, end: 6, events: [events[1], span('outer', -4, 10)] })
    .timeline[0].name, 'Y');
});

test('ties across owners and ambiguous FS operations are separate, still conserve elapsed', () => {
  const p = partition({ start: 0, end: 12, events: [
    span('checker', 1, 9), span('checker', 1, 9, 'phase'), span('other', 3, 5),
    span('a', 0, 6, 'fs'), span('b', 5, 10, 'fs'), span('b', 10, 11, 'fs'),
  ] });
  assert.deepEqual([p.coveredMs, p.ambiguousMs, p.gapMs, p.fsMs, p.fsAmbiguousMs], [2, 6, 4, 11, 1]);
  assert.equal(p.timeline.at(-1).fsMs, 2);
  assert.equal(total(p, 'a', 'fs').exclusiveMs, 5);
  assert.equal(total(p, 'b', 'fs').exclusiveMs, 5);
  conserved(p, 0, 12);
  const only = partition({ start: 0, end: 8, events: [
    span('call', 0, 8), span('a', 0, 6, 'fs'), span('b', 5, 8, 'fs'),
  ] });
  assert.deepEqual([only.coveredMs, only.fsMs, only.fsAmbiguousMs, only.complete], [8, 8, 1, false]);
});

test('invalid input, external drops, closed zeroes and half-open disjoint intervals are distinct', () => {
  const p = partition({ start: 1, end: 5, dropped: 7, events: [
    span('zero', 3, 3), span('past', -1, 1), span('future', 5, 9), span('__proto__', 2, 8),
    null, span('back', 3, 2), span('open', 3, null), span('nan', NaN, 4),
    span('infinite', 1, Infinity), span('', 1, 2), span('unknown', 1, 2, 'other'),
  ] });
  assert.deepEqual([p.invalid, p.dropped, p.zero, p.outside, p.clipped, p.complete], [7, 7, 1, 2, 1, false]);
  assert.deepEqual(owners(p), [[1, 2, 'gap', null, 0], [2, 5, 'scope', '__proto__', 0]]);
  assert.equal(partition({ start: 0, end: 1, events: [], dropped: 1 }).complete, false);
  assert.equal(partition({ start: 0, end: 1, events: [span('open', 0)] }).complete, false);
  for (const x of [{ start: 2 }, { end: Infinity }, { dropped: -1 }, { dropped: 0.5 }, { events: {} }]) {
    assert.throws(() => partition({ start: 0, end: 1, events: [], ...x }));
  }
});

test('preserves fractional stamps, empty windows and unobserved time', () => {
  const t = 159518459.718;
  const p = partition({ start: t, end: t + 0.3, events: [
    span('brief', t + 0.1, t + 0.100001), span('read', t, t + 0.2, 'fs'),
  ] });
  assert.equal(p.coveredMs, t + 0.100001 - (t + 0.1));
  assert.equal(p.fsMs, t + 0.2 - t);
  conserved(p, t, t + 0.3);
  assert.deepEqual(owners(partition({ start: -1, end: 1, events: [] })), [[-1, 1, 'gap', null, 0]]);
  const empty = partition({ start: 3, end: 3, events: [span('x', 0, 8)] });
  assert.deepEqual(empty.timeline, []);
  assert.equal(empty.outside, 1);
  conserved(empty, 3, 3);
});

// Independent oracle: check containment and multiplicity on each integer cell,
// not a second version of the sweep. Includes retrospective order, ties and crossing siblings.
test('one file operation spanning an inner owner counts once but charges each consumer only its share', () => {
  const cost = partition({ start: 10, end: 30, events: [
    span('graph', 10, 28), span('binding', 12, 16), span('read', 9, 20, 'fs'), span('read', 29, 30, 'fs'),
  ] });
  assert.deepEqual(cost.fsConsumers, [
    { kind: 'scope', name: 'graph', operation: 'read', calls: 1, ms: 6 },
    { kind: 'scope', name: 'binding', operation: 'read', calls: 0, ms: 4 },
    { kind: 'gap', name: null, operation: 'read', calls: 1, ms: 1 },
  ]);
});

test('deterministic cell oracle and permutation check', () => {
  let state = 179;
  const rnd = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const key = e => [e.kind, e.name].join(':');
  function winner(events) {
    if (!events.length) return 'gap:';
    const votes = events.filter(x => events.every(y => y.start <= x.start && y.end >= x.end));
    const owners = new Set(votes.map(key));
    return owners.size === 1 ? key(votes[0]) : 'ambiguous:';
  }
  for (let trial = 0; trial < 400; trial++) {
    const events = Array.from({ length: rnd(33) }, () => {
      const t = rnd(21) - 6;
      return span(String(rnd(4)), t, t + rnd(10), ['fs', 'async', 'scope', 'phase'][rnd(4)]);
    });
    const p = partition({ start: 0, end: 10, events });
    conserved(p, 0, 10);
    assert.deepEqual(p, partition({ start: 0, end: 10, events: [...events].reverse() }));
    const cells = Array.from({ length: 10 }, (_, t) => {
      const active = events.filter(x => x.start <= t && x.end > t);
      const wall = winner(active.filter(x => x.kind !== 'fs'));
      const fs = winner(active.filter(x => x.kind === 'fs'));
      assert.equal(key(p.timeline.find(s => s.start <= t && s.end > t)), wall);
      return { active, wall, fs };
    });
    assert.equal(p.fsAmbiguousMs, cells.filter(c => c.fs === 'ambiguous:').length);
    for (const row of p.totals) {
      const inside = c => c.active.some(s => key(s) === key(row));
      const owns = c => key(row) === (row.kind === 'fs' ? c.fs : c.wall);
      const file = c => c.fs !== 'gap:';
      assert.equal(row.inclusiveMs, cells.filter(inside).length);
      assert.equal(row.exclusiveMs, cells.filter(owns).length);
      assert.equal(row.fsMs, cells.filter(c => inside(c) && file(c)).length);
      assert.equal(row.exclusiveFsMs, cells.filter(c => owns(c) && file(c)).length);
    }
    for (const s of p.timeline) assert.equal(s.fsMs, cells.slice(s.start, s.end).filter(c => c.fs !== 'gap:').length);
  }
});
