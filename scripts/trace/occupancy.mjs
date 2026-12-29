// Optional offline overlay, separate from partition(). Answer "what else
// was observed during this wait / gap?" without charging it to the caller.
// Inputs: validated spans in one clock domain. Empty intervals contribute 0.
function runs(intervals) {
  const segments = [];
  let ms = 0;
  for (const { start, end } of intervals.toSorted((a, b) => a.start - b.start)) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      throw new RangeError('Bad interval');
    }
    if (start === end) continue;
    const prev = segments.at(-1);
    if (!prev || start > prev.end) {
      segments.push({ start, end, before: ms });
      ms += end - start;
    } else if (end > prev.end) {
      ms += end - prev.end;
      prev.end = end;
    }
  }
  return segments;
}

// Cumulative union length up to a point, indexed once per observed population.
function index(events) {
  const segments = runs(events);
  function before(t) {
    let lo = 0, hi = segments.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (segments[mid].start < t) lo = mid + 1;
      else hi = mid;
    }
    if (!lo) return 0;
    const { start, end, before } = segments[lo - 1];
    return before + (Math.min(end, t) - start);
  }
  return windows => {
    if (windows === undefined) return before(Infinity);
    return windows.reduce((n, w) => n + (before(w.end) - before(w.start)), 0);
  };
}

// A subset of elapsed, never a CPU measurement or proof of blocking.
// "observed" includes async lifetimes and FS without a surrounding scope.
// "sync" is the union of synchronous scopes, synchronous phases and FS.
// Different overlap queries need not be disjoint; pass all windows together
// to ask for a union, e.g. all gaps, or all overlapping request lifetimes.
export function occupancy(events) {
  const all = index(events);
  const sync = index(events.filter(e => ['scope', 'phase', 'fs'].includes(e.kind)));
  const files = index(events.filter(e => e.kind === 'fs'));
  return (windows = undefined) => {
    const w = windows === undefined ? undefined : runs(windows);
    return { observedMs: all(w), syncMs: sync(w), fsMs: files(w) };
  };
}
