import { isDeepStrictEqual } from "node:util";
import type {
  NavigationContextReview, NavigationContextRow, NavigationLevel, ReviewLocation, RouterMigrationDestination,
} from "@aurelia-ls/language-server/protocol";
import type { QuickPickItem } from "vscode";
import type { ClientContext } from "../../core/context.js";
import { projectLabel, type ReviewChoices } from "./review-picker.js";
import { candidate, isFullPreview, previewRevision, routerProfile } from "./router-target.js";
import { comparableRelease } from "./inspected-site.js";
import { location } from "./router-migration-items.js";
import { brief, entryDestination, urlSample } from "./router-url-entries.js";
import { inspectParameters, type ParameterView } from "./routing-parameters.js";

export type ContextChoice = QuickPickItem & (
  | { action: "recheck" | "back" | "details" | "compare" | "packages" }
  | { action: "placement"; row: NavigationContextRow }
  | { action: "parameters"; view?: ParameterView }
  | { action: "explain"; explanation: string }
  | { action: "open"; source: ReviewLocation }
);

type Row = NavigationContextRow;
const level = (at: NavigationLevel | null) => at?.component ?? at?.label ?? "unresolved";
const chain = (row: Row) => row.chain.map(level).join(" › ") || row.placement || "Placement unresolved";
const profile = (row: Row) => row.activeProfile ? routerProfile(row.activeProfile) : "Router rules unknown";
const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");
const table = (at: NavigationLevel) => join(level(at), at.label !== level(at) && at.label);
const beside = (text?: string) => text && `(${text})`;

function context(row: Row) {
  const basis = row.explicitContext ? "explicit context"
    : row.receiver === "template" ? "template link" : row.receiver;
  return join(row.origin ? `From ${level(row.origin)}` : "Origin unresolved", basis, row.explicitContext && row.receiver);
}

function lookup(row: Row) {
  // A slash is not a root guarantee across releases. Likewise an ID operation
  // doesn't by itself prove a search through ancestors.
  if (row.prefix === "absolute") return row.start?.depth === 0 ? "Leading / · app root" : "Leading /";
  if (row.prefix === "parent" && row.parentSteps) {
    if (row.origin && row.parentSteps > row.origin.depth) return `${row.parentSteps} parent steps requested`;
    return row.parentSteps === 1 ? "one parent up" : row.parentSteps + " levels up";
  }
  if (row.mode === "id") return row.ancestor ? "ID found above the starting table" : "ID lookup";
  if (row.mode === "id-or-path") return "ID or path";
  if (row.context === "root") return "app root";
  return row.mode === "path" ? "local path" : row.mode ?? undefined;
}

function result(row: Row) {
  switch (row.status) {
    case "native": return "No router click";
    case "generated": return "Path generation only";
    case "unknown": return row.outcome?.destination
      ? `${reading(row, row.outcome.destination)} (conditional)` : "Destination unresolved";
    case "failure": return row.outcome?.disposition === "no-href" ? "No generated href"
      : join("Navigation fails", row.failureCode);
    case "planned": return row.outcome?.destination ? reading(row, row.outcome.destination) : "Destination unresolved";
  }
}

// Two registrations can share one component. Match mode and source spans alone
// are not proof that entering the URL selects a different destination.
function differs(left: RouterMigrationDestination, right: RouterMigrationDestination) {
  return left.component !== right.component || !isDeepStrictEqual(left.parameters, right.parameters)
    || (left.id != null && right.id != null && left.id !== right.id)
    || (left.viewport != null && right.viewport != null && left.viewport !== right.viewport);
}

function reading(row: Row, value: RouterMigrationDestination | null) {
  const name = entryDestination(value);
  if (!value || !row.outcome) return name;
  const { destination, copied, reload } = row.outcome;
  const also = [destination, copied, reload].filter(other => other?.component === value.component);
  return join(name,
    also.some(other => other?.id != null && value.id != null && other.id !== value.id) && "ID " + value.id,
    also.some(other => other?.viewport != null && value.viewport != null && other.viewport !== value.viewport)
      && "viewport " + value.viewport);
}

function notice(row: Row) {
  const { destination, copied, reload } = row.outcome ?? {};
  if (!destination) return;
  const copy = copied && differs(destination, copied);
  if (reload && differs(destination, reload)) return copy ? "Copy and reload differ" : "Reload differs";
  if (copy) return "Copied link differs";
}

