import Module, { createRequire } from "node:module";
import path from "node:path";
import { CancellationTokenSource, Emitter } from "vscode-jsonrpc/node";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DocumentSelector, HoverProvider, Position, Range, TextDocument, TextDocumentChangeEvent } from "vscode";
import type { ClientContext } from "../out/core/context.js";
import { createVscodeApi, stubExtensionContext } from "./helpers/vscode-stub.js";

// The VS Code stub, plus the SDK's runtime classes and visible editor.
const { vscode, recorded } = createVscodeApi({
  configuration: { activationMode: "on" },
  workspaceFolders: [{ uri: "file:///app", name: "app" }],
  openDocuments: [{ uri: "file:///app/app.ts", languageId: "typescript", text: "count(); sentinel();" }],
});
const document = Object.assign(vscode.workspace.textDocuments[0], { version: 1, isClosed: false });
const publish = vi.fn();
const listen = () => new vscode.Disposable();
const registerHoverProvider = vi.fn((_selector: DocumentSelector, _provider: HoverProvider) => listen());
const changes = new Emitter<TextDocumentChangeEvent>();
Object.assign(vscode.workspace, {
  notebookDocuments: [], getWorkspaceFolder: () => vscode.workspace.workspaceFolders[0],
  onDidChangeTextDocument: changes.event,
});
Object.assign(vscode.languages, {
  registerDefinitionProvider: listen, registerCompletionItemProvider: listen, registerReferenceProvider: listen,
  registerDocumentHighlightProvider: listen, registerInlayHintsProvider: listen,
  registerDocumentSemanticTokensProvider: listen, registerFoldingRangeProvider: listen,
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
  CodeAction: class {}, CallHierarchyItem: class {}, CodeLens: class {},
  Diagnostic: class { constructor(readonly range: unknown, readonly message: string) {} },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  CompletionItem: class { constructor(readonly label: string) {} },
  CompletionTriggerKind: { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 },
  Location: class { constructor(readonly uri: unknown, readonly range: unknown) {} },
  DocumentHighlight: class { constructor(readonly range: unknown) {} },
  InlayHint: class { constructor(readonly position: unknown, readonly label: string) {} },
  SemanticTokens: class { constructor(readonly data: Uint32Array) {} },
  FoldingRange: class { constructor(readonly start: number, readonly end: number) {} },
  SymbolInformation: class {}, DocumentLink: class {}, TypeHierarchyItem: class {},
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

function templateDocument(file: string, text: string) {
  return {
    uri: vscode.Uri.parse(`file:///app/${file}`), languageId: "html", version: 1, isClosed: false, isDirty: false,
    text, getText(this: { text: string }) { return this.text; },
  };
}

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
  const template = templateDocument("app.html", "<time-slot></time-slot>");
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

// The Worker takes a snapshot of the owner, holds its successful reply, and
// acknowledges the SDK's incremental edit. We check the *provider* return,
// not just whether a stale packet crossed the transport.
test.each([
  "hover", "definition", "references", "completion", "highlights", "inlay hints",
  "hover during conversion", "hover after a second edit", "hover after cancellation", "hover after reopen",
] as const)("the registered SDK provider rejects obsolete %s", async kind => {
  const { client } = ctx.languageClient.sessions[0];
  await client.sendNotification("test/finish", "healthy");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce(), 10_000);
  let target = templateDocument("summary.html", '<p>${count}</p>\n<counter-input amount.bind="count"></counter-input>');
  const counter = (mode: string) => `class CounterInput { @bindable({ mode: BindingMode.${mode} }) amount = 0; }`;
  const owner = {
    ...target, uri: vscode.Uri.parse("file:///app/summary.ts"), languageId: "typescript",
    text: "export class Summary { count: number = 2; } " + counter("twoWay"),
  };
  recorded.fireDocumentOpened(owner);
  recorded.fireDocumentOpened(target);
  const position = new vscode.Position(0, 7) as Position;
  const seen: number[] = [];
  const applied: number[] = [];
  const receipt = client.onNotification("test/receipt", (version: number) => { applied.push(version); });
  function editOwner() {
    const length = owner.text.length;
    owner.text = kind === "highlights"
      ? "export class Summary { total: number = 2; } " + counter("twoWay")
      : owner.version === 1
        ? "export class Summary { active = true; count: string = '2'; } " + counter("toView")
        : "export class Summary { count: boolean = true; } " + counter("toView");
    owner.version++;
    owner.isDirty = true;
    changes.fire({
      reason: undefined, document: owner as unknown as TextDocument,
      contentChanges: [{
        range: new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, length)) as Range,
        rangeOffset: 0, rangeLength: length, text: owner.text,
      }],
    });
  }
  let race = false;
  const token = new CancellationTokenSource();
  const hold = client.onRequest("test/ownerRead", async (version: number) => {
    seen.push(version);
    if (!race || kind === "hover during conversion") return;
    if (seen.length !== 2 && !(kind === "hover after a second edit" && seen.length === 3)) return;
    if (kind === "hover after reopen") {
      target.isClosed = true;
      recorded.fireDocumentClosed(target);
      target = { ...target, isClosed: false };
      recorded.fireDocumentOpened(target);
    } else if (kind === "hover after cancellation") {
      token.cancel();
    } else {
      editOwner();
      await vi.waitFor(() => expect(applied.at(-1)).toBe(owner.version), 10_000);
    }
  });
  const converter = client.protocol2CodeConverter;
  const convert = converter.asHover;
  const conversion = kind !== "hover during conversion" ? null : vi.spyOn(converter, "asHover").mockImplementation(value => {
    if (race && owner.version === 1) editOwner();
    return convert(value);
  });
  function invoke() {
    const doc = target as unknown as TextDocument;
    switch (kind) {
      case "definition":
        return client.getFeature("textDocument/definition").getProvider(doc)!.provideDefinition(doc, position, token.token);
      case "references":
        return client.getFeature("textDocument/references").getProvider(doc)!.provideReferences(doc, position, { includeDeclaration: true }, token.token);
      case "completion":
        return client.getFeature("textDocument/completion").getProvider(doc)!.provideCompletionItems(doc, position, token.token,
          { triggerKind: 0, triggerCharacter: undefined });
      case "highlights":
        return client.getFeature("textDocument/documentHighlight").getProvider(doc)!.provideDocumentHighlights(doc, position, token.token);
      case "inlay hints":
        return client.getFeature("textDocument/inlayHint").getProvider(doc)!.provider.provideInlayHints(doc,
          new vscode.Range(new vscode.Position(0, 0), new vscode.Position(1, 50)) as Range, token.token);
      default:
        return client.getFeature("textDocument/hover").getProvider(doc)!.provideHover(doc, position, token.token);
    }
  }
  function check(result: unknown, type: string) {
    const start = owner.text.indexOf("count");
    const cursor = { start: { line: 0, character: 5 }, end: { line: 0, character: 10 } };
    const second = { start: { line: 1, character: 28 }, end: { line: 1, character: 33 } };
    const field = { start: { line: 0, character: start }, end: { line: 0, character: start + 5 } };
    switch (kind) {
      case "definition":
        expect(result).toMatchObject([{ targetUri: { path: owner.uri.path }, targetSelectionRange: field, targetRange: field }]);
        break;
      case "references":
        expect(result).toMatchObject([{ uri: { path: owner.uri.path }, range: field }]);
        break;
      case "completion":
        expect(result).toMatchObject([{ label: "count", detail: type }]);
        break;
      case "highlights":
        if (type === "number") expect(result).toMatchObject([{ range: cursor }, { range: second }]);
        else expect(result ?? null).toBeNull();
        break;
      case "inlay hints":
        expect(result).toMatchObject([{ position: { line: 1, character: 26 }, label: type === "number" ? ": twoWay" : ": toView" }]);
        break;
      default:
        expect(result).toMatchObject({ contents: [{ value: "count: " + type }], range: cursor });
    }
  }
  try {
    check(await invoke(), "number");
    expect(seen).toEqual([1]);
    race = true;
    const result = await invoke();
    race = false;
    expect(target.version).toBe(1);
    if (kind === "hover" || kind === "hover during conversion") check(result, "string");
    else expect(result ?? null).toBeNull();
    const retry = kind === "hover" || kind === "hover during conversion" || kind === "hover after a second edit";
    const reads = retry ? [1, 1, 2] : [1, 1];
    expect(seen).toEqual(reads);
    if (kind !== "hover after cancellation") {
      check(await invoke(), owner.version === 1 ? "number" : owner.version === 2 ? "string" : "boolean");
      expect(seen).toEqual([...reads, owner.version]);
    }
    expect(applied).toEqual(owner.version === 1 ? [] : owner.version === 2 ? [2] : [2, 3]);
  } finally {
    hold.dispose();
    receipt.dispose();
    conversion?.mockRestore();
    token.dispose();
    recorded.fireDocumentClosed(target);
    recorded.fireDocumentClosed(owner);
  }
});

