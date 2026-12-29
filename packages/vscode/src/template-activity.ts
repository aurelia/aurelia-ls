import type { CancellationToken, Disposable, Event, StatusBarItem, TextDocument, WorkspaceFolder } from "vscode";
import { HOVER_NOTICE_MS, HoverPreview } from "./core/hover-preview.js";
import { TEMPLATE_LANGUAGE_IDS } from "./client-languages.js";
import type { VscodeApi } from "./vscode-api.js";
import { workspaceFolderContainsUri } from "./workspace-activation.js";

function release(owned: Disposable[]) {
  for (const resource of owned) {
    try { resource.dispose(); } catch { /* Optional feedback must not affect admission or delivery. */ }
  }
}

/** A single passive slot for the active template. A background startup ending
 * must not hide a different folder's live hover (or vice versa). */
export class TemplateActivity {
  #item?: StatusBarItem;
  #notice?: { owner: symbol; text: string; label: string; tooltip?: string };
  #local?: { text: string; label: string; tooltip: string };
  #withdrawHover?: () => void;
  readonly preview: HoverPreview;

  constructor(private readonly vscode: VscodeApi, private readonly sessionsChanged: Event<unknown>) {
    this.preview = new HoverPreview(vscode, sessionsChanged);
  }

  readonly showPreview = (summary: string, assumption: string): Disposable => {
    const label = "Aurelia preview. " + summary + ". " + assumption;
    const local = { text: summary, label, tooltip: label };
    this.#local = local;
    const close = () => {
      if (this.#local === local) {
        this.#local = undefined;
        this.#render();
      }
    };
    try { this.#render(); }
    catch (error) { close(); throw error; }
    return { dispose: close };
  };

  #show(owner: symbol, text: string, label: string, tooltip?: string) {
    if (this.#notice?.owner === owner) return;
    this.#notice = { owner, text, label, tooltip };
    this.#render();
  }

  #render() {
    const notice = this.#local ?? this.#notice;
    if (!notice) {
      const item = this.#item;
      this.#item = undefined;
      if (item) release([item]);
      return;
    }
    const { text, label, tooltip } = notice;
    // Sit to the left of the editor's line/column and language indicators.
    const item = this.#item ??= this.vscode.window.createStatusBarItem("templateActivity", this.vscode.StatusBarAlignment.Right, 110);
    item.name = "Aurelia Template Activity";
    item.text = text;
    item.accessibilityInformation = { label, role: "status" };
    item.tooltip = tooltip;
    item.show();
  }

  #hide(owner: symbol) {
    if (this.#notice?.owner !== owner) return;
    this.#notice = undefined;
    this.#render();
  }

  /** One session start, not a claim that the active file belongs to a project. */
  starting(folder: WorkspaceFolder, excludedFolders: readonly WorkspaceFolder[]): Disposable {
    const { window, workspace } = this.vscode;
    const owner = Symbol();
    const owned: Disposable[] = [];
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      release(owned);
      this.#hide(owner);
    };
    const update = (closed = false) => {
      if (disposed) return;
      try {
        const doc = window.activeTextEditor?.document;
        if (closed || !doc || doc.isClosed || !TEMPLATE_LANGUAGE_IDS.has(doc.languageId)
          || !workspaceFolderContainsUri(folder, doc.uri)
          || excludedFolders.some(excluded => workspaceFolderContainsUri(excluded, doc.uri))) {
          this.#hide(owner);
          return;
        }
        const name = (f: WorkspaceFolder) => f.name.replace(/\s+/gu, " ").trim();
        const duplicate = workspace.workspaceFolders?.some(other => other.index !== folder.index && name(other) === name(folder));
        const suffix = duplicate ? ` (folder ${folder.index + 1})` : "";
        const label = `Aurelia is starting for workspace folder “${name(folder)}”${suffix}.`;
        this.#show(owner, "$(loading~spin) Starting Aurelia…", label,
          label + "\nStill missing Aurelia help after startup? Move off the name and back."
          + "\nFor completions, close the list and run Trigger Suggest.");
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

  /** One admitted provider invocation through retries and conversion. The host
   * doesn't tell us whether this came from a pointer, command or keyboard. */
  hover(document: TextDocument, caller: CancellationToken, interest: CancellationToken, current: () => boolean) {
    const { workspace, window } = this.vscode;
    const owner = Symbol();
    const owned: Disposable[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const withdraw = () => {
      if (this.#withdrawHover !== withdraw) return;
      this.#withdrawHover = undefined;
      clearTimeout(timer);
      release(owned);
      this.#hide(owner);
    };
    const live = () => !caller.isCancellationRequested && !interest.isCancellationRequested
      && window.activeTextEditor?.document === document && current();
    try {
      if (!TEMPLATE_LANGUAGE_IDS.has(document.languageId) || !live()) return;
      this.#withdrawHover?.();
      this.#withdrawHover = withdraw;
      timer = setTimeout(() => {
        if (this.#withdrawHover !== withdraw) return;
        try {
          if (!live()) return withdraw();
          // Editor switch, activation policy changes and teardown revoke interest.
          owned.push(interest.onCancellationRequested(withdraw));
          owned.push(caller.onCancellationRequested(withdraw));
          owned.push(this.sessionsChanged(() => { if (!current()) withdraw(); }));
          owned.push(workspace.onDidCloseTextDocument(closed => { if (closed === document) withdraw(); }));
          owned.push(workspace.onDidChangeTextDocument(change => {
            if (change.document === document && !current()) withdraw();
          }));
          this.#show(owner, "Aurelia hover pending…", "Aurelia hover pending in the active editor.");
        } catch {
          withdraw();
        }
      }, HOVER_NOTICE_MS);
      timer.unref?.();
      return withdraw;
    } catch {
      withdraw();
      return;
    }
  }
}
