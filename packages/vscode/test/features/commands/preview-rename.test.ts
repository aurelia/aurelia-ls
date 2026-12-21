import { readFileSync } from "node:fs";
import type { CancellationToken, Disposable, Uri } from "vscode";
import { expect, test, vi } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
  type ProtocolWorkspaceEdit,
} from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { UserCommandsFeature } from "../../../out/features/commands/user-commands.js";
import { AureliaCommand } from "../../../out/product-contract.js";
import { createVscodeApi, stubExtensionContext } from "../../helpers/vscode-stub.js";
import { createTestServices } from "../../helpers/test-helpers.js";

const script = "file:///repo/card.ts";
const template = "file:///repo/card.html";
const scriptText = "// 🌿 dirty\r\nclass Card { label = ''; }";
const templateText = "<b>${label}</b> <i>${label}</i>";
const replacement = (line: number, character: number) => ({
  range: { start: { line, character }, end: { line, character: character + 5 } }, newText: "caption",
});
function plan(key = "current"): ProtocolWorkspaceEdit {
  return {
    documentChanges: [
      { textDocument: { uri: script, version: 3 }, edits: [replacement(1, 13)] },
      { textDocument: { uri: template, version: 1 }, edits: [replacement(0, 21), replacement(0, 5)] },
    ],
    aureliaWorkspaceEditTransaction: {
      schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
      documents: [
        { uri: script, version: 3, physicalPath: null, contentRevision: aureliaWorkspaceEditContentRevision(scriptText) },
        { uri: template, version: 1, physicalPath: null, contentRevision: aureliaWorkspaceEditContentRevision(templateText) },
      ],
    },
    aureliaRename: { planKey: key, selectionKey: "card.label", preservedAliases: { total: 1, examples: ["display-label"] } },
  };
}

type Item = { action: string; label: string; description?: string; file?: { name: string; before: string; after: string } };
class Diff {
  constructor(readonly original: Uri, readonly modified: Uri) {}
}
class TextTab {
  constructor(readonly uri: Uri) {}
}

