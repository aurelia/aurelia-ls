import type { QuickPickItem } from "vscode";
import type {
  RouterMigrationEditOutcome, RouterMigrationEditResponse, RouterMigrationProposal,
} from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "../../vscode-api.js";
import { behavior, location } from "./router-migration-items.js";
import { routerName } from "./router-target.js";
import { activeUrls, brief, entryDestination, urlSample } from "./router-url-entries.js";

export type RouterChange = Extract<RouterMigrationEditResponse, { status: "proposed" | "refused" }>;

export interface ChangeItem extends QuickPickItem {
  readonly action: "preview" | "back" | "details" | "separator";
  readonly explanation?: string;
}

const list = (title: string, lines: readonly string[]) =>
  lines.length ? title + "\n" + lines.map(line => "• " + line).join("\n") : null;

export function changeEffects(change: RouterChange) {
  return [
    change.reason,
    list("Preserves", change.preserves),
    list("Trade-offs", change.tradeoffs),
    list("Still check", change.manualChecks),
  ].filter(Boolean).join("\n\n");
}

export function replacement(change: RouterMigrationProposal) {
  // Keep the actual source quoting visible. These are one-line labels only; the diff
  // always renders the complete originals, including indentation and line endings.
  const display = (text: string) => {
    const line = text.replace(/\r\n?|\n|\u2028|\u2029/gu, " ↵ ").replace(/\t/gu, "⇥")
      .replace(/[\u202a-\u202e\u2066-\u2069]/gu, value => `\\u${value.charCodeAt(0).toString(16)}`);
    const chars = Array.from(line);
    return chars.length > 72 ? chars.slice(0, 71).join("") + "…" : line;
  };
  return `${display(change.oldText)} → ${display(change.newText)}`;
}

/** Put both destinations before the picker can truncate a long URL. Equal labels
 * do not imply equal route identities or parameters; the full outcomes remain selectable. */
function transition(before: RouterMigrationEditOutcome | null, after: RouterMigrationEditOutcome | null, showUrls = true) {
  const pair = (from?: string | null, to?: string | null) =>
    after ? `${from ?? "—"} → ${to ?? "—"}` : from;
  const field = (name: string, from?: string | null, to?: string | null) =>
    from == null && to == null ? null : `${name} ${(from === to ? from : pair(from, to)) ?? "—"}`;
  const parameters = (value: RouterMigrationEditOutcome | null) =>
    Object.entries(value?.destination?.parameters ?? {}).map(([name, value]) => `${name}=${value}`).join(", ");
  const from = parameters(before);
  const to = parameters(after);
  return [
    pair(before?.destination?.component ?? before?.disposition, after?.destination?.component ?? after?.disposition),
    (from || to) && pair(from || "no parameters", to || "no parameters"),
    before?.destination?.viewport !== after?.destination?.viewport
      && field("viewport", before?.destination?.viewport, after?.destination?.viewport),
    showUrls ? field("href", before?.href, after?.href) : before?.href !== after?.href && "href changes",
    showUrls ? field("address", before?.address, after?.address) : before?.address !== after?.address && "address changes",
    field("reload", before?.reload?.component, after?.reload?.component),
  ].filter(Boolean).join(" · ");
}

export function scopeLabel(change: RouterChange) {
  const count = change.placements.length;
  return `One site · ${count} placement${count === 1 ? "" : "s"} · ${routerName(change.target)} at ${change.targetRevision.slice(0, 10)}`;
}

function comparisonSummary(
  before: RouterMigrationEditOutcome, after: RouterMigrationEditOutcome, active: RouterMigrationEditOutcome | null,
): string {
  const pair = (label: string, a?: string | null, b?: string | null) =>
    a == null && b == null ? null : `${label}: ${a ?? "—"} → ${b ?? "—"}`;
  return [
    `Original source · Destination: ${before.destination?.component ?? before.disposition}`,
    `After edit · Destination: ${after.destination?.component ?? after.disposition}`,
    ...activeUrls(active).map(({ field, label, url }) => url == null ? null
      : pair(`Open ${label} ${urlSample(url)}`, entryDestination(before[field]), entryDestination(after[field]))),
    pair("Rendered href", before.href, after.href),
    pair("Written address", before.address, after.address),
    pair("Copy", before.copied?.component, after.copied?.component),
    pair("Reload", before.reload?.component, after.reload?.component),
  ].filter(Boolean).join("\n");
}

