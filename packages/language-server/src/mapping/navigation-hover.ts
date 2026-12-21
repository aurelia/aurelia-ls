import {
  FREEZE_PROFILE, semanticFrameworkProfileLabel,
  type SemanticNavigationContext, type SemanticNavigationContextRow,
  type SemanticNavigationLevel, type SemanticRouterComparison, type SemanticRouterMigrationDestination,
} from "@aurelia-ls/semantic-runtime";
import type { Hover } from "vscode-languageserver/node";
import type { ActiveNavigationProjection } from "../protocol.js";
import {
  HOVER_CARD_LOGICAL_LINE_LIMIT, HOVER_CARD_MARKDOWN_LIMIT, hoverCardMarkdownCodePointLength,
  hoverCode, hoverProse, renderHoverCard, type HoverCardStatus,
} from "./hover-card.js";
import type { NavigationSite } from "./navigation-site.js";

type Row = SemanticNavigationContextRow;
const inspect = "**F1** · Aurelia: Inspect Routing Context";
const breaks = "  \n";

function profile(rows: readonly Row[]): string | null {
  const active = rows[0]?.activeProfile;
  if (!rows.every(row => row.activeProfile === active)) return "mixed rules";
  if (!active) return null;
  if (active.startsWith("2.0.0-rc.")) return "RC." + active.slice("2.0.0-rc.".length);
  if (active === FREEZE_PROFILE) return "2.0 preview";
  return hoverProse(semanticFrameworkProfileLabel(active));
}

function level(node: SemanticNavigationLevel): string {
  return hoverCode(node.component || node.label, 42);
}

function chain(row: Row): string {
  if (!row.chain.length) return row.owner ? hoverCode(row.owner, 54) + " · placement unknown" : "unknown placement";
  return row.chain.length <= 4 ? row.chain.map(level).join(" › ")
    : [level(row.chain[0]!), "…", ...row.chain.slice(-2).map(level)].join(" › ");
}

/** The active dispatch is not necessarily the declaration used by F12. */
function result(row: Row, diagnosticCode?: string): string {
  switch (row.status) {
    case "native": return "no router click";
    case "generated": return "URL only";
    case "failure": {
      const problem = row.outcome?.disposition === "no-match" ? "no match"
        : row.outcome?.disposition === "no-href" ? "no href" : "cannot resolve";
      return row.failureCode && row.failureCode !== diagnosticCode
        ? `${problem} · ${hoverCode(row.failureCode, 20)}` : problem;
    }
    case "planned": {
      const component = row.outcome?.destination?.component;
      if (component) return hoverCode(component, 54);
      break;
    }
  }
  return "destination unknown";
}

function origin(row: Row): string {
  const receiver = row.receiver && row.receiver !== "template" ? row.receiver : null;
  const why = row.explicitContext ? "explicit context" : row.context === "root" ? "root" : null;
  const reason = [receiver, why].filter(Boolean).join(", ");
  const from = row.origin && (reason || row.context === "parent" || !row.start)
    ? `From ${level(row.origin)}${reason ? " (" + reason + ")" : ""}` : reason;
  return [`In ${chain(row)}`, from].filter(Boolean).join(" · ");
}

function lookup(row: Row): string {
  if (!row.start) return "Lookup start unknown";
  const method = row.mode === "id" ? "ID search" : row.mode === "path" ? "Path"
    : row.mode === "component" ? "Component search" : "Lookup";
  const direction = row.prefix === "absolute" && row.start.depth === 0 ? "rooted path"
    : row.prefix !== "parent" ? null : row.parentSteps === 1 ? "one parent up"
    : row.parentSteps ? `${row.parentSteps} levels up` : "parent prefix";
  const first = `${method} starts in ${level(row.start)}${direction ? " (" + direction + ")" : ""}`;
  if (row.ancestor && row.matched) return `${first}; ID found in ${level(row.matched)}`;
  const destination = row.outcome?.destination;
  if (destination?.match === "fallback") return first + " · fallback";
  if (row.mode === "id-or-path") {
    if (destination?.match === "id") return first + " · matched by ID";
    if (destination?.match === "path") return first + " · matched by path";
    return first + " · ID or path";
  }
  return first;
}

/** A reused component can render a different record after fresh entry.
 * Conversely a different match strategy is not itself a different route. */
function otherReading(
  label: string,
  selected: SemanticRouterMigrationDestination | null,
  other: SemanticRouterMigrationDestination | null,
): string | null {
  if (!other) return null;
  if (!selected || selected.component !== other.component) return `${label}: ${hoverCode(other.component, 40)}`;
  if (selected.id != null && other.id != null && selected.id !== other.id) return `${label}: ID ${hoverCode(other.id, 40)}`;
  const differentParams = Object.keys(selected.parameters).length !== Object.keys(other.parameters).length
    || Object.entries(selected.parameters).some(([key, value]) => other.parameters[key] !== value);
  return differentParams || selected.viewport !== other.viewport ? `${label} differs` : null;
}

/** Never invent hrefs on calls or promote a reload to the selected destination. */
function addresses(row: Row, link: boolean): string | null {
  const to = row.outcome;
  if (!to) return null;
  const href = to.href == null || !link ? null
    : `${row.status === "failure" ? "Generated href" : "href"} ${hoverCode(to.href)}`;
  const address = to.address == null || (href && to.address === to.href) ? null
    : `${row.status === "generated" ? "Generated" : "Address if accepted:"} ${hoverCode(to.address)}`;
  const reload = otherReading("Reload", to.destination, to.reload);
  const copied = link ? otherReading("Copied link", to.destination, to.copied) : null;
  return [href, address, reload, copied].filter(Boolean).join(" · ") || null;
}

