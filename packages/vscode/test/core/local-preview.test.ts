import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { requestLocalPreview } from "../../out/core/local-preview.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

// Keep exit separate from terminate: an already posted reply can still
// arrive while the parser is stopping.
const workers: Parser[] = [];
class Parser extends EventEmitter {
  unref = vi.fn();
  terminate = vi.fn(async () => 1);
  constructor(readonly url: URL, readonly options: { workerData: unknown }) {
    super();
    workers.push(this);
  }
}
vi.mock("node:worker_threads", () => ({ get Worker() { return Parser; } }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  for (const worker of workers.splice(0)) worker.emit("exit", 0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const view = "📦 <price-card></price-card>";
const start = view.indexOf("price-card");
const line = {
  start, end: start + "price-card".length,
  summary: "Local preview · PriceCard in price.ts", assumption: "Registration not checked.",
};

function fixture() {
  const { vscode, recorded } = createVscodeApi({
    workspaceFolders: [{ name: "shop", uri: "file:///shop" }],
    openDocuments: [
      { uri: "file:///shop/src/app.html", languageId: "html", text: view },
      { uri: "file:///shop/src/price.ts", languageId: "typescript", text: "export class PriceCard {}" },
      { uri: "file:///shop/other/price.ts", languageId: "typescript", text: "unrelated" },
    ],
  });
  const workspace = Object.assign(vscode.workspace, { isTrusted: true });
  const document = Object.assign(workspace.textDocuments[0]!, {
    version: 1, isClosed: false,
    positionAt: (offset: number) => new vscode.Position(0, offset),
    offsetAt: ({ character }: { character: number }) => character,
  });
  const script = Object.assign(workspace.textDocuments[1]!, { version: 4, isClosed: false });
  recorded.fireActiveTextEditorChanged({ document });
  const source = new vscode.CancellationTokenSource();
  const listen = vi.spyOn(source.token, "onCancellationRequested");
  const request = () => requestLocalPreview(vscode as never, document as never,
    document.positionAt(start + 2) as never, source.token as never);
  return { vscode, workspace, document, script, source, listen, request, recorded };
}

test("one parser receives only the current template and neighbouring script; the range uses UTF-16 offsets", async () => {
  const f = fixture();
  const first = f.request();
  expect(workers).toHaveLength(1);
  const worker = workers[0]!;
  expect(worker.url.pathname).toMatch(/\/preview\.cjs$/);
  expect(worker.options.workerData).toMatchObject({
    template: { path: f.document.uri.fsPath, text: view },
    offset: start + 2, scripts: [{ path: f.script.uri.fsPath, text: f.script.text }],
    allowConvention: false,
  });
  expect(await f.request()).toBeUndefined();
  worker.emit("message", line);
  expect(await first).toEqual({
    range: new f.vscode.Range(f.document.positionAt(start), f.document.positionAt(line.end)),
    summary: line.summary, assumption: line.assumption,
  });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(f.listen.mock.results[0]!.value).toMatchObject({ disposed: true });
  expect(vi.getTimerCount()).toBe(0);
});

test.each([["html", "on"], ["aurelia-html", "auto"]])(
  "allows a convention hint for %s with activation %s", async (languageId, mode) => {
    const f = fixture();
    f.document.languageId = languageId;
    Object.assign(f.workspace, { getConfiguration: () => ({ get: () => mode }) });
    const result = f.request();
    const worker = workers[0]!;
    expect(worker.options.workerData).toMatchObject({ allowConvention: true });
    worker.emit("message", line);
    expect((await result)?.summary).toBe(line.summary);
  },
);

test.each([
  "untrusted", "nested", "off", "cancelled", "inactive", "template query", "foreign script", "script fragment",
])("does not start a parser when %s", async state => {
  const f = fixture();
  if (state === "untrusted") f.workspace.isTrusted = false;
  if (state === "nested") f.workspace.workspaceFolders!.push({
    name: "src", index: 1, uri: f.vscode.Uri.parse("file:///shop/src"),
  });
  if (state === "off") Object.assign(f.workspace, { getConfiguration: () => ({ get: () => "off" }) });
  if (state === "template query") f.document.uri.query = "snapshot=7";
  if (state === "foreign script") f.script.uri.authority = "another-host";
  if (state === "script fragment") f.script.uri.fragment = "previous";
  if (state === "cancelled") f.source.cancel();
  if (state === "inactive") f.recorded.fireActiveTextEditorChanged({ document: f.script });
  const result = f.request();
  expect(workers).toHaveLength(0);
  expect(await result).toBeUndefined();
});

test.each([
  "edit", "script", "close", "replace", "new neighbour", "reopened script", "off", "wrong span", "past end",
])("drops a pending answer on %s", async change => {
  const f = fixture();
  const result = f.request();
  if (change === "edit") f.document.version++;
  if (change === "script") f.script.version++;
  if (change === "close") f.script.isClosed = true;
  if (change === "replace") f.recorded.fireActiveTextEditorChanged({ document: { ...f.document } });
  if (change === "new neighbour") {
    f.recorded.fireDocumentOpened({ ...f.script, uri: f.vscode.Uri.parse("file:///shop/src/other-price.ts") });
  }
  if (change === "reopened script") {
    f.recorded.fireDocumentClosed(f.script);
    f.recorded.fireDocumentOpened({ ...f.script }); // Same URI and version, different lifetime.
  }
  if (change === "off") Object.assign(f.workspace, { getConfiguration: () => ({ get: () => "off" }) });
  workers[0]!.emit("message", {
    ...line, ...(change === "wrong span" && { end: start + 2 }), ...(change === "past end" && { end: view.length + 1 }),
  });
  expect(await result).toBeUndefined();
});

test.each(["timeout", "cancellation", "worker error", "exit"])("releases the parser slot after %s", async reason => {
  const f = fixture();
  const result = f.request();
  const worker = workers[0]!;
  if (reason === "timeout") await vi.runAllTimersAsync();
  if (reason === "cancellation") f.source.cancel();
  if (reason === "worker error") worker.emit("error", new Error("parser unavailable"));
  if (reason === "exit") worker.emit("exit", 1);
  worker.emit("message", line);
  expect(await result).toBeUndefined();
  expect(f.listen.mock.results[0]!.value).toMatchObject({ disposed: true });
  expect(vi.getTimerCount()).toBe(0);
  if (reason !== "exit") {
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(await fixture().request()).toBeUndefined();
    expect(workers).toHaveLength(1);
    worker.emit("exit", 1);
  }
  const next = fixture().request();
  workers[1]!.emit("message", line);
  expect((await next)?.summary).toBe(line.summary);
});
