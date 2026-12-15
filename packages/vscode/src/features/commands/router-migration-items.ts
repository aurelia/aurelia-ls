import type {
  ReviewLocation, RouterMigrationDestination, RouterMigrationEntry, RouterMigrationOutcome,
  RouterMigrationParams, RouterMigrationReview, RouterMigrationSite, RouterMigrationSiteReview,
} from "@aurelia-ls/language-server/protocol";
import type { QuickPickItem } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";

type Counts = RouterMigrationReview["totals"];
export type MigrationFilter = Pick<RouterMigrationParams, "status" | "kind" | "currentFile" | "owner">;
export interface MigrationItem extends QuickPickItem {
  readonly action: "summary" | "coverage" | "manual" | "guide" | "choose" | "filter" | "recheck"
    | "site" | "separator" | "placement" | "related" | "open" | "change" | "back";
  readonly explanation?: string;
  readonly outcomes?: string;
  readonly site?: RouterMigrationSite;
  readonly entry?: RouterMigrationEntry;
}

const statuses = [
  ["changed", "Changed"], ["unknown", "Unresolved"], ["gap", "Coverage gaps"],
  ["unchanged", "Unchanged"], ["not-ours", "Not router-owned"],
] as const;
const kinds = [["template", "Templates"], ["imperative", "Imperative calls"], ["guard", "Guard returns"]] as const;
const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();

export function location(vscode: VscodeApi, source: ReviewLocation | null): string {
  if (!source) return "Source unavailable";
  const file = vscode.workspace.asRelativePath(vscode.Uri.parse(source.uri, true), true);
  const position = source.range?.start;
  return position == null ? file : `${file}:${position.line + 1}:${position.character + 1}`;
}

export function totalsText(counts: Counts["sitesByStatus"]): string {
  return `${counts.changed} changed · ${counts.unchanged} unchanged · ${counts.unknown} unresolved · ${counts.notOurs} not ours · ${counts.gap} gap${counts.gap === 1 ? "" : "s"}`;
}

export function countText(count: number, label: string): string {
  return `${count} ${label}${count === 1 ? "" : "s"}`;
}

export function scopeText(filter: MigrationFilter): string {
  return [
    filter.currentFile ? "Current file" : null, filter.owner,
    kinds.find(([value]) => value === filter.kind)?.[1],
    statuses.find(([value]) => value === filter.status)?.[1],
  ].filter(Boolean).join(" · ") || "Whole project";
}

/** Every structured filter is evaluated per placement by SR, including intersections. */
export function migrationFilters(
  review: RouterMigrationSiteReview, sites: readonly RouterMigrationSite[], filter: MigrationFilter, fromConfig: boolean,
): (QuickPickItem & { filter: MigrationFilter })[] {
  const counts = review.totals;
  const owners = new Set(sites.flatMap(row => row.owners));
  if (filter.owner) owners.add(filter.owner);
  return [
    { label: "Whole project", detail: "Clear all filters", filter: {} },
    ...(fromConfig ? [] : [{
      label: filter.currentFile ? "Include other files" : "Current file only",
      filter: { ...filter, currentFile: !filter.currentFile },
    }]),
    ...statuses.map(([status, name]) => ({
      label: filter.status === status ? `Clear status: ${name}` : name,
      filter: { ...filter, status: filter.status === status ? undefined : status },
      description: `${counts[status === "not-ours" ? "notOurs" : status]} placements in project`,
    })),
    ...kinds.map(([kind, name]) => ({
      label: filter.kind === kind ? `Clear kind: ${name}` : name,
      filter: { ...filter, kind: filter.kind === kind ? undefined : kind },
      description: `${counts[kind]} placements in project`,
    })),
    ...[...owners].map(owner => ({
      label: filter.owner === owner ? `Clear owner: ${owner}` : `Owner: ${owner}`,
      filter: { ...filter, owner: filter.owner === owner ? undefined : owner },
      description: "Match this owner and the other filters in the same placement",
    })),
  ];
}

function describeDestination(destination: RouterMigrationDestination): string {
  const values = Object.entries(destination.parameters).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  return [
    destination.component, `by ${destination.match}`, destination.id == null ? null : `id ${JSON.stringify(destination.id)}`,
    destination.viewport == null ? null : `viewport ${destination.viewport}`, ...values,
  ].filter(Boolean).join(" · ");
}

/** Text and navigation must name the same entry. Inventory URLs come from
 * the active profile on today's source; the edit comparison instead uses
 * the literal original URLs in its proof. Neither is browser history. */
function previousEntries(value: RouterMigrationOutcome, original?: RouterMigrationOutcome | null) {
  if (original === undefined) {
    return [["original link", null, value.previousHref], ["original address", null, value.previousAddress]] as const;
  }
  if ("previousHref" in value || "previousAddress" in value) {
    return [
      ["active href", original?.href, value.previousHref],
      ["active written address", original?.address, value.previousAddress],
    ] as const;
  }
  // saved is a compatibility fallback, not a third destination.
  if (!value.saved) return [];
  return original?.href != null
    ? [["active href", original.href, value.saved]] as const
    : [["active written address", original?.address, value.saved]] as const;
}

