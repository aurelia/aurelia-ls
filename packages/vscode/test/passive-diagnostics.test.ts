import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";

type Event = Record<string, unknown>;
const { diagnosticRows, expectedRows, passiveSettlement } = createRequire(import.meta.url)(
  "./extension-host/suite/passive-diagnostics.cjs",
) as {
  diagnosticRows(this: void, document: unknown, diagnostics: Event[]): Event[];
  expectedRows(this: void, source: string, ...names: string[]): Event[];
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

describe("passive Worker delivery evidence", () => {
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
