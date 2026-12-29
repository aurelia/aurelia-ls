import assert from 'node:assert/strict';
import test from 'node:test';
import { occurrences } from './occurrences.mjs';
import { SCHEMA } from './recorder.mjs';
import { account } from './account.mjs';

const pack = (T, items) => Buffer.from(new T(items).buffer).toString('base64');
const trace = {
  schema: SCHEMA, capacity: 9, used: 8, timebase: 10, drift: 0,
  dropped: { spans: 0, labels: 0, decisions: 0, requests: 0, mismatches: 0 },
  labels: [{ name: 'Dir.readSync', kind: 'fs' }, { name: 'query', kind: 'scope' }],
  requests: [{ slot: 1, start: 1, end: 9 }, { slot: 2, start: 9, end: null }],
  decisions: [],
  start: pack(Float64Array, [1, 2, 3, 5, 9, 10, 11, 0]),
  end: pack(Float64Array, [10, 2, 4, 5, 9, 10, 11, 0]),
  label: pack(Uint16Array, [1, 0, 0, 0, 0, 0, 1, 0]),
  owner: pack(Uint16Array, [1, 1, 1, 1, 1, 1, 2, 0]),
};

test('same-tick calls change occurrence counts, never duration, owner or loss semantics', () => {
  const a = occurrences(trace);
  assert.deepEqual([a.used, a.closed, a.sameTick, a.open, a.pending], [8, 7, 5, 1, [2]]);
  assert.equal(a.rows[0].slot, 0);
  assert.equal(a.rows[0].open, 1);
  const files = a.rows.find(r => r.slot === 1 && r.kind === 'fs');
  assert.deepEqual(files, { name: 'Dir.readSync', kind: 'fs', slot: 1,
    closed: 5, sameTick: 4, startsAfterEnd: 1, startsAtEnd: 1, open: 0 });
  assert.equal(a.rows.find(r => r.slot === 1 && r.kind === 'scope').closed, 1);
  const ledger = account(trace);
  assert.equal(ledger.complete, false);
  assert.equal(ledger.rows[0].cost.fsMs, 1);
  assert.equal(ledger.rows[0].cost.totals.find(t => t.kind === 'fs').calls, 1);
});

test('reject dropped and corrupted inputs', () => {
  assert.throws(() => occurrences({ ...trace, dropped: { ...trace.dropped, labels: 2 } }));
  assert.throws(() => occurrences({ ...trace, start: '' }));
  assert.throws(() => occurrences({ ...trace, requests: [] }));
  assert.throws(() => occurrences({ ...trace, end: pack(Float64Array, [1, 2, 1, 5, 9, 10, 11, 0]) }));
});