export function behavior(label: string, value: RouterMigrationOutcome | null, original?: RouterMigrationOutcome | null): string | null {
  if (!value) return null;
  return [
    `${label}: ${value.summary}`,
    value.destination && `Destination: ${describeDestination(value.destination)}`,
    value.href != null && `Rendered href: ${JSON.stringify(value.href)}`,
    value.address != null && `Address / generated text: ${JSON.stringify(value.address)}`,
    value.copied && `Open copied link: ${describeDestination(value.copied)}`,
    value.reload && `Reload: ${describeDestination(value.reload)}`,
    ...previousEntries(value, original).map(([role, url, to]) => {
      if (url == null && !to) return null;
      return `Open ${role}${url == null ? "" : " " + JSON.stringify(url)}: ${to ? describeDestination(to) : "unresolved"}`;
    }),
  ].filter(Boolean).join("\n");
}

export function placementItem(vscode: VscodeApi, row: RouterMigrationEntry, pin: string): MigrationItem {
  const group = statuses.find(([status]) => status === row.status)![1];
  const { source, placement, owner, kind, reason, activeProfile, installedVersion } = row;
  const placementLabel = [owner && !placement?.startsWith(owner + " ") ? owner : null, placement,
    row.placementSource && location(vscode, row.placementSource)].filter(Boolean).join(" · ");
  const sides = [["Active", row.before], [`#2595 at ${pin}`, row.after], ["With LegacyUrlSyntax", row.legacy]] as const;
  const comparison = sides.slice(0, 2).flatMap(([label, value]) => value?.destination
    ? [`${label}: ${value.destination.component} via ${value.destination.match}`] : []).join(" · ");
  const manual = row.manualChecks.filter(check => check !== reason);
  const limits = row.omissions.length ? `Limited evidence: ${row.omissions.join(", ")}` : "";
  const left = row.before?.destination;
  const right = row.after?.destination;
  const delta = left && right ? [
    left.component === right.component ? left.component : `${left.component} → ${right.component}`,
    left.match !== right.match && `${left.match} → ${right.match}`,
    row.before?.href !== row.after?.href && `href ${row.before?.href ?? "—"} → ${row.after?.href ?? "—"}`,
    row.before?.address !== row.after?.address && `address ${row.before?.address ?? "—"} → ${row.after?.address ?? "—"}`,
  ].filter(Boolean).join(" · ") : "";
  return {
    action: "placement", entry: row,
    label: singleLine([group, placement || owner || "Project context"].join(" · ")),
    description: placement && owner && !placement.startsWith(owner + " ") ? owner : "",
    detail: singleLine([delta, reason].filter(Boolean).join(" · ")),
    outcomes: sides.some(([, value]) => value != null)
      ? [
        "Active uses the current source, not a snapshot from before your edits.",
        ...sides.map(([label, value]) => behavior(label, value, row.before)),
        limits,
      ].filter(Boolean).join("\n\n")
      : undefined,
    explanation: [
      [`${group} · ${kind} · ${location(vscode, source)}`, placementLabel && `Owner / placement: ${placementLabel}`,
        row.registration && `Registration: ${location(vscode, row.registration)}`,
        `Installed router: ${installedVersion ?? "not established"} · Active: ${activeProfile ?? "not established"}`,
        comparison,
      ].filter(Boolean).join("\n"),
      source?.workspaceDependency && "This site is in a shared workspace dependency. Review it in each importing app.",
      reason,
      ...row.alternatives.map(option => `Alternative: ${option.value}\nPreserves: ${option.preserves}\nTrade-off: ${option.tradeoff}`),
      manual.length && `Manual checks\n${manual.map(check => "• " + check).join("\n")}`,
      limits,
    ].filter(Boolean).join("\n\n"),
  };
}

export interface RelatedSource extends QuickPickItem {
  readonly source: ReviewLocation;
}

/** Never treat a component label or authored URL as a file address. */
export function relatedSources(vscode: VscodeApi, row: RouterMigrationEntry): RelatedSource[] {
  const items: RelatedSource[] = [];
  const add = (label: string, source?: ReviewLocation | null) => {
    if (source) items.push({ label, description: location(vscode, source), source });
  };
  add("Owner", row.ownerSource);
  add("Placement", row.placementSource);
  add("Router registration", row.registration);
  for (const [name, value] of [["Active", row.before], ["#2595", row.after], ["LegacyUrlSyntax", row.legacy]] as const) {
    if (!value) continue;
    add(`${name} · destination`, value.destination?.declaration);
    add(`${name} · copied link`, value.copied?.declaration);
    add(`${name} · reload`, value.reload?.declaration);
    for (const [role, , to] of previousEntries(value, row.before)) {
      add(`${name} · ${role}`, to?.declaration);
    }
  }
  return items;
}
