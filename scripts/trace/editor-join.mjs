import { isEditorReadMethod } from '../../packages/language-server/out/worker-request-protocol.js';

const counter = n => Number.isSafeInteger(n) && n >= 0;
const time = n => Number.isFinite(n) && n >= 0;
const pick = (n, valid = time) => valid(n) ? n : null;
const value = (tag, allowed) => allowed.includes(tag) ? tag : null;
const withdrawal = tag => value(tag, [
  'presentation', 'session', 'policy', 'context', 'input-changed', 'input-uncertain',
  'watch-changed', 'watch-uncertain', 'watch-pending', 'stale-result', 'authoring', 'other',
]);
const gestureMethods = new Map([
  ['tag', 'textDocument/hover'], ['member', 'textDocument/hover'], ['hover', 'textDocument/hover'],
  ['definition', 'textDocument/definition'], ['jump', 'textDocument/definition'],
  ['completion', 'textDocument/completion'], ['diagnostic', 'textDocument/diagnostic'],
  ['references', 'textDocument/references'], ['resources', 'aurelia/resourceInventory'],
]);
const gestureNames = [...gestureMethods.keys(), 'first', 'next', 'return'];
const waitReasons = ['confirmation', 'passive', 'inactive', 'forwarding', 'retry', 'watch', 'admission', 'authoring'];

// Missing keys don't match. Preserve collisions instead of silently choosing a winner.
function unique(items, field) {
  const index = new Map();
  for (const item of items) {
    const key = item[field];
    if (counter(key)) index.set(key, index.has(key) ? null : item);
  }
  return index;
}

function complete(r) {
  return counter(r.id) && counter(r.seq) && isEditorReadMethod(r.method)
    && [r.arrival, r.start, r.end].every(time) && r.arrival <= r.start && r.start <= r.end;
}

// Host time is relative to the *initial* report snapshot. A pending read
// may finish during collection; use its later projection but not its later age.
// offset = host - Worker. The host samples postOffset AFTER postMessage,
// so the Worker could receive before that sample. The earlier send is a
// valid lower bound. Use the notice, not the RPC response, for the upper
// bound: a response can reach the host before Worker bookkeeping finishes.
function fitClock(anchors, diagnostic, timebase, drift) {
  let low = -Infinity, high = Infinity;
  for (const { earliestSend, latestNotice, request } of anchors) {
    low = Math.max(low, earliestSend - request.arrival);
    high = Math.min(high, latestNotice - request.start);
  }
  if (!anchors.length || low > high) {
    return { status: anchors.length ? 'inconsistent' : 'unavailable', anchors: anchors.length, offsetMs: null, widthMs: null };
  }
  const clock = { status: 'bounded', anchors: anchors.length, offsetMs: [low, high], widthMs: high - low };
  // On clocks with a shared monotonic epoch, sample both endpoints as
  // a cross-check. Endpoint drift is not a bound on intervening skew.
  if (diagnostic && [diagnostic.timebase, diagnostic.drift, timebase, drift].every(Number.isFinite)) {
    const estimate = timebase - diagnostic.timebase - diagnostic.at;
    clock.calibration = { estimateMs: estimate, workerDriftMs: drift, clientDriftMs: diagnostic.drift,
      outsideMs: Math.max(low - estimate, estimate - high, 0) };
  }
  return clock;
}

function projectAttempt(a) {
  return {
    attempt: pick(a.attempt, counter), workerInstance: pick(a.workerInstance, counter),
    ...(a.requestId != null && { requestId: pick(a.requestId, counter) }),
    seq: pick(a.serverSequence, counter), rpcMs: pick(a.rpcMs),
    dispatchOffsetMs: pick(a.dispatchOffsetMs), postOffsetMs: pick(a.postOffsetMs),
    postToDispatchNoticeMs: pick(a.postToDispatchNoticeMs), receiptToDispatchMs: pick(a.receiptToDispatchMs),
    workerMs: pick(a.workerMs), inputCheckpoints: pick(a.inputCheckpoints, counter),
    rpcOutcome: value(a.rpcOutcome, ['pending', 'resolved', 'rejected']),
    handlerOutcome: value(a.handlerOutcome, ['succeeded', 'client-cancelled', 'failed', 'stale']),
    withdrawnBeforeRetry: withdrawal(a.withdrawnBeforeRetry),
  };
}

