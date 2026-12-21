import type { CancellationToken, Disposable, QuickPickItem } from "vscode";
import { expect, test, vi } from "vitest";
import {
  aureliaWorkspaceEditContentRevision as revision,
  type BindingInspection, type BindingInspectionResponse, type CursorReviewParams,
} from "@aurelia-ls/language-server/protocol";
import { UserCommandsFeature } from "../../../out/features/commands/user-commands.js";
import { AureliaCommand } from "../../../out/product-contract.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createTestServices } from "../../helpers/test-helpers.js";
import { createVscodeApi, stubExtensionContext } from "../../helpers/vscode-stub.js";

const projectRootUri = "file:///repo/alerts";
const uri = projectRootUri + "/app.html";
const html = '<input type="checkbox" checked.bind="selected" model.bind="item">';
const script = "selected = [1];";
const path = projectRootUri + "/app.ts";
const pos = (character: number) => ({ line: 0, character });
const params = { uri, documentVersion: 3, position: pos(html.indexOf("selected")) };
const location = (token: string) => ({
  uri, documentVersion: 3, contentRevision: revision(html),
  range: { start: pos(html.indexOf(token)), end: pos(html.indexOf(token) + token.length) },
});
const review: BindingInspection = {
  ...params, status: "review", projectKey: "app", projectRootUri, evidenceKey: "a",
  attribute: "checked.bind", control: "checkbox", direction: "two-way", effect: "array-membership", sourceName: "selected",
  valueName: "item",
  summary: "Updates the existing array in place.", detail: "No setter call.", converters: [],
  sourceType: "number[]", valueType: "number", matcher: null,
  binding: location("checked.bind"), expression: location("selected"), supplier: location("item"),
  declaration: { uri: path, contentRevision: revision(script), documentVersion: null, range: { start: pos(0), end: pos(8) } },
};

function harness(answer: BindingInspectionResponse = review) {
  const { vscode, recorded } = createVscodeApi({ workspaceFolders: [{ uri: "file:///repo", name: "work" }] });
  const api = vscode as unknown as VscodeApi;
  const buffer = (name: string, text: string, languageId: string) => ({
    uri: vscode.Uri.parse(name), languageId, text, isDirty: false, version: 3, isClosed: false,
    getText() { return this.text; },
  });
  const doc = buffer(uri, html, "html");
  const peer = buffer(path, script, "typescript");
  const selection = { active: pos(params.position.character + 8), start: pos(params.position.character) };
  const editor = { document: doc, selection, selections: [selection] };
  const watcher = vscode.workspace.createFileSystemWatcher("**/*");
  const sessions = new vscode.EventEmitter<void>();
  const cursor = new vscode.EventEmitter<{ textEditor: typeof editor }>();
  const session = { workspace: { key: "work" }, folder: { uri: vscode.Uri.parse("file:///repo") },
    client: {}, incarnation: 1, fileEvents: [watcher] };
  const sessionForUri = (uri: unknown) => String(uri).startsWith("file:///repo/") ? session : undefined;
  const request = vi.fn(async (_params: CursorReviewParams, _token: CancellationToken) => answer);
  const progress = new vscode.CancellationTokenSource();
  const open = vi.fn(async () => peer);
  const show = vi.spyOn(vscode.window, "showTextDocument");
  const message = vi.fn((_label: string, _options?: { detail?: string }) => undefined);
  const write = vi.fn();
  Object.assign(vscode, { ProgressLocation: { Notification: 15 } });
  Object.assign(vscode.window, {
    activeTextEditor: editor, onDidChangeTextEditorSelection: cursor.event, showInformationMessage: message,
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  Object.assign(vscode.workspace, { textDocuments: [doc, peer], openTextDocument: open, applyEdit: write,
    asRelativePath: (u: { path: string }) => u.path.slice(6) });
  const { errors, logger } = createTestServices(api);
  const contributions: Disposable[] = [];
  UserCommandsFeature.activate({
    vscode: api, extension: stubExtensionContext(vscode), errors, logger,
    languageClient: { sessions: [], sessionForUri, onDidChangeSessions: sessions.event },
    lsp: { inspectBinding: request, onAnalysisChanged: () => ({ dispose() {} }) },
  } as never, contribution => { contributions.push(contribution); return contribution; });
  const run = () => recorded.commandHandlers.get(AureliaCommand.InspectBinding)!({
    uri: "file:///untrusted/input.html", selection: pos(0), source: { uri: "file:///elsewhere/app.ts" },
  });
  const picker = async (n = 0) => {
    await vi.waitFor(() => expect(recorded.quickPicks[n]?.visible).toBe(true));
    const pick = recorded.quickPicks[n]!;
    return { pick, items: pick.items as readonly QuickPickItem[] };
  };
  return { request, run, picker, open, show, write, message, doc, peer, session, sessions, cursor, editor, recorded };
}

test.each(["current", "new evidence", "changed explanation", "wrong project", "wrong bytes"])(
  "Inspect Binding rereads the displayed input and guards the destination: %s", async mode => {
    const h = harness();
    h.doc.isDirty = true;
    const pending = h.run();
    const { pick, items } = await h.picker();
    expect(pick.title).toMatch(/checked\.bind.*selected.*alerts.*unsaved/u);
    expect(items[0]).toMatchObject({ label: review.summary, description: "Two-way", detail: review.detail });
    expect(items.some(item => item.label.includes("matcher"))).toBe(false);
    expect(items.some(item => item.label === "Go to supplied value · item")).toBe(true);
    if (mode === "new evidence") h.request.mockResolvedValueOnce({ ...review, evidenceKey: "b" });
    if (mode === "changed explanation") h.request.mockResolvedValueOnce({ ...review, detail: "This value may change." });
    if (mode === "wrong project") h.request.mockResolvedValueOnce({ ...review, projectRootUri: "file:///repo/elsewhere" });
    if (mode === "wrong bytes") h.peer.text = "selected = [];";
    pick.accept(items.findIndex(item => item.label === "Go to declaration"));
    if (mode !== "current") {
      const stale = await h.picker(1);
      expect(stale.items).toMatchObject([{ label: "Recheck Binding" }]);
      stale.pick.hide();
    }
    await pending;
    expect(h.request.mock.calls[0]?.[0]).toEqual(params);
    if (mode === "current") {
      expect(h.request.mock.calls.map(([p]) => p)).toEqual([params, params]);
      expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true, selection: review.declaration!.range });
    } else expect(h.show).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  },
);