function contrast(review: SemanticRouterComparison | undefined, rows: readonly Row[]): string | null {
  if (!review || review.target === review.activeProfile
    || (rows.length && rows.every(row => row.activeProfile === review.target))) return null;
  // The original root-link preview has two validated lines of its own,
  // including the LegacyUrlSyntax control. Keep the whole contrast labelled.
  if (!review.assessment) {
    return review.target === FREEZE_PROFILE ? `**Compare** · 2.0 preview: ${hoverProse(review.reason)}`
      : `**Compare** · ${hoverProse(review.hoverLines.join(" "), 260)}`;
  }
  const after = review.assessment.after;
  if (!after) return null;
  const label = review.target === FREEZE_PROFILE ? "2.0 preview" : hoverProse(semanticFrameworkProfileLabel(review.target));
  const destination = after.destination?.component;
  const meaning = after.disposition.startsWith("native") ? "no router click"
    : after.disposition === "no-href" ? "no href"
    : destination ? hoverCode(destination, 45) : hoverProse(after.summary, 70);
  const href = after.href == null ? "" : ` · href ${hoverCode(after.href, 55)}`;
  return `**Compare** · ${label} → ${meaning}${href}`;
}

interface NavigationPresentation {
  readonly status?: HoverCardStatus | null;
  readonly comparison?: SemanticRouterComparison;
  /** A lexical route declaration is useful even without runtime authority,
   * but must not be presented as the match used by active dispatch. */
  readonly declaration?: { readonly kind: string; readonly id: string | null };
}

function fits(lines: string[]) {
  return lines.length <= HOVER_CARD_LOGICAL_LINE_LIMIT
    && hoverCardMarkdownCodePointLength(lines.join(breaks)) <= HOVER_CARD_MARKDOWN_LIMIT;
}

/** Display static evidence, never a current page. Preserve a whole verdict,
 * diagnostic and path to inspection before any optional comparisons. */
export function navigationHover(
  value: SemanticNavigationContext,
  site: NavigationSite,
  presentation: NavigationPresentation = {},
): Hover & ActiveNavigationProjection {
  const { rows } = value;
  const row = rows[0];
  const status = presentation.status ? renderHoverCard({ status: presentation.status }) : null;
  const diagnosticCode = presentation.status?.kind === "diagnostic" ? presentation.status.code : undefined;
  const unknown = rows.filter(r => r.status === "unknown").length;
  const verdict = rows.length > 1 ? `${rows.length} placements${unknown ? " · " + unknown + " unknown" : ""}`
    : row ? result(row, diagnosticCode) : "destination unknown";
  const subject = rows.length === 1 && row?.status === "planned" && row.mode === "component"
    && site.token === row.outcome?.destination?.component
    ? `Component ${verdict}` : `${hoverCode(site.token, 74)} → ${verdict}`;
  const rules = profile(rows);
  const heading = `**Aurelia** · ${subject}${rules ? " · Active: " + rules : ""}`;
  const details: string[] = [];
  let extra: string | null = null;
  if (row && rows.length === 1) {
    details.push(origin(row));
    if (row.status !== "native" && (row.start || rules)) details.push(lookup(row));
    if ((row.status === "unknown" || row.status === "failure") && presentation.declaration) {
      const { kind, id } = presentation.declaration;
      const configured = id && kind === "route-path" ? ` · configured ID ${hoverCode(id, 50)}` : "";
      details.push(`Declaration: ${kind === "route-id" ? "route ID" : "route path"}${configured}`);
    }
    extra = row.status === "unknown" && row.reason
      ? hoverProse(row.reason, 132) : addresses(row, value.kind === "template");
  } else if (row) {
    const repeated = chain(rows[0]!) === chain(rows[1]!);
    for (const placement of rows.slice(0, 2)) {
      const start = placement.start ? ` · starts in ${level(placement.start)}` : "";
      const branch = repeated && placement.placement ? hoverCode(placement.placement) : chain(placement);
      const match = placement.outcome?.destination?.match;
      const how = placement.status !== "planned" ? "" : match === "id" ? " (ID)" : match === "path" ? " (path)" : "";
      details.push(`${branch}${start} → ${result(placement)}${how}`);
    }
    if (rows.length > 2) extra = `${rows.length - 2} more placements`;
  } else if (value.reason) {
    details.push(hoverProse(value.reason, 132));
  }
  const tail = [...(status ? [status] : []), inspect];
  const active = [heading, ...details];
  // Don't clip a failed or unknown result into a plausible URL. Abbreviate
  // the active block first; never display only the optional comparison.
  const comparison = contrast(presentation.comparison, rows);
  const options = [
    [...active, extra, comparison, ...tail],
    [...active, extra, ...tail],
    [...active, comparison, ...tail],
    [...active, ...tail],
    [heading, ...tail],
    [`**Aurelia** · ${verdict}`, ...tail],
    [`**Aurelia** · ${rows.length > 1 ? verdict : "inspect routing context"}`, ...tail],
  ];
  const lines = options.map(items => items.filter((item): item is string => !!item)).find(fits);
  return { aureliaNavigation: true, contents: { kind: "markdown", value: (lines ?? tail).join(breaks) }, range: site.range };
}
