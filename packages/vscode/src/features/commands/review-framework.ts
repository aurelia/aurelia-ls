import type {
  FrameworkMigrationReview, FrameworkReportParams, FrameworkReportResponse, FrameworkReview,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { frameworkChoices, frameworkReviewItems } from "./framework-review-items.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import type { createRouterMigrationReview } from "./review-router-migration.js";
import { showRouterDetails } from "./router-details.js";

const changed = "The source, project or framework evidence changed. Run Review Framework Version again.";
const unavailable = "Open a template, script or aurelia.project.json in an active Aurelia project.";
const failed = "Aurelia could not review this framework version. Check Aurelia Output and retry.";
type InspectRouter = ReturnType<typeof createRouterMigrationReview>["inspect"];
type Session = NonNullable<ReturnType<typeof projectReviewSession>>;

/** Command arguments (including command URIs) cannot supply a path, range, profile or previously issued review. */
export function createFrameworkReview(ctx: ClientContext, own: OwnContribution, inspectRouter: InspectRouter) {
  return projectReviewCommand(ctx, own, failed, async cancellation => {
    const session = projectReviewSession(ctx, cancellation, "Reviewing Aurelia framework behavior");
    if (!session) {
      await ctx.vscode.window.showInformationMessage(unavailable);
      return false;
    }
    const inputs = session.watchProject();
    try {
      return await reviewFramework(ctx, cancellation, session, inputs, inspectRouter);
    } finally {
      inputs.dispose();
    }
  });
}

async function reviewFramework(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session,
  inputs: ReturnType<Session["watchProject"]>, inspectRouter: InspectRouter,
): Promise<boolean> {
  const { vscode, lsp } = ctx;
  const { token } = cancellation;
  const { current, params } = session;
  const unsynced = () => unsynchronizedReviewInput(ctx, params.uri);
  const notice = async (message: string) => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(unsynced() ?? message);
    return false;
  };
  const read = async (request: FrameworkReportParams): Promise<FrameworkReportResponse | null> => {
    if (!current() || unsynced()) return { status: "stale" };
    const observed = inputs.revision;
    const value = await session.read(() => lsp.getFrameworkReport(request, token));
    return current() && inputs.revision === observed && !unsynced() ? value : { status: "stale" };
  };
  const refusal = (result: FrameworkReportResponse | null) => {
    if (!current() || result?.status === "stale") return notice(changed);
    if (result?.status === "ambiguous") return notice("Several projects own this source. Open the intended project's aurelia.project.json.");
    return notice(result?.status === "unowned" ? unavailable : failed);
  };

  const initial = await read(params);
  if (initial?.status !== "review") return refusal(initial);
  const initialGuard = session.guard(initial, reviewLocations(initial));
  if (!initialGuard?.ready()) return notice(changed);

  const choice = await vscode.window.showQuickPick(frameworkChoices(initial), {
    title: `Aurelia · ${initial.projectKey} · Active: ${initial.active.label}`,
    placeHolder: "Review the active profile or compare without changing it",
    matchOnDescription: true,
  }, token);
  if (!choice) return false;
  if (!initialGuard.ready()) return notice(changed);
  // A router proposal needs the placement inventory, not a second, partial
  // framework interpretation. Reprove the active app before that handoff.
  const compareTo = choice.routerTarget ? null : choice.compareTo;
  const request: FrameworkReportParams = compareTo == null ? params : { ...params, compareTo, presentation: "migration" };
  const review = await read(request);
  if (review?.status !== "review" && review?.status !== "assessment") return refusal(review);
  if (review.activeKey !== initial.activeKey || review.projectRootUri !== initial.projectRootUri
    || review.projectKey !== initial.projectKey || (review.proposed?.profile ?? null) !== compareTo
    || (review.status === "assessment") !== (compareTo != null)) return notice(changed);

  const guard = session.guard(review, reviewLocations(review));
  if (!guard?.ready()) return notice(changed);
  if (choice.routerTarget) {
    inputs.dispose();
    return inspectRouter(cancellation, choice.routerTarget, {
      projectKey: review.projectKey, projectRootUri: review.projectRootUri, activeProfile: review.active.profile,
    });
  }
  const subject = [review.active.label, review.proposed?.label].filter(Boolean).join(" → ");
  const title = `${review.projectKey} · ${subject}`;
  const items = frameworkReviewItems(vscode, review, guard.unsaved);
  let visible = items.all;
  const revalidate = async () => {
    if (!guard.ready()) return false;
    const fresh = await read(request);
    return guard.ready() && fresh?.status === review.status && fresh.evidenceKey === review.evidenceKey
      && fresh.activeKey === review.activeKey && fresh.proposed?.profile === review.proposed?.profile;
  };
  while (guard.ready() && !unsynced()) {
    const item = await vscode.window.showQuickPick(visible, {
      title, placeHolder: review.status === "assessment"
        ? "Search by rule, area or file · not router placements · no changes to Problems"
        : "Select a row for details and source",
      matchOnDescription: true, matchOnDetail: true,
    }, token);
    if (!item) return true;
    if (!await revalidate()) return notice(changed);
    if (item.show) {
      visible = items[item.show];
      continue;
    }
    if (!item.explanation) return false;
    const open = { title: "Open Source" };
    const back = { title: "Back" };
    const action = await showRouterDetails(vscode, item.label, item.explanation, item.source ? [open, back] : [back],
      async () => await revalidate() ? true : "recheck");
    if (!action) return true;
    if (action === "recheck" || !await revalidate()) return notice(changed);
    if (action.title === back.title) continue;
    if (action.title !== open.title || !item.source) return false;
    if (!await guard.navigate(item.source, inputs)) return notice(changed);
    return true;
  }
  return notice(changed);
}

function reviewLocations(review: FrameworkReview | FrameworkMigrationReview) {
  const rows = review.status === "assessment" ? review.rows : review.active.observations;
  return [review.configuration?.source, ...rows.map(row => row.source)];
}
