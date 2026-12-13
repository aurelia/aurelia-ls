import { randomUUID } from "node:crypto";
import type { ProtocolWorkspaceEdit, RenamePreparation } from "@aurelia-ls/language-server/protocol";
import type { CancellationToken, CancellationTokenSource, QuickPickItem } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import type { VscodeApi } from "../../vscode-api.js";
import { assertWorkspaceEditTransactionCurrent } from "../../workspace-edit-versions.js";
import { assertRenamePlan } from "../rename/native-rename.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";

const scheme = "aurelia-rename-preview";
const changed = "The source, rename targets or project inputs changed. Run Preview Rename again.";
const unavailable = "Place the cursor on an Aurelia symbol in a project template or script.";
const cancelled = "No rename was applied.";
type FilePreview = { name: string; before: string; after: string };
type Item = QuickPickItem & (
  | { action: "apply" | "aliases" | "separator" }
  | { action: "diff"; file: FilePreview; line: number }
);

/** Render exactly the validated text edits, never a spelling search or a second rename planner. */
function previewItems(vscode: VscodeApi, edit: ProtocolWorkspaceEdit, sources: ReadonlyMap<string, string>) {
  const items: Item[] = [];
  let count = 0;
  for (const change of edit.documentChanges ?? []) {
    if (!("textDocument" in change)) throw new Error(changed);
    const uri = change.textDocument.uri;
    const before = sources.get(uri);
    if (before == null) throw new Error(changed);
    const name = vscode.workspace.asRelativePath(vscode.Uri.parse(uri, true), true);
    const starts = [0];
    for (const match of before.matchAll(/\r\n?|\n/gu)) starts.push(match.index + match[0].length);
    const edits = change.edits.map(edit => {
      if (!("newText" in edit)) throw new Error(changed);
      const { start, end } = edit.range;
      return {
        start: starts[start.line]! + start.character, end: starts[end.line]! + end.character,
        position: start, newText: edit.newText,
      };
    }).sort((a, b) => a.start - b.start);
    const parts: string[] = [];
    let offset = 0;
    for (const row of edits) {
      parts.push(before.slice(offset, row.start), row.newText);
      offset = row.end;
    }
    const file = { name, before, after: parts.join("") + before.slice(offset) };
    items.push({ action: "separator", kind: vscode.QuickPickItemKind.Separator, label: name });
    for (const { start, end, position, newText } of edits) {
      const line = position.line;
      items.push({
        action: "diff", file, line,
        label: `${before.slice(start, end)} → ${newText}`,
        description: `Line ${line + 1}, column ${position.character + 1}`,
        detail: before.slice(starts[line], starts[line + 1]).trim(),
      });
      count++;
    }
  }
  const summary = `${count} replacement${count === 1 ? "" : "s"} in ${sources.size} file${sources.size === 1 ? "" : "s"}`;
  const aliases = edit.aureliaRename?.preservedAliases;
  const preserved = aliases?.total
    ? `Keeping ${aliases.total} explicit public alias use${aliases.total === 1 ? "" : "s"} unchanged: ${aliases.examples.join(", ")}`
    : undefined;
  if (preserved) items.unshift({ action: "aliases", label: "Public names stay unchanged", detail: preserved });
  items.unshift({ action: "apply", label: "Apply All Changes", description: summary,
    detail: "Select a replacement below to compare the whole file first." });
  return { items, summary, preserved };
}

/** Both sides are read-only snapshots, so inspecting a diff never opens a closed edit target. */
export function createRenamePreview(ctx: ClientContext, own: OwnContribution) {
  const { vscode } = ctx;
  const snapshots = new Map<string, string>();
  own(vscode.workspace.registerTextDocumentContentProvider(scheme, {
    provideTextDocumentContent: uri => snapshots.get(uri.toString()),
  }));
  const compare = async (file: FilePreview, line: number, token: CancellationToken) => {
    const id = randomUUID();
    const snapshot = (side: "before" | "after") => {
      const uri = vscode.Uri.parse(`${scheme}:/${id}/${side}/${encodeURIComponent(file.name.split(/[\\/]/u).at(-1)!)}`, true);
      snapshots.set(uri.toString(), file[side]);
      return uri;
    };
    const before = snapshot("before");
    const after = snapshot("after");
    const origin = vscode.window.activeTextEditor;
    const subscriptions: { dispose(): void }[] = [];
    const closed = new Promise<void>(resolve => {
      subscriptions.push(token.onCancellationRequested(() => resolve()));
      subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(event => {
        if (event.closed.some(tab => tab.input instanceof vscode.TabInputTextDiff
          && tab.input.original.toString() === before.toString() && tab.input.modified.toString() === after.toString())) resolve();
      }));
    });
    try {
      await vscode.commands.executeCommand("vscode.diff", before, after, `Rename · ${file.name} · Close preview to continue`, {
        viewColumn: vscode.ViewColumn.Active, preserveFocus: false, preview: false,
        selection: new vscode.Range(line, 0, line, 0),
      });
      await closed;
      if (origin && !origin.document.isClosed && !token.isCancellationRequested) {
        await vscode.window.showTextDocument(origin.document, { viewColumn: origin.viewColumn, preserveFocus: false });
      }
    } finally {
      for (const subscription of subscriptions) subscription.dispose();
      snapshots.delete(before.toString());
      snapshots.delete(after.toString());
    }
  };
  return projectReviewCommand(ctx, own, "Could not preview this rename. Check Aurelia Output.", async cancellation => {
    try {
      return await previewRename(ctx, cancellation, compare);
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        const reason = error instanceof Error ? error.message : String(error);
        await vscode.window.showWarningMessage(`Aurelia rename blocked: ${reason}`);
      }
      return false;
    }
  });
}

