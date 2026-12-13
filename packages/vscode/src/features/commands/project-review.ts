import { aureliaWorkspaceEditContentRevision, type ReviewLocation } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, TextDocument, Uri } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { documentUriIdentityKey, sameDocumentUri } from "../../core/uri-identity.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";

/** Only one invocation owns editor focus. Neither command arguments nor old reviews supply the origin. */
export function projectReviewCommand(
  ctx: ClientContext,
  own: OwnContribution,
  failed: string,
  run: (cancellation: CancellationTokenSource) => Promise<boolean>,
) {
  let pending: CancellationTokenSource | undefined;
  own({ dispose: () => pending?.cancel() });
  return async () => {
    pending?.cancel();
    const cancellation = pending = new ctx.vscode.CancellationTokenSource();
    try {
      return await run(cancellation);
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        ctx.logger.warn("project-review.failed", undefined, error);
        await ctx.vscode.window.showInformationMessage(failed);
      }
      return false;
    } finally {
      if (pending === cancellation) pending = undefined;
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
  const current = () => !token.isCancellationRequested && !document.isClosed
    && vscode.window.activeTextEditor?.document === document
    && document.version === params.documentVersion && sameSession(document.uri);
  const read = <T>(request: () => Promise<T>) => vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title, cancellable: true,
  }, async (_, progress) => {
    const subscription = progress.onCancellationRequested(() => cancellation.cancel());
    try {
      return await request();
    } finally {
      subscription.dispose();
    }
  });

  const guard = (
    review: { readonly projectRootUri: string; readonly documentVersion: number },
    locations: Iterable<ReviewLocation | null | undefined>,
  ) => {
    const root = { uri: vscode.Uri.parse(review.projectRootUri, true) };
    const inProject = (uri: Uri) => !uri.query && !uri.fragment && workspaceFolderContainsUri(root, uri) && sameSession(uri);
    if (!current() || !inProject(document.uri) || review.documentVersion !== params.documentVersion) return null;
    const destinations = new Set(locations);
    const sources = new Map<string, ReviewLocation>();
    const opened = new Map(vscode.workspace.textDocuments.map(open => [documentUriIdentityKey(vscode, open.uri), open]));
    for (const source of destinations) {
      if (!source) continue;
      const uri = vscode.Uri.parse(source.uri, true);
      const key = documentUriIdentityKey(vscode, uri);
      if (!inProject(uri) || key == null || (source.documentVersion != null && !opened.has(key))) return null;
      sources.set(key, source);
    }
    const matches = (open: TextDocument, source: ReviewLocation) =>
      !open.isClosed && (source.documentVersion == null ? !open.isDirty : open.version === source.documentVersion)
      && aureliaWorkspaceEditContentRevision(open.getText()) === source.contentRevision;
    // A registration, owner or route off this page can change or close while the worker is revalidating.
    const buffers = new Map([...opened].flatMap(([key, open]) =>
      key != null && (sources.has(key) || inProject(open.uri) && (open.isDirty || /\.(?:[cm]?[jt]sx?|html|json)$/iu.test(open.uri.path)))
        ? [[open, open.version] as const] : []));
    const ready = () => {
      if (!current()) return false;
      const documents = vscode.workspace.textDocuments;
      const currentBuffers = new Set(documents);
      for (const [open, version] of buffers) {
        if (open.isClosed || open.version !== version || !currentBuffers.has(open)) return false;
      }
      return documents.every(open => {
        if (open.isDirty && !buffers.has(open) && inProject(open.uri)) return false;
        const source = sources.get(documentUriIdentityKey(vscode, open.uri) ?? "");
        return source == null || matches(open, source);
      });
    };
    const unsaved = document.isDirty || [...sources.keys()].some(key => opened.get(key)?.isDirty);
    const navigate = async (source: ReviewLocation) => {
      const uri = vscode.Uri.parse(source.uri, true);
      if (!ready() || !inProject(uri) || !destinations.has(source)) return false;
      const target = await vscode.workspace.openTextDocument(uri);
      if (!ready() || !inProject(target.uri) || !sameDocumentUri(vscode, target.uri, uri) || !matches(target, source)) {
        return false;
      }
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
    return { ready, unsaved, navigate };
  };
  return { params, current, read, guard };
}
