import { once } from "node:events";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { describe, expect, test } from "vitest";

type Event = Record<string, unknown>;
const { diagnosticRows, expectedRows, observeWorker, passiveSettlement } = createRequire(import.meta.url)(
  "./extension-host/suite/passive-diagnostics.cjs",
) as {
  diagnosticRows(this: void, document: unknown, diagnostics: Event[]): Event[];
  expectedRows(this: void, source: string, ...names: string[]): Event[];
  observeWorker(this: void, vscode: unknown, uri: string, events: Event[]): () => void;
  passiveSettlement(this: void, events: Event[], phase: Event): Event | null;
};

const original = "<template>🚢 <span>${greeting}</span> <b>Label: ${nativeOnly}</b></template>\r\n";
const moved = original.replace("greeting", "salute");
const sentinel = expectedRows(original, "nativeOnly");
const uri = "file:///app/src/target/card.html";
const input = "file:///app/src/target/card.ts";
const owners = ["src/target/card.html"];
const phase = { start: 0, uri, version: 1, input, owners, expected: sentinel };

function delivery(rows = sentinel, projects = owners): Event[] {
  const provider = {
    source: "language-client-provider", operation: "diagnostics", uri, documentVersion: 1,
    observationId: "current",
  };
  return [
    { phase: "watch", uri: input },
    { phase: "analysis", kind: "source-text", sources: [input] },
    { phase: "refresh" },
    { phase: "sent", method: "aurelia/sourceOwnership", id: 1 },
    { phase: "ownership", request: 3, owned: projects.length > 0, owners: projects },
    { ...provider, phase: "request" },
    { phase: "sent", method: "textDocument/diagnostic", id: 2 },
    { phase: "reply", request: 6, kind: "full", identified: true, count: rows.length },
    { ...provider, phase: "response", cancellationRequested: false, reportKind: "full",
      resultIdPresent: true, itemCount: rows.length },
    { phase: "collection", rows },
  ];
}

// A pending refresh pulls the already-repaired owner before the SDK flushes
// the corresponding file change. The targeted refresh then reuses that ID.
function overlappingRepair(): Event[] {
  const [watch, analysis, refresh, ownership, owned, provider, send, reply, response, published] = delivery();
  return [
    { ...analysis, sources: [] }, refresh,
    { ...provider, inputRevision: 3, previousResultIdPresent: true },
    { ...send, previousToken: 1 },
    watch,
    { ...reply, request: 3, resultToken: 2 },
    response, published,
    ownership, { ...owned, request: 8 },
    analysis, refresh,
    { ...provider, inputRevision: 3, observationId: "confirm", previousResultIdPresent: true },
    { ...send, id: 3, previousToken: 2 },
    { ...reply, request: 13, kind: "unchanged", count: undefined, resultToken: 2 },
    { ...response, observationId: "confirm", reportKind: "unChanged", itemCount: null },
    { ...ownership, id: 4 }, { ...owned, request: 16 },
  ];
}

