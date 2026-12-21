import {
  CANDIDATE_PROFILE, FREEZE_PROFILE, semanticFrameworkProfileLabel,
  type SemanticNavigationContext, type SemanticNavigationContextRow,
  type SemanticNavigationLevel, type SemanticNavigationParameterReader, type SemanticRouterComparison, type SemanticRouterMigrationDestination,
} from "@aurelia-ls/semantic-runtime";
import type { Hover } from "vscode-languageserver/node";
import type { ActiveNavigationProjection } from "../protocol.js";
import {
  HOVER_CARD_LOGICAL_LINE_LIMIT, HOVER_CARD_MARKDOWN_LIMIT, hoverCardMarkdownCodePointLength,
  fitsHoverContext as fitsContext, wholeHoverCode as complete, wholeHoverProse as prose,
  hoverCode, hoverProse, renderHoverCard, type HoverCard, type HoverCardStatus,
} from "./hover-card.js";
import { parameterLinkCue, parameterReaderCard } from "./navigation-parameter-hover.js";
import type { NavigationSite } from "./navigation-site.js";

type Row = SemanticNavigationContextRow;
const inspect = "**F1** · Aurelia: Inspect Routing Context";
const breaks = "  \n";

function compactProfile(value: NonNullable<Row["activeProfile"]>) {
  if (value === CANDIDATE_PROFILE) return "2.0 candidate";
  if (value === FREEZE_PROFILE) return "2.0 preview";
  return hoverProse(semanticFrameworkProfileLabel(value));
}

