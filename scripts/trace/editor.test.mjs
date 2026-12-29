import assert from "node:assert/strict";
import test from "node:test";
import { correlate } from "./editor.mjs";

function history() {
  const hover = (logicalRequest, count) => ({
    logicalRequest, method: "textDocument/hover", origin: "provider", outcome: "returned",
    omittedAttempts: 0, elapsedMs: 16,
    attempts: Array.from({ length: count }, (_, i) => ({
      workerInstance: 1, rpcOutcome: "resolved", ...(i + 1 < count && { withdrawnBeforeRetry: "input-changed" }),
    })),
  });
  const ledger = { recent: [hover(4, 2), hover(7, 1)], omittedReads: 0 };
  const actions = [{ name: "tag", chordMs: 3, elapsedMs: 25 }, { name: "member", chordMs: 1, elapsedMs: 32 }];
  const chronology = { commands: [100, 145], invoked: [101, 146], resolved: 111 };
  const diagnostic = {
    dropped: 0,
    reads: [
      { logicalRequest: 4, attempts: [{ worker: 1, id: 8 }, { worker: 1, id: 13 }] },
      { logicalRequest: 7, attempts: [{ worker: 1, id: 19 }] },
    ],
  };
  return { ledger, chronology, diagnostic, actions };
}

test("editor correlation keeps gesture, logical read and wire retries separate", () => {
  const { ledger, actions, chronology, diagnostic } = history();
  const raw = structuredClone(ledger);
  const control = correlate(ledger, actions, chronology);
  const trial = correlate(ledger, actions, chronology, diagnostic);
  assert.deepEqual(trial.gestures, control.gestures);
  assert.deepEqual(trial.gestures.map(g => [g.logicalRequest, g.beforeClient]), [[4, true], [7, false]]);
  assert.equal(trial.recent[0].attempts.length, 2);
  assert.equal(trial.diagnostic.reads[0].attempts[1].id, 13);
  assert.deepEqual(ledger, raw);
});

const cases = {
  "early command never invoked": h => h.chronology.invoked.shift(),
  "both selectors invoked": h => h.chronology.invoked.push(147),
  "second command overtook first invocation": h => { h.chronology.invoked[0] = 146; },
  "evicted history": h => { h.ledger.omittedReads = 1; },
  "late cancelled hover": h => { h.ledger.recent[1].outcome = "cancelled"; },
  "duplicate logical read": h => { h.ledger.recent[1].logicalRequest = 4; },
  "missing attempt": h => { h.ledger.recent[0].omittedAttempts = 1; },
  "restarted Worker": h => { h.ledger.recent[1].attempts[0].workerInstance = 2; },
  "different diagnostic read": h => { h.diagnostic.reads[0].logicalRequest = 5; },
  "duplicate Worker id": h => { h.diagnostic.reads[1].attempts[0].id = 13; },
  "tap overflow": h => { h.diagnostic.dropped = 1; },
  "provider interval larger than observation": h => { h.actions[1].elapsedMs = 10; },
};
for (const [label, change] of Object.entries(cases)) {
  test("do not claim a match: " + label, () => {
    const h = history();
    change(h);
    assert.throws(() => correlate(h.ledger, h.actions, h.chronology, h.diagnostic));
  });
}