describe("passive Worker delivery evidence", () => {
  test("observes opaque ID equality on the target Worker without logging result IDs", async () => {
    const worker = new Worker(`
      const { parentPort } = require("node:worker_threads");
      parentPort.on("message", ({ id, params }) => parentPort.postMessage({
        jsonrpc: "2.0", id, result: params.previousResultId
          ? { kind: "unchanged", resultId: params.previousResultId }
          : { kind: "full", items: [], resultId: "private-first" },
      }));
    `, { eval: true });
    const events: Event[] = [];
    const stop = observeWorker({ Uri: { parse: (value: string) => value } }, uri, events);
    try {
      for (const [id, previousResultId] of [undefined, "private-first", "private-next"].entries()) {
        worker.postMessage({ method: "textDocument/diagnostic", id, params: { textDocument: { uri }, previousResultId } });
        // A transport-local event with a matching ID is not a JSON-RPC response.
        worker.emit("message", { id, state: "dispatched" });
        await once(worker, "message");
      }
    } finally {
      stop();
      await worker.terminate();
    }
    expect(events.filter(event => event.phase === "sent").map(event => event.previousToken)).toEqual([null, 1, 2]);
    expect(events.filter(event => event.phase === "reply").map(event => event.resultToken)).toEqual([1, 1, 2]);
    expect(JSON.stringify(events)).not.toContain("private-");
  });

  test("accepts a published repair revalidated after its refresh, not the earlier ownership", () => {
    const events = overlappingRepair();
    const options = { ...phase, retained: sentinel[0] };
    for (let end = 0; end < events.length; end++) {
      expect(passiveSettlement(events.slice(0, end), options)).toBeNull();
    }
    expect(passiveSettlement(events, options)).toMatchObject({
      observationId: "current", confirmedBy: "confirm", lastResponse: "confirm", published: 7, owners,
    });
    const wrongOwner = overlappingRepair();
    wrongOwner[17]!.request = 13;
    expect(passiveSettlement(wrongOwner, options)).toBeNull();
    const lateWatch = overlappingRepair();
    const [watch] = lateWatch.splice(4, 1);
    lateWatch.splice(7, 0, watch);
    expect(passiveSettlement(lateWatch, options)).toMatchObject({ published: 6, confirmedBy: "confirm" });
    expect(passiveSettlement(lateWatch, { ...options, input: "file:///app/src/peer/card.ts" })).toBeNull();
    // Never import a prior phase's delivery or apply the exception to a topology check.
    expect(() => passiveSettlement(events, { ...options, start: 3 })).toThrow(/required current full/);
    expect(() => passiveSettlement(events, phase)).toThrow(/required current full/);
  });

  test("neither ID presence nor a plausible collection authenticates overlapping refreshes", () => {
    const options = { ...phase, retained: sentinel[0] };
    for (const [index, edit] of [
      [2, { inputRevision: undefined }], [3, { previousToken: 2 }],
      [5, { request: 1 }], [5, { kind: "unchanged" }],
      [5, { resultToken: null }], [5, { resultToken: 3 }], [7, { phase: "missing" }],
      [12, { inputRevision: 4 }], [13, { previousToken: null }], [13, { previousToken: 3 }],
      [14, { resultToken: null }], [14, { resultToken: 3 }], [14, { request: 3 }],
      [14, { kind: "full" }], [14, { count: 1 }], [14, { error: -32800 }],
    ] as const) {
      const events = overlappingRepair();
      events[index] = { ...events[index], ...edit };
      expect(() => passiveSettlement(events, options), JSON.stringify({ index, edit })).toThrow(/required current full/);
    }
    const events = overlappingRepair();
    const rejected = events.map((event, index) => index === 15 ? { ...event, cancellationRequested: true } : event);
    expect(() => passiveSettlement(rejected, options)).toThrow(/after client cancellation/);
    const wrongVersion = events.map((event, index) => index === 12 || index === 15 ? { ...event, documentVersion: 2 } : event);
    expect(passiveSettlement(wrongVersion, options)).toBeNull();
    const differentWorker = [...events, { phase: "invalid", reason: "target Worker replaced" }];
    expect(() => passiveSettlement(differentWorker, options)).toThrow(/Worker replaced/);
    expect(() => passiveSettlement([...events, { phase: "collection", rows: [] }], options)).toThrow(/unrelated marker/);
    expect(() => passiveSettlement([...events, { phase: "collection", rows: [...sentinel, ...sentinel] }], options))
      .toThrow(/regressed/);
  });

  test("a second unchanged pull cannot break the repair's result-ID chain", () => {
    const options = { ...phase, retained: sentinel[0] };
    const events = overlappingRepair();
    events.push(
      { ...events[12], observationId: "again" }, { ...events[13], id: 5 },
      { ...events[14], request: 19 }, { ...events[15], observationId: "again" },
    );
    expect(passiveSettlement(events, options)).toMatchObject({
      observationId: "current", confirmedBy: "confirm", lastResponse: "again",
    });
    events[20]!.resultToken = 3;
    expect(() => passiveSettlement(events, options)).toThrow(/required current full/);
  });

  test("distinguishes a surviving owner on repair from proven exclusion", () => {
    expect(passiveSettlement(delivery(), phase)).toMatchObject({ version: 1, owners });
    const config = "file:///app/aurelia.project.json";
    const excluded = delivery([], []);
    excluded[0] = { phase: "watch", uri: config };
    excluded[1] = { phase: "analysis", kind: "topology" };
    const clear = { ...phase, input: config, expected: [], owners: [] };
    expect(passiveSettlement(excluded, clear)).toMatchObject({ owners: [] });
    expect(passiveSettlement(excluded, { ...clear, owners })).toBeNull();
    expect(passiveSettlement(excluded, { ...clear, start: 1 })).toBeNull();
    // Neither a raw empty reply nor a bare empty collection means delivered.
    for (const event of excluded.filter(item => item.phase !== "sent")) {
      const partial = excluded.map(item => item === event ? { phase: "missing" } : item);
      if (event.phase === "request") {
        expect(() => passiveSettlement(partial, clear)).toThrow(/without an observed request/);
      } else {
        expect(passiveSettlement(partial, clear)).toBeNull();
      }
    }
  });

  test("an unknown source scope still needs the target watch and a fresh ownership reply", () => {
    const events = delivery();
    events.find(event => event.phase === "analysis")!.sources = [];
    // The collection can arrive before ownership. Keep the indexes of
    // the original requests intact while delaying just that reply.
    const owner = events.find(event => event.phase === "ownership")!;
    events[events.indexOf(owner)] = { phase: "pending" };
    expect(passiveSettlement(events, phase)).toBeNull();
    events.push(owner);
    expect(passiveSettlement(events, phase)).toMatchObject({ observationId: "current", owners });
    expect(passiveSettlement(events, { ...phase, start: 1 })).toBeNull();
  });

  test("requires delivery on this document and input, not a stale or unrelated clear", () => {
    for (const [kind, substitute] of [
      ["watch", { uri: "file:///app/src/peer/card.ts" }],
      ["analysis", { sources: undefined }],
      ["analysis", { kind: "unrecognized", sources: [] }],
      ["analysis", { sources: ["file:///app/src/peer/card.ts"] }],
      ["ownership", { request: 0 }],
      ["ownership", { owners: ["src/peer/card.html"] }],
      ["reply", { request: 1 }],
      ["reply", { identified: false }],
      ["reply", { kind: "unchanged" }],
      ["collection", { rows: [] }],
    ] as const) {
      const events = delivery().map(event => event.phase === kind ? { ...event, ...substitute } : event);
      expect(passiveSettlement(events, phase)).toBeNull();
    }
    expect(passiveSettlement(delivery(), { ...phase, version: 2 })).toBeNull();
    expect(passiveSettlement(delivery(), { ...phase, uri: "file:///app/src/peer/card.html" })).toBeNull();
  });

  test("needs an accepted retry when a second refresh supersedes a pull", () => {
    const events = delivery();
    const request = events.find(event => event.phase === "request")!;
    const response = events.find(event => event.phase === "response")!;
    const retry = [
      ...events.slice(0, 7),
      { phase: "refresh" },
      { phase: "reply", request: 6, error: -32800, identified: false },
      { ...request, phase: "failed", errorName: "Canceled", cancellationRequested: true, serverRetriggerRequested: false },
    ];
    expect(passiveSettlement(retry, phase)).toBeNull();
    retry.push(
      { ...request, observationId: "retry" },
      { phase: "sent", method: "textDocument/diagnostic", id: 3 },
      { phase: "reply", request: 11, kind: "full", identified: true, count: 1 },
      { ...response, observationId: "retry" },
      { phase: "collection", rows: sentinel },
    );
    expect(passiveSettlement(retry, phase)).toMatchObject({ observationId: "retry" });
  });

  test("a final correction cannot hide a regression, lost sentinel or Worker", () => {
    const regression = [...delivery(), { phase: "collection", rows: [] }, { phase: "collection", rows: sentinel }];
    expect(() => passiveSettlement(regression, phase)).toThrow(/regressed/);
    const erased = [{ phase: "collection", rows: [] }, ...delivery()];
    expect(() => passiveSettlement(erased, { ...phase, retained: sentinel[0] })).toThrow(/unrelated marker/);
    expect(() => passiveSettlement([...delivery(), { phase: "invalid", reason: "Worker exited" }], phase))
      .toThrow(/Worker exited/);
  });

  test("an unchanged diagnostic message/count does not prove its UTF-16 range survived a shorter edit", () => {
    const expected = expectedRows(moved, "nativeOnly");
    const read = (start: number) => diagnosticRows({
      offsetAt: (offset: number) => offset,
      getText: (range: { start: number; end: number }) => moved.slice(range.start, range.end),
    }, [{
      source: "aurelia", code: { value: "missing-expression-member" },
      message: 'Member "nativeOnly" is not projected', range: { start, end: start + 10 },
    }]);
    expect(sentinel[0]).toMatchObject({ start: 50, end: 60 });
    expect(read(48)).toEqual(expected);
    expect(read(50)[0]).toMatchObject({ name: "nativeOnly", token: "tiveOnly}<" });
    const events = delivery(expected);
    events[events.length - 1] = { phase: "collection", rows: read(50) };
    expect(passiveSettlement(events, { ...phase, expected })).toBeNull();
  });

  test("requires one actual Undo and fresh evidence whether the command returns early or late", () => {
    const expected = expectedRows(original, "greeting", "nativeOnly");
    const change = { phase: "undo-change", undo: true, active: true, target: true, restored: true, version: 3 };
    const early = { phase: "undo-return", version: 2, restored: false };
    const late = { phase: "undo-return", version: 3, restored: true };
    const options = { start: 0, uri, owners, expected, undoFrom: 2, version: 2 };
    const current = delivery(expected).slice(1).map((event): Event => ({
      ...event,
      ...(event.phase === "analysis" ? { sources: [uri] } : {}),
      ...(event.documentVersion ? { documentVersion: 3 } : {}),
      ...(typeof event.request === "number" ? { request: event.request + 1 } : {}),
    }));
    expect(passiveSettlement([early, change, ...current], options)).toMatchObject({ version: 3 });
    expect(passiveSettlement([change, late, ...current], { ...options, version: 3 })).toMatchObject({ version: 3 });
    expect(passiveSettlement([late, ...current], options)).toBeNull();
    expect(passiveSettlement([early, ...current, change], options)).toBeNull();
    expect(passiveSettlement([early, change, ...current.filter(row => row.phase !== "ownership")], options))
      .toBeNull();
    expect(passiveSettlement([early, change, ...current.slice(0, -1)], options)).toBeNull();
    expect(() => passiveSettlement([early, change, ...current, change], options)).toThrow(/exactly one/);
    for (const wrong of [{ undo: false }, { target: false }, { active: false }, { restored: false }, { version: 4 }]) {
      expect(() => passiveSettlement([early, { ...change, ...wrong }, ...current], options)).toThrow(/Undo/);
    }
  });
});
