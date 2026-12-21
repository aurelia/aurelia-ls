import type { CancellationTokenSource } from "vscode";
import type { NavigationContextReview, RouterMigrationParams, RouterMigrationSiteReview } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { hasSynchronizedLanguage } from "../../client-languages.js";
import { createPreviewDiff, type PreviewDiff } from "./edit-preview.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { reviewRouterRules } from "./review-framework.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { RouterChecks } from "./router-checks.js";
import { showRouterDetails } from "./router-details.js";
import { createRouterGuide } from "./router-guide.js";
import { showGuideAndReturn } from "./router-guide-return.js";
import { migrationFilters, type MigrationFilter } from "./router-migration-items.js";
import { routerPick } from "./router-pick.js";
import { chooseRouterProject, discoveryOrigin, type RouterApp } from "./router-project-switch.js";
import { candidate, corrected } from "./router-target.js";
import { RouterReviewMemory } from "./router-review-memory.js";
import { readRouterSites, sameRouterInventory, sameRouterSelection } from "./router-review-pages.js";
import { projectItems } from "./router-site-items.js";
import { inspectRouterSite, ReviewChanged } from "./router-site-review.js";
import { comparableRelease, inspectedSite } from "./inspected-site.js";

const unavailable = "Open a template, script or aurelia.project.json in the Aurelia app to review.";
const failed = "Aurelia could not review this app's router migration. Check Aurelia Output and retry.";
const changed = "The source, project or router evidence changed. Review the intended router target again.";

interface Tools {
  memory: RouterReviewMemory;
  checks: RouterChecks;
  guide: ReturnType<typeof createRouterGuide>;
  compare: PreviewDiff | null;
}

type ActiveApp = RouterApp & Pick<RouterMigrationSiteReview, "activeProfile">;

/** Never carry server ids, cursors, results or guards between reviews. */
interface Scope {
  target: RouterMigrationParams["target"];
  handoff?: { revision: string; current(): Promise<boolean> };
  filter: MigrationFilter;
  app?: RouterApp & { activeProfile?: RouterMigrationSiteReview["activeProfile"] };
  applied: boolean;
}

export function createRouterMigrationReview(ctx: ClientContext, own: OwnContribution) {
  const tools: Tools = {
    compare: createPreviewDiff(ctx, own, "aurelia-router-preview", "Router change"),
    guide: createRouterGuide(ctx, own),
    memory: new RouterReviewMemory(ctx.vscode),
    checks: new RouterChecks(),
  };
  const review = async (cancellation: CancellationTokenSource, available: Tools, scope: Scope) => {
    while (!cancellation.token.isCancellationRequested) {
      const result = await reviewProject(ctx, cancellation, scope, available);
      if (result !== "recheck") return scope.applied || result;
    }
    return scope.applied;
  };
  return {
    to20: projectReviewCommand(ctx, own, failed, cancellation =>
      review(cancellation, tools, { target: candidate, filter: {}, applied: false })),
    command: projectReviewCommand(ctx, own, failed, cancellation =>
      review(cancellation, tools, { target: corrected, filter: {}, applied: false })),
    // This is an explicit site migration request, not the read-only framework
    // handoff. No command arguments, stored project selection or previous site ID.
    fromCursor: async (
      cancellation: CancellationTokenSource, session: NonNullable<ReturnType<typeof projectReviewSession>>,
      active: NavigationContextReview, fresh: () => Promise<boolean>,
    ) => {
      const owner = ctx.languageClient.sessionForUri(session.params.uri);
      const release = comparableRelease(active);
      if (!owner || !release) return "unavailable" as const;
      const inputs = session.watchProject();
      const current = () => session.current() && !inputs.revision && !unsynchronizedReviewInput(ctx, session.params.uri);
      try {
        const index = await session.read(() => readRouterSites(ctx.lsp, {
          ...session.params, target: candidate, currentFile: true,
        }, cancellation.token));
        if (!current() || index.status === "stale") throw new ReviewChanged();
        if (index.status !== "review") return "unavailable" as const;
        const site = inspectedSite(active, index.first, index.rows);
        if (!site) return "unavailable" as const;
        const checks = tools.checks.forReview(ctx.vscode, owner, index, tools.memory.history(owner, index.first));
        return await inspectRouterSite(ctx, session, cancellation, index.first, site, current, {
          ...tools, checks, inputs, compare: release === "2.0.0-rc.2" ? tools.compare : null,
          cursor: { active, fresh, release },
        });
      } catch (error) {
        if (error instanceof ReviewChanged) return "stale" as const;
        throw error;
      } finally { inputs.dispose(); }
    },
    // Framework comparison is inspection only. Keep the diff/apply path
    // unreachable there, including after switching app, pin or rechecking.
    inspect: (cancellation: CancellationTokenSource, target: Scope["target"], app: ActiveApp, handoff?: Scope["handoff"]) =>
      review(cancellation, { ...tools, compare: null }, { target, app, handoff, filter: {}, applied: false }),
  };
}

