import path from "node:path";
import type { CancellationToken, Disposable, QuickPickItem, TextDocument } from "vscode";
import { AureliaSemanticSessionState } from "../../client-core.js";
import type { ClientContext } from "../../core/context.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";
import { resourceProjectRootScent } from "../resource-discovery/presentation.js";

const line = (value: string) => value.replace(/\s+/gu, " ").trim();

/** A key can be local to a Worker. Identify the root inside the visible workspace too. */
export function projectLabel(ctx: ClientContext, owner: { readonly rootUri: string; readonly projectKey: string }) {
  const { vscode } = ctx;
  const root = vscode.Uri.parse(owner.rootUri, true);
  const folders = vscode.workspace.workspaceFolders ?? [];
  const folder = folders.filter(item => workspaceFolderContainsUri(item, root))
    .sort((a, b) => b.uri.path.length - a.uri.path.length)[0];
  if (!folder) return line(owner.projectKey);
  const nested = path.relative(folder.uri.fsPath, root.fsPath).replaceAll("\\", "/");
  const aliases = folders.filter(item => item.name === folder.name);
  let name = folder.name;
  if (aliases.length > 1) {
    const peers = aliases.map(item => item.uri.toString());
    name = resourceProjectRootScent(folder.uri.toString(), peers);
    // Keep the Explorer's folder number if even the two-part hints collide, rather than
    // disclosing ever longer private parent paths outside the open workspace.
    if (peers.filter(peer => resourceProjectRootScent(peer, peers) === name).length > 1) {
      name += ` (folder ${folder.index + 1})`;
    }
  }
  return line(nested && folders.length === 1 ? nested : [name, nested].filter(Boolean).join("/"));
}

export interface ReviewChoices<Choice extends QuickPickItem> {
  readonly title: string;
  readonly placeholder: string;
  readonly items: readonly Choice[];
  /** Keyboard equivalent is also an item in the list. */
  readonly back?: Choice;
}

/** Remove obsolete ranges even while the picker is open. Never force a
 * background read on a file event or carry the result to another tab. */
export function pickReview<Choice extends QuickPickItem>(
  ctx: ClientContext, document: TextDocument, token: CancellationToken,
  watch: { onDidChange(listener: () => void): Disposable },
  initial: ReviewChoices<Choice>, withdrawn: ReviewChoices<Choice>,
): Promise<Choice | undefined> {
  const { vscode } = ctx;
  const picker = vscode.window.createQuickPick<Choice>();
  let back: Choice | undefined;
  picker.matchOnDetail = true;
  picker.matchOnDescription = true;
  const show = (model: ReviewChoices<Choice>) => {
    back = model.back;
    picker.buttons = back ? [vscode.QuickInputButtons.Back] : [];
    picker.title = model.title;
    picker.placeholder = model.placeholder;
    picker.value = "";
    picker.items = model.items;
  };
  return new Promise<Choice | undefined>(resolve => {
    const subs: Disposable[] = [];
    let closed = false;
    const finish = (choice?: Choice) => {
      if (closed) return;
      closed = true;
      for (const sub of subs) sub.dispose();
      picker.dispose();
      resolve(choice);
    };
    subs.push(picker.onDidAccept(() => finish(picker.selectedItems[0])),
      picker.onDidTriggerButton(button => { if (back && button === vscode.QuickInputButtons.Back) finish(back); }),
      picker.onDidHide(() => finish()), token.onCancellationRequested(() => finish()),
      vscode.window.onDidChangeActiveTextEditor(editor => { if (editor?.document !== document) finish(); }));
    show(initial);
    subs.push(watch.onDidChange(() => { if (!closed) show(withdrawn); }));
    picker.show();
  });
}

/** A palette can open before the workspace client is ready. Never hide the command on that snapshot. */
export async function explainInactiveReview(ctx: ClientContext, document: TextDocument, token: CancellationToken) {
  const { vscode } = ctx;
  const state = ctx.languageClient.semanticSessionStateForUri(document.uri);
  const reason = state === AureliaSemanticSessionState.Transitioning ? "The Aurelia service is changing. Try again once it starts."
    : state === AureliaSemanticSessionState.Unavailable ? "The Aurelia service is unavailable for this file."
    : "No active Aurelia service for this file. Check the workspace folder and aurelia.activationMode.";
  const output = "Open Aurelia Output";
  const picked = await vscode.window.showInformationMessage(reason, output);
  if (picked === output && !token.isCancellationRequested && vscode.window.activeTextEditor?.document === document) {
    ctx.logger.show(true);
  }
}
