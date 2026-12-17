import type {
  FrameworkMigrationReview, FrameworkReportParams, FrameworkReportResponse, FrameworkReview, RouterMigrationSiteReview,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { frameworkChoices, frameworkReviewItems } from "./framework-review-items.js";
import { frameworkPick } from "./framework-pick.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import type { createRouterMigrationReview } from "./review-router-migration.js";
import { showRouterDetails } from "./router-details.js";

const changed = "The source, project or framework evidence changed. Run Review Framework Version again.";
const unavailable = "Open a template, script or aurelia.project.json in an active Aurelia project.";
const failed = "Aurelia could not review this framework version. Check Aurelia Output and retry.";
type InspectRouter = ReturnType<typeof createRouterMigrationReview>["inspect"];
type Session = NonNullable<ReturnType<typeof projectReviewSession>>;
type Inputs = ReturnType<Session["watchProject"]>;
type App = Pick<FrameworkReview, "projectRootUri" | "projectKey">;
type Target = NonNullable<FrameworkReportParams["compareTo"]> | null;
interface Request {
  app?: App;
  target?: Target;
}

async function readReport(
  ctx: ClientContext, session: Session, inputs: Inputs, request: FrameworkReportParams, cancellation: CancellationTokenSource,
): Promise<FrameworkReportResponse | null> {
  const ready = () => session.current() && !unsynchronizedReviewInput(ctx, session.params.uri);
  if (!ready()) return { status: "stale" };
  const observed = inputs.revision;
  const value = await session.read(() => ctx.lsp.getFrameworkReport(request, cancellation.token));
  return ready() && inputs.revision === observed ? value : { status: "stale" };
}

/** Command arguments (including command URIs) cannot supply a path, range, profile or previously issued review. */
export function createFrameworkReview(ctx: ClientContext, own: OwnContribution, inspectRouter: InspectRouter) {
  return projectReviewCommand(ctx, own, failed, async cancellation => {
    const request: Request = {};
    while (!cancellation.token.isCancellationRequested) {
      const session = projectReviewSession(ctx, cancellation, "Reviewing Aurelia framework behavior");
      if (!session) {
        await ctx.vscode.window.showInformationMessage(unavailable);
        return false;
      }
      const inputs = session.watchProject();
      try {
        const answer = await reviewFramework(ctx, cancellation, session, inputs, inspectRouter, request);
        if (answer !== "recheck") return answer;
        if (!session.sameOrigin()) return false;
      } finally {
        inputs.dispose();
      }
    }
    return false;
  });
}

async function reviewFramework(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session,
  inputs: Inputs, inspectRouter: InspectRouter, intent: Request,
): Promise<boolean | "recheck"> {
  const { vscode } = ctx;
  const { token } = cancellation;
  const { current, params } = session;
  const unsynced = () => unsynchronizedReviewInput(ctx, params.uri);
  const notice = async (message: string): Promise<false> => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(unsynced() ?? message);
    return false;
  };
  const read = (request: FrameworkReportParams) => readReport(ctx, session, inputs, request, cancellation);
  const retry = async (): Promise<"recheck" | false> => {
    if (!session.sameOrigin()) return notice(changed);
    const action = await vscode.window.showInformationMessage(unsynced() ?? changed, { title: "Recheck" });
    return action?.title === "Recheck" && session.sameOrigin() ? "recheck" : false;
  };
  const refusal = (result: FrameworkReportResponse | null) => {
    if (!current() || result?.status === "stale") return retry();
    if (result?.status === "ambiguous") return notice("Several projects own this source. Open the intended project's aurelia.project.json.");
    return notice(result?.status === "unowned" ? unavailable : failed);
  };

  const initial = await read(params);
  if (initial?.status !== "review") return refusal(initial);
  if (intent.app && (intent.app.projectRootUri !== initial.projectRootUri || intent.app.projectKey !== initial.projectKey)) {
    return notice("This document no longer identifies the same app. Start a new framework review.");
  }
  intent.app = { projectKey: initial.projectKey, projectRootUri: initial.projectRootUri };
  const initialGuard = session.guard(initial, reviewLocations(initial));
  if (!initialGuard?.ready()) return notice(changed);

  const choices = frameworkChoices(initial);
  const remembered = choices.find(item => item.compareTo === intent.target);
  const observed = inputs.revision;
  const choice = remembered ?? await frameworkPick(ctx, session, inputs, token,
    `Aurelia · ${initial.projectKey} · Active: ${initial.active.label}`,
    "Review the active profile or compare without changing it", choices,
    () => initialGuard.ready() && observed === inputs.revision);
  if (!choice) return false;
  if (choice === "recheck") return choice;
  if (!initialGuard.ready() || observed !== inputs.revision) return retry();
  // Start with navigation for a router proposal. Rule evidence is a separate
  // view of that same app and pin, never part of its placement counts.
  const compareTo = choice.routerTarget ? null : choice.compareTo;
  if (!choice.routerTarget) intent.target = compareTo;
  const request: FrameworkReportParams = compareTo == null ? params : { ...params, compareTo, presentation: "migration" };
  const review = await read(request);
  if (review?.status !== "review" && review?.status !== "assessment") return refusal(review);
  if (review.activeKey !== initial.activeKey || review.projectRootUri !== initial.projectRootUri
    || review.projectKey !== initial.projectKey || (review.proposed?.profile ?? null) !== compareTo
    || (review.status === "assessment" ? review.scope !== "framework" : compareTo != null)) return retry();

  if (choice.routerTarget) {
    if (!session.guard(review, reviewLocations(review))?.ready()) return notice(changed);
    inputs.dispose();
    return inspectRouter(cancellation, choice.routerTarget, {
      projectKey: review.projectKey, projectRootUri: review.projectRootUri, activeProfile: review.active.profile,
    });
  }
  const result = await showReview(ctx, cancellation, session, inputs, request, review);
  if (result === "changed") return retry();
  return result === "recheck" ? result : result === "done";
}

