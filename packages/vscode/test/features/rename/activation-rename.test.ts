import type { CancellationToken, Position, RenameProvider, TextDocument } from "vscode";
import { describe, expect, test, vi } from "vitest";
import type { ClientContext } from "../../../out/core/context.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { registerActivationRename } from "../../../out/features/rename/activation-rename.js";
import { renameInputEvents } from "./rename-input-events.js";
import { AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, aureliaWorkspaceEditContentRevision } from "@aurelia-ls/language-server/protocol";

function setup() {
  let registered!: RenameProvider;
  const inputs = renameInputEvents<TextDocument, TextDocument["uri"]>();
  let cancel!: () => void;
  const dispose = vi.fn();
  const warn = vi.fn();
  const releaseToken = vi.fn();
  const uri = { path: "/app/src/card.html", scheme: "file", authority: "", query: "", fragment: "",
    toString: () => "file:///app/src/card.html" };
  class Point { constructor(readonly line: number, readonly character: number) {} }
  class Span { constructor(readonly start: Point, readonly end: Point) {} }
  const range = new Span(new Point(2, 1), new Point(2, 6));
  const edits = [{ range, newText: "item" }];
  class Edit { entries() { return [[uri, edits]]; } }
  const vscode = {
    WorkspaceEdit: Edit,
    Position: Point, Range: Span, Uri: { parse: () => uri },
    languages: {
      registerRenameProvider: (_selector: unknown, provider: RenameProvider) => {
        registered = provider;
        return { dispose };
      },
    },
    window: { showWarningMessage: warn },
    workspace: inputs.workspace,
  } as unknown as VscodeApi;
  const active = { isCancellationRequested: false, onCancellationRequested(listener: () => void) {
    cancel = listener;
    return { dispose: releaseToken };
  } };
  const doc = { version: 1, isClosed: false, languageId: "html", uri,
    getText: () => "\n\n label",
    lineAt: () => ({ text: " label" }),
    getWordRangeAtPosition: () => ({}) };
  Object.assign(vscode.workspace, { textDocuments: [doc] });
  const document = doc as unknown as TextDocument;
  const token = active as unknown as CancellationToken;
  const position = { line: 2, character: 4, isEqual: (other: Position) => other === position } as Position;
  const location = { range, placeholder: "label", selectionKey: "selected" };
  const prepareRename = vi.fn(async () => location);
  const provideRenameEdits = vi.fn(async () => ({
    documentChanges: [{ textDocument: { uri: uri.toString(), version: 1 }, edits }],
    aureliaRename: { selectionKey: "selected", planKey: "proof" },
    aureliaWorkspaceEditTransaction: { schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, documents: [
      { uri: uri.toString(), version: 1, contentRevision: aureliaWorkspaceEditContentRevision(doc.getText()), physicalPath: null },
    ] },
  }));
  const owner = { client: {}, incarnation: 1, fileEvents: inputs.fileEvents };
  const renameFromTs = vi.fn(async () => ({ status: "refused", message: "Captured name." }));
  const ctx = {
    vscode, lsp: {
      renameFromTs, prepareTemplateRename: prepareRename, renameTemplate: provideRenameEdits,
      convertWorkspaceEdit: async () => new Edit(),
    }, logger: { debug: vi.fn(), warn: vi.fn() },
    languageClient: {
      sessionForUri: () => owner, semanticSessionStateForUri: () => "active",
      onDidChangeSessions: inputs.sessions.subscribe,
    },
  } as unknown as ClientContext;
  const activation = registerActivationRename(vscode);
  return {
    ctx, doc, document, Edit, prepareRename, provideRenameEdits, renameFromTs, warn, dispose, inputs,
    activation, location, releaseToken,
    prepare: () => registered.prepareRename!(document, position, token),
    edit: () => registered.provideRenameEdits(document, position, "item", token),
    cancel() { active.isCancellationRequested = true; cancel(); },
    close(actual = true) { doc.isClosed = actual; inputs.closed.fire(document); },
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
    expect(await first).toEqual(h.location);
    expect(h.dispose).not.toHaveBeenCalled();
    expect(h.inputs.closed.size).toBe(1);
    expect(await h.edit()).toBeInstanceOf(h.Edit);
    expect(h.provideRenameEdits).toHaveBeenCalledTimes(2);
    expect(h.warn).not.toHaveBeenCalled();
    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.inputs.listening).toBe(0);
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

  test.each(["safe", "changed", "lost"])("only the checked native handoff survives both startup boundaries: %s", async outcome => {
    const h = setup();
    h.doc.languageId = "typescript";
    const native = {
      status: "not-applicable", reason: "no-aurelia-references", message: "No uses.",
      templateReferenceCount: 0, typeScriptReferenceCount: 0, candidateCount: 0, candidates: [],
    };
    const guarded = { ...native, guardedNativeRename: h.location };
    h.renameFromTs.mockResolvedValueOnce(guarded).mockResolvedValueOnce(outcome === "lost" ? native : guarded);
    const first = h.prepare();
    h.activation.finish(h.ctx);
    expect(await first).toMatchObject(h.location);
    expect(h.dispose).not.toHaveBeenCalled();
    if (outcome === "changed") h.doc.version++;
    const answer = await h.edit();
    if (outcome === "safe") {
      expect(answer).toBeNull();
      expect(h.warn).not.toHaveBeenCalled();
    } else {
      expect(answer).toBeInstanceOf(h.Edit);
      expect(h.warn).toHaveBeenCalled();
    }
    expect(h.renameFromTs).toHaveBeenCalledTimes(outcome === "changed" ? 1 : 2);
    expect(h.inputs.listening).toBe(0);
    expect(h.dispose).toHaveBeenCalledOnce();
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
    expect(abandoned.inputs.closed.size).toBe(1);
    abandoned.close();
    expect(abandoned.dispose).toHaveBeenCalledOnce();
    expect(abandoned.inputs.listening).toBe(0);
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
    expect(h.warn).toHaveBeenCalledWith(expect.stringMatching(/No edits.*language changed/u), "Details");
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