function harness(origin = script) {
  const { vscode, recorded } = createVscodeApi();
  const api = vscode as unknown as VscodeApi;
  const { errors, logger } = createTestServices(api);
  const buffer = (uri: string, version: number, languageId: string, text: string) => ({
    uri: vscode.Uri.parse(uri), version, languageId, isClosed: false, isDirty: true, getText: () => text,
  });
  const ts = buffer(script, 3, "typescript", scriptText);
  const html = buffer(template, 1, "aurelia-html", templateText);
  const document = origin === script ? ts : html;
  const selection = { active: origin === script ? { line: 1, character: 15 } : { line: 0, character: 7 } };
  const session = { client: {}, incarnation: 2, workspace: { key: "repo" }, fileEvents: [] };
  const prepared = { status: "available", placeholder: "label", selectionKey: "card.label" };
  const readPlan = vi.fn(async () => plan());
  const renameFromTs = vi.fn(async (_uri: string, _position: unknown, name?: string) =>
    name == null ? prepared : { status: "success", workspaceEdit: await readPlan(), candidateCount: 0 });
  const getRouterMigrationSites = vi.fn(async () => ({ status: "unowned" }));
  const prepareTemplateRename = vi.fn(async (): Promise<typeof prepared | null> => prepared);
  const converted = { entries: () => plan().documentChanges!.map(change => {
    if (!("textDocument" in change)) throw new Error("Expected text edit");
    return [vscode.Uri.parse(change.textDocument.uri), change.edits];
  }) };
  const convertWorkspaceEdit = vi.fn(async () => converted);
  const apply = vi.fn(async () => true);
  const pick = vi.fn((items: Item[]) => items.find(item => item.action === "apply"));
  const warn = vi.fn((_message: string, _options?: { detail?: string }, button?: { title: string }) => button);
  const input = vi.fn((): string | undefined => "caption");
  const progress = new vscode.CancellationTokenSource();
  let tabChanged: (event: { closed: { input: Diff }[] }) => void;
  const tabs: { input: Diff }[] = [];
  const closeTabs = vi.fn(async () => true);
  const group = { viewColumn: 1, activeTab: { input: new TextTab(document.uri as unknown as Uri) } };
  Object.assign(vscode, { ProgressLocation: { Notification: 15 }, TabInputTextDiff: Diff, TabInputText: TextTab });
  Object.assign(vscode.window, {
    activeTextEditor: { document, selection },
    tabGroups: {
      all: [{ tabs }], activeTabGroup: group, close: closeTabs,
      onDidChangeTabs: (fn: typeof tabChanged) => { tabChanged = fn; return { dispose() {} }; },
    },
    showInputBox: input, showQuickPick: pick, showWarningMessage: warn,
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  Object.assign(vscode.workspace, { textDocuments: [ts, html], applyEdit: apply, asRelativePath: (uri: Uri) => uri.path });
  const contributions: Disposable[] = [];
  const subscribe = () => ({ dispose() {} });
  UserCommandsFeature.activate({
    vscode: api, extension: stubExtensionContext(vscode), errors, logger,
    lsp: { renameFromTs, prepareTemplateRename, renameTemplate: readPlan, convertWorkspaceEdit,
      getRouterMigrationSites, onAnalysisChanged: subscribe },
    languageClient: { sessions: [], sessionForUri: () => session, onDidChangeSessions: subscribe },
  } as never, contribution => { contributions.push(contribution); return contribution; });
  const run = () => recorded.commandHandlers.get(AureliaCommand.PreviewRename)!({ uri: "file:///other.ts", newName: "wrong" });
  return { vscode, recorded, run, ts, html, session, input, pick, warn, apply, converted, readPlan, renameFromTs, prepareTemplateRename,
    convertWorkspaceEdit, progress, selection, tabs, group, closeTabs, getRouterMigrationSites,
    close: (input: Diff) => tabChanged({ closed: [{ input }] }),
    dispose: () => contributions.forEach(item => item.dispose()) };
}

test("keeps explicit preview reachable on writable HTML during ownership rechecks", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  const command = AureliaCommand.PreviewRename;
  expect(manifest.contributes.commands).toContainEqual({ command, category: "Aurelia", title: "Preview Rename" });
  expect(manifest.contributes.menus.commandPalette).toContainEqual({
    command, when: expect.stringMatching(/aurelia.active.*!editorReadonly.*editorLangId == html.*aurelia-html.*typescript.*javascript/),
  });
  const entry = manifest.contributes.menus.commandPalette.find((item: { command: string }) => item.command === command);
  expect(entry.when).not.toContain("activeTemplateOwned");
});

test("palette visibility grants no rename when the active HTML has no applicable template symbol", async () => {
  const h = harness(template);
  h.prepareTemplateRename.mockResolvedValueOnce(null);
  await h.run();
  expect(h.warn).toHaveBeenCalledOnce();
  expect(h.input).not.toHaveBeenCalled();
  expect(h.readPlan).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
});

test.each(["script", "template", "changed source", "changed owner", "stale coordinates", "dismissed", "cancelled", "details"])(
  "offers a read-only jump to the disputed token, not another rename: %s", async outcome => {
    const fromTemplate = outcome === "template";
    const h = harness(fromTemplate ? template : script);
    const review = {
      projectRootUri: "file:///repo", documentVersion: fromTemplate ? 1 : 3,
      source: {
        uri: template, documentVersion: 1, range: replacement(0, 21).range,
        contentRevision: aureliaWorkspaceEditContentRevision(outcome === "stale coordinates" ? "other" : templateText),
      },
    };
    const refusal = {
      reason: "unresolved-candidates", editBlocker: "observation-target-unverified", selectedMemberName: "label",
      message: "Authored key needs review.", review,
      candidates: [
        { uri: template, range: replacement(0, 21).range, name: "label", reason: "observation-target-unverified" },
        { uri: template, range: replacement(0, 5).range, name: "label", reason: "observation-target-unverified" },
      ],
    };
    if (fromTemplate) {
      const error = Object.assign(new Error(refusal.message), { data: { ...refusal, mappingFailures: [] } });
      h.prepareTemplateRename.mockRejectedValueOnce(error);
    } else {
      h.renameFromTs.mockResolvedValueOnce({ ...refusal, status: "refused" } as never);
    }
    const open = vi.fn(async () => h.html);
    Object.assign(h.vscode.workspace, { openTextDocument: open });
    h.warn.mockImplementationOnce(() => {
      if (outcome === "changed source") h.html.version++;
      if (outcome === "changed owner") h.session.incarnation++;
      if (outcome === "cancelled") h.dispose();
      return (outcome === "dismissed" ? undefined : outcome === "details" ? "Details" : "Show Location") as never;
    });
    await h.run();
    expect(h.warn.mock.calls[0]?.[0]).toContain("card.html:1:22 (2 candidates)");
    expect(h.warn.mock.calls[0]?.[0]).toContain("observes");
    expect(h.warn.mock.calls[0]?.[0]).not.toContain("Framework Version");
    expect(h.input).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
    if (outcome === "script" || fromTemplate) {
      expect(h.recorded.shownDocuments).toMatchObject([{ doc: h.html, opts: { selection: review.source.range } }]);
    } else {
      expect(open).not.toHaveBeenCalled();
      expect(h.recorded.shownDocuments).toHaveLength(0);
      if (outcome === "details") {
        const detail = h.recorded.infoMessageRequests[0]?.items[0] as unknown as { detail: string };
        expect(detail.detail).toContain(refusal.message);
        expect(detail.detail.match(/card\.html:1:\d+/g)).toEqual(["card.html:1:22", "card.html:1:6"]);
        expect(detail.detail).not.toContain("file://");
      } else if (outcome !== "dismissed" && outcome !== "cancelled") {
        expect(h.recorded.infoMessages.at(-1)).toContain("no longer current");
      }
    }
    h.dispose();
  },
);

test("keeps a contested destination visible for a long proposed name and preserves it in Details", async () => {
  const h = harness();
  const next = "planned".repeat(12) + "Capacity";
  h.input.mockReturnValueOnce(next);
  h.renameFromTs.mockResolvedValueOnce({ status: "available", placeholder: "label", selectionKey: "card.label" } as never)
    .mockResolvedValueOnce({
      status: "refused", reason: "name-conflict", message: "Another key refers to this member.", selectedMemberName: "label",
      review: {
        projectRootUri: "file:///repo", documentVersion: 3,
        source: { uri: template, range: replacement(0, 5).range, documentVersion: 1,
          contentRevision: aureliaWorkspaceEditContentRevision(templateText) },
      },
    } as never);
  h.warn.mockReturnValueOnce("Details" as never);
  await h.run();
  expect(h.warn.mock.calls[0]?.[0]).toMatch(/^No rename to “planned.*….*Capacity” · card\.html:1:6/u);
  expect(h.warn.mock.calls[0]?.[0]).not.toContain(next);
  expect(h.warn.mock.calls[0]?.[0]).not.toMatch(/Esc|Made no edits/u);
  expect(h.recorded.infoMessageRequests[0]?.items).toMatchObject([{ detail: expect.stringContaining(next) }]);
  expect(h.recorded.infoMessageRequests[0]?.items[0]).not.toMatchObject({ detail: expect.stringContaining("Made no edits") });
  expect(h.apply).not.toHaveBeenCalled();
  h.dispose();
});

test.each([script, template])("previews the complete rename at %s and submits exactly one freshly verified edit", async origin => {
  const h = harness(origin);
  await h.run();
  expect(h.readPlan).toHaveBeenCalledTimes(2);
  if (origin === script) {
    expect(h.renameFromTs).toHaveBeenLastCalledWith(script, { line: 1, character: 15 }, "caption", expect.anything(), 3);
  } else {
    expect(h.prepareTemplateRename).toHaveBeenCalledWith(template, { line: 0, character: 7 }, expect.anything());
    expect(h.renameFromTs).not.toHaveBeenCalled();
  }
  expect(h.apply).toHaveBeenCalledExactlyOnceWith(h.converted);
  expect(h.pick.mock.calls[0]![0][0]).toMatchObject({
    label: "Continue to Confirmation", description: "3 replacements in 2 files",
  });
  expect(h.warn.mock.calls[0]?.[2]?.title).toBe("Apply Rename");
  expect(h.warn.mock.calls[0]?.[1]?.detail).toContain("display-label");
  expect(h.warn.mock.calls[0]?.[1]?.detail).toContain("2 affected files have unsaved changes");
  expect(h.warn.mock.calls[0]?.[1]?.detail).toContain("Undo or Redo");
  expect(h.warn.mock.calls[0]?.[1]?.detail).not.toContain("one undo step");
});

test.each([true, false])("confirmation counts only affected drafts still unsaved at consent: %s", async dirty => {
  const h = harness();
  const neighbor = { ...h.ts, uri: h.vscode.Uri.parse("file:///repo/notes.ts") };
  (h.vscode.workspace.textDocuments as unknown as object[]).push(neighbor);
  h.pick.mockImplementationOnce(items => {
    // Saving prior edits need not change the document version or content.
    h.html.isDirty = false;
    h.ts.isDirty = dirty;
    return items.find(item => item.action === "apply");
  });
  h.warn.mockReturnValueOnce(undefined);
  await h.run();
  const detail = h.warn.mock.calls[0]?.[1]?.detail;
  expect(detail).toContain("3 replacements in 2 files");
  expect(detail).toContain("apply the edits together");
  expect(detail).toContain("open before saving");
  if (dirty) {
    expect(detail).toContain("1 affected file has unsaved changes");
    expect(detail).toContain("card.ts");
  } else {
    expect(detail).not.toContain("unsaved changes");
  }
  expect(detail).not.toMatch(/notes\.ts|card\.html|file:\/\//u);
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.readPlan).toHaveBeenCalledOnce();
  expect(neighbor.isDirty).toBe(true);
});

test.each([script, template])("rejects a stable hidden draft before presenting or applying a partial preview from %s", async origin => {
  const h = harness(origin);
  const hidden = { ...h.ts, languageId: "plaintext", uri: h.vscode.Uri.parse("file:///repo/summary.ts") };
  (h.vscode.workspace.textDocuments as unknown as object[]).push(hidden);
  await h.run();
  expect(h.warn.mock.calls.at(-1)?.[0]).toMatch(/summary\.ts.*language mode/u);
  expect(h.input).not.toHaveBeenCalled();
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
  hidden.languageId = "typescript";
  await h.run();
  expect(h.apply).toHaveBeenCalledOnce();
});

test.each(["input", "confirmation", "conversion", "replay"])("withdraws a preview when a hidden draft appears at %s", async phase => {
  const h = harness();
  const hidden = { ...h.ts, languageId: "plaintext", uri: h.vscode.Uri.parse("file:///repo/aurelia.project.json") };
  const makeInvisible = () => (h.vscode.workspace.textDocuments as unknown as object[]).push(hidden);
  if (phase === "input") h.input.mockImplementationOnce(() => { makeInvisible(); return "caption"; });
  if (phase === "confirmation") h.warn.mockImplementationOnce((_msg, _options, button) => { makeInvisible(); return button; });
  if (phase === "conversion") h.convertWorkspaceEdit.mockImplementationOnce(async () => { makeInvisible(); return h.converted; });
  if (phase === "replay") h.readPlan.mockResolvedValueOnce(plan()).mockImplementationOnce(async () => { makeInvisible(); return plan(); });
  await h.run();
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.warn.mock.calls.at(-1)?.[0]).toContain("aurelia.project.json");
});

