import { isDeepStrictEqual } from "node:util";
import type {
  NavigationContextReview, NavigationContextRow, RouterMigrationEntry, RouterMigrationSite, RouterMigrationSiteReview,
} from "@aurelia-ls/language-server/protocol";
import { candidate, previewRevision } from "./router-target.js";

/** Only published, actively selected rules at the actual registrations. A matching
 * manifest alone is not enough; preview rules can share a manifest with RC.2. */
export function comparableRelease(review: NavigationContextReview) {
  const active = review.rows[0]?.activeProfile;
  // An uncertain parameter read does not by itself make a proved route
  // lookup uncertain. A reader selection is never the incoming operation.
  if (review.reader || !review.source.range || review.source.workspaceDependency
    || (review.lookupCoverage ?? review.coverage) !== "complete"
    || !(active === "2.0.0-rc.2" || active === "2.0.0-rc.1" || active === "2.0.0-rc.0")) return null;
  return review.rows.every(row => row.activeProfile === active && row.installedVersion === active
    && row.status !== "unknown" && row.status !== "native") ? active : null;
}

type Site = Pick<RouterMigrationSite, "source" | "kind" | "operation" | "text">;

function sameOperation(active: NavigationContextReview, site: Site) {
  // active.selection can be just the string inside load="route: ...". An edit
  // is about the entire operation, not a cursor token or another use of the same text.
  return site.kind === active.kind && site.operation === active.operation && site.text === active.text
    && isDeepStrictEqual(site.source, active.source);
}

export function inspectedSite(
  active: NavigationContextReview, index: RouterMigrationSiteReview, sites: readonly RouterMigrationSite[],
) {
  const release = comparableRelease(active);
  if (!release || index.projectKey !== active.projectKey || index.projectRootUri !== active.projectRootUri
    || index.documentVersion !== active.documentVersion || !isDeepStrictEqual(index.configuration, active.configuration)
    || index.activeProfile !== "installed" || index.target !== candidate || !index.targetRevision.startsWith(previewRevision(candidate))) {
    return null;
  }
  const matches = sites.filter(site => sameOperation(active, site));
  const site = matches[0];
  return site && matches.length === 1 && site.counts.rows === active.rows.length
    && site.activeProfiles.length === 1 && site.activeProfiles[0] === release
    && site.installedVersions.length === 1 && site.installedVersions[0] === release ? site : null;
}

/** Verify the unfiltered expansion before entering the site review. Never
 * let the placement currently selected in the editor narrow that set. */
export function sameInspectedPlacements(active: NavigationContextReview, rows: readonly RouterMigrationEntry[]) {
  if (rows.length !== active.rows.length) return false;
  const key = (row: NavigationContextRow | RouterMigrationEntry) => JSON.stringify([
    row.owner, row.ownerSource, row.placement, row.placementSource, row.registration, row.activeProfile, row.installedVersion,
  ]);
  const expected = active.rows.map(key).sort();
  return rows.every(row => sameOperation(active, row)) && rows.map(key).sort().every((id, i) => expected[i] === id);
}