// A successful wire reply isn't the last suspension point. Change the editor
// input after the SDK has converted a real result, before the provider returns it.
test.each([
  ["tokens", "owner edit"], ["tokens", "dirty reopen"], ["tokens", "cancel"],
  ["folding", "owner edit"], ["folding", "dirty reopen"], ["folding", "cancel"],
] as const)("the registered SDK %s provider checks delivery after conversion: %s", async (kind, race) => {
  const { client } = ctx.languageClient.sessions[0];
  await client.sendNotification("test/finish", "healthy");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce(), 10_000);
  let target = templateDocument("summary.html", "<section>\n  ${count}\n</section>");
  const owner = {
    ...target, uri: vscode.Uri.parse("file:///app/summary.ts"), languageId: "typescript",
    text: "export class Summary { count = 2; }",
  };
  recorded.fireDocumentOpened(owner);
  recorded.fireDocumentOpened(target);
  const token = new CancellationTokenSource();
  const applied: number[] = [];
  const receipt = client.onNotification("test/receipt", (version: number) => { applied.push(version); });
  const converter = client.protocol2CodeConverter;
  const asTokens = converter.asSemanticTokens;
  const asRanges = converter.asFoldingRanges;
  const conversion = kind === "tokens"
    ? vi.spyOn(converter, "asSemanticTokens")
    : vi.spyOn(converter, "asFoldingRanges");
  function invoke() {
    const doc = target as unknown as TextDocument;
    return kind === "tokens"
      ? client.getFeature("textDocument/semanticTokens").getProvider(doc)!.full!.provideDocumentSemanticTokens(doc, token.token)
      : client.getFeature("textDocument/foldingRange").getProvider(doc)!.provider.provideFoldingRanges(doc, {}, token.token);
  }
  function check(result: unknown, start: number, modifiers: number) {
    if (kind === "tokens") expect(result).toMatchObject({ data: new Uint32Array([start + 1, 4, 5, 0, modifiers]) });
    else expect(result).toEqual([{ start, end: start + 2 }]);
  }
  let crossed: unknown;
  async function cross<T>(converted: Promise<T>) {
    const result = await converted;
    if (race === "cancel") token.cancel();
    else if (race === "dirty reopen") {
      target.isClosed = true;
      recorded.fireDocumentClosed(target);
      target = { ...target, text: "\n" + target.text, isClosed: false, isDirty: true };
      recorded.fireDocumentOpened(target);
    } else {
      const offset = owner.text.indexOf("count");
      const at = new vscode.Position(0, offset);
      owner.text = owner.text.replace("count", "readonly count");
      owner.version++;
      owner.isDirty = true;
      changes.fire({
        reason: undefined, document: owner as unknown as TextDocument,
        contentChanges: [{ range: new vscode.Range(at, at) as Range, rangeOffset: offset, rangeLength: 0, text: "readonly " }],
      });
      await vi.waitFor(() => expect(applied).toEqual([2]), 10_000);
    }
    crossed = result;
    return result;
  }
  try {
    check(await invoke(), 0, 0);
    if (kind === "tokens") vi.mocked(converter.asSemanticTokens).mockImplementationOnce((...args) => cross(asTokens(...args)));
    else vi.mocked(converter.asFoldingRanges).mockImplementationOnce((...args) => cross(asRanges(...args)));
    if (kind === "tokens" && race !== "cancel") await expect(invoke()).rejects.toBeInstanceOf(host.CancellationError);
    else expect(await invoke() ?? null).toBeNull();
    check(crossed, 0, 0);
    expect(conversion).toHaveBeenCalledTimes(2);
    expect(target.version).toBe(1);
    if (race !== "cancel") check(await invoke(), race === "dirty reopen" ? 1 : 0, race === "owner edit" ? 1 : 0);
  } finally {
    receipt.dispose();
    conversion.mockRestore();
    token.dispose();
    recorded.fireDocumentClosed(target);
    recorded.fireDocumentClosed(owner);
  }
});

