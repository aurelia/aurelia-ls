import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapFrames, sampleSummary } from './profile.mjs';

const f = {
  frames: [
    { id: 1, parent: null, category: 'server', line: 0, column: 0 },
    { id: 2, parent: 1, category: 'typescript', bytes: 124 },
  ],
  start: 5, end: 100, clockErrorMs: 1, dropped: { samples: 0, frames: 0, gc: 0 },
  gc: [{ start: 15, end: 17 }, { start: 16, end: 20 }],
};
const map = {
  version: 3, names: [], mappings: 'AAAA',
  sources: ['file:///private/machine/packages/language-server/src/transport.ts'],
};
const calls = [{ step: 'first', start: 10, end: 35 }, { step: 'second', start: 30, end: 50 }];
const mapped = mapFrames(f.frames, map);
test('only known package-relative mappings survive; a TS leaf retains both category and calling owner', () => {
  assert.deepEqual(mapped, [[1, 'language-server/src/transport.ts', 1]]);
  assert.deepEqual(mapFrames(f.frames, { ...map, sources: ['file:///private/package/transport.ts'] }), []);
  const samples = [5, 10.9, 20, 33, 40, 60].map(at => ({ at, id: 2 }));
  const r = sampleSummary({ ...f, samples, mapped, mode: 'cpu' }, calls);
  assert.deepEqual(r.leaves, { typescript: 6 });
  assert.deepEqual(r.byStep.map(row => [row.step, row.owners[0][1]]),
    [['instrument edges', 1], ['ambiguous', 2], ['first', 1], ['second', 1], ['outside requests', 1]]);
  assert.equal(r.gcUnionMs, 5);
  assert.deepEqual(r.gcByStep.map(row => row.overlapMs), [5, 0]);
});
test('allocation samples have no request timestamps; no credit for incomplete trees', () => {
  const input = { ...f, mapped, mode: 'allocation' };
  const r = sampleSummary(input, calls);
  assert.deepEqual(r.byStep, [{ step: 'whole run', owners: [[mapped[0][1], 124]],
    hotSites: [[mapped[0][1] + ':1', 124]] }]);
  assert.throws(() => sampleSummary({ ...input, dropped: { frames: 1 } }, calls));
  assert.throws(() => sampleSummary({ ...input, frames: f.frames.slice(1) }, calls));
});
