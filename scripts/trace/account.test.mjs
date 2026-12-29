import test from 'node:test';
import assert from 'node:assert/strict';
import { account, joinStdio } from './account.mjs';
import { SCHEMA } from './recorder.mjs';

// Independent packed fixture, in milliseconds. One reply cuts off a scope;
// five milliseconds of it overlap the next request, as does background work.
const pack = (Type, values) => Buffer.from(new Type(values).buffer).toString('base64');
function recording() {
  return {
    schema: SCHEMA, capacity: 6, used: 6, timebase: 100, drift: 0,
    dropped: { spans: 0, requests: 0, labels: 0, decisions: 0, mismatches: 0 },
    requests: [
      { slot: 1, method: 'read', direction: 'request', id: 1, start: 5, end: 20 },
      { slot: 2, method: 'read', direction: 'request', id: 2, start: 20, end: 30 },
      { slot: 3, method: 'other', direction: 'response', id: 2, start: 28, end: 29 },
    ],
    labels: [
      { kind: 'scope', name: 'query' }, { kind: 'phase', name: 'lookup' },
      { kind: 'fs', name: 'stat' }, { kind: 'async', name: 'outside' },
    ],
    decisions: [{ slot: 0, at: 4, reason: 'init' }, { slot: 1, at: 21, reason: 'expired' }],
    owner: pack(Uint16Array, [0, 1, 1, 1, 0, 2]),
    label: pack(Uint16Array, [3, 0, 1, 2, 3, 0]),
    start: pack(Float64Array, [3, 5, 8, 9, 21, 26]),
    end: pack(Float64Array, [6, 25, 12, 11, 24, 28]),
  };
}

test('exclusive wall costs reconcile; FS is a subset and unrelated work is not lent to a new owner', () => {
  const { rows: [first, next], unowned, lateAndUnowned, complete } = account(recording());
  assert(complete);
  assert.equal(first.cost.elapsedMs, 15);
  assert.equal(first.cost.fsMs, 2);
  assert.deepEqual(first.cost.totals.map(t => [t.name, t.inclusiveMs, t.exclusiveMs, t.exclusiveFsMs]), [
    ['stat', 2, 2, 2], ['lookup', 4, 4, 2], ['query', 15, 11, 0],
  ]);
  assert.equal(first.after.observedMs, 5);
  assert.equal(first.unrelatedOrLate.observedMs, 1);
  assert.equal(first.decisions[0].reason, 'expired');
  assert.equal(next.cost.coveredMs, 2);
  assert.equal(next.cost.gapMs, 8);
  assert.equal(next.gapOverlap.observedMs, 5);
  assert.deepEqual(next.gapOverlap.sources.map(s => [s.slot, s.observedMs]), [[0, 3], [1, 5]]);
  assert.equal(first.gapOverlap.observedMs, 0);
  assert.equal(next.unrelatedOrLate.observedMs, 5);
  assert.deepEqual(next.decisions, []);
  assert.equal(unowned.decisions[0].reason, 'init');
  assert.equal(unowned.observedMs, 6);
  assert.deepEqual(lateAndUnowned, { observedMs: 8, syncMs: 5, fsMs: 0 });
});

test('incomplete work is not reported as a successful zero duration; malformed vectors fail', () => {
  const trace = recording();
  trace.end = pack(Float64Array, [6, 25, 12, 11, 24, 0]);
  trace.requests[1].end = null;
  const report = account(trace);
  assert.equal(report.complete, false);
  assert.equal(report.open, 1);
  assert.equal(report.rows[1].pending, true);
  assert.equal(report.rows[1].cost, undefined);
  assert.throws(() => account({ ...trace, start: '' }), /Incomplete trace vector/);
  assert.throws(() => account({ ...trace, owner: pack(Uint16Array, [0, 1, 1, 1, 0, 9]) }));
  assert.throws(() => account({ ...trace, end: pack(Float64Array, [6, 25, 12, 11, 24, 25]) }));
});

test('stdio requires a one-to-one directed history, except for cancellation before dispatch', () => {
  const trace = recording();
  const ledger = account(trace);
  const a = { id: 1, method: 'read', step: 'first', start: 102, end: 121 };
  const b = { id: 2, method: 'read', step: 'second', start: 118, end: 131 };
  const c = { id: 3, method: 'read', step: 'cancel', start: 133, end: 134 };
  const join = calls => joinStdio(calls, trace, ledger);
  const [first, second, cancel] = join([a, b, { ...c, code: -32800 }]);
  assert.deepEqual([first.beforeMs, first.serverMs, first.afterMs, first.clientMs], [3, 15, 1, 19]);
  assert.equal(second.slot, 2);
  assert.equal(cancel.status, 'cancelled-before-dispatch');
  assert.throws(() => join([a, { ...b, end: 117 }]), /Invalid client interval/);
  assert.throws(() => join([a, { ...b, start: 130 }]), /Dispatch precedes client request/);
  // A response can arrive just before the handler's finally runs.
  assert.equal(join([a, { ...b, end: 129.875 }])[1].afterMs, -0.125);
  assert.throws(() => join([a, b, c]), /Missing or duplicate/);
  assert.throws(() => join([a, { ...b, method: 'wrong' }]), /Missing or duplicate/);
  assert.throws(() => join([a, b, b]));
  assert.throws(() => join([b]), /unoffered request/);
});
