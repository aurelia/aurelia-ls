import path from "node:path";
import { Worker } from "node:worker_threads";
import type { CancellationToken, Position, Range, TextDocument } from "vscode";
import { fileKey, maxBytes, maxScripts, maxTemplate, scriptName, type PreviewInput, type PreviewLine } from "@aurelia-ls/language-server/preview-input";
import type { VscodeApi } from "../vscode-api.js";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import { AureliaActivationMode, readWorkspaceActivationMode, workspaceFolderContainsUri } from "../workspace-activation.js";

interface LocalPreview {
  readonly range: Range;
  readonly summary: string;
  readonly assumption: string;
}

// Never queue hovers behind another preview. At most one disposable
// parser per extension host, and no resident copy of the user's scripts.
let running: Worker | undefined;

async function readLine(input: PreviewInput, token: CancellationToken): Promise<PreviewLine | undefined> {
  if (running || token.isCancellationRequested) return;
  const worker = new Worker(new URL("./preview.cjs", import.meta.url), {
    workerData: input,
    resourceLimits: { maxOldGenerationSizeMb: 128 },
    stdout: true,
    stderr: true,
  });
  running = worker;
  worker.unref();
  let stop!: () => void;
  const answer = new Promise<PreviewLine | undefined>(resolve => {
    stop = () => resolve(undefined);
    worker.once("error", () => resolve(undefined));
    worker.once("exit", () => {
      if (running === worker) running = undefined;
      resolve(undefined);
    });
    worker.once("message", (value: PreviewLine | undefined) => resolve(value));
  });
  const cancel = token.onCancellationRequested(stop);
  const timeout = setTimeout(stop, 3000);
  try {
    return await answer;
  } finally {
    cancel.dispose();
    clearTimeout(timeout);
    void worker.terminate().catch(() => undefined);
  }
}

export async function requestLocalPreview(
  vscode: VscodeApi,
  document: TextDocument,
  position: Position,
  token: CancellationToken,
): Promise<LocalPreview | undefined> {
  try {
    if (running || !vscode.workspace.isTrusted || token.isCancellationRequested
      || document.uri.scheme !== "file" || !TEMPLATE_LANGUAGE_IDS.has(document.languageId)
      || !document.uri.fsPath.endsWith(".html") || document.uri.query || document.uri.fragment) return;
    const roots = vscode.workspace.workspaceFolders?.filter(f => workspaceFolderContainsUri(f, document.uri));
    const folder = roots?.[0];
    if (!folder || roots?.length !== 1) return;
    const mode = readWorkspaceActivationMode(vscode, folder);
    if (mode === AureliaActivationMode.Off) return;
    const { version } = document;
    const current = () => !token.isCancellationRequested && document.version === version && !document.isClosed
      && vscode.window.activeTextEditor?.document === document;
    if (!current()) return;
    const text = document.getText();
    if (text.length > maxTemplate) return;
    const offset = document.offsetAt(position);
    if (!/[\w$-]/.test(text.charAt(offset))) return;
    const directory = fileKey(path.dirname(document.uri.fsPath));
    const scripts = [];
    const snapshots = new Map<TextDocument, number>();
    let bytes = 0;
    const neighbours = () => vscode.workspace.textDocuments.filter(source =>
      source.uri.scheme === "file" && fileKey(path.dirname(source.uri.fsPath)) === directory && scriptName(source.uri.fsPath));
    for (const source of neighbours()) {
      const file = source.uri.fsPath;
      if (source.uri.authority !== document.uri.authority || source.uri.query || source.uri.fragment
        || source.isClosed || scripts.length >= maxScripts) return;
      const script = source.getText();
      bytes += Buffer.byteLength(script);
      if (bytes > maxBytes) return;
      snapshots.set(source, source.version);
      scripts.push({ path: file, text: script });
    }
    const result = await readLine({
      root: folder.uri.fsPath, template: { path: document.uri.fsPath, text }, scripts, offset,
      allowConvention: mode === AureliaActivationMode.On || document.languageId !== "html",
    }, token);
    if (!result || !current() || !Number.isSafeInteger(result.start) || !Number.isSafeInteger(result.end)
      || result.start < 0 || result.start > offset || result.end <= offset || result.end > text.length) return;
    const live = neighbours();
    if (live.length !== snapshots.size || live.some(source => source.isClosed || snapshots.get(source) !== source.version)
      || readWorkspaceActivationMode(vscode, folder) !== mode) return;
    return {
      range: new vscode.Range(document.positionAt(result.start), document.positionAt(result.end)),
      summary: result.summary,
      assumption: result.assumption,
    };
  } catch {
    return;
  }
}