function placementName(row: RouterChange["placements"][number]) {
  const owner = row.owner && !row.placement?.startsWith(row.owner + " ") ? row.owner : null;
  return [owner, row.placement].filter(Boolean).join(" · ");
}

export function consentDetail(change: RouterMigrationProposal, rowId: string): string {
  const index = change.placements.findIndex(row => row.rowId === rowId);
  const selected = change.placements[index]!;
  const count = change.placements.length;
  const effect = transition(selected.after, selected.editedAfter);
  // The original URLs are sampled separately below. Never reintroduce a
  // clipped or unsafe URL through a second, unsampled copy.
  const active = transition(selected.before, selected.editedBefore, false);
  const proposal = routerName(change.target);
  const example = count > 1
    ? `Example ${index + 1} of ${count} · ${brief(placementName(selected) || "Project context", 64)}\n`
      + `The edit affects ${count === 2 ? "both" : "all " + count} placements.\n`
    : "";
  const entries = activeUrls(selected.before).flatMap(({ field, role, url }) => {
    if (url == null) return [];
    const destination = selected.editedAfter?.[field];
    const identity = destination?.id == null ? "" : ` · id ${JSON.stringify(destination.id)}`;
    const target = brief(entryDestination(destination) + identity, 48);
    return [`${role} ${urlSample(url, 48)} → ${target}`];
  });
  return [
    scopeLabel(change) + "\n" + replacement(change),
    `${example}Active router: ${brief(active, 100) || "not established"}`,
    `On ${proposal}: ${brief(effect, 160)}`,
    ...(entries.length ? [`Open earlier URLs on ${proposal} after this change:\n${entries.join("\n")}`] : []),
    "Source only. Check saved URLs separately. If this is still the last edit in that file, Undo once there.",
  ].join("\n\n");
}

/** Keep all placements, independent of filters. No client-side navigation or URL inference. */
export function routerChangeItems(vscode: VscodeApi, change: RouterChange): ChangeItem[] {
  const items: ChangeItem[] = [];
  if (change.status === "proposed") {
    items.push({
      action: "preview", label: "Preview Change", description: location(vscode, change.source),
      detail: replacement(change),
    });
  }
  items.push({
    action: "details", label: change.status === "proposed" ? "Effect and trade-offs" : "Why review only?",
    detail: change.tradeoffs[0] ?? change.reason, explanation: changeEffects(change),
  });
  const title = change.status === "proposed" ? "After the edit" : "No edit proposed";
  for (const [index, row] of change.placements.entries()) {
    const placement = [placementName(row), row.placementSource && location(vscode, row.placementSource)]
      .filter(Boolean).join(" · ") || "Project context";
    items.push({
      action: "separator", kind: vscode.QuickPickItemKind.Separator, label: `${index + 1} · ${placement}`,
    });
    const describe = (label: string, before: RouterMigrationEditOutcome | null, after: RouterMigrationEditOutcome | null) => {
      if (!before && !after) return;
      items.push({
        action: "details", label, detail: transition(before, after),
        explanation: [
          before && after ? placement + "\n" + comparisonSummary(before, after, row.before) : placement,
          behavior("Original source", before, row.before) ?? "Original outcome not established.",
          behavior(title, after, row.before) ?? (change.status === "proposed" ? "Edited outcome not established." : null),
        ].filter(Boolean).join("\n\n"),
      });
    };
    describe(`On ${routerName(change.target)}`, row.after, row.editedAfter);
    describe("On the active router", row.before, row.editedBefore);
    describe("With LegacyUrlSyntax", row.legacy, row.editedLegacy);
  }
  items.push({ action: "back", label: "Back to project" });
  return items;
}
