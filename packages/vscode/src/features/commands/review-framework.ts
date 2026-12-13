import type { FrameworkReportParams, FrameworkReportResponse, FrameworkReview } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { frameworkChoices, frameworkReviewItems } from "./framework-review-items.js";

const changed = "The source, project or framework evidence changed. Run Review Framework Version again.";
const unavailable = "Open a template, script or aurelia.project.json in an active Aurelia project.";
const failed = "Aurelia could not review this framework version. Check Aurelia Output and retry.";

/** Command arguments (including command URIs) cannot supply a path, range, profile or previously issued review. */
export function createFrameworkReview(ctx: ClientContext, own: OwnContribution) {
  return projectReviewCommand(ctx, own, failed, cancellation => reviewFramework(ctx, cancellation));
}

async function reviewFramework(ctx: ClientContext, cancellation: CancellationTokenSource): Promise<boolean> {
  const { vscode, lsp } = ctx;
  const { token } = cancellation;
  const notice = async (message: string) => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(message);
    return false;
  };
  const session = projectReviewSession(ctx, cancellation, "Reviewing Aurelia framework behavior");
  if (session == null) return notice(unavailable);
  const { current, params } = session;
  const read = (request: FrameworkReportParams) => session.read(() => lsp.getFrameworkReport(request, token));
  const refusal = (result: FrameworkReportResponse | null) => {
    if (!current() || result?.status === "stale") return notice(changed);
    if (result?.status === "ambiguous") return notice("Several projects own this source. Open the intended project's aurelia.project.json.");
    return notice(result?.status === "unowned" ? unavailable : failed);
  };

  const initial = await read(params);
  if (!current() || initial?.status !== "review") return refusal(initial);
  const initialGuard = session.guard(initial, reviewLocations(initial));
  if (!initialGuard?.ready()) return notice(changed);

  const choice = await vscode.window.showQuickPick(frameworkChoices(initial), {
    title: `Aurelia · ${initial.projectKey} · Active: ${initial.active.label}`,
    placeHolder: "Review the active profile or compare without changing it",
    matchOnDescription: true,
  }, token);
  if (!choice) return false;
  if (!initialGuard.ready()) return notice(changed);
  const request = choice.compareTo == null ? params : { ...params, compareTo: choice.compareTo };
  const review = choice.compareTo == null ? initial : await read(request);
  if (!current() || review?.status !== "review") return refusal(review);
  if (review.activeKey !== initial.activeKey || review.projectRootUri !== initial.projectRootUri
    || review.projectKey !== initial.projectKey || (review.proposed?.profile ?? null) !== choice.compareTo) {
    return notice(changed);
  }

  const guard = review === initial ? initialGuard : session.guard(review, reviewLocations(review));
  if (guard == null) return notice(changed);
  const { ready, unsaved } = guard;
  const subject = [review.active.label, review.proposed?.label].filter(Boolean).join(" → ");
  const title = `${review.projectKey} · ${subject}`;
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
    if (!await guard.navigate(source)) return notice(changed);
    return true;
  }
  return notice(changed);
}

function reviewLocations(review: FrameworkReview) {
  return [
    review.configuration?.source,
    ...review.changes.map(row => row.source),
    ...review.unchanged.map(row => row.source),
    ...review.active.observations.map(row => row.source),
    ...(review.proposed?.observations.map(row => row.source) ?? []),
  ];
}