test("no proven link is not advice that native F2 would also update structural template keys", async () => {
  const h = harness();
  h.renameFromTs.mockResolvedValueOnce({ status: "not-applicable", message: "No proven references." } as never);
  await h.run();
  expect(h.warn.mock.calls.at(-1)?.[0]).toMatch(/template.*(?:use|key)/iu);
  expect(h.warn.mock.calls.at(-1)?.[0]).not.toContain("Use F2");
  expect(h.input).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
});

test("a stopped confirmation belongs to that attempt, not the next review of the same names", async () => {
  const h = harness();
  h.readPlan.mockResolvedValueOnce(plan()).mockResolvedValueOnce(plan("new inputs"));
  await h.run();
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.warn.mock.calls.at(-1)?.[0]).toContain("Confirmation stopped for label → caption");
  await h.run();
  expect(h.readPlan).toHaveBeenCalledTimes(4);
  expect(h.apply).toHaveBeenCalledExactlyOnceWith(h.converted);
});

test("shows both exact read-only snapshots, pauses until the matching tab closes and does not apply on cancel", async () => {
  const h = harness();
  let diff: Diff | undefined;
  h.pick.mockImplementationOnce(items => items.find(item => item.file?.name.endsWith("card.html")))
    .mockReturnValueOnce(undefined);
  const showDiff = vi.fn(async (_name: string, before: Uri, after: Uri) => { diff = new Diff(before, after); });
  Object.assign(h.vscode.commands, { executeCommand: showDiff });
  const result = h.run();
  await vi.waitFor(() => expect(diff).toBeDefined());
  const provider = h.recorded.contentProviders.find(item => item.scheme === "aurelia-rename-preview")!.provider;
  const text = (uri: Uri) => provider.provideTextDocumentContent(uri, h.progress.token as unknown as CancellationToken);
  expect(text(diff!.original)).toBe(templateText);
  expect(text(diff!.modified)).toBe("<b>${caption}</b> <i>${caption}</i>");
  expect(showDiff.mock.calls[0]?.[0]).toBe("vscode.diff");
  h.close(new Diff(diff!.modified, diff!.original));
  expect(h.pick).toHaveBeenCalledTimes(1);
  h.close(diff!);
  await result;
  expect(h.pick).toHaveBeenCalledTimes(2);
  expect(text(diff!.original)).toBeUndefined();
  expect(h.apply).not.toHaveBeenCalled();
});

