import type { CancellationToken, Position, RenameProvider, TextDocument } from "vscode";
import { describe, expect, test, vi } from "vitest";
import type { ClientContext } from "../../../out/core/context.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { registerActivationRename } from "../../../out/features/rename/activation-rename.js";

function setup() {
  let registered!: RenameProvider;
  let closed!: (document: TextDocument) => void;
  let cancel!: () => void;
  const dispose = vi.fn();
  const disposeClose = vi.fn();
  const warn = vi.fn();
  const releaseToken = vi.fn();
  class Edit {}
  const vscode = {
    WorkspaceEdit: Edit,
    languages: {
      registerRenameProvider: (_selector: unknown, provider: RenameProvider) => {
        registered = provider;
        return { dispose };
      },
    },
    window: { showWarningMessage: warn },
    workspace: {
      onDidCloseTextDocument: (listener: typeof closed) => {
        closed = listener;
        return { dispose: disposeClose };
      },
    },
  } as unknown as VscodeApi;
  const active = { isCancellationRequested: false, onCancellationRequested(listener: () => void) {
    cancel = listener;
    return { dispose: releaseToken };
  } };
  const doc = { version: 1, isClosed: false, languageId: "html", uri: { path: "/app/src/card.html" },
    getWordRangeAtPosition: () => ({}) };
  const document = doc as unknown as TextDocument;
  const token = active as unknown as CancellationToken;
  const position = { line: 2, character: 4, isEqual: (other: Position) => other === position } as Position;
  const location = { range: {}, placeholder: "label" };
  const prepareRename = vi.fn(async () => location);
  const provideRenameEdits = vi.fn(async () => new Edit());
  const getProvider = vi.fn(() => ({ prepareRename, provideRenameEdits }));
  const owner = { client: { getFeature: () => ({ getProvider }) }, incarnation: 1 };
  const renameFromTs = vi.fn(async () => ({ status: "refused", message: "Captured name." }));
  const ctx = {
    vscode, lsp: { renameFromTs }, logger: { debug: vi.fn(), warn: vi.fn() },
    languageClient: { sessionForUri: () => owner, semanticSessionStateForUri: () => "active" },
  } as unknown as ClientContext;
  const activation = registerActivationRename(vscode);
  return {
    ctx, doc, document, Edit, prepareRename, provideRenameEdits, renameFromTs, warn, dispose, disposeClose,
    activation, location, releaseToken,
    prepare: () => registered.prepareRename!(document, position, token),
    edit: () => registered.provideRenameEdits(document, position, "item", token),
    cancel() { active.isCancellationRequested = true; cancel(); },
    close(actual = true) { doc.isClosed = actual; closed(document); },
  };
}

describe("F2 while the extension is activating", () => {
  test("normal startup leaves no additional provider", () => {
    const h = setup();
    h.activation.finish(h.ctx);
    h.activation.dispose();
    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.prepareRename).not.toHaveBeenCalled();
  });

  test("a cold HTML request uses the session provider and survives until submission", async () => {
    const h = setup();
    const first = h.prepare();
    expect(h.prepareRename).not.toHaveBeenCalled();
    h.activation.finish(h.ctx);
    expect(await first).toBe(h.location);
    expect(h.dispose).not.toHaveBeenCalled();
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.provideRenameEdits).toHaveBeenCalledOnce();
    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.disposeClose).toHaveBeenCalledOnce();
  });

  test("a script refusal is consumed instead of inviting a TS-only edit", async () => {
    const h = setup();
    h.doc.languageId = "typescript";
    const first = h.prepare();
    h.activation.finish(h.ctx);
    expect(await first).toBeDefined();
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.renameFromTs).toHaveBeenCalledOnce();
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining("Captured name"));
    expect(h.prepareRename).not.toHaveBeenCalled();
  });

  test("edits while waiting cannot retarget the initial position", async () => {
    const h = setup();
    const first = h.prepare();
    h.doc.version++;
    h.activation.finish(h.ctx);
    expect(await first).toBeDefined();
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.warn).toHaveBeenCalled();
    expect(h.provideRenameEdits).not.toHaveBeenCalled();
  });

  test("an error while resolving the first selection cannot skip to the built-in provider", async () => {
    const h = setup();
    h.prepareRename.mockRejectedValueOnce(new Error("Not safe."));
    const first = h.prepare();
    h.activation.finish(h.ctx);
    expect(await first).toBeDefined();
    expect(h.dispose).not.toHaveBeenCalled();
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.provideRenameEdits).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining("Not safe."));
  });

  test("do not wait for startup after cancellation; do not capture unowned files", async () => {
    const h = setup();
    const cancelled = h.prepare();
    h.cancel();
    expect(await cancelled).toBeUndefined();
    expect(h.releaseToken).toHaveBeenCalledOnce();
    h.activation.finish(h.ctx);
    expect(h.dispose).toHaveBeenCalledOnce();

    const ordinary = setup();
    vi.spyOn(ordinary.ctx.languageClient, "sessionForUri").mockReturnValue(undefined);
    const first = ordinary.prepare();
    ordinary.activation.finish(ordinary.ctx);
    expect(await first).toBeUndefined();
    expect(ordinary.dispose).toHaveBeenCalledOnce();
    expect(ordinary.warn).not.toHaveBeenCalled();
  });

  test("aborting startup and closing an abandoned input both release the bridge", async () => {
    const h = setup();
    const first = h.prepare();
    h.activation.dispose();
    expect(await first).toBeUndefined();
    expect(h.dispose).toHaveBeenCalledOnce();
    const abandoned = setup();
    const pending = abandoned.prepare();
    abandoned.activation.finish(abandoned.ctx);
    await pending;
    abandoned.close();
    expect(abandoned.dispose).toHaveBeenCalledOnce();
    expect(abandoned.disposeClose).toHaveBeenCalledOnce();
  });

  test("late completion cannot republish a provider or listener after teardown", async () => {
    const h = setup();
    let resume!: (value: typeof h.location) => void;
    h.prepareRename.mockImplementationOnce(() => new Promise(accept => { resume = accept; }));
    const first = h.prepare();
    h.activation.finish(h.ctx);
    await vi.waitFor(() => expect(h.prepareRename).toHaveBeenCalledOnce());
    h.activation.dispose();
    expect(h.dispose).toHaveBeenCalledOnce();
    resume(h.location);
    expect(await first).toBeUndefined();
    expect(await h.edit()).toBeUndefined();
    expect(h.provideRenameEdits).not.toHaveBeenCalled();
  });

  test("a language switch is not a closed document or permission to fall through", async () => {
    const h = setup();
    const first = h.prepare();
    h.activation.finish(h.ctx);
    await first;
    h.close(false);
    h.doc.languageId = "aurelia-html";
    expect(h.dispose).not.toHaveBeenCalled();
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.provideRenameEdits).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining("language changed"));
  });

  test("an unpublished transitioning script session differs from an unowned project", async () => {
    const h = setup();
    h.doc.languageId = "typescript";
    vi.spyOn(h.ctx.languageClient, "sessionForUri").mockReturnValue(undefined);
    vi.spyOn(h.ctx.languageClient, "semanticSessionStateForUri")
      .mockReturnValue("transitioning" as ReturnType<typeof h.ctx.languageClient.semanticSessionStateForUri>);
    const first = h.prepare();
    h.activation.finish(h.ctx);
    await first;
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining("ownership reconciles"));
    expect(h.renameFromTs).not.toHaveBeenCalled();
  });
});
