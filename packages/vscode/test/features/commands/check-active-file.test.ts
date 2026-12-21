import type { CancellationToken, Disposable, QuickPickItem } from "vscode";
import { expect, test, vi } from "vitest";
import type { ActiveFileCheckParams, ActiveFileCheckResponse } from "@aurelia-ls/language-server/protocol";
import { aureliaWorkspaceEditContentRevision } from "@aurelia-ls/language-server/protocol";
import { UserCommandsFeature } from "../../../out/features/commands/user-commands.js";
import { AureliaCommand } from "../../../out/product-contract.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createTestServices } from "../../helpers/test-helpers.js";
import { createVscodeApi, stubExtensionContext } from "../../helpers/vscode-stub.js";

const uri = "file:///repo/queue.html";
const params = { uri, documentVersion: 3 };
const owner = { projectKey: "shop", rootUri: "file:///repo", projectPath: "queue.html", role: "template" as const };
const range = { start: { line: 0, character: 5 }, end: { line: 0, character: 10 } };
const checked = {
  status: "checked", ...params, owner, evidenceKey: "current", count: 1, limits: [],
  findings: [{ message: "Missing member price", code: "missing-expression-member", range }],
  templateScope: {
    request: "template-file", representation: "represented", appResources: 1,
    authoringResources: 0, sharedFiles: 0, discoveryTruncated: false,
  },
} as const satisfies ActiveFileCheckResponse;

