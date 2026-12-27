import { afterEach, expect, test, vi } from "vitest";
import { TemplateActivity } from "../../out/template-activity.js";
import type { VscodeApi } from "../../out/vscode-api.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

afterEach(() => vi.useRealTimers());

function fixture() {
  const { vscode, recorded } = createVscodeApi({
    workspaceFolders: [
      { name: "West", uri: "file:///work/west" },
      { name: "Disabled", uri: "file:///work/west/off" },
      { name: "East", uri: "file:///work/east" },
    ],
    openDocuments: ["west", "west/off", "east", "west-copy"].map(root => ({
      uri: `file:///work/${root}/app.html`, languageId: "html", text: "<level-meter>",
    })),
  });
  const api = vscode as unknown as VscodeApi;
  const [folder, disabled] = api.workspace.workspaceFolders!;
  const [west, off, east, copy] = vscode.workspace.textDocuments;
  const sessions = new api.EventEmitter<void>();
  const activity = new TemplateActivity(api, sessions.event);
  const activate = (document?: typeof west) => recorded.fireActiveTextEditorChanged(document && { document });
  const visible = () => recorded.statusItems.filter(s => !s.disposed && s.visible);
  const token = () => new api.CancellationTokenSource();
  const caller = token();
  const interest = token();
  let current = true;
  return {
    api, recorded, west, off, east, copy, vscode, visible, activate, sessions, caller, interest, activity,
    retire: () => { current = false; },
    start: () => activity.starting(folder, [disabled]),
    hover: (document = west) => activity.hover(document as never, caller.token, interest.token, () => current),
  };
}

test("startup follows just the active template in the starting scope without claiming readiness", () => {
  const { api, recorded, west, off, east, copy, start, activate, visible } = fixture();
  const create = vi.spyOn(api.window, "createStatusBarItem");
  activate(east);
  const status = start();
  expect(create).not.toHaveBeenCalled();
  activate(west);
  expect(create).toHaveBeenCalledWith("templateActivity", api.StatusBarAlignment.Right, 110);
  expect(visible()).toMatchObject([{
    text: "$(loading~spin) Starting Aurelia…", command: undefined,
    accessibilityInformation: { role: "status", label: "Aurelia is starting for workspace folder “West”." },
  }]);
  expect(visible()[0].tooltip).toContain("after startup");
  expect(visible()[0].tooltip).toContain("Trigger Suggest");
  for (const document of [off, east, copy, { ...west, languageId: "typescript" },
    ...[{ query: "diff" }, { fragment: "view" }, { authority: "other" }, { scheme: "git" }]
      .map(parts => ({ ...west, uri: { ...west.uri, ...parts } }))]) {
    activate(document);
    expect(visible()).toHaveLength(0);
    activate(west);
    expect(visible()).toHaveLength(1);
  }
  activate();
  expect(visible()).toHaveLength(0);
  status.dispose();
  activate(west);
  expect(recorded.statusItems.every(item => item.disposed)).toBe(true);
  expect(recorded.infoMessages).toHaveLength(0);
  expect(recorded.shownDocuments).toHaveLength(0);
});

test("duplicate folder labels use workspace order, not absolute paths", () => {
  const { west, vscode, start, activate, visible } = fixture();
  vscode.workspace.workspaceFolders![2].name = "  West\n";
  activate(west);
  const status = start();
  expect(visible()[0].tooltip).toContain("“West” (folder 1)");
  expect(visible()[0].tooltip).not.toContain("work/");
  status.dispose();
});

test("typing does not refresh the startup indicator; a change of language or presentation does", async () => {
  const { recorded, vscode, west, east, start, activate, visible } = fixture();
  activate(west);
  const status = start();
  const [item] = visible();
  const show = vi.spyOn(item, "show");
  recorded.fireDocumentChanged(west);
  recorded.fireDocumentClosed(east);
  recorded.fireDocumentOpened(east);
  expect(show).not.toHaveBeenCalled();
  expect(visible()).toEqual([item]);
  const plain = await vscode.languages.setTextDocumentLanguage(west, "plaintext");
  expect(visible()).toHaveLength(0);
  const current = await vscode.languages.setTextDocumentLanguage(plain, "aurelia-html");
  expect(visible()).toHaveLength(1);
  recorded.fireDocumentClosed(current);
  expect(visible()).toHaveLength(0);
  recorded.fireDocumentOpened(current);
  expect(visible()).toHaveLength(1);
  status.dispose();
  expect(visible()).toHaveLength(0);
});

