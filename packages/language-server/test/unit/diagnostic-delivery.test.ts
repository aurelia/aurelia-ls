import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { CancellationToken, LSPErrorCodes } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  ManagedSemanticWorkspaceOperationReceipt,
  ManagedSemanticWorkspaceSession,
  NodeSemanticRuntimeProjectInputHost,
  observeSemanticRuntimePhases,
} from "@aurelia-ls/semantic-runtime";
import { routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { runSemanticRuntimeDiagnosticRequest } from "../../src/handlers/request-guard.js";
import { OpenDocumentSourceTextOverlay } from "../../src/runtime/open-document-source-text-overlay.js";
import { SemanticRuntimeLspSession, type SemanticRuntimeLspOperation } from "../../src/runtime/semantic-runtime-session.js";
import { LanguageServerSupportLedger } from "../../src/support-snapshot.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";

function fixture() {
  const app = routerReviewApp();
  const file = path.join(app.root, "app.html");
  const uri = pathToFileURL(file).href;
  const note = path.join(app.root, "label.txt");
  const noteUri = pathToFileURL(note).href;
  const view = "<p>${amount}</p>";
  app.save("app.html", view);
  app.save("label.txt", "before");
  const maps = new Map<string, TextDocument>([[uri, TextDocument.create(uri, "html", 1, view)]]);
  const uris = new WorkspaceDocumentUris();
  uris.configure(pathToFileURL(app.root).href);
  const overlay = new OpenDocumentSourceTextOverlay({
    get: key => maps.get(key),
    all: () => [...maps.values()],
    onDidChangeContent: vi.fn(), onDidOpen: vi.fn(), onDidClose: vi.fn(),
  }, uris);
  const host = new NodeSemanticRuntimeProjectInputHost(overlay);
  const publishEffect = vi.fn();
  const session = new SemanticRuntimeLspSession({
    documentUris: uris,
    projectInputHost: host,
    projectInputCurrentnessPolicy: overlay,
    openDocumentMetadata: key => overlay.metadata(key),
    activeTemplateIdentity: fileName => overlay.activeTemplateIdentity(fileName),
    linkedPresentationUri: fileName => overlay.linkedPresentationUri(fileName),
    publishEffect,
  });
  const render = vi.fn((operation: SemanticRuntimeLspOperation) => {
    operation.deferEffect({ kind: "log", level: "info", message: "mapped" });
    return [{ message: operation.documents.lookupReadableDocument(noteUri)?.getText() ?? "missing" }];
  });
  const request = (previousResultId: string | null, projectionKey = "v1") => ({
    uri, previousResultId, identifier: "aurelia", projectionKey,
  });
  const pull = (previous: string | null, projection?: string) =>
    session.runDiagnosticRequest(null, request(previous, projection), render);
  const close = async () => {
    vi.restoreAllMocks();
    await session.dispose();
    app.dispose();
  };
  return { session, app, host, overlay, maps, file, uri, note, view, request, render, publishEffect, pull, close };
}

test.each(["before delivery", "between effects"] as const)(
  "a replacement editor %s stops remaining diagnostic effects and cache publication",
  async when => {
    const f = fixture();
    const supportLedger = new LanguageServerSupportLedger();
    const ctx = {
      presentations: f.overlay, semanticRuntime: f.session, supportLedger,
      logger: { log: vi.fn(), error: vi.fn() },
    };
    const pull = () => runSemanticRuntimeDiagnosticRequest(ctx as never, CancellationToken.None, f.request(null), op => {
      op.deferEffect({ kind: "log", level: "warn", message: "mapping warning" });
      return f.render(op);
    });
    let replaced = false;
    const replace = () => {
      // A new document version need not change the text or the semantic epoch.
      f.maps.set(f.uri, TextDocument.create(f.uri, "html", 2, f.view));
      f.overlay.reindexOpenDocuments();
      replaced = true;
    };
    let stop = () => {};
    try {
      await f.pull(null, "unrelated");
      f.publishEffect.mockClear();
      if (when === "before delivery") {
        stop = observeSemanticRuntimePhases((phase, step) => {
          if (!replaced && phase === "operation-validation" && step === "completed") replace();
        });
      } else {
        f.publishEffect.mockImplementationOnce(async () => {
          await Promise.resolve();
          replace();
        });
      }

      await expect(pull()).rejects.toMatchObject({
        code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true },
      });
      expect(replaced).toBe(true);
      expect(f.publishEffect.mock.calls.map(([effect]) => effect.message))
        .toEqual(when === "before delivery" ? [] : ["mapping warning"]);
      expect(f.session.supportState().diagnosticCacheEntries).toBe(1);
      expect(supportLedger.snapshot(new Uint8Array(32)).firstDiagnosticFailure).toBeNull();

      f.publishEffect.mockClear();
      await expect(pull()).resolves.toMatchObject({ kind: "full", items: [{ message: "before" }] });
      expect(f.publishEffect.mock.calls.map(([effect]) => effect.message)).toEqual(["mapping warning", "mapped"]);
      expect(f.session.supportState().diagnosticCacheEntries).toBe(2);
    } finally { stop(); await f.close(); }
  },
);

