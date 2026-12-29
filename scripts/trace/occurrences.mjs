// Optional offline pass on a raw execution/1 recording. No new capture, no
// changes to historical reports. Count a closed observation even on one tick;
// don't bill it time or infer its parent by publication order.
import assert from 'node:assert/strict';
import { decodeRecording } from './account.mjs';

export function occurrences(trace, vectors = decodeRecording(trace)) {
  const { starts, ends, owner: owners, label: labels } = vectors;
  const bins = [new Map(), ...trace.requests.map((request, i) => {
    assert.equal(request.slot, i + 1);
    assert(Number.isFinite(request.start) && request.start >= 0);
    assert(request.end == null || Number.isFinite(request.end) && request.start <= request.end);
    return new Map();
  })];
  const pending = trace.requests.filter(r => r.end == null).map(r => r.slot);
  let open = 0, sameTick = 0;
  for (let i = 0; i < starts.length; i++) {
    const id = labels[i], slot = owners[i], bin = bins[slot];
    const start = starts[i], end = ends[i];
    assert(bin && trace.labels[id] && Number.isFinite(start) && start >= 0);
    let row = bin.get(id);
    if (!row) {
      const { name, kind } = trace.labels[id];
      row = { slot, kind, name, closed: 0, sameTick: 0, startsAfterEnd: 0, startsAtEnd: 0, open: 0 };
      bin.set(id, row);
    }
    if (end === 0) { row.open++; open++; continue; } // raw sentinel precedes equality
    assert(Number.isFinite(end) && end >= start);
    row.closed++;
    if (end === start) { row.sameTick++; sameTick++; }
    // Count once by original owner, even across a reply. This is not a
    // temporal partition. An exactly tied start gives no order evidence.
    const cutoff = trace.requests[slot - 1]?.end;
    if (cutoff != null && start > cutoff) row.startsAfterEnd++;
    if (cutoff != null && start === cutoff) row.startsAtEnd++;
  }
  const rows = bins.flatMap(bin => [...bin.values()]);
  return { used: trace.used, closed: trace.used - open, open, pending, sameTick, rows };
}