test("closing an inactive preview leaves the user's new editor alone", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(items => items.find(i => i.action === "diff"));
  let diff: Diff | undefined;
  Object.assign(h.vscode.commands, { executeCommand: async (_name: string, a: Uri, b: Uri) => { diff = new Diff(a, b); } });
  const result = h.run();
  await vi.waitFor(() => expect(diff).toBeDefined());
  h.vscode.window.activeTextEditor = { document: h.html };
  h.close(diff!);
  await result;
  expect(h.recorded.shownDocuments).toEqual([]);
  expect(h.pick).toHaveBeenCalledOnce();
  expect(h.warn).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
});

test("the workbench can reconstruct the origin tab before restoring its active text editor", async () => {
  const h = harness();
  const origin = h.vscode.window.activeTextEditor;
  h.pick.mockImplementationOnce(items => items.find(i => i.action === "diff")).mockReturnValueOnce(undefined);
  let diff: Diff | undefined;
  Object.assign(h.vscode.commands, { executeCommand: async (_name: string, a: Uri, b: Uri) => {
    diff = new Diff(a, b);
    h.recorded.fireActiveTextEditorChanged({ document: { uri: b } });
  } });
  const result = h.run();
  await vi.waitFor(() => expect(diff).toBeDefined());
  h.group.activeTab = { ...h.group.activeTab };
  h.close(diff!);
  h.recorded.fireActiveTextEditorChanged(undefined);
  await new Promise(resolve => setImmediate(resolve));
  expect(h.pick).toHaveBeenCalledOnce();
  h.recorded.fireActiveTextEditorChanged(origin);
  await result;
  expect(h.pick).toHaveBeenCalledTimes(2);
  expect(h.recorded.shownDocuments).toEqual([]);
});