async function previewRename(
  ctx: ClientContext, cancellation: CancellationTokenSource,
  compare: (file: FilePreview, line: number, token: CancellationToken) => Promise<void>,
): Promise<boolean> {
  const { vscode, lsp, languageClient } = ctx;
  const { token } = cancellation;
  const editor = vscode.window.activeTextEditor;
  const session = projectReviewSession(ctx, cancellation, "Checking Aurelia rename");
  if (!editor || !session) throw new Error(unavailable);
  const { document } = editor;
  const owner = languageClient.sessionForUri(document.uri);
  if (!owner) throw new Error(unavailable);
  const { uri, documentVersion } = session.params;
  const { line, character } = editor.selection.active;
  const position = { line, character };
  const script = ["typescript", "typescriptreact", "javascript", "javascriptreact"].includes(document.languageId);
  if (!script && document.languageId !== "html" && document.languageId !== "aurelia-html") throw new Error(unavailable);
  const readScript = async (name?: string) => {
    const answer = await lsp.renameFromTs(uri, position, name, token, documentVersion);
    if (answer.status === "not-applicable") throw new Error("No Aurelia rename here. Use F2 for ordinary script symbols.");
    if (answer.status === "blocked" || answer.status === "refused") throw new Error(answer.message);
    if (answer.candidateCount) throw new Error("Unresolved references prevent a complete rename.");
    return answer;
  };
  const prepare = async (): Promise<RenamePreparation | null> => {
    if (!script) return lsp.prepareTemplateRename(uri, position, token);
    const answer = await readScript();
    return answer.status === "available" ? answer : null;
  };
  const initial = await session.read(prepare);
  if (!session.current()) throw new Error(changed);
  if (!initial?.selectionKey) throw new Error(unavailable);
  const newName = await vscode.window.showInputBox({
    title: "Aurelia: Preview Rename", prompt: `New name for ${initial.placeholder}`,
    value: initial.placeholder, valueSelection: [0, initial.placeholder.length],
    validateInput: value => !value.trim() || value === initial.placeholder ? "Enter a different name." : undefined,
  }, token);
  if (!newName || newName === initial.placeholder) return false;
  if (!session.current()) throw new Error(changed);

  const readPlan = async () => {
    if (!script) return lsp.renameTemplate(uri, position, newName, token);
    const answer = await readScript(newName);
    return answer.status === "success" ? answer.workspaceEdit : null;
  };
  const edit = await session.read(readPlan);
  if (!session.current() || !edit) throw new Error(changed);
  assertRenamePlan(initial.selectionKey, edit, edit);
  const sources = await assertWorkspaceEditTransactionCurrent(vscode, edit, changed);
  for (const key of sources.keys()) {
    if (languageClient.sessionForUri(key)?.client !== owner.client) throw new Error(changed);
  }
  const { items, summary, preserved } = previewItems(vscode, edit, sources);
  const title = `Aurelia · Rename ${initial.placeholder} → ${newName}`;
  // Keep the original open targets, not just a version number which may repeat after reopening.
  const opened = new Map(vscode.workspace.textDocuments.filter(doc =>
    languageClient.sessionForUri(doc.uri)?.client === owner.client).map(doc => [doc, doc.version]));
  const stillCurrent = () => session.current() && [...opened].every(([doc, version]) => !doc.isClosed && version === doc.version);
  while (stillCurrent()) {
    const item = await vscode.window.showQuickPick(items, {
      title, placeHolder: "Review file diffs or apply the complete rename", matchOnDetail: true, matchOnDescription: true,
    }, token);
    if (!item || token.isCancellationRequested) return false;
    if (!stillCurrent()) throw new Error(changed);
    if (item.action === "diff") {
      await compare(item.file, item.line, token);
      continue;
    }
    if (item.action !== "apply") continue;
    const confirm = { title: "Apply Rename" };
    const choice = await vscode.window.showWarningMessage(
      `Apply rename ${initial.placeholder} → ${newName}?`,
      { modal: true, detail: [summary, preserved, "Aurelia will recheck this plan and apply all changes in one undo step."].filter(Boolean).join("\n\n") },
      confirm,
    );
    if (!choice) return false;
    if (!stillCurrent()) throw new Error(changed);
    const converted = await lsp.convertWorkspaceEdit(owner, edit, token);
    if (!converted || !stillCurrent()) throw new Error(changed);
    const replay = await session.read(readPlan);
    assertRenamePlan(initial.selectionKey, edit, replay);
    await assertWorkspaceEditTransactionCurrent(vscode, edit, changed, converted);
    if (!stillCurrent()) throw new Error(changed);
    if (!await vscode.workspace.applyEdit(converted)) throw new Error(cancelled);
    return true;
  }
  throw new Error(changed);
}
