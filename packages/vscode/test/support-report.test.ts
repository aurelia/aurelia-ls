import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, createMessageConnection, ErrorCodes, ResponseError } from "vscode-jsonrpc/node";
import {
  AURELIA_SUPPORT_REPORT_SCHEMA,
  readPersistedSupportLogTails,
  sanitizePersistedLogText,
  SupportReportIdentities,
  SupportReportService,
} from "../out/support-report.js";
import type { VscodeApi } from "../out/vscode-api.js";
import { createMiddleware } from "../out/client-middleware.js";
import { createVscodeApi, stubExtensionContext } from "./helpers/vscode-stub.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("SupportReportService", () => {
  test.each(["0SyntheticCanary", -3, 0.1, {}, null])("refuses malformed Explorer counts without exporting them: %j", async resources => {
    const { vscode } = createVscodeApi();
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const state = {
      visible: true, acceptingRefreshes: true, dirtyAll: false, dirtyWorkspaceCount: 0,
      forcedWhileHidden: false, refreshInFlight: false, activeRefreshScope: "none",
      provider: {
        phase: "current", refreshGeneration: 1, treeRootCount: 1, hasInventory: true,
        updatingAll: false, updatingWorkspaceCount: 0, staleWorkspaceCount: 0, hasIssues: false, hasAnalysisReview: false,
        counts: { boundaries: 1, projects: 1, resources, failures: 0, incomplete: 0, extra: "SyntheticCanary" },
      },
    };
    service.registerResourceExplorerState(() => state as never);
    const report = await service.createReport();
    expect(report.resourceExplorer).toEqual({ status: "unavailable" });
    expect(report.collection).toMatchObject({ complete: false, failures: [{ section: "resourceExplorer", reason: "TypeError" }] });
    expect(JSON.stringify(report)).not.toContain("SyntheticCanary");
    const valid = { ...state, provider: { ...state.provider, counts: { ...state.provider.counts, resources: 2 } } };
    service.registerResourceExplorerState(() => valid as never);
    const recovered = await service.createReport();
    expect(recovered.resourceExplorer).toMatchObject({ provider: { counts: { resources: 2 } } });
    expect(JSON.stringify(recovered)).not.toContain("SyntheticCanary");
    service.dispose();
  });

  test("does not copy arbitrary prose or third-party error fields into a shareable report", async () => {
    const secret = "CobaltJetty42 https://private.example/callback?token=TinySecret Bearer a.b.c <b>quay</b> NoticesTable";
    const workspace = "file:///private/CustomerHaven";
    const uri = workspace + "/src/card.html";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "CustomerHaven", uri: workspace }],
      openDocuments: [{ uri, languageId: "CustomerEditor", text: secret }],
    });
    const logger = { warn: vi.fn() };
    const fault = Object.assign(new Error(secret), { name: "CustomerFault", code: "ERR_CUSTOMER_SECRET" });
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({
        tails: [{ channelName: "CustomerHaven", text: "[error] Diagnostic failed: " + secret + "\n" + workspace,
          sourceBytes: 120, returnedBytes: 120, truncated: false }],
        failures: [secret],
      }),
    });
    service.registerResourceExplorerState(() => { throw fault; });
    service.recordWorkerTransportEvent({ id: "CustomerHaven", name: secret }, { type: "error", error: fault });
    const send = service.diagnosticRequestMiddleware(workspace, () => 1, logger);
    await expect(send("textDocument/diagnostic", { textDocument: { uri } }, undefined, () => Promise.reject(fault)))
      .rejects.toBe(fault);
    const report = await service.createReport();
    expect(report.persistedLogs).toMatchObject([{ lines: [
      expect.stringMatching(/^\[error\] diagnostics <log-line:[a-f0-9]+>$/u), expect.stringContaining("<log-line:"),
    ] }]);
    expect(report.worker).toMatchObject({ recentEvents: [{ error: { name: "Error", code: null } }] });
    for (const marker of ["CobaltJetty42", "TinySecret", "private.example", "Bearer a.b.c", "<b>quay</b>",
      "NoticesTable", "CustomerEditor", "CustomerHaven", "CustomerFault", "ERR_CUSTOMER_SECRET", workspace]) {
      expect(JSON.stringify({ report, warnings: logger.warn.mock.calls })).not.toContain(marker);
    }
    service.dispose();
  });

  test.each([null, 1])("attributes a pending pull to its own client at disposal (initial incarnation %j)", async incarnation => {
    const workspace = "file:///private/project";
    const uri = workspace + "/app.html";
    const { vscode } = createVscodeApi({ openDocuments: [{ uri, languageId: "html", text: "" }] });
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const logger = { warn: vi.fn() };
    let retiring = false;
    const old = service.diagnosticRequestMiddleware(workspace, () => incarnation, logger, () => retiring);
    // Both clients can have the same workspace, document and incarnation, even no incarnation before publication.
    const replacement = service.diagnosticRequestMiddleware(workspace, () => incarnation, logger, () => false);
    const pull = (send: typeof old) => {
      const connection = createMessageConnection(new PassThrough(), new PassThrough());
      connection.listen();
      const params = { textDocument: { uri } };
      const cancellation = new CancellationTokenSource();
      const pending = send("textDocument/diagnostic", params, cancellation.token,
        () => connection.sendRequest("textDocument/diagnostic", params, cancellation.token));
      return async () => {
        if (incarnation != null) cancellation.cancel();
        connection.dispose();
        await expect(pending).rejects.toMatchObject({ code: ErrorCodes.PendingResponseRejected });
        cancellation.dispose();
      };
    };
    const disposeOld = pull(old);
    const loseReplacement = pull(replacement);
    retiring = true;
    await disposeOld();
    expect(logger.warn).not.toHaveBeenCalled();
    expect((await service.createReport()).firstDiagnosticFailure).toBeNull();
    await loseReplacement();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect((await service.createReport()).firstDiagnosticFailure).toMatchObject({
      incarnation, code: ErrorCodes.PendingResponseRejected, connectionClosed: true, serverIncident: null,
    });
    service.dispose();
  });

  test.each([ErrorCodes.InternalError, ErrorCodes.ConnectionInactive, ErrorCodes.PendingResponseRejected])(
    "keeps independent diagnostic errors during retirement (code %i)", async code => {
      const { vscode } = createVscodeApi();
      const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
        transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
      });
      const logger = { warn: vi.fn() };
      const send = service.diagnosticRequestMiddleware("file:///private", () => null, logger, () => true);
      const incident = code === ErrorCodes.PendingResponseRejected
        ? { incidentId: "0ee15932-3502-4363-b5b1-87ed63080f58", stage: "analysis", failureKind: "response-error" }
        : null;
      const error = new ResponseError(code, "DO_NOT_RETAIN", incident && { aureliaDiagnosticFailure: incident });
      const params = { textDocument: { uri: "file:///private/app.html" } };
      await expect(send("textDocument/diagnostic", params, undefined, () => Promise.reject(error))).rejects.toBe(error);
      const report = await service.createReport();
      expect(report.firstDiagnosticFailure).toMatchObject({
        code, serverIncident: incident, connectionClosed: code === ErrorCodes.ConnectionInactive,
      });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify({ report, warnings: logger.warn.mock.calls })).not.toContain("DO_NOT_RETAIN");
      service.dispose();
    },
  );

  test("only a genuine accepted conversion can recover a failed pull, even after a Worker replacement", async () => {
    const uri = "file:///project/view.html";
    const { vscode } = createVscodeApi({ openDocuments: [{ uri, languageId: "html", text: "" }] });
    Object.assign(vscode, { CancellationError: class extends Error {} });
    Object.assign(vscode.workspace.textDocuments[0]!, { version: 1 });
    const api = vscode as unknown as VscodeApi;
    const service = new SupportReportService(stubExtensionContext(vscode), api, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    let incarnation = 1;
    const logger = { warn: vi.fn() };
    const send = service.diagnosticRequestMiddleware("file:///project", () => incarnation, logger);
    const middleware = createMiddleware(api, logger as never, {
      client: {} as never, currentIncarnation: () => incarnation,
    }, undefined, service);
    const fail = async () => { throw Object.assign(new Error("first"), { code: -32603 }); };
    const params = { textDocument: { uri } };
    await expect(send("textDocument/diagnostic", params, undefined, fail)).rejects.toThrow("first");
    const full = { kind: "full", items: [] };
    const read = async (control: "fallback" | "late" | "restart" | "current") => {
      const { token } = new api.CancellationTokenSource();
      return middleware.provideDiagnostics!(api.workspace.textDocuments[0]!, undefined, token, async () => {
        await send("textDocument/diagnostic", params, token, control === "fallback" ? fail : async () => full)
          .catch(() => undefined);
        if (control === "late") await middleware.didChange!({ contentChanges: [{}] } as never, vi.fn());
        if (control === "restart") incarnation++;
        return full as never;
      });
    };
    await read("fallback");
    await expect(read("late")).rejects.toBeInstanceOf(api.CancellationError);
    await expect(read("restart")).rejects.toBeInstanceOf(api.CancellationError);
    expect((await service.createReport()).firstDiagnosticFailure).toMatchObject({ nextSuccessfulPull: null });
    await expect(read("current")).resolves.toBe(full);
    expect((await service.createReport()).firstDiagnosticFailure).toMatchObject({
      code: -32603, incarnation: 1, nextSuccessfulPull: { kind: "full", incarnation: 2 },
    });
    service.dispose();
  });

  test("keeps the first failed diagnostic response and its next successful pull for the same document", async () => {
    vi.stubEnv("AURELIA_LS_SERVER_PATH", "/private/override.cjs");
    const workspace = "file:///work/private-project";
    const uri = workspace + "/app.html";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "private-project", uri: workspace }],
      openDocuments: [{ uri, languageId: "html", text: "" }],
    });
    const document = Object.assign(vscode.workspace.textDocuments[0]!, { version: 2 });
    vscode.window.activeTextEditor = { document };
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    service.attachLanguageClient({
      sessions: [], supportState: () => ({ lifecycle: {} }), semanticSessionStateForUri: () => "active",
    } as never);
    const logger = { warn: vi.fn() };
    const send = service.diagnosticRequestMiddleware(workspace, () => 1, logger);
    const pull = (target: string, next: () => Promise<unknown>, cancelled = false) =>
      send("textDocument/diagnostic", { textDocument: { uri: target } }, { isCancellationRequested: cancelled } as never, next);
    for (const code of [-32800, -32802, -32801]) {
      const error = Object.assign(new Error("expected cancellation"), { code });
      await expect(pull(uri, () => Promise.reject(error))).rejects.toBe(error);
    }
    expect((await service.createReport()).firstDiagnosticFailure).toBeNull();

    const full = { kind: "full", items: [] };
    let resolveEarlier!: (result: typeof full) => void;
    const earlier = pull(uri, () => new Promise((resolve) => { resolveEarlier = resolve; }));
    let reject!: (error: unknown) => void;
    const failed = pull(uri, () => new Promise((_, rejectPull) => { reject = rejectPull; }));
    document.version = 3;
    const error = Object.assign(new Error("Missing compiler mapping in source=/private/source/app.html\nsecret second line"), {
      code: -32603, data: { arbitrary: "secret data", aureliaDiagnosticFailure: { incidentId: "/private/malicious" } },
    });
    reject(error);
    await expect(failed).rejects.toBe(error);
    resolveEarlier(full);
    await earlier;
    await expect(pull(uri, () => Promise.reject(new Error("a later failure")))).rejects.toThrow("a later failure");
    await pull(workspace + "/neighbor.html", async () => ({ kind: "full", items: [] }));
    await pull(uri, async () => ({ kind: "unchanged", resultId: "private-result" }), true);
    const partial = await service.createReport() as any;
    expect(partial.servers).toEqual({ status: "unavailable", reason: "ServerOverridePresent" });
    expect(partial.firstDiagnosticFailure).toMatchObject({
      method: "textDocument/diagnostic", documentId: partial.workspace.activeDocument.documentId,
      workspaceId: partial.workspace.folders[0].workspaceId, documentVersion: 2, incarnation: 1,
      code: -32603, connectionClosed: false, serverIncident: null,
      message: "The language server reported an internal diagnostic error.",
      nextSuccessfulPull: null,
    });
    // A real wire result discarded before projection must not establish recovery.
    await expect(pull(uri, () => Promise.resolve(full))).resolves.toBe(full);
    expect((await service.createReport()).firstDiagnosticFailure).toMatchObject({ nextSuccessfulPull: null });
    const accepted = { isCancellationRequested: false, onCancellationRequested: vi.fn() };
    await send("textDocument/diagnostic", { textDocument: { uri } }, accepted, async () => full);
    service.acceptDiagnosticResult(accepted, uri, document.version, 1);
    document.version = 4;
    await pull(uri, async () => ({ kind: "unchanged", resultId: "next-id" }));
    const recovered = await service.createReport() as any;
    expect(recovered.firstDiagnosticFailure.nextSuccessfulPull).toMatchObject({ documentVersion: 3, incarnation: 1, kind: "full" });
    expect(recovered.firstDiagnosticFailure.documentId).not.toBe(partial.firstDiagnosticFailure.documentId);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    for (const secret of ["/private", "app.html", "private-project", "secret", "a later failure", "private-result"]) {
      expect(JSON.stringify(recovered)).not.toContain(secret);
    }
    service.dispose();
  });

  test("retains the diagnostic classification and validated server incident fields without a live server", async () => {
    const uri = "file:///private/app.html";
    const { vscode } = createVscodeApi({ openDocuments: [{ uri, languageId: "html", text: "" }] });
    vscode.window.activeTextEditor = { document: vscode.workspace.textDocuments[0]! };
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "ipc", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const send = service.diagnosticRequestMiddleware("file:///private", () => null, { warn() {} });
    const incident = {
      incidentId: "0ee15932-3502-4363-b5b1-87ed63080f58", stage: "analysis", failureKind: "exception",
      errorType: "TypeError", systemCode: "MODULE_NOT_FOUND", frames: [{ line: 120, column: 4 }],
      serverBundleSha256: "a".repeat(64),
    };
    const error = Object.assign(new Error("failed to evaluate ".repeat(100) + "private tail"), {
      code: -32803, data: { aureliaDiagnosticFailure: {
        ...incident, frames: [{ line: 120, column: 4, path: "/private/server/main.cjs" }], stack: "secret stack",
      } },
    });
    await expect(send({ method: "textDocument/diagnostic" } as never, { textDocument: { uri } },
      undefined, () => Promise.reject(error))).rejects.toBe(error);
    for (let i = 0; i < 70; ++i) service.recordWorkerTransportEvent(
      { id: "dead", name: "private worker" }, { type: "stderr", text: "private noise" },
    );
    const report = await service.createReport() as any;
    const first = report.firstDiagnosticFailure;
    expect(report.servers).toEqual({ status: "unavailable" });
    expect(report.persistedLogs).toEqual([]);
    expect(report.worker.recentEvents).toHaveLength(64);
    expect(first.documentId).toBe(report.workspace.activeDocument.documentId);
    expect(first.serverIncident).toEqual(incident);
    expect(first.message).toBe("Aurelia diagnostics failed during analysis.");
    expect(first.message).not.toContain("failed to evaluate");
    for (const secret of ["private tail", "private noise", "secret stack", "/private"]) expect(JSON.stringify(report)).not.toContain(secret);
    service.dispose();
  });

  test("correlates forced retirement separately from a replacement Worker failure", async () => {
    const { vscode } = createVscodeApi();
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const client = { id: "DO_NOT_RETAIN", name: "private", workerInstance: 1, retiring: false };
    service.recordWorkerTransportEvent(client, { type: "online" });
    client.retiring = true;
    service.recordWorkerTransportEvent(client, { type: "force-terminate", graceMilliseconds: 2000 });
    client.workerInstance = 2;
    client.retiring = false;
    service.recordWorkerTransportEvent(client, { type: "online" });
    service.recordWorkerTransportEvent({ ...client, workerInstance: 1, retiring: true }, { type: "exit", code: 1 });
    service.recordWorkerTransportEvent(client, { type: "error", error: new Error("DO_NOT_RETAIN") });
    service.recordWorkerTransportEvent({ ...client, workerInstance: -1, retiring: "DO_NOT_RETAIN" } as never, { type: "exit", code: 1 });
    const report = await service.createReport() as any;
    expect(report.worker.recentEvents).toMatchObject([
      { type: "online", workerInstance: 1, retiring: false },
      { type: "force-terminate", workerInstance: 1, retiring: true, graceMilliseconds: 2000 },
      { type: "online", workerInstance: 2, retiring: false },
      { type: "exit", workerInstance: 1, retiring: true, code: 1 },
      { type: "error", workerInstance: 2, retiring: false },
      { type: "exit", code: 1 },
    ]);
    expect(report.worker.recentEvents.at(-1)).not.toHaveProperty("workerInstance");
    expect(report.worker.recentEvents.at(-1)).not.toHaveProperty("retiring");
    expect(JSON.stringify(report)).not.toContain("DO_NOT_RETAIN");
    service.dispose();
  });

  test.each([
    ["workspace-status", "AURELIA_WORKSPACE_STATUS_TIMEOUT"],
    ["activation-preflight", "AURELIA_WORKSPACE_DISCOVERY_TIMEOUT"],
    ["workspace-status", "AURELIA_WORKSPACE_STATUS_TIMEOUT_DO_NOT_RETAIN"],
  ] as const)("retains only known deadline codes and same-workspace recovery: %s %s", async (stage, code) => {
    const { vscode } = createVscodeApi();
    const service = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const workspace = "file:///DO_NOT_RETAIN";
    service.recordWorkspaceStartupFailure(workspace, stage, null, { code, message: "DO_NOT_RETAIN" });
    service.recordWorkspaceStarted("file:///other", 2);
    service.recordWorkspaceStarted(workspace, 3);
    const report = await service.createReport();
    expect(report.firstWorkspaceStartupFailure).toMatchObject({
      stage, code: code.endsWith("DO_NOT_RETAIN") ? null : code, nextSuccessfulStart: { incarnation: 3 },
    });
    expect(JSON.stringify(report)).not.toContain("DO_NOT_RETAIN");
    service.dispose();
  });

  test("retains bounded crash progress across replacement Workers when the server cannot answer", async () => {
    const { vscode: stubVscode } = createVscodeApi();
    const service = new SupportReportService(stubExtensionContext(stubVscode), stubVscode as unknown as VscodeApi, {
      transportMode: "worker",
      readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const client = { id: "private-client", name: "private-client-name" };
    const snapshot = { sequence: 10, elapsedMilliseconds: 40_000, phase: "static-evaluation" as const,
      status: "started" as const, heapUsedBytes: 100, heapTotalBytes: 110, heapLimitBytes: 128,
      externalBytes: 1, omittedEventCount: 8, privateText: "DO_NOT_RETAIN" };
    service.recordWorkerTransportEvent(client, {
      type: "error", error: Object.assign(new Error("heap out of memory"), { code: "ERR_WORKER_OUT_OF_MEMORY" }),
      lastProgress: { workerInstance: 1, snapshot },
    });
    for (let sequence = 1; sequence <= 100; sequence++) {
      service.recordWorkerTransportEvent(client, { type: "progress", progress: {
        workerInstance: 2, snapshot: { ...snapshot, sequence },
      } });
    }
    snapshot.heapUsedBytes = 999;
    const report = await service.createReport() as any;
    expect(report.servers).toEqual({ status: "unavailable" });
    expect(report.worker.recentProgress).toHaveLength(64);
    expect(report.worker.omittedProgressSamples).toBe(36);
    expect(report.worker.recentProgress[0]).toMatchObject({ workerInstance: 2, snapshot: { sequence: 37 } });
    expect(report.worker.recentEvents[0]).toMatchObject({ type: "error",
      lastProgress: { workerInstance: 1, snapshot: { sequence: 10, heapUsedBytes: 100 } },
    });
    expect(JSON.stringify(report)).not.toContain("DO_NOT_RETAIN");
    service.dispose();
  });
  test("opens a source-free, pseudonymized, locally reviewable JSON report", async () => {
    const privateWorkspace = "file:///C:/Users/fred/private-rpg";
    const privateDocument = `${privateWorkspace}/src/ui-pvp-local.html`;
    const { vscode: stubVscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "private-rpg", uri: privateWorkspace }],
      openDocuments: [{
        uri: privateDocument,
        languageId: "html",
        text: "DO_NOT_COPY_THIS_SOURCE_TEXT",
      }],
    });
    stubVscode.window.activeTextEditor = { document: stubVscode.workspace.textDocuments[0] };
    const vscode = stubVscode as unknown as VscodeApi;
    const context = stubExtensionContext(stubVscode);
    const service = new SupportReportService(context, vscode, {
      transportMode: "worker",
      now: () => new Date("2026-08-31T17:30:00.000Z"),
      randomSalt: () => new Uint8Array(32).fill(7),
      reportId: () => "report-id",
      readLogTails: async () => ({
        tails: [{
          channelName: "Aurelia Language Server (private-rpg)",
          text: [
            "[aurelia-ls] [hover] cancelled semantic-runtime request for C:\\Users\\fred\\private-rpg\\src\\ui-pvp-local.html",
            "[aurelia-ls] failure in file:///C:/Users/fred/private-rpg/src/app.ts",
            "[aurelia-ls] rechecking ui-pvp-local.html",
            "authored markup <div class=\"private-secret-value\"></div>",
          ].join("\n"),
          sourceBytes: 512,
          returnedBytes: 320,
          truncated: true,
        }],
        failures: [],
      }),
    });
    service.attachLanguageClient({
      supportState: (identify: (kind: string, value: string) => string) => ({
        status: "available",
        lifecycle: {
          startConsumed: true,
          started: true,
          acceptingRequests: true,
          stopping: false,
          lifecycleGeneration: 4,
          pendingGlobalReconciliation: false,
          pendingTopologyChangeCount: 0,
          retiringClientCount: 0,
          transitioningClientCount: 0,
        },
        sessionCount: 1,
        sessions: [{
          workspaceId: identify("workspace", privateWorkspace),
          publication: "published",
          activationMode: "auto",
          activationEvidence: "package-manifest",
          availability: "active",
          incarnation: 1,
          clientState: "running",
          nativeProjectConfigurationCount: 0,
          excludedFolderCount: 0,
          projectRootHintCount: 1,
          status: null,
        }],
      }),
      semanticSessionStateForUri: () => "active",
    } as never);
    service.registerResourceExplorerState(() => ({
      visible: true,
      acceptingRefreshes: true,
      dirtyAll: false,
      dirtyWorkspaceCount: 0,
      forcedWhileHidden: false,
      refreshInFlight: false,
      activeRefreshScope: "none",
      provider: {
        phase: "current",
        refreshGeneration: 3,
        treeRootCount: 1,
        hasInventory: true,
        updatingAll: false,
        updatingWorkspaceCount: 0,
        staleWorkspaceCount: 0,
        hasIssues: false,
        hasAnalysisReview: false,
        counts: { boundaries: 1, projects: 1, resources: 12, failures: 0, incomplete: 0 },
      },
    }));
    const workerError = Object.assign(
      new Error("Worker failed at C:\\Users\\fred\\private-rpg\\src\\app.ts"),
      { code: "ERR_WORKER_OUT_OF_MEMORY" },
    );
    service.recordWorkerTransportEvent(
      { id: `aurelia-ls:${privateWorkspace}`, name: "Aurelia Language Server (private-rpg)" },
      { type: "error", error: workerError },
    );
    service.recordWorkerTransportEvent(
      { id: `aurelia-ls:${privateWorkspace}`, name: "Aurelia Language Server (private-rpg)" },
      { type: "stderr", text: "RAW_WORKER_STDERR_DO_NOT_RETAIN C:\\Users\\fred\\private-rpg" },
    );

    await service.openReport();

    const document = recorded.openedDocuments.at(-1);
    expect(document?.languageId).toBe("json");
    expect(recorded.shownDocuments.at(-1)?.opts).toEqual({ preview: false });
    const report = JSON.parse(document?.getText() ?? "null") as any;
    expect(report).toMatchObject({
      schemaVersion: AURELIA_SUPPORT_REPORT_SCHEMA,
      reportId: "report-id",
      privacy: {
        automaticUpload: false,
        sourceFilesRead: false,
        configurationFilesRead: false,
        packageManifestsRead: false,
        persistedLogCaveat: expect.stringContaining("Their messages are not included"),
        reviewBeforeSharing: true,
      },
      worker: {
        transportMode: "worker",
        recentEvents: [
          {
            type: "error",
            error: { code: "ERR_WORKER_OUT_OF_MEMORY", messageKind: "worker-out-of-memory" },
          },
          { type: "stderr", characterCount: 57, lineCount: 1 },
        ],
      },
      resourceExplorer: {
        provider: { phase: "current", counts: { resources: 12 } },
      },
      collection: { complete: true, failures: [] },
    });
    expect(report.workspace.folders[0].workspaceId).toBe(report.client.sessions[0].workspaceId);
    const serialized = JSON.stringify(report);
    for (const secret of [
      "DO_NOT_COPY_THIS_SOURCE_TEXT",
      "private-rpg",
      "ui-pvp-local.html",
      "C:\\Users\\fred",
      "file:///C:/Users/fred",
      "private-secret-value",
      "RAW_WORKER_STDERR_DO_NOT_RETAIN",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("workspace:");
    expect(serialized).toContain("<log-line:");
  });

  test("uses a fresh identity domain for every report", async () => {
    const workspaceUri = "file:///private/workspace";
    const { vscode: stubVscode } = createVscodeApi({
      workspaceFolders: [{ name: "private", uri: workspaceUri }],
    });
    let salt = 0;
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "worker",
        randomSalt: () => new Uint8Array(32).fill(++salt),
        readLogTails: async () => ({ tails: [], failures: [] }),
      },
    );

    const first = await service.createReport() as any;
    const second = await service.createReport() as any;

    expect(first.workspace.folders[0].workspaceId).not.toBe(second.workspace.folders[0].workspaceId);
    expect(JSON.stringify(first)).not.toContain(workspaceUri);
    expect(JSON.stringify(second)).not.toContain(workspaceUri);
    expect(JSON.stringify(first)).not.toContain("salt");
  });

  test("returns a partial report when optional owners and persisted logs fail", async () => {
    const { vscode: stubVscode } = createVscodeApi();
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "ipc",
        randomSalt: () => new Uint8Array(32).fill(3),
        readLogTails: async () => { throw Object.assign(new Error("private failure"), { code: "EIO" }); },
      },
    );
    service.attachLanguageClient({ supportState: () => { throw new Error("dead server"); } } as never);
    service.registerResourceExplorerState(() => { throw new Error("disposed view"); });
    service.recordWorkerTransportEvent(
      { id: "dead", name: "dead" },
      { type: "exit", code: 1 },
    );

    const report = await service.createReport() as any;

    expect(report.client).toEqual({ status: "unavailable" });
    expect(report.resourceExplorer).toEqual({ status: "unavailable" });
    expect(report.persistedLogs).toEqual([]);
    expect(report.worker.recentEvents).toEqual([expect.objectContaining({ type: "exit", code: 1 })]);
    expect(report.collection.complete).toBe(false);
    expect(report.collection.failures).toEqual(expect.arrayContaining([
      { section: "client", reason: "Error" },
      { section: "resourceExplorer", reason: "Error" },
      { section: "persistedLogs", reason: "Error (EIO)" },
    ]));
    expect(JSON.stringify(report)).not.toContain("private failure");
    expect(JSON.stringify(report)).not.toContain("dead server");
    expect(JSON.stringify(report)).not.toContain("disposed view");
  });

  test("collects bounded server snapshots with the private per-report salt", async () => {
    const workspaceUri = "file:///private/server-workspace";
    const documentUri = `${workspaceUri}/src/app.html`;
    const { vscode: stubVscode } = createVscodeApi({
      workspaceFolders: [{ name: "private", uri: workspaceUri }],
      openDocuments: [{ uri: documentUri, languageId: "html", text: "PRIVATE SOURCE" }],
    });
    stubVscode.window.activeTextEditor = { document: stubVscode.workspace.textDocuments[0] };
    const requests: Array<{ method: string; params: unknown }> = [];
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "worker",
        randomSalt: () => new Uint8Array(32).fill(12),
        readLogTails: async () => ({ tails: [], failures: [] }),
      },
    );
    service.attachLanguageClient({
      sessions: [{
        workspace: { key: workspaceUri, uri: workspaceUri },
        incarnation: 3,
        client: {
          sendRequest: async (method: string, params: unknown) => {
            requests.push({ method, params });
            const identitySalt = Buffer.from(
              (params as { identitySalt: string }).identitySalt,
              "base64url",
            );
            return {
              schemaVersion: "aurelia-support-snapshot/1",
              analysisCache: {
                status: "available",
                compactOwnershipCount: requests.length === 1 ? 2 : "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE",
                runtimeTemplateFileCount: 42, // Not meaningful at the cache root.
                cachedApps: [
                  { projectId: "project:1", runtimeTemplateFileCount: requests.length === 1 ? 3 : "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE", typeScript: {
                    analyzerVersion: "6.1.0-dev.20260709", workspaceVersion: "5.9.3",
                    versionRelation: "different-version", packageJsonPath: "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE",
                  } },
                  { projectId: "project:2", runtimeTemplateFileCount: -1, typeScript: {
                    analyzerVersion: "6.0.3", workspaceVersion: "5.9.3-DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE",
                    versionRelation: "different-version",
                  } },
                ],
              },
              requests: {
                aggregateCount: 0,
                firstDiagnosticFailure: {
                  incidentId: "0ee15932-3502-4363-b5b1-87ed63080f58",
                  sequence: 1, documentId: null, occurredAt: "2026-11-21T12:00:00.000Z", stage: "analysis",
                  code: -32603, failureKind: "exception", errorType: "Error", systemCode: null,
                  serverBundleSha256: "a".repeat(64),
                  frames: [{ line: 12, column: 3, path: "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE" }],
                  stack: "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE",
                },
                firstRepeatedStaleDiagnostic: {
                  documentId: "document:0123456789abcdef0123", documentVersion: 5, requestEpoch: 3,
                  stage: "ownership", firstSequence: 2, repeatedSequence: 3, nextSuccessfulSequence: 4,
                  changedInputCount: 1, fileContentMismatch: true, path: "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE",
                },
                recentTerminals: [{
                  documentId: `document:${createHmac("sha256", identitySalt)
                    .update("document")
                    .update("\0")
                    .update(documentUri)
                    .digest("hex")
                    .slice(0, 20)}`,
                }],
              },
              privateSource: "DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE",
            };
          },
        },
      }],
      supportState: () => ({ status: "available", lifecycle: {}, sessionCount: 0, sessions: [] }),
      semanticSessionStateForUri: () => "active",
    } as never);

    const report = await service.createReport() as any;

    expect(requests).toEqual([{
      method: "aurelia/supportSnapshot",
      params: { identitySalt: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u) },
    }]);
    expect(report.servers).toMatchObject({
      status: "available",
      sessionCount: 1,
      omittedSessionCount: 0,
      snapshots: [{
        workspaceId: report.workspace.folders[0].workspaceId,
        incarnation: 3,
        status: "available",
        snapshot: { schemaVersion: "aurelia-support-snapshot/1" },
      }],
    });
    expect(report.servers.snapshots[0].snapshot.requests.recentTerminals[0].documentId)
      .toBe(report.workspace.activeDocument.documentId);
    expect(report.servers.snapshots[0].snapshot.analysisCache.compactOwnershipCount).toBe(2);
    expect(report.servers.snapshots[0].snapshot.analysisCache).not.toHaveProperty("runtimeTemplateFileCount");
    expect(report.servers.snapshots[0].snapshot.analysisCache.cachedApps).toEqual([
      { projectId: "project:1", runtimeTemplateFileCount: 3, typeScript: {
        analyzerVersion: "6.1.0-dev.20260709", workspaceVersion: "5.9.3", versionRelation: "different-version",
      } },
      { projectId: "project:2", typeScript: {
        analyzerVersion: "6.0.3", workspaceVersion: null, versionRelation: "different-version",
      } },
    ]);
    expect(report.servers.snapshots[0].snapshot.requests.firstDiagnosticFailure).toMatchObject({
      incidentId: "0ee15932-3502-4363-b5b1-87ed63080f58", stage: "analysis",
      serverBundleSha256: "a".repeat(64), frames: [{ line: 12, column: 3 }],
    });
    expect(report.servers.snapshots[0].snapshot.requests.firstRepeatedStaleDiagnostic).toEqual({
      documentId: "document:0123456789abcdef0123", documentVersion: 5, requestEpoch: 3,
      stage: "ownership", firstSequence: 2, repeatedSequence: 3, nextSuccessfulSequence: 4,
      changedInputCount: 1, fileContentMismatch: true,
    });
    const requestSalt = (requests[0]?.params as { identitySalt: string }).identitySalt;
    expect(JSON.stringify(report)).not.toContain(requestSalt);
    expect(JSON.stringify(report)).not.toContain(workspaceUri);
    expect(JSON.stringify(report)).not.toContain("DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE");
    const malformed = await service.createReport() as typeof report;
    expect(malformed.servers.snapshots[0].snapshot.analysisCache).not.toHaveProperty("compactOwnershipCount");
    expect(malformed.servers.snapshots[0].snapshot.analysisCache.cachedApps[0]).not.toHaveProperty("runtimeTemplateFileCount");
    expect(JSON.stringify(malformed)).not.toContain("DO_NOT_EMBED_SERVER_OVERRIDE_SOURCE");
  });

  test("keeps responsive server evidence when another server misses the deadline", async () => {
    const { vscode: stubVscode } = createVscodeApi();
    const never = new Promise<never>(() => undefined);
    let cancellationObserved = false;
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "worker",
        randomSalt: () => new Uint8Array(32).fill(13),
        readLogTails: async () => ({ tails: [], failures: [] }),
        serverSnapshotDeadlineMilliseconds: 5,
      },
    );
    service.attachLanguageClient({
      sessions: [
        {
          workspace: { key: "file:///responsive", uri: "file:///responsive" },
          incarnation: 1,
          client: { sendRequest: async () => ({ schemaVersion: "aurelia-support-snapshot/1" }) },
        },
        {
          workspace: { key: "file:///hung", uri: "file:///hung" },
          incarnation: 2,
          client: {
            sendRequest: async (_method: string, _params: unknown, token: {
              readonly onCancellationRequested: (listener: () => void) => unknown;
            }) => {
              token.onCancellationRequested(() => { cancellationObserved = true; });
              return await never;
            },
          },
        },
      ],
      supportState: () => ({ status: "available", lifecycle: {}, sessionCount: 0, sessions: [] }),
      semanticSessionStateForUri: () => "active",
    } as never);

    const report = await service.createReport() as any;

    expect(report.servers.snapshots).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "available" }),
      expect.objectContaining({ status: "unavailable", reason: "Error (SUPPORT_SNAPSHOT_TIMEOUT)" }),
    ]));
    expect(report.collection.complete).toBe(false);
    expect(report.collection.failures).toContainEqual({
      section: "servers[0]",
      reason: "Error (SUPPORT_SNAPSHOT_TIMEOUT)",
    });
    expect(cancellationObserved).toBe(true);
  });

  test("drops a server snapshot that would exceed the combined server payload budget", async () => {
    const { vscode: stubVscode } = createVscodeApi();
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "worker",
        randomSalt: () => new Uint8Array(32).fill(14),
        readLogTails: async () => ({ tails: [], failures: [] }),
      },
    );
    const event = {
      sequence: 1,
      feature: "hover",
      outcome: "failed",
      durationMilliseconds: 1,
      documentId: null,
      clientCancellationRequested: false,
      underlyingStale: false,
      staleFacts: null,
    };
    service.attachLanguageClient({
      sessions: [{
        workspace: { key: "file:///large", uri: "file:///large" },
        incarnation: 1,
        client: {
          sendRequest: async () => ({
            schemaVersion: "aurelia-support-snapshot/1",
            requests: { recentTerminals: Array.from({ length: 8_000 }, () => event) },
          }),
        },
      }],
      supportState: () => ({
        status: "available",
        lifecycle: { lifecycleGeneration: 1 },
        sessionCount: 0,
        sessions: [],
      }),
      semanticSessionStateForUri: () => "active",
    } as never);

    const report = await service.createReport() as any;

    expect(report.servers.snapshots).toEqual([
      expect.objectContaining({ status: "unavailable", reason: "SnapshotSizeLimitExceeded" }),
    ]);
    expect(report.servers.returnedSnapshotBytes).toBe(0);
    expect(report.collection.failures).toContainEqual({
      section: "servers[0]",
      reason: "SnapshotSizeLimitExceeded",
    });
    expect(Buffer.byteLength(JSON.stringify(report), "utf8")).toBeLessThan(1_024 * 1_024);
  });

  test("does not trust live support payloads from an explicit server override", async () => {
    vi.stubEnv("AURELIA_LS_SERVER_PATH", "C:\\private\\override-server.cjs");
    const { vscode: stubVscode } = createVscodeApi();
    const sendRequest = vi.fn(async () => ({ schemaVersion: "aurelia-support-snapshot/1" }));
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "worker",
        randomSalt: () => new Uint8Array(32).fill(15),
        readLogTails: async () => ({ tails: [], failures: [] }),
      },
    );
    service.attachLanguageClient({
      sessions: [{
        workspace: { key: "file:///override", uri: "file:///override" },
        incarnation: 1,
        client: { sendRequest },
      }],
      supportState: () => ({
        status: "available",
        lifecycle: { lifecycleGeneration: 1 },
        sessionCount: 0,
        sessions: [],
      }),
      semanticSessionStateForUri: () => "active",
    } as never);

    const report = await service.createReport() as any;

    expect(sendRequest).not.toHaveBeenCalled();
    expect(report.servers).toEqual({ status: "unavailable", reason: "ServerOverridePresent" });
    expect(report.collection.failures).toContainEqual({
      section: "servers",
      reason: "ServerOverridePresent",
    });
    expect(JSON.stringify(report)).not.toContain("override-server.cjs");
  });

  test("refuses a snapshot returned by a replaced session incarnation", async () => {
    const { vscode: stubVscode } = createVscodeApi();
    const workspace = { key: "file:///changing", uri: "file:///changing" };
    const languageClient: { sessions: any[]; supportState: () => any; semanticSessionStateForUri: () => string } = {
      sessions: [],
      supportState: () => ({
        status: "available",
        lifecycle: { lifecycleGeneration: languageClient.sessions[0]?.incarnation ?? 0 },
        sessionCount: languageClient.sessions.length,
        sessions: [],
      }),
      semanticSessionStateForUri: () => "active",
    };
    const client = {
      sendRequest: async () => {
        languageClient.sessions = [{ workspace, incarnation: 2, client }];
        return { schemaVersion: "aurelia-support-snapshot/1" };
      },
    };
    languageClient.sessions = [{ workspace, incarnation: 1, client }];
    const service = new SupportReportService(
      stubExtensionContext(stubVscode),
      stubVscode as unknown as VscodeApi,
      {
        transportMode: "worker",
        randomSalt: () => new Uint8Array(32).fill(16),
        readLogTails: async () => ({ tails: [], failures: [] }),
      },
    );
    service.attachLanguageClient(languageClient as never);

    const report = await service.createReport() as any;

    expect(report.servers.snapshots).toEqual([
      expect.objectContaining({
        incarnation: 1,
        status: "unavailable",
        reason: "Error (SUPPORT_SNAPSHOT_SESSION_CHANGED)",
      }),
    ]);
    expect(report.servers.clientStateChangedDuringCollection).toBe(true);
    expect(report.collection.failures).toContainEqual({
      section: "servers[0]",
      reason: "Error (SUPPORT_SNAPSHOT_SESSION_CHANGED)",
    });
  });
});

