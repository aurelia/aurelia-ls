import path from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { Middleware } from "vscode-languageclient/node";
import { CancellationToken, CancellationTokenSource, createMessageConnection } from "vscode-jsonrpc/node";
import { afterEach, expect, test, vi } from "vitest";
import {
  isAdmissionProgress, isWorkerTimingEnvelope, readWorkerRequestTiming, WORKER_REQUEST_SCHEMA,
} from "@aurelia-ls/language-server/protocol";
import {
  beginReadWait, EditorRequestTimings, markReadWithdrawal, observeRelatedSourceHandoff,
} from "../out/core/editor-request-timing.js";
import { EditorReadWindow } from "../out/core/editor-read-window.js";
import { createWorkerMessageTransports } from "../out/worker-transport.js";
import { SupportReportService } from "../out/support-report.js";
import type { VscodeApi } from "../out/vscode-api.js";
import { createVscodeApi, stubExtensionContext } from "./helpers/vscode-stub.js";

afterEach(() => vi.restoreAllMocks());

const secret = "file:///ConfidentialWorkspace/SecretMember";
const passthrough: Middleware = {
  sendRequest: (type, params, token, next) => next(type, params, token),
};
const token = CancellationToken.None;
const hover = "textDocument/hover";
const rows = (h: EditorRequestTimings) => h.snapshot(() => "redacted").recent;

test.each(["aurelia/sourceOwnership", "textDocument/hover"] as const)(
  "a parked key read names only the active %s that served it, without inventing a second RPC", async owner => {
    const h = new EditorRequestTimings();
    const keys = "aurelia/getRelatedFileSources";
    const api = h.wrap(secret, passthrough);
    let accept!: () => void, release!: () => void;
    const waiting = h.facade(secret, keys, token, () => {
      const observe = observeRelatedSourceHandoff();
      accept = () => observe(owner);
      return new Promise<number>(resolve => { release = () => resolve(1); });
    });
    const send = async (workspace: string, method: string, rejected = false) => {
      const wire = h.wrap(workspace, passthrough);
      await h.facade(workspace, method, token, async () => {
        await wire.sendRequest!(method, {}, token, async () => {
          if (rejected) throw new Error("unavailable");
          return 1 as never;
        })!.catch(() => undefined);
        accept();
      });
    };
    await send("another", owner);
    await send(secret, owner === hover ? "aurelia/sourceOwnership" : hover);
    await send(secret, owner, true);
    await h.facade(secret, owner, token, async () => {
      await api.sendRequest!(owner, {}, token, async () => 1 as never);
      accept();
      release();
      return 1;
    });
    expect(await waiting).toBe(1);
    expect(rows(h)[0]).toMatchObject({ outcome: "returned", attempts: [], servedBy: 5 });
    expect(rows(h)[4]).toMatchObject({ logicalRequest: 5, method: owner, attempts: [{ rpcOutcome: "resolved" }] });
    await send(secret, owner);
    expect(rows(h)[0]!.servedBy).toBe(5);
    h.clear();
  });

test("folding and full-token timings follow the provider through conversion", async () => {
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, {
    ...passthrough,
    provideFoldingRanges: (d, c, t, next) => next(d, c, t),
    provideDocumentSemanticTokens: (d, t, next) => next(d, t),
  });
  const next = (method: string) => async () => {
    const stop = beginReadWait("inactive");
    stop?.();
    await wrapped.sendRequest!(method, {}, token, async () => null as never);
    markReadWithdrawal();
    return null;
  };
  await wrapped.provideFoldingRanges!({} as never, {}, token, next("textDocument/foldingRange"));
  await wrapped.provideDocumentSemanticTokens!({} as never, token, next("textDocument/semanticTokens/full"));
  expect(rows(h)).toMatchObject(["textDocument/foldingRange", "textDocument/semanticTokens/full"].map(method => ({
    method, origin: "provider", outcome: "withdrawn", waitsMs: { inactive: expect.any(Number) },
    providerTailMs: expect.any(Number), attempts: [{ attempt: 1 }],
  })));
});