function match(a, read, request, worker) {
  if (a.workerInstance == null) return 'no-wire';
  if (a.workerInstance !== worker || (request?.workerInstance != null && request.workerInstance !== worker)) {
    return 'different-worker';
  }
  if (!request) return 'missing-request';
  if (request.method !== read.method) return 'wrong-method';
  if (a.requestId !== undefined && (a.requestId == null || a.requestId !== request.id)) return 'wrong-id';
  if (request.outcome != null && a.handlerOutcome !== request.outcome) return 'wrong-outcome';
  if (a.postToDispatchNoticeMs == null || a.receiptToDispatchMs == null) return 'missing-notice';
  if (!complete(request) || read.issuedAgoMs == null || a.workerMs == null || !a.handlerOutcome
    || a.rpcMs == null || !a.rpcOutcome || a.rpcOutcome === 'pending'
    || a.dispatchOffsetMs == null || a.postOffsetMs == null) return 'incomplete';
  // Wire observations are integer ms. Keep small signed residuals visible;
  // don't force conflicting intervals to balance by clamping them to zero.
  if (a.dispatchOffsetMs > a.postOffsetMs || a.postOffsetMs + a.postToDispatchNoticeMs > a.dispatchOffsetMs + a.rpcMs + 2
    || Math.abs(request.start - request.arrival - a.receiptToDispatchMs) > 1
    || Math.abs(request.end - request.start - a.workerMs) > 3
    || request.end - request.arrival > a.rpcMs + 2) return 'inconsistent';
  return 'joined';
}

// Optional client tap: same snapshot and attempt ordinal, no interpolation
// of late or evicted rows. Never expose the client's raw snapshot.
function attachClient(read, client, at) {
  if (!client || !time(client.start) || !time(at) || !time(read.issuedAgoMs)
    || Math.abs(at - client.start - read.issuedAgoMs) > 1 || !Array.isArray(client.attempts)) return false;
  const { start, end, beforeSDK } = client;
  if (beforeSDK != null && (!time(beforeSDK) || beforeSDK > start)) return false;
  if (end != null && (!time(end) || end < start || Math.abs(end - start - read.elapsedMs) > 1)) return false;
  read.client = {
    beforeSdkMs: beforeSDK == null ? null : start - beforeSDK,
    elapsedMs: end == null ? null : end - start,
    waits: (client.intervals ?? []).filter(t => waitReasons.includes(t.reason)
      && time(t.start) && time(t.end) && t.start >= start && t.end >= t.start && t.end <= (end ?? at))
      .map(t => ({ reason: t.reason, startMs: t.start - start, endMs: t.end - start })),
  };
  // Align only the original observed attempts. A later host projection
  // could contain a newer attempt at the same array index after eviction.
  if (end == null) return true;
  if (client.attempts.length !== read.attempts.length) return false;
  for (const [i, a] of read.attempts.entries()) {
    const t = client.attempts[i];
    if ((t.worker ?? null) !== a.workerInstance) return false;
    if (a.workerInstance == null) continue;
    if (!counter(t.id) || (a.requestId !== undefined && a.requestId !== t.id)) return false;
    a.requestId = t.id;
    const { admitted, sent, posted, received, settled, converted } = t;
    if (![admitted, sent, posted, received, settled].every(time)) continue;
    if (admitted < start || sent < admitted || posted < sent || received < posted || settled < received || end < settled
      || Math.abs(sent - start - a.dispatchOffsetMs) > 1 || Math.abs(posted - start - a.postOffsetMs) > 1
      || Math.abs(settled - sent - a.rpcMs) > 1) return false;
    a.client = {
      sentMs: sent - at, postedMs: posted - at, receivedMs: received - at,
      admissionMs: sent - admitted, postMs: posted - sent, settleMs: settled - received,
      conversionMs: time(converted) && converted >= settled && converted <= end ? converted - settled : null,
    };
  }
  return true;
}

