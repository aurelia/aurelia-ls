// Offline, one pre-filtered request, one monotonic clock. No product imports.
const kinds = new Set(['scope', 'phase', 'async', 'fs']);
const ambiguous = { kind: 'ambiguous', name: null };
const gap = { kind: 'gap', name: null };

// Active ends are a min-heap. A sorted list of *all* ends would see children
// that have not opened yet. Long async spans need not unwind like a JS stack.
function push(heap, span) {
  let i = heap.length;
  while (i > 0) {
    const parent = Math.floor((i - 1) / 2);
    if (heap[parent].end <= span.end) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = span;
}

function pop(heap) {
  const first = heap[0];
  const last = heap.pop();
  if (heap.length) {
    let i = 0;
    while (i * 2 + 1 < heap.length) {
      let child = i * 2 + 1;
      if (child + 1 < heap.length && heap[child + 1].end < heap[child].end) child++;
      if (last.end <= heap[child].end) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
  }
  return first;
}

// Innermost means contained in every other active interval. The latest
// start (shortest end on ties) must also have the earliest active end.
// Use ORIGINAL boundaries: clipping must not turn parent and child into peers.
// Exact ties within one label have one observable owner, never two charges.
function sweep(spans) {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const stack = [], heap = [];
  let i = 0;
  return {
    advance(t, fsMs) {
      while (heap.length && heap[0].end <= t) {
        const { label } = pop(heap);
        if (--label.depth === 0) close(label, t, fsMs);
      }
      while (stack.length && stack.at(-1).end <= t) stack.pop();
      while (i < spans.length && spans[i].start <= t) {
        const span = spans[i++];
        const prev = stack.at(-1);
        if (prev && prev.start === span.start && prev.end === span.end) {
          span.tied = prev.tied || prev.label !== span.label;
        }
        stack.push(span);
        push(heap, span);
        const label = span.label;
        if (label.depth++ === 0) {
          label.from = t;
          label.fromFs = fsMs;
        }
      }
      return Math.min(spans[i]?.start ?? Infinity, heap[0]?.end ?? Infinity);
    },
    owner() {
      const last = stack.at(-1);
      if (!last) return gap;
      return last.tied || last.end !== heap[0].end ? ambiguous : last.label.row;
    },
  };
}

function close(label, t, fsMs) {
  label.row.inclusiveMs += t - label.from;
  label.row.fsMs += fsMs - label.fromFs;
}

function charge(row, elapsed, fs) {
  row.exclusiveMs += elapsed;
  row.exclusiveFsMs += fs;
}

/**
 * Partition [start,end) in ms. Events are {start,end,kind,name}, supplied in
 * any order. Kinds: scope, phase, async (lifetime, not CPU), fs (a subset).
 * 'dropped' is an optional external loss count, never estimated from gaps.
 *
 * timeline: contiguous wall segments, coalesced by non-fs owner. fsMs within
 * each is already in its duration. gap = no non-fs span; ambiguous = no
 * unique innermost owner. Async spans and wall labels imply no causal edge.
 * totals: per (kind,name), calls touching the window for positive duration,
 * inclusive union and its FS subset, exclusive union and its FS subset.
 * FS rows partition fsMs separately; never add them to non-fs totals.
 *
 * complete=false on malformed events, reported losses or unresolved overlap
 * on either axis. Partial numbers describe ONLY the observed, valid spans.
 * Uninstrumented gaps and clipping are reported, not evidence of trace loss.
 * O(n log n) time, O(n) space; no scan of active depth at each boundary.
 */
export function partition({ start, end, events, dropped = 0 }) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || !Number.isFinite(end - start)) {
    throw new RangeError('Expected finite ordered request bounds');
  }
  if (!Array.isArray(events)) throw new TypeError('Expected an array of trace events');
  if (!Number.isSafeInteger(dropped) || dropped < 0) throw new RangeError('Invalid drop count');

  const wall = [], files = [], labels = new Map();
  let invalid = 0, outside = 0, zero = 0, clipped = 0;
  for (const event of events) {
    const { start: a, end: b, name, kind } = event ?? {};
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a ||
        !kinds.has(kind) || typeof name !== 'string' || name.length === 0) {
      invalid++;
      continue;
    }
    if (a === b) { zero++; continue; }
    if (start === end || a >= end || b <= start) { outside++; continue; }
    if (a < start || b > end) clipped++;
    const key = kind + ':' + name;
    let label = labels.get(key);
    if (!label) {
      const row = { kind, name, calls: 0, inclusiveMs: 0, exclusiveMs: 0, fsMs: 0, exclusiveFsMs: 0 };
      label = { row, depth: 0, from: 0, fromFs: 0 };
      labels.set(key, label);
    }
    label.row.calls++;
    (kind === 'fs' ? files : wall).push({ start: a, end: b, label, tied: false });
  }

  const owners = sweep(wall), operations = sweep(files), timeline = [];
  const consumers = new Map();
  function usage(owner, file) {
    let rows = consumers.get(owner);
    if (!rows) consumers.set(owner, rows = new Map());
    if (!rows.has(file)) {
      rows.set(file, { kind: owner.kind, name: owner.name, operation: file.name, calls: 0, ms: 0 });
    }
    return rows.get(file);
  }
  // sweep() sorted the file spans on original start. Charge each call
  // exactly once at its first observed instant. Time follows the active
  // owners even if a different operation takes over before the call ends.
  let entered = 0;
  let coveredMs = 0, gapMs = 0, ambiguousMs = 0, fsMs = 0, fsAmbiguousMs = 0;
  let previous;
  for (let t = start; t < end;) {
    const next = Math.min(end, owners.advance(t, fsMs), operations.advance(t, fsMs));
    const owner = owners.owner(), file = operations.owner();
    const ms = next - t, fs = file === gap ? 0 : ms;
    while (entered < files.length && files[entered].start <= t) {
      usage(owner, files[entered++].label.row).calls++;
    }
    if (file !== gap) usage(owner, file).ms += fs;
    fsMs += fs;
    if (file === ambiguous) fsAmbiguousMs += ms;
    else if (file !== gap) charge(file, ms, ms);

    if (owner === gap) gapMs += ms;
    else if (owner === ambiguous) ambiguousMs += ms;
    else {
      coveredMs += ms;
      charge(owner, ms, fs);
    }
    if (owner === previous) {
      const last = timeline.at(-1);
      last.end = next;
      last.fsMs += fs;
    } else {
      timeline.push({ start: t, end: next, kind: owner.kind, name: owner.name, fsMs: fs });
      previous = owner;
    }
    t = next;
  }
  const totals = [];
  for (const key of [...labels.keys()].sort()) {
    const label = labels.get(key);
    if (label.depth) close(label, end, fsMs);
    totals.push(label.row);
  }
  const complete = !dropped && !invalid && !ambiguousMs && !fsAmbiguousMs;
  const fsConsumers = [...consumers.values()].flatMap(rows => [...rows.values()])
    .sort((a, b) => b.ms - a.ms || (a.kind + a.name + a.operation).localeCompare(b.kind + b.name + b.operation));
  return {
    elapsedMs: end - start, coveredMs, gapMs, ambiguousMs, fsMs, fsAmbiguousMs,
    dropped, invalid, outside, zero, clipped, complete, timeline, totals, fsConsumers,
  };
}
