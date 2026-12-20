import { isDeepStrictEqual } from "node:util";
import {
  aureliaWorkspaceEditContentRevision,
  type RouterMigrationEditParams, type RouterMigrationEntry,
  type RouterMigrationProposal, type RouterMigrationReview,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, WorkspaceEdit } from "vscode";
import type { ClientContext } from "../../core/context.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { assertWorkspaceEditTransactionCurrent, physicalPathForUri } from "../../workspace-edit-versions.js";
import { previewFiles, type FilePreview, type PreviewDiff } from "./edit-preview.js";
import { projectReviewSession } from "./project-review.js";
import { watchReviewEntries } from "./framework-entry-watch.js";
import { changeEffects, consentDetail, routerChangeItems, scopeLabel, type RouterChange } from "./router-change-items.js";
import { location } from "./router-migration-items.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { verifyRouterEditorText } from "./router-change-inputs.js";
import { showRouterDetails } from "./router-details.js";
import { postimageRange } from "./router-review-memory.js";

type Session = NonNullable<ReturnType<typeof projectReviewSession>>;
type Result = "back" | "cancelled" | "recheck" | "applied" | "applied-recheck";
const stale = "The source, router evidence or project changed.";
const retry = { title: "Recheck" };
const back = { title: "Back" };

/** Validate the client projection as well as the server proof. Display exactly the replacement we can submit. */
async function authenticate(
  ctx: ClientContext, entry: RouterMigrationEntry, change: RouterMigrationProposal, converted?: WorkspaceEdit,
) {
  const { vscode } = ctx;
  const { workspaceEdit, source } = change;
  await verifyRouterEditorText(ctx, source);
  const visible = await assertWorkspaceEditTransactionCurrent(vscode, workspaceEdit, stale, converted);
  const files = [...previewFiles(vscode, workspaceEdit, visible, stale)];
  const target = files[0];
  const edit = target?.edits[0];
  const selected = entry.source;
  if (!target || !edit || files.length !== 1 || target.edits.length !== 1 || !source.range
    || !selected?.range || selected.workspaceDependency || source.workspaceDependency
    || source.documentVersion !== selected.documentVersion || source.contentRevision !== selected.contentRevision
    || !sameDocumentUri(vscode, source.uri, selected.uri) || !sameDocumentUri(vscode, target.uri, selected.uri)
    || !isDeepStrictEqual(source.range, selected.range) || !isDeepStrictEqual(source.range, edit.range)
    || !change.placements.some(placement => placement.rowId === entry.id)
    || !change.proposalId || !change.planKey || !change.oldText || !change.newText
    || change.oldText !== entry.text || target.file.before.slice(edit.start, edit.end) !== change.oldText
    || edit.newText !== change.newText
    || target.file.before === target.file.after) {
    throw new Error("The replacement is not one exact edit at the reviewed site.");
  }
  return target.file;
}

/** Never navigate using the old range after the source changed. An intervening Undo must also veto the jump. */
async function afterApply(
  ctx: ClientContext, session: Session, cancellation: CancellationTokenSource, change: RouterMigrationProposal, file: FilePreview,
): Promise<Result> {
  const { vscode } = ctx;
  if (!session.sameOrigin()) return "applied";
  const open = { title: "Open Changed Site" };
  const button = await vscode.window.showInformationMessage(
    `Changed one router site in ${file.name}. Recheck after further edits or Undo.`,
    open, retry,
  );
  if (!button || !session.sameOrigin()) return "applied";
  if (button.title === retry.title) return "applied-recheck";
  if (button.title !== open.title) return "applied";
  const target = change.source.uri;
  const current = projectReviewSession(ctx, cancellation, "Checking the changed site");
  const document = vscode.workspace.textDocuments.find(open => sameDocumentUri(vscode, open.uri, target));
  const destination = {
    uri: target, documentVersion: document?.version ?? null,
    contentRevision: aureliaWorkspaceEditContentRevision(file.after),
    range: postimageRange(change.source.range!.start, change.newText),
  };
  const guard = current?.guard({
    projectRootUri: change.projectRootUri, documentVersion: current.params.documentVersion,
  }, [destination]);
  const physical = change.workspaceEdit.aureliaWorkspaceEditTransaction!.documents[0]!.physicalPath;
  if (!guard?.ready() || await physicalPathForUri(vscode, target) !== physical || !await guard.navigate(destination)) {
    if (session.sameOrigin()) await vscode.window.showInformationMessage("The edited source changed again. Recheck before navigating.");
  }
  return "applied";
}

