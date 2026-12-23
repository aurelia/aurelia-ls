import Module, { createRequire } from "node:module";
import path from "node:path";
import { CancellationTokenSource, Emitter } from "vscode-jsonrpc/node";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DocumentSelector, HoverProvider, Position, TextDocument } from "vscode";
import type { ClientContext } from "../out/core/context.js";
import { createVscodeApi, stubExtensionContext } from "./helpers/vscode-stub.js";

// The VS Code stub, plus the SDK's runtime classes and visible editor.
const { vscode, recorded } = createVscodeApi({
  configuration: { activationMode: "on" },
  workspaceFolders: [{ uri: "file:///app", name: "app" }],
  openDocuments: [{ uri: "file:///app/app.ts", languageId: "typescript", text: "" }],
});
const document = Object.assign(vscode.workspace.textDocuments[0], { version: 1, isClosed: false });
const publish = vi.fn();
const listen = () => new vscode.Disposable();
const registerHoverProvider = vi.fn((_selector: DocumentSelector, _provider: HoverProvider) => listen());
Object.assign(vscode.workspace, { notebookDocuments: [], getWorkspaceFolder: () => vscode.workspace.workspaceFolders[0] });
Object.assign(vscode.languages, {
  registerRenameProvider: listen, registerHoverProvider, match: () => 10, getDiagnostics: () => [],
  createDiagnosticCollection: () => ({ set: publish, clear() {}, delete() {}, dispose() {} }),
});
const channel = vscode.window.createOutputChannel;
Object.assign(vscode.window, {
  tabGroups: { all: [], onDidChangeTabs: listen },
  onDidChangeVisibleTextEditors: listen, visibleTextEditors: [{ document }],
  createOutputChannel: (name: string) => ({ ...channel(name), logLevel: 3, onDidChangeLogLevel: listen }),
});
const host = {
  ...vscode, version: "1.110.0", env: { appName: "test", language: "en" }, extensions: undefined,
  Uri: Object.assign(class {}, vscode.Uri), EventEmitter: Emitter, CancellationTokenSource,
  LogLevel: { Info: 3, Trace: 1 }, CancellationError: class extends Error {}, CodeActionKind: {},
  MarkdownString: class { constructor(readonly value: string) {} },
  Hover: class {
    readonly contents: unknown[];
    constructor(content: unknown, readonly range: unknown) { this.contents = [content]; }
  },
  Range: class extends vscode.Range {
    constructor(line: number, character: number, endLine: number, endCharacter: number) {
      super(new vscode.Position(line, character), new vscode.Position(endLine, endCharacter));
    }
  },
  CodeAction: class {}, Diagnostic: class {}, CallHierarchyItem: class {}, CodeLens: class {},
  CompletionItem: class {}, SymbolInformation: class {}, InlayHint: class {}, DocumentLink: class {}, TypeHierarchyItem: class {},
};
vi.mock("vscode", () => host);
vi.mock("vscode-languageclient/node", () => {
  // Vitest mocks ESM imports, not the SDK's synchronous require("vscode").
  const modules = Module as typeof Module & { _load: (id: string, ...args: unknown[]) => unknown };
  const load = modules._load;
  modules._load = (id, ...args) => id === "vscode" ? host : load.call(modules, id, ...args);
  try {
    return createRequire(import.meta.url)("vscode-languageclient/node");
  } finally {
    modules._load = load;
  }
});
// Capture the real activation's services without product commands or UI providers.
let ctx: ClientContext;
vi.mock("../out/features/index.js", () => ({
  DefaultFeatures: [{ id: "capture", activate(context: ClientContext) { ctx = context; } }],
}));
const extension = await import("../out/extension.js");
const context = stubExtensionContext(vscode);

beforeEach(async () => {
  vi.stubEnv("AURELIA_LS_SERVER_PATH", path.resolve(import.meta.dirname, "fixtures/diagnostic-lifecycle-worker.mjs"));
  vi.stubEnv("AURELIA_LS_FORCE_IPC_TRANSPORT", undefined);
  await extension.activate({ ...context, logUri: context.logUri.with({ scheme: "test" }) });
  await vi.waitFor(() => expect(ctx.languageClient.sessions, recorded.outputLogs.join("\n")).toHaveLength(1), 10_000);
  // The actual SDK should have initiated a pull for the visible document during startup.
  expect(await ctx.languageClient.sessions[0].client.sendRequest("test/entered")).toBe(document.uri.toString());
});