test("code-action timing distinguishes invocation from automatic offers and cancellation after a successful handler", async () => {
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, passthrough);
  const method = "textDocument/codeAction";
  const doc = {} as never, range = {} as never;
  const action = { title: secret, command: secret };
  const cancel = new CancellationTokenSource();
  const posts: number[] = [];
  const run = (triggerKind: number, id: number, cancellation?: CancellationTokenSource) => {
    let original!: Promise<typeof action[] | null>;
    const request = wrapped.provideCodeActions!(doc, range, { triggerKind, diagnostics: [], only: undefined },
      cancellation?.token ?? token, (_d, _r, context, t) => original = (async () => {
        await wrapped.sendRequest!(method, { context }, t, async () => {
          posts.push(id);
          h.posted(3, id, method);
          time += 25;
          h.observed(3, { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, requestId: id, state: "finished",
            sequence: id, handlerOutcome: "succeeded", elapsedMs: 20, phases: { handler: 18 } });
          return [action] as never;
        });
        time += 8;
        cancellation?.cancel();
        return t.isCancellationRequested ? null : triggerKind === 1 ? [action] : [];
      })());
    expect(request).toBe(original);
    return request;
  };
  try {
    expect(await run(1, 41, cancel)).toBeNull();
    expect(await run(2, 42)).toEqual([]);
    expect(await run(1, 43)).toEqual([action]);
    expect(posts).toEqual([41, 42, 43]);
    const report = rows(h);
    expect(report).toMatchObject([
      { method, origin: "provider", codeActionTrigger: "invoke", outcome: "cancelled", providerTailMs: 8,
        attempts: [{ handlerOutcome: "succeeded", rpcOutcome: "resolved", replyToSdkMs: 8 }] },
      { method, origin: "provider", codeActionTrigger: "automatic", outcome: "returned", codeActionCount: 0 },
      { method, origin: "provider", codeActionTrigger: "invoke", outcome: "returned", codeActionCount: 1 },
    ]);
    expect(report[0]).not.toHaveProperty("codeActionCount");
    expect(JSON.stringify(report)).not.toContain("SecretMember");
  } finally { cancel.dispose(); }
});

test("an existing action provider can decline before the wire without leaking context or invoking resolve", () => {
  const h = new EditorRequestTimings();
  const next = vi.fn(), resolveCodeAction = vi.fn();
  const wrapped = h.wrap(secret, { ...passthrough, provideCodeActions: () => null, resolveCodeAction });
  expect(wrapped.provideCodeActions!({} as never, {} as never,
    { triggerKind: secret as never, diagnostics: [], only: undefined }, token, next)).toBeNull();
  expect(next).not.toHaveBeenCalled();
  expect(wrapped.resolveCodeAction).toBe(resolveCodeAction);
  expect(resolveCodeAction).not.toHaveBeenCalled();
  expect(rows(h)).toMatchObject([{ codeActionTrigger: "unknown", outcome: "empty", attempts: [] }]);
  expect(JSON.stringify(rows(h))).not.toContain("SecretMember");
});

test("records a withdrawn attempt without labelling its successful retry as withdrawn", async () => {
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, passthrough);
  const method = "aurelia/sourceOwnership";
  const send = () => wrapped.sendRequest!(method, { uri: secret }, token, async () => 17 as never);
  const answer = await h.facade(secret, method, token, async () => {
    await send();
    markReadWithdrawal("input-changed");
    const pending = rows(h)[0]!;
    expect(pending.outcome).toBe("pending");
    expect(pending).not.toHaveProperty("withdrawal");
    return send();
  });
  expect(answer).toBe(17);
  expect(rows(h)).toMatchObject([{
    outcome: "returned", attempts: [
      { withdrawnBeforeRetry: "input-changed", rpcOutcome: "resolved" },
      { rpcOutcome: "resolved" },
    ],
  }]);
  expect(rows(h)[0]).not.toHaveProperty("withdrawal");
  expect(rows(h)[0]!.attempts[1]).not.toHaveProperty("withdrawnBeforeRetry");
});

test("keeps guard reasons distinct from cancellation and empty answers in support reports", async () => {
  const { vscode } = createVscodeApi();
  const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
    transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
  });
  const h = service.requestTimings;
  try {
    h.facade(secret, hover, token, () => { markReadWithdrawal("watch-uncertain"); return null; });
    h.facade(secret, hover, token, () => { markReadWithdrawal(secret as never); return null; });
    h.facade(secret, hover, CancellationToken.Cancelled, () => { markReadWithdrawal("policy"); return null; });
    h.facade(secret, hover, token, () => null);
    const report = await service.createReport();
    expect(report.editorRequests).toMatchObject({ recent: [
      { outcome: "withdrawn", withdrawal: "watch-uncertain" },
      { outcome: "withdrawn", withdrawal: "other" },
      { outcome: "cancelled" },
      { outcome: "empty" },
    ] });
    expect(rows(h)[2]).not.toHaveProperty("withdrawal");
    expect(rows(h)[3]).not.toHaveProperty("withdrawal");
    expect(JSON.stringify(report)).not.toMatch(/SecretMember|ConfidentialWorkspace/);
  } finally { service.dispose(); }
});

