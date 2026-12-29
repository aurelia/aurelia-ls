import assert from 'node:assert/strict';
import test from 'node:test';
import { joinEditor } from './editor-join.mjs';

const hover = 'textDocument/hover';
const diagnostic = 'textDocument/diagnostic';

function fixture() {
  // Host time = Worker time - 320 ms. The report doesn't supply this
  // relation; the second request constrains it via its early notice.
  const attempt = {
    attempt: 1, workerInstance: 1, serverSequence: 4, handlerOutcome: 'succeeded',
    dispatchOffsetMs: 5, postOffsetMs: 8, postToDispatchNoticeMs: 43, receiptToDispatchMs: 18,
    workerMs: 52, rpcMs: 130, rpcOutcome: 'resolved',
  };
  const read = {
    method: hover, origin: 'provider', logicalRequest: 12, outcome: 'returned',
    issuedAgoMs: 200, elapsedMs: 145, omittedAttempts: 0, attempts: [attempt],
  };
  return {
    worker: 1,
    recent: [read, {
      ...read, logicalRequest: 14, issuedAgoMs: 80, elapsedMs: 13,
      attempts: [{ ...attempt, dispatchOffsetMs: 0, postOffsetMs: 0, serverSequence: 5,
        postToDispatchNoticeMs: 1, receiptToDispatchMs: 0, workerMs: 10, rpcMs: 12 }],
    }],
    requests: [
      { id: 8, method: diagnostic, seq: 3, arrival: 95, start: 105, end: 166 },
      { id: 5, method: 'textDocument/inlayHint', seq: null, arrival: 110, start: 110, end: 230 },
      { id: 7, method: hover, seq: 4, arrival: 152, start: 170, end: 222 },
      { id: 12, method: hover, seq: 5, arrival: 240, start: 240, end: 250 },
    ],
    gestures: [{ name: 'tag', logicalRequest: 12, elapsedMs: 150 }],
  };
}

test('a response to a server request is not a second hover with the same id', () => {
  const input = fixture();
  const rpc = input.requests[2];
  input.requests.push({ direction: 'response', id: rpc.id, method: 'other', seq: null });
  assert.equal(joinEditor(input).gestures[0].delivered, true);
  input.requests.push({ ...rpc, direction: 'request', seq: 10 });
  assert.equal(joinEditor(input).gestures[0].delivered, false);
});

test('joins by sequence, not overlapping lifetimes, RPC id or array position', () => {
  const input = fixture();
  input.requests.reverse();
  const { reads, clock, gestures, unsequencedOrIncomplete } = joinEditor(input);
  assert.equal(unsequencedOrIncomplete, 1);
  assert.equal(clock.status, 'bounded');
  assert(clock.offsetMs[0] <= -320 && -320 <= clock.offsetMs[1]);
  const [a] = reads[0].attempts, [g] = gestures;
  assert.equal(a.id, 7);
  assert.equal(a.seq, 4);
  assert.equal(a.queueMs, 18);
  assert.equal(a.serviceMs, 52);
  assert.equal(a.transferResidualMs, 60);
  assert.equal(a.postToReceiptMs[0], 22);
  assert.equal(a.postToReceiptMs[1], 27.5);
  assert.deepEqual(a.overlaps, [{ method: diagnostic, id: 8, seq: 3, beforeReceiptMs: [22, 27.5], inQueueMs: 14 }]);
  assert.equal(g.delivered, true);
  assert.equal(g.outsideProviderMs, 5);
  assert.equal(g.elapsedMs, g.outsideProviderMs + reads[0].outsideRpcMs + a.transferResidualMs + a.queueMs + a.serviceMs);
});

test('a later snapshot may settle a pending read without changing the report time base', () => {
  const input = fixture();
  const original = joinEditor(input);
  const first = input.recent[0];
  input.recent[0] = { ...first, outcome: 'pending', attempts: [], atCollectionEnd: { ...first, issuedAgoMs: 2900 } };
  assert.deepEqual(joinEditor(input), original);
  input.recent[0].atCollectionEnd = null;
  assert.equal(joinEditor(input).gestures[0].status, 'evicted');
});

