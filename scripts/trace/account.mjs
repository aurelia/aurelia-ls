// Decode after delivery. A request may have ended while its scheduled work
// was still pending. Keep ownership separate from temporal overlap.
import assert from 'node:assert/strict';
import { SCHEMA } from './recorder.mjs';
import { partition } from './intervals.mjs';
import { occupancy } from './occupancy.mjs';

const valid = t => Number.isFinite(t) && t >= 0;
const close = (x, y) => assert(Math.abs(x - y) < 0.001, 'Unreconciled time budget');

function vector(Type, encoded, n) {
  const b = Buffer.from(encoded, 'base64');
  assert.equal(b.length, n * Type.BYTES_PER_ELEMENT, 'Incomplete trace vector');
  // A Buffer may start at an unaligned offset.
  return new Type(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

export function decodeRecording(trace) {
  assert.equal(trace.schema, SCHEMA);
  assert(Number.isSafeInteger(trace.used) && trace.used > 0 && trace.used <= trace.capacity);
  assert(trace.capacity <= 4_000_000);
  for (const k of ['spans', 'requests', 'labels', 'decisions', 'mismatches']) {
    assert.equal(trace.dropped[k], 0, 'Lost trace data: ' + k);
  }
  assert(valid(trace.timebase) && Number.isFinite(trace.drift));
  const starts = vector(Float64Array, trace.start, trace.used);
  const ends = vector(Float64Array, trace.end, trace.used);
  const label = vector(Uint16Array, trace.label, trace.used);
  const owner = vector(Uint16Array, trace.owner, trace.used);
  return { starts, ends, label, owner };
}

export function account(trace, vectors = decodeRecording(trace)) {
  const { starts, ends, label, owner } = vectors;
  const bins = [[], ...trace.requests.map(() => [])];
  const decisions = bins.map(() => []);
  const outside = new Map([[0, bins[0]]]);
  let open = 0;
  for (const [i, r] of trace.requests.entries()) {
    assert.equal(r.slot, i + 1);
    assert(valid(r.start) && (r.end == null || r.end >= r.start && valid(r.end)));
    assert(r.arrival == null || valid(r.arrival) && r.arrival <= r.start);
  }
  for (const d of trace.decisions) {
    assert(valid(d.at) && decisions[d.slot]);
    const decision = { at: d.at, reason: d.reason };
    if (d.count !== undefined) {
      assert(Number.isSafeInteger(d.count) && d.count >= 0, 'Invalid decision count');
      decision.count = d.count;
    }
    decisions[d.slot].push(decision);
  }
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i], end = ends[i], slot = owner[i];
    assert(trace.labels[label[i]] && bins[slot] && valid(start));
    if (end === 0) { open++; continue; }
    assert(end >= start && valid(end));
    const event = { start, end, ...trace.labels[label[i]] };
    bins[slot].push(event);
    const r = trace.requests[slot - 1];
    if (r && r.end != null && end > r.end) {
      if (!outside.has(slot)) outside.set(slot, []);
      outside.get(slot).push({ ...event, start: Math.max(start, r.end) });
    }
  }
  const orphaned = occupancy([...outside.values()].flat());
  const sources = [...outside].map(([slot, events]) => ({ slot, overlap: occupancy(events) }));
  const rows = trace.requests.map(r => {
    const events = bins[r.slot];
    const row = { ...r, events: events.length, decisions: decisions[r.slot] };
    if (r.end == null) return { ...row, pending: true };
    const cost = partition({ start: r.start, end: r.end, events });
    close(cost.elapsedMs, cost.coveredMs + cost.ambiguousMs + cost.gapMs);
    close(cost.coveredMs, cost.totals.reduce((n, t) => n + (t.kind === 'fs' ? 0 : t.exclusiveMs), 0));
    close(cost.fsMs, cost.totals.reduce((n, t) => n + (t.kind === 'fs' ? t.exclusiveMs : 0), cost.fsAmbiguousMs));
    close(cost.fsMs, cost.fsConsumers.reduce((n, t) => n + t.ms, 0));
    assert.equal(cost.fsConsumers.reduce((n, t) => n + t.calls, 0),
      cost.totals.reduce((n, t) => n + (t.kind === 'fs' ? t.calls : 0), 0));
    assert(!cost.invalid);
    // A gap can contain another message's work, not charged to this one.
    // Sources can overlap each other. Only their union is a share of the gap.
    const gaps = cost.timeline.filter(t => t.kind === 'gap');
    const gapOverlap = orphaned(gaps);
    gapOverlap.sources = gapOverlap.observedMs > 0
      ? sources.map(({ slot, overlap }) => ({ slot, ...overlap(gaps) })).filter(t => t.observedMs > 0)
      : [];
    const late = outside.get(r.slot) ?? [];
    return { ...row, cost, gapOverlap, after: { events: late.length, ...occupancy(late)() },
      unrelatedOrLate: orphaned([r]) };
  });
  return {
    used: trace.used, open, rows,
    complete: !open && rows.every(r => r.cost?.complete),
    unowned: { events: bins[0].length, ...occupancy(bins[0])(), decisions: decisions[0] },
    lateAndUnowned: orphaned(),
  };
}

// A numeric id can occur in BOTH directions (e.g. diagnostic refresh
// responses). Match only the actual method+id. Never allocate an unobserved
// dispatch delay to the server or charge overlapping requests twice.
export function joinStdio(client, trace, ledger) {
  const joined = [];
  const claimed = new Set();
  const incoming = ledger.rows.filter(t => t.direction === 'request');
  for (const call of client) {
    assert(valid(call.start) && valid(call.end) && call.end >= call.start, 'Invalid client interval');
    const matches = incoming.filter(t => call.id === t.id && call.method === t.method);
    const row = { step: call.step, method: call.method, id: call.id,
      clientMs: call.end - call.start, code: call.code ?? null };
    if (matches.length !== 1) {
      // A cancellation can be answered before the handler even runs.
      assert(!matches.length && call.code === -32800, 'Missing or duplicate request');
      joined.push({ ...row, status: 'cancelled-before-dispatch' });
      continue;
    }
    const [target] = matches;
    assert(!claimed.has(target.slot));
    claimed.add(target.slot);
    if (!target.cost) {
      joined.push({ ...row, slot: target.slot, status: 'incomplete' });
      continue;
    }
    const before = target.start + trace.timebase - call.start;
    // Both endpoints use the host monotonic clock. Allow sub-millisecond
    // observation error but not a request dispatched before the client sent it.
    assert(before >= -(Math.abs(trace.drift ?? 0) + 1), 'Dispatch precedes client request');
    const after = call.end - target.end - trace.timebase;
    close(row.clientMs, before + target.cost.elapsedMs + after);
    joined.push({ ...row, slot: target.slot, status: 'joined', beforeMs: before,
      afterMs: after, serverMs: target.cost.elapsedMs });
  }
  assert.equal(claimed.size, incoming.length, 'Server saw an unoffered request');
  return joined;
}