function profile(rows: readonly Pick<Row, "activeProfile">[]): string | null {
  const active = rows[0]?.activeProfile;
  if (!rows.every(row => row.activeProfile === active)) return "mixed rules";
  if (!active) return null;
  if (active.startsWith("2.0.0-rc.")) return "RC." + active.slice("2.0.0-rc.".length);
  return compactProfile(active);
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
    case "unknown":
    case "planned": {
      const component = row.outcome?.destination?.component;
      if (component) return hoverCode(component, 54) + (row.status === "unknown" ? " (conditional)" : "");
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

function append(line: string, detail: string | null): string {
  const full = detail ? line + " · " + detail : line;
  return fitsContext(full) ? full : line;
}

/** Never invent hrefs on calls or promote a reload to the selected destination. */
function addresses(row: Row, link: boolean): string | null {
  const to = row.outcome;
  if (!to) return null;
  const href = link ? complete(to.href, row.status === "failure" ? "Generated href " : "href ") : null;
  const address = link && to.address === to.href ? null
    : complete(to.address, row.status === "generated" ? "Generated " : "Address if accepted: ");
  const reload = otherReading("Reload", to.destination, to.reload);
  const copied = link ? otherReading("Copied link", to.destination, to.copied) : null;
  const readings = [reload, copied].filter(Boolean).join(" · ");
  const urls = [href, address].filter(Boolean).join(" · ");
  // When both don't fit, preserve disagreement over a string of URLs.
  const full = [urls, readings].filter(Boolean).join(" · ");
  return [full, readings, copied, reload, href, address].find(line => line && fitsContext(line)) ?? null;
}

function contrast(review: SemanticRouterComparison | undefined, rows: readonly Row[]): string | null {
  if (!review || review.target === review.activeProfile
    || (rows.length && rows.every(row => row.activeProfile === review.target))) return null;
  const label = compactProfile(review.target);
  const prefix = `**Compare** · ${label} → `;
  const after = review.assessment?.after;
  if (after) {
    const destination = after.destination?.component;
    const meaning = after.disposition.startsWith("native") ? "no router click"
      : after.disposition === "no-href" ? "no href"
      : destination ? hoverCode(destination, 45) : prose(after.summary) || "destination unknown";
    const line = fitsContext(prefix + meaning) ? prefix + meaning : prefix + "destination unknown";
    return append(line, complete(after.href, "href "));
  }

  // The historical comparison has two separately bounded lines. They
  // don't fit in the one available here. Project the same typed facts.
  const preview = review.preview;
  if (!preview) return append(prefix + "unknown", prose(review.reason));
  const click = preview.click;
  const saved = review.withLegacyUrlSyntax?.savedAddress;
  let line = prefix + (click ? hoverCode(click.component, 45) : "no href; click unknown");
  if (click) {
    const params = Object.entries(click.parameters).map(([name, value]) => name + "=" + value).join(", ");
    line = append(line, complete(params));
    const address = complete(click.address, " at ");
    if (address && fitsContext(line + address)) line += address;
    if (preview.href !== click.address) line = append(line, complete(preview.href, "href "));
  }
  return append(line, complete(saved?.address ?? null, "LegacyUrlSyntax: saved "));
}

interface NavigationPresentation {
  readonly status?: HoverCardStatus | null;
  /** Confirmed by the selected template issue, not inferred from its wording. */
  readonly noFallback?: boolean;
  readonly comparison?: SemanticRouterComparison;
  /** A lexical route declaration is useful even without runtime authority,
   * but must not be presented as the match used by active dispatch. */
  readonly declaration?: { readonly kind: string; readonly id: string | null };
}

/** For this specific miss, complement the editor's native problem with
 * the parent lookup, never a promise that a different path would match. */
function navigationStatus({ status, noFallback }: NavigationPresentation, row?: Row): HoverCardStatus | null {
  const start = row?.start;
  if (!noFallback || status?.kind !== "diagnostic" || status.code !== "AUR3401"
    || row?.failureCode !== status.code || row.status !== "failure" || row.outcome?.disposition !== "no-match"
    || row.receiver !== "template" || row.context !== "owner" || row.explicitContext
    || row.prefix !== "relative" || row.mode !== "path" || !start || start.depth < 1
    || row.origin?.depth !== start.depth || row.chain.at(-1)?.depth !== start.depth) return status ?? null;
  const parent = row.chain.at(-2);
  if (!parent?.component || parent.depth !== start.depth - 1 || !fitsContext(parent.component)) return status;
  return { ...status, summary: `No fallback here. A leading ../ starts lookup in ${parent.component}.` };
}

function fits(lines: string[]) {
  return lines.length <= HOVER_CARD_LOGICAL_LINE_LIMIT
    && hoverCardMarkdownCodePointLength(lines.join(breaks)) <= HOVER_CARD_MARKDOWN_LIMIT;
}

function header(subject: string, rules: string | null): string {
  return `**Aurelia** · ${subject}${rules ? " · Active: " + rules : ""}`;
}

function readerCard(reader: SemanticNavigationParameterReader, site: NavigationSite, template: boolean) {
  const { title, short, details } = parameterReaderCard(reader, site.text, template);
  const rules = profile(reader.owners);
  const heading = fitsContext(header(title, rules)) ? header(title, rules) : header(short, rules);
  return { heading, details };
}

/** A template field keeps its type, existing binding evidence and Problems
 * status. Add only facts that fit alongside those, never instead of them.
 * Keep the original independently retrievable by a client with hidden edits. */
export function navigationBindingHover(
  reader: SemanticNavigationParameterReader, site: NavigationSite, card: HoverCard, markdown: string,
): (Hover & ActiveNavigationProjection) | null {
  const { heading, details } = readerCard(reader, site, true);
  // One signature (the code fence is not a logical line), up to two
  // contextual lines and one status. Count even optional context.
  const context = Math.min(card.context?.length ?? 0, 2);
  const used = Number(!!card.identity) + context + Number(!!card.status);
  const separator = context && card.status ? breaks : "\n\n";
  const choices = [[heading, ...details, inspect]];
  // A declaration is optional; a placement refusal or stored-value
  // qualifier is not. Drop neither just to make space for the cue.
  const owner = reader.owners[0];
  const qualifier = details.at(-1);
  if (qualifier && reader.owners.length === 1 && !owner?.reason && !reader.reason && !reader.read.reason) {
    choices.push([heading, qualifier, inspect]);
    const combined = heading + " · " + qualifier;
    if (fitsContext(combined)) choices.push([combined, inspect]);
  }
  for (const lines of choices) {
    if (used + lines.length > HOVER_CARD_LOGICAL_LINE_LIMIT) continue;
    const value = markdown + separator + lines.join(breaks);
    if (hoverCardMarkdownCodePointLength(value) > HOVER_CARD_MARKDOWN_LIMIT) continue;
    return {
      aureliaNavigation: true, aureliaBindingMarkdown: markdown,
      contents: { kind: "markdown", value }, range: site.range,
    };
  }
  return null;
}

/** Display static evidence, never a current page. Preserve a whole verdict,
 * diagnostic and path to inspection before any optional comparisons. */
export function navigationHover(
  value: SemanticNavigationContext,
  site: NavigationSite,
  presentation: NavigationPresentation = {},
): Hover & ActiveNavigationProjection {
  const { rows, reader } = value;
  const render = (lines: string[]): Hover & ActiveNavigationProjection => ({
    aureliaNavigation: true, contents: { kind: "markdown", value: lines.join(breaks) }, range: site.range,
  });
  if (reader) {
    const { heading, details } = readerCard(reader, site, false);
    const card = [heading, ...details, inspect];
    return render(fits(card) ? card : [heading, ...details.slice(0, 2), inspect]);
  }
  const row = rows[0];
  const status = renderHoverCard({ status: navigationStatus(presentation, rows.length === 1 ? row : undefined) });
  const diagnosticCode = presentation.status?.kind === "diagnostic" ? presentation.status.code : undefined;
  const unknown = rows.filter(r => r.status === "unknown").length;
  const verdict = rows.length > 1 ? `${rows.length} placements${unknown ? " · " + unknown + " unknown" : ""}`
    : row ? result(row, diagnosticCode) : "destination unknown";
  const token = complete(site.token);
  const subject = rows.length === 1 && row?.status === "planned" && row.mode === "component"
    && site.token === row.outcome?.destination?.component
    ? `Component ${verdict}` : token ? `${token} → ${verdict}` : verdict;
  const rules = profile(rows);
  const title = (what: string) => header(what, rules);
  const heading = [title(subject), title(verdict)].find(fitsContext)
    ?? title(row?.status === "planned" ? "planned destination" : "destination unknown");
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
    extra = row.status === "unknown" ? (row.reason ? prose(row.reason) : null)
      : addresses(row, value.kind === "template");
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
    const reason = prose(value.reason);
    if (reason) details.push(reason);
  }
  const tail = [...(status ? [status] : []), inspect];
  const active = [heading, ...details];
  // Don't clip a failed or unknown result into a plausible URL. Abbreviate
  // the active block first; never display only the optional comparison.
  const comparison = contrast(presentation.comparison, rows);
  const cue = rows.length === 1 && row?.status === "planned" && row.parameters ? parameterLinkCue(row.parameters, value.kind === "template") : null;
  const options = [
    [...active, extra, cue, comparison, ...tail],
    [...active, extra, comparison, ...tail],
    [...active, extra, ...tail],
    [...active, comparison, ...tail],
    [...active, ...tail],
    [heading, ...tail],
  ];
  const lines = options.map(items => items.filter((item): item is string => !!item))
    .find(lines => lines.slice(0, -tail.length).every(fitsContext) && fits(lines));
  return render(lines ?? tail);
}