test('keeps negative rounding evidence when post is recorded after receipt', () => {
  const input = fixture();
  input.recent[1].attempts[0].postOffsetMs = 3;
  input.recent[1].attempts[0].rpcMs = 10;
  const { clock, gestures } = joinEditor(input);
  assert(clock.offsetMs[0] <= -320 && -320 <= clock.offsetMs[1]);
  assert(gestures[0].delivered);
  input.requests[2].end = 222.4;
  input.recent[0].attempts[0].rpcMs = 70;
  const result = joinEditor(input);
  assert(result.reads[0].attempts[0].transferResidualMs < 0);
  assert(result.reads[1].attempts[0].postToReceiptMs[0] < 0);
});

test('a serial retry preserves the withdrawn work and charges each attempt once', () => {
  const input = fixture(), [first, second] = input.recent;
  input.recent.pop();
  first.elapsedMs = 149;
  first.attempts[0].withdrawnBeforeRetry = 'watch-pending';
  first.attempts.push({ ...second.attempts[0], attempt: 2, dispatchOffsetMs: 136, postOffsetMs: 136 });
  input.requests[3] = { ...input.requests[3], arrival: 256, start: 256, end: 266 };
  const { reads: [r], gestures: [g] } = joinEditor(input);
  assert.equal(g.delivered, true);
  assert.deepEqual(r.attempts.map(a => a.id), [7, 12]);
  assert.equal(r.attempts[0].withdrawnBeforeRetry, 'watch-pending');
  assert.equal(r.outsideRpcMs, 7); // 5 before send, 1 between attempts, 1 at the end
  assert.equal(g.elapsedMs, g.outsideProviderMs + r.outsideRpcMs + r.attempts.reduce((sum, a) => sum + a.rpcMs, 0));
  first.attempts.shift();
  first.omittedAttempts = 1;
  assert.equal(joinEditor(input).gestures[0].status, 'partial');
});

test('missing observations and wrong or ambiguous identities never certify delivery', () => {
  for (const [status, mutate] of [
    ['missing-notice', (q, r, a) => { a.postToDispatchNoticeMs = null; }],
    ['missing-request', (q, r, a) => { a.serverSequence = null; }],
    ['different-worker', (q, r, a) => { a.workerInstance = 2; }],
    ['wrong-id', (q, r, a) => { a.requestId = 4; }],
    ['wrong-method', (q, r) => { r.method = diagnostic; }],
    ['incomplete', q => { q.requests[2].end = null; }],
    ['inconsistent', q => { q.requests[2].end += 10; }],
    ['ambiguous', q => { q.requests.push({ ...q.requests[2], id: 14 }); }],
    ['ambiguous', q => { q.requests[0].id = 7; }],
    ['ambiguous', q => { q.recent[1].attempts[0].serverSequence = 4; }],
    ['ambiguous', q => { q.recent[1].logicalRequest = 12; }],
    ['clock-conflict', (q, r) => { r.issuedAgoMs = 1900; }],
  ]) {
    const input = fixture();
    mutate(input, input.recent[0], input.recent[0].attempts[0]);
    const { reads, gestures } = joinEditor(input);
    assert.equal(reads[0].attempts[0].status, status);
    assert.equal(reads[0].outsideRpcMs, null);
    assert.equal(gestures[0].delivered, false);
  }
});

test('failed or cancelled providers and duplicate gestures cannot be used as successful samples', () => {
  for (const outcome of ['cancelled', 'withdrawn', 'empty', 'rejected', 'pending']) {
    const input = fixture();
    input.recent[0].outcome = outcome;
    const { reads, gestures } = joinEditor(input);
    assert.equal(reads[0].outcome, outcome);
    assert.equal(gestures[0].delivered, false);
    assert.equal(gestures[0].outsideProviderMs, null);
  }
  const input = fixture();
  input.gestures.push({ ...input.gestures[0], name: 'next' });
  assert(joinEditor(input).gestures.every(g => g.status === 'ambiguous' && !g.delivered));
});