/** Navigation filters and placement authority do not carry over to rule evidence. */
export async function reviewRouterRules(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session, inputs: Inputs, inventory: RouterMigrationSiteReview,
) {
  const request = { ...session.params, compareTo: inventory.target, presentation: "migration" } as const;
  const review = await readReport(ctx, session, inputs, request, cancellation);
  if (!review || review.status === "unavailable") return "unavailable";
  if (review.status !== "assessment" || review.scope !== "router-only" || review.projectKey !== inventory.projectKey
    || review.projectRootUri !== inventory.projectRootUri || review.active.profile !== inventory.activeProfile
    || review.proposed.profile !== inventory.target || review.proposed.revision !== inventory.targetRevision) return "changed";
  const outcome = await showReview(ctx, cancellation, session, inputs, request, review);
  return outcome === "recheck" ? "changed" : outcome;
}

async function showReview(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session, inputs: Inputs,
  request: FrameworkReportParams, review: FrameworkReview | FrameworkMigrationReview,
): Promise<"changed" | "done" | "navigation" | "recheck"> {
  const { vscode } = ctx;
  const { token } = cancellation;
  const guard = session.guard(review, reviewLocations(review));
  if (!guard?.ready()) return "changed";
  const subject = [review.active.label, review.proposed?.label].filter(Boolean).join(" → ");
  const rules = review.status === "assessment" && review.scope === "router-only";
  const title = rules ? `${review.projectKey} · Router rules · ${review.proposed.label} · read-only` : `${review.projectKey} · ${subject}`;
  const items = frameworkReviewItems(vscode, review, guard.unsaved);
  let visible = items.all;
  const observed = inputs.revision;
  const ready = () => guard.ready() && inputs.revision === observed;
  const revalidate = async () => {
    if (!ready()) return false;
    const fresh = await readReport(ctx, session, inputs, request, cancellation);
    return ready() && fresh?.status === review.status && fresh.evidenceKey === review.evidenceKey
      && (fresh.status === "review" || (review.status === "assessment" && fresh.scope === review.scope))
      && fresh.activeKey === review.activeKey && fresh.proposed?.profile === review.proposed?.profile;
  };
  while (ready() && !unsynchronizedReviewInput(ctx, session.params.uri)) {
    const placeholder = review.status === "assessment"
      ? "Search by rule, area or file · not router placements · no changes to Problems"
      : "Select a row for details and source";
    const item = await frameworkPick(ctx, session, inputs, token, title, placeholder, visible, ready);
    if (!item) return "done";
    if (item === "recheck" || item.show === "recheck") return "recheck";
    if (item.show === "navigation") return "navigation";
    if (!await revalidate()) return "changed";
    if (item.show) {
      visible = items[item.show];
      continue;
    }
    if (!item.explanation) return "changed";
    const open = { title: "Open Source" };
    const back = { title: "Back" };
    const action = await showRouterDetails(vscode, item.label, item.explanation, item.source ? [open, back] : [back],
      async () => await revalidate() ? true : "recheck");
    if (!action) return "done";
    if (action === "recheck" || !await revalidate()) return "changed";
    if (action.title === back.title) continue;
    if (action.title !== open.title || !item.source) return "changed";
    if (!await guard.navigate(item.source, inputs)) return "changed";
    return "done";
  }
  return "changed";
}

function reviewLocations(review: FrameworkReview | FrameworkMigrationReview) {
  const rows = review.status === "assessment" ? review.rows : review.active.observations;
  return [review.configuration?.source, ...rows.map(row => row.source)];
}