test("a split preview retains its snapshots until the final tab closes", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(items => items.find(i => i.action === "diff")).mockReturnValueOnce(undefined);
  let diff: Diff | undefined;
  Object.assign(h.vscode.commands, { executeCommand: async (_name: string, a: Uri, b: Uri) => { diff = new Diff(a, b); } });
  const result = h.run();
  await vi.waitFor(() => expect(diff).toBeDefined());
  h.tabs.push({ input: diff! });
  h.close(diff!);
  await new Promise(resolve => setImmediate(resolve));
  expect(h.pick).toHaveBeenCalledOnce();
  h.tabs.pop();
  h.close(diff!);
  await result;
  expect(h.pick).toHaveBeenCalledTimes(2);
});

test("another review retires only the pending rename's snapshot tabs", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(items => items.find(i => i.action === "diff"));
  const unrelated = { input: new Diff(h.ts.uri as unknown as Uri, h.html.uri as unknown as Uri) };
  Object.assign(h.vscode.commands, { executeCommand: async (_name: string, a: Uri, b: Uri) => {
    h.tabs.push({ input: new Diff(a, b) }, unrelated);
  } });
  const result = h.run();
  await vi.waitFor(() => expect(h.tabs).toHaveLength(2));
  await h.recorded.commandHandlers.get(AureliaCommand.ReviewRouterMigration)!();
  await vi.waitFor(() => expect(h.closeTabs).toHaveBeenCalledWith([h.tabs[0]], true));
  await result;
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.recorded.shownDocuments).toEqual([]);
});