test("one provider keeps its own two wire attempts, conversion tail and forwarding wait", async () => {
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, {
    ...passthrough,
    provideHover: async () => {
      for (let i = 0; i < 2; i++) {
        const finish = beginReadWait("forwarding");
        time += 12;
        finish!();
        await wrapped.sendRequest!(hover, { textDocument: { uri: secret } }, token, async () => {
          h.posted(3, 10 + i, hover);
          time += 30;
          return null as never;
        });
      }
      time += 24; // Conversion after last wire reply.
      markReadWithdrawal();
      return null;
    },
  });
  const result = await wrapped.provideHover!({} as never, {} as never, token, vi.fn());
  expect(result).toBeNull();
  expect(rows(h)).toEqual([expect.objectContaining({
    method: hover, origin: "provider", logicalRequest: 1, elapsedMs: 108, providerTailMs: 24,
    waitsMs: { forwarding: 24 }, outcome: "withdrawn", attempts: [
      expect.objectContaining({ attempt: 1, workerInstance: 3, dispatchOffsetMs: 12, rpcMs: 30 }),
      expect.objectContaining({ attempt: 2, workerInstance: 3, dispatchOffsetMs: 54, rpcMs: 30 }),
    ],
  })]);
});

test("separates SDK mapping from a held provider guard and preserves the exact promise", async () => {
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const h = new EditorRequestTimings();
  let original!: Promise<null>;
  const wrapped = h.wrap(secret, {
    ...passthrough,
    provideHover: (doc, pos, cancel, next) => original = (async () => {
      await next(doc, pos, cancel);
      time += 27;
      markReadWithdrawal();
      return null;
    })(),
  });
  const result = wrapped.provideHover!({} as never, {} as never, token, async () => {
    await wrapped.sendRequest!(hover, {}, token, async () => {
      time += 4;
      return null as never;
    });
    time += 13;
    return null;
  });
  expect(result).toBe(original);
  await result;
  time += 70;
  expect(rows(h)[0]).toMatchObject({
    issuedAgoMs: 114, elapsedMs: 44, providerTailMs: 40, outcome: "withdrawn",
    attempts: [{ replyToSdkMs: 13, rpcMs: 4 }],
  });
});

test("passive waits remain visible before dispatch even in a different draining context", async () => {
  const h = new EditorRequestTimings(), gate = new EditorReadWindow();
  let unblock!: () => void;
  const running = gate.run(() => new Promise<void>(resolve => { unblock = resolve; }));
  const wrapped = h.wrap(secret, {
    sendRequest: (type, params, cancellation, next) =>
      gate.background(cancellation, () => true, () => next(type, params, cancellation)),
  });
  const method = "aurelia/sourceOwnership";
  const send = () => wrapped.sendRequest!(method, { uri: secret }, token, async () => {
    h.posted(4, 9, method);
    return 17 as never;
  });
  const answer = h.facade(secret, method, token, send);
  expect(rows(h)).toMatchObject([{ origin: "facade", outcome: "pending", waiting: { reason: "passive" }, attempts: [] }]);
  unblock();
  await running;
  expect(await answer).toBe(17);
  expect(rows(h)).toMatchObject([{ waiting: null, outcome: "returned", attempts: [{ workerInstance: 4 }] }]);
});

test("resuming a queued read cannot assign its waits or withdrawal to the read that released it", async () => {
  const h = new EditorRequestTimings();
  const window = new EditorReadWindow();
  let release!: () => void;
  const held = h.facade(secret, hover, token, () =>
    window.run(() => new Promise<number>(resolve => { release = () => resolve(5); })));
  const queued = h.facade(secret, "aurelia/getRelatedFileSources", token, () =>
    window.background(token, () => true, async () => {
      const end = beginReadWait("watch");
      markReadWithdrawal("watch-uncertain");
      end?.();
      return null;
    }));
  release();
  expect(await held).toBe(5);
  expect(await queued).toBeNull();
  expect(rows(h)).toMatchObject([
    { outcome: "returned" },
    { outcome: "withdrawn", withdrawal: "watch-uncertain",
      waitsMs: { passive: expect.any(Number), watch: expect.any(Number) } },
  ]);
  expect(rows(h)[0]!.waitsMs).not.toHaveProperty("watch");
});

