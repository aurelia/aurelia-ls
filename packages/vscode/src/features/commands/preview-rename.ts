import type { ProtocolWorkspaceEdit, RenamePreparation } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, QuickPickItem } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { documentUriIdentityKey } from "../../core/uri-identity.js";
import type { VscodeApi } from "../../vscode-api.js";
import { assertWorkspaceEditTransactionCurrent } from "../../workspace-edit-versions.js";
import { assertRenamePlan } from "../rename/native-rename.js";
import { refusalFor, scriptRenameFailure, showRenameRefusal } from "../rename/rename-refusal.js";
import { requireSynchronizedInputs } from "../project-inputs.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { createPreviewDiff, previewFiles, type FilePreview, type PreviewDiff } from "./edit-preview.js";

const changed = "The source, rename targets or project inputs changed. Run Preview Rename again.";
const unavailable = "Place the cursor on an Aurelia symbol in a project template or script.";
const cancelled = "No rename was applied.";
type Item = QuickPickItem & (
  | { action: "apply" | "aliases" | "separator" }
  | { action: "diff"; file: FilePreview; line: number }
);

/** Render exactly the validated text edits, never a spelling search or a second rename planner. */
function previewItems(vscode: VscodeApi, edit: ProtocolWorkspaceEdit, sources: ReadonlyMap<string, string>) {
  const items: Item[] = [];
  let count = 0;
  for (const { file, starts, edits } of previewFiles(vscode, edit, sources, changed)) {
    const { name, before } = file;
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
  items.unshift({ action: "apply", label: "Continue to Confirmation", description: summary,
    detail: "Or select a replacement below to compare the whole file first." });
  return { items, summary, preserved };
}

export function createRenamePreview(ctx: ClientContext, own: OwnContribution) {
  const { vscode } = ctx;
  const compare = createPreviewDiff(ctx, own, "aurelia-rename-preview", "Rename");
  return projectReviewCommand(ctx, own, "Could not preview this rename. Check Aurelia Output.", async cancellation => {
    const document = vscode.window.activeTextEditor?.document;
    const attempt: { newName?: string } = {};
    try {
      return await previewRename(ctx, cancellation, compare, attempt);
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        const refusal = refusalFor(error);
        if (document && (refusal.review || refusal.uncertainBinding || refusal.observation)) {
          await showRenameRefusal(vscode, ctx, document, refusal, {
            kind: "preview", newName: attempt.newName, token: cancellation.token,
          });
        } else {
          await vscode.window.showWarningMessage(`Aurelia rename: ${refusal.detail}`);
        }
      }
      return false;
    }
  });
}

