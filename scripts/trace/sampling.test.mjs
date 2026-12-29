import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { startSampling } from './sampling.mjs';

const now = () => Number(process.hrtime.bigint()) / 1e6;

function assertFrames(report) {
  const ids = new Set();
  for (const { id, parent, category, line, column, bytes } of report.frames) {
    assert(!ids.has(id));
    if (parent !== null) assert(ids.has(parent));
    ids.add(id);
    assert.match(category, /^(server|typescript|node|root|gc|idle|other)$/);
    assert(Number.isInteger(line) && Number.isInteger(column));
    if (report.mode === 'allocation') assert(Number.isFinite(bytes) && bytes >= 0);
    else assert.equal(bytes, undefined);
  }
  assert(ids.size > 0);
  assert.doesNotMatch(JSON.stringify(report), /sampling\.test|privateFrameName|file:|scriptId|functionName|sourceURL/);
  return ids;
}

test('CPU samples use the request clock and reference only emitted frames', async () => {
  const stop = await startSampling('cpu');
  await assert.rejects(startSampling('allocation'), /Already sampling/);
  const started = now();
  function privateFrameName() {
    // Busy, but with no assertion about sample frequency or the time taken.
    while (now() - started < 65) { /* exercise the local profiler */ }
  }
  privateFrameName();
  const finished = now();
  const report = await stop();
  await assert.rejects(stop(), /already stopped/);
  assert(report.start <= started && finished <= report.end);
  const ids = assertFrames(report);
  assert.deepEqual(report.dropped, { frames: 0, samples: 0, gc: 0 });
  assert(report.samples.every(({ at, id }) => Number.isFinite(at) && ids.has(id)));
  const error = report.clockErrorMs;
  assert(Number.isFinite(error) && error >= 0);
  assert(report.samples.some(({ at }) => at >= started - error && at <= finished + error));
});

test('allocation estimates are run-wide, not timestamped or a live heap measurement', async () => {
  const stop = await startSampling('allocation');
  const values = Array.from({ length: 12_000 }, (_, i) => new Array(64).fill(i));
  const report = await stop();
  assert.equal(values.at(-1)[0], 11_999);
  assertFrames(report);
  assert(report.frames.some(frame => frame.bytes > 0));
  assert.equal(report.samples, undefined);
  assert.deepEqual(report.dropped, { frames: 0, samples: 0, gc: 0 });
});

test('caps signal loss and GC intervals share the workload clock', async () => {
  // Force GC only in this test child, never in the measured workload.
  const url = new URL('./sampling.mjs', import.meta.url);
  const script = `
    import { startSampling } from ${JSON.stringify(url.href)};
    const stop = await startSampling('cpu', { frames: 1, samples: 1, gc: 1 });
    for (let i = 0; i < 5; i++) {
      global.gc();
      await new Promise(resolve => setImmediate(resolve));
    }
    console.log(JSON.stringify(await stop()));
  `;
  const report = JSON.parse(execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
    encoding: 'utf8', windowsHide: true,
  }));
  const ids = assertFrames(report);
  assert.equal(ids.size, 1);
  assert(report.samples.length <= 1 && report.samples.every(sample => ids.has(sample.id)));
  assert.equal(report.gc.length, 1);
  assert(Object.values(report.dropped).every(n => n > 0));
  const [gc] = report.gc;
  assert(gc.start <= gc.end && gc.end >= report.start && gc.start <= report.end);
  assert(Number.isInteger(gc.kind) && Number.isInteger(gc.flags));
  await assert.rejects(startSampling('cpu', { samples: Infinity }), RangeError);
  await assert.rejects(startSampling('allocation', { intervalBytes: 0 }), RangeError);
  await assert.rejects(startSampling('cpu', { intervalUs: 1 }), RangeError);
  await assert.rejects(startSampling('other'), /Expected cpu or allocation/);
});