test("parallel providers sharing a token retain independent outcomes, timings and Worker ids", async () => {
  const h = new EditorRequestTimings();
  const api = h.wrap(secret, {
    ...passthrough,
    provideDiagnostics: (doc, id, t, next) => next(doc, id, t),
    provideDefinition: (doc, pos, t, next) => next(doc, pos, t),
    provideCompletionItem: (doc, pos, c, t, next) => next(doc, pos, c, t),
    provideReferences: (doc, pos, c, t, next) => next(doc, pos, c, t),
    provideDocumentHighlights: (doc, pos, t, next) => next(doc, pos, t),
    provideInlayHints: (doc, range, t, next) => next(doc, range, t),
  });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const methods: string[] = [];
  const wire = (feature: string, instance: number) => async () => {
    const method = "textDocument/" + feature;
    methods.push(method);
    // The SDK may flush pending didOpen after the provider has started.
    await wait;
    return api.sendRequest!(method, { uri: secret }, token, async () => {
      h.posted(instance, 1, method);
      if (instance === 2) throw new Error(secret);
      return [] as never;
    }) as Promise<never>;
  };
  const doc = {} as never, pos = {} as never;
  const requests = [
    api.provideDiagnostics!(doc, undefined, token, wire("diagnostic", 1)),
    api.provideDefinition!(doc, pos, token, wire("definition", 2)),
    api.provideCompletionItem!(doc, pos, {} as never, token, wire("completion", 3)),
    api.provideReferences!(doc, pos, {} as never, token, wire("references", 4)),
    api.provideDocumentHighlights!(doc, pos, token, wire("documentHighlight", 5)),
    api.provideInlayHints!(doc, {} as never, token, wire("inlayHint", 6)),
  ];
  expect(rows(h).every(row => row.outcome === "pending" && !row.attempts.length)).toBe(true);
  release();
  const results = await Promise.allSettled(requests);
  for (let worker = 6; worker > 0; worker--) {
    h.observed(worker, { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, requestId: 1,
      state: "finished", elapsedMs: worker, sequence: 1, phases: { handler: worker } });
  }
  const report = rows(h);
  expect(report).toHaveLength(6);
  expect(report.map(r => r.method)).toEqual(methods);
  for (const [j, row] of report.entries()) {
    expect(results[j]?.status).toBe(j === 1 ? "rejected" : "fulfilled");
    expect(row).toMatchObject({
      origin: "provider", logicalRequest: j + 1, outcome: j === 1 ? "rejected" : "returned",
      attempts: [{ workerInstance: j + 1, phasesMs: { handler: j + 1 }, replyToSdkMs: expect.any(Number) }],
    });
  }
  expect(JSON.stringify(report)).not.toContain("SecretMember");
});

test("blocked reads survive a flood of unissued providers; abandoned or retired activity cannot grow the report", async () => {
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, passthrough);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = wrapped.sendRequest!("aurelia/workspaceStatus", {}, undefined, async () => {
    h.posted(1, 1500, "aurelia/workspaceStatus");
    await gate;
    return {} as never;
  });
  const pending = Array.from({ length: 60 }, () => h.facade(secret, hover, token, () => gate));
  expect(h.snapshot(() => "masked")).toMatchObject({ maximumReads: 48, omittedReads: 13 });
  expect(rows(h)[0]).toMatchObject({ method: "aurelia/workspaceStatus", outcome: "pending", attempts: [{ workerInstance: 1, workerMs: null }] });
  release();
  await Promise.all([first, ...pending]);
  await h.facade(secret, hover, token, async () => {
    for (let i = 0; i < 8; i++) await wrapped.sendRequest!(hover, {}, undefined, async () => null as never);
  });
  expect(rows(h).at(-1)).toMatchObject({ omittedAttempts: 5, attempts: [{ attempt: 6 }, { attempt: 7 }, { attempt: 8 }] });
  h.clear();
  await wrapped.sendRequest!(hover, {}, undefined, async () => null as never);
  expect(rows(h)).toHaveLength(0);
});