function harness() {
  const { vscode, recorded } = createVscodeApi();
  const api = vscode as unknown as VscodeApi;
  const { errors, logger } = createTestServices(api);
  const buffer = (name: string, languageId: string, isDirty = false) => ({
    uri: vscode.Uri.parse(name), languageId, text: "<p>${price}</p>", version: 3, isDirty, isClosed: false,
    getText() { return this.text; }, lineAt() { return { text: this.text }; },
  });
  const doc = buffer(uri, "html");
  const peer = buffer("file:///repo/task.js", "javascript", true);
  const foreign = buffer("file:///other/queue.html", "html", true);
  const watcher = vscode.workspace.createFileSystemWatcher("**/*");
  const sessions = new vscode.EventEmitter<void>();
  const session = { workspace: { key: "repo" }, client: {}, incarnation: 1, fileEvents: [watcher] };
  const editor = { document: doc, selection: null, revealRange: vi.fn() };
  const sessionForUri = vi.fn((u: unknown) => String(u).includes("/repo/") ? session : undefined);
  const checkActiveFile = vi.fn(async (_params: ActiveFileCheckParams, _token: CancellationToken): Promise<ActiveFileCheckResponse> => checked);
  const contributions: Disposable[] = [];
  const progress = new vscode.CancellationTokenSource();
  Object.assign(vscode, { Selection: class {
    constructor(readonly line: number, readonly start: number, readonly endLine: number, readonly end: number) {}
  }, ProgressLocation: { Notification: 15 } });
  Object.assign(vscode.window, {
    activeTextEditor: editor,
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  Object.assign(vscode.workspace, { textDocuments: [doc, peer, foreign], asRelativePath: () => "queue.html" });
  UserCommandsFeature.activate({
    vscode: api, extension: stubExtensionContext(vscode), errors, logger,
    languageClient: { sessions: [], sessionForUri, semanticSessionStateForUri: () => "unowned", onDidChangeSessions: sessions.event },
    lsp: { checkActiveFile, onAnalysisChanged: () => ({ dispose() {} }) },
  } as never, contribution => { contributions.push(contribution); return contribution; });
  const run = () => recorded.commandHandlers.get(AureliaCommand.CheckActiveFile)!({
    uri: "file:///other/queue.html", documentVersion: 42, finding: 0,
  });
  const picker = async (n = 0) => {
    await vi.waitFor(() => expect(recorded.quickPicks[n]?.visible).toBe(true));
    return recorded.quickPicks[n]!;
  };
  return { vscode, recorded, doc, peer, foreign, editor, watcher, sessions, session, sessionForUri, buffer,
    checkActiveFile, run, picker, progress, dispose: () => contributions.forEach(item => item.dispose()) };
}

test.each(["current", "watch", "withdraw", "new version", "changed key", "changed target", "switch", "retire", "dispose"])(
  "an explicit check re-proves a finding in the very same editor: %s", async mode => {
    const h = harness();
    const pending = h.run();
    const picker = await h.picker();
    expect(picker.title).toContain("app template");
    expect(picker.items).toMatchObject([
      { label: "Recheck", description: expect.stringContaining("shop"), detail: expect.stringContaining("1 other unsaved") },
      { label: "1:6 · Missing member price", detail: expect.stringContaining("price") },
    ]);
    if (mode === "retire") {
      h.session.incarnation++;
      h.sessions.fire();
    } else if (mode === "dispose") {
      h.dispose();
    } else if (mode === "switch") {
      h.recorded.fireActiveTextEditorChanged({ document: h.foreign });
    } else {
      h.checkActiveFile.mockImplementationOnce(async () => {
        if (mode === "watch") h.watcher.fireDelete(h.peer.uri);
        if (mode === "withdraw") return { status: "unowned", ...params, owners: [] };
        if (mode === "new version") h.doc.version++;
        if (mode === "changed key") return { ...checked, evidenceKey: "moved" };
        if (mode === "changed target") return { ...checked, uri: h.foreign.uri.toString() };
        return checked;
      });
      picker.accept(1);
    }
    await pending;
    expect(picker.visible).toBe(false);
    expect(h.checkActiveFile.mock.calls.every(([request]) => JSON.stringify(request) === JSON.stringify(params))).toBe(true);
    if (mode === "current") {
      expect(h.checkActiveFile).toHaveBeenCalledTimes(2);
      expect(h.editor.revealRange).toHaveBeenCalledOnce();
      expect(h.editor.selection).toMatchObject({ line: 0, start: 5, endLine: 0, end: 10 });
    } else {
      expect(h.editor.revealRange).not.toHaveBeenCalled();
      expect(h.editor.selection).toBeNull();
    }
  },
);

test.each(["watch", "active", "peer", "during request"])("withdraws obsolete entries and rechecks on demand: %s", async mode => {
  const h = harness();
  if (mode === "during request") h.checkActiveFile.mockImplementationOnce(async () => {
    h.watcher.fireChange(h.peer.uri);
    return checked;
  });
  const pending = h.run();
  const picker = await h.picker();
  if (mode === "watch") h.watcher.fireChange(h.peer.uri);
  if (mode === "active" || mode === "peer") {
    const file = mode === "active" ? h.doc : h.peer;
    file.version++;
    h.recorded.fireDocumentChanged(file);
  }
  expect(picker.title).toContain("changed");
  expect(picker.items).toHaveLength(1);
  expect(h.checkActiveFile).toHaveBeenCalledOnce();
  h.checkActiveFile.mockResolvedValueOnce({ ...checked, documentVersion: h.doc.version, count: 0, findings: [] });
  picker.accept(0);
  const next = await h.picker(1);
  expect(next.title).toContain("app template");
  expect((next.items as QuickPickItem[])[0]!.detail).toContain("0 findings");
  expect(h.checkActiveFile.mock.calls[1]?.[0]).toMatchObject({ documentVersion: h.doc.version });
  next.hide();
  await pending;
  expect(h.editor.revealRange).not.toHaveBeenCalled();
});

test.each([
  ["no owner", { status: "unowned", ...params, owners: [] }, "No Aurelia project"],
  ["overlap", { status: "ambiguous", ...params, owners: [owner, { ...owner, projectKey: "other" }] }, "Multiple projects"],
  ["failed", { status: "unavailable" }, "unavailable"],
  ["withdrawn", { status: "stale" }, "changed"],
] as const)("never certifies a negative answer as clean: %s", async (_name, value, title) => {
  const h = harness();
  h.checkActiveFile.mockResolvedValue(value);
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.title).toContain(title);
  expect(JSON.stringify(picker.items)).not.toContain("0 findings");
  if (value.status === "ambiguous") expect(picker.items).toMatchObject([
    { detail: "Not checked · 2 possible projects" },
    { label: "Show owning projects", detail: "shop · other" },
  ]);
  picker.hide();
  await pending;
});

test.each([
  ["unrepresented", { representation: "unrepresented", appResources: 0 }, "No template matched"],
  ["limited", { representation: "partial" }, "Limited"],
  ["shared", { sharedFiles: 1 }, "shared"],
  ["authoring", { appResources: 0, authoringResources: 1 }, "Authoring only"],
  ["unknown", { representation: "unknown", appResources: 0 }, "not established"],
] as const)("shows what participated, independently of admission: %s", async (_name, fields, title) => {
  const h = harness();
  h.checkActiveFile.mockResolvedValue({ ...checked, templateScope: { ...checked.templateScope, ...fields } });
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.title).toContain(title);
  if (_name === "authoring") expect(picker.placeholder).toContain("registers");
  expect(JSON.stringify(picker.items)).toContain("1 finding");
  picker.hide();
  await pending;
});