function match(row: Row) {
  const destination = row.outcome?.destination;
  if (!destination) return null;
  const mode = destination.match === "id" ? "ID" : destination.match;
  return row.matched ? mode + " in " + level(row.matched) : "by " + mode;
}

function destination(value: RouterMigrationDestination | null) {
  if (!value) return "unresolved";
  return join(value.component, `by ${value.match}`, value.id != null && `ID ${JSON.stringify(value.id)}`,
    value.viewport != null && `viewport ${value.viewport}`,
    ...Object.entries(value.parameters).map(([key, text]) => `${key}=${JSON.stringify(text)}`));
}

function targetReading(row: Row) {
  const found = row.outcome?.destination;
  if (!found || row.status === "native") return result(row);
  const label = row.status === "planned" ? "Destination before guards"
    : row.status === "generated" ? "Route used to generate the path"
    : row.status === "failure" ? "Match before failure" : "Conditional match";
  return `${label}: ${destination(found)}`;
}

/** The chain, receiver origin, first lookup and matched table are independent. In
 * particular, the address does not tell us how many routing parents were crossed. */
export function contextDetails(review: NavigationContextReview, row: Row | undefined): string {
  const value = row?.outcome;
  return [
    join(review.projectKey, row && profile(row), isFullPreview(row?.activeProfile) && `${previewRevision(row.activeProfile)}, unreleased`,
      row?.installedVersion && `manifest ${row.installedVersion}`),
    review.kind === "template" ? review.text : join(review.operation, review.text),
    row && `In: ${chain(row)}`,
    row && join(row.placement, row.owner && `owner ${row.owner}`),
    row && context(row),
    row?.start && join(`Lookup starts at ${table(row.start)}`, lookup(row)),
    row?.matched && `Matched in ${table(row.matched)}`,
    row && targetReading(row),
    row?.reason ?? (row?.status === "native" ? value?.summary : null), review.reason,
    value?.href != null && `Rendered href: ${JSON.stringify(value.href)}`,
    value?.href != null && `Open copied link: ${destination(value.copied)}`,
    row?.status === "generated" && value?.address != null && `Generated path: ${JSON.stringify(value.address)}`,
    row?.status === "planned" && value?.address != null && `Written address: ${JSON.stringify(value.address)}`,
    row?.status === "planned" && value?.address != null && `Reload: ${destination(value.reload)}`,
    "Static reading only. A link does not prove navigation or activation.",
  ].filter(Boolean).map(line => brief(String(line), 2_000)).join("\n");
}

function placementChoices(ctx: ClientContext, review: NavigationContextReview, row: Row): ContextChoice[] {
  const value = row.outcome;
  const items: ContextChoice[] = [
    { action: "details", label: brief(`${brief(review.text, 35)} → ${result(row)}`, 105),
      description: beside(join(match(row), notice(row))), detail: brief(`In ${chain(row)}`, 135) },
  ];
  if (row.start) {
    items.push({ action: "details", label: `Lookup starts at ${level(row.start)}`, description: beside(lookup(row)),
      detail: brief(context(row), 135) });
  } else if (row.reason || value?.summary) {
    items.push({ action: "details", label: brief(row.reason ?? value!.summary, 140), detail: context(row) });
  }
  const parameters = inspectParameters(row);
  if (parameters) items.push(parameters);
  if (value?.href != null) {
    items.push({ action: "details", label: `Href  ${urlSample(value.href)}`,
      detail: `Copied link → ${reading(row, value.copied)}` });
  }
  if (value?.address != null && row.status === "planned") {
    items.push({ action: "details", label: `Written address  ${urlSample(value.address)}`,
      detail: `Reload → ${reading(row, value.reload)}` });
  } else if (value?.address != null && row.status === "generated") {
    items.push({ action: "details", label: `Generated path  ${urlSample(value.address)}` });
  }
  if (review.rows.length > 1) {
    // Keep the way back above the scroll fold, even with separate address and reload declarations.
    items.push({ action: "back", label: "Back to all placements", alwaysShow: true });
  }
  const sources = new Set<string>();
  const open = (source: ReviewLocation | null | undefined, label: string) => {
    if (!source) return;
    const key = JSON.stringify([source.uri, source.range]);
    if (sources.has(key)) return;
    sources.add(key);
    items.push({ action: "open", label: brief(label, 100), source, description: location(ctx.vscode, source) });
  };
  if (value?.destination) open(value.destination.declaration, `Open route declaration · ${value.destination.component}`);
  if (value?.copied) open(value.copied.declaration, `Open copied-link route · ${value.copied.component}`);
  if (value?.reload) open(value.reload.declaration, `Open reload route · ${value.reload.component}`);
  open(row.ownerSource, join("Open owner", row.owner));
  open(row.placementSource, join("Open placement", row.placement));
  if (row.start) open(row.start.source, `Open lookup mount · ${level(row.start)}`);
  if (row.matched) open(row.matched.source, `Open matching mount · ${level(row.matched)}`);
  open(row.registration, "Open router registration");
  return items;
}