test.each(["restored", "switched", "late switch", "edited", "superseded again", "no focus event"])(
  "starting a new review from inside a foreground diff: %s", async outcome => {
    const h = harness();
    const origin = h.vscode.window.activeTextEditor;
    h.pick.mockImplementationOnce(items => items.find(i => i.action === "diff"));
    Object.assign(h.vscode.commands, { executeCommand: async (_name: string, a: Uri, b: Uri) => {
      h.tabs.push({ input: new Diff(a, b) });
      h.recorded.fireActiveTextEditorChanged({ document: { uri: b, languageId: "html" } });
    } });
    const old = h.run();
    await vi.waitFor(() => expect(h.tabs).toHaveLength(1));
    const next = h.recorded.commandHandlers.get(AureliaCommand.ReviewRouterMigration)!;
    if (outcome === "no focus event") vi.useFakeTimers();
    try {
      const replacement = next();
      await old;
      expect(h.closeTabs).toHaveBeenCalledExactlyOnceWith([h.tabs[0]], true);
      expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
      const latest = outcome === "superseded again" ? next() : null;
      if (outcome === "no focus event") {
        await vi.runAllTimersAsync();
      } else {
        h.recorded.fireActiveTextEditorChanged(undefined);
        await new Promise(resolve => setImmediate(resolve));
        expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
        if (outcome === "edited") h.ts.version++;
        h.recorded.fireActiveTextEditorChanged(outcome === "switched" ? { document: h.html } : origin);
        if (outcome === "late switch") h.recorded.fireActiveTextEditorChanged({ document: h.html });
      }
      await Promise.all([replacement, latest]);
      if (outcome === "restored" || outcome === "superseded again") {
        expect(h.getRouterMigrationSites).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ uri: script, documentVersion: 3 }), expect.anything(),
        );
      } else {
        expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
      }
      expect(h.apply).not.toHaveBeenCalled();
      expect(h.recorded.shownDocuments).toEqual([]);
    } finally {
      if (outcome === "no focus event") vi.useRealTimers();
    }
  },
);

test("moving the caret before preparation settles must not open the old input", async () => {
  const h = harness(template);
  h.prepareTemplateRename.mockImplementationOnce(async () => {
    h.selection.active.character++;
    return { status: "available", placeholder: "label", selectionKey: "card.label" };
  });
  await h.run();
  expect(h.input).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
});

test("moving the caret during source validation must not open the old picker", async () => {
  const h = harness();
  h.html.getText = () => {
    h.selection.active.character++;
    return templateText;
  };
  await h.run();
  expect(h.readPlan).toHaveBeenCalledOnce();
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
});

test("a change to an unrelated open file before final replay is not a stale edit target", async () => {
  const h = harness();
  const notes = { ...h.ts, uri: h.vscode.Uri.parse("file:///repo/notes.md") };
  Object.assign(h.vscode.workspace, { textDocuments: [h.ts, h.html, notes] });
  h.warn.mockImplementationOnce((_message, _options, button) => { notes.version++; return button; });
  await h.run();
  expect(h.readPlan).toHaveBeenCalledTimes(2);
  expect(h.apply).toHaveBeenCalledOnce();
});

test("a new dirty dependency during final replay supersedes the plan", async () => {
  const h = harness();
  h.readPlan.mockResolvedValueOnce(plan()).mockImplementationOnce(async () => {
    const newFile = { ...h.ts, uri: h.vscode.Uri.parse("file:///repo/other.ts") };
    Object.assign(h.vscode.workspace, { textDocuments: [h.ts, h.html, newFile] });
    return plan();
  });
  await h.run();
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.warn.mock.calls.at(-1)?.[0]).toContain("changed");
});