test("the same Worker-local key and filename still identify the actual root and role", async () => {
  const h = harness();
  h.vscode.workspace.workspaceFolders = ["east", "west"].map((side, index) => ({
    name: "shop", index, uri: h.vscode.Uri.parse(`file:///private/${side}/shop`),
  }));
  for (const [index, side] of ["east", "west"].entries()) {
    h.checkActiveFile.mockResolvedValue({ ...checked, owner: { ...owner, rootUri: `file:///private/${side}/shop` } });
    const pending = h.run();
    const picker = await h.picker(index);
    const [recheck] = picker.items as QuickPickItem[];
    expect(recheck?.description).toBe(`${side}/shop · queue.html · shop · template`);
    expect(recheck?.detail).toMatch(/1 other unsaved.*editor v3/u);
    expect(recheck?.alwaysShow).toBe(true);
    picker.hide();
    await pending;
  }
});

test("deeply colliding folder hints keep Explorer order without exposing private ancestors", async () => {
  const h = harness();
  h.vscode.workspace.workspaceFolders = ["east", "west"].map((side, index) => ({
    name: "shop", index, uri: h.vscode.Uri.parse(`file:///private/${side}/apps/shop`),
  }));
  h.checkActiveFile.mockResolvedValue({ ...checked, owner: { ...owner, rootUri: "file:///private/west/apps/shop" } });
  const pending = h.run();
  const picker = await h.picker();
  expect((picker.items as QuickPickItem[])[0]?.description).toBe("apps/shop (folder 2) · queue.html · shop · template");
  picker.hide();
  await pending;
});

test("unmatched template zero and unsaved workspace context stay distinct from a repair", async () => {
  const h = harness();
  h.checkActiveFile.mockResolvedValue({ ...checked, count: 0, findings: [],
    templateScope: { ...checked.templateScope, representation: "unrepresented", appResources: 0 } });
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.items).toMatchObject([{ detail: expect.stringMatching(/^No template checked · 1 other unsaved/u) }]);
  picker.hide();
  await pending;
});

test("an ambiguous check can explain the project paths without choosing a winner", async () => {
  const h = harness();
  h.vscode.workspace.workspaceFolders = [{ name: "work", index: 0, uri: h.vscode.Uri.parse("file:///private") }];
  const owners = [
    { ...owner, rootUri: "file:///private/north/apps/shop" },
    { ...owner, rootUri: "file:///private/south/apps/shop", role: "root-document" as const },
  ];
  h.checkActiveFile.mockResolvedValue({ status: "ambiguous", ...params, owners });
  const notice = vi.spyOn(h.vscode.window, "showInformationMessage");
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.items).toMatchObject([{ alwaysShow: true }, { detail: "north/apps/shop · south/apps/shop" }]);
  picker.accept(1);
  await pending;
  expect(notice).toHaveBeenCalledWith("Multiple projects own this file", {
    modal: true, detail: "north/apps/shop · queue.html · shop · template\nsouth/apps/shop · queue.html · shop · root document",
  });
  expect(h.editor.revealRange).not.toHaveBeenCalled();
});

test.each(["source", "elsewhere", "newer"])("only the applied unsaved exclusion is marked as a draft: %s", async mode => {
  const h = harness();
  const uri = "file:///repo/aurelia.project.json";
  const draft = h.buffer(mode === "elsewhere" ? "file:///repo/sub/aurelia.project.json" : uri, "jsonc", true);
  h.vscode.workspace.textDocuments.push(draft);
  h.checkActiveFile.mockResolvedValue({
    status: "unowned", ...params, owners: [],
    configuration: { projectKey: "shop", rootUri: owner.rootUri, applicationState: "applied",
      diagnosticCount: 0, unappliedSourceScope: false, excludedRoot: "views",
      source: { uri, range: null, documentVersion: mode === "newer" ? 2 : 3, contentRevision: "config" } },
  });
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.items).toMatchObject([
    { detail: "Not checked · Excluded by aurelia.project.json: views" },
    { label: "Open aurelia.project.json", description: mode === "source" ? "shop · unsaved settings" : "shop" },
  ]);
  picker.hide();
  await pending;
});