describe("persisted support log tails", () => {
  test("reads only bounded .log tails from the extension log directory", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "aurelia-support-report-"));
    temporaryDirectories.push(directory);
    const prefix = "discard-me\n".repeat(8_000);
    await writeFile(path.join(directory, "Aurelia LS (Client).log"), `${prefix}TAIL_MARKER\n`, "utf8");
    await writeFile(path.join(directory, "authored-source.ts"), "DO_NOT_READ", "utf8");
    const { vscode } = createVscodeApi();

    const result = await readPersistedSupportLogTails(vscode.Uri.file(directory) as never);

    expect(result.failures).toEqual([]);
    expect(result.tails).toHaveLength(1);
    expect(result.tails[0]).toMatchObject({ truncated: true, returnedBytes: 64 * 1_024 });
    expect(result.tails[0]?.text).toContain("TAIL_MARKER");
    expect(JSON.stringify(result)).not.toContain("DO_NOT_READ");
  });

  test("pseudonymizes path-shaped and source-shaped log values deterministically", () => {
    const identities = new SupportReportIdentities(new Uint8Array(32).fill(9));
    const input = [
      "request failed for C:\\Users\\Fred Smith\\My Game\\src\\shop.html after SECRET42",
      "failure at 'C:\\Users\\Fred Smith\\My Game\\generated output'",
      "file:///C:/private/game/src/shop.ts",
      "shop.html",
      "unquoted C:\\Users\\Fred Doe\\secret-project",
      "unc \\\\private-server\\Fred Doe\\secret-project",
      "unix /Users/Fred Doe/secret-project",
      ...["'", '"', "`"].map(quote =>
        ("ENOENT: open " + quote + "/Users/Fred Doe/secret-project/" + "directory/".repeat(63) + "shop.html" + quote).slice(0, 512)),
    ].join("\n");
    const first = JSON.stringify(sanitizePersistedLogText(input, identities));
    const second = JSON.stringify(sanitizePersistedLogText(input, identities));

    expect(first).toBe(second);
    expect(first).not.toContain("private");
    expect(first).not.toContain("shop");
    expect(first).not.toContain("Fred Smith");
    expect(first).not.toContain("My Game");
    expect(first).not.toContain("Fred Doe");
    expect(first).not.toContain("secret-project");
    expect(first).not.toContain("private-server");
    expect(first).not.toContain("SECRET42");
    expect(first).toContain("<log-line:");
    expect(first).not.toContain("unquoted");
    const next = new SupportReportIdentities(new Uint8Array(32).fill(10));
    expect(JSON.stringify(sanitizePersistedLogText(input, next))).not.toEqual(first);
  });
});
