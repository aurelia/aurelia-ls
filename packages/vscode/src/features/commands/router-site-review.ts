import { isDeepStrictEqual } from "node:util";
import type { CancellationTokenSource } from "vscode";
import type { NavigationContextReview, RouterMigrationSite, RouterMigrationSiteReview } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import type { PreviewDiff } from "./edit-preview.js";
import type { projectReviewSession } from "./project-review.js";
import { reviewRouterChange } from "./preview-router-change.js";
import { previewTarget, routerName } from "./router-target.js";
import { showRouterDetails } from "./router-details.js";
import { countText, location, relatedSources, totalsText } from "./router-migration-items.js";
import { siteItems, guideTopic } from "./router-site-items.js";
import { readRouterPlacements, sameRouterInventory } from "./router-review-pages.js";
import { routerPick } from "./router-pick.js";
import { pickReview } from "./review-picker.js";
import { sameInspectedPlacements } from "./inspected-site.js";
import { showGuideAndReturn } from "./router-guide-return.js";
import type { createRouterGuide } from "./router-guide.js";
import type { RouterReviewMemory } from "./router-review-memory.js";
import type { RouterChecks } from "./router-checks.js";

export class ReviewChanged extends Error {}

export async function inspectRouterSite(
  ctx: ClientContext, session: NonNullable<ReturnType<typeof projectReviewSession>>, cancellation: CancellationTokenSource,
  index: RouterMigrationSiteReview, site: RouterMigrationSite, ready: () => boolean,
  tools: {
    memory: RouterReviewMemory; compare: PreviewDiff | null; guide: ReturnType<typeof createRouterGuide>;
    checks: ReturnType<RouterChecks["forReview"]>;
    inputs: ReturnType<typeof session.watchProject>;
    cursor?: { active: NavigationContextReview; fresh(): Promise<boolean>; release: string };
  },
): Promise<"back" | "cancelled" | "recheck" | "applied-recheck" | "applied" | "opened"> {
  const { vscode, lsp } = ctx;
  const { token } = cancellation;
  const owner = ctx.languageClient.sessionForUri(session.params.uri);
  if (!owner || !ready()) throw new ReviewChanged();
  let verified = tools.inputs.revision;
  const read = async <T>(request: () => Promise<T>) => {
    const stamp = tools.inputs.revision;
    const response = await session.read(request);
    if (!ready() || tools.inputs.revision !== stamp) throw new ReviewChanged();
    verified = stamp;
    return response;
  };
  const evidence = await read(() => readRouterPlacements(lsp, {
    ...session.params, target: index.target, reviewKey: index.reviewKey, siteId: site.siteId,
  }, token));
  if (evidence.status !== "review" || !sameRouterInventory(index, evidence.first)
    || !isDeepStrictEqual(site.counts, evidence.first.selected) || evidence.rows.length !== site.counts.rows) {
    throw new ReviewChanged();
  }
  const { first, rows } = evidence;
  const entry = rows.find(row => row.id === site.rowId);
  if (!entry || !isDeepStrictEqual(entry.source, site.source)) throw new ReviewChanged();
  const { cursor } = tools;
  if (cursor && (!sameInspectedPlacements(cursor.active, rows) || !await cursor.fresh() || !ready())) {
    throw new ReviewChanged();
  }
  tools.memory.select(owner, index, site);
  const related = rows.flatMap(row => relatedSources(vscode, row, index.target).map(item => ({
    ...item, detail: [row.owner, row.placement].filter(Boolean).join(" · "),
  })));
  const guard = session.guard(first, [first.configuration?.source, ...rows.map(row => row.source), ...related.map(item => item.source)]);
  if (!guard?.ready()) throw new ReviewChanged();
  const current = () => ready() && guard.ready();
  const fresh = async () => {
    if (!current() || !await read(evidence.revalidate) || !current()) throw new ReviewChanged();
    return true;
  };
  const items = siteItems(vscode, index, site, rows, related.length > 0, tools.compare != null, cursor?.release);
  const placements = countText(rows.length, "placement");
  const target = previewTarget(index);
  const mode = tools.compare && target ? "" : " · read-only";
  const scope = cursor ? `${index.projectKey} · ${cursor.release.replace("2.0.0-rc.", "RC.")}` : location(vscode, site.source);
  const pin = `${routerName(index.target)} ${index.targetRevision.slice(0, 10)}`;
  const title = cursor ? `${scope} → ${pin} · ${rows.length > 1 ? "All " : ""}${placements}${mode}` : `${scope} · ${placements} · ${pin}${mode}`;
  const placeholder = rows.length > 1
    ? `All ${placements} · ${totalsText(site.counts, "nonzero")} · Search mounts or URLs`
    : "Select a placement to compare outcomes";
  const back = { title: "Back" };
  while (current()) {
    const item = cursor ? await pickReview(ctx, vscode.window.activeTextEditor!.document, token, tools.inputs,
      { title, placeholder, items, back: items.find(candidate => candidate.action === "back") },
      { title: "Migration · inputs changed", placeholder: "Inspect again before comparing.",
        items: [{ action: "recheck", label: "Recheck at cursor" }] })
      : (await routerPick(vscode, token, { title, items, back: true, placeholder }))?.item;
    if (!item) return "cancelled";
    if (item.action === "back") return "back";
    if (item.action === "recheck") {
      if (!session.sameOrigin()) throw new ReviewChanged();
      return "recheck";
    }
    if (item.action === "change" && tools.compare && target) {
      // The selected row is the matching placement for the compact consent.
      // It never narrows the planner's full-site scope.
      const selectedAt = tools.inputs.revision;
      const changeCurrent = () => current() && tools.inputs.revision === selectedAt;
      const result = await reviewRouterChange(ctx, session, cancellation, tools.compare, first, entry, target, changeCurrent,
        (change, after) => tools.memory.applied(owner, index, change, after));
      if (result !== "back") return result;
    } else if (item.action === "guide") {
      return await showGuideAndReturn(vscode, tools.guide, guideTopic(site), current, token) ? "recheck" : "cancelled";
    } else if (item.action === "manual") {
      await fresh();
      const checked = await tools.checks.show(token, fresh, site, tools.memory.history(owner, index, site));
      if (checked && tools.inputs.revision === verified) continue;
    } else if ((item.action === "placement" || item.action === "coverage") && item.explanation) {
      await fresh();
      const outcomes = { title: "Outcomes" };
      const choice = await showRouterDetails(vscode, item.label, item.explanation,
        [...(item.outcomes ? [outcomes] : []), back], fresh);
      if (choice && choice !== "recheck" && choice.title === outcomes.title && item.outcomes) {
        await fresh();
        if (item.comparison) {
          const details = { title: "Full Outcomes" };
          const next = await showRouterDetails(vscode, item.label, item.comparison, [details, back], fresh);
          await fresh();
          if (!next || next === "recheck" || next.title !== details.title) continue;
        }
        await showRouterDetails(vscode, item.label, item.outcomes, [back], fresh);
      }
    } else if (item.action === "related" || item.action === "open") {
      await fresh();
      const selected = item.action === "open" ? entry.source : (await vscode.window.showQuickPick(related, {
        title, placeHolder: "Open an owner, mount, registration or destination", matchOnDescription: true, matchOnDetail: true,
      }, token))?.source;
      if (selected) {
        if (item.action === "related") await fresh();
        if (!await guard.navigate(selected, tools.inputs)) throw new ReviewChanged();
        return "opened";
      }
    }
    await fresh();
  }
  throw new ReviewChanged();
}
