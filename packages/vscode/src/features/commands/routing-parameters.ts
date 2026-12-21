import { sensitiveRoutingParameterKey } from "@aurelia-ls/language-server/protocol";
import type {
  NavigationContextReview, NavigationContextRow, NavigationParameterIncoming, NavigationParameterLevel,
  NavigationParameterProjection, NavigationParameterRead, NavigationParameters, NavigationReader, ReviewLocation,
} from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import type { ContextChoice } from "./routing-context-items.js";
import { projectLabel, type ReviewChoices } from "./review-picker.js";
import { location } from "./router-migration-items.js";
import { brief } from "./router-url-entries.js";
import { routerProfile } from "./router-target.js";

type Result = NavigationParameterProjection["results"][number];
type Value = NonNullable<Result["values"]>[number];
type Supply = { kind: "supply"; row: NavigationContextRow; data: NavigationParameters };
type Incoming = { kind: "incoming"; reader: NavigationReader };
export type ParameterView = Supply | Incoming
  | { kind: "read"; from: Supply; read: NavigationParameterProjection }
  | { kind: "example"; from: Incoming; example: NavigationParameterIncoming };

const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");
// Don't let values look like VS Code actions or reorder a neighboring label.
const plain = (value: string) => value.replaceAll("$(", "$ (").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ");
const short = (value: string) => brief(plain(value), 116);
const name = (level: NavigationParameterLevel) => level.pattern || level.component || level.routeId || `level ${level.depth}`;

function reader(read: NavigationParameterRead) {
  return read.hook ? join(read.hook, read.channel) : read.label ?? "getRouteParameters()";
}

function role(read: NavigationParameterRead) {
  return read.hook ? "If called" : read.mergeStrategy;
}

function openRead(read: NavigationParameterRead) {
  return read.hook ? `Open ${read.hook} input` : "Open parameter read";
}

function localLevels(read: NavigationParameterProjection, data?: NavigationParameters) {
  return data?.chain.filter(level => read.hook ? level.depth === read.depth : level.depth <= read.depth) ?? [];
}

// Only proved method, hook input or operand tokens are a follow-up cursor. Ordinary
// selected source spans end *after* the token, which isn't an inspection point.
function cursor(token: ReviewLocation | null | undefined, source: ReviewLocation | null) {
  const start = token?.range?.start;
  return token && start ? { ...token, range: { start, end: start } } : source;
}

function literal(key: string, value: Value["value"]) {
  if (value === null) return "value unknown";
  if (sensitiveRoutingParameterKey(key)) return "value withheld";
  return plain(JSON.stringify(value));
}

/** The server selects each read's results. Never infer a winner from a type,
 * path spelling, route ID, equal component name, or the order of the mounts. */
function resultText(read: NavigationParameterProjection, result: Result) {
  const { key, values } = result;
  if (values == null) return "unresolved";
  if (!values.length) return result.ownUndefined ? "undefined" : "absent";
  if (read.mergeStrategy === "by-route") {
    return "{ " + values.map(item => `${item.routeId ?? "unknown route"}: ${literal(key, item.value)}`).join(", ") + " }";
  }
  const text = values.map(item => literal(key, item.value)).join(", ");
  return read.mergeStrategy === "append" ? `[${text}]` : text;
}

function supplier(value: Value, levels: readonly NavigationParameterLevel[]) {
  if (value.origin === "query") return "query";
  const level = levels.find(item => item.depth === value.depth);
  return level ? name(level) : value.routeId ?? `level ${value.depth}`;
}

function paths(levels: readonly NavigationParameterLevel[]) {
  return levels.flatMap(level => level.path.map(field => `${name(level)} · ${field.key}=${literal(field.key, field.value)}`)).join(" · ");
}

function sourceName(ctx: ClientContext, source: ReviewLocation | null) {
  return plain(location(ctx.vscode, source));
}