afterEach(async () => {
  await extension.deactivate();
  for (const subscription of context.subscriptions.splice(0)) subscription.dispose();
  recorded.outputLogs.length = 0;
  recorded.errorMessages.length = 0;
  publish.mockClear();
  registerHoverProvider.mockClear();
  vi.unstubAllEnvs();
});

async function stopAndReport() {
  // Keep support alive through the exit event, which may follow SDK stop.
  await ctx.languageClient.stop();
  const { report, events } = await vi.waitFor(async () => {
    const report = await ctx.supportReport!.createReport();
    const worker = report.worker as { recentEvents: { type: string; workerInstance: number }[] };
    const events = worker.recentEvents.filter(event => event.type !== "stdout" && event.type !== "stderr");
    expect(events.at(-1)).toMatchObject({ type: "exit" });
    return { report, events };
  }, 10_000);
  expect(report.firstWorkspaceStartupFailure).toBeNull();
  return { events, failure: report.firstDiagnosticFailure, log: recorded.outputLogs.join("\n") };
}

test.each(["healthy", "pending", "blocked"])("requested Worker stop with a %s startup pull", async mode => {
  const { client } = ctx.languageClient.sessions[0];
  if (mode === "healthy") {
    await client.sendNotification("test/finish", mode);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(document.uri, []), 10_000);
  } else if (mode === "blocked") {
    const blocked = new Promise<void>(resolve => { client.onNotification("test/blocked", resolve); });
    await client.sendNotification("test/finish", mode);
    await blocked;
  }
  const { events, failure, log } = await stopAndReport();
  expect(failure).toBeNull();
  expect(log).not.toMatch(/Diagnostic pull failed|Worker transport exited abnormally|\[client\] failed to stop/);
  expect(recorded.errorMessages).toEqual([]);
  expect(publish).toHaveBeenCalledTimes(mode === "healthy" ? 1 : 0);
  const workerInstance = events[0].workerInstance;
  expect(workerInstance).toBeGreaterThan(0);
  expect(events).toMatchObject([
    { type: "online", workerInstance, retiring: false },
    ...(mode === "blocked" ? [{ type: "force-terminate", workerInstance, retiring: true }] : []),
    { type: "exit", workerInstance, retiring: true, code: mode === "blocked" ? 1 : 0 },
  ]);
  expect(recorded.outputLogs.filter(line => line.includes("exceeded its shutdown grace")))
    .toHaveLength(mode === "blocked" ? 1 : 0);
});

test("keeps a diagnostic exception the Worker reports during a requested stop", async () => {
  await ctx.languageClient.sessions[0].client.sendNotification("test/finish", "failure");
  const { events, failure, log } = await stopAndReport();
  expect(log).toContain("Diagnostic pull failed");
  expect(failure).toMatchObject({ code: -32803, connectionClosed: false, serverIncident: { stage: "analysis" } });
  expect(events).toMatchObject([{ type: "online" }, { type: "exit", code: 0 }]);
  expect(publish).not.toHaveBeenCalled();
});

test("a requested stop alone cannot explain a nonzero exit before the backstop", async () => {
  await ctx.languageClient.sessions[0].client.sendNotification("test/finish", "exit-on-shutdown");
  const { events, log } = await stopAndReport();
  expect(log).toContain("Worker transport exited abnormally");
  expect(events).toMatchObject([{ type: "online" }, { type: "exit", code: 1, retiring: true }]);
});

