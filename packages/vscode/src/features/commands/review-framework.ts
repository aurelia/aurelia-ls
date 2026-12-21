import { isDeepStrictEqual } from "node:util";
import type {
  NavigationContextReview,
  FrameworkMigrationReview, FrameworkReportParams, FrameworkReportResponse, FrameworkReview, RouterMigrationSiteReview,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource } from "vscode";
import { hasSynchronizedLanguage } from "../../client-languages.js";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { frameworkChoices, frameworkReviewItems, type FrameworkView } from "./framework-review-items.js";
import { frameworkPick } from "./framework-pick.js";
import { frameworkEntryFiles, watchReviewEntries } from "./framework-entry-watch.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import type { createRouterMigrationReview } from "./review-router-migration.js";
import { showRouterDetails } from "./router-details.js";
import { chooseFrameworkProject, discoveryOrigin } from "./router-project-switch.js";
import { isFullPreview } from "./router-target.js";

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
  view?: FrameworkView;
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
    let request: Request = {};
    while (!cancellation.token.isCancellationRequested) {
      const session = projectReviewSession(ctx, cancellation, "Reviewing Aurelia framework behavior");
      const document = ctx.vscode.window.activeTextEditor?.document;
      if (!session || !document || !hasSynchronizedLanguage(document)) {
        if (request.app) {
          await ctx.vscode.window.showInformationMessage("Aurelia cannot read the selected app document. Open a template or script in that app.");
          return false;
        }
        const origin = discoveryOrigin(ctx, cancellation.token);
        const app = await chooseFrameworkProject(ctx, origin, cancellation.token);
        if (!app) return false;
        request = { app };
        continue;
      }
      const inputs = session.watchProject();
      try {
        const answer = await reviewFramework(ctx, cancellation, session, inputs, inspectRouter, request);
        if (answer === "choose") {
          if (!session.current()) return false;
          inputs.dispose();
          const app = await chooseFrameworkProject(ctx, session, cancellation.token, request.app);
          if (!app) return false;
          request = { app };
          continue;
        }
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
): Promise<boolean | "recheck" | "choose"> {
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
  const refusal = async (result: FrameworkReportResponse | null): Promise<"choose" | "recheck" | false> => {
    if (!current() || result?.status === "stale") return retry();
    const message = result?.status === "ambiguous" ? "Several projects own this source. Choose the app to review."
      : result?.status === "unowned" ? unavailable : failed;
    const choice = await vscode.window.showInformationMessage(message, { title: "Choose App…" });
    return choice?.title === "Choose App…" && current() ? "choose" : false;
  };

  const initial = await read(params);
  if (initial?.status !== "review") return refusal(initial);
  if (intent.app && (intent.app.projectRootUri !== initial.projectRootUri || intent.app.projectKey !== initial.projectKey)) {
    return notice("This document no longer identifies the same app. Start a new framework review.");
  }
  intent.app = { projectKey: initial.projectKey, projectRootUri: initial.projectRootUri };
  const initialGuard = session.guard(initial, reviewLocations(initial));
  if (!initialGuard?.ready()) return notice(changed);
  const owner = ctx.languageClient.sessionForUri(params.uri);
  if (owner) {
    inputs.monitor(invalidate => watchReviewEntries(ctx, owner, frameworkEntryFiles(initial.active.packages), invalidate));
  }

  const choices = frameworkChoices(initial, initialGuard.unsaved);
  const remembered = intent.target === undefined ? undefined : choices.find(item => item.compareTo === intent.target);
  const observed = inputs.revision;
  const choice = remembered ?? await frameworkPick(ctx, session, inputs, token,
    `Aurelia · ${initial.projectKey} · Active: ${initial.active.label}`,
    "Compare interpretations of current source, not previous installations", choices,
    () => initialGuard.ready() && observed === inputs.revision);
  if (!choice) return false;
  if (choice === "recheck") return choice;
  if (!initialGuard.ready() || observed !== inputs.revision) return retry();
  if (choice.chooseApp) return "choose";
  // Start with navigation for a router proposal. Rule evidence is a separate
  // view of that same app and pin, never part of its placement counts.
  const compareTo = choice.routerTarget ? null : choice.compareTo;
  if (!remembered) intent.view = choice.packages ? "packages" : "all";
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
  const result = await showReview(ctx, cancellation, session, inputs, request, review, intent);
  if (result === "navigation" && review.status === "assessment" && isFullPreview(review.proposed.profile)) {
    const revision = review.proposed.revision;
    if (!revision) return retry();
    const observed = inputs.revision;
    return inspectRouter(cancellation, review.proposed.profile, {
      projectKey: review.projectKey, projectRootUri: review.projectRootUri, activeProfile: review.active.profile,
    }, {
      revision,
      current: async () => {
        // The inventory is a separate read. Same app/active labels do not
        // exclude a manifest-only change during the handoff.
        const fresh = await read(request);
        const same = inputs.revision === observed && fresh?.status === "assessment"
          && fresh.evidenceKey === review.evidenceKey && fresh.activeKey === review.activeKey;
        inputs.dispose();
        return same;
      },
    });
  }
  if (result === "changed") return retry();
  return result === "recheck" ? result : result === "done";
}

/** Navigation filters and placement authority do not carry over to rule evidence. */
export async function reviewRouterRules(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session, inputs: Inputs, inventory: RouterMigrationSiteReview,
  fresh: () => Promise<boolean>,
) {
  const request = { ...session.params, compareTo: inventory.target, presentation: "migration" } as const;
  const review = await readReport(ctx, session, inputs, request, cancellation);
  if (!review || review.status === "unavailable") return "unavailable";
  const full = isFullPreview(inventory.target);
  if (review.status !== "assessment" || review.scope !== (full ? "framework" : "router-only") || review.projectKey !== inventory.projectKey
    || review.projectRootUri !== inventory.projectRootUri || review.active.profile !== inventory.activeProfile
    || review.proposed.profile !== inventory.target || review.proposed.revision !== inventory.targetRevision) return "changed";
  if (full && !await fresh()) return "changed";
  const outcome = await showReview(ctx, cancellation, session, inputs, request, review, {}, "router");
  return outcome === "recheck" ? "changed" : outcome;
}

/** A routing inspection asks only about this app's existing rules and package
 * imports. Don't run project discovery, choose a comparison or infer a build. */
export async function inspectRouterPackages(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session, origin: Inputs,
  active: NavigationContextReview, fresh: () => Promise<boolean>,
) {
  const owner = ctx.languageClient.sessionForUri(session.params.uri);
  if (!owner || origin.revision) return "changed" as const;
  const inputs = session.watchProject();
  try {
    inputs.monitor(invalidate => origin.onDidChange(invalidate));
    const review = await readReport(ctx, session, inputs, session.params, cancellation);
    if (!review || review.status === "unavailable") return "unavailable" as const;
    if (review.status !== "review" || review.proposed || !review.evidenceKey || !review.activeKey
      || review.projectRootUri !== active.projectRootUri || review.projectKey !== active.projectKey
      || review.documentVersion !== active.documentVersion || !isDeepStrictEqual(review.configuration, active.configuration)
      // Installed is a selection policy, not the release at each registration.
      || active.rows.some(row => row.activeProfile != null && row.activeProfile !== review.active.profile
        && !(review.active.profile === "installed" && row.activeProfile === row.installedVersion))) return "changed" as const;
    inputs.monitor(invalidate => watchReviewEntries(ctx, owner, frameworkEntryFiles(review.active.packages), invalidate));
    if (!await fresh() || inputs.revision) return "changed" as const;
    return await showReview(ctx, cancellation, session, inputs, session.params, review, { view: "packages" }, "context");
  } finally { inputs.dispose(); }
}

async function showReview(
  ctx: ClientContext, cancellation: CancellationTokenSource, session: Session, inputs: Inputs,
  request: FrameworkReportParams, review: FrameworkReview | FrameworkMigrationReview, intent: Request = {},
  origin?: "router" | "context",
): Promise<"changed" | "done" | "navigation" | "recheck"> {
  const { vscode } = ctx;
  const { token } = cancellation;
  const guard = session.guard(review, reviewLocations(review));
  if (!guard?.ready()) return "changed";
  const subject = [review.active.label, review.proposed?.label].filter(Boolean).join(" → ");
  const rules = review.status === "assessment" && review.scope === "router-only";
  const items = frameworkReviewItems(vscode, review, guard.unsaved, session.params.uri, origin);
  let view: FrameworkView = intent.view ?? "all";
  if (!items[view].length) view = "all";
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
    const focus = { all: "App", packages: "Package imports", file: "Active file", uncertain: "Unresolved and gaps" }[view];
    const title = rules ? `${review.projectKey} · Router rules · ${review.proposed.label} · read-only`
      : `${review.projectKey} · ${focus} · ${subject}${origin ? " · read-only" : ""}`;
    const placeholder = view === "packages" ? "Search by package, importer or issue · paths do not prove execution" : review.status === "assessment"
      ? "Search current source · unchanged means the two readings agree here"
      : "Select a row for details and source";
    const item = await frameworkPick(ctx, session, inputs, token, title, placeholder, items[view], ready);
    if (!item) return "done";
    if (item === "recheck" || item.show === "recheck") return "recheck";
    if (item.show === "targets") {
      delete intent.target;
      delete intent.view;
      return "recheck";
    }
    if (item.show === "navigation") return origin === "router" || await revalidate() ? "navigation" : "changed";
    if (!await revalidate()) return "changed";
    if (item.show) {
      intent.view = view = item.show;
      continue;
    }
    if (!item.explanation) return "changed";
    const open = { title: "Open Source" };
    const placement = { title: "Open Placement" };
    const back = { title: "Back" };
    const actions = [...(item.source ? [open] : []), ...(item.placement ? [placement] : []), back];
    const action = await showRouterDetails(vscode, item.label, item.explanation, actions,
      async () => await revalidate() ? true : "recheck");
    if (!action) return "done";
    if (action === "recheck" || !await revalidate()) return "changed";
    if (action.title === back.title) continue;
    const source = action.title === open.title ? item.source : action.title === placement.title ? item.placement : null;
    if (!source || !await guard.navigate(source, inputs)) return "changed";
    return "done";
  }
  return "changed";
}

function reviewLocations(review: FrameworkReview | FrameworkMigrationReview) {
  const rows = review.status === "assessment" ? review.rows : review.active.observations;
  return [review.configuration?.source, ...rows.flatMap(row => [row.source, row.placement?.source])];
}
