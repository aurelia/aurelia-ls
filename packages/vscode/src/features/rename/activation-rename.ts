import type { CancellationToken, Disposable, RenameProvider, TextDocument } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { VscodeApi } from "../../vscode-api.js";
import { nativeRenameBoundary, renamePositionKey } from "./native-rename.js";
import { createRenameProvider, renameLanguages } from "./rename-feature.js";

type Selection = { readonly provider: RenameProvider | undefined; readonly language: string };

/**
 * F2 snapshots the ordered providers before calling prepareRename. A user can
 * press it while we are still discovering the workspace. Register before the
 * first await and let that request use the normal providers once ready, not
 * the TS or HTML provider alone. Never recursively execute the F2 command.
 *
 * Normally this registration is gone as soon as activation finishes. A
 * prepared request must keep its provider until VS Code asks for the edit.
 */
export function registerActivationRename(vscode: VscodeApi) {
  let resolve!: (context: ClientContext | null) => void;
  const ready = new Promise<ClientContext | null>(accept => { resolve = accept; });
  let starting = true;
  let disposed = false;
  let inFlight = 0;
  const prepared = new Map<TextDocument, Map<string, Selection>>();
  const boundary = nativeRenameBoundary(vscode);
  let close: Disposable | undefined;

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (starting) resolve(null);
    starting = false;
    prepared.clear();
    registration.dispose();
    close?.dispose();
  }

  function release() {
    if (!starting && !inFlight && !prepared.size) dispose();
  }

  async function providerFor(document: TextDocument, token: CancellationToken): Promise<RenameProvider | undefined> {
    if (token.isCancellationRequested) return undefined;
    let subscription: Disposable | undefined;
    const cancelled = new Promise<null>(accept => {
      subscription = token.onCancellationRequested(() => accept(null));
    });
    const ctx = await Promise.race([ready, cancelled]).finally(() => { subscription?.dispose(); });
    if (!ctx || disposed || document.isClosed || token.isCancellationRequested) return undefined;
    return createRenameProvider(ctx);
  }

  const registration = vscode.languages.registerRenameProvider(renameLanguages, {
    async prepareRename(document, position, token) {
      if (!starting) { release(); return undefined; }
      inFlight++;
      try {
        let provider: RenameProvider | undefined;
        const location = await boundary.prepare(document, position, token, () => !disposed, async () => {
          provider = await providerFor(document, token);
          if (token.isCancellationRequested || !provider?.prepareRename) return undefined;
          const result = await provider.prepareRename(document, position, token);
          return disposed ? undefined : result;
        });
        // Keep the refusal anchor, too. Disposing it on a stale selection
        // or a failed lookup would make the built-in provider eligible again.
        if (location && !disposed && !token.isCancellationRequested && !document.isClosed) {
          let locations = prepared.get(document);
          if (!locations) prepared.set(document, locations = new Map<string, Selection>());
          locations.set(renamePositionKey(position), { provider, language: document.languageId });
          close ??= vscode.workspace.onDidCloseTextDocument(closed => {
            // A language-mode switch also emits close/open on the same live document.
            if (!closed.isClosed) return;
            prepared.delete(closed);
            release();
          });
        }
        return disposed ? undefined : location;
      } finally {
        inFlight--;
        release();
      }
    },
    async provideRenameEdits(document, position, newName, token) {
      const locations = prepared.get(document);
      const key = renamePositionKey(position);
      const selected = locations?.get(key);
      if (!starting && !selected) return undefined;
      locations?.delete(key);
      if (!locations?.size) prepared.delete(document);
      inFlight++;
      try {
        const edit = await boundary.edits(document, position, newName, token, async () => {
          if (selected && selected.language !== document.languageId) {
            throw new Error("The document language changed. Retry the rename.");
          }
          const provider = selected ? selected.provider : await providerFor(document, token);
          if (token.isCancellationRequested || !provider) return undefined;
          return provider.provideRenameEdits(document, position, newName, token);
        });
        return disposed ? new vscode.WorkspaceEdit() : edit;
      } finally {
        inFlight--;
        release();
      }
    },
  });

  function finish(context: ClientContext | null) {
    if (!starting) return;
    starting = false;
    resolve(context);
    release();
  }
  return { finish, dispose };
}
