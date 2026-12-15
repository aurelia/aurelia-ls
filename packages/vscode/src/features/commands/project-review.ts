import { aureliaWorkspaceEditContentRevision, decodeSourceText, type ReviewLocation } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, TextDocument, Uri } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { documentUriIdentityKey, sameDocumentUri } from "../../core/uri-identity.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";
import { hasSynchronizedLanguage } from "../../client-languages.js";
import { capturePreviewReturn } from "./edit-preview.js";

// All reviews on this extension instance compete for the same picker. A slow
// response must not replace another command's newer UI, even in another root.
const activeReviews = new WeakMap<ClientContext, CancellationTokenSource>();

// Other providers can load package.json or tsconfig.json in the background
// while the review is resolving. For clean, unsynchronized JSON the worker
// still reads disk: the editor model's lifetime changes no input. This never
// exempts text changes, file watcher events or a reviewed source's identity.
const diskOnlyJson = (open: TextDocument) => !open.isDirty && /\.jsonc?$/iu.test(open.uri.path)
  && !hasSynchronizedLanguage(open);

/** Neither command arguments nor old reviews supply the origin. */
export function projectReviewCommand(
  ctx: ClientContext,
  own: OwnContribution,
  failed: string,
  run: (cancellation: CancellationTokenSource) => Promise<boolean>,
) {
  let pending: CancellationTokenSource | undefined;
  own({ dispose: () => pending?.cancel() });
  return async () => {
    const previous = activeReviews.get(ctx);
    const cancellation = pending = new ctx.vscode.CancellationTokenSource();
    activeReviews.set(ctx, cancellation);
    try {
      const resume = previous && capturePreviewReturn(ctx, cancellation.token);
      previous?.cancel();
      if (resume && (!await resume.ready || !resume.current())) return false;
      return await run(cancellation);
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        ctx.logger.warn("project-review.failed", undefined, error);
        await ctx.vscode.window.showInformationMessage(failed);
      }
      return false;
    } finally {
      if (pending === cancellation) pending = undefined;
      if (activeReviews.get(ctx) === cancellation) activeReviews.delete(ctx);
      cancellation.dispose();
    }
  };
}

