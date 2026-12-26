import { setImmediate as nextTurn } from "node:timers/promises";
import { parentPort } from "node:worker_threads";
import { LSPErrorCodes, ResponseError, TextDocumentSyncKind } from "vscode-languageserver-protocol/node";
import { createLanguageServerConnection } from "../../../language-server/out/transport.js";
import { diagnosticRequestFailure } from "../../../language-server/out/diagnostic-failure.js";

if (!parentPort) throw new Error("The diagnostic fixture must run in a Worker");
const connection = createLanguageServerConnection(parentPort);
const entered = Promise.withResolvers();
const outcome = Promise.withResolvers();
const stopping = Promise.withResolvers();
connection.onInitialize(params => ({
  capabilities: {
    diagnosticProvider: { identifier: "aurelia", interFileDependencies: true, workspaceDiagnostics: false },
    hoverProvider: true,
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: {}, definitionProvider: true, referencesProvider: true,
    documentHighlightProvider: true, inlayHintProvider: true,
    semanticTokensProvider: { legend: { tokenTypes: ["property"], tokenModifiers: ["readonly"] }, full: true },
    foldingRangeProvider: true,
    experimental: { aureliaWatchImpact: params.initializationOptions?.watchImpact },
  },
}));

// Capture the owner at request entry, allow a real incremental notification
// to overtake the response, and answer from the original read.
const ownerUri = "file:///app/summary.ts";
let owner;
let summary;
connection.onDidOpenTextDocument(({ textDocument }) => {
  if (textDocument.uri === ownerUri) owner = textDocument;
  if (textDocument.uri.endsWith("/summary.html")) summary = textDocument;
});
connection.onDidChangeTextDocument(({ textDocument, contentChanges }) => {
  if (textDocument.uri !== ownerUri) return;
  const [change] = contentChanges;
  const text = owner.text.slice(0, change.range.start.character)
    + change.text + owner.text.slice(change.range.end.character);
  owner = { ...textDocument, text };
  void connection.sendNotification("test/receipt", owner.version);
});
async function ownerRead(method) {
  const { text, version } = owner;
  const type = /count: (\w+)/.exec(text)?.[1];
  const span = (line, character) => ({ start: { line, character }, end: { line, character: character + 5 } });
  const range = span(0, text.indexOf("count:"));
  await connection.sendRequest("test/ownerRead", version);
  switch (method) {
    case "hover": return { contents: { kind: "markdown", value: "count: " + type }, range: span(0, 5) };
    case "completion": return [{ label: "count", detail: type }];
    case "highlights": return type ? [{ range: span(0, 5) }, { range: span(1, 28) }] : null;
    case "hints": return [{ position: { line: 1, character: 26 }, label: text.includes("twoWay") ? ": twoWay" : ": toView" }];
    case "definition": return [{ targetUri: ownerUri, targetRange: range, targetSelectionRange: range }];
    case "references": return [{ uri: ownerUri, range }];
  }
}
connection.onCompletion(() => ownerRead("completion"));
connection.onDefinition(() => ownerRead("definition"));
connection.onReferences(() => ownerRead("references"));
connection.onDocumentHighlight(() => ownerRead("highlights"));
connection.languages.inlayHint.on(() => ownerRead("hints"));

// Visible differences on both re-open (a new leading line) and owner edit.
connection.languages.semanticTokens.on(() => ({
  data: [summary.text.startsWith("\n") ? 2 : 1, 4, 5, 0, owner.text.includes("readonly") ? 1 : 0],
}));
connection.onFoldingRanges(() => {
  const startLine = summary.text.startsWith("\n") ? 1 : 0;
  return [{ startLine, endLine: startLine + 2 }];
});