function sessionWatcher() {
  const watcher = recorded.fileWatchers.find(item => !item.disposed && item.globPattern instanceof vscode.RelativePattern);
  if (!watcher) throw new Error("Missing session watcher");
  return watcher;
}

test.each([
  { scenario: "owner changed", writes: ["string"], impact: [true], answer: "string", latest: "string" },
  { scenario: "changed again on retry", writes: ["string", "boolean"], impact: [true, true], answer: null, latest: "boolean" },
  { scenario: "identical on retry", writes: ["string", "string"], impact: [true, false], answer: "string", latest: "string" },
  { scenario: "repeated identical writes", writes: ["number"], impact: [false], answer: "number", latest: "number" },
  { scenario: "unrelated app", writes: ["string"], impact: [false], answer: "number", latest: "number" },
  { scenario: "missing impact", writes: ["string"], impact: [true], answer: null, latest: "string" },
])("the SDK hover provider waits for a closed-file batch: $scenario", async ({ scenario, writes, impact, answer, latest }) => {
  const { client } = ctx.languageClient.sessions[0];
  await client.sendNotification("test/finish", "healthy");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce(), 10_000);
  const target = templateDocument("closed.html", "<p>${count}</p>");
  const uri = scenario === "unrelated app" ? "file:///app/other/entry.ts" : "file:///app/summary.ts";
  const watched = vscode.Uri.parse(uri);
  const watcher = sessionWatcher();
  recorded.fireDocumentOpened(target);
  const token = new CancellationTokenSource();
  const doc = target as unknown as TextDocument;
  const provider = client.getFeature("textDocument/hover").getProvider(doc)!;
  const hover = () => provider.provideHover(doc, new vscode.Position(0, 7) as Position, token.token);
  const seen: string[] = [];
  const batches: Array<{ marker: { id: number } }> = [];
  const repeats = scenario === "repeated identical writes" ? 3 : 1;
  const loseReceipt = scenario === "missing impact";
  const events = client.onNotification("test/watchBatch", (batch: typeof batches[number]) => { batches.push(batch); });
  let race = false;
  const barrier = client.onRequest("test/watchRead", (value: string) => {
    seen.push(value);
    const update = writes[seen.length - 2];
    if (!race || !update) return null;
    for (let i = 0; i < repeats; i++) watcher.fireChange(watched);
    return { value: update, loseReceipt };
  });
  const expected = (type: string) => ({
    contents: [{ value: "count: " + type }],
    range: { start: { line: 0, character: 5 }, end: { line: 0, character: 10 } },
  });
  try {
    expect(await hover()).toMatchObject(expected("number"));
    expect(seen).toEqual(["number"]);
    race = true;
    const response = await hover();
    race = false;
    if (answer === null) expect(response ?? null).toBeNull();
    else expect(response).toMatchObject(expected(answer));
    const retry = impact[0] && !loseReceipt;
    const reads = retry ? ["number", "number", "string"] : ["number", "number"];
    expect(seen).toEqual(reads);
    expect(batches).toEqual(impact.map(changed => ({
      marker: { schema: "aurelia-watch-impact/1", id: expect.any(Number) },
      changed, changes: Array.from({ length: repeats }, () => ({ uri, type: 2 })),
    })));
    const ids = batches.map(batch => batch.marker.id);
    expect(ids.every(id => Number.isSafeInteger(id) && id > 0)).toBe(true);
    expect(new Set(ids).size).toBe(writes.length);
    expect(await hover()).toMatchObject(expected(latest));
    expect(seen).toEqual([...reads, latest]);
  } finally {
    token.dispose();
    barrier.dispose();
    events.dispose();
    recorded.fireDocumentClosed(target);
  }
});

