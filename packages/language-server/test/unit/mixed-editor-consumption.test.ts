import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import {
  CancellationToken, CancellationTokenSource, Disposable, LSPErrorCodes, TextDocuments,
  type DidChangeTextDocumentParams, type DidCloseTextDocumentParams, type DidOpenTextDocumentParams,
  type DocumentDiagnosticParams, type DocumentDiagnosticReport,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { SemanticRuntimeProjectInputGeneration } from "@aurelia-ls/semantic-runtime";
import { routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { createServerContext } from "../../src/context.js";
import { registerDiagnosticHandlers } from "../../src/handlers/diagnostics.js";
import { handleDefinition, handleHover } from "../../src/handlers/features.js";
import { registerLifecycleHandlers, shutdownLifecycle } from "../../src/handlers/lifecycle.js";
import { runSemanticRuntimeDocumentRequest } from "../../src/handlers/request-guard.js";
import type { SemanticRuntimeLspOperation } from "../../src/runtime/semantic-runtime-session.js";

const view = "<p>${amount}</p>";
const owner = `import { customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'invoice-view', template })
export class Invoice { amount = 42; }
`;
const draft = "// editing\n" + owner.replace("amount = 42", "amount = '42'");

function editor() {
  const app = routerReviewApp();
  app.save("app.html", view);
  app.save("app.ts", owner);
  app.save("main.ts", `import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { Invoice } from './app';
new Aurelia().register(StandardConfiguration).app({host:document.body, component:Invoice}).start();`);
  const html = pathToFileURL(path.join(app.root, "app.html")).href;
  const ts = pathToFileURL(path.join(app.root, "app.ts")).href;
  const documents = new TextDocuments(TextDocument);
  let open!: (params: DidOpenTextDocumentParams) => void;
  let change!: (params: DidChangeTextDocumentParams) => void;
  let close!: (params: DidCloseTextDocumentParams) => void;
  const idle = () => Disposable.create(() => {});
  const listeners = documents.listen({
    onDidOpenTextDocument(handler) { open = handler; return idle(); },
    onDidChangeTextDocument(handler) { change = handler; return idle(); },
    onDidCloseTextDocument(handler) { close = handler; return idle(); },
    onDidSaveTextDocument: idle, onWillSaveTextDocument: idle, onWillSaveTextDocumentWaitUntil: idle,
  });
  const logger = { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let diagnose!: (params: DocumentDiagnosticParams, token: CancellationToken) => Promise<DocumentDiagnosticReport>;
  const ctx = createServerContext({
    connection: {
      onInitialize: vi.fn(), onInitialized: vi.fn(), onShutdown: vi.fn(), onDidChangeConfiguration: vi.fn(),
      onDidChangeWatchedFiles: vi.fn(), sendNotification: vi.fn(),
      languages: { diagnostics: { on(handler: typeof diagnose) { diagnose = handler; } } },
    } as never,
    documents, logger,
  });
  ctx.configureWorkspace(pathToFileURL(app.root).href);
  registerLifecycleHandlers(ctx);
  registerDiagnosticHandlers(ctx);
  const position = { textDocument: { uri: html }, position: { line: 0, character: view.indexOf("amount") + 1 } };
  const read = <T>(
    project: (op: SemanticRuntimeLspOperation) => Promise<T>,
    feature = "hover", token = CancellationToken.None,
  ) => runSemanticRuntimeDocumentRequest(ctx, feature, token, html, () => null, project, { requireExactProjectOwner: true });
  const hover = (op: SemanticRuntimeLspOperation) => handleHover(ctx, position, op);
  const show = (uri: string, version: number, text: string) =>
    open({ textDocument: { uri, version, text, languageId: uri === html ? "html" : "typescript" } });
  const edit = (uri: string, version: number, text: string) =>
    change({ textDocument: { uri, version }, contentChanges: [{ text }] });
  return {
    app, html, ts, show, edit, read, hover, logger,
    hide: (uri: string) => close({ textDocument: { uri } }),
    definition: () => read(op => handleDefinition(ctx, position, op), "definition"),
    pull: () => diagnose({ textDocument: { uri: html }, identifier: "aurelia" }, CancellationToken.None),
    async dispose() { await shutdownLifecycle(ctx); listeners.dispose(); app.dispose(); },
  };
}

test("a template edit reuses a still-open owner but its draft cannot survive close", async () => {
  const e = editor();
  const proof = vi.spyOn(SemanticRuntimeProjectInputGeneration.prototype, "tryReadExisting");
  const check = async (type: string, line: number, transfer = false) => {
    expect(await e.pull()).toMatchObject({ kind: "full", items: [] });
    proof.mockClear();
    expect(await e.read(e.hover)).toMatchObject({
      contents: { value: expect.stringContaining("amount: " + type) },
      range: { start: { line: 0, character: 5 }, end: { line: 0, character: 11 } },
    });
    if (transfer) expect(proof).toHaveReturnedWith(expect.objectContaining({ value: expect.anything() }));
    proof.mockClear();
    expect(await e.definition()).toMatchObject([{
      targetUri: e.ts,
      targetSelectionRange: { start: { line, character: 23 }, end: { line, character: 29 } },
    }]);
    if (transfer) expect(proof).toHaveReturnedWith(expect.objectContaining({ value: expect.anything() }));
  };
  try {
    e.show(e.html, 1, view);
    await check("number", 3);
    e.show(e.ts, 1, owner);
    e.edit(e.ts, 2, draft);
    await check("string", 4);
    e.edit(e.html, 2, view + "\n");
    await check("string", 4, true);
    e.hide(e.html);
    e.show(e.html, 2, view + "\n");
    await check("string", 4, true);

    const cancellation = new CancellationTokenSource();
    try {
      await expect(e.read(async op => {
        op.deferEffect({ kind: "log", level: "info", message: "cancelled card" });
        const value = await e.hover(op);
        cancellation.cancel();
        return value;
      }, "hover", cancellation.token)).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      expect(e.logger.info).not.toHaveBeenCalledWith("cancelled card");
    } finally { cancellation.dispose(); }

    // The dirty TS document masks the saved replacement until the user
    // closes it between mapping and delivery of a new hover.
    e.app.save("app.ts", owner.replace("amount = 42", "amount = true"));
    const mapped = vi.fn(async (op: SemanticRuntimeLspOperation) => {
      op.deferEffect({ kind: "log", level: "info", message: "old card" });
      const value = await e.hover(op);
      expect(value).toMatchObject({ contents: { value: expect.stringContaining("amount: string") } });
      e.hide(e.ts);
      return value;
    });
    await expect(e.read(mapped)).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
    expect(mapped).toHaveBeenCalledOnce();
    expect(e.logger.info).not.toHaveBeenCalledWith("old card");
    await check("boolean", 3);
  } finally { proof.mockRestore(); await e.dispose(); }
}, 60_000);