test("timing data cannot promote unrelated work to startup progress, leak an error, or join another Worker's id", async () => {
  for (const phase of ["operation-validation", "overlay-build", "app-commit", "compact-ownership", "ownership-sources", "other"] as const) {
    expect(isAdmissionProgress(phase)).toBe(false);
  }
  expect(isAdmissionProgress("workspace-discovery")).toBe(true);
  const { vscode } = createVscodeApi();
  const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
    transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
  });
  const h = service.requestTimings;
  const wrapped = h.wrap(secret, passthrough);
  const fail = async () => {
    h.posted(5, 78901234, hover);
    throw new Error(secret);
  };
  await expect(wrapped.sendRequest!(hover, { secret }, undefined, fail)).rejects.toThrow(secret);
  await wrapped.sendRequest!(secret, { secret }, undefined, async () => null as never);
  const packet = {
    aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, state: "finished", requestId: 78901234,
    sequence: 14, elapsedMs: 74, phases: { handler: 64, arbitrary: secret }, extra: secret,
  };
  expect(isWorkerTimingEnvelope({ ...packet, jsonrpc: "2.0", id: 1, result: null })).toBe(false);
  for (const handler of [secret, -1, 0.1, null, [], Infinity, {}]) {
    expect(readWorkerRequestTiming({ ...packet, phases: { handler } })).toBeNull();
  }
  const clean = readWorkerRequestTiming(packet)!;
  expect(clean).not.toHaveProperty("inputCheckpoints");
  expect(clean).not.toHaveProperty("handlerOutcome");
  for (const invalid of [secret, 1, {}, ["succeeded"], null]) {
    expect(readWorkerRequestTiming({ ...packet, handlerOutcome: invalid })).toEqual(clean);
  }
  expect(readWorkerRequestTiming({ ...packet, handlerOutcome: "failed", sequence: null })).not.toHaveProperty("handlerOutcome");
  for (const invalid of [-1, 0.1, secret, {}, Infinity, null]) {
    expect(readWorkerRequestTiming({ ...packet, inputCheckpoints: invalid })).toEqual(clean);
  }
  h.observed(6, clean);
  expect(rows(h)[0]?.attempts[0]?.workerMs).toBeNull();
  h.observed(5, readWorkerRequestTiming({ ...packet, handlerOutcome: "stale", inputCheckpoints: 328 })!);
  const report = await service.createReport();
  expect(report.editorRequests).toMatchObject({ recent: [{
    outcome: "rejected", workspaceId: expect.stringMatching(/^workspace:[0-9a-f]{20}$/u),
    attempts: [{ workerInstance: 5, workerMs: 74, phasesMs: { handler: 64 }, serverSequence: 14,
      handlerOutcome: "stale", inputCheckpoints: 328 }],
  }] });
  expect(JSON.stringify(report)).not.toMatch(/SecretMember|ConfidentialWorkspace|arbitrary|78901234/);
  service.dispose();
});

