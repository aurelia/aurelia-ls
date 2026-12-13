import {
  aureliaWorkspaceEditContentRevision,
  type FrameworkReportParams,
  type FrameworkReportResponse,
  type FrameworkReview,
  type ReviewLocation,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, TextDocument, Uri } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { documentUriIdentityKey, sameDocumentUri } from "../../core/uri-identity.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";
import { frameworkChoices, frameworkReviewItems } from "./framework-review-items.js";

const changed = "The source, project or framework evidence changed. Run Review Framework Version again.";
const unavailable = "Open a template, script or aurelia.project.json in an active Aurelia project.";
const failed = "Aurelia could not review this framework version. Check Aurelia Output and retry.";

/** Command arguments (including command URIs) cannot supply a path, range, profile or previously issued review. */
export function createFrameworkReview(ctx: ClientContext, own: OwnContribution) {
  let pending: CancellationTokenSource | undefined;
  own({ dispose: () => pending?.cancel() });
  return async () => {
    pending?.cancel();
    const cancellation = pending = new ctx.vscode.CancellationTokenSource();
    try {
      return await reviewFramework(ctx, cancellation);
    } catch (error) {
      if (!cancellation.token.isCancellationRequested) {
        ctx.logger.warn("framework-review.failed", undefined, error);
        await ctx.vscode.window.showInformationMessage(failed);
      }
      return false;
    } finally {
      if (pending === cancellation) pending = undefined;
      cancellation.dispose();
    }
  };
}

async function reviewFramework(
  { vscode, lsp, languageClient }: ClientContext,
  cancellation: CancellationTokenSource,
): Promise<boolean> {
  const { token } = cancellation;
  const notice = async (message: string) => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(message);
    return false;
  };
  const document = vscode.window.activeTextEditor?.document;
  if (document == null || document.isUntitled) return notice(unavailable);
  const session = languageClient.sessionForUri(document.uri);
  if (!session) return notice(unavailable);
  const { client, incarnation } = session;
  const params = { uri: document.uri.toString(), documentVersion: document.version };
  const sameSession = (uri: Uri) => {
    const owner = languageClient.sessionForUri(uri);
    return owner != null && owner.client === client && owner.incarnation === incarnation;
  };
  const current = () => !token.isCancellationRequested && !document.isClosed
    && vscode.window.activeTextEditor?.document === document
    && document.version === params.documentVersion && sameSession(document.uri);
  const read = (request: FrameworkReportParams) => vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: "Reviewing Aurelia framework behavior", cancellable: true,
  }, async (_, progress) => {
    const subscription = progress.onCancellationRequested(() => cancellation.cancel());
    try {
      return await lsp.getFrameworkReport(request, token);
    } finally {
      subscription.dispose();
    }
  });
  const refusal = (result: FrameworkReportResponse | null) => {
    if (!current() || result?.status === "stale") return notice(changed);
    if (result?.status === "ambiguous") return notice("Several projects own this source. Open the intended project's aurelia.project.json.");
    return notice(result?.status === "unowned" ? unavailable : failed);
  };

  const initial = await read(params);
  if (!current() || initial?.status !== "review") return refusal(initial);
  const root = { uri: vscode.Uri.parse(initial.projectRootUri, true) };
  const inProject = (uri: Uri) => !uri.query && !uri.fragment && workspaceFolderContainsUri(root, uri) && sameSession(uri);
  if (!inProject(document.uri) || initial.documentVersion !== params.documentVersion) return notice(changed);

  const choice = await vscode.window.showQuickPick(frameworkChoices(initial), {
    title: `Aurelia · ${initial.projectKey} · Active: ${initial.active.label}`,
    placeHolder: "Review the active profile or compare without changing it",
    matchOnDescription: true,
  }, token);
  if (!choice) return false;
  if (!current()) return notice(changed);
  const request = choice.compareTo == null ? params : { ...params, compareTo: choice.compareTo };
  const review = choice.compareTo == null ? initial : await read(request);
  if (!current() || review?.status !== "review") return refusal(review);
  if (review.activeKey !== initial.activeKey || review.projectRootUri !== initial.projectRootUri
    || review.projectKey !== initial.projectKey || (review.proposed?.profile ?? null) !== choice.compareTo) {
    return notice(changed);
  }

  const sources = new Map<string, ReviewLocation>();
  const opened = new Map(vscode.workspace.textDocuments.map(open => [documentUriIdentityKey(vscode, open.uri), open]));
  for (const source of reviewLocations(review)) {
    if (!source) continue;
    const uri = vscode.Uri.parse(source.uri, true);
    const key = documentUriIdentityKey(vscode, uri);
    if (!inProject(uri) || key == null || (source.documentVersion != null && !opened.has(key))) return notice(changed);
    sources.set(key, source);
  }
  const matches = (open: TextDocument, source: ReviewLocation) =>
    !open.isClosed && (source.documentVersion == null ? !open.isDirty : open.version === source.documentVersion)
    && aureliaWorkspaceEditContentRevision(open.getText()) === source.contentRevision;
  const reviewedBuffers = [...sources.keys()].flatMap(key => opened.get(key) ?? []);
  const ready = () => {
    if (!current()) return false;
    const documents = vscode.workspace.textDocuments;
    return reviewedBuffers.every(open => !open.isClosed && documents.includes(open))
      && documents.every(open => {
        const source = sources.get(documentUriIdentityKey(vscode, open.uri) ?? "");
        return source == null || matches(open, source);
      });
  };
  const subject = [review.active.label, review.proposed?.label].filter(Boolean).join(" → ");
  const title = `${review.projectKey} · ${subject}`;
  const unsaved = document.isDirty || reviewedBuffers.some(open => open.isDirty);
  const items = frameworkReviewItems(vscode, review, unsaved);
  while (ready()) {
    const item = await vscode.window.showQuickPick(items, {
      title, placeHolder: "Select a row for details and source · comparisons do not affect Problems",
      matchOnDescription: true, matchOnDetail: true,
    }, token);
    if (!item?.explanation) return true;
    if (!ready()) return notice(changed);
    const open = { title: "Open Source" };
    const back = { title: "Back" };
    const action = await vscode.window.showInformationMessage(
      item.label, { modal: true, detail: item.explanation }, ...(item.source ? [open, back] : [back]),
    );
    if (!action) return true;
    if (!ready()) return notice(changed);
    // Requery even when the editor hasn't changed. Package files, registrations and config can change independently.
    const fresh = await read(request);
    if (!ready() || fresh?.status !== "review" || fresh.evidenceKey !== review.evidenceKey) return notice(changed);
    if (action.title === back.title) continue;
    const source = item.source;
    if (action.title !== open.title || !source) return false;
    const uri = vscode.Uri.parse(source.uri, true);
    if (!inProject(uri)) return notice(changed);
    const target = await vscode.workspace.openTextDocument(uri);
    if (!ready() || !inProject(target.uri) || !sameDocumentUri(vscode, target.uri, uri) || !matches(target, source)) {
      return notice(changed);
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
  }
  return notice(changed);
}

function reviewLocations(review: FrameworkReview) {
  return [
    review.configuration?.source,
    ...review.changes.map(row => row.source),
    ...review.active.observations.map(row => row.source),
    ...(review.proposed?.observations.map(row => row.source) ?? []),
  ];
}
