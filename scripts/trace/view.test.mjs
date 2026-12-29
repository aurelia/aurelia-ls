import assert from 'node:assert/strict';
import test from 'node:test';
import { partition } from './intervals.mjs';
import { render } from './view.mjs';

const build = { node: 'v22', scenario: 'edit', hashes: { control: 'abc', server: 'def' } };
const request = {
  direction: 'request', method: 'textDocument/hover', seq: 4, slot: 1, start: 5, end: 15,
  decisions: [{ at: 8, reason: 'checker.reused' }, { at: 9, reason: 'compiler.overlay.script-parsed', count: 0 }],
  after: { observedMs: 2 }, unrelatedOrLate: { observedMs: 0 },
  cost: partition({ start: 5, end: 15, events: [
    { name: 'outer', kind: 'scope', start: 6, end: 15 },
    { name: 'inner', kind: 'scope', start: 7, end: 13 },
    { name: 'readFileSync', kind: 'fs', start: 8, end: 10 },
  ] }),
};
const base = {
  used: 3, open: 0, complete: true, rows: [request], lateAndUnowned: { observedMs: 2 },
};

function checkLinks(html) {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, target] of html.matchAll(/ href="([^"]+)"/g)) {
    assert(target.startsWith('#') && ids.includes(target.slice(1)), target);
  }
  assert.doesNotMatch(html, /<script|<img|SECRET|undefined|NaN/);
}

test('preserves signed residuals, exclusive wall, FS subset and decision offsets without wire data', () => {
  const report = { ...base, join: [
    { step: 'first', slot: 1, status: 'joined', clientMs: 11, beforeMs: 1.1, afterMs: -0.1, serverMs: 10 },
    { step: 'second', status: 'cancelled-before-dispatch', code: -32800, clientMs: 4 },
  ] };
  const html = render({ build, report,
    client: { results: [{ step: 'first', outcome: 'answer', reply: 'SECRET', digest: 'SECRET' }] },
    baseline: { requests: [{ step: 'first', start: 0, end: 8, params: 'SECRET' }] },
    profiles: [{ mode: 'cpu', total: 3, unit: 'samples', clockErrorMs: 1, gcEvents: 1, gcUnionMs: 5,
      frames: ['SECRET'], gcByStep: [{ step: 'first', overlapMs: 4 }],
      byStep: [{ step: 'first', owners: [['engine', 2], ['<img src=x>', 1]] }] }],
  });
  checkLinks(html);
  assert.match(html, /11.00 ms<\/strong> observed · 8.00 ms control/);
  assert.match(html, /-0.10 ms/);
  assert.match(html, /9.00 ms attributed \+ 1.00 ms gap/);
  assert.match(html, /inner<\/th>[^]*?60.000%">6.00<\/td>\s*<td>2.00<\/td>/);
  assert.match(html, /outer<\/th>[^]*?30.000%">3.00<\/td>\s*<td>0.00<\/td><td>9.00<\/td>/);
  assert.match(html, /3.00 ms<\/time>checker.reused/);
  assert.match(html, /4.00 ms<\/time>compiler.overlay.script-parsed: <b>0<\/b>/);
  assert.match(html, /cancelled-before-dispatch · -32800/);
  assert.match(html, /GC overlap: 4.00 ms/);
  assert.match(html, /&lt;img src=x&gt;/);
});

test('links a gesture to its actual overlapping request, not a response or incomplete attempt', () => {
  const join = {
    clock: { status: 'bounded', widthMs: 1 }, omittedReads: 2,
    gestures: [
      { logicalRequest: 5, name: 'tag', elapsedMs: 50, delivered: true, outsideProviderMs: 4 },
      { logicalRequest: 6, name: 'member', elapsedMs: 15, delivered: false, status: 'partial' },
    ],
    reads: [{ logicalRequest: 5, outsideRpcMs: 20, waitsMs: { passive: 19 }, attempts: [
      { attempt: 1, slot: 1, serviceMs: 10, queueMs: 1, transferResidualMs: 15, postToReceiptMs: [12, 13],
        overlaps: [{ seq: 3, method: 'diagnostic', beforeReceiptMs: [10, 11], inQueueMs: 1 }] },
    ] }],
  };
  const html = render({ build: { ...build, editor: '1.0.0' },
    baseline: { gestures: [] }, report: { ...base, complete: false, join, rows: [request,
      { ...request, seq: 3, method: 'diagnostic', slot: 2 },
      { direction: 'response', seq: 3, method: 'other', slot: 3, pending: true },
    ] },
  });
  checkLinks(html);
  assert.match(html, /href="#slot-2">diagnostic<\/a> overlapped 10.00 to 11.00 ms/);
  assert.match(html, /passive: 19.00 ms/);
  assert.match(html, /2 omitted reads/);
  assert.match(html, /No verified gesture-to-handler join/);
  assert.match(html, /Still pending at capture/);
});