test("a missing server snapshot still identifies which pending read produced progress", async () => {
  const { vscode } = createVscodeApi();
  const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
    transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    serverSnapshotDeadlineMilliseconds: 5,
  });
  service.attachLanguageClient({
    sessions: [{
      workspace: { key: secret, uri: secret }, incarnation: 3,
      client: { sendRequest: () => new Promise<never>(() => {}) },
    }],
    supportState: () => ({ status: "available", lifecycle: {}, sessionCount: 0, sessions: [] }),
    semanticSessionStateForUri: () => "active",
  } as never);
  const h = service.requestTimings;
  const wrapped = h.wrap(secret, passthrough);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pending = [3, 4].map(worker => wrapped.sendRequest!(hover, { secret }, token, async () => {
    h.posted(worker, 78901234, hover);
    h.observed(worker, { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, state: "dispatched", queuedMs: 1, requestId: 78901234 });
    await gate;
    return {} as never;
  }));
  try {
    const sample = { sequence: 43, elapsedMilliseconds: 122, phase: "app-commit" as const, status: "started" as const,
      heapUsedBytes: 150, heapTotalBytes: 160, heapLimitBytes: 192, externalBytes: 1, omittedEventCount: 0, extra: secret };
    h.sampled(4, 78901234, sample);
    const collecting = service.createReport();
    sample.sequence++;
    h.sampled(4, 78901234, { ...sample, status: "failed" });
    const report = await collecting;
    expect(report.collection).toMatchObject({ complete: false,
      failures: [{ section: "servers[0]", reason: "Error (SUPPORT_SNAPSHOT_TIMEOUT)" }] });
    expect(report.editorRequests).toMatchObject({ recent: [
      { outcome: "pending", attempts: [{ workerInstance: 3, lastWorkerProgress: null }],
        atCollectionEnd: { attempts: [{ workerInstance: 3, lastWorkerProgress: null }] } },
      { outcome: "pending", attempts: [{ workerInstance: 4, workerMs: null, phasesMs: null,
        lastWorkerProgress: { phase: "app-commit", status: "started", sequence: 43, receivedAgoMs: expect.any(Number) } }],
        // Even a failed phase is not a terminal request classification.
        atCollectionEnd: { outcome: "pending", attempts: [{ workerInstance: 4, handlerOutcome: null,
          lastWorkerProgress: { phase: "app-commit", status: "failed", sequence: 44, receivedAgoMs: expect.any(Number) } }] } },
    ] });
    expect(rows(h)[0]!.attempts[0]).toMatchObject({ lastWorkerProgress: null, handlerOutcome: null });
    expect(JSON.stringify(report)).not.toMatch(/SecretMember|ConfidentialWorkspace|78901234/);
    release();
    await Promise.all(pending);
    h.sampled(4, 78901234, sample);
    expect(rows(h)[1]!.attempts[0]).not.toHaveProperty("lastWorkerProgress");
    expect(report.editorRequests).toMatchObject({ recent: [
      { outcome: "pending" }, { atCollectionEnd: { outcome: "pending" } },
    ] });
  } finally {
    release();
    service.dispose();
  }
});

test("a timeout retains both a cancelled compact handler and its successful retry without revising the initial sample", async () => {
  const { vscode } = createVscodeApi();
  const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
    transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    serverSnapshotDeadlineMilliseconds: 10,
  });
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const h = service.requestTimings;
  const method = "aurelia/sourceOwnership";
  const wrapped = h.wrap(secret, passthrough);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const snapshot = vi.fn(() => new Promise<never>(() => {}));
  service.attachLanguageClient({
    sessions: [{ workspace: { key: secret, uri: secret }, incarnation: 4, client: { sendRequest: snapshot } }],
    supportState: () => ({ status: "available", lifecycle: {}, sessionCount: 1, sessions: [] }),
  } as never);
  const first = { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, requestId: 0 } as const;
  const owner = h.facade(secret, method, token, async () => {
    await wrapped.sendRequest!(method, { uri: secret }, token, async () => {
      h.posted(3, 0, method);
      time = 20;
      h.observed(3, { ...first, state: "dispatched", queuedMs: 8 });
      time = 50;
      h.sampled(3, 0, { sequence: 12, phase: "compact-ownership", status: "started", elapsedMilliseconds: 500,
        heapUsedBytes: 150, heapTotalBytes: 160, heapLimitBytes: 192, externalBytes: 1, omittedEventCount: 0 });
      await gate;
      h.observed(3, { ...first, state: "finished", elapsedMs: 1200, phases: { "compact-ownership": 1080 },
        sequence: 22, handlerOutcome: "client-cancelled", inputCheckpoints: 750 });
      throw new Error(secret);
    }).catch(() => markReadWithdrawal("authoring"));
    return wrapped.sendRequest!(method, {}, token, async () => {
      h.posted(3, 1, method);
      time += 25;
      h.observed(3, { ...first, requestId: 1, state: "finished", elapsedMs: 12, phases: { handler: 10 },
        sequence: 24, handlerOutcome: "succeeded" });
      return true as never;
    });
  });
  try {
    time = 500;
    const report = service.createReport();
    time = 1230;
    release();
    expect(await owner).toBe(true);
    const captured = await report;
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(captured.collection).toMatchObject({ complete: false,
      failures: [{ section: "servers[0]", reason: "Error (SUPPORT_SNAPSHOT_TIMEOUT)" }] });
    expect(captured.editorRequests).toMatchObject({ collectionElapsedMs: 755, recent: [{
      outcome: "pending", elapsedMs: 500,
      attempts: [{ attempt: 1, dispatchNoticeAgoMs: 480, handlerOutcome: null, workerMs: null,
        lastWorkerProgress: { phase: "compact-ownership", sequence: 12, receivedAgoMs: 450 } }],
      atCollectionEnd: { outcome: "returned", elapsedMs: 1255, attempts: [
        { attempt: 1, rpcOutcome: "rejected", handlerOutcome: "client-cancelled", serverSequence: 22,
          phasesMs: { "compact-ownership": 1080 }, workerMs: 1200, inputCheckpoints: 750, withdrawnBeforeRetry: "authoring" },
        { attempt: 2, rpcOutcome: "resolved", handlerOutcome: "succeeded", serverSequence: 24, workerMs: 12 },
      ] },
    }] });
    expect(JSON.stringify(captured)).not.toContain("SecretMember");
  } finally { release(); service.dispose(); }
});