test('a handoff never borrows a second Worker duration; arbitrary input strings are not retained', () => {
  const input = fixture(), secret = 'arbitrary-user-value';
  input.omittedReads = 1;
  input.recent[0] = { ...input.recent[0], method: 'aurelia/getRelatedFileSources', servedBy: 14,
    workspaceId: secret, attempts: [], waitsMs: { [secret]: 8, passive: 8 }, withdrawal: secret };
  input.recent[1].method = input.requests[3].method = 'aurelia/sourceOwnership';
  input.gestures[0].name = secret;
  input.requests[0].method = secret;
  input.recent[1].attempts[0].params = secret;
  const result = joinEditor(input);
  assert.equal(result.omittedReads, 1);
  assert.equal(result.reads[0].status, 'handoff');
  assert.equal(result.reads[0].servedBy, 14);
  assert.equal(result.reads[0].outsideRpcMs, null);
  assert.deepEqual(result.reads[0].waitsMs, { passive: 8 });
  assert(!JSON.stringify(result).includes(secret));
});

function tapped() {
  const input = fixture();
  input.requests[2].slot = 9;
  return {
    ...input, timebase: 10_680, drift: 0.003,
    diagnostic: {
      timebase: 10_000, drift: -0.003, at: 1000, dropped: 0,
      reads: [
        {
          logicalRequest: 12, beforeSDK: 797, start: 800, end: 945,
          intervals: [{ reason: 'confirmation', start: 800.2, end: 804.2 }],
          attempts: [{ worker: 1, id: 7, admitted: 804.3, sent: 805, posted: 808,
            received: 902.5, settled: 935, converted: 940 }],
        },
        {
          logicalRequest: 14, start: 920, end: 933, intervals: [],
          attempts: [{ worker: 1, id: 12, admitted: 920, sent: 920, posted: 920,
            received: 930, settled: 932 }],
        },
      ],
    },
  };
}

test('diagnostic client checks a second identity and tightens bounds without adding time to the bill', () => {
  const input = tapped();
  const plain = joinEditor({ ...input, diagnostic: null });
  const { reads, clock, gestures } = joinEditor(input);
  assert.deepEqual(gestures, plain.gestures);
  assert(clock.widthMs < plain.clock.widthMs);
  assert.equal(clock.calibration.estimateMs, -320);
  assert.equal(clock.calibration.outsideMs, 0);
  const first = reads[0], a = first.attempts[0];
  assert.equal(a.slot, 9);
  assert.equal(first.client.beforeSdkMs, 3);
  assert.equal(first.client.waits[0].endMs - first.client.waits[0].startMs, 4);
  assert.deepEqual(a.postToReceiptMs, [24, 25.5]);
  assert.equal(a.client.postMs, 3);
  assert.equal(a.client.settleMs, 32.5);
  assert.equal(a.client.conversionMs, 5);
  // Both intervals depend on the *same* unknown clock offset.
  for (const i of [0, 1]) {
    assert.equal(a.client.postMs + a.postToReceiptMs[i] + a.queueMs + a.serviceMs
      + a.client.finishToReplyMs[1 - i] + a.client.settleMs, a.rpcMs);
  }
});

test('contradictory client evidence cannot become a positive attribution', () => {
  for (const mutate of [
    input => { input.diagnostic.dropped = 2; },
    input => { input.diagnostic.reads[0].attempts[0].id = 6; },
    input => { input.diagnostic.reads[0].attempts[0].worker = 2; },
    input => { input.diagnostic.reads[0].attempts[0].posted = 821; },
    input => { input.diagnostic.reads[0].beforeSDK = 735; },
    input => { input.diagnostic.reads[0].logicalRequest = 14; },
    input => { input.requests[2].outcome = 'stale'; },
    input => { input.recent[0].origin = 'request'; },
    input => { input.recent[0].attempts[0].postToDispatchNoticeMs = 180; },
    input => { input.gestures[0].name = 'definition'; },
  ]) {
    const input = tapped();
    mutate(input);
    assert(!joinEditor(input).gestures[0].delivered);
  }
});