test.each(["open", "close", "replace", "dirty", "edit and save", "synchronized", "source"] as const)(
  "only disk-only JSON model churn may cross the final rename replay: %s", async outcome => {
    const h = harness();
    const file = outcome === "synchronized" ? "aurelia.project.json" : outcome === "source" ? "other.ts" : "package.json";
    const dependency = {
      ...h.ts, uri: h.vscode.Uri.parse("file:///repo/" + file), isDirty: false, text: "{}",
      languageId: outcome === "source" ? "typescript" : "json", getText: () => "{}",
    };
    const documents = h.vscode.workspace.textDocuments as unknown as (typeof h.ts)[];
    if (outcome === "close" || outcome === "replace") documents.push(dependency);
    h.readPlan.mockResolvedValueOnce(plan()).mockImplementationOnce(async () => {
      if (outcome === "close" || outcome === "replace") {
        dependency.isClosed = true;
        documents.pop();
        h.recorded.fireDocumentClosed(dependency);
      }
      if (outcome !== "close") {
        const opened = { ...dependency, isClosed: false, isDirty: outcome === "dirty" };
        documents.push(opened);
        h.recorded.fireDocumentOpened(opened);
        if (outcome === "edit and save") {
          opened.version++;
          opened.isDirty = true;
          h.recorded.fireDocumentChanged(opened);
          opened.isDirty = false;
          h.recorded.fireDocumentChanged(opened);
        }
      }
      return plan();
    });
    await h.run();
    const unchanged = ["open", "close", "replace"].includes(outcome);
    expect(h.apply).toHaveBeenCalledTimes(unchanged ? 1 : 0);
    if (outcome === "dirty") expect(h.warn.mock.calls.at(-1)?.[0]).toContain("unsaved changes in /repo/package.json");
    else if (!unchanged) expect(h.warn.mock.calls.at(-1)?.[0]).toContain("changed");
  },
);

test.each(["during conversion", "changed then closed", "watcher"])(
  "does not spend consent after an intervening input change: %s", async outcome => {
    const h = harness();
    const dependency = { ...h.ts, uri: h.vscode.Uri.parse("file:///repo/other.ts"), text: "dirty" };
    const watchers = new Set<() => void>();
    const subscribe = (fn: () => void) => {
      watchers.add(fn);
      return { dispose() { watchers.delete(fn); } };
    };
    Object.assign(h.session, { fileEvents: [{ onDidCreate: subscribe, onDidDelete: subscribe, onDidChange: subscribe }] });
    h.convertWorkspaceEdit.mockImplementationOnce(async () => {
      if (outcome === "during conversion") h.vscode.workspace.textDocuments.push(dependency);
      if (outcome === "changed then closed") {
        h.recorded.fireDocumentOpened(dependency);
        dependency.isClosed = true;
        h.recorded.fireDocumentClosed(dependency);
      }
      if (outcome === "watcher") for (const fn of watchers) fn();
      return h.converted;
    });
    await h.run();
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.warn.mock.calls.at(-1)?.[0]).toContain("changed");
    expect(watchers.size).toBe(0);
  },
);

test.each(["cancel name", "decline", "new evidence", "changed target", "discarded origin", "changed session", "cancel progress", "disposed"])(
  "never applies a partial or stale preview: %s", async outcome => {
    const h = harness();
    if (outcome === "cancel name") h.input.mockReturnValueOnce(undefined);
    h.warn.mockImplementationOnce((_message, _options, button) => {
      if (outcome === "decline") return;
      if (outcome === "new evidence") h.readPlan.mockResolvedValueOnce(plan("different"));
      if (outcome === "changed target") h.html.version++;
      if (outcome === "discarded origin") h.ts.isClosed = true;
      if (outcome === "changed session") h.session.incarnation++;
      if (outcome === "disposed") h.dispose();
      if (outcome === "cancel progress") h.progress.cancel();
      return button;
    });
    if (outcome === "cancel progress") h.readPlan.mockImplementationOnce(async () => { h.progress.cancel(); return plan(); });
    await h.run();
    expect(h.apply).not.toHaveBeenCalled();
    if (["new evidence", "changed target", "discarded origin", "changed session"].includes(outcome)) {
      expect(h.warn.mock.calls.at(-1)?.[0]).toContain("changed");
    }
  },
);

test.each(["omitted file", "duplicate edit", "shifted range", "changed text"])(
  "never applies a different native edit after conversion: %s", async outcome => {
    const h = harness();
    const entries = h.converted.entries();
    const changes = entries[1]![1] as unknown as { range: { start: { character: number } }; newText: string }[];
    if (outcome === "omitted file") entries.pop();
    if (outcome === "duplicate edit") changes.push(changes[0]!);
    if (outcome === "shifted range") changes[0]!.range.start.character++;
    if (outcome === "changed text") changes[0]!.newText = "other";
    h.converted.entries = () => entries;
    await h.run();
    expect(h.warn.mock.calls.at(-1)?.[0]).toContain("did not preserve");
    expect(h.apply).not.toHaveBeenCalled();
  },
);
