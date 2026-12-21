import type {
  FrameworkMigrationReview,
  FrameworkReportParams,
  FrameworkReview,
  ReviewLocation,
  RouterMigrationParams,
} from "@aurelia-ls/language-server/protocol";
import type { QuickPickItem } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { advertised, differsFromPreview, importWarnings, needsReview, packageItem, packageSummary, uniqueEntries } from "./framework-packages.js";
import { candidate, isFullPreview, previews, previewRevision, routerProfile } from "./router-target.js";

interface Choice extends QuickPickItem {
  readonly compareTo: Exclude<FrameworkReportParams["compareTo"], undefined>;
  readonly routerTarget?: RouterMigrationParams["target"];
  readonly packages?: true;
  readonly chooseApp?: true;
}

export type FrameworkView = "all" | "uncertain" | "file" | "packages";
export interface ReviewItem extends QuickPickItem {
  readonly show?: FrameworkView | "navigation" | "recheck" | "targets";
  readonly explanation?: string;
  readonly source?: ReviewLocation | null;
  readonly placement?: ReviewLocation | null;
}

type Review = FrameworkReview | FrameworkMigrationReview;

function packageLink(review: Review) {
  const { packages } = review.active;
  return {
    label: "Inspect packages by importer",
    description: importWarnings(review.installed, packages) || `${packages.length} records`,
    detail: "Compare manifest versions with selected JavaScript entries. Type-only imports are separate.",
  };
}

function activeCoverage(review: FrameworkReview) {
  return review.coverage === "truncated" ? "Discovery truncated" : review.coverage === "open" ? "Open coverage" : "";
}

function inactivePreviews(review: Review) {
  return previews.filter(pin => uniqueEntries(review.installed, pin) && review.active.profile !== pin);
}

export function frameworkChoices(review: FrameworkReview, unsaved = false): Choice[] {
  const config = review.configuration;
  const inactive = inactivePreviews(review);
  const targets = review.targets.filter(target => isFullPreview(target.profile) || target.profile !== review.active.profile);
  // Keep both full comparisons (including self) ahead of the router-only pins.
  const rank = ({ profile }: typeof targets[number]) => isFullPreview(profile) ? previews.indexOf(profile) : previews.length;
  targets.sort((a, b) => rank(a) - rank(b));
  return [
    {
      label: "Inspect active interpretation",
      description: [...inactive.map(pin => `${routerProfile(pin)} rules not active`), config?.diagnosticCount && `Check configuration: ${config.applicationState}`,
        activeCoverage(review), unsaved && "unsaved files", review.active.label].filter(Boolean).join(" · "),
      detail: packageSummary(review.installed, review.active.packages), compareTo: null,
    },
    { ...packageLink(review), compareTo: null, packages: true },
    { label: "Choose App…", description: "Switch to another app in this workspace", compareTo: null, chooseApp: true },
    ...targets.map(target => ({
      label: `Compare with ${target.label}`, compareTo: target.profile,
      ...(isFullPreview(target.profile) ? { detail: review.active.profile === target.profile
        ? "Same interpretation · compare current source, not installed build identity"
        : "Unreleased · full framework and router sites · no install or profile change" } : {}),
      ...(target.routerOnly ? { routerTarget: target.profile, detail: "Router sites, placements and rules · read-only" } : {}),
    })),
  ];
}

const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();
const editCaution = "Not verified for rename. Check which template compiler the app uses.";

function previewGuidance(review: Review): string[] {
  const relevant = previews.filter(pin => uniqueEntries(review.installed, pin)
    || review.active.profile === pin || review.proposed?.profile === pin);
  if (!relevant.length) return [];
  const [pin] = relevant;
  return [
    "Both unreleased builds advertise RC.2. Compare the JS files and verify what your development and production builds actually load.",
    pin && relevant.length === 1
      ? `Only for the verified ${routerProfile(pin)} at ${previewRevision(pin)}, use "version": 2 and "frameworkProfile": "${pin}" in aurelia.project.json.`
      : "These builds have different rules. Do not select a profile from a shared file or a mix of builds.",
    "Remove the profile for published packages. A comparison does not change settings or install packages.",
  ];
}