export const recheckRouting: ContextChoice = { action: "recheck", label: "Recheck at cursor" };

export function contextChoices(
  ctx: ClientContext, review: NavigationContextReview, row: Row | undefined, unsaved: boolean,
): ReviewChoices<ContextChoice> {
  const multiple = review.rows.length > 1;
  const project = projectLabel(ctx, { rootUri: review.projectRootUri, projectKey: review.projectKey });
  const profiles = new Set(review.rows.map(profile));
  const active = row ? profile(row) : profiles.size === 1 ? profile(review.rows[0]!) : undefined;
  const interpretation = active && active !== "Router rules unknown"
    ? "Active " + active.replace(/^2\.0\.0-rc\./u, "RC.") : active;
  const title = join(brief(project, 28), interpretation, multiple && (
    row ? `Placement ${review.rows.indexOf(row) + 1} of ${review.rows.length}` : review.rows.length + " placements"),
    (review.coverage !== "complete" || row?.status === "unknown") && "Limited", unsaved && "Unsaved");
  const items: ContextChoice[] = [];
  if (row) {
    items.push(...placementChoices(ctx, review, row));
  } else if (multiple) {
    for (const candidate of review.rows) {
      const mount = candidate.placementSource ? location(ctx.vscode, candidate.placementSource) : null;
      items.push({
        action: "placement", row: candidate, label: brief(`${brief(chain(candidate), 45)} → ${result(candidate)}`, 100),
        description: beside(join(match(candidate), notice(candidate))),
        detail: brief(join(!active && profile(candidate), candidate.placement, mount, candidate.reason
          ?? ((candidate.receiver !== "template" || candidate.explicitContext) && context(candidate))), 150),
      });
    }
  }
  if (!review.rows.length) {
    items.push({ action: "details", label: "No routing context established",
      detail: review.reason ?? "Check the app's router registration and the active route." });
  }
  const release = comparableRelease(review);
  const firstJump = items.findIndex(item => item.action === "open");
  const actions: ContextChoice[] = [];
  if (release) {
    actions.push({
      action: "compare", label: "Review for Aurelia 2.0", description: multiple ? "All placements" : undefined,
      detail: release === "2.0.0-rc.2" ? `Unreleased candidate · ${previewRevision(candidate)} · no install. Review a change where supported.`
        : `Unreleased candidate · ${previewRevision(candidate)} · no install. Compare only; edits require RC.2.`,
    });
  }
  const versions = new Set((row ? [row] : review.rows).map(entry => entry.installedVersion));
  const [version] = versions;
  const manifest = versions.size > 1 ? "Multiple registration readings" : version ? `Router manifest: ${version}` : "Router version unknown";
  actions.push({ action: "packages", label: "Why these rules?", description: `${manifest} · Packages by importer` });
  items.splice(firstJump < 0 ? items.length : firstJump, 0, ...actions);
  if (review.configuration?.diagnosticCount && review.configuration.source) {
    items.push({ action: "open", source: review.configuration.source,
      label: "Check aurelia.project.json", description: `Configuration ${review.configuration.applicationState}` });
  }
  items.push({ ...recheckRouting, detail: location(ctx.vscode, review.source) });
  const placeholder = row?.reason ?? review.reason ?? (multiple && !row
    ? "Choose a placement · this is not the live route"
    : join(row?.status === "planned" && "Before guards", "Select a reading for details or open a source"));
  return { title, placeholder: brief(placeholder, 155), items, back: items.find(item => item.action === "back") };
}
