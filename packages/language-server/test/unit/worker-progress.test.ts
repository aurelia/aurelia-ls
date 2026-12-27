import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, test, vi } from "vitest";
import { observeSemanticRuntimePhase } from "@aurelia-ls/semantic-runtime";
import { installWorkerProgress } from "../../out/worker-progress.js";
import { LanguageServerSupportLedger } from "../../out/support-snapshot.js";
import { installWorkerRequestTiming, observeWorkerHandler, observeWorkerInputCheckpoint } from "../../out/worker-request-timing.js";
import {
  type AureliaWorkerProgressMessage, readAureliaWorkerProgressSnapshot, readWorkerRequestTiming,
  type WorkerRequestTiming,
} from "../../out/protocol.js";

afterEach(() => { vi.useRealTimers(); });

describe("Worker progress", () => {
  test("input checks and ledger outcomes belong to the active handler, even when two reads share a turn", async () => {
    const { port1, port2 } = new MessageChannel();
    const strategy = installWorkerRequestTiming(port1);
    const ledger = new LanguageServerSupportLedger();
    const done: WorkerRequestTiming[] = [];
    const received = new Promise<void>(resolve => {
      port2.on("message", value => {
        const row = readWorkerRequestTiming(value);
        if (row?.state === "finished" && done.push(row) === 3) resolve();
      });
    });
    const issue = (id: number, body: () => Promise<void>) => {
      const request = { id, method: "textDocument/hover", jsonrpc: "2.0" };
      port1.emit("message", request);
      return strategy.handleMessage(request, body);
    };
    try {
      await issue(0, async () => {
        observeWorkerInputCheckpoint(); // not yet in a handler
        const outer = ledger.beginRequest("hover");
        observeWorkerInputCheckpoint();
        await issue(1, async () => {
          ledger.beginRequest("hover").finish({ outcome: "succeeded" });
          observeWorkerInputCheckpoint(); // already finished
        });
        observeWorkerInputCheckpoint();
        outer.finish({ outcome: "client-cancelled", clientCancellationRequested: true });
        outer.finish({ outcome: "failed" }); // cannot overwrite the original terminal
        observeWorkerInputCheckpoint();
      });
      await issue(2, async () => { observeWorkerInputCheckpoint(); });
      await received;
      expect(done).toMatchObject([
        { requestId: 1, sequence: 2, handlerOutcome: "succeeded", inputCheckpoints: 0 },
        { requestId: 0, sequence: 1, handlerOutcome: "client-cancelled", inputCheckpoints: 2 },
        { requestId: 2, sequence: null },
      ]);
      expect(done[2]).not.toHaveProperty("inputCheckpoints");
      expect(done[2]).not.toHaveProperty("handlerOutcome");
    } finally {
      port1.close();
      port2.close();
    }
  });

  test("a delayed phase sample belongs to the handler that produced it, not the timer's caller", async () => {
    vi.useFakeTimers();
    const { port1, port2 } = new MessageChannel();
    const strategy = installWorkerRequestTiming(port1);
    const messages: AureliaWorkerProgressMessage[] = [];
    const stop = installWorkerProgress(message => messages.push(message));
    const issue = (id: number, body: () => void) => {
      const request = { id, method: "textDocument/hover", jsonrpc: "2.0" };
      port1.emit("message", request);
      return strategy.handleMessage(request, body);
    };
    const phase = () => observeSemanticRuntimePhase("app-construction", () => undefined);
    try {
      await issue(41, () => {
        const end = observeWorkerHandler(1)!;
        phase();
        phase(); // schedules the flush in request 41
        end("succeeded");
      });
      expect(messages.map(m => m.requestId)).toEqual([undefined, 41, 41]);
      await issue(42, () => {
        const end = observeWorkerHandler(2)!;
        phase(); // replaces the pending sample
        end("succeeded");
      });
      vi.advanceTimersByTime(250);
      expect(messages.at(-1)).toMatchObject({ requestId: 42, snapshot: { phase: "app-construction" } });
      expect(messages.at(-1)!.snapshot).not.toHaveProperty("requestId");
      await issue(43, () => {
        observeWorkerHandler(3)!("succeeded");
        phase(); // the request context still exists but its handler is done
      });
      vi.advanceTimersByTime(250);
      expect(messages.at(-1)).not.toHaveProperty("requestId");
    } finally {
      stop();
      port1.close();
      port2.close();
    }
  });

  test("reports a synchronous allocating phase before completion and retains only fixed labels", () => {
    const messages: AureliaWorkerProgressMessage[] = [];
    const stop = installWorkerProgress((message) => { messages.push(message); });
    try {
      observeSemanticRuntimePhase("static-evaluation", () => {
        expect(messages.at(-1)?.snapshot).toMatchObject({ phase: "static-evaluation", status: "started" });
        expect(messages.at(-1)!.snapshot.heapLimitBytes).toBeGreaterThan(0);
        expect(messages.at(-1)!.snapshot.heapUsedBytes).toBeGreaterThan(0);
      });
      expect(messages.at(-1)?.snapshot.status).toBe("completed");
      expect(() => observeSemanticRuntimePhase("private/project/component.ts", () => { throw new Error("private error"); }))
        .toThrow("private error");
      expect(messages.at(-1)?.snapshot).toMatchObject({ phase: "other", status: "failed" });
      expect(JSON.stringify(messages)).not.toContain("private");
    } finally { stop(); }
  });

  test("bounds a busy phase stream and flushes its final sample without sampling after disposal", () => {
    vi.useFakeTimers();
    let now = 0;
    const messages: AureliaWorkerProgressMessage[] = [];
    const readHeap = vi.fn(() => ({ used_heap_size: 10, total_heap_size: 20, heap_size_limit: 100, external_memory: 0 }));
    const stop = installWorkerProgress((message) => { messages.push(message); }, { now: () => now, readHeap });
    for (let index = 0; index < 10_000; index++) observeSemanticRuntimePhase("static-evaluation", () => undefined);
    expect(messages).toHaveLength(3); // startup and first entry/completion
    expect(readHeap).toHaveBeenCalledTimes(3);
    now = 250;
    vi.advanceTimersByTime(250);
    expect(messages).toHaveLength(4);
    expect(messages.at(-1)?.snapshot).toMatchObject({ status: "completed", omittedEventCount: 19_997 });
    observeSemanticRuntimePhase("static-evaluation", () => undefined);
    stop();
    vi.runAllTimers();
    expect(messages).toHaveLength(4);
  });

  test("projects progress fields and rejects invalid heap numbers and authored phases", () => {
    const row = { sequence: 1, elapsedMilliseconds: 1, phase: "static-evaluation", status: "started",
      heapUsedBytes: 1, heapTotalBytes: 2, heapLimitBytes: 3, externalBytes: 0, omittedEventCount: 0 };
    expect(readAureliaWorkerProgressSnapshot({ ...row, source: "private" })).toEqual(row);
    expect(readAureliaWorkerProgressSnapshot({ ...row, heapUsedBytes: Infinity })).toBeNull();
    expect(readAureliaWorkerProgressSnapshot({ ...row, phase: "private-file.ts" })).toBeNull();
  });
});