function attribute({ attempt, request, post, rounding }, clock, peers) {
  if (!clock.offsetMs) {
    attempt.status = 'clock-conflict';
    return;
  }
  const [low, high] = clock.offsetMs;
  const earliest = post - high - rounding, latest = post - low + rounding;
  const { arrival, start, end } = request;
  const overlaps = [];
  for (const other of peers) {
    if (other === request || other.start >= start) continue;
    const overlap = (a, b) => Math.max(0, Math.min(b, other.end) - Math.max(a, other.start));
    const beforeReceiptMs = [overlap(latest, arrival), overlap(earliest, arrival)];
    const inQueueMs = overlap(arrival, start);
    if (beforeReceiptMs[1] > 0 || inQueueMs > 0) {
      overlaps.push({ id: other.id, seq: other.seq, method: other.method, beforeReceiptMs, inQueueMs });
    }
  }
  Object.assign(attempt, {
    id: request.id, queueMs: start - arrival, serviceMs: end - start,
    transferResidualMs: attempt.rpcMs - (end - arrival),
    postToReceiptMs: [arrival - latest, arrival - earliest], overlaps,
  });
  if (counter(request.slot)) attempt.slot = request.slot;
  if (attempt.client) {
    // Signed: the Worker may finish bookkeeping *after* posting its reply.
    const remaining = attempt.client.receivedMs - end;
    attempt.client.finishToReplyMs = [remaining - high, remaining - low];
  }
}

function summarize(read) {
  if (read.status) return; // Ambiguous or evicted logical read.
  if (read.outcome === 'pending') read.status = 'pending';
  else if (!read.outcome || !read.origin || !read.method || read.elapsedMs == null || read.omittedAttempts !== 0) read.status = 'partial';
  else if (!read.attempts.length) read.status = read.servedBy == null ? 'no-wire' : 'handoff';
  else {
    let end = 0, spent = 0;
    for (const a of read.attempts) {
      if (a.status !== 'joined' || a.dispatchOffsetMs < end - 1) {
        read.status = 'partial';
        return;
      }
      end = a.dispatchOffsetMs + a.rpcMs;
      spent += a.rpcMs;
    }
    if (end > read.elapsedMs + 1) read.status = 'partial';
    else {
      read.status = 'joined';
      read.outsideRpcMs = read.elapsedMs - spent;
    }
  }
}

/**
 * Correlate one editorRequests.recent snapshot with one Worker's trace.
 * The report has no RPC id. Require unique (worker instance, server sequence)
 * and matching method; never match by method, proximity or arrival order.
 * A caller may pair a visible gesture with a logical read only when it has
 * independently checked the result. Unresolved attempts aren't free hits.
 *
 * A delivered gesture = outsideProviderMs + read.outsideRpcMs + Σ rpcMs.
 * Each joined RPC = transferResidualMs + queueMs + serviceMs. Bounds and
 * overlaps and client waits are separate diagnostics, not additive costs or
 * proof of blocking. Clocks assume a constant offset across both processes.
 * Optional diagnostic = { at, timebase, drift, dropped, reads } from the
 * client tap. Pass the Worker's timebase and drift alongside it. Without
 * the tap, attempt.requestId is optional corroboration, not a join key.
 */
