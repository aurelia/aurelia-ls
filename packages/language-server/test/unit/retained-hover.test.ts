import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { observeSemanticRuntimePhases } from "@aurelia-ls/semantic-runtime";
import { expect, test, vi } from "vitest";
import {
  CancellationToken, LSPErrorCodes, type DocumentDiagnosticParams, type DocumentDiagnosticReport,
  type CompletionList, type CompletionParams, type Hover, type HoverParams,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";

import { routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { createServerContext } from "../../src/context.js";
import { handleRelatedFileSources } from "../../src/handlers/custom.js";
import { registerDiagnosticHandlers } from "../../src/handlers/diagnostics.js";
import { handleCompletion, handleHover, registerFeatureHandlers } from "../../src/handlers/features.js";
import { readLifecycleSupportSnapshot, registerLifecycleHandlers, shutdownLifecycle } from "../../src/handlers/lifecycle.js";
import { WatchedFileValues } from "../../src/runtime/watched-file-values.js";

function fixture() {
  const app = routerReviewApp();
  const generated = fs.mkdtempSync(path.join(tmpdir(), "invoice-types-"));
  const preferred = path.join(generated, "invoice.ts");
  const fallback = path.join(app.root, "invoice.ts");
  const save = (file: string, type: "string" | "number") => {
    fs.writeFileSync(file, `export interface Invoice { total: ${type}; }`);
    fs.utimesSync(file, 1_000_000_000, 1_000_000_000);
  };
  const config = JSON.parse(fs.readFileSync(path.join(app.root, "tsconfig.json"), "utf8"));
  // Only the resolver's negative evidence can notice this new supplier outside the workspace.
  config.compilerOptions.paths["@invoice"] = [preferred.replaceAll("\\", "/"), "./invoice.ts"];
  app.save("tsconfig.json", JSON.stringify(config));
  save(fallback, "number");
  app.save("app.ts", [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "import type { Invoice } from '@invoice';",
    "@customElement({ name: 'invoice-app', template }) export class App { bill!: Invoice; }",
    "new Aurelia().register(StandardConfiguration).app({host: document.body, component: App}).start();",
  ].join("\n"));
  app.save("app.html", "<p>Not the active draft</p>");
  const uri = pathToFileURL(path.join(app.root, "app.html")).href;
  const view = "<p>🧾 ${bill.total}</p>";
  const start = view.indexOf("total");
  let document = TextDocument.create(uri, "html", 1, view);
  const params = { textDocument: { uri }, position: document.positionAt(start + 2) };
  const card = (type: string) => ({
    contents: { value: expect.stringContaining(`total: ${type}`) },
    range: { start: document.positionAt(start), end: document.positionAt(start + 5) },
  });
  let hover!: (params: HoverParams, token: CancellationToken) => Promise<Hover | null>;
  let menu!: (params: CompletionParams, token: CancellationToken) => Promise<CompletionList>;
  let pull!: (params: DocumentDiagnosticParams, token: CancellationToken) => Promise<DocumentDiagnosticReport>;
  const ctx = createServerContext({
    connection: {
      onInitialize: vi.fn(), onInitialized: vi.fn(), onShutdown: vi.fn(), sendNotification: vi.fn(),
      onDidChangeConfiguration: vi.fn(), onDidChangeWatchedFiles: vi.fn(),
      onHover(handler: typeof hover) { hover = handler; },
      onCompletion(handler: typeof menu) { menu = handler; },
      onDefinition: vi.fn(), onReferences: vi.fn(), onDocumentHighlight: vi.fn(),
      onPrepareRename: vi.fn(), onRenameRequest: vi.fn(), onCodeAction: vi.fn(), onCodeActionResolve: vi.fn(),
      onDocumentSymbol: vi.fn(), onWorkspaceSymbol: vi.fn(), onSelectionRanges: vi.fn(), onFoldingRanges: vi.fn(),
      onRequest: vi.fn(),
      languages: {
        onLinkedEditingRange: vi.fn(), inlayHint: { on: vi.fn() },
        diagnostics: { on(handler: typeof pull) { pull = handler; } },
      },
    } as never,
    documents: {
      all: () => [document], get: (key: string) => key === uri ? document : undefined,
      onDidOpen: vi.fn(), onDidChangeContent: vi.fn(), onDidClose: vi.fn(),
    } as never,
    logger: { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    enableProjectInputCancellationCheckpoints: true,
  });
  ctx.configureWorkspace(pathToFileURL(app.root).href);
  registerLifecycleHandlers(ctx);
  registerFeatureHandlers(ctx);
  registerDiagnosticHandlers(ctx);
  return {
    ctx, preferred, fallback, save, card,
    pull: () => pull({ textDocument: { uri } }, CancellationToken.None),
    hover: (token = CancellationToken.None) => hover(params, token),
    related: () => ctx.semanticRuntime.runRequest(null, op => handleRelatedFileSources(ctx, op, undefined, [uri])),
    withKeys: (aureliaRelatedVersion: number) => hover({ ...params, aureliaRelatedVersion } as HoverParams, CancellationToken.None),
    generic: () => ctx.semanticRuntime.runRequest(null, op => handleHover(ctx, params, op)),
    menu: (token = CancellationToken.None) => menu(params, token),
    ordinaryMenu: () => ctx.semanticRuntime.runRequest(null, op => handleCompletion(ctx, params, op)),
    replace() {
      document = TextDocument.create(uri, "html", 1, view);
      ctx.presentations.metadata(uri);
    },
    async close() {
      vi.restoreAllMocks();
      await shutdownLifecycle(ctx);
      await ctx.semanticRuntime.dispose();
      app.dispose();
      fs.rmSync(generated, { recursive: true, force: true });
    },
  };
}

test("a requested companion agrees with the independent visible-origin answer at this exact document", async () => {
  const f = fixture();
  try {
    expect(await f.pull()).toMatchObject({ kind: "full", items: [] });
    // A pull alone needn't have classified the project. Don't add that work to a hover.
    expect(await f.withKeys(1)).toEqual(await f.hover());
    const keys = await f.related();
    const ordinary = vi.spyOn(f.ctx.semanticRuntime, "runRequest");
    const result = await f.withKeys(1);
    expect(result).toMatchObject(f.card("number"));
    expect(ordinary).not.toHaveBeenCalled();

    expect(keys.uris?.map(uri => path.basename(uri))).toEqual(["app.html", "app.ts"]);
    expect(result).toEqual({ ...await f.hover(), aureliaRelatedSources: { ...keys, documentVersion: 1 } });
    expect(await f.withKeys(2)).toEqual(await f.hover());
  } finally { await f.close(); }
}, 30_000);

test("only the registered terminal hover checks a closed supplier once, and still detects a silent winner", async () => {
  const f = fixture();
  try {
    expect(await f.pull()).toMatchObject({ kind: "full", items: [] });
    const reads = vi.spyOn(WatchedFileValues.prototype, "readFile");
    const readsOf = (file: string) => reads.mock.calls.filter(([name]) => path.resolve(name) === path.resolve(file)).length;
    const ordinary = vi.spyOn(f.ctx.semanticRuntime, "runRequest");
    const result = await f.hover();
    expect(result).toMatchObject(f.card("number"));
    expect(readsOf(f.fallback)).toBe(1);
    expect(ordinary).not.toHaveBeenCalled();
    reads.mockClear();
    expect(await f.generic()).toEqual(result);
    expect(readsOf(f.fallback)).toBeGreaterThan(1);
    expect(ordinary).toHaveBeenCalledOnce();

    // The higher priority module appears *after* mapping the original number card.
    // Only the discarded private proposal may retry. Other editor consumers
    // must be notified even though this request recovers before returning.
    ordinary.mockClear();
    let changed = false;
    const stop = observeSemanticRuntimePhases((phase, step) => {
      if (changed || phase !== "operation-validation" || step !== "started") return;
      changed = true;
      f.save(f.preferred, "string");
    });
    try { expect(await f.hover()).toMatchObject(f.card("string")); }
    finally { stop(); }
    expect(changed).toBe(true);
    expect(ordinary).toHaveBeenCalledOnce();
    expect(readLifecycleSupportSnapshot(f.ctx).counters.requestCurrentnessRefreshes).toBe(1);
    f.save(f.preferred, "number"); // Identical length and mtime.
    expect(await f.hover()).toMatchObject(f.card("number"));
    f.save(f.fallback, "string");
    fs.unlinkSync(f.preferred);
    expect(await f.hover()).toMatchObject(f.card("string"));
  } finally { await f.close(); }
}, 60_000);

test("a complete menu proves its edit once and does not keep a stale type or range", async () => {
  const f = fixture();
  try {
    await f.pull();
    const ordinary = vi.spyOn(f.ctx.semanticRuntime, "runRequest");
    const list = await f.menu();
    const pick = (menu: CompletionList) => menu.items.find(item => item.label === "total");
    expect(list.isIncomplete).toBe(false);
    expect(pick(list)).toMatchObject({
      detail: expect.stringContaining("number"),
      textEdit: { range: f.card("number").range, newText: "total" },
    });
    expect(ordinary).not.toHaveBeenCalled();
    expect(list).toEqual(await f.ordinaryMenu());
    ordinary.mockClear();
    f.save(f.preferred, "string");
    const changed = await f.menu();
    expect(pick(changed)?.detail).toContain("string");
    expect(ordinary).toHaveBeenCalledOnce();
    expect(changed).toEqual(await f.ordinaryMenu());
  } finally { await f.close(); }
}, 60_000);

test.each(["hover", "menu"] as const)("a withdrawn %s cannot escape validation or trigger a retry", async kind => {
  const f = fixture();
  let stop = () => {};
  try {
    expect(await f.pull()).toMatchObject({ kind: "full", items: [] });
    const ordinary = vi.spyOn(f.ctx.semanticRuntime, "runRequest");
    for (const change of ["replace", "cancel", "epoch-after-release", "cancel-after-release"]) {
      let interrupted = false;
      let cancelled = false;
      stop = observeSemanticRuntimePhases((phase, step) => {
        if (phase !== "operation-validation" || step !== "completed" || interrupted) return;
        interrupted = true;
        if (change === "replace") f.replace();
        if (change === "epoch-after-release") queueMicrotask(() => f.ctx.semanticRuntime.invalidateRequests());
        if (change === "cancel-after-release") queueMicrotask(() => { cancelled = true; });
      });
      await expect(f[kind]({
        ...CancellationToken.None,
        get isCancellationRequested() { return (change === "cancel" && interrupted) || cancelled; },
      })).rejects.toMatchObject({
        code: change.startsWith("cancel") ? LSPErrorCodes.RequestCancelled : LSPErrorCodes.ContentModified,
      });
      stop();
      expect(interrupted).toBe(true);
      expect(ordinary).not.toHaveBeenCalled();
      expect(await f.hover()).toMatchObject(f.card("number"));
    }
  } finally { stop(); await f.close(); }
}, 60_000);