test("collection follows the same pending read, not a new wait with a reused id or a dropped row", async () => {
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, passthrough);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pending = wrapped.sendRequest!(hover, {}, token, async () => {
    h.posted(3, 0, hover);
    await gate;
    return null as never;
  });
  const finish = h.beginReport(() => "redacted");
  const overlap = h.beginReport(() => "redacted");
  h.observed(4, { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, state: "dispatched", requestId: 0, queuedMs: 9 });
  const report = overlap();
  release();
  await pending;
  for (let i = 0; i < 60; i++) h.facade(secret, hover, token, () => null);
  expect(finish().recent).toMatchObject([{ logicalRequest: 1, outcome: "pending", atCollectionEnd: null }]);
  expect(report.recent).toMatchObject([{ logicalRequest: 1, outcome: "pending", atCollectionEnd: {
    outcome: "pending", attempts: [{ workerInstance: 3, dispatchNoticeAgoMs: null, lastWorkerProgress: null }],
  } }]);
});

test("losing the Worker after a sample cannot turn RPC rejection into a handler verdict", async () => {
  const h = new EditorRequestTimings();
  const wrapped = h.wrap(secret, passthrough);
  const pending = wrapped.sendRequest!(hover, {}, token, async () => {
    h.posted(3, 0, hover);
    h.observed(3, { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, state: "dispatched", requestId: 0, queuedMs: 8 });
    h.sampled(3, 0, { sequence: 12, phase: "type-system", status: "completed", elapsedMilliseconds: 500,
      heapUsedBytes: 150, heapTotalBytes: 160, heapLimitBytes: 192, externalBytes: 1, omittedEventCount: 0 });
    throw new Error(secret);
  });
  const finish = h.beginReport(() => "redacted");
  await expect(pending).rejects.toThrow(secret);
  // Replacement Worker, same request id and method.
  await wrapped.sendRequest!(hover, {}, token, async () => {
    h.posted(4, 0, hover);
    h.observed(4, { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, state: "finished", requestId: 0,
      sequence: 1, handlerOutcome: "succeeded", elapsedMs: 15, phases: { handler: 12 } });
    return true as never;
  });
  expect(finish().recent).toMatchObject([{
    outcome: "pending", attempts: [{ lastWorkerProgress: { phase: "type-system", status: "completed" } }],
    atCollectionEnd: { outcome: "rejected", attempts: [{ workerInstance: 3, rpcOutcome: "rejected",
      handlerOutcome: null, workerMs: null, phasesMs: null, serverSequence: null }] },
  }]);
  expect(rows(h)[1]).toMatchObject({ outcome: "returned", attempts: [{ workerInstance: 4, handlerOutcome: "succeeded" }] });
});