test("the SDK can dispatch a hover without waiting for unrelated writes to stop", async () => {
  const { client } = ctx.languageClient.sessions[0];
  await client.sendNotification("test/finish", "healthy");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce(), 10_000);
  const target = templateDocument("app.html", "<time-slot></time-slot>");
  recorded.fireDocumentOpened(target);
  const token = new CancellationTokenSource();
  const doc = target as unknown as TextDocument;
  const provider = client.getFeature("textDocument/hover").getProvider(doc)!;
  const watcher = sessionWatcher();
  const file = vscode.Uri.parse("file:///app/dist/generated.js");
  // Keep the stream faster than the SDK's trailing 250 ms debounce.
  // The result is asserted, not a latency or a particular batch size.
  const timer = setInterval(() => watcher.fireChange(file), 75);
  const script = client.onRequest("test/hoverResult", () => {
    clearInterval(timer);
    return "fresh";
  });
  try {
    watcher.fireChange(file);
    const result = await provider.provideHover(doc, new vscode.Position(0, 4) as Position, token.token);
    expect(result).toMatchObject({
      contents: [{ value: "`<time-slot>`\n\nAurelia custom element. Implementation: TimeSlot." }],
      range: { start: { line: 0, character: 1 }, end: { line: 0, character: 10 } },
    });
  } finally {
    clearInterval(timer);
    token.dispose();
    script.dispose();
    recorded.fireDocumentClosed(target);
  }
});