test("keeps an unexpected disconnect and distinguishes the Worker that recovers", async () => {
  const { languageClient } = ctx;
  const { client, incarnation } = languageClient.sessions[0];
  await client.sendNotification("test/finish", "crash");
  await vi.waitFor(() => expect(languageClient.sessions[0]?.incarnation).toBeGreaterThan(incarnation), 10_000);
  const replacement = languageClient.sessions[0];
  expect(await replacement.client.sendRequest("test/entered")).toBe(document.uri.toString());
  expect(publish).not.toHaveBeenCalled();
  await replacement.client.sendNotification("test/finish", "healthy");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce(), 10_000);
  const { events, failure, log } = await stopAndReport();
  expect(log).toContain("Worker transport exited abnormally");
  expect(failure).toMatchObject({
    connectionClosed: true, code: -32097, serverIncident: null,
    nextSuccessfulPull: { kind: "full", incarnation: replacement.incarnation, documentVersion: 1 },
  });
  const first = events[0].workerInstance;
  const second = events[3].workerInstance;
  expect(second).toBeGreaterThan(first);
  expect(events).toMatchObject([
    { type: "online", workerInstance: first, retiring: false },
    { type: "error", workerInstance: first, retiring: false },
    { type: "exit", workerInstance: first, retiring: false, code: 1 },
    { type: "online", workerInstance: second, retiring: false },
    { type: "exit", workerInstance: second, retiring: true, code: 0 },
  ]);
});

test.each([
  ["fresh first read", ["fresh"]],
  ["one stale read", ["stale", "fresh"]],
  ["two stale reads", ["stale", "stale"]],
  ["no hover", ["empty"]],
  ["server error", ["failed"]],
  ["server error on retry", ["stale", "failed"]],
  ["cancel before reply", ["stale"]],
  ["edit before reply", ["stale"]],
  ["reopen at the same URI and version", ["stale"]],
  ["edit during retry", ["stale", "fresh"]],
] as const)("the registered SDK hover provider handles %s", async (scenario, replies) => {
  const { client } = ctx.languageClient.sessions[0];
  await client.sendNotification("test/finish", "healthy");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce(), 10_000);
  const template = {
    uri: vscode.Uri.parse("file:///app/app.html"), languageId: "html", version: 1, isClosed: false, isDirty: false,
    text: "<time-slot></time-slot>", getText(this: { text: string }) { return this.text; },
  };
  let open = template;
  recorded.fireDocumentOpened(open);
  const token = new CancellationTokenSource();
  const requests: unknown[] = [];
  const script = client.onRequest("test/hoverResult", params => {
    requests.push(params);
    if (scenario === "cancel before reply") token.cancel();
    if (scenario === "edit before reply" || (scenario === "edit during retry" && requests.length === 2)) {
      template.text = "<div></div>";
      template.version++;
    }
    if (scenario === "reopen at the same URI and version") {
      recorded.fireDocumentClosed(open);
      open = { ...template, text: "<div></div>" };
      recorded.fireDocumentOpened(open);
    }
    // Terminate an erroneous retry instead of letting it loop in the test.
    return replies[requests.length - 1] ?? "failed";
  });
  try {
    const doc = template as unknown as TextDocument;
    const provider = client.getFeature("textDocument/hover").getProvider(doc);
    if (!provider) throw new Error("SDK did not register a hover provider for the template.");
    expect(registerHoverProvider).toHaveBeenCalledOnce();
    const [selector, registered] = registerHoverProvider.mock.calls[0];
    expect(selector).toContainEqual(expect.objectContaining({ language: "html", scheme: "file" }));
    expect(registered).toBe(provider);
    // One native invocation, irrespective of how many requests the Worker receives.
    const position = new vscode.Position(0, 4) as Position;
    const result = provider.provideHover(doc, position, token.token);
    if (replies.at(-1) === "failed") {
      await expect(result).rejects.toMatchObject({ code: -32803, message: "Hover failed", data: { source: "fixture" } });
    } else if (scenario === "fresh first read" || scenario === "one stale read") {
      expect(await result).toMatchObject({
        contents: [{ value: "`<time-slot>`\n\nAurelia custom element. Implementation: TimeSlot." }],
        range: { start: { line: 0, character: 1 }, end: { line: 0, character: 10 } },
      });
    } else {
      expect(await result ?? null).toBeNull();
    }
    expect(requests).toEqual(replies.map(() => ({
      textDocument: { uri: "file:///app/app.html" }, position: { line: 0, character: 4 },
    })));
  } finally {
    script.dispose();
    token.dispose();
    recorded.fireDocumentClosed(open);
  }
});
