// Opt-in for a separate, disposable synthetic workload. Never attach to a
// running server. Sampling changes execution; don't rank runs by this clock.
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';

const now = () => Number(process.hrtime.bigint()) / 1e6;
let active = false;

// Keep only enough of a frame to match the measured artifact's source map.
// In particular, even a function name can be dynamically constructed.
function frame({ url, functionName, lineNumber, columnNumber }, id, parent) {
  const file = url.replaceAll('\\', '/');
  let category = 'other';
  if (!file && functionName === '(garbage collector)') category = 'gc';
  else if (!file && functionName === '(idle)') category = 'idle';
  else if (!file && functionName === '(root)') category = 'root';
  else if (file.startsWith('node:')) category = 'node';
  else if (file.endsWith('/main.cjs')) category = 'server';
  else if (file.endsWith('/typescript/lib/typescript.js')) category = 'typescript';
  return { id, parent, category, line: lineNumber, column: columnNumber };
}

function cpu(report, profile, before, after, limit, intervalUs) {
  const { nodes, samples, timeDeltas, startTime, endTime } = profile;
  if (!samples?.length || samples.length !== timeDeltas?.length) throw new Error('Missing CPU sample timestamps');

  // V8 timestamps are microseconds in its own monotonic clock. The profiler
  // started and stopped inside the corresponding inspector call brackets.
  // Intersect both constraints, allowing a microsecond for rounding.
  const lower = Math.max(before - startTime / 1000, report.end - endTime / 1000) - 0.001;
  const upper = Math.min(report.start - startTime / 1000, after - endTime / 1000) + 0.001;
  if (!(lower <= upper)) throw new Error('Inconsistent CPU sample clock');
  const offset = (lower + upper) / 2;
  report.clockErrorMs = Math.max(report.clockErrorMs, (upper - lower) / 2);
  report.intervalUs = intervalUs;

  // Walk from the root so even a truncated report never has dangling edges.
  const lookup = new Map(nodes.map(node => [node.id, node]));
  const included = new Set();
  const pending = [[nodes[0].id, null]];
  while (pending.length && report.frames.length < limit.frames) {
    const [id, parent] = pending.pop();
    const node = lookup.get(id);
    included.add(id);
    report.frames.push(frame(node.callFrame, id, parent));
    for (const child of node.children ?? []) pending.push([child, id]);
  }
  report.dropped.frames = nodes.length - report.frames.length;
  report.samples = [];
  let stamp = startTime;
  for (let i = 0; i < samples.length; i++) {
    stamp += timeDeltas[i];
    const id = samples[i];
    if (report.samples.length >= limit.samples || !included.has(id)) report.dropped.samples++;
    else report.samples.push({ at: stamp / 1000 + offset, id });
  }
}

function allocation(report, node, parent, maxFrames) {
  // selfSize is a sampling estimate. V8's allocation ordinals are NOT
  // timestamps; these bytes belong to the run, not to an individual request.
  const id = report.frames.length;
  if (id >= maxFrames) report.dropped.frames++;
  else report.frames.push({ ...frame(node.callFrame, id, parent), bytes: node.selfSize });
  for (const child of node.children) allocation(report, child, id, maxFrames);
}

/**
 * Start in the measured isolate and stop exactly once, after the last reply.
 * All times are process.hrtime milliseconds. Attribute only samples strictly
 * inside a request after accounting for clockErrorMs; reject nonzero drops.
 * Caps bound the exported data, not the underlying V8 capture.
 */
export async function startSampling(mode, limits = {}) {
  if (mode !== 'cpu' && mode !== 'allocation') throw new Error('Expected cpu or allocation sampling');
  // For large histories sample less frequently, not with an unbounded tree.
  const intervalBytes = limits.intervalBytes ?? 64 * 1024;
  const intervalUs = limits.intervalUs ?? 2000;
  if (!Number.isInteger(intervalUs) || intervalUs < 1000 || intervalUs > 50_000) {
    throw new RangeError('Invalid CPU interval');
  }
  if (!Number.isInteger(intervalBytes) || intervalBytes < 65536 || intervalBytes > 16 * 1024 * 1024) {
    throw new RangeError('Invalid allocation interval');
  }
  // Even the short allocation history crosses 30k distinct V8 stack
  // nodes. Reject overflow instead of silently assigning its children.
  // Long CPU histories can exceed 130k nodes with only 30k samples.
  const limit = { frames: 262_144, samples: 100_000, gc: 4096 };
  for (const [key, cap] of Object.entries(limit)) {
    const n = limits[key] ?? cap;
    if (!Number.isSafeInteger(n) || n < 1 || n > cap) throw new RangeError('Invalid sample limit');
    limit[key] = n;
  }
  const { Session } = await import('node:inspector/promises');
  if (active) throw new Error('Already sampling this isolate');
  const session = new Session();
  const report = { mode, frames: [], gc: [], dropped: { frames: 0, samples: 0, gc: 0 } };
  const t = now();
  const perf = performance.now();
  const origin = (t + now()) / 2 - perf;
  report.clockErrorMs = now() - t;
  const collect = entries => {
    for (const { startTime, duration, detail } of entries) {
      const start = origin + startTime, end = start + duration;
      if (end < report.start || start > report.end) continue;
      if (report.gc.length >= limit.gc) report.dropped.gc++;
      else report.gc.push({ start, end, kind: detail.kind, flags: detail.flags });
    }
  };
  const observer = new PerformanceObserver(list => collect(list.getEntries()));
  const release = () => {
    observer.disconnect();
    session.disconnect();
    active = false;
  };
  let before;
  active = true;
  try {
    session.connect();
    if (mode === 'cpu') {
      await session.post('Profiler.enable');
      await session.post('Profiler.setSamplingInterval', { interval: intervalUs });
      before = now();
      await session.post('Profiler.start');
    } else {
      await session.post('HeapProfiler.enable');
      await session.post('HeapProfiler.startSampling', {
        samplingInterval: intervalBytes,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
    }
    observer.observe({ entryTypes: ['gc'] });
    report.start = now();
    report.end = Infinity;
  } catch (error) {
    release();
    throw error;
  }

  return async function stopSampling() {
    if (Number.isFinite(report.end)) throw new Error('Sampling already stopped');
    report.end = now();
    try {
      const method = mode === 'cpu' ? 'Profiler.stop' : 'HeapProfiler.stopSampling';
      const { profile } = await session.post(method);
      const after = now();
      await setImmediate(); // Give queued GC notifications a turn before draining.
      collect(observer.takeRecords());
      report.clockErrorMs = Math.max(report.clockErrorMs, Math.abs(now() - performance.now() - origin));
      if (mode === 'cpu') cpu(report, profile, before, after, limit, intervalUs);
      else {
        report.intervalBytes = intervalBytes;
        allocation(report, profile.head, null, limit.frames);
      }
      return report;
    } finally {
      release();
    }
  };
}