test("a late event captured during startup cannot recreate the indicator after disposal", () => {
  const { api, recorded, west, start, activate } = fixture();
  const listen = vi.spyOn(api.window, "onDidChangeActiveTextEditor");
  const status = start();
  const callback = listen.mock.calls[0][0];
  status.dispose();
  activate(west);
  callback(api.window.activeTextEditor);
  expect(recorded.statusItems).toHaveLength(0);
});

test("a missing or failing presentation cannot block startup or a later healthy attempt", () => {
  const { api, recorded, west, start, activate } = fixture();
  activate(west);
  const fail = () => { throw new Error("host unavailable"); };
  const create = vi.spyOn(api.window, "createStatusBarItem").mockImplementationOnce(fail);
  const failed = start();
  activate(west);
  failed.dispose();
  expect(create).toHaveBeenCalledOnce();
  vi.spyOn(api.workspace, "onDidOpenTextDocument").mockImplementationOnce(fail);
  const partial = start();
  activate(west);
  partial.dispose();
  expect(create).toHaveBeenCalledOnce();
  const retry = start();
  const [item] = recorded.statusItems;
  expect(item.visible).toBe(true);
  const dispose = vi.spyOn(item, "dispose").mockImplementationOnce(fail);
  retry.dispose();
  retry.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  const healthy = start();
  expect(recorded.statusItems[1].visible).toBe(true);
  healthy.dispose();
  expect(recorded.statusItems[1].disposed).toBe(true);
});

test("fast and withdrawn hovers never draw; only a still-live template request earns the label", () => {
  vi.useFakeTimers();
  const h = fixture();
  h.activate(h.west);
  h.hover()!();
  vi.advanceTimersByTime(2_000);
  expect(h.recorded.statusItems).toHaveLength(0);
  const finish = h.hover()!;
  vi.advanceTimersByTime(1_499);
  expect(h.recorded.statusItems).toHaveLength(0);
  vi.advanceTimersByTime(1);
  expect(h.visible()).toMatchObject([{
    text: "Aurelia hover pending…", command: undefined, tooltip: undefined,
    accessibilityInformation: { role: "status", label: "Aurelia hover pending in the active editor." },
  }]);
  expect(h.hover(h.east)).toBeUndefined();
  expect(h.hover({ ...h.west, languageId: "typescript" })).toBeUndefined();
  h.recorded.fireDocumentChanged(h.east);
  h.recorded.fireDocumentClosed(h.east);
  h.sessions.fire();
  expect(h.visible()).toHaveLength(1);
  finish();
  expect(h.visible()).toHaveLength(0);
});

test.each(["caller", "interest", "session", "edit", "close", "early withdrawal"])(
  "a pending hover is withdrawn on %s without waiting for the server", reason => {
    vi.useFakeTimers();
    const h = fixture();
    h.activate(h.west);
    const finish = h.hover()!;
    if (reason !== "early withdrawal") {
      vi.advanceTimersByTime(2_000);
      expect(h.visible()).toHaveLength(1);
    }
    if (reason === "caller") h.caller.cancel();
    if (reason === "interest" || reason === "early withdrawal") h.interest.cancel();
    if (reason === "session") { h.retire(); h.sessions.fire(); }
    if (reason === "edit") { h.retire(); h.recorded.fireDocumentChanged(h.west); }
    if (reason === "close") h.recorded.fireDocumentClosed(h.west);
    expect(h.visible()).toHaveLength(0);
    h.activate(h.east);
    h.activate(h.west);
    vi.advanceTimersByTime(2_000);
    expect(h.visible()).toHaveLength(0);
    if (reason === "early withdrawal") expect(h.recorded.statusItems).toHaveLength(0);
    finish();
  },
);

test("neither a hidden startup ending nor a late older result removes another active request", () => {
  vi.useFakeTimers();
  const h = fixture();
  h.activate(h.west);
  const startup = h.start();
  h.activate(h.east);
  const old = h.hover(h.east)!;
  const newer = h.hover(h.east)!;
  vi.advanceTimersByTime(2_000);
  old();
  startup.dispose();
  expect(h.visible()).toMatchObject([{ text: "Aurelia hover pending…" }]);
  newer();
  expect(h.visible()).toHaveLength(0);
});

test("a faulty status host cannot hold the next request", () => {
  vi.useFakeTimers();
  const h = fixture();
  h.activate(h.west);
  const fail = () => { throw new Error("host unavailable"); };
  vi.spyOn(h.api.window, "createStatusBarItem").mockImplementationOnce(fail);
  h.hover();
  vi.advanceTimersByTime(2_000);
  expect(h.visible()).toHaveLength(0);
  expect(h.activity.hover(h.west as never, h.caller.token, h.interest.token, fail)).toBeUndefined();
  const finish = h.hover()!;
  vi.advanceTimersByTime(2_000);
  expect(h.visible()).toHaveLength(1);
  finish();
});