export function joinEditor({ recent, worker, requests, gestures = [], omittedReads = 0, diagnostic, timebase, drift }) {
  if (!counter(worker) || !worker || !counter(omittedReads)) throw new TypeError('Expected Worker identity and omitted read count');
  const reads = recent.map(row => {
    const at = row.atCollectionEnd ?? row;
    return {
      logicalRequest: pick(row.logicalRequest, counter), method: pick(row.method, isEditorReadMethod),
      origin: value(row.origin, ['provider', 'facade', 'request']),
      outcome: value(at.outcome, ['returned', 'empty', 'cancelled', 'pending', 'withdrawn', 'rejected']),
      status: row.atCollectionEnd === null ? 'evicted' : null,
      issuedAgoMs: pick(row.issuedAgoMs), elapsedMs: pick(at.elapsedMs), outsideRpcMs: null,
      withdrawal: withdrawal(at.withdrawal), servedBy: pick(at.servedBy, counter),
      waitsMs: Object.fromEntries(waitReasons.filter(k => time(at.waitsMs?.[k])).map(k => [k, at.waitsMs[k]])),
      omittedAttempts: pick(at.omittedAttempts, counter), attempts: (at.attempts ?? []).map(projectAttempt),
    };
  });
  const logical = unique(reads, 'logicalRequest');
  const clients = diagnostic && unique(diagnostic.reads ?? [], 'logicalRequest');
  const wires = unique(reads.flatMap(r => r.attempts).filter(a => a.workerInstance === worker), 'seq');
  // The client and server issue independent numeric IDs. A response to
  // a server refresh can share an ID with the hover we want to measure.
  const incoming = requests.filter(r => r.direction == null || r.direction === 'request');
  const bySeq = unique(incoming, 'seq'), byId = unique(incoming, 'id');
  const anchors = [];
  for (const read of reads) {
    if (!logical.get(read.logicalRequest)) read.status = 'ambiguous';
    if (!read.status && diagnostic && (diagnostic.dropped !== 0 || clients.size !== reads.length
      || !attachClient(read, clients.get(read.logicalRequest), diagnostic.at))) read.status = 'client-mismatch';
    for (const [i, attempt] of read.attempts.entries()) {
      const request = bySeq.get(attempt.seq);
      const ambiguous = request === null || wires.get(attempt.seq) === null || byId.get(request?.id) === null;
      if (read.status || ambiguous) {
        attempt.status = read.status ?? 'ambiguous';
      } else if (read.omittedAttempts == null || attempt.attempt !== read.omittedAttempts + i + 1) attempt.status = 'incomplete';
      else attempt.status = match(attempt, read, request, worker);
      if (attempt.status !== 'joined') continue;
      const { client } = attempt;
      const post = client?.postedMs ?? attempt.postOffsetMs - read.issuedAgoMs;
      // Combining age and offset costs up to 1 ms of rounding without
      // the client tap. The notice interval itself is rounded to 1 ms.
      const rounding = client ? 0 : 1;
      anchors.push({ attempt, request, post, rounding,
        earliestSend: client?.sentMs ?? attempt.dispatchOffsetMs - read.issuedAgoMs - rounding,
        latestNotice: Math.min(client?.receivedMs ?? Infinity, post + attempt.postToDispatchNoticeMs + rounding + 0.5) });
    }
  }
  const clock = fitClock(anchors, diagnostic, timebase, drift);
  const peers = incoming.filter(r => complete(r) && bySeq.get(r.seq) && byId.get(r.id)
    && (r.workerInstance == null || r.workerInstance === worker));
  for (const anchor of anchors) attribute(anchor, clock, peers);
  for (const read of reads) summarize(read);

  const offers = unique(gestures, 'logicalRequest');
  const visible = gestures.map(g => {
    const read = logical.get(g.logicalRequest);
    const elapsedMs = pick(g.elapsedMs);
    const outside = read?.elapsedMs != null && elapsedMs != null ? elapsedMs - read.elapsedMs : null;
    const expected = gestureMethods.get(g.name);
    let status = read?.status ?? 'missing';
    if (!offers.get(g.logicalRequest) || read === null) status = 'ambiguous';
    else if (read && (outside == null || outside < -1 || outside + 1 < (read.client?.beforeSdkMs ?? 0))) status = 'invalid';
    else if (read && expected && expected !== read.method) status = 'wrong-method';
    else if (read && expected === 'textDocument/hover' && read.origin !== 'provider') status = 'wrong-origin';
    const last = read?.attempts.at(-1);
    const delivered = status === 'joined' && read.outcome === 'returned'
      && last.rpcOutcome === 'resolved' && last.handlerOutcome === 'succeeded';
    return { name: value(g.name, gestureNames) ?? 'gesture', logicalRequest: pick(g.logicalRequest, counter),
      elapsedMs, status, outcome: read?.outcome ?? null, delivered, outsideProviderMs: delivered ? outside : null };
  });
  return { worker, omittedReads, unsequencedOrIncomplete: requests.length - peers.length, clock, reads, gestures: visible };
}
