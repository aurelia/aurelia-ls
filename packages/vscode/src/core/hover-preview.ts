import type { CancellationToken, Disposable, Event, Position, Range, TextDocument, TextEditor } from "vscode";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import type { VscodeApi } from "../vscode-api.js";
import { requestLocalPreview } from "./local-preview.js";

// Neither timer participates in the real request. Avoid a flash on warm
// replies, and don't leave a stale annotation behind a hung provider.
const AFTER_MS = 200;
export const HOVER_NOTICE_MS = 1_500;
const MAX_WAIT_MS = 30_000;

type Show = (summary: string, assumption: string) => Disposable;

function plain(text: string, limit: number): boolean {
  return typeof text === "string" && text.length <= limit && !!text.trim()
    && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]|\$\(/u.test(text);
}

function annotate(vscode: VscodeApi, editor: TextEditor, position: Position, range: Range,
  summary: string, assumption: string, show: Show, owned: Disposable[]) {
  if (!range || range.isEmpty || !range.isSingleLine || !range.contains(position)
    || !range.isEqual(editor.document.validateRange(range))
    || !plain(summary, 120) || !plain(assumption, 300)) return;
  const line = editor.document.lineAt(position.line);
  const inline = line.text.length + summary.length < 88;
  const focus = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor("editor.hoverHighlightBackground"),
  });
  owned.push(focus);
  editor.setDecorations(focus, [range]);
  if (inline) {
    const tip = vscode.window.createTextEditorDecorationType({
      after: {
        contentText: summary, margin: "0 0 0 1.25em",
        color: new vscode.ThemeColor("editorInlayHint.foreground"),
        backgroundColor: new vscode.ThemeColor("editorInlayHint.background"),
      },
    });
    owned.push(tip);
    const end = line.range.end;
    editor.setDecorations(tip, [new vscode.Range(end, end)]);
  }
  // VS Code exposes vertical ranges only. Even short lines can be clipped
  // in a split or a zoomed editor; always provide the same status text.
  owned.push(show(summary, assumption));
}

/** The host merges providers and cannot recall an already returned card.
 * Keep just one native answer; lend a separate annotation to its live caller.
 * A hover gives us a document, not which split pane or even a pointer event. */
export class HoverPreview {
  #stop?: () => void;
  readonly #seen = new WeakSet<TextDocument>();

  constructor(private readonly vscode: VscodeApi, private readonly sessionsChanged: Event<unknown>) {}

  invalidate(): void {
    this.#stop?.();
  }

  begin(document: TextDocument, position: Position, token: CancellationToken, interest: CancellationToken,
    current: () => boolean, show: Show) {
    this.invalidate();
    const owned: Disposable[] = [];
    let delay: ReturnType<typeof setTimeout> | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (this.#stop !== stop) return;
      this.#stop = undefined;
      clearTimeout(delay);
      clearTimeout(expiry);
      for (const resource of owned) {
        try { resource.dispose(); } catch { /* Never fail a checked answer over optional feedback. */ }
      }
    };
    try {
      const { window, workspace } = this.vscode;
      const editor = window.activeTextEditor;
      if (!editor || editor.document !== document || !TEMPLATE_LANGUAGE_IDS.has(document.languageId)
        || document.uri.scheme !== "file" || document.uri.query || document.uri.fragment
        || process.env.AURELIA_LS_SERVER_PATH || workspace.isTrusted === false) return;
      const { version, languageId } = document;
      const live = () => !token.isCancellationRequested && !interest.isCancellationRequested
        && !document.isClosed && version === document.version && document.languageId === languageId
        && window.activeTextEditor === editor && editor.visibleRanges.some(r => r.contains(position))
        && !window.visibleTextEditors.some(e => e !== editor && e.document === document) && current();
      if (!live()) return;
      this.#stop = stop;
      const work = new this.vscode.CancellationTokenSource();
      owned.push({ dispose: () => { work.cancel(); work.dispose(); } });
      owned.push(token.onCancellationRequested(stop));
      owned.push(interest.onCancellationRequested(stop));
      owned.push(window.onDidChangeActiveTextEditor(stop));
      owned.push(window.onDidChangeVisibleTextEditors(stop));
      owned.push(window.onDidChangeTextEditorSelection(e => { if (e.textEditor === editor) stop(); }));
      owned.push(window.onDidChangeTextEditorVisibleRanges(e => { if (e.textEditor === editor && !live()) stop(); }));
      owned.push(window.onDidChangeWindowState(e => { if (!e.focused) stop(); }));
      owned.push(workspace.onDidChangeWorkspaceFolders(stop));
      owned.push(workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration("aurelia", document.uri) || e.affectsConfiguration("editor.hover", document.uri)) stop();
      }));
      const file = (d: TextDocument) => { if (d.uri.scheme === "file") stop(); };
      const presentation = (d: TextDocument) => {
        // Code can open a clean JSON model in the background on startup.
        // It cannot supply any script, or affect this local source hint.
        // Actual edits, file events and activation changes still withdraw.
        if (d !== document && d.isDirty === false && /\.jsonc?$/iu.test(d.uri.path)
          && (d.languageId === "json" || d.languageId === "jsonc")) return;
        file(d);
      };
      owned.push(workspace.onDidOpenTextDocument(presentation));
      owned.push(workspace.onDidCloseTextDocument(presentation));
      owned.push(workspace.onDidChangeTextDocument(e => { if (e.contentChanges.length) file(e.document); }));
      owned.push(this.sessionsChanged(() => { if (!live()) stop(); }));
      const request = async () => {
        try {
          if (this.#stop !== stop || !live()) return stop();
          const result = await requestLocalPreview(this.vscode, document, position, work.token);
          if (!result || this.#stop !== stop || !live()) return stop();
          annotate(this.vscode, editor, position, result.range, result.summary, result.assumption, show, owned);
          this.#seen.add(document);
        } catch { stop(); }
      };
      delay = setTimeout(() => { void request(); }, this.#seen.has(document) ? HOVER_NOTICE_MS : AFTER_MS);
      expiry = setTimeout(stop, MAX_WAIT_MS);
      delay.unref?.();
      expiry.unref?.();
      return stop;
    } catch {
      stop();
      return;
    }
  }
}