/** The active editor selects the app. A switch opens an authenticated app
 * document and starts here again; command arguments never select a path. */
async function reviewProject(
  ctx: ClientContext, cancellation: CancellationTokenSource, scope: Scope, tools: Tools,
): Promise<boolean | "recheck"> {
  const { vscode, lsp } = ctx;
  const { token } = cancellation;
  const notice = async (message: string): Promise<false> => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(message);
    return false;
  };
  const session = projectReviewSession(ctx, cancellation, "Reviewing router migration");
  const otherApp = { title: "Choose App…" };
  const openGuide = { title: "Open Guide" };
  const document = vscode.window.activeTextEditor?.document;
  if (!session || !document || !hasSynchronizedLanguage(document)) {
    // An unowned editor can launch discovery, but cannot supply an app identity.
    const origin = discoveryOrigin(ctx, token);
    const selected = await chooseRouterProject(ctx, origin, token, scope.target, undefined, () => tools.guide("start", origin.current));
    if (!selected) return false;
    scope.app = selected.app;
    scope.filter = {};
    return "recheck";
  }
  const owner = ctx.languageClient.sessionForUri(session.params.uri);
  if (!owner) return notice(unavailable);
  const params = { ...session.params, target: scope.target };
  const unsynced = () => unsynchronizedReviewInput(ctx, params.uri);
  const retry = async (reason: string): Promise<"recheck" | false> => {
    if (!session.sameOrigin()) return notice(changed);
    const choice = await vscode.window.showInformationMessage(reason, { title: "Recheck" }, otherApp, openGuide);
    if (choice?.title === otherApp.title && session.current()) return await choose() ? "recheck" : false;
    if (choice?.title === openGuide.title && session.current()) await tools.guide("start", session.current);
    return choice?.title === "Recheck" && session.sameOrigin() ? "recheck" : false;
  };
  const choose = async (app?: RouterApp) => {
    const selected = await chooseRouterProject(ctx, session, token, scope.target, app);
    if (!selected) return false;
    scope.target = selected.target;
    scope.app = selected.app;
    scope.filter = {};
    return true;
  };

  const inputs = session.watchProject();
  try {
    const blocked = unsynced();
    if (blocked) return await retry(blocked);
    let verified = inputs.revision;
    const index = await session.read(() => readRouterSites(lsp, params, token));
    if (!session.current()) throw new ReviewChanged();
    if (index.status === "ambiguous" || index.status === "unowned" || index.status === "unavailable") {
      const choice = await vscode.window.showInformationMessage(index.status === "ambiguous"
        ? "Several apps own this file. Choose an app to review." : index.status === "unowned" ? unavailable : failed, otherApp, openGuide);
      if (!session.current()) return false;
      if (choice?.title === openGuide.title) return await tools.guide("start", session.current);
      return choice?.title === otherApp.title && await choose() ? "recheck" : false;
    }
    if (index.status !== "review") throw new ReviewChanged();
    const { first } = index;
    if (scope.app && (scope.app.projectKey !== first.projectKey || scope.app.projectRootUri !== first.projectRootUri)) {
      return notice("The selected document no longer identifies that app. Open a file in the intended app and review again.");
    }
    if (scope.app?.activeProfile && scope.app.activeProfile !== first.activeProfile) {
      return notice("The active interpretation changed. Run Review Framework Version again.");
    }
    if (scope.handoff) {
      if (first.targetRevision !== scope.handoff.revision || !await scope.handoff.current() || !session.current()) {
        return notice("Project inputs changed while opening router sites. Run Review Framework Version again.");
      }
      delete scope.handoff;
    }
    scope.app = { projectKey: first.projectKey, projectRootUri: first.projectRootUri };
    const guard = session.guard(first, [first.configuration?.source, ...index.rows.map(site => site.source)]);
    if (!guard?.ready()) throw new ReviewChanged();
    const ready = () => guard.ready() && !unsynced();
    const fresh = async () => {
      if (!ready()) throw new ReviewChanged();
      const observed = inputs.revision;
      const value = await session.read(() => lsp.getRouterMigrationSites({
        ...params, reviewKey: first.reviewKey, page: { size: 1, cursor: null },
      }, token));
      if (!ready() || inputs.revision !== observed || value?.status !== "review"
        || !sameRouterSelection(first, value)) throw new ReviewChanged();
      verified = observed;
      return true;
    };
    const checks = tools.checks.forReview(vscode, owner, index, tools.memory.history(owner, first));
    const readFilter = () => Object.values(scope.filter).some(Boolean)
      ? session.read(() => readRouterSites(lsp, { ...params, ...scope.filter, reviewKey: first.reviewKey }, token))
      : Promise.resolve(index);
    let list = await readFilter();
    let search = "";
    let resume = true;
    while (ready()) {
      if (list.status !== "review" || !sameRouterInventory(first, list.first)) throw new ReviewChanged();
      // The guard was created *after* reading the index. A registration or
      // dependency without any router site may already have changed in flight.
      // Recheck the whole key rather than assuming every file event mattered.
      if (inputs.revision !== verified) await fresh();
      const previous = resume ? tools.memory.recover(owner, first, index.rows) : null;
      const model = projectItems(vscode, list, scope.filter, guard.unsaved, checks.label(),
        previous?.status === "matched" ? previous.site : previous?.status === "unmatched" ? "unmatched" : null,
        index.rows, tools.compare != null);
      const picked = await routerPick(vscode, token, {
        ...model, search, focus: model.resume,
        placeholder: "Search all listed sites, files and actions · type filter, guide or recheck",
      });
      if (!picked || token.isCancellationRequested) return false;
      search = picked.search;
      let item = picked.item;
      if (item.action === "summary") {
        await fresh();
        const action = await vscode.window.showQuickPick(model.actions, {
          title: model.title, placeHolder: "Review options · checking an app never switches its router",
        }, token);
        if (!action) continue;
        item = action;
      }
      if (item.action === "recheck") return session.sameOrigin() ? "recheck" : notice(changed);
      if (!ready()) throw new ReviewChanged();
      if (item.action === "site" && item.site) {
        const outcome = await inspectRouterSite(ctx, session, cancellation, first, item.site, ready, { ...tools, checks, inputs });
        if (outcome === "cancelled") return false;
        if (outcome === "opened" || outcome === "applied") return true;
        if (outcome === "applied-recheck") scope.applied = true;
        if (outcome !== "back") return "recheck";
        await fresh();
        resume = true;
        continue;
      }

      search = "";
      if (item.action === "choose") {
        if (await choose(scope.app)) return "recheck";
      } else if (item.action === "guide") {
        return await showGuideAndReturn(vscode, tools.guide, "start", session.current, token) ? "recheck" : false;
      } else {
        await fresh();
        if (item.action === "rules") {
          const result = await reviewRouterRules(ctx, cancellation, session, inputs, first, fresh);
          if (result === "changed") throw new ReviewChanged();
          if (result === "unavailable") return await retry("Router rule evidence is unavailable. Recheck the app?");
          if (result === "done") return true;
          // Back to the same navigation filter, after its own fresh proof.
        } else if (item.action === "manual") {
          // An accepted checklist has just revalidated the same inventory.
          // The loop still checks for any movement since that read.
          if (await checks.show(token, fresh)) continue;
        } else if (item.action === "clearFilters") {
          scope.filter = {};
          resume = false;
          list = index; // The unfiltered inventory just passed fresh() above.
        } else if (item.action === "filter") {
          const config = first.configuration?.source;
          const fromConfig = config != null && sameDocumentUri(vscode, config.uri, params.uri);
          const selection = await vscode.window.showQuickPick(migrationFilters(first, index.rows, scope.filter, fromConfig), {
            title: model.title, placeHolder: "Filter across the project · select a filter again to clear it",
          }, token);
          if (selection) {
            scope.filter = selection.filter;
            resume = false;
            list = await readFilter();
          }
        } else if (item.action === "coverage" && item.explanation) {
          await showRouterDetails(vscode, item.label, item.explanation, [{ title: "Back" }], fresh);
        }
      }
      await fresh();
    }
    throw new ReviewChanged();
  } catch (error) {
    if (token.isCancellationRequested) return false;
    if (!(error instanceof ReviewChanged)) throw error;
    return await retry(unsynced() ?? "Router evidence changed. Discard these results and recheck?");
  } finally {
    inputs.dispose();
  }
}
