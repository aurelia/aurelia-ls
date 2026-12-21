import type { RouterMigrationEntry, RouterMigrationSite, RouterMigrationSiteReview } from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "../../vscode-api.js";
import {
  countText, location, placementItem, scopeText, totalsText, type MigrationFilter, type MigrationItem,
} from "./router-migration-items.js";
import { isFullPreview, previewTarget, routerName, routerProfile } from "./router-target.js";
import type { RouterGuideTopic } from "./router-guide.js";

export interface SiteIndex {
  readonly first: RouterMigrationSiteReview;
  readonly rows: readonly RouterMigrationSite[];
}

function routerBasis(sites: readonly RouterMigrationSite[]) {
  const installed = new Set(sites.flatMap(site => site.installedVersions));
  const unknown = installed.delete(null);
  const versions = [...installed].join(", ");
  const incomplete = unknown || sites.some(site => site.omissions.includes("installedVersions"));
  return versions ? "Router manifests: " + versions + (incomplete ? " · some versions unconfirmed" : "")
    : "No router version reported by navigation sites";
}

const groupNames = {
  destination: "Destination changes", parameters: "Parameter changes", viewport: "Viewport changes",
  failure: "Failure behavior changes", href: "Rendered links", address: "Written addresses", reentry: "Reopening an address",
  generation: "Generated paths", other: "Other differences",
  uncertain: "Unresolved and coverage gaps", control: "Unchanged", foreign: "Not router-owned",
} as const;

export function guideTopic(site: RouterMigrationSite): RouterGuideTopic {
  if (site.counts.unknown || site.counts.gap || site.counts.notOurs) return "uncertainty";
  if (site.differences.some(value => value === "destination" || value === "parameters" || value === "viewport")) return "destinations";
  return site.differences.length ? "addresses" : "changes";
}

function group(site: RouterMigrationSite) {
  return groupNames[site.differences[0] ?? (site.counts.unknown || site.counts.gap ? "uncertain"
    : site.counts.unchanged ? "control" : "foreign")];
}

function siteLabel(site: RouterMigrationSite) {
  return (site.kind === "template" && site.text ? site.text : [site.operation, site.text].filter(Boolean).join(" · "))
    .replace(/\s+/gu, " ").trim();
}

function siteItem(vscode: VscodeApi, site: RouterMigrationSite): MigrationItem {
  const count = site.counts.rows;
  const compact = [
    site.omissions.length ? "Limited evidence" : null,
    site.summary, site.counts.unchanged && site.counts.changed ? `${site.counts.unchanged} unchanged` : null,
  ].filter(Boolean).join(" · ");
  const where = location(vscode, site.source);
  const scope = site.matching.rows !== count ? `${site.matching.rows}/${count} match` : countText(count, "placement");
  return {
    action: "site", site, label: siteLabel(site),
    description: `${where} · ${scope}`,
    detail: [compact, count === 1 ? site.placements[0] ?? site.owners[0] : site.owners.join(", ")].filter(Boolean).join(" · "),
  };
}

export const tools = [
  { action: "filter", label: "Filter Results…", icon: "filter" },
  { action: "choose", label: "Choose App or Target…", icon: "layers" },
  { action: "manual", label: "Manual Checks", icon: "checklist" },
  { action: "guide", label: "Open Guide", icon: "book" },
  { action: "recheck", label: "Recheck Project", icon: "refresh" },
] as const;