test("cursor movement withdraws the visible answer; recheck uses the new cursor", async () => {
  const h = harness();
  const pending = h.run();
  const { pick } = await h.picker();
  h.editor.selection.active.character = 1;
  h.editor.selection.start.character = 1;
  h.cursor.fire({ textEditor: h.editor });
  expect(pick.items).toMatchObject([{ label: "Recheck Binding" }]);
  h.request.mockResolvedValueOnce({ status: "not-at-binding" });
  pick.accept(0);
  await pending;
  expect(h.request.mock.calls.at(-1)?.[0].position).toEqual(pos(1));
  expect(h.message.mock.calls.at(-1)?.[0]).toMatch(/no single form binding/iu);
  expect(h.open).not.toHaveBeenCalled();
});

test("service retirement cancels the visible inspection, without a new picker or an edit", async () => {
  const h = harness();
  const pending = h.run();
  const { pick } = await h.picker();
  h.session.incarnation++;
  h.sessions.fire();
  await pending;
  expect(pick.visible).toBe(false);
  expect(h.recorded.quickPicks).toHaveLength(1);
  expect(h.open).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
});

test("the inspected collection leads to its getter, not just the skipped setter or a duplicate source", async () => {
  const getter = { ...review.declaration!, range: { start: pos(1), end: pos(9) } };
  const h = harness({ ...review, getter, setter: review.declaration, matcher: location("item"), matcherName: "same" });
  const pending = h.run();
  const { pick, items } = await h.picker();
  expect(items.map(row => row.label)).toEqual([
    review.summary, "Go to getter", "Go to setter", "Go to supplied value · item", "Go to matcher · same", "Recheck Binding",
  ]);
  pick.accept(1);
  await pending;
  expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true, selection: getter.range });
});

test("distinguishes an assigned converter result from mutation of a converted collection", async () => {
  const converted: BindingInspection = {
    ...review, sourceName: "lead", control: "select", attribute: "value.bind", effect: "assignment",
    converters: ["minutes"], converter: review.declaration, controlText: true,
    destinationType: "number", writeType: "number", reverseMethod: "present", fromView: review.declaration, supplier: null,
    summary: "Selection updates lead through minutes.", detail: null,
  };
  const h = harness(converted);
  const pending = h.run();
  const { pick, items } = await h.picker();
  expect(items[1]?.label).toBe("Go to fromView · minutes");
  pick.accept(0);
  await pending;
  expect(h.message.mock.calls.at(-1)?.[1]?.detail).toContain(
    "From control: text\nConverter: minutes.fromView\nResult type: number\nDestination · lead: number");
  const clock = harness({
    ...converted, converters: ["clock"], reverseMethod: "absent", fromView: null, textWrite: true,
    summary: "'clock' has no fromView. Writes text to 'lead'.", mismatch: true, writeType: "string",
    detail: "'lead' expects number.",
  });
  const omitted = clock.run();
  const bad = await clock.picker();
  expect(bad.pick.title).toContain("Type mismatch");
  expect(bad.items[0]?.detail).toContain("expects number");
  expect(bad.items[1]?.label).toBe("Go to converter · clock");
  bad.pick.accept(0);
  await omitted;
  const detail = clock.message.mock.calls.at(-1)?.[1]?.detail;
  expect(detail).toContain("From control: text\nConverter: clock (no fromView)\nDestination · lead: number");
  expect(detail).not.toContain("Result type");
  const detached = harness({ ...review, converters: ["copy"], converter: review.declaration });
  const other = detached.run();
  const copy = await detached.picker();
  expect(copy.items[1]?.label).toBe("Go to converter · copy");
  expect(copy.items.some(item => item.label.includes("fromView"))).toBe(false);
  copy.pick.hide();
  await other;
});
