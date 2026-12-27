import type { Disposable, StatusBarItem, WorkspaceFolder } from "vscode";
import { TEMPLATE_LANGUAGE_IDS } from "./client-languages.js";
import type { VscodeApi } from "./vscode-api.js";
import { workspaceFolderContainsUri } from "./workspace-activation.js";

/** One session start, not a claim that the active file belongs to a project. */
export function startTemplateStatus(
  vscode: VscodeApi,
  folder: WorkspaceFolder,
  excludedFolders: readonly WorkspaceFolder[],
): Disposable {
  const { window, workspace } = vscode;
  const owned: Disposable[] = [];
  let item: StatusBarItem | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const resource of owned) {
      try { resource.dispose(); } catch { /* Presentation must not interfere with admission. */ }
    }
  };
  const update = (closed = false) => {
    if (disposed) return;
    try {
      const doc = window.activeTextEditor?.document;
      if (closed || !doc || doc.isClosed || !TEMPLATE_LANGUAGE_IDS.has(doc.languageId)
        || !workspaceFolderContainsUri(folder, doc.uri)
        || excludedFolders.some(excluded => workspaceFolderContainsUri(excluded, doc.uri))) {
        item?.hide();
        return;
      }
      if (!item) {
        // Sit to the left of the editor's line/column and language indicators.
        item = window.createStatusBarItem("templateStartup", vscode.StatusBarAlignment.Right, 110);
        owned.push(item);
        item.name = "Aurelia Template Startup";
        item.text = "$(loading~spin) Starting Aurelia…";
        const label = `Aurelia is starting for the active editor’s folder, “${folder.name}”.`;
        item.accessibilityInformation = { label, role: "status" };
        item.tooltip = label + "\nStill missing Aurelia help after startup? Move off the name and back."
          + "\nFor completions, close the list and run Trigger Suggest.";
      }
      item.show();
    } catch {
      dispose();
    }
  };
  try {
    owned.push(window.onDidChangeActiveTextEditor(() => update()));
    // Language changes close and reopen a document without necessarily switching tabs.
    owned.push(workspace.onDidOpenTextDocument(doc => {
      if (doc === window.activeTextEditor?.document) update();
    }));
    owned.push(workspace.onDidCloseTextDocument(doc => {
      if (doc === window.activeTextEditor?.document) update(true);
    }));
    update();
  } catch {
    dispose();
  }
  return { dispose };
}