test("an unchanged open template spends one fresh check, including the mapping inputs, and keeps one receipt", async () => {
  const f = fixture();
  try {
    const first = await f.pull(null);
    expect(first).toMatchObject({ kind: "full", items: [{ message: "before" }] });
    const check = vi.spyOn(ManagedSemanticWorkspaceSession.prototype, "isCurrentForDelivery");
    const dispose = vi.spyOn(ManagedSemanticWorkspaceOperationReceipt.prototype, "dispose");
    const reads = vi.spyOn(f.host, "readFile");
    const again = () => f.pull(first.resultId);
    await expect(again()).resolves.toEqual({ kind: "unchanged", resultId: first.resultId });
    expect(check).toHaveBeenCalledOnce();
    expect(reads.mock.calls.filter(([file]) => path.resolve(file) === f.note)).toHaveLength(1);
    expect(dispose).not.toHaveBeenCalled();
    expect(f.render).toHaveBeenCalledOnce();
    expect(f.publishEffect).toHaveBeenCalledOnce();

    fs.utimesSync(f.note, 1_000_000_000, 1_000_000_000);
    f.app.save("label.txt", "second");
    fs.utimesSync(f.note, 1_000_000_000, 1_000_000_000);
    const changed = await again();
    expect(changed).toMatchObject({ kind: "full", items: [{ message: "second" }] });
    expect(f.render).toHaveBeenCalledTimes(2);
    expect(f.publishEffect).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledOnce();
    await f.session.dispose();
    expect(dispose).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});

test.each(["still changed", "another change", "restored"] as const)(
  "recheck only a contradicted mapping input before deciding whether to reuse the report: %s", async mode => {
    const f = fixture();
    let stop = () => {};
    try {
      const extra = path.join(f.app.root, "extra.txt");
      f.app.save("extra.txt", "steady");
      const reads = vi.spyOn(f.host, "readFile");
      const count = (file: string) => reads.mock.calls.filter(([name]) => path.resolve(name) === file).length;
      let failed = false;
      const render = vi.fn((operation: SemanticRuntimeLspOperation) => {
        if (failed && mode === "still changed") {
          expect(count(f.note)).toBe(2); // Direct delivery, then a fresh negative sample.
          expect(count(extra)).toBe(1); // No second sweep of the rejected proof.
        }
        const other = operation.documents.lookupReadableDocument(pathToFileURL(extra).href)?.getText();
        return [{ message: f.render(operation)[0]!.message, other }];
      });
      const pull = (id: string | null) => f.session.runDiagnosticRequest(null, f.request(id), render);
      const first = await pull(null);
      reads.mockClear();
      f.app.save("label.txt", "second");
      stop = observeSemanticRuntimePhases((phase, edge) => {
        if (failed || phase !== "operation-validation" || edge !== "completed") return;
        failed = true;
        if (mode !== "still changed") f.app.save("label.txt", "before");
        if (mode === "another change") f.app.save("extra.txt", "edited");
      });
      const next = await pull(first.resultId);
      expect(failed).toBe(true);
      if (mode === "restored") {
        expect(next).toEqual({ kind: "unchanged", resultId: first.resultId });
        expect(render).toHaveBeenCalledOnce();
        expect(f.publishEffect).toHaveBeenCalledOnce();
      } else {
        const item = mode === "still changed"
          ? { message: "second", other: "steady" } : { message: "before", other: "edited" };
        expect(next).toMatchObject({ kind: "full", items: [item] });
        expect(render).toHaveBeenCalledTimes(2);
      }
      expect(await pull(next.resultId)).toEqual({ kind: "unchanged", resultId: next.resultId });
    } finally { stop(); await f.close(); }
  },
);

test("a fast unchanged publication still fences an older concurrent render", async () => {
  const f = fixture();
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  try {
    const first = await f.pull(null);
    const older = f.session.runDiagnosticRequest(null, f.request(null), async () => {
      entered();
      await gate;
      return [{ message: "older" }];
    });
    await Promise.race([started, older]);
    const check = vi.spyOn(ManagedSemanticWorkspaceSession.prototype, "isCurrentForDelivery");
    const expected = { kind: "unchanged", resultId: first.resultId };
    expect(await f.pull(first.resultId)).toEqual(expected);
    release();
    expect(await older).toMatchObject({ kind: "full", items: [{ message: "older" }] });
    expect(await f.pull(first.resultId)).toEqual(expected);
    expect(check).toHaveBeenCalledTimes(2);
    expect(f.render).toHaveBeenCalledOnce();
  } finally { release(); await f.close(); }
});

test("reopening at the same version, aliases, changed projection and closed pulls all require ordinary admission", async () => {
  const f = fixture();
  try {
    const first = await f.pull(null);
    const check = vi.spyOn(ManagedSemanticWorkspaceSession.prototype, "isCurrentForDelivery");
    const opened = await f.pull(first.resultId, "alternate");
    expect(opened.kind).toBe("full");
    f.maps.set(f.uri, TextDocument.create(f.uri, "html", 1, f.view));
    f.overlay.reindexOpenDocuments();
    expect((await f.pull(first.resultId)).kind).toBe("unchanged");
    const alias = f.uri.replace("app.html", "%61pp.html");
    f.maps.set(alias, TextDocument.create(alias, "html", 1, f.view));
    f.overlay.reindexOpenDocuments();
    await f.pull(first.resultId);
    f.maps.clear();
    f.overlay.reindexOpenDocuments();
    const closed = await f.pull(first.resultId);
    expect(closed.kind).toBe("full");
    expect((await f.pull(closed.resultId)).kind).toBe("unchanged");
    expect(check).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

test.each(["cancel", "revoke", "close"] as const)("a reentrant %s at the validation boundary cannot publish unchanged", async mode => {
  const f = fixture();
  let stop = () => {};
  try {
    const first = await f.pull(null);
    let cancel = false;
    let called = false;
    stop = observeSemanticRuntimePhases((phase, step) => {
      if (called || phase !== "operation-validation" || step !== "completed") return;
      called = true;
      if (mode === "cancel") cancel = true;
      if (mode === "revoke") f.session.recordSourceTextChanged([f.file]);
      if (mode === "close") void f.session.dispose();
    });
    const result = f.session.runDiagnosticRequest(() => cancel, f.request(first.resultId), f.render);
    await expect(result).rejects.toMatchObject({ reason: mode === "cancel" ? "cancelled" : "stale" });
    expect(called).toBe(true);
    expect(f.render).toHaveBeenCalledOnce();
    if (mode !== "close") {
      expect((await f.pull(first.resultId)).kind).toBe(mode === "cancel" ? "unchanged" : "full");
    }
  } finally { stop(); await f.close(); }
});

test("a presentation replacement during final validation cannot inherit the earlier response", async () => {
  const f = fixture();
  let stop = () => {};
  try {
    const first = await f.pull(null);
    const check = vi.spyOn(ManagedSemanticWorkspaceSession.prototype, "isCurrentForDelivery");
    const dispose = vi.spyOn(ManagedSemanticWorkspaceOperationReceipt.prototype, "dispose");
    let switched = false;
    stop = observeSemanticRuntimePhases((phase, step) => {
      if (switched || phase !== "operation-validation" || step !== "completed") return;
      switched = true;
      // No source bytes or generation changed, just the live document.
      f.maps.set(f.uri, TextDocument.create(f.uri, "html", 2, f.view));
      f.overlay.reindexOpenDocuments();
    });
    const replaced = await f.pull(first.resultId);
    expect(switched).toBe(true);
    expect(check).toHaveReturnedWith(true);
    expect(replaced.kind).toBe("full");
    expect(replaced.resultId).not.toBe(first.resultId);
    expect(f.render).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledOnce();
    expect((await f.pull(replaced.resultId)).kind).toBe("unchanged");
    expect(dispose).toHaveBeenCalledOnce();
  } finally { stop(); await f.close(); }
});