test.each(["current", "changed", "wrong project", "wrong bytes"])(
  "a rejected source setting is separate from the finding and its destination is revalidated: %s", async mode => {
    const h = harness();
    const settings = "file:///repo/aurelia.project.json";
    const target = h.buffer(settings, "jsonc");
    target.text = '{"version":1,"authoredSource":{}}';
    const source = { uri: settings, range: null, documentVersion: null, contentRevision: aureliaWorkspaceEditContentRevision(target.text) };
    const configuration = { rootUri: mode === "wrong project" ? "file:///another" : owner.rootUri,
      projectKey: "shop", source, applicationState: "rejected" as const, diagnosticCount: 1, unappliedSourceScope: true };
    h.checkActiveFile.mockResolvedValue({ ...checked, configuration });
    const open = vi.spyOn(h.vscode.workspace, "openTextDocument").mockResolvedValue(target);
    const show = vi.spyOn(h.vscode.window, "showTextDocument");
    const pending = h.run();
    const picker = await h.picker();
    expect(picker.title).toContain("Config rejected");
    expect(picker.items).toMatchObject([
      { label: "Recheck", detail: expect.stringContaining("1 finding") },
      { label: "Open aurelia.project.json", detail: expect.stringContaining("defaults in use") },
      { label: "1:6 · Missing member price" },
    ]);
    if (mode === "changed") h.checkActiveFile.mockResolvedValueOnce(checked);
    if (mode === "wrong bytes") target.text = '{"version":1}';
    picker.accept(1);
    await pending;
    expect(h.checkActiveFile).toHaveBeenCalledTimes(2);
    if (mode === "current") expect(show).toHaveBeenCalledWith(target, { preview: true });
    else {
      expect(show).not.toHaveBeenCalled();
      expect(h.recorded.infoMessages.at(-1)).toContain("changed");
      if (mode !== "wrong bytes") expect(open).not.toHaveBeenCalled();
    }
    expect(h.editor.revealRange).not.toHaveBeenCalled();
  },
);

test("a settings action is not a finding when the active file has none", async () => {
  const h = harness();
  const configuration = {
    projectKey: owner.projectKey, rootUri: owner.rootUri, applicationState: "rejected" as const,
    diagnosticCount: 1, unappliedSourceScope: true,
    source: { uri: "file:///repo/aurelia.project.json", documentVersion: null, range: null, contentRevision: "invalid" },
  };
  h.checkActiveFile.mockResolvedValue({ ...checked, count: 0, findings: [], configuration });
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.items).toMatchObject([{ label: "Recheck" }, { label: "Open aurelia.project.json" }]);
  expect(picker.placeholder).toContain("Configuration rejected");
  expect(picker.placeholder).not.toContain("Select a finding");
  picker.hide();
  await pending;
});

test("invisible unsaved changes and an absent service are not no-owner replies", async () => {
  const h = harness();
  h.peer.languageId = "plaintext";
  await h.run();
  expect(h.recorded.infoMessages.at(-1)).toContain("cannot see unsaved changes");
  h.sessionForUri.mockReturnValue(undefined);
  await h.run();
  expect(h.recorded.infoMessages.at(-1)).toContain("No active Aurelia service");
  expect(h.checkActiveFile).not.toHaveBeenCalled();
});

test("keeps the display cap, limited coverage and authoring-only sharing visible together", async () => {
  const h = harness();
  h.checkActiveFile.mockResolvedValue({
    ...checked, limits: ["Registration is incomplete."], count: 11,
    findings: Array.from({ length: 8 }, () => checked.findings[0]),
    templateScope: { ...checked.templateScope, representation: "partial", appResources: 0, authoringResources: 2, sharedFiles: 1 },
  });
  const pending = h.run();
  const picker = await h.picker();
  expect(picker.title).toMatch(/Limited.*8 of 11 shown.*Authoring only.*shared/u);
  expect(picker.placeholder).toContain("Registration is incomplete.");
  expect(picker.items).toHaveLength(9);
  picker.hide();
  await pending;
});

test.each(["switch", "supersede", "retire", "cancel"])("does not display an abandoned answer after %s", async mode => {
  const h = harness();
  let resolve!: (response: ActiveFileCheckResponse) => void;
  h.checkActiveFile.mockImplementationOnce(() => new Promise<ActiveFileCheckResponse>(done => { resolve = done; }));
  const first = h.run();
  await vi.waitFor(() => expect(h.checkActiveFile).toHaveBeenCalledOnce());
  if (mode === "switch") h.recorded.fireActiveTextEditorChanged({ document: h.foreign });
  if (mode === "cancel") h.progress.cancel();
  if (mode === "retire") {
    h.session.incarnation++;
    h.sessions.fire();
  }
  if (mode === "supersede") {
    const next = h.run();
    (await h.picker()).hide();
    await next;
  }
  resolve(checked);
  await first;
  expect(h.checkActiveFile.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.recorded.quickPicks).toHaveLength(mode === "supersede" ? 1 : 0);
  expect(h.recorded.infoMessages).toEqual([]);
  expect(h.editor.revealRange).not.toHaveBeenCalled();
});
