// Distilled from two real editor histories. No VSIX, fixture contents or private logs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinEditor } from './editor-join.mjs';

const method = 'textDocument/hover';
function request(id, seq, method, arrival, start, end) { return { direction: 'request', id, seq, method, arrival, start, end }; }
function issue(rpc, sent, reply) {
  return {
    workerInstance: 1, requestId: rpc.id, serverSequence: rpc.seq,
    dispatchOffsetMs: sent, postOffsetMs: sent, postToDispatchNoticeMs: rpc.start - sent + 1,
    receiptToDispatchMs: rpc.start - rpc.arrival, workerMs: rpc.end - rpc.start,
    handlerOutcome: 'succeeded', rpcOutcome: 'resolved', rpcMs: reply - sent,
  };
}
function project(requests, parts, provider, visible) {
  return {
    worker: 1, requests,
    recent: [{ logicalRequest: 1, origin: 'provider', method, outcome: 'returned',
      issuedAgoMs: 2000, elapsedMs: provider, omittedAttempts: 0,
      attempts: parts.map((p, i) => ({ attempt: i + 1, ...p })) }],
    gestures: [{ name: 'tag', logicalRequest: 1, elapsedMs: visible }],
  };
}

test('configuration wait can span the whole queue without charging that interval twice', () => {
  // Deferred hint dispatches early but is the LAST handler. Other reads complete inside it.
  const diagnostic = request(2, 2, 'textDocument/diagnostic', 0, 0, 1086);
  const hint = request(3, 6, 'textDocument/inlayHint', 1086, 1086, 1425);
  const ownership = request(4, 3, 'aurelia/sourceOwnership', 1086, 1087, 1187);
  const inventory = request(5, 4, 'aurelia/resourceInventory', 1086, 1188, 1354);
  const hover = request(6, 5, method, 1086, 1354, 1422);
  const input = project([hint, ownership, hover, diagnostic, inventory], [issue(hover, 200, 1423)], 1424, 1490);
  const { gestures: [g], reads: [r] } = joinEditor(input);
  const [a] = r.attempts;
  assert(g.delivered);
  assert.equal(a.queueMs, 268);
  assert(a.postToReceiptMs[0] <= 886 && 886 <= a.postToReceiptMs[1]);
  assert.equal(a.overlaps.find(p => p.id === hint.id).inQueueMs, a.queueMs);
  assert(a.overlaps.reduce((sum, p) => sum + p.inQueueMs, 0) > 1.9 * a.queueMs);
  assert.equal(g.elapsedMs, g.outsideProviderMs + r.outsideRpcMs + a.transferResidualMs + a.queueMs + a.serviceMs);
});

test('both replies succeeded, but an open/close during hover made the first answer unusable', () => {
  const first = request(14, 9, method, 24, 189, 283);
  const retry = request(15, 10, method, 316, 317, 403);
  const input = project([retry, first], [issue(first, 8, 313), issue(retry, 316, 404)], 405, 456);
  const { gestures: [g], reads: [r] } = joinEditor(input);
  assert(g.delivered);
  assert.deepEqual(r.attempts.map(a => a.id), [14, 15]);
  assert.equal(g.outsideProviderMs, 51);
  assert.equal(r.outsideRpcMs, 8 + 3 + 1);
  // A missing physical attempt cannot silently improve the apparent gesture.
  input.requests.pop();
  assert(!joinEditor(input).gestures[0].delivered);
});
