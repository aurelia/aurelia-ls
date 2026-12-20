import type { CancellationToken, Disposable, TextDocument, Uri } from "vscode";
import type { AureliaLanguageClientSession } from "../client-core.js";
import { hasSynchronizedLanguage } from "../client-languages.js";
import type { ClientContext } from "../core/context.js";
import { documentUriIdentityKey } from "../core/uri-identity.js";

// Other providers can load package.json or tsconfig.json in the background
// while an edit is resolving. For clean, unsynchronized JSON the Worker
// still reads disk: the editor model's lifetime changes no input. This never
// exempts text changes, file watcher events or a reviewed source's identity.
export const diskOnlyJson = (open: TextDocument) => !open.isDirty && /\.jsonc?$/iu.test(open.uri.path)
  && !hasSynchronizedLanguage(open);

/** An off-page file can affect the entire review. A version guard on an already dirty
 * editor isn't enough if its language mode never sent that version to this Worker. */
export function unsynchronizedReviewInput(ctx: ClientContext, origin: string): string | null {
  const { vscode, languageClient } = ctx;
  const owner = languageClient.sessionForUri(origin);
  if (!owner) return null;
  return unsynchronizedInput(vscode, uri => languageClient.sessionForUri(uri)?.client === owner.client);
}

/** Reused by language-client middleware, which owns its session by incarnation. */
export function unsynchronizedInput(
  vscode: ClientContext["vscode"], owns: (uri: Uri) => boolean,
): string | null {
  for (const doc of vscode.workspace.textDocuments) {
    if (!doc.isDirty || doc.isClosed || doc.isUntitled || hasSynchronizedLanguage(doc)
      || !/\.(?:[cm]?[jt]sx?|html|jsonc?|css)$/iu.test(doc.uri.path)
      || !owns(doc.uri)) continue;
    const name = vscode.workspace.asRelativePath(doc.uri, true);
    return `Aurelia cannot see unsaved changes in ${name} in this language mode. Save or discard them, or restore the source language, then recheck.`;
  }
  return null;
}

export function requireSynchronizedInputs(ctx: ClientContext, origin: string) {
  const reason = unsynchronizedReviewInput(ctx, origin);
  if (reason) throw new Error(reason);
}

interface WatchOptions {
  readonly token?: CancellationToken;
  readonly editTargets?: Iterable<string>;
  readonly onChange?: () => void;
  /** Reviews cancel their UI on retirement. Native providers must veto instead of cancelling the caller. */
  readonly onRetire?: () => void;
}

/** Bind to the supplied document and Worker, not to whichever editor has focus. */
export function projectInputScope(
  { vscode, languageClient }: ClientContext, document: TextDocument, session: AureliaLanguageClientSession,
) {
  const { client, incarnation } = session;
  const { version, languageId } = document;
  const sameSession = (uri: Uri) => {
    const owner = languageClient.sessionForUri(uri);
    return owner != null && owner.client === client && owner.incarnation === incarnation;
  };

  const watch = ({ token, onRetire, onChange, editTargets }: WatchOptions) => {
    const targets = editTargets && new Set([...editTargets].map(uri => documentUriIdentityKey(vscode, uri)));
    // Neither an outstanding RPC nor a non-modal prompt should keep listeners
    // alive once the worker or document has gone away.
    const subscriptions: Disposable[] = [];
    const dispose = () => { for (const subscription of subscriptions.splice(0)) subscription.dispose(); };
    let revision = 0;
    let retired = false;
    const retire = () => {
      retired = true;
      dispose();
      onRetire?.();
    };
    type State = { version: number; diskOnly: boolean; openedAt?: number };
    const observed = new WeakMap<TextDocument, State>();
    const initial = targets && new Map<TextDocument, State>();
    const diskOnly = (open: TextDocument) => diskOnlyJson(open)
      && !targets?.has(documentUriIdentityKey(vscode, open.uri));
    const observe = (open: TextDocument) => {
      const state: State = { version: open.version, diskOnly: diskOnly(open) };
      observed.set(open, state);
      return state;
    };
    // At commitment protect the entire session, not only known review file
    // kinds. Keep watching while converting, replaying and checking aliases.
    const input = (uri: Uri) => (targets != null || /\.(?:[cm]?[jt]sx?|html|jsonc?|css)$/iu.test(uri.path)) && sameSession(uri);
    for (const open of vscode.workspace.textDocuments) {
      if (input(open.uri)) {
        const state = observe(open);
        initial?.set(open, state);
      }
    }
    const listeners = new Set<() => void>();
    const advance = () => {
      revision++;
      onChange?.();
      for (const listener of listeners) listener();
    };
    const change = (uri: Uri) => { if (targets || input(uri)) advance(); };
    subscriptions.push(
      languageClient.onDidChangeSessions(() => { if (!sameSession(document.uri)) retire(); }),
      vscode.workspace.onDidOpenTextDocument(open => {
        if (open === document && !hasSynchronizedLanguage(open)) retire();
        if (!input(open.uri)) return;
        const state = observe(open);
        if (!state.diskOnly) {
          advance();
          state.openedAt = revision;
        }
      }),
      vscode.workspace.onDidChangeTextDocument(({ document: open }) => {
        const previous = observed.get(open);
        if (previous?.version === open.version && previous.diskOnly === diskOnly(open)) return;
        if (input(open.uri)) {
          observe(open);
          advance();
        }
      }),
      vscode.workspace.onDidCloseTextDocument(open => {
        if (open === document && open.isClosed) retire();
        const previous = observed.get(open);
        if (previous && (!previous.diskOnly || previous.version !== open.version || !diskOnly(open))) advance();
        observed.delete(open);
      }),
      ...session.fileEvents.flatMap(watcher => [
        watcher.onDidCreate(change), watcher.onDidChange(change), watcher.onDidDelete(change),
      ]),
    );
    if (token) subscriptions.push(token.onCancellationRequested(dispose));
    // Events catch transient edits (including edits followed by close). Check
    // the actual open set too: a model can move before its event is delivered.
    const editInputsCurrent = () => {
      if (!initial || revision || retired || token?.isCancellationRequested
        || document.isClosed || document.languageId !== languageId || document.version !== version
        || !sameSession(document.uri)) return false;
      const now = new Set(vscode.workspace.textDocuments.filter(doc => sameSession(doc.uri)));
      for (const [doc, state] of initial) {
        if (doc.version !== state.version || state.diskOnly !== diskOnly(doc)) return false;
        if (!state.diskOnly && (doc.isClosed || !now.has(doc))) return false;
      }
      for (const doc of now) {
        if (!initial.has(doc) && !diskOnly(doc)) return false;
      }
      return true;
    };
    // Navigation itself can open the selected target. Allow that one exact
    // event, never a watcher, change, different open or close/reopen sequence.
    const currentAfterOpen = (since: number, target: TextDocument) => revision === since
      || (revision === since + 1 && observed.get(target)?.openedAt === revision);
    const onDidChange = (listener: () => void) => {
      listeners.add(listener);
      return { dispose() { listeners.delete(listener); } };
    };
    const monitor = (subscribe: (invalidate: () => void) => Disposable) => {
      if (!retired && !token?.isCancellationRequested) subscriptions.push(subscribe(advance));
    };
    return { get revision() { return revision; }, dispose, editInputsCurrent, currentAfterOpen, onDidChange, monitor };
  };

  return { sameSession, watch };
}