export function projectActions(
  review: RouterMigrationSiteReview, filter: MigrationFilter, placements: number, marks: string, limited: boolean,
): MigrationItem[] {
  const { totals, selected, configuration, targetRevision, projectKey, activeProfile } = review;
  const scope = scopeText(filter);
  const basis = `${projectKey} · Active: ${routerProfile(activeProfile)} → ${routerName(review.target)} at ${targetRevision.slice(0, 10)}`;
  const actions: MigrationItem[] = [
    { ...tools[0], description: scope, detail: "Combine status, site kind, file and owner across the project" },
    { ...tools[1], description: projectKey, detail: review.projectRootUri },
    { ...tools[2], description: marks, detail: "Test links, written addresses, history and behavior in the app" },
    { ...tools[3], detail: "Read the local router guide · no network required" },
    { ...tools[4], detail: "Check current inputs and try to find the same site" },
    { action: "coverage", label: "Coverage and totals", description: review.coverage,
      explanation: [
        basis, review.projectRootUri, `Coverage: ${review.coverage}. Absence from the inventory does not establish compatibility.`,
        `${totals.sites} sites · ${totals.rows} placements\nSites: ${totalsText(totals.sitesByStatus)}\nPlacements: ${totalsText(totals)}`,
        "A site can count in several groups. A filter must match one placement; it never narrows edit authority.",
        selected.sites > 0
          ? `${scope}: ${selected.rows} of ${countText(placements, "placement")} at the matching ${selected.sites === 1 ? "site" : "sites"}`
          : `${scope}: no matching placements.`,
        limited && "Some evidence or search terms were omitted. Select a site for its full placement review.",
        configuration && `aurelia.project.json: ${configuration.applicationState} · ${countText(configuration.diagnosticCount, "diagnostic")}`,
        review.summary,
      ].filter(Boolean).join("\n\n") },
  ];
  return actions;
}

export function projectItems(
  vscode: VscodeApi, index: SiteIndex, filter: MigrationFilter, unsaved: boolean, marks: string,
  recovered: RouterMigrationSite | "unmatched" | null,
  wholeProject: readonly RouterMigrationSite[], allowPreview = true,
) {
  const { first: review, rows } = index;
  const { totals, selected } = review;
  const placements = rows.reduce((total, site) => total + site.counts.rows, 0);
  const limited = wholeProject.some(site => site.omissions.length);
  const actions = projectActions(review, filter, placements, marks, limited);
  const filtered = Object.values(filter).some(Boolean);
  const sameRules = review.activeProfile === review.target;
  const active = sameRules ? `${routerName(review.target)} already active` : `Active: ${routerProfile(review.activeProfile)}`;
  const mode = allowPreview && previewTarget(review) ? "" : " · read-only";
  const title = `${review.projectKey} · ${routerName(review.target)} ${review.targetRevision.slice(0, 10)}${mode}`;
  const issues = [totals.unknown && `${totals.unknown} unresolved`, totals.gap && countText(totals.gap, "gap")]
    .filter(Boolean).join(" · ");
  // The project denominator never shrinks with the filter. Counts at matching
  // sites alone belong in Coverage and totals and the individual site rows.
  const summary: MigrationItem = {
    action: "summary",
    label: filtered && totals.rows > 0
      ? `Filtered · ${selected.sites} of ${countText(totals.sites, "site")} · ${selected.rows} of ${countText(totals.rows, "placement")}`
      : sameRules ? `No version change · ${countText(totals.sites, "site")} · ${countText(totals.rows, "placement")}`
      : `${totals.sitesByStatus.changed} of ${countText(totals.sites, "site")} changed · ${totals.changed} of ${countText(totals.rows, "placement")}`,
    description: filtered ? scopeText(filter) : "Project options",
    detail: [active, unsaved && "unsaved", review.configuration?.diagnosticCount && "check configuration",
      filtered && issues ? "Project: " + issues : issues, limited && "limited search",
      routerBasis(wholeProject), review.coverage === "open" && "open coverage"].filter(Boolean).join(" · "),
  };
  const separator = (label: string): MigrationItem => ({ action: "separator", kind: vscode.QuickPickItemKind.Separator, label });
  const items: MigrationItem[] = [summary, {
    action: "rules", label: isFullPreview(review.target) ? "Review Framework Rules" : "Review Router Rules",
    description: "Whole app · read-only",
    detail: sameRules ? "Same rules on both sides. To compare with an RC, run Aurelia: Review Framework Version."
      : isFullPreview(review.target) ? `Inspect the full ${routerName(review.target)} comparison, including changes outside the router.`
      : "Check route configuration and rule changes separately, even with no navigation sites.",
  }];
  if (filtered) {
    items.push({ action: "clearFilters", label: "Show Whole Project", description: "Clear all filters" });
  }
  let resume: MigrationItem | undefined;
  if (recovered === "unmatched") {
    items.push({ action: "summary", label: "Previous site not identified", detail: "The source or its scope changed. Choose a site again." });
  } else if (recovered) {
    const found = rows.find(site => site.siteId === recovered.siteId);
    items.push(separator(found ? "Last reviewed" : "Outside filter · last reviewed"));
    resume = siteItem(vscode, found ?? recovered);
    resume.detail = [!found && "Outside filter", group(recovered), resume.detail].filter(Boolean).join(" · ");
    items.push(resume);
  }
  if (!rows.length) {
    items.push({ action: totals.rows ? "clearFilters" : "coverage", label: totals.rows ? "No matching placements" : "No navigation sites reported",
      detail: totals.rows ? "Select to clear all filters and see the project." : "Check coverage and manual obligations before drawing conclusions.",
      explanation: actions.at(-1)?.explanation });
  }
  const groups = new Map<string, RouterMigrationSite[]>();
  for (const site of rows) {
    if (site.siteId === resume?.site?.siteId) continue;
    const label = group(site);
    let list = groups.get(label);
    if (!list) groups.set(label, list = []);
    list.push(site);
  }
  for (const [label, sites] of groups) {
    items.push(separator(`${label} · ${sites.length}`), ...sites.map(site => siteItem(vscode, site)));
  }
  items.push(separator("Project actions"), ...actions);
  return { title, items, actions, resume };
}