async function previewRename(
  ctx: ClientContext, cancellation: CancellationTokenSource,
  compare: PreviewDiff, attempt: { newName?: string },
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
  const sameCursor = () => {
    const current = vscode.window.activeTextEditor;
    return current?.document === document && current.selection.active.line === line
      && current.selection.active.character === character;
  };
  const script = ["typescript", "typescriptreact", "javascript", "javascriptreact"].includes(document.languageId);
  if (!script && document.languageId !== "html" && document.languageId !== "aurelia-html") throw new Error(unavailable);
  const readScript = async (name?: string) => {
    const answer = await lsp.renameFromTs(uri, position, name, token, documentVersion);
    if (answer.status === "not-applicable") {
      throw new Error("No Aurelia edit plan. A script-only rename can leave template uses unchanged. Check object and payload keys before renaming.");
    }
    if (answer.status === "blocked" || answer.status === "refused") throw scriptRenameFailure(answer);
    if (answer.candidateCount) throw new Error("Unresolved references prevent a complete rename.");
    return answer;
  };
  const prepare = async (): Promise<RenamePreparation | null> => {
    if (!script) return lsp.prepareTemplateRename(uri, position, token);
    const answer = await readScript();
    return answer.status === "available" ? answer : null;
  };
  const current = () => {
    if (!session.current()) return false;
    requireSynchronizedInputs(ctx, uri);
    return true;
  };
  if (!current()) return false;
  const initial = await session.read(prepare);
  if (!sameCursor()) return false;
  if (!current()) throw new Error(changed);
  if (!initial?.selectionKey) throw new Error(unavailable);
  const newName = await vscode.window.showInputBox({
    title: "Aurelia: Preview Rename", prompt: `New name for ${initial.placeholder}`,
    value: initial.placeholder, valueSelection: [0, initial.placeholder.length],
    validateInput: value => !value.trim() || value === initial.placeholder ? "Enter a different name." : undefined,
  }, token);
  if (!newName || newName === initial.placeholder || !sameCursor()) return false;
  if (!current()) throw new Error(changed);

  attempt.newName = newName;
  const readPlan = async () => {
    if (!script) return lsp.renameTemplate(uri, position, newName, token);
    const answer = await readScript(newName);
    return answer.status === "success" ? answer.workspaceEdit : null;
  };
  const edit = await session.read(readPlan);
  if (!sameCursor()) return false;
  if (!current() || !edit) throw new Error(changed);
  assertRenamePlan(initial.selectionKey, edit, edit);
  const sources = await assertWorkspaceEditTransactionCurrent(vscode, edit, changed);
  if (!sameCursor()) return false;
  for (const key of sources.keys()) {
    if (languageClient.sessionForUri(key)?.client !== owner.client) throw new Error(changed);
  }
  const { items, summary, preserved } = previewItems(vscode, edit, sources);
  const title = `Aurelia · Rename ${initial.placeholder} → ${newName}`;
  // Hold on to the exact open targets, not every tab in the workspace.
  // The fresh plan below is authoritative for non-target dependencies.
  const targets = new Set([...sources.keys()].map(uri => documentUriIdentityKey(vscode, uri)));
  const opened = vscode.workspace.textDocuments.filter(doc => targets.has(documentUriIdentityKey(vscode, doc.uri)))
    .map(doc => ({ doc, version: doc.version }));
  const stillCurrent = () => current() && opened.every(({ doc, version }) => !doc.isClosed && doc.version === version);
  while (stillCurrent()) {
    const item = await vscode.window.showQuickPick(items, {
      title, placeHolder: "Review file diffs or continue to confirmation", matchOnDetail: true, matchOnDescription: true,
    }, token);
    if (!item || token.isCancellationRequested) return false;
    if (!stillCurrent()) throw new Error(changed);
    if (item.action === "diff") {
      if (!await compare(item.file, item.line, token)) return false;
      if (!stillCurrent()) throw new Error(changed);
      continue;
    }
    if (item.action !== "apply") continue;
    const confirm = { title: "Apply Rename" };
    // Saving a target while reviewing a diff needn't change its version.
    // Count the actual drafts at confirmation, not other dirty editors.
    const drafts = opened.filter(({ doc }) => doc.isDirty);
    const unsaved = drafts.length === 1
      ? `1 affected file has unsaved changes: ${vscode.workspace.asRelativePath(drafts[0]!.doc.uri, true)}.`
      : drafts.length > 1 ? `${drafts.length} affected files have unsaved changes.` : null;
    const detail = [
      summary, preserved,
      unsaved && `${unsaved} Saving will include those changes too.`,
      "Aurelia will recheck this plan and apply the edits together.",
      sources.size > 1 && "Wait for the changed files to open before saving, including after Undo or Redo.",
    ].filter(Boolean).join("\n\n");
    const choice = await vscode.window.showWarningMessage(
      `Apply rename ${initial.placeholder} → ${newName}?`,
      { modal: true, detail },
      confirm,
    );
    if (!choice) return false;
    const inputs = session.watchEdit(sources.keys());
    try {
      if (!stillCurrent()) throw new Error(changed);
      const converted = await lsp.convertWorkspaceEdit(owner, edit, token);
      if (!converted || !stillCurrent() || !inputs.current()) throw new Error(changed);
      const replay = await session.read(readPlan);
      assertRenamePlan(initial.selectionKey, edit, replay);
      await assertWorkspaceEditTransactionCurrent(vscode, edit, changed, converted);
      if (!stillCurrent() || !inputs.current()) throw new Error(changed);
      if (!await vscode.workspace.applyEdit(converted)) throw new Error(cancelled);
      return true;
    } catch (error) {
      // The warning can outlive this review, even beside a new plan for the
      // same names. Describe this confirmation, not the next plan's validity.
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Confirmation stopped for ${initial.placeholder} → ${newName}. ${reason}`, { cause: error });
    } finally {
      inputs.dispose();
    }
  }
  throw new Error(changed);
}
