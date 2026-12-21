import {
  sensitiveRoutingParameterKey,
  type SemanticNavigationParameterLevel as Level, type SemanticNavigationParameterReader as Reader,
  type SemanticNavigationParameterProjection as Projection, type SemanticNavigationParameters,
} from "@aurelia-ls/semantic-runtime";
import { fitsHoverContext as fits, wholeHoverCode, wholeHoverProse } from "./hover-card.js";

// Never let one decoded value reorder an adjacent label or break the pair.
function atom(text: string): string | null {
  return /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text) ? null : wholeHoverCode(text);
}

function declaration(level: Level): string | null {
  return atom(level.pattern || level.component || "");
}

function declarations(chain: readonly Level[], key: string | null): string | null {
  const sources = chain.filter(level => level.path.some(entry => key == null || entry.key === key));
  if (!sources.length) return null;
  const labels = sources.map(declaration);
  const line = (key ? "Declared in " : "Path parameters from ") + labels.join(" and ");
  if (sources.length <= 2 && labels.every(Boolean) && fits(line)) return line;
  return sources.length === 1 ? "One declaring route" : `${sources.length} declaring routes`;
}

/** No reverse scan on a reader hover. A placement gives us the available
 * declarations, not which optional segments or query values are present. */
export function parameterReaderCard({ read, owners, key, reason }: Reader, text: string) {
  const unique = owners.length === 1 ? owners[0] : null;
  const member = read.label && key && text === `this.${read.label}.${key}` ? text.slice("this.".length) : null;
  const subject = atom(member ?? key ?? read.label ?? "") ?? "Route parameters";
  const strategy = read.mergeStrategy;
  const mode = strategy === "unknown" ? "strategy unknown" : strategy;
  const title = subject + " · " + mode;
  const uncertainty = read.reason || unique?.reason || reason;
  const context = unique ? (uncertainty ? null : declarations(unique.chain, key))
    : owners.length > 1 ? `${owners.length} possible placements` : "Placement unknown";
  const includesQuery = owners.length > 0 && owners.every(owner => owner.includesQuery === true);
  const query = includesQuery ? "Query included" : null;
  const rule = strategy === "child-first" ? "Nearest source takes priority"
    : strategy === "parent-first" ? "Outermost source takes priority"
    : strategy === "append" ? "Collect values from outermost to nearest"
    : strategy === "by-route" ? "Group by route ID or inferred name" : null;
  const caveat = uncertainty ? wholeHoverProse(uncertainty) ?? "Check the receiver and options" : null;
  const explanation = query && key && !context ? "Query included · value depends on the input"
    : [rule, query].filter(Boolean).join(" · ");
  return { title, short: "Route parameters · " + mode, details: [caveat, context, explanation].filter((s): s is string => !!s && fits(s)) };
}

function flatRead(read: Projection, key: string) {
  if (read.reason || !read.label || read.ownership !== "direct") return null;
  const result = read.results.find(result => result.key === key);
  if (!result || result.reason || result.values?.length !== 1) return null;
  const supplied = result.values[0]!;
  if (supplied.origin !== "path" || typeof supplied.value !== "string") return null;
  const name = atom(read.label);
  const value = atom(JSON.stringify(supplied.value));
  return name && value ? `${name} → ${value}` : null;
}

/** A disagreement belongs to two fresh reads on one selected instruction.
 * Do not compare unrelated receivers, two mounts or an incoming URL. */
export function parameterLinkCue({ chain, reads, query }: SemanticNavigationParameters, link: boolean): string | null {
  const declarations = new Map<string, number>();
  for (const level of chain) {
    for (const key of new Set(level.path.map(p => p.key))) declarations.set(key, (declarations.get(key) ?? 0) + 1);
  }
  const relevant = reads.filter(r => r.depth === chain.at(-1)?.depth);
  const queries = new Set(query?.map(field => field.key));
  for (const [key, count] of declarations) {
    const mixed = queries.has(key) && relevant.some(r => r.includesQuery);
    if (count < 2 && !mixed) continue;
    const generic = "A parameter name repeats along this route";
    const label = atom(key);
    if (!label) return generic;
    const hint = mixed ? `Path and query share ${label}` : `${count} routes declare ${label}`;
    const fallback = fits(hint) ? hint : generic;
    // Do not introduce a decoded sensitive value in a new presentation.
    // The authored token, existing URL roles and semantic result are intact.
    if (mixed || sensitiveRoutingParameterKey(key)) return fallback;
    const child = relevant.find(r => r.mergeStrategy === "child-first");
    const parent = relevant.find(r => r.mergeStrategy === "parent-first");
    if (child && parent && child.label !== parent.label && child.owner && child.owner === parent.owner
      && relevant.filter(r => r.label === child.label || r.label === parent.label).length === 2) {
      const nearest = flatRead(child, key), outermost = flatRead(parent, key);
      if (!nearest || !outermost) return fallback;
      const pair = `Fresh ${label} reads for this ${link ? "link" : "call"} · ${nearest} · ${outermost}`;
      if (fits(pair)) return pair;
    }
    return fallback;
  }
  return null;
}