export function siteItems(
  vscode: VscodeApi, review: RouterMigrationSiteReview, site: RouterMigrationSite, rows: readonly RouterMigrationEntry[],
  hasRelatedSources: boolean, allowPreview = true, inspectedRelease?: string,
) {
  const items: MigrationItem[] = [];
  const placements = rows.map(row => placementItem(vscode, row, review.targetRevision.slice(0, 10), review.target));
  const separator = (label: string): MigrationItem => ({ action: "separator", kind: vscode.QuickPickItemKind.Separator, label });
  if (inspectedRelease && !allowPreview) items.push({
    action: "coverage", label: "Compare only · no automatic edit", description: inspectedRelease,
    detail: "Review each placement and test its URLs. Automatic changes require installed and active RC.2 rules.",
    explanation: "This router is older than RC.2. The edit check starts at RC.2, not this installation. "
      + "Compare each placement, then verify the link, the click and the reloaded address in your app. "
      + "Changing the editor profile does not upgrade the router.",
  });
  // A cursor comparison starts with what would change, not with a proposed edit.
  if (inspectedRelease) items.push(...placements, separator("Review"));
  if (allowPreview && previewTarget(review)) items.push({
    action: "change", label: "Review Change", description: countText(rows.length, "placement"),
    detail: "Check one source edit across every placement or see why it cannot be proposed.",
  });
  if (inspectedRelease) items.push({ action: "back", label: "Back to Routing Context", description: site.text });
  if (site.source) items.push({ action: "open", label: "Open Source", description: location(vscode, site.source) });
  if (hasRelatedSources) {
    items.push({ action: "related", label: "Related Sources", detail: "Owners, registrations, route declarations and mounts" });
  }
  if (site.omissions.length) {
    items.push({
      action: "coverage", label: "Limited index evidence", description: site.omissions.join(", "),
      detail: "Some information did not fit in the index. All known placements are listed below.",
      explanation: [
        "Omitted or shortened in the index: " + site.omissions.join(", "),
        "Searching the index and its list of owners may not find every term. The comparison below loads every known placement, even outside the filters.",
        "Open each placement to see its own evidence limits. A short summary is never enough to authorize an edit.",
      ].join("\n\n"),
    });
  }
  if (!inspectedRelease) items.push(separator("All placements"), ...placements, separator("Review"));
  items.push(
    { action: "manual", label: "Manual Checks", detail: "Review this site's URLs and assumptions" },
    { action: "guide", label: "Open Guide" }, { action: "recheck", label: inspectedRelease ? "Recheck at cursor" : "Recheck Project" });
  if (!inspectedRelease) items.push({ action: "back", label: "Back to Project" });
  return items;
}