function origin(read: NavigationParameterProjection, result: Result, data?: NavigationParameters) {
  const chain = localLevels(read, data);
  const sources = result.values?.map(value => supplier(value, chain)).join(", ");
  const path = result.ownUndefined || result.values?.some(value => value.origin === "path");
  const collision = path && read.channel === "params" && read.includesQuery
    && data?.query?.some(item => item.key === result.key);
  const notInherited = read.hook && !result.ownUndefined && result.values?.length === 0
    && data?.chain.some(level => level.depth < read.depth && level.path.some(field => field.key === result.key));
  return join(result.ownUndefined ? "Optional path left the key present but undefined" : sources && `From ${sources}`, result.reason,
    collision && "Path wins over query", notInherited && "Parent path not inherited",
    read.channel === "next.params" && "Own path only");
}

function queryInputs(data: NavigationParameters | undefined) {
  return data?.query?.map(field => `${field.key}=${literal(field.key, field.value)}`) ?? [];
}

// Labels concern a call on this exact navigation, never the contents of
// a field (the component can be reused or have captured an earlier read).
function primary(read: NavigationParameterProjection, key: string | null) {
  const result = key != null ? read.results.find(item => item.key === key)
    : read.results.find(item => read.usedKeys?.includes(item.key))
      ?? read.results.find(item => read.declaredKeys.includes(item.key))
      ?? read.results.find(item => item.values?.length) ?? read.results[0];
  const used = result && read.usedKeys?.includes(result.key);
  const label = result ? `${reader(read)}.${result.key} → ${resultText(read, result)}`
    : join(reader(read), key, "unresolved");
  return { label: short(label), result, used };
}

function excludedQuery(read: NavigationParameterProjection, result: Result, data?: NavigationParameters) {
  return read.includesQuery === false && data?.query?.some(field => field.key === result.key);
}

function queryOnly(read: NavigationParameterProjection, result: Result, data?: NavigationParameters) {
  return !result.ownUndefined && result.values?.length === 0 && excludedQuery(read, result, data);
}

/** Only show the semantic owner's complete pair. Never truncate a value into
 * another record ID, interpret a codicon, or substitute the first two reads. */
function contrastLine(data: NavigationParameters) {
  const pair = data.contrast;
  if (!pair || sensitiveRoutingParameterKey(pair.key)) return;
  const { hook, key, channel, own, label, fresh } = pair;
  const identifier = /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u;
  if (!identifier.test(key) || (label != null && !identifier.test(label))) return;
  const detail = `${hook} · ${channel}.${key}: ${own} · fresh ${label ?? "helper"}: ${fresh}`;
  // Count potentially wide characters twice on the narrow native picker.
  if (detail.length > 64 || plain(detail) !== detail || detail.replace(/[^\x20-\x7e·]/gu, "..").length > 64) return;
  return detail;
}

export function inspectParameters(row: NavigationContextRow): ContextChoice | undefined {
  const data = row.parameters;
  if (!data || (!data.reads.length && !data.chain.some(level => level.path.length) && !data.query?.length && !data.reason)) return;
  const keys = new Set(data.chain.flatMap(level => level.path.map(field => field.key)));
  const detail = row.status === "planned" && contrastLine(data);
  if (detail) return {
    action: "parameters", view: { kind: "supply", row, data }, label: "Inspect route parameters",
    description: join("If called", data.reason && "Limited"), detail,
  };
  const hooks = data.reads.some(read => read.hook);
  const count = data.reads.length;
  const supplied = [...keys].map(key => {
    const levels = data.chain.filter(level => level.path.some(field => field.key === key)).length;
    return levels > 1 ? `${key} on ${levels} routes` : key;
  });
  return { action: "parameters", view: { kind: "supply", row, data }, label: "Inspect route parameters",
    description: short(join(hooks ? "Hook inputs" : count ? `${count} read${count === 1 ? "" : "s"}` : null,
      hooks && data.reads.some(read => !read.hook) && "Fresh reads", supplied.join(", "), data.reason && "Limited")) };
}

/** The incoming list is a set of examples tied to exact source locations,
 * not a prediction that any one of them ran. */
