import type { LatestRouterMigrationTarget, RouterMigrationParams } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { migrationFilters, migrationItems, relatedSources, type MigrationFilter } from "./router-migration-items.js";
import { createPreviewDiff, type PreviewDiff } from "./edit-preview.js";
import { reviewRouterChange } from "./preview-router-change.js";
import { unsynchronizedRouterInput } from "./router-change-inputs.js";
import { showRouterDetails } from "./router-details.js";

const unavailable = "Open a template, script or aurelia.project.json in the Aurelia app to review.";
// Checked against the catalog without bundling the semantic runtime into the client.
const target: LatestRouterMigrationTarget = "redesign-2595-a46dfd2565";
const failed = "Aurelia could not review this app's router migration. Check Aurelia Output and retry.";
const changed = "The source, project or router evidence changed. Run Review Router Migration to #2595 again.";

export function createRouterMigrationReview(ctx: ClientContext, own: OwnContribution) {
  const compare = createPreviewDiff(ctx, own, "aurelia-router-preview", "Router change");
  return projectReviewCommand(ctx, own, failed, async cancellation => {
    let applied = false;
    while (!cancellation.token.isCancellationRequested) {
      const result = await reviewRouterMigration(ctx, cancellation, compare);
      if (result === "applied-recheck") applied = true;
      else if (result !== "recheck") return result || applied;
    }
    return applied;
  });
}

/** The command is the opt-in. The active project, pinned target and destinations never come from its arguments. */
async function reviewRouterMigration(
  ctx: ClientContext, cancellation: CancellationTokenSource, compare: PreviewDiff,
): Promise<boolean | "recheck" | "applied-recheck"> {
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
  const retryChanged = async (): Promise<"recheck" | false> => {
    if (!session.sameOrigin()) {
      await notice(changed);
      return false;
    }
    const recheck = { title: "Recheck" };
    const choice = await vscode.window.showInformationMessage("Router evidence changed. Discard these results and recheck?", recheck);
    return session.sameOrigin() && choice?.title === recheck.title ? "recheck" : false;
  };

  while (session.current()) {
    const unavailableInput = unsynchronizedRouterInput(ctx, session.params.uri);
    if (unavailableInput) {
      const choice = await vscode.window.showInformationMessage(unavailableInput, { title: "Recheck" });
      return choice?.title === "Recheck" && session.sameOrigin() ? "recheck" : false;
    }
    const params: RouterMigrationParams = {
      ...session.params, ...filter, target, reviewKey,
      page: { size: 25, cursor: cursors.at(-1) },
    };
    const review = await read(params);
    if (!session.current()) return notice(changed);
    if (unsynchronizedRouterInput(ctx, session.params.uri)) return "recheck";
    if (review?.status === "ambiguous") return notice("Several projects own this file. Open the intended project's aurelia.project.json.");
    if (review?.status === "unowned") return notice(unavailable);
    if (review?.status === "stale") return retryChanged();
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
    if (item.action === "recheck") return session.sameOrigin() ? "recheck" : notice(changed);
    if (!guard.ready()) return retryChanged();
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
        return retryChanged();
      }
      return true;
    };
    const valid = await revalidate();
    if (valid === "recheck") return valid;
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
    const change = { title: "Review Change" };
    const back = { title: "Back" };
    const details = { title: "Outcomes" };
    const actions = [
      ...(item.source ? [open] : []), ...(more.length ? [other] : []),
      ...(item.entry && !filter.siteId && review.totals.rows > review.totals.sites ? [placements] : []),
      ...(item.entry ? [change] : []),
    ];
    let button = await showRouterDetails(vscode, item.label, item.explanation,
      [...actions, ...(item.outcomes ? [details] : []), back], revalidate);
    if (button === "recheck") return button;
    if (item.outcomes && button?.title === details.title) {
      const valid = await revalidate();
      if (valid === "recheck") return valid;
      if (!valid) return false;
      button = await showRouterDetails(vscode, item.label, item.outcomes, [...actions, back], revalidate);
      if (button === "recheck") return button;
    }
    if (!button || token.isCancellationRequested) return true;
    if (!guard.ready()) return retryChanged();
    if (button.title === back.title) continue;
    if (button.title === change.title && item.entry) {
      const result = await reviewRouterChange(ctx, session, cancellation, compare, review, item.entry, target, guard.ready);
      if (result === "back") continue;
      if (result === "recheck" || result === "applied-recheck") return result;
      return result === "applied";
    }
    if (button.title === placements.title && item.entry) {
      filter = { siteId: item.entry.siteId };
      cursors = [null];
      continue;
    }
    if (button.title !== open.title && button.title !== other.title) return false;
    const current = await revalidate();
    if (current === "recheck") return current;
    if (!current) return false;
    let source = item.source;
    if (button.title === other.title) {
      source = (await vscode.window.showQuickPick(more, { title, placeHolder: "Open an owner, registration or declaration" }, token))?.source;
      if (!source) continue;
      const fresh = await revalidate();
      if (fresh === "recheck") return fresh;
      if (!fresh) return false;
    }
    if (!source || !await guard.navigate(source)) return notice(changed);
    return true;
  }
  return notice(changed);
}