test.each([
  "repeated write", "real change", "dirty sibling", "missing impact", "SDK cancellation",
] as const)("the SDK settles passive Problems with %s", async scenario => {
  const { client } = ctx.languageClient.sessions[0];
  const watcher = sessionWatcher();
  const owner = vscode.Uri.parse("file:///app/summary.ts");
  const dirty = {
    ...templateDocument("draft.ts", "export const draft = true;"), languageId: "typescript", isDirty: true,
  };
  const saveOwner = async (version: string) => {
    await client.sendNotification("test/save", version);
    watcher.fireChange(owner);
  };
  const delivered = () => publish.mock.calls.map(([uri, items]) => ({
    uri: uri.toString(),
    rows: items.map(({ message, range }) => [
      message, range.start.line, range.start.character, range.end.line, range.end.character,
    ]),
  }));
  const baseline = { uri: document.uri.toString(), rows: [["count", 0, 0, 0, 5], ["sentinel", 0, 9, 0, 17]] };
  const repaired = { uri: baseline.uri, rows: [baseline.rows[1]] };
  const pulls: unknown[] = [];
  let crossing = true;
  const barrier = client.onRequest("test/diagnosticRead", (request: unknown) => {
    pulls.push(request);
    if (!crossing) return null;
    // Keep an identical writer active on any rescheduled pulls, but bound
    // the counterexample if the SDK gets caught in a cancellation loop.
    crossing = scenario === "repeated write" && pulls.length < 4;
    if (scenario === "dirty sibling") recorded.fireDocumentOpened(dirty);
    watcher.fireChange(owner);
    return {
      value: scenario === "real change" ? "superseded" : "repair",
      loseReceipt: scenario === "missing impact",
      cancel: scenario === "SDK cancellation",
    };
  });
  try {
    await client.sendNotification("test/finish", "problems");
    await vi.waitFor(() => expect(delivered()).toEqual([baseline]), 10_000);
    await saveOwner("repair");
    await vi.waitFor(() => expect(publish.mock.calls.length).toBeGreaterThan(1), 10_000);
    crossing = false;
    const changed = scenario === "real change";
    const latest = changed ? "superseded" : "repair";
    // The full result from a withdrawn pull must never become the SDK's
    // previous result. No intermediate empty collection may erase the sentinel.
    const expected = [{ snapshot: "repair", previousResultId: "missing" }];
    if (scenario !== "repeated write") expected.push({ snapshot: latest, previousResultId: "missing" });
    expect(pulls).toEqual(expected);
    expect(delivered()).toEqual([baseline, changed ? baseline : repaired]);
    await saveOwner("restore");
    await vi.waitFor(() => expect(delivered()).toEqual([baseline, changed ? baseline : repaired, baseline]), 10_000);
    expect(pulls).toEqual([...expected, { snapshot: "restore", previousResultId: latest }]);
    expect(document.version).toBe(1);
  } finally {
    barrier.dispose();
    if (scenario === "dirty sibling") recorded.fireDocumentClosed(dirty);
  }
});
