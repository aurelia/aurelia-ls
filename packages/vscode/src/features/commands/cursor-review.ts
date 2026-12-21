import { isDeepStrictEqual } from "node:util";
import type { CursorReviewParams } from "@aurelia-ls/language-server/protocol";
import type { TextEditor } from "vscode";
import type { ClientContext } from "../../core/context.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import type { projectReviewSession } from "./project-review.js";

/** Recheck the whole cursor answer before using a choice. The watcher
 * catches transient edits; a new request catches quiet disk changes too. */
export function watchCursor(
  ctx: ClientContext, editor: TextEditor, session: NonNullable<ReturnType<typeof projectReviewSession>>,
  point = editor.selection.active,
) {
  const { vscode } = ctx;
  const params: CursorReviewParams = { ...session.params, position: { line: point.line, character: point.character } };
  const hidden = () => unsynchronizedReviewInput(ctx, params.uri);
  const blocked = hidden();
  if (blocked) return blocked;
  const { line, character } = editor.selection.active;
  const anchor = editor.selection.anchor;
  const watch = session.watchProject();
  const here = () => session.sameOrigin() && vscode.window.activeTextEditor === editor;
  const moved = () => editor.selections.length !== 1 || editor.selection.active.line !== line
    || editor.selection.active.character !== character || editor.selection.anchor?.line !== anchor?.line
    || editor.selection.anchor?.character !== anchor?.character;
  watch.monitor(invalidate => vscode.window.onDidChangeTextEditorSelection(event => {
    if (event.textEditor === editor && moved()) invalidate();
  }));
  watch.monitor(invalidate => vscode.window.onDidChangeActiveTextEditor(active => {
    if (active !== editor) invalidate();
  }));
  const ready = () => here() && session.current() && !moved() && !watch.revision && !hidden();
  function recheck(review: unknown, guard: { ready(): boolean }, read: () => PromiseLike<unknown>) {
    return async () => {
      if (!ready() || !guard.ready()) return false;
      const next = await read();
      return ready() && guard.ready() && isDeepStrictEqual(next, review);
    };
  }
  return { params, watch, ready, here, recheck };
}
