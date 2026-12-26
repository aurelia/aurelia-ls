import path from "node:path";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import { AURELIA_WORKER_PROGRESS_SCHEMA } from "@aurelia-ls/language-server/protocol";
import {
  CancellationTokenSource,
  createMessageConnection,
  type RequestMessage,
} from "vscode-jsonrpc/node";
import { describe, expect, test } from "vitest";
import {
  createWorkerCancellationStrategy,
  createWorkerMessageTransports,
  FORCE_IPC_TRANSPORT_ENV,
  shouldUseWorkerTransport,
  type WorkerTransportEvent,
} from "../out/worker-transport.js";

const WORKER_FIXTURE = path.resolve(
  import.meta.dirname,
  "../../language-server/test/fixtures/shared-array-cancellation-worker.mjs",
);

describe("Worker transport", () => {
  test("a timing observer cannot change admission progress or hide the next sample", () => {
    const { port1, port2 } = new MessageChannel();
    const delivered: string[] = [];
    let observed = 0;
    const tr = createWorkerMessageTransports("in-process", {
      createWorker: () => port1 as unknown as Worker,
      timing: {
        posted() {}, observed() {},
        sampled(_worker, _id, sample) {
          observed++;
          Object.assign(sample, { sequence: 1000, phase: "workspace-discovery" });
          throw new Error("observer failed");
        },
      },
      onEvent(event) {
        if (event.type === "progress") delivered.push(event.progress.snapshot.phase);
      },
    });
    try {
      const publish = (sequence: number, phase: string, requestId?: number) => port1.emit("message", {
        aureliaWorkerProgress: AURELIA_WORKER_PROGRESS_SCHEMA, requestId,
        snapshot: { sequence, phase, status: "started", elapsedMilliseconds: 1,
          heapUsedBytes: 1, heapTotalBytes: 2, heapLimitBytes: 3, externalBytes: 0, omittedEventCount: 0 },
      });
      publish(1, "app-commit", 0);
      publish(2, "type-system");
      expect(observed).toBe(1);
      expect(delivered).toEqual(["app-commit", "type-system"]);
    } finally {
      port1.emit("exit", 0);
      tr.reader.dispose();
      tr.writer.dispose();
      port1.close();
      port2.close();
    }
  });

  test("negotiates progress with the real server while preserving plain Worker clients", async () => {
    const server = path.resolve(import.meta.dirname, "../../language-server/out/main.js");
    for (const enabled of [true, false]) {
      const events: WorkerTransportEvent[] = [];
      const transports = createWorkerMessageTransports(server, {
        ...(enabled ? {} : { createWorker: (module: string) => new Worker(module) }),
        onEvent: (event) => { events.push(event); },
      });
      const connection = createMessageConnection(transports.reader, transports.writer);
      connection.listen();
      try {
        await connection.sendRequest("initialize", {
          processId: process.pid,
          rootUri: pathToFileURL(path.resolve(import.meta.dirname, "../../language-server/test/fixtures")).href,
          capabilities: {},
        });
        expect(events.some((event) => event.type === "progress")).toBe(enabled);
        await connection.sendNotification("initialized", {});
        await connection.sendRequest("aurelia/workspaceStatus", {});
        // Cold proof can occupy a Worker before any template/compiler phase.
        // Both discovery boundaries must cross the transport before the reply.
        expect(events.flatMap(event => event.type === "progress" && event.progress.snapshot.phase === "workspace-discovery"
          ? [event.progress.snapshot.status] : [])).toEqual(enabled ? ["started", "completed"] : []);
        await connection.sendRequest("shutdown");
        await connection.sendNotification("exit");
        expect(await transports.exited).toBe(0);
      } finally {
        connection.dispose();
        await transports.terminate();
      }
    }
  }, 30_000);

  test("retires shared workspace admission on shutdown even with no request cancellation token", async () => {
    const server = path.resolve(import.meta.dirname, "../../language-server/out/main.js");
    const fixture = path.resolve(import.meta.dirname, "../../../fixtures/hello-world");
    const file = path.join(fixture, "src/my-app.html");
    const uri = pathToFileURL(file).href;
    const events: WorkerTransportEvent[] = [];
    let started!: () => void;
    const admitted = new Promise<void>(resolve => { started = resolve; });
    const transports = createWorkerMessageTransports(server, {
      onEvent: event => {
        events.push(event);
        if (event.type === "progress" && event.progress.snapshot.phase !== "worker-startup"
          && event.progress.snapshot.phase !== "workspace-discovery"
          && event.progress.snapshot.status === "started") started();
      },
    });
    const connection = createMessageConnection(transports.reader, transports.writer);
    connection.listen();
    try {
      await connection.sendRequest("initialize", {
        processId: process.pid, rootUri: pathToFileURL(fixture).href, capabilities: {},
      });
      await connection.sendNotification("initialized", {});
      await connection.sendNotification("textDocument/didOpen", {
        textDocument: { uri, version: 1, languageId: "html", text: readFileSync(file, "utf8") },
      });
      const read = connection.sendRequest("textDocument/diagnostic", { textDocument: { uri } }).catch(error => error);
      // Require actual compiler work, not a shutdown that happened to beat dispatch.
      expect(await Promise.race([admitted.then(() => "started"), read.then(() => "finished")])).toBe("started");
      const shutdown = connection.sendRequest("shutdown");
      await expect(read).resolves.toMatchObject({ code: -32800 });
      await shutdown;
      await connection.sendNotification("exit");
      expect(await transports.exited).toBe(0);
      expect(events.some(event => event.type === "force-terminate")).toBe(false);
    } finally {
      connection.dispose();
      await transports.terminate();
    }
  }, 30_000);

  test("preserves Worker heap evidence after real OOM without forwarding progress into JSON-RPC", async () => {
    // NODE_OPTIONS in the test runner overrides Worker resourceLimits even with a different Worker env/execArgv.
    // Start a clean parent process so this test always exhausts a small, verified heap.
    const fixture = path.resolve(import.meta.dirname, "fixtures/heap-progress-host.mjs");
    const { stdout } = await promisify(execFile)(process.execPath, [fixture], {
      env: { ...process.env, NODE_OPTIONS: "" }, timeout: 25_000, maxBuffer: 64 * 1024,
    });
    const result = JSON.parse(stdout);
    expect(result.exitCode).not.toBe(0);
    expect(result.failure.code).toBe("ERR_WORKER_OUT_OF_MEMORY");
    expect(result.failure.lastProgress.snapshot).toMatchObject({ phase: "static-evaluation", status: "started" });
    expect(result.failure.lastProgress.snapshot.heapLimitBytes).toBeGreaterThan(0);
    expect(result.failure.lastProgress.snapshot.heapLimitBytes).toBeLessThan(200 * 1024 * 1024);
    expect(result.messages).toEqual([{ jsonrpc: "2.0", method: "test/ready" }]);
  }, 30_000);
  test("is the default and keeps forced IPC and Node inspector sessions on IPC", () => {
    expect(shouldUseWorkerTransport({}, [])).toBe(true);
    expect(shouldUseWorkerTransport({}, ["--inspect=0"])).toBe(false);
    expect(shouldUseWorkerTransport({}, ["--inspect-brk"])).toBe(false);
    expect(shouldUseWorkerTransport({
      [FORCE_IPC_TRANSPORT_ENV]: "1",
    }, [])).toBe(false);
  });

  test("flips a shared token during a synchronous worker loop and exits gracefully", async () => {
    const transports = createWorkerMessageTransports(WORKER_FIXTURE);
    const connection = createMessageConnection(
      transports.reader,
      transports.writer,
      undefined,
      { cancellationStrategy: createWorkerCancellationStrategy() },
    );
    connection.listen();

    try {
      await connection.sendRequest("initialize", {
        processId: process.pid,
        rootUri: null,
        capabilities: {},
      });
      await connection.sendNotification("initialized", {});

      const started = new Promise<void>((resolve) => {
        connection.onNotification("test/synchronousCancellationStarted", resolve);
      });
      const cancellation = new CancellationTokenSource();
      const maximumBusyMilliseconds = 10_000;
      const responsePromise = connection.sendRequest<{
        readonly cancelled: boolean;
        readonly checks: number;
        readonly elapsedMilliseconds: number;
      }>(
        "test/synchronousCancellation",
        { maximumBusyMilliseconds },
        cancellation.token,
      );

      await started;
      cancellation.cancel();
      const response = await responsePromise;

      expect(response.cancelled).toBe(true);
      expect(response.checks).toBeGreaterThan(0);
      expect(response.elapsedMilliseconds).toBeLessThan(maximumBusyMilliseconds / 2);

      await connection.sendRequest("shutdown");
      await connection.sendNotification("exit");
      const exitCode = await transports.exited;
      expect(exitCode).toBe(0);
    } finally {
      connection.end();
      connection.dispose();
      await transports.terminate();
    }
  });

  test("keeps an uncancelled semantic bootstrap follower independent from its cancelled leader", async () => {
    const transports = createWorkerMessageTransports(WORKER_FIXTURE);
    const connection = createMessageConnection(
      transports.reader,
      transports.writer,
      undefined,
      { cancellationStrategy: createWorkerCancellationStrategy() },
    );
    connection.listen();

    try {
      await connection.sendRequest("initialize", {
        processId: process.pid,
        rootUri: null,
        capabilities: {},
      });
      await connection.sendNotification("initialized", {});

      const bootstrapStarted = new Promise<void>((resolve) => {
        connection.onNotification("test/semanticBootstrapStarted", resolve);
      });
      const bootstrapSettled = new Promise<readonly [{
        readonly status: "rejected";
        readonly reason: string | null;
      }, {
        readonly status: "fulfilled";
        readonly value: { readonly result: string; readonly projectCount: number };
      }]>((resolve) => {
        connection.onNotification("test/semanticBootstrapSettled", resolve);
      });
      const cancellation = new CancellationTokenSource();
      const leaderRequest = connection.sendRequest(
        "test/concurrentSemanticBootstrap",
        null,
        cancellation.token,
      );

      await bootstrapStarted;
      cancellation.cancel();
      const expectedOutcomes = [
        { status: "rejected", name: "SemanticRuntimeLspRequestAbortedError", reason: "cancelled" },
        {
          status: "fulfilled",
          value: { result: "answered", projectCount: 1 },
        },
      ];
      await expect(leaderRequest).resolves.toEqual(expectedOutcomes);
      await expect(bootstrapSettled).resolves.toEqual(expectedOutcomes);
      cancellation.dispose();

      await connection.sendRequest("shutdown");
      await connection.sendNotification("exit");
      expect(await transports.exited).toBe(0);
    } finally {
      connection.end();
      connection.dispose();
      await transports.terminate();
    }
  }, 20_000);

  test("reports an abnormal crash once, closes once, and permits a fresh transport", async () => {
    const events: WorkerTransportEvent[] = [];
    const transports = createWorkerMessageTransports("unused", {
      createWorker: () => new Worker(
        [
          "console.log('intentional Worker stdout');",
          "console.error('intentional Worker stderr');",
          "setImmediate(() => { throw new Error('intentional Worker crash'); });",
        ].join("\n"),
        { eval: true, stdout: true, stderr: true },
      ),
      onEvent: (event) => events.push(event),
    });
    const connection = createMessageConnection(transports.reader, transports.writer);
    const errors: Array<readonly [Error, unknown, number | undefined]> = [];
    let closes = 0;
    connection.onError((error) => errors.push(error));
    connection.onClose(() => { closes += 1; });
    connection.listen();

    const exitCode = await transports.exited;

    expect(exitCode).not.toBe(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.[0].message).toContain("intentional Worker crash");
    expect(errors[0]?.[2]).toBe(1);
    expect(closes).toBe(1);
    expect(events.some((event) => (
      event.type === "stdout" && event.text.includes("intentional Worker stdout")
    ))).toBe(true);
    expect(events.some((event) => (
      event.type === "stderr" && event.text.includes("intentional Worker stderr")
    ))).toBe(true);
    expect(events.filter((event) => event.type === "error")).toHaveLength(1);
    expect(events.filter((event) => event.type === "exit")).toHaveLength(1);
    connection.dispose();

    const replacement = createWorkerMessageTransports(WORKER_FIXTURE);
    const replacementConnection = createMessageConnection(
      replacement.reader,
      replacement.writer,
      undefined,
      { cancellationStrategy: createWorkerCancellationStrategy() },
    );
    replacementConnection.listen();
    try {
      const initializeResult = await replacementConnection.sendRequest<{ capabilities: unknown }>(
        "initialize",
        { processId: process.pid, rootUri: null, capabilities: {} },
      );
      expect(initializeResult.capabilities).toBeDefined();
      await replacementConnection.sendRequest("shutdown");
      await replacementConnection.sendNotification("exit");
      expect(await replacement.exited).toBe(0);
    } finally {
      replacementConnection.end();
      replacementConnection.dispose();
      await replacement.terminate();
    }
  });

  test("force-terminates a noncooperative Worker after the configured grace", async () => {
    const events: WorkerTransportEvent[] = [];
    let online!: () => void;
    const onlinePromise = new Promise<void>((resolve) => { online = resolve; });
    const transports = createWorkerMessageTransports("unused", {
      shutdownGraceMilliseconds: 25,
      createWorker: () => new Worker("setInterval(() => undefined, 1_000);", { eval: true }),
      onEvent: (event) => {
        events.push(event);
        if (event.type === "online") online();
      },
    });

    await onlinePromise;
    const startedAt = performance.now();
    const shutdownRequest: RequestMessage = {
      jsonrpc: "2.0",
      id: 1,
      method: "shutdown",
    };
    await transports.writer.write(shutdownRequest);
    const exitCode = await transports.exited;
    const elapsedMilliseconds = performance.now() - startedAt;

    expect(exitCode).not.toBe(0);
    expect(elapsedMilliseconds).toBeLessThan(500);
    expect(events.filter((event) => event.type === "force-terminate")).toEqual([
      { type: "force-terminate", graceMilliseconds: 25 },
    ]);
    expect(events.filter((event) => event.type === "exit")).toHaveLength(1);
  });

  test("force-terminates a noncooperative Worker after the default two-second grace", async () => {
    const events: WorkerTransportEvent[] = [];
    let online!: () => void;
    const onlinePromise = new Promise<void>((resolve) => { online = resolve; });
    const transports = createWorkerMessageTransports("unused", {
      createWorker: () => new Worker("setInterval(() => undefined, 1_000);", { eval: true }),
      onEvent: (event) => {
        events.push(event);
        if (event.type === "online") online();
      },
    });

    await onlinePromise;
    const startedAt = performance.now();
    const shutdownRequest: RequestMessage = {
      jsonrpc: "2.0",
      id: 1,
      method: "shutdown",
    };
    await transports.writer.write(shutdownRequest);
    const exitCode = await transports.exited;
    const elapsedMilliseconds = performance.now() - startedAt;

    expect(exitCode).not.toBe(0);
    expect(elapsedMilliseconds).toBeGreaterThanOrEqual(1_500);
    expect(elapsedMilliseconds).toBeLessThan(10_000);
    expect(events.filter((event) => event.type === "force-terminate")).toEqual([
      { type: "force-terminate", graceMilliseconds: 2_000 },
    ]);
    expect(events.filter((event) => event.type === "exit")).toHaveLength(1);
  }, 15_000);
});