// The watched owner never opens. Give the SDK a chance to send its actual
// delayed watcher batch before the old result is released. Process that
// batch, then put its impact *after* the earlier response on the wire.
let saved = "number";
let batch;
let written;
connection.onNotification("test/save", value => { written = value; });
connection.onDidChangeWatchedFiles(event => {
  if (batch) return batch.resolve(event);
  const changed = written !== undefined && saved !== written;
  if (changed) saved = written;
  written = undefined;
  const marker = event.aureliaWatchImpact;
  if (marker) void connection.sendNotification("aurelia/watchImpact", { ...marker, changed });
  if (changed) void connection.languages.diagnostics.refresh();
});
async function crossWatch(method, request) {
  batch = Promise.withResolvers();
  const next = await connection.sendRequest(method, request);
  if (next != null) {
    const { changes, aureliaWatchImpact: marker } = await batch.promise;
    const updated = changes.some(change => change.uri === ownerUri) ? next.value : saved;
    const changed = updated !== saved;
    saved = updated;
    if (next.cancel) await connection.languages.diagnostics.refresh();
    void nextTurn().then(async () => {
      await connection.sendNotification("test/watchBatch", { changes, marker, changed });
      if (marker && !next.loseReceipt) {
        await connection.sendNotification("aurelia/watchImpact", { ...marker, changed });
      }
    });
  }
  batch = undefined;
}
async function closedRead() {
  const snapshot = saved;
  await crossWatch("test/watchRead", snapshot);
  return {
    contents: { kind: "markdown", value: "count: " + snapshot },
    range: { start: { line: 0, character: 5 }, end: { line: 0, character: 10 } },
  };
}

async function passiveReport(previousResultId) {
  const snapshot = saved;
  if (previousResultId) await crossWatch("test/diagnosticRead", { snapshot, previousResultId });
  const issue = (message, character) => ({
    message, range: { start: { line: 0, character }, end: { line: 0, character: character + message.length } },
  });
  const items = snapshot === "repair" ? [] : [issue("count", 0)];
  items.push(issue("sentinel", 9));
  return { kind: "full", resultId: snapshot, items };
}

connection.onHover(async params => {
  if (params.textDocument.uri.endsWith("/summary.html")) return ownerRead("hover");
  if (params.textDocument.uri.endsWith("/closed.html")) return closedRead();
  // Let the test supersede the editor input after this request arrives but
  // before the SDK has seen its response. No timers or direct hook into middleware.
  switch (await connection.sendRequest("test/hoverResult", params)) {
    case "stale": return new ResponseError(LSPErrorCodes.ContentModified, "Inputs changed");
    case "empty": return null;
    case "fresh":
      return {
        contents: { kind: "markdown", value: "`<time-slot>`\n\nAurelia custom element. Implementation: TimeSlot." },
        range: { start: { line: 0, character: 1 }, end: { line: 0, character: 10 } },
      };
    default: return new ResponseError(LSPErrorCodes.RequestFailed, "Hover failed", { source: "fixture" });
  }
});
connection.onRequest("test/entered", () => entered.promise);
connection.onNotification("test/finish", mode => {
  if (mode === "problems") saved = "missing";
  outcome.resolve(mode);
});
connection.onShutdown(async () => {
  // Let a real failure go on the wire after shutdown starts but before its acknowledgement.
  stopping.resolve();
  await nextTurn();
});
connection.onRequest("textDocument/diagnostic", async ({ textDocument, previousResultId }) => {
  entered.resolve(textDocument.uri);
  switch (await outcome.promise) {
    case "problems":
      return passiveReport(previousResultId);
    case "healthy":
      return { kind: "full", resultId: "ok", items: [] };
    case "failure":
      await stopping.promise;
      return diagnosticRequestFailure(new TypeError("synthetic"), "analysis").response;
    case "exit-on-shutdown":
      await stopping.promise;
      process.exit(1);
    case "crash":
      setImmediate(() => { throw new Error("Intentional diagnostic Worker crash"); });
      return new Promise(() => {});
    case "blocked":
      await connection.sendNotification("test/blocked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
});
connection.listen();