test.each(["cold", "after ownership"])("measures a real Worker's %s commit and a concurrent hover across a held policy request", async order => {
  const history = new EditorRequestTimings();
  const samples: string[] = [];
  const transports = createWorkerMessageTransports(
    path.resolve(import.meta.dirname, "../../language-server/out/main.js"), {
      timing: history,
      onEvent: event => {
        if (event.type !== "progress") return;
        for (const row of rows(history)) {
          const sample = row.attempts.at(-1)?.lastWorkerProgress;
          if (sample?.sequence === event.progress.snapshot.sequence) samples.push(row.method + ":" + sample.phase);
        }
      },
    },
  );
  const connection = createMessageConnection(transports.reader, transports.writer);
  const fixture = path.resolve(import.meta.dirname, "../../../fixtures/hello-world");
  const file = path.join(fixture, "src/my-app.html");
  const uri = pathToFileURL(file).href, rootUri = pathToFileURL(fixture).href;
  const middleware = history.wrap(rootUri, passthrough);
  const ask = (name: string, params: object) =>
    middleware.sendRequest!(name, params, undefined, () => connection.sendRequest(name, params));
  const pending: unknown[] = [];
  connection.onRequest("workspace/configuration", async (params: { items: unknown[] }) => {
    pending.push(rows(history).find(r => r.method === hover));
    await delay(55);
    return params.items.map(() => null);
  });
  connection.listen();
  try {
    await connection.sendRequest("initialize", {
      processId: process.pid, rootUri, capabilities: { textDocument: { diagnostic: {} }, workspace: { configuration: true } },
    });
    await connection.sendNotification("initialized", {});
    await ask("aurelia/workspaceStatus", { projectAnalysisScope: "first-aurelia" });
    const text = readFileSync(file, "utf8");
    await connection.sendNotification("textDocument/didOpen", { textDocument: { uri, version: 1, languageId: "html", text } });
    const compactFirst = order === "after ownership";
    if (compactFirst) {
      expect(await ask("aurelia/sourceOwnership", { uri })).toMatchObject({ templateOwned: true });
    }
    const before = text.slice(0, text.indexOf("heading") + 1).split("\n");
    const diagnostic = ask("textDocument/diagnostic", { textDocument: { uri }, identifier: "aurelia" });
    const card = ask(hover, { textDocument: { uri }, position: { line: before.length - 1, character: before.at(-1)!.length } });
    expect(await diagnostic).toMatchObject({ kind: "full" });
    expect(await card).toMatchObject({ contents: { value: expect.stringContaining("Aurelia IDE playground") } });
    if (compactFirst) expect(await ask("aurelia/sourceOwnership", { uri })).toMatchObject({ templateOwned: true });
    await connection.sendRequest("shutdown");
    expect(pending).toEqual([expect.objectContaining({ outcome: "pending",
      attempts: [expect.objectContaining({ postToDispatchNoticeMs: expect.any(Number), workerMs: null })] })]);
    const attempts = rows(history).map(r => r.attempts[0]!);
    expect(attempts.map(a => a.serverSequence)).toEqual(compactFirst ? [1, 2, 3, 4, 5] : [1, 2, 3]);
    expect(attempts.map(a => a.handlerOutcome)).toEqual(attempts.map(() => "succeeded"));
    if (compactFirst) {
      const first = attempts[1]!.phasesMs!;
      expect(first["compact-ownership"]).toEqual(expect.any(Number));
      expect(first["app-construction"]).toBeUndefined();
      expect(first["template-compilation"]).toBeUndefined();
      const warm = attempts[4]!.phasesMs!;
      expect(warm["operation-validation"]).toEqual(expect.any(Number));
      expect(warm["compact-ownership"]).toBeUndefined();
      expect(warm["app-construction"]).toBeUndefined();
    }
    const [pull, request] = attempts.slice(compactFirst ? 2 : 1);
    expect(pull!.inputCheckpoints).toBeGreaterThan(0);
    expect(request!.inputCheckpoints).toBeGreaterThan(0);
    // The first sample of a phase is guaranteed. Compact ownership can
    // already have consumed app-commit, but not overlay diagnostics.
    expect(samples).toContain("textDocument/diagnostic:overlay-diagnostics");
    const phases = pull!.phasesMs!;
    for (const phase of ["app-preflight", "app-construction", "app-commit", "child-preparation", "overlay-build",
      "overlay-diagnostics", "operation-validation", "template-compilation"] as const) {
      expect(phases[phase], phase).toEqual(expect.any(Number));
    }
    expect(phases["app-commit"]!).toBeGreaterThanOrEqual(phases["child-preparation"]!);
    expect(phases.configuration).toBeUndefined();
    expect(request?.phasesMs?.configuration).toBeGreaterThanOrEqual(45);
    expect(request?.phasesMs?.["app-commit"]).toBeUndefined();
    expect(request?.receiptToDispatchMs).toEqual(expect.any(Number));
    expect(request?.phasesMs?.handler).toEqual(expect.any(Number));
  } finally {
    connection.dispose();
    await transports.terminate();
  }
}, 60_000);