export function parameterChoices(
  ctx: ClientContext, review: NavigationContextReview, view: ParameterView, unsaved: boolean,
): ReviewChoices<ContextChoice> {
  const project = projectLabel(ctx, { rootUri: review.projectRootUri, projectKey: review.projectKey });
  const items: ContextChoice[] = [];
  let back: ContextChoice | undefined;
  let subject: string;
  let placeholder: string;
  const explain = (label: string, detail: string, explanation: string, description?: string) => {
    items.push({ action: "explain", label: short(label), detail: short(detail), description: description && short(description),
      explanation: plainLines(explanation) });
  };
  const open = (source: ReviewLocation | null, label: string) => {
    if (source) items.push({ action: "open", source, label: short(label), description: sourceName(ctx, source) });
  };
  const levels = (chain: readonly NavigationParameterLevel[], reads: readonly NavigationParameterProjection[]) => {
    for (const level of chain) {
      if (!level.source) continue;
      // An omitted optional segment supplies no path value. It still has
      // a matched declaration when the hook owns an undefined property.
      if (!level.path.length && !reads.some(read => read.hook && read.depth === level.depth
        && read.results.some(result => result.ownUndefined))) continue;
      open(level.source, `Open route · ${name(level)}`);
    }
  };

  if (view.kind === "incoming") {
    const { read, incoming, owners, reason, key } = view.reader;
    subject = join("Incoming examples", [reader(read), key].filter(Boolean).join("."), role(read), !read.hook && "Fresh reads");
    placeholder = read.hook ? "Choose an input · this doesn't say whether the hook ran"
      : "Choose a navigation · a fresh call can differ from a stored value";
    for (const example of incoming ?? []) {
      const { row } = example;
      const data = row.parameters;
      const { label, result } = primary(example.read, key);
      // The selected hook value is already in the label. Name the local
      // supplier once and leave room for a competing query value. For
      // helpers, retain parent values to distinguish identical child keys.
      const supplied = example.read.hook && result
        ? origin(example.read, result, data)
        : paths(localLevels(example.read, data));
      const query = result && excludedQuery(example.read, result, data) ? `Query ${result.key} excluded`
        : example.read.includesQuery && data?.query?.length ? "Query: " + queryInputs(data).join(", ") : null;
      items.push({
        action: "parameters", view: { kind: "example", from: view, example },
        label, description: sourceName(ctx, example.source),
        detail: short(join(supplied, query, example.read.reason, row.placement, routerProfile(row.activeProfile))),
      });
    }
    const message = reason ?? read.reason ?? review.reason;
    if (!incoming?.length || message) {
      const why = message ?? (incoming == null ? "Incoming examples unavailable." : "No incoming example was established.");
      explain("Coverage", why, why);
    }
    open(cursor(read.method, read.source), openRead(read));
    for (const owner of owners) {
      const chain = owner.chain.map(name).join(" › ");
      const source = owner.chain.at(-1)?.source;
      const label = `Reader placement · ${chain}`;
      if (source) open(source, label);
      else explain(label, owner.reason ?? "No declaration to open", join(chain, owner.reason));
    }
  } else if (view.kind === "supply") {
    const { row, data } = view;
    const hooks = data.reads.some(read => read.hook);
    subject = join(hooks ? "If called" : "Fresh reads", sourceName(ctx, review.source), routerProfile(row.activeProfile));
    placeholder = join(row.placement, hooks ? "Hook inputs only if invoked · stored values can differ"
      : "A stored value can differ · choose a read");
    back = { action: "parameters", label: "Back to Routing Context" };
    for (const read of data.reads) {
      // Separate the first key's source from other keys (such as a query
      // field). All projections stay available in the selected read.
      const { label, result, used } = primary(read, null);
      // Excluding the query also excludes a same-named query value, even
      // when the path provides that key. The results list can include absent
      // keys, so its length is not the number of fields the call returns.
      const excludesQuery = read.includesQuery === false && (data.query?.length ?? 0) > 0;
      const others = read.results.filter(item => item !== result && !queryOnly(read, item, data)).length;
      const more = others === 1 ? "Check 1 other key" : `Check ${others} other keys`;
      items.push({ action: "parameters", view: { kind: "read", from: view, read },
        label, description: join(role(read), read.hook && read.owner),
        detail: short(join(result ? origin(read, result, data) : read.reason,
          read.hook && result && !used && "Use not established",
          excludesQuery && "Query excluded", others > 0 && more, sourceName(ctx, read.method ?? read.source))) });
    }
    if (data.reason || !data.reads.length) {
      const why = data.reason ?? "No supported helper or hook input established. Other code may still use these values.";
      explain("Coverage", why, why);
    }
    if (data.chain.some(level => level.path.length)) {
      const supply = paths(data.chain);
      explain("Path values", supply, supply);
    }
    if (data.query?.length) {
      const fields = queryInputs(data);
      explain("Query inputs", fields.join(" · "), fields.join("\n") + "\nA read can exclude query parameters.");
    }
    levels(data.chain, data.reads);
  } else {
    const example = view.kind === "example" ? view.example : null;
    const source = example?.source ?? review.source;
    const row = view.kind === "example" ? view.example.row : view.from.row;
    const read = view.kind === "example" ? view.example.read : view.read;
    const key = view.kind === "example" ? view.from.reader.key : null;
    const data = row.parameters;
    const chain = localLevels(read, data);
    subject = join(!read.hook && "Fresh read", reader(read), role(read), routerProfile(row.activeProfile));
    placeholder = join(row.placement, read.hook ? "No hook execution assumed" : "A stored value can differ");
    back = { action: "parameters", view: view.from, label: example ? "Back to incoming examples" : "Back to parameter reads" };
    const displayed = read.results.filter(result => key == null || result.key === key);
    const excluded = displayed.filter(result => queryOnly(read, result, data));
    for (const result of displayed) {
      if (excluded.includes(result)) continue;
      const value = `${result.key} → ${resultText(read, result)}`;
      const detail = join(origin(read, result, data) || (result.values == null ? read.reason ?? "Insufficient evidence for this read"
        : "No supplied value for this read"), excludedQuery(read, result, data) && `Query ${result.key} excluded`);
      const lines = [
        join(read.owner, reader(read), role(read)), value, detail,
        read.includesQuery == null ? "Query handling unresolved" : read.includesQuery ? "Includes query" : "Excludes query",
        ...chain.flatMap(level => level.path.filter(field => field.key === result.key)
          .map(field => `${name(level)} · ${field.key}: ${literal(field.key, field.value)}`)),
        row.placement, sourceName(ctx, source),
        read.hook ? "Input to this hook if invoked. The navigation can stop or reuse a component."
          : "For a fresh call on this navigation. A stored value can differ.",
      ];
      explain(value, detail, lines.filter(Boolean).join("\n"), sourceName(ctx, source));
    }
    if (excluded.length) {
      const keys = excluded.map(item => item.key).join(", ");
      const reason = "These keys are in the query, which this input excludes. They aren't supplied by the path.";
      explain(`${keys} · excluded by this read`, "Present in the query, absent from this read", reason, sourceName(ctx, source));
    }
    if (!displayed.length) {
      const why = read.reason ?? data?.reason ?? "No value established for this key.";
      explain("Reading unresolved", why, why);
    }
    open(cursor(read.method, read.source), openRead(read));
    const kind = example?.kind ?? review.kind;
    open(cursor(example ? example.selection : review.selection, source),
      kind === "imperative" ? "Open incoming call" : kind === "guard" ? "Open guard return" : "Open incoming link");
    levels(chain, [read]);
  }
  if (back) {
    const primary = items.findIndex(item => item.action === "open" || (view.kind === "supply" && item.action === "explain"));
    items.splice(primary < 0 ? items.length : primary, 0, back);
  }
  items.push({ action: "recheck", label: "Recheck at cursor" });
  const limited = review.coverage !== "complete";
  return { title: short(join(project, limited && "Limited", unsaved && "Unsaved", subject)), placeholder: short(placeholder), items, back };
}

function plainLines(text: string) {
  return text.split("\n").map(plain).join("\n");
}
