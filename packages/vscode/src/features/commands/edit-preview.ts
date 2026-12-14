import { randomUUID } from "node:crypto";
import type { ProtocolWorkspaceEdit } from "@aurelia-ls/language-server/protocol";
import type { CancellationToken, Tab, TextDocument } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import type { VscodeApi } from "../../vscode-api.js";

export type FilePreview = { name: string; before: string; after: string };
export type PreviewDiff = (file: FilePreview, line: number, token: CancellationToken) => Promise<boolean>;

const previews = new WeakMap<ClientContext, {
  origin: TextDocument;
  focused: () => boolean;
}>();

/**
 * Starting a new review while the prior diff is focused cancels that diff.
 * The workbench closes it asynchronously. Never use the temporary snapshot
 * as the new command's origin or silently switch to another editor on close.
 */
export function capturePreviewReturn(ctx: ClientContext, token: CancellationToken) {
  const preview = previews.get(ctx);
  if (!preview?.focused()) return undefined;
  // The host can report the tab closed before publishing the replacement editor.
  // A second supersession in this gap must still recognize the retiring snapshot.
  const pending = { ...preview };
  previews.set(ctx, pending);
  const { window } = ctx.vscode;
  const { origin } = preview;
  const version = origin.version;
  const column = window.tabGroups.activeTabGroup.viewColumn;
  const current = () => !token.isCancellationRequested && window.activeTextEditor?.document === origin
    && !origin.isClosed && origin.version === version && window.tabGroups.activeTabGroup.viewColumn === column;
  const subscriptions: { dispose(): void }[] = [];
  let deadline: ReturnType<typeof setTimeout>;
  const ready = new Promise<boolean>(resolve => {
    // A failed native close must not strand the replacement command. Only
    // an actual return to the same live document can authorize a restart.
    deadline = setTimeout(() => resolve(false), 5_000);
    subscriptions.push(
      token.onCancellationRequested(() => resolve(false)),
      window.onDidChangeActiveTextEditor(editor => {
        if (!editor || preview.focused()) return;
        resolve(editor.document === origin && current());
      }),
    );
  }).finally(() => {
    if (previews.get(ctx) === pending) previews.delete(ctx);
    clearTimeout(deadline);
    for (const subscription of subscriptions) subscription.dispose();
  });
  return { ready, current };
}

/** Only render text edits authenticated by assertWorkspaceEditTransactionCurrent. */
export function* previewFiles(
  vscode: VscodeApi, edit: ProtocolWorkspaceEdit, sources: ReadonlyMap<string, string>, changed: string,
) {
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
        position: start, range: edit.range, newText: edit.newText,
      };
    }).sort((a, b) => a.start - b.start);
    const parts: string[] = [];
    let offset = 0;
    for (const row of edits) {
      parts.push(before.slice(offset, row.start), row.newText);
      offset = row.end;
    }
    const file = { name, before, after: parts.join("") + before.slice(offset) };
    yield { file, starts, edits, uri };
  }
}

/** Both sides are read-only snapshots, so inspecting a diff never opens a closed edit target. */
export function createPreviewDiff(ctx: ClientContext, own: OwnContribution, scheme: string, label: string): PreviewDiff {
  const { vscode } = ctx;
  const snapshots = new Map<string, string>();
  own(vscode.workspace.registerTextDocumentContentProvider(scheme, {
    provideTextDocumentContent: uri => snapshots.get(uri.toString()),
  }));
  return async (file: FilePreview, line: number, token: CancellationToken) => {
    const id = randomUUID();
    const snapshot = (side: "before" | "after") => {
      const uri = vscode.Uri.parse(`${scheme}:/${id}/${side}/${encodeURIComponent(file.name.split(/[\\/]/u).at(-1)!)}`, true);
      snapshots.set(uri.toString(), file[side]);
      return uri;
    };
    const before = snapshot("before");
    const after = snapshot("after");
    const origin = vscode.window.activeTextEditor;
    const focused = () => {
      const uri = vscode.window.activeTextEditor?.document.uri.toString();
      return uri === before.toString() || uri === after.toString();
    };
    const preview = origin && { origin: origin.document, focused };
    const groups = vscode.window.tabGroups;
    const column = groups.activeTabGroup.viewColumn;
    const matches = ({ input }: Tab) => input instanceof vscode.TabInputTextDiff
      && input.original.toString() === before.toString() && input.modified.toString() === after.toString();
    const remaining = () => groups.all.flatMap(group => group.tabs.filter(matches));
    const subscriptions: { dispose(): void }[] = [];
    const closed = new Promise<boolean>(resolve => {
      let lastClosed = false;
      let wasFocused = true;
      // VS Code can publish a tab close before switching the active text
      // editor from the snapshot to the previous buffer. Wait for that event,
      // not a timer or a forced showTextDocument that might interrupt typing.
      const onFocus = () => {
        const editor = vscode.window.activeTextEditor;
        const snapshot = focused();
        if (!lastClosed) {
          if (editor && remaining().length) wasFocused = snapshot;
          return;
        }
        // The minimum host can replace the Tab object for an unchanged
        // editor. Compare the group and the live document instead.
        const group = groups.activeTabGroup;
        const tab = group.activeTab;
        if (!wasFocused || !tab || group.viewColumn !== column) resolve(false);
        else if (editor && !snapshot) resolve(editor.document === origin?.document);
        else if (!(tab.input instanceof vscode.TabInputText || tab.input instanceof vscode.TabInputTextDiff)) {
          resolve(false);
        }
      };
      subscriptions.push(token.onCancellationRequested(() => resolve(false)));
      subscriptions.push(vscode.window.onDidChangeActiveTextEditor(onFocus));
      subscriptions.push(groups.onDidChangeTabs(event => {
        if (event.closed.some(matches) && !remaining().length) lastClosed = true;
        if (lastClosed) onFocus();
      }));
    });
    try {
      if (preview) previews.set(ctx, preview);
      await vscode.commands.executeCommand("vscode.diff", before, after, `${label} · ${file.name} · Close preview to continue`, {
        viewColumn: vscode.ViewColumn.Active, preserveFocus: false, preview: false,
        selection: new vscode.Range(line, 0, line, 0),
      });
      const resume = await closed;
      if (token.isCancellationRequested) {
        const tabs = remaining();
        if (tabs.length) await groups.close(tabs, true);
        return false;
      }
      return resume;
    } finally {
      if (previews.get(ctx) === preview) previews.delete(ctx);
      for (const subscription of subscriptions) subscription.dispose();
      snapshots.delete(before.toString());
      snapshots.delete(after.toString());
    }
  };
}
