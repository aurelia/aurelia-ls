import { expect, test, vi } from "vitest";
import { startTemplateStatus } from "../../out/template-startup-status.js";
import type { VscodeApi } from "../../out/vscode-api.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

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
  return {
    api, recorded, west, off, east, copy, vscode,
    start: () => startTemplateStatus(api, folder, [disabled]),
  };
}

test("startup follows just the active template in the starting scope without claiming readiness", () => {
  const { api, recorded, west, off, east, copy, start } = fixture();
  const create = vi.spyOn(api.window, "createStatusBarItem");
  const activate = recorded.fireActiveTextEditorChanged;
  activate({ document: east });
  const status = start();
  expect(create).not.toHaveBeenCalled();
  activate({ document: west });
  expect(create).toHaveBeenCalledWith("templateStartup", api.StatusBarAlignment.Right, 110);
  const [item] = recorded.statusItems;
  expect(item).toMatchObject({
    text: "$(loading~spin) Starting Aurelia…", visible: true, command: undefined,
    accessibilityInformation: { role: "status", label: "Aurelia is starting for the active editor’s folder, “West”." },
  });
  expect(item.tooltip).toContain("after startup");
  expect(item.tooltip).toContain("Trigger Suggest");
  for (const document of [off, east, copy, { ...west, languageId: "typescript" },
    ...[{ query: "diff" }, { fragment: "view" }, { authority: "other" }, { scheme: "git" }]
      .map(parts => ({ ...west, uri: { ...west.uri, ...parts } }))]) {
    activate({ document });
    expect(item.visible).toBe(false);
    activate({ document: west });
    expect(item.visible).toBe(true);
  }
  activate(undefined);
  expect(item.visible).toBe(false);
  status.dispose();
  activate({ document: west });
  expect(item.disposed).toBe(true);
  expect(item.visible).toBe(false);
  expect(create).toHaveBeenCalledOnce();
  expect(recorded.infoMessages).toHaveLength(0);
  expect(recorded.shownDocuments).toHaveLength(0);
});

test("typing does not refresh the indicator; a change of language or presentation does", async () => {
  const { recorded, vscode, west, east, start } = fixture();
  recorded.fireActiveTextEditorChanged({ document: west });
  const status = start();
  const [item] = recorded.statusItems;
  expect(item.visible).toBe(true);
  const show = vi.spyOn(item, "show");
  const hide = vi.spyOn(item, "hide");
  recorded.fireDocumentChanged(west);
  recorded.fireDocumentClosed(east);
  recorded.fireDocumentOpened(east);
  expect(show).not.toHaveBeenCalled();
  expect(hide).not.toHaveBeenCalled();
  const plain = await vscode.languages.setTextDocumentLanguage(west, "plaintext");
  expect(item.visible).toBe(false);
  const current = await vscode.languages.setTextDocumentLanguage(plain, "aurelia-html");
  expect(item.visible).toBe(true);
  recorded.fireDocumentClosed(current);
  expect(item.visible).toBe(false);
  recorded.fireDocumentOpened(current);
  expect(item.visible).toBe(true);
  status.dispose();
  expect(item.disposed).toBe(true);
  expect(recorded.statusItems).toHaveLength(1);
});

test("a late event captured during startup cannot recreate the indicator after disposal", () => {
  const { api, recorded, west, start } = fixture();
  const listen = vi.spyOn(api.window, "onDidChangeActiveTextEditor");
  const status = start();
  const callback = listen.mock.calls[0][0];
  status.dispose();
  recorded.fireActiveTextEditorChanged({ document: west });
  callback(api.window.activeTextEditor);
  expect(recorded.statusItems).toHaveLength(0);
});

test("a missing or failing presentation cannot block startup or a later healthy attempt", () => {
  const { api, recorded, west, east, start } = fixture();
  const activate = recorded.fireActiveTextEditorChanged;
  activate({ document: west });
  const fail = () => { throw new Error("host unavailable"); };
  const create = vi.spyOn(api.window, "createStatusBarItem").mockImplementationOnce(fail);
  const failed = start();
  activate({ document: west });
  failed.dispose();
  expect(create).toHaveBeenCalledOnce();
  vi.spyOn(api.workspace, "onDidOpenTextDocument").mockImplementationOnce(fail);
  const partial = start();
  activate({ document: west });
  partial.dispose();
  expect(create).toHaveBeenCalledOnce();
  const retry = start();
  const [item] = recorded.statusItems;
  expect(item.visible).toBe(true);
  const dispose = vi.spyOn(item, "dispose").mockImplementationOnce(fail);
  vi.spyOn(item, "hide").mockImplementationOnce(fail);
  activate({ document: east });
  expect(dispose).toHaveBeenCalledOnce();
  retry.dispose();
  expect(dispose).toHaveBeenCalledOnce();
  const healthy = start();
  activate({ document: west });
  expect(recorded.statusItems[1].visible).toBe(true);
  healthy.dispose();
  expect(recorded.statusItems[1].disposed).toBe(true);
});
