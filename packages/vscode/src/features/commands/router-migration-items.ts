import type {
  ReviewLocation, RouterMigrationDestination, RouterMigrationEntry, RouterMigrationOutcome, RouterMigrationEditOutcome,
  RouterMigrationParams, RouterMigrationReview,
} from "@aurelia-ls/language-server/protocol";
import type { QuickPickItem } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";

type Status = RouterMigrationEntry["status"];
type Counts = RouterMigrationReview["totals"];
export type MigrationFilter = Pick<RouterMigrationParams, "status" | "kind" | "currentFile" | "siteId" | "owner">;
export interface MigrationItem extends QuickPickItem {
  readonly action: "summary" | "manual" | "filter" | "next" | "previous" | "recheck" | "finding" | "separator";
  readonly explanation?: string;
  readonly outcomes?: string;
  readonly rowId?: string;
  readonly outcome?: Status;
  readonly siteKind?: RouterMigrationEntry["kind"];
  readonly source?: ReviewLocation | null;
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

function totalsText(counts: Counts["sitesByStatus"]): string {
  return `${counts.changed} changed · ${counts.unchanged} unchanged · ${counts.unknown} unresolved · ${counts.notOurs} not ours · ${counts.gap} gap${counts.gap === 1 ? "" : "s"}`;
}

function countText(count: number, label: string): string {
  return `${count} ${label}${count === 1 ? "" : "s"}`;
}

function scopeText(filter: MigrationFilter): string {
  return [
    filter.currentFile ? "Current file" : null, filter.siteId ? "One site" : null, filter.owner,
    kinds.find(([value]) => value === filter.kind)?.[1],
    statuses.find(([value]) => value === filter.status)?.[1],
  ].filter(Boolean).join(" · ") || "Whole project";
}

/** Scope is sent back to SR. Local picker search narrows only the page currently on screen. */
export function migrationFilters(review: RouterMigrationReview, filter: MigrationFilter, fromConfig: boolean): (QuickPickItem & { filter: MigrationFilter })[] {
  const counts = review.totals;
  const owners = new Set(review.rows.flatMap(row => row.owner && !row.omissions.includes("owner") ? [row.owner] : []));
  return [
    { label: "Whole project", detail: "Clear all filters", filter: {} },
    ...(fromConfig ? [] : [{
      label: filter.currentFile ? "Include other files" : "Current file only",
      filter: { ...filter, currentFile: !filter.currentFile },
    }]),
    ...statuses.map(([status, name]) => ({
      label: filter.status === status ? `Clear status: ${name}` : name,
      filter: { ...filter, status: filter.status === status ? undefined : status },
      description: `${counts[status === "not-ours" ? "notOurs" : status]} in project`,
    })),
    ...kinds.map(([kind, name]) => ({
      label: filter.kind === kind ? `Clear kind: ${name}` : name,
      filter: { ...filter, kind: filter.kind === kind ? undefined : kind },
      description: `${counts[kind]} in project`,
    })),
    ...[...owners].map(owner => ({
      label: filter.owner === owner ? `Clear owner: ${owner}` : `Owner: ${owner}`,
      filter: { ...filter, owner: filter.owner === owner ? undefined : owner },
      description: "Owner on this page · filter by name across the project",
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

export function behavior(label: string, value: RouterMigrationOutcome | RouterMigrationEditOutcome | null): string | null {
  if (!value) return null;
  return [
    `${label}: ${value.summary}`,
    value.destination && `Destination: ${describeDestination(value.destination)}`,
    value.href != null && `Rendered href: ${JSON.stringify(value.href)}`,
    value.address != null && `Address / generated text: ${JSON.stringify(value.address)}`,
    value.copied && `Open copied link: ${describeDestination(value.copied)}`,
    value.reload && `Reload: ${describeDestination(value.reload)}`,
    ...("previousHref" in value ? [
      value.previousHref && `Open original link: ${describeDestination(value.previousHref)}`,
      value.previousAddress && `Open original address: ${describeDestination(value.previousAddress)}`,
    ] : [value.saved && `Open previous address: ${describeDestination(value.saved)}`]),
  ].filter(Boolean).join("\n");
}

function finding(vscode: VscodeApi, row: RouterMigrationEntry, group: string, pin: string): MigrationItem {
  const { source, placement, owner, text, operation, kind, reason, activeProfile, installedVersion } = row;
  const placementLabel = [owner && !placement?.startsWith(owner + " ") ? owner : null, placement,
    row.placementSource && location(vscode, row.placementSource)].filter(Boolean).join(" · ");
  const sides = [["Active", row.before], [`#2595 at ${pin}`, row.after], ["With LegacyUrlSyntax", row.legacy]] as const;
  const comparison = sides.slice(0, 2).flatMap(([label, value]) => value?.destination
    ? [`${label}: ${value.destination.component} via ${value.destination.match}`] : []).join(" · ");
  const manual = row.manualChecks.filter(check => check !== reason);
  const limits = row.omissions.length ? `Limited evidence: ${row.omissions.join(", ")}` : "";
  return {
    action: "finding", rowId: row.id, siteKind: kind, outcome: row.status, source, entry: row,
    label: singleLine([operation, text].filter(Boolean).join(" · ")),
    description: location(vscode, source),
    detail: singleLine([placementLabel, reason].filter(Boolean).join(" · ")),
    outcomes: sides.some(([, value]) => value != null)
      ? [...sides.map(([label, value]) => behavior(label, value)), limits].filter(Boolean).join("\n\n")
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

export function migrationItems(
  vscode: VscodeApi,
  review: RouterMigrationReview,
  filter: MigrationFilter,
  pageNumber: number,
  unsaved: boolean,
): MigrationItem[] {
  const { totals, selected, rows, page, manualChecks, configuration } = review;
  const scope = scopeText(filter);
  const active = review.activeProfile === review.target
    ? "Proposal already active" : `Active: ${review.activeProfile}`;
  const items: MigrationItem[] = [
    {
      action: "summary", label: `${countText(totals.rows, "placement")} at ${countText(totals.sites, "site")}`,
      description: [active, unsaved && "unsaved", configuration?.diagnosticCount && "check configuration"].filter(Boolean).join(" · "),
      detail: totalsText(totals),
      explanation: [
        `${review.projectKey} · Active: ${review.activeProfile} → router proposal #2595 at ${review.targetRevision}`,
        `Coverage: ${review.coverage}. Absence from the inventory does not establish compatibility. Reviewing does not edit sources or change Problems.`,
        review.summary, `Distinct sites: ${totalsText(totals.sitesByStatus)}`,
        `${totals.template} template · ${totals.imperative} imperative · ${totals.guard} guard`,
        `${scope}: ${countText(selected.rows, "placement")} at ${countText(selected.sites, "site")}\n${totalsText(selected)}`,
        `Page ${pageNumber} · ${countText(rows.length, "placement")}. A site may have different outcomes under different owners.`,
        configuration && `aurelia.project.json: ${configuration.applicationState} · ${countText(configuration.diagnosticCount, "diagnostic")}`,
      ].filter(Boolean).join("\n\n"),
    },
    { action: "manual", label: "Manual checks", description: "Published URLs and runtime behavior",
      explanation: [
        ...manualChecks, "Verify representative saved addresses and copied links in the browser, separately from clicks and reloads.",
      ].join("\n\n") },
    { action: "filter", label: "Filter results…", description: scope, detail: `${countText(selected.rows, "placement")} in this view · ${rows.length} on page ${pageNumber}` },
    { action: "recheck", label: "Recheck project", description: "Start again with current inputs" },
  ];
  if (pageNumber > 1) items.push({ action: "previous", label: "Previous page" });
  if (page.nextCursor) items.push({ action: "next", label: "Next page" });
  if (!rows.length) {
    items.push({ action: "summary", label: totals.rows ? "No matching placements" : "No sites reported",
      detail: totals.rows ? "Clear filters to see the project." : "Check coverage and manual obligations before drawing conclusions.",
      explanation: items[0]!.explanation });
  }
  for (const [status, group] of statuses) {
    const matches = rows.filter(row => row.status === status);
    if (!matches.length) continue;
    items.push({ action: "separator", kind: vscode.QuickPickItemKind.Separator, label: `${group} · ${matches.length} on this page` });
    for (const row of matches) items.push(finding(vscode, row, group, review.targetRevision.slice(0, 10)));
  }
  return items;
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
    add(`${name} · previous address`, value.saved?.declaration);
  }
  return items;
}