/** One unfiltered site only. No command arguments, caller-provided ranges or client-derived replacement. */
export async function reviewRouterChange(
  ctx: ClientContext, session: Session, cancellation: CancellationTokenSource, compare: PreviewDiff,
  review: RouterMigrationReview, entry: RouterMigrationEntry, target: RouterMigrationEditParams["target"], pageCurrent: () => boolean,
  recordApplied?: (change: RouterMigrationProposal, after: string) => void,
): Promise<Result> {
  const { vscode, lsp, languageClient } = ctx;
  const { token } = cancellation;
  const params: RouterMigrationEditParams = {
    ...session.params, target, siteId: entry.siteId, reviewKey: review.reviewKey, revision: review.revision,
  };
  const owner = languageClient.sessionForUri(params.uri);
  const origin = vscode.window.activeTextEditor?.document;
  if (!owner || !session.sameOrigin()) return "cancelled";
  const read = async (planKey?: string): Promise<RouterChange> => {
    const unsynchronized = unsynchronizedReviewInput(ctx, params.uri);
    if (unsynchronized) throw new Error(unsynchronized);
    if (!pageCurrent() || target !== review.target || target === review.activeProfile) throw new Error(stale);
    const value = await session.read(() => lsp.getRouterMigrationEdit(planKey ? { ...params, planKey } : params, token));
    if (!value || value.status === "unavailable") throw new Error("The router analysis is unavailable. Check Aurelia Output.");
    if (value.status === "unowned" || value.status === "ambiguous") {
      throw new Error("The source no longer belongs to one app. Review from its aurelia.project.json.");
    }
    if (!pageCurrent() || (value.status !== "proposed" && value.status !== "refused")
      || value.target !== target || value.targetRevision !== review.targetRevision || value.siteId !== entry.siteId
      || value.projectKey !== review.projectKey || value.projectRootUri !== review.projectRootUri
      || value.reviewKey !== review.reviewKey || value.revision !== review.revision
      || value.uri !== params.uri || value.documentVersion !== params.documentVersion) throw new Error(stale);
    return value;
  };

  let applied: { change: RouterMigrationProposal; file: FilePreview };
  let watched: ReturnType<typeof watchReviewEntries> | undefined;
  try {
    const change = await read();
    let packageChanged = false;
    if (change.status === "proposed" && change.packageInputs?.length) {
      // Some VS Code versions suppress node_modules events. Supplement the
      // semantic replay while conversion and physical target checks await.
      watched = watchReviewEntries(ctx, owner, change.packageInputs, () => { packageChanged = true; });
    }
    const guard = session.guard(change, [
      ...(change.status === "proposed" ? [change.source] : []),
      ...change.placements.map(placement => placement.placementSource),
    ]);
    const current = () => !packageChanged && pageCurrent() && guard?.ready() === true && !unsynchronizedReviewInput(ctx, params.uri);
    const replay = async () => {
      if (!current()) throw new Error(stale);
      const fresh = await read(change.status === "proposed" ? change.planKey : undefined);
      if (!current() || !isDeepStrictEqual(change, fresh)) throw new Error(stale);
    };
    if (!current()) throw new Error(stale);
    if (change.status === "refused") {
      const inspect = { title: "Compare Placements" };
      const choice = await showRouterDetails(vscode, `Review only · ${entry.operation}`, changeEffects(change),
        [...(change.placements.length ? [inspect] : []), back], replay);
      if (choice === "recheck") return choice;
      if (!choice) return "cancelled";
      if (choice.title !== inspect.title) return "back";
      await replay();
    } else {
      await authenticate(ctx, entry, change);
      if (!current()) throw new Error(stale);
    }
    const items = routerChangeItems(vscode, change);
    for (;;) {
      const item = await vscode.window.showQuickPick(items, {
        title: change.status === "proposed" ? `${scopeLabel(change)} · Before edit → After edit` : scopeLabel(change),
        placeHolder: change.status === "proposed"
          ? "Compare each placement or preview the one change · nothing is applied yet"
          : "Review only · no replacement has been proved",
        matchOnDescription: true, matchOnDetail: true,
      }, token);
      if (!item || token.isCancellationRequested) return "cancelled";
      if (item.action === "back") return "back";
      await replay();
      if (item.action === "details" && item.explanation) {
        const choice = await showRouterDetails(vscode, item.label, item.explanation, [back], replay);
        if (choice === "recheck") return choice;
        if (!choice) return "cancelled";
        await replay();
        continue;
      }
      if (item.action !== "preview" || change.status !== "proposed") return "cancelled";
      const file = await authenticate(ctx, entry, change);
      if (!current()) throw new Error(stale);
      if (!await compare(file, change.source.range!.start.line, token)) return "cancelled";
      await replay();
      await authenticate(ctx, entry, change);
      if (!current()) throw new Error(stale);
      const confirm = { title: "Apply Change" };
      const choice = await vscode.window.showWarningMessage(
        `Apply one change to ${location(vscode, change.source)}?`,
        { modal: true, detail: consentDetail(change, entry.id) }, confirm,
      );
      if (choice?.title !== confirm.title || token.isCancellationRequested) return "cancelled";
      if (!current()) throw new Error(stale);

      // Guard the gap around the last semantic replay, including unedited dependencies
      // opened or changed while protocol conversion, disk and alias checks are pending.
      const inputs = session.watchEdit([change.source.uri]);
      try {
        const edit = await lsp.convertWorkspaceEdit(owner, change.workspaceEdit, token);
        await watched?.ready;
        if (!edit || !inputs.current() || !current()) throw new Error(stale);
        await replay();
        await authenticate(ctx, entry, change, edit);
        if (!inputs.current() || !current()) throw new Error(stale);
        if (!await vscode.workspace.applyEdit(edit)) throw new Error("VS Code could not apply the change.");
      } finally {
        inputs.dispose();
      }
      applied = { change, file };
      break;
    }
  } catch (error) {
    if (token.isCancellationRequested || vscode.window.activeTextEditor?.document !== origin) return "cancelled";
    if (!session.sameOrigin()) {
      await vscode.window.showInformationMessage("The Aurelia workspace changed. No change applied. Run Review Router Migration again.");
      return "cancelled";
    }
    const reason = error instanceof Error ? error.message : stale;
    const action = await vscode.window.showInformationMessage(`No router change applied. ${reason}`, retry);
    return action?.title === retry.title && session.sameOrigin() ? "recheck" : "cancelled";
  } finally {
    watched?.dispose();
  }
  if (session.sameOrigin()) recordApplied?.(applied.change, applied.file.after);
  return afterApply(ctx, session, cancellation, applied.change, applied.file);
}