export function projectReviewSession(
  { vscode, languageClient }: ClientContext,
  cancellation: CancellationTokenSource,
  title: string,
) {
  const { token } = cancellation;
  const document = vscode.window.activeTextEditor?.document;
  if (document == null || document.isUntitled) return null;
  const session = languageClient.sessionForUri(document.uri);
  if (!session) return null;
  const { client, incarnation } = session;
  const params = { uri: document.uri.toString(), documentVersion: document.version };
  const sameSession = (uri: Uri) => {
    const owner = languageClient.sessionForUri(uri);
    return owner != null && owner.client === client && owner.incarnation === incarnation;
  };
  const sameOrigin = () => !token.isCancellationRequested && !document.isClosed
    && vscode.window.activeTextEditor?.document === document && sameSession(document.uri);
  const current = () => sameOrigin() && document.version === params.documentVersion;
  // A project review may sit in a picker or a native diff after its last read.
  // Losing that Worker must revoke the UI as well as requests. Do not bind this
  // lease to editor focus: inspecting a read-only diff deliberately changes it.
  const watchProject = (editTargets?: ReadonlySet<string | null>) => {
    let revision = 0;
    type State = { version: number; diskOnly: boolean };
    const observed = new WeakMap<TextDocument, State>();
    const initial = editTargets && new Map<TextDocument, State>();
    const diskOnly = (open: TextDocument) => diskOnlyJson(open)
      && !editTargets?.has(documentUriIdentityKey(vscode, open.uri));
    const observe = (open: TextDocument) => {
      const state = { version: open.version, diskOnly: diskOnly(open) };
      observed.set(open, state);
      return state;
    };
    // At commitment protect the entire session, not only known review file
    // kinds. Keep watching while converting, replaying and checking aliases.
    const input = (uri: Uri) => (editTargets || /\.(?:[cm]?[jt]sx?|html|jsonc?|css)$/iu.test(uri.path)) && sameSession(uri);
    for (const open of vscode.workspace.textDocuments) {
      if (input(open.uri)) {
        const state = observe(open);
        initial?.set(open, state);
      }
    }
    const change = (uri: Uri) => { if (editTargets || input(uri)) revision++; };
    const subscriptions = [
      languageClient.onDidChangeSessions(() => { if (!sameSession(document.uri)) cancellation.cancel(); }),
      vscode.workspace.onDidOpenTextDocument(open => {
        if (open === document && !hasSynchronizedLanguage(open)) cancellation.cancel();
        if (!input(open.uri)) return;
        const { diskOnly } = observe(open);
        if (!diskOnly) revision++;
      }),
      vscode.workspace.onDidChangeTextDocument(({ document: open }) => {
        const previous = observed.get(open);
        if (previous?.version === open.version && previous.diskOnly === diskOnly(open)) return;
        if (input(open.uri)) {
          observe(open);
          revision++;
        }
      }),
      vscode.workspace.onDidCloseTextDocument(open => {
        if (open === document && open.isClosed) cancellation.cancel();
        const previous = observed.get(open);
        if (previous && (!previous.diskOnly || previous.version !== open.version || !diskOnly(open))) revision++;
        observed.delete(open);
      }),
      ...session.fileEvents.flatMap(watcher => [
        watcher.onDidCreate(change), watcher.onDidChange(change), watcher.onDidDelete(change),
      ]),
    ];
    // A non-modal notification can outlive cancellation until the user responds.
    // Release our observers immediately, not only on command settlement.
    const dispose = () => { for (const subscription of subscriptions.splice(0)) subscription.dispose(); };
    subscriptions.push(token.onCancellationRequested(dispose));
    // Events catch transient edits (including edits followed by close). Check
    // the actual open set too: a model can move before its event is delivered.
    const editInputsCurrent = () => {
      if (!initial || revision || !current()) return false;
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
    return { get revision() { return revision; }, dispose, editInputsCurrent };
  };
  const read = <T>(request: () => Promise<T>) => vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title, cancellable: true,
  }, async (_, progress) => {
    // Cancel speculative reads when typing or switching editors, but don't
    // listen while a command intentionally opens a diff or a destination.
    const subscriptions = [
      progress.onCancellationRequested(() => cancellation.cancel()),
      vscode.window.onDidChangeActiveTextEditor(editor => {
        if (editor?.document !== document) cancellation.cancel();
      }),
      vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document === document && document.version !== params.documentVersion) cancellation.cancel();
      }),
      languageClient.onDidChangeSessions(() => { if (!sameSession(document.uri)) cancellation.cancel(); }),
    ];
    try {
      return await request();
    } finally {
      for (const subscription of subscriptions) subscription.dispose();
    }
  });

  const guard = (
    review: { readonly projectRootUri: string; readonly documentVersion: number },
    locations: Iterable<ReviewLocation | null | undefined>,
  ) => {
    const root = { uri: vscode.Uri.parse(review.projectRootUri, true) };
    const inProject = (uri: Uri, dependency = false) => !uri.query && !uri.fragment
      && workspaceFolderContainsUri(dependency ? session.folder : root, uri) && sameSession(uri);
    if (!current() || !inProject(document.uri) || review.documentVersion !== params.documentVersion) return null;
    const destinations = new Set(locations);
    const sources = new Map<string, ReviewLocation>();
    const opened = new Map(vscode.workspace.textDocuments.map(open => [documentUriIdentityKey(vscode, open.uri), open]));
    for (const source of destinations) {
      if (!source) continue;
      const uri = vscode.Uri.parse(source.uri, true);
      const key = documentUriIdentityKey(vscode, uri);
      if (!inProject(uri, source.workspaceDependency) || key == null || (source.documentVersion != null && !opened.has(key))) return null;
      sources.set(key, source);
    }
    const matches = (open: TextDocument, source: ReviewLocation) =>
      !open.isClosed && (source.documentVersion == null ? !open.isDirty : open.version === source.documentVersion)
      && aureliaWorkspaceEditContentRevision(open.getText()) === source.contentRevision;
    // A registration, owner or route off this page can change or close while the worker is revalidating.
    const buffers = new Map([...opened].flatMap(([key, open]) =>
      key != null && (sources.has(key) || inProject(open.uri) && (open.isDirty || /\.(?:[cm]?[jt]sx?|html|jsonc?)$/iu.test(open.uri.path)))
        ? [[open, { version: open.version, diskOnly: !sources.has(key) && diskOnlyJson(open) }] as const] : []));
    const ready = (opening?: TextDocument) => {
      if (!current()) return false;
      const documents = vscode.workspace.textDocuments;
      const currentBuffers = new Set(documents);
      for (const [open, { version, diskOnly }] of buffers) {
        if (open.version !== version) return false;
        if (diskOnly ? !diskOnlyJson(open) : open.isClosed || !currentBuffers.has(open)) return false;
      }
      return documents.every(open => {
        if (open === opening) return true; // Authenticated separately during navigation.
        if (open.isDirty && !buffers.has(open) && inProject(open.uri)) return false;
        const source = sources.get(documentUriIdentityKey(vscode, open.uri) ?? "");
        return source == null || matches(open, source);
      });
    };
    const unsaved = document.isDirty || [...buffers.keys()].some(open => open.isDirty);
    const navigate = async (source: ReviewLocation) => {
      const uri = vscode.Uri.parse(source.uri, true);
      if (!ready() || !inProject(uri, source.workspaceDependency) || !destinations.has(source)) return false;
      const inputs = vscode.workspace.textDocuments.filter(open => sameSession(open.uri))
        .map(open => ({ open, version: open.version }));
      const target = await vscode.workspace.openTextDocument(uri);
      if (!sameDocumentUri(vscode, target.uri, uri)) return false;
      if (!matches(target, source)) {
        // VS Code can normalize mixed line endings on first open. Authenticate disk against the
        // original revision first, then accept only a uniform EOL conversion of those exact lines.
        // Never relax hashes for previously open documents, dirty buffers or edit transactions.
        const key = documentUriIdentityKey(vscode, uri);
        if (source.documentVersion != null || opened.has(key) || target.isDirty || target.isClosed) return false;
        const version = target.version;
        let disk: string;
        try {
          disk = decodeSourceText(await vscode.workspace.fs.readFile(uri)).replace(/^\uFEFF/u, "");
        } catch {
          return false;
        }
        const visible = target.getText();
        if (target.version !== version || target.isDirty || target.isClosed
          || aureliaWorkspaceEditContentRevision(disk) !== source.contentRevision
          || (disk.replace(/\r\n?/gu, "\n") !== visible && disk.replace(/\r\n?|\n/gu, "\r\n") !== visible)) return false;
      }
      if (!ready(target) || !inProject(target.uri, source.workspaceDependency)
        || inputs.some(({ open, version }) => open.isClosed || open.version !== version)) return false;
      const { range } = source;
      await vscode.window.showTextDocument(target, {
        preview: true,
        ...(range == null ? {} : { selection: new vscode.Range(
          new vscode.Position(range.start.line, range.start.character),
          new vscode.Position(range.end.line, range.end.character),
        ) }),
      });
      return true;
    };
    return { ready: () => ready(), unsaved, navigate };
  };
  const watchEdit = (uris: Iterable<string>) => {
    const targets = new Set([...uris].map(uri => documentUriIdentityKey(vscode, uri)));
    const watch = watchProject(targets);
    return { current: watch.editInputsCurrent, dispose: watch.dispose };
  };
  return { params, current, sameOrigin, read, guard, watchProject, watchEdit };
}
