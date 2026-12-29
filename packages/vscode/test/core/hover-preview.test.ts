import { afterEach, expect, test, vi } from "vitest";
import type { CancellationToken } from "vscode";
import { createMiddleware } from "../../out/client-middleware.js";
import { requestLocalPreview } from "../../out/core/local-preview.js";
import { TemplateActivity } from "../../out/template-activity.js";
import type { VscodeApi } from "../../out/vscode-api.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

vi.mock("../../out/core/local-preview.js", () => ({ requestLocalPreview: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

function fixture() {
  vi.useFakeTimers();
  const { vscode, recorded } = createVscodeApi({
    workspaceFolders: [{ name: "West", uri: "file:///west" }],
    openDocuments: [
      { uri: "file:///west/card.html", languageId: "html", text: "<price-card>" },
      { uri: "file:///west/price.ts", languageId: "typescript", text: "" },
      { uri: "file:///west/settings.json", languageId: "json", text: "{}" },
    ],
  });
  const api = vscode as unknown as VscodeApi;
  const [document, script, json] = vscode.workspace.textDocuments;
  Object.assign(json, { isDirty: false });
  const sessions = new api.EventEmitter<void>(), selection = new api.EventEmitter<unknown>();
  const blur = new api.EventEmitter<unknown>(), ranges = new api.EventEmitter<unknown>();
  const changes = new api.EventEmitter<unknown>();
  Object.assign(vscode.workspace, { onDidChangeTextDocument: changes.event });
  const point = new api.Position(0, 3);
  const end = new api.Position(0, document.text.length);
  const range = Object.assign(new api.Range(new api.Position(0, 1), new api.Position(0, 11)), {
    contains: () => true, isSingleLine: true, isEmpty: false, isEqual: () => true,
  });
  const styles: { disposed: boolean; dispose(): void; after?: unknown }[] = [];
  const create = (style: object) => {
    const handle = { ...style, disposed: false, dispose() { this.disposed = true; } };
    styles.push(handle);
    return handle;
  };
  Object.assign(document, { version: 1, lineAt: () => ({ text: document.text, range: { end } }), validateRange: () => range });
  const editor = { document, visibleRanges: [range], setDecorations: vi.fn() };
  recorded.fireActiveTextEditorChanged(editor);
  recorded.fireVisibleTextEditorsChanged([editor]);
  Object.assign(vscode.window, {
    onDidChangeWindowState: blur.event, onDidChangeTextEditorSelection: selection.event,
    onDidChangeTextEditorVisibleRanges: ranges.event, createTextEditorDecorationType: create,
  });
  const activity = new TemplateActivity(api, sessions.event);
  const source = () => new api.CancellationTokenSource();
  const caller = source(), interest = source();
  const answer = { range, summary: "Name match: PriceCard in price.ts", assumption: "Registration not checked." };
  const lookup = vi.mocked(requestLocalPreview).mockResolvedValue(answer);
  let live = true;
  const middleware = createMiddleware(api, {} as never, {
    client: {}, currentIncarnation: () => live ? 1 : null, templateActivity: activity, editorInterest: () => interest.token,
  } as never);
  const start = () => {
    let finish!: (value?: unknown) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    const send = vi.fn(() => pending);
    const result = middleware.provideHover!(document as never, point, caller.token, send as never);
    expect(send).toHaveBeenCalledOnce(); // No delay or gate on the real request.
    return { result, finish };
  };
  return {
    api, recorded, document, editor, json, caller, activity, lookup, answer, start, end,
    visible: () => recorded.statusItems.filter(s => !s.disposed && s.visible),
    styles: () => styles.filter(x => !x.disposed),
    stop: {
      cancel: () => caller.cancel(), blur: () => blur.fire({ focused: false }),
      move: () => selection.fire({ textEditor: editor }),
      scroll: () => { editor.visibleRanges = []; ranges.fire({ textEditor: editor }); },
      split: () => recorded.fireVisibleTextEditorsChanged([editor, { ...editor }]),
      away: () => recorded.fireActiveTextEditorChanged(undefined),
      policy: () => recorded.fireConfigurationChanged("aurelia"),
      topology: () => recorded.fireWorkspaceFoldersChanged(),
      reopen: () => { recorded.fireDocumentClosed(document); recorded.fireDocumentOpened(document); },
      dirtyPeer: () => changes.fire({ document: script, contentChanges: [{ text: "replacement" }] }),
      closedPeer: () => recorded.fireDocumentClosed(script),
      openedPeer: () => recorded.fireDocumentOpened(script),
      fileWatch: () => activity.preview.invalidate(),
      retired: () => { live = false; sessions.fire(); },
    },
  };
}

test("one current request lends a retractable hint, never a competing or sticky answer", async () => {
  const h = fixture();
  const { result, finish } = h.start();
  await vi.advanceTimersByTimeAsync(199);
  expect(h.lookup).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(h.visible()).toMatchObject([{ text: h.answer.summary, command: undefined,
    accessibilityInformation: { label: expect.stringContaining(h.answer.assumption), role: "status" } }]);
  expect(h.styles()[1]).toMatchObject({ after: { contentText: h.answer.summary } });
  expect(h.editor.setDecorations.mock.calls[1][1]).toEqual([new h.api.Range(h.end, h.end)]);
  h.recorded.fireDocumentClosed(h.json); // The host can inspect unrelated configuration during startup.
  await vi.advanceTimersByTimeAsync(18_000);
  expect(h.visible()).toMatchObject([{ text: h.answer.summary }]);
  const checked = { contents: ["OtherCard"] };
  finish(checked);
  expect(await result).toBe(checked);
  expect(h.styles()).toEqual([]);
  expect(h.visible()).toEqual([]);
  const warm = h.start();
  await vi.advanceTimersByTimeAsync(700);
  warm.finish(null);
  expect(await warm.result).toBeNull();
  expect(h.lookup).toHaveBeenCalledOnce();
});

test.each([
  "cancel", "blur", "move", "scroll", "split", "away", "policy", "topology",
  "reopen", "dirtyPeer", "closedPeer", "openedPeer", "fileWatch", "retired",
] as const)("withdraw on %s before and after the provider of local evidence returns", async reason => {
  for (const late of [false, true]) {
    const h = fixture();
    let release!: () => void;
    let token!: CancellationToken;
    h.lookup.mockImplementationOnce((_, __, ___, signal) => {
      token = signal;
      return new Promise(resolve => { release = () => resolve(h.answer); });
    });
    const { result, finish } = h.start();
    await vi.advanceTimersByTimeAsync(200);
    if (!late) {
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.styles()).toHaveLength(2);
    }
    h.stop[reason]();
    expect(token.isCancellationRequested).toBe(true);
    if (late) release();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.styles()).toEqual([]);
    expect(h.visible()).toEqual([]);
    finish(null);
    await result;
  }
});

test("expiry only removes the clue, not pending feedback or the ultimate answer", async () => {
  const h = fixture();
  const { result, finish } = h.start();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(h.styles()).toEqual([]);
  expect(h.visible()).toMatchObject([{ text: "Aurelia hover pending…" }]);
  finish({ contents: ["final"] });
  expect(await result).toMatchObject({ contents: ["final"] });
  expect(h.visible()).toEqual([]);
});

test("an older result cannot remove another request's hint", async () => {
  const h = fixture();
  const prior = h.start(), latest = h.start();
  await vi.advanceTimersByTimeAsync(220);
  prior.finish(null);
  await prior.result;
  expect(h.styles()).toHaveLength(2);
  latest.finish(null);
  await latest.result;
  expect(h.styles()).toEqual([]);
});

test.each(["$(link) misleading", "one\ntwo", "left\u202eright"])("reject non-plain display text", async summary => {
  const h = fixture();
  h.lookup.mockResolvedValueOnce({ ...h.answer, summary });
  const { finish, result } = h.start();
  await vi.advanceTimersByTimeAsync(220);
  expect(h.styles()).toEqual([]);
  expect(h.visible()).toEqual([]);
  finish(null);
  await result;
});