// Some router observations already name the exact proposal. Keep that
// qualifier once; an installed package's more specific version still matters.
function reading(label: string, value: string | null): string {
  const prefix = label + ": ";
  return value?.startsWith(prefix) ? value : prefix + (value ?? "No observation");
}

function counts({ changed, unknown, unchanged, gap }: FrameworkMigrationReview["counts"]) {
  const sites = changed + unknown + unchanged;
  const label = sites ? `${changed} changed · ${unknown} unresolved · ${unchanged} unchanged` : "No authored sites observed";
  return `${label} · ${gap} rule gap${gap === 1 ? "" : "s"}`;
}

export function frameworkReviewItems(
  vscode: VscodeApi, review: Review, unsaved: boolean, origin: string, fromNavigation?: "router" | "context",
) {
  const { active, proposed, configuration } = review;
  const items: ReviewItem[] = [];
  const uncertain: ReviewItem[] = [];
  const file: ReviewItem[] = [];
  const packages: ReviewItem[] = [];
  const separator = (label: string): ReviewItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
  const group = (label: string) => items.push(separator(label));
  const locate = (source: ReviewLocation | null) => {
    if (!source) return "Source unavailable";
    const file = vscode.workspace.asRelativePath(vscode.Uri.parse(source.uri, true), true);
    const start = source.range?.start;
    return start == null ? file : `${file}:${start.line + 1}:${start.character + 1}`;
  };
  const identity = (selection: FrameworkMigrationReview["proposed"]) =>
    [selection.label, selection.revision, selection.summary].filter(Boolean).join("\n");
  const draft = unsaved ? "App has unsaved files" : undefined;
  const guidance = previewGuidance(review);
  const basis = inactivePreviews(review).map(pin =>
    `The ${routerProfile(pin)} rules are not active. Some selected files match that unreleased build, not the advertised release. Check your build before switching.`);
  const routerOnly = review.status === "assessment" && review.scope === "router-only";
  const isHere = (source: ReviewLocation | null) => !!source && sameDocumentUri(vscode, origin, source.uri);
  const fileLink: ReviewItem = {
    label: "Show active file only", description: vscode.workspace.asRelativePath(vscode.Uri.parse(origin, true), true),
    show: "file",
  };
  if (review.status === "assessment") {
    const coverage = review.coverage === "open" ? "Open coverage" : "Complete for reported evidence only";
    items.push({
      label: counts(review.counts),
      description: [coverage, draft].filter(Boolean).join(" · "),
      detail: routerOnly ? "Router rules only · may overlap navigation sites · do not add these counts"
        : `${packageSummary(review.installed, active.packages)} · Counted per rule and site`,
      explanation: [
        ...basis,
        review.summary, ...(routerOnly ? [] : [review.installed.summary, ...guidance]), ...review.limitations,
        ...review.areas.map(row => `${row.area}: ${counts(row.counts)}`),
        ...(routerOnly ? [] : [`Active: ${identity(active)}`, `Comparison only: ${identity(review.proposed)}`]),
      ].join("\n\n"),
    });
    if (routerOnly || fromNavigation) {
      items.push({ label: "Back to navigation sites", show: "navigation" });
    } else if (isFullPreview(review.proposed.profile)) {
      items.push({
        label: "Review Router Sites", description: `${routerProfile(review.proposed.profile)} · read-only`, show: "navigation",
        detail: active.profile === review.proposed.profile ? "Same rules on both sides. Inspect placements; no migration edits."
          : review.proposed.profile === candidate ? "For supported edits, run Review Router Migration to 2.0."
          : "For supported edits, run Review Router Migration to 2.0 and choose the earlier 2.0 preview under Choose App or Target…",
      });
    }
    const { unknown, gap, changed, unchanged } = review.counts;
    if ((unknown || gap) && (changed || unchanged)) {
      const description = `${unknown} unresolved · ${gap} rule gap${gap === 1 ? "" : "s"}`;
      const focus = [unknown && "unresolved sites", gap && "rule gaps"].filter(Boolean).join(" and ");
      items.push({ label: `Review ${focus}`, description, show: "uncertain" });
      uncertain.push({ label: "Back to all results", description, show: "all" });
    }
  } else {
    items.push({
      label: "Active interpretation", description: [activeCoverage(review), draft].filter(Boolean).join(" · "),
      detail: packageSummary(review.installed, active.packages),
      explanation: [
        ...basis, `Active: ${identity(active)}`, review.installed.summary, ...guidance,
        ...(review.coverage === "truncated" ? ["Source discovery was truncated. Some files may be missing."] : []),
        "Only the listed behaviors were reviewed. Missing or unknown evidence is not a compatibility check.",
      ].join("\n\n"),
    });
  }
  if (!routerOnly) {
    const { label, description } = packageLink(review);
    items.push(fileLink, { label, description, show: "packages" });
    if (!fromNavigation) {
      items.push({ label: "Recheck", description: "Refresh after an edit or package change", show: "recheck" });
      items.push({ label: "Choose comparison", description: "Return to active and target versions", show: "targets" });
    }
  }
  if (!routerOnly && configuration != null) {
    const { source, applicationState, diagnosticCount } = configuration;
    items.push({
      label: `aurelia.project.json · ${applicationState}`, description: locate(source), source,
      detail: diagnosticCount ? `${diagnosticCount} configuration diagnostic(s) — check Problems` : active.label,
      explanation: `Active: ${identity(active)}\n\nProject configuration: ${applicationState}. ${diagnosticCount} diagnostic(s). Check Problems for details.`,
    });
  }
  if (review.status === "assessment") {
    // Keep every authored control searchable before the unlocated rule gaps.
    const groups: Record<FrameworkMigrationReview["rows"][number]["status"], ReviewItem[]> = {
      changed: [separator("Changes at authored sites")],
      unknown: [separator("Needs review at authored sites")],
      unchanged: [separator("Matching rule observations")],
      gap: [separator("Rule gaps · no observed site")],
    };
    for (const { status, area, title, rule, source, placement, excerpt, before, after, why, review: followUp, unverifiedTarget, impact } of review.rows) {
      const where = status === "gap" ? "No observed site" : locate(source);
      // Show both readings together or neither. Clipping off just the new
      // spelling hides the change, and an unresolved site is not a delta.
      const pair = status === "changed" && before && after ? singleLine(`${before} → ${after}`) : "";
      const lead = impact ?? (pair && pair.length <= 56 ? pair : excerpt ? title : null);
      const state = { changed: "Changed", unknown: "Unresolved", unchanged: "Unchanged", gap: "Rule gap" }[status];
      groups[status].push({
        label: singleLine(excerpt || title),
        description: [state, unverifiedTarget && "not verified for rename", placement?.label, where, area, rule].filter(Boolean).join(" · "),
        source, placement: placement?.source ?? null,
        detail: singleLine(lead ? `${lead} · ${why}` : why),
        explanation: [
          `${state}: ${title} · ${rule} · ${where}`,
          ...(impact ? [`Active → comparison: ${impact}`] : []),
          ...(unverifiedTarget ? [editCaution] : []),
          ...(placement ? [`Placement: ${placement.label} · ${locate(placement.source)}`] : []),
          `Active · ${reading(active.label, before)}`,
          `Comparison · ${reading(review.proposed.label, after)}`,
          "", why, followUp,
        ].join("\n"),
      });
    }
    for (const [status, rows] of Object.entries(groups)) {
      if (rows.length === 1) continue;
      const include = status === "unknown" || status === "gap";
      const here = rows.filter(row => isHere(row.source ?? null));
      if (here.length) file.push(rows[0]!, ...here);
      for (const row of rows) {
        items.push(row);
        if (include) uncertain.push(row);
      }
    }
  } else {
    for (const state of ["unknown", "known"] as const) {
      const rows = review.active.observations.filter(row => row.state === state);
      if (!rows.length) continue;
      group(`Active · ${state === "known" ? "Observed behavior" : "Needs review"}`);
      const local: ReviewItem[] = [];
      for (const { source, placement, excerpt, rule, message, unverifiedTarget } of rows) {
        const item = {
          label: singleLine(excerpt || rule),
          description: [unverifiedTarget && "not verified for rename", placement?.label, locate(source)].filter(Boolean).join(" · "),
          source, placement: placement?.source ?? null, detail: singleLine(message),
          explanation: [
            `Active: ${active.label}\n${rule} · ${locate(source)}`,
            ...(unverifiedTarget ? [editCaution] : []),
            ...(placement ? [`Placement: ${placement.label} · ${locate(placement.source)}`] : []),
            message,
          ].join("\n\n"),
        };
        items.push(item);
        if (isHere(source)) local.push(item);
      }
      if (local.length) file.push(separator(state === "known" ? "Observed behavior" : "Needs review"), ...local);
    }
  }
  // The installed framework records and full rule catalogs include other
  // areas. They remain available through Inspect active interpretation.
  if (routerOnly) return { all: items, uncertain, file, packages };
  const here = file.filter(row => row.source).length;
  file.unshift({
    label: "Back to whole app", description: fileLink.description,
    detail: here ? `${here} observation${here === 1 ? "" : "s"} in this file · App coverage and gaps are separate`
      : "No rule sites located in this file. This does not establish compatibility.",
    show: "all",
  });
  const sides = proposed == null ? [active] : [active, proposed];
  for (const side of sides) {
    if (!side.rules.length) continue;
    group(`${side === active ? "Active" : "Comparison"} · Rules`);
    for (const { id, explanation, state, unverifiedTarget } of side.rules) {
      items.push({
        label: id, description: unverifiedTarget ? `${state} · not verified for rename` : state, detail: singleLine(explanation),
        explanation: [side.label, `${id}: ${state}`, unverifiedTarget && "Check the compiler entry before renaming a dependent binding.", explanation]
          .filter(Boolean).join("\n\n"),
      });
    }
  }
  const fromContext = fromNavigation === "context";
  packages.push({
    label: fromContext ? "Back to Routing Context" : "Back to whole app", description: advertised(review.installed),
    detail: active.packages.length ? importWarnings(review.installed, active.packages) || "Entries are not proof of runtime execution."
      : "No importer records available. Check which app is active.",
    show: fromContext ? "navigation" : "all",
  });
  const edges = active.packages.map(edge => ({ edge, item: packageItem(edge, active.label, fromContext) }));
  // A published RC.2 declaration can agree with the manifest yet differ
  // from the chosen preview. Put that independent comparison first.
  edges.sort((a, b) => Number(differsFromPreview(b.edge)) - Number(differsFromPreview(a.edge)));
  const router = ({ edge }: typeof edges[number]) => edge.name === "@aurelia/router" && edge.kind !== "type";
  const other = fromContext ? edges.filter(row => !router(row)) : edges;
  for (const [label, rows] of [
    ["Router imports", fromContext ? edges.filter(router) : []],
    ["Check these imports", other.filter(({ edge }) => needsReview(edge))],
    ["Matched entries", other.filter(({ edge }) => !needsReview(edge) && edge.kind !== "type")],
    ["Type-only imports", other.filter(({ edge }) => edge.kind === "type" && !needsReview(edge))],
  ] as const) {
    if (rows.length) packages.push(separator(label), ...rows.map(({ item }) => item));
  }
  if (edges.length) group("Packages · by importer");
  for (const { item } of edges) items.push(item);
  return { all: items, uncertain, file, packages };
}
