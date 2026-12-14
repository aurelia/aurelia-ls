import type { LatestRouterMigrationTarget, RouterMigrationParams } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { migrationFilters, migrationItems, relatedSources, type MigrationFilter } from "./router-migration-items.js";

const unavailable = "Open a template, script or aurelia.project.json in the Aurelia app to review.";
// Checked against the catalog without bundling the semantic runtime into the client.
const target: LatestRouterMigrationTarget = "redesign-2595-a46dfd2565";
const failed = "Aurelia could not review this app's router migration. Check Aurelia Output and retry.";
const changed = "The source, project or router evidence changed. Run Review Router Migration to #2595 again.";

export function createRouterMigrationReview(ctx: ClientContext, own: OwnContribution) {
  return projectReviewCommand(ctx, own, failed, cancellation => reviewRouterMigration(ctx, cancellation));
}

/** The command is the opt-in. The active project, pinned target and destinations never come from its arguments. */
async function reviewRouterMigration(ctx: ClientContext, cancellation: CancellationTokenSource): Promise<boolean> {
  const { vscode, lsp } = ctx;
  const { token } = cancellation;
  const notice = async (message: string) => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(message);
    return false;
  };
  const session = projectReviewSession(ctx, cancellation, "Reviewing router migration to #2595");
  if (!session) return notice(unavailable);
  const read = (params: RouterMigrationParams) => session.read(() => lsp.getRouterMigration(params, token));

  // Retain cursors, not earlier page contents. Back/Previous are fresh reads of the same evidence.
  let filter: MigrationFilter = {};
  let cursors: (string | null)[] = [null];
  let reviewKey: string | undefined;
  const reset = () => {
    filter = {};
    cursors = [null];
    reviewKey = undefined;
  };
  const retryChanged = async () => {
    if (!session.current()) return notice(changed);
    const recheck = { title: "Recheck" };
    const choice = await vscode.window.showInformationMessage("Router evidence changed. Discard these results and recheck?", recheck);
    if (!session.current() || !choice) return false;
    reset();
    return true;
  };

  while (session.current()) {
    const params: RouterMigrationParams = {
      ...session.params, ...filter, target, reviewKey,
      page: { size: 25, cursor: cursors.at(-1) },
    };
    const review = await read(params);
    if (!session.current()) return notice(changed);
    if (review?.status === "ambiguous") return notice("Several projects own this file. Open the intended project's aurelia.project.json.");
    if (review?.status === "unowned") return notice(unavailable);
    if (review?.status === "stale") {
      if (await retryChanged()) continue;
      return false;
    }
    if (review?.status !== "review") return notice(failed);
    if (review.target !== params.target || (reviewKey && review.reviewKey !== reviewKey)) return notice(changed);
    reviewKey = review.reviewKey;
    const related = new Map(review.rows.map(row => [row.id, relatedSources(vscode, row)]));
    const guard = session.guard(review, [
      review.configuration?.source, ...review.rows.map(row => row.source),
      ...[...related.values()].flatMap(items => items.map(item => item.source)),
    ]);
    if (!guard?.ready()) return notice(changed);
    const title = `${review.projectKey} · Router proposal #2595 · ${review.targetRevision.slice(0, 10)}`;
    const items = migrationItems(vscode, review, filter, cursors.length, guard.unsaved);
    const item = await vscode.window.showQuickPick(items, {
      title, placeHolder: "Search this page or filter across the project · select a row for details",
      matchOnDescription: true, matchOnDetail: true,
    }, token);
    if (!item || token.isCancellationRequested) return false;
    if (item.action === "recheck") {
      reset();
      continue;
    }
    if (!guard.ready()) return notice(changed);
    if (item.action === "next" && review.page.nextCursor) {
      cursors.push(review.page.nextCursor);
      continue;
    }
    if (item.action === "previous" && cursors.length > 1) {
      cursors.pop();
      continue;
    }
    // A user can leave a picker or dialog open across changes to closed
    // registrations, manifests and routes. Check the same page before
    // presenting its next surface, not just when jumping to source.
    const revalidate = async () => {
      if (!guard.ready()) return notice(changed);
      const fresh = await read({ ...params, reviewKey: review.reviewKey });
      if (!guard.ready()) return notice(changed);
      if (fresh == null || fresh.status === "unavailable") return notice(failed);
      if (fresh.status !== "review" || fresh.target !== review.target
        || fresh.evidenceKey !== review.evidenceKey || fresh.reviewKey !== review.reviewKey) {
        return await retryChanged() ? "restart" : false;
      }
      return true;
    };
    const valid = await revalidate();
    if (valid === "restart") continue;
    if (!valid) return false;
    if (item.action === "filter") {
      const config = review.configuration?.source;
      const fromConfig = config != null && sameDocumentUri(vscode, config.uri, params.uri);
      const selection = await vscode.window.showQuickPick(migrationFilters(review, filter, fromConfig), {
        title, placeHolder: "Choose a status, kind, owner or file scope. Select a filter again to clear it.",
      }, token);
      if (!selection) continue;
      if (!guard.ready()) return notice(changed);
      filter = selection.filter;
      cursors = [null];
      continue;
    }
    if (!item.explanation) return false;
    const more = item.rowId ? related.get(item.rowId) ?? [] : [];
    const open = { title: "Open Source" };
    const other = { title: "Related Sources" };
    const placements = { title: "All Placements" };
    const back = { title: "Back" };
    const details = { title: "Outcomes" };
    const actions = [
      ...(item.source ? [open] : []), ...(more.length ? [other] : []),
      ...(item.entry && !filter.siteId && review.totals.rows > review.totals.sites ? [placements] : []),
    ];
    let button = await vscode.window.showInformationMessage(item.label, { modal: true, detail: item.explanation },
      ...actions, ...(item.outcomes ? [details] : []), back);
    if (item.outcomes && button?.title === details.title) {
      const valid = await revalidate();
      if (valid === "restart") continue;
      if (!valid) return false;
      button = await vscode.window.showInformationMessage(item.label, { modal: true, detail: item.outcomes }, ...actions, back);
    }
    if (!button || token.isCancellationRequested) return true;
    if (!guard.ready()) return notice(changed);
    if (button.title === back.title) continue;
    if (button.title === placements.title && item.entry) {
      filter = { siteId: item.entry.siteId };
      cursors = [null];
      continue;
    }
    if (button.title !== open.title && button.title !== other.title) return false;
    const current = await revalidate();
    if (current === "restart") continue;
    if (!current) return false;
    let source = item.source;
    if (button.title === other.title) {
      source = (await vscode.window.showQuickPick(more, { title, placeHolder: "Open an owner, registration or declaration" }, token))?.source;
      if (!source) continue;
      const fresh = await revalidate();
      if (fresh === "restart") continue;
      if (!fresh) return false;
    }
    if (!source || !await guard.navigate(source)) return notice(changed);
    return true;
  }
  return notice(changed);
}
