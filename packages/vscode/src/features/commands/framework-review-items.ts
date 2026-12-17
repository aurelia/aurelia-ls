import type {
  FrameworkMigrationReview,
  FrameworkReportParams,
  FrameworkReview,
  ReviewLocation,
  RouterMigrationParams,
} from "@aurelia-ls/language-server/protocol";
import type { QuickPickItem } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";

interface Choice extends QuickPickItem {
  readonly compareTo: Exclude<FrameworkReportParams["compareTo"], undefined>;
  readonly routerTarget?: RouterMigrationParams["target"];
}

export interface ReviewItem extends QuickPickItem {
  readonly show?: "all" | "uncertain" | "navigation" | "recheck";
  readonly explanation?: string;
  readonly source?: ReviewLocation | null;
}

type Review = FrameworkReview | FrameworkMigrationReview;

function installation(review: Review): string {
  if (review.status === "review") {
    // Raw package observations include type-only and mismatched edges. Do
    // not present these as the installed baseline of a migration assessment.
    const { packages } = review.active;
    const versions = [...new Set(packages.flatMap(pkg => pkg.version == null ? [] : [pkg.version]))];
    const unresolved = packages.filter(pkg => pkg.status !== "resolved").length;
    return [
      `Importer records: ${versions.join(", ") || "no version established"}`,
      packages.some(pkg => pkg.linked) && "linked", unresolved && `${unresolved} import(s) need review`,
    ].filter(Boolean).join(" · ");
  }
  const { versions, unresolved, linked } = review.installed;
  return [
    `Installed: ${versions.join(", ") || "no version established"}`,
    ...(linked ? ["linked"] : []),
    ...(unresolved ? [`${unresolved} import(s) need review`] : []),
  ].join(" · ");
}

export function frameworkChoices(review: FrameworkReview): Choice[] {
  return [
    { label: "Inspect active interpretation", description: review.active.label, detail: installation(review), compareTo: null },
    ...review.targets.filter(target => target.profile !== review.active.profile).map(target => ({
      label: `Compare with ${target.label}`, description: target.profile, compareTo: target.profile,
      ...(target.routerOnly ? { routerTarget: target.profile, detail: "Router sites, placements and rules · read-only" } : {}),
    })),
  ];
}

const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();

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

export function frameworkReviewItems(vscode: VscodeApi, review: Review, unsaved: boolean) {
  const { active, proposed, configuration } = review;
  const items: ReviewItem[] = [];
  const uncertain: ReviewItem[] = [];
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
  const draft = unsaved ? "Includes unsaved editor text" : undefined;
  const routerOnly = review.status === "assessment" && review.scope === "router-only";
  if (review.status === "assessment") {
    const coverage = review.coverage === "open" ? "Open coverage" : "Complete for reported evidence only";
    items.push({
      label: counts(review.counts),
      description: [coverage, draft].filter(Boolean).join(" · "),
      detail: routerOnly ? "Router rules only · may overlap navigation sites · do not add these counts"
        : `Counted per rule and site · gaps are not sites · ${installation(review)}`,
      explanation: [
        review.summary, ...(routerOnly ? [] : [installation(review)]), ...review.limitations,
        ...review.areas.map(row => `${row.area}: ${counts(row.counts)}`),
        ...(routerOnly ? [] : [`Active: ${identity(active)}`, `Comparison only: ${identity(review.proposed)}`]),
      ].join("\n\n"),
    });
    if (routerOnly) items.push({ label: "Back to navigation sites", show: "navigation" });
    const { unknown, gap, changed, unchanged } = review.counts;
    if ((unknown || gap) && (changed || unchanged)) {
      const description = `${unknown} unresolved · ${gap} rule gap${gap === 1 ? "" : "s"}`;
      const focus = [unknown && "unresolved sites", gap && "rule gaps"].filter(Boolean).join(" and ");
      items.push({ label: `Review ${focus}`, description, show: "uncertain" });
      uncertain.push({ label: "Back to all results", description, show: "all" });
    }
  } else {
    items.push({
      label: "Active interpretation", description: draft, detail: installation(review),
      explanation: [
        `Active: ${identity(active)}`, installation(review),
        "Only the listed behaviors were reviewed. Missing or unknown evidence is not a compatibility check.",
      ].join("\n\n"),
    });
  }
  if (!routerOnly) items.push({ label: "Recheck", detail: "Refresh this review after an edit or package change.", show: "recheck" });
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
      unchanged: [separator("Unchanged behavior")],
      gap: [separator("Rule gaps · no observed site")],
    };
    for (const { status, area, title, rule, source, excerpt, before, after, why, review: followUp } of review.rows) {
      const where = status === "gap" ? "No observed site" : locate(source);
      // Show both readings together or neither. Clipping off just the new
      // spelling hides the change, and an unresolved site is not a delta.
      const pair = status === "changed" && before && after ? singleLine(`${before} → ${after}`) : "";
      const lead = pair && pair.length <= 56 ? pair : excerpt ? title : null;
      groups[status].push({
        label: singleLine(excerpt || title), description: `${where} · ${area} · ${rule}`, source,
        detail: singleLine(lead ? `${lead} · ${why}` : why),
        explanation: [
          `${title} · ${rule} · ${where}`,
          `Active · ${reading(active.label, before)}`,
          `Comparison · ${reading(review.proposed.label, after)}`,
          "", why, followUp,
        ].join("\n"),
      });
    }
    for (const [status, rows] of Object.entries(groups)) {
      if (rows.length === 1) continue;
      const include = status === "unknown" || status === "gap";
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
      for (const { source, excerpt, rule, message } of rows) {
        items.push({
          label: singleLine(excerpt || rule), description: locate(source), source, detail: singleLine(message),
          explanation: `Active: ${active.label}\n${rule} · ${locate(source)}\n\n${message}`,
        });
      }
    }
  }
  // The installed framework records and full rule catalogs include other
  // areas. They remain available through Inspect active interpretation.
  if (routerOnly) return { all: items, uncertain };
  const sides = proposed == null ? [active] : [active, proposed];
  for (const side of sides) {
    if (!side.rules.length) continue;
    group(`${side === active ? "Active" : "Comparison"} · Rules`);
    for (const { id, explanation, state } of side.rules) {
      items.push({
        label: id, description: state, detail: singleLine(explanation),
        explanation: `${side.label}\n${id}: ${state}\n\n${explanation}`,
      });
    }
  }
  if (active.packages.length) group("Installed · by importer");
  for (const pkg of active.packages) {
    items.push({
      label: `${pkg.name ?? pkg.specifier} · ${pkg.version ?? "version unavailable"}`,
      description: [pkg.kind, pkg.status, pkg.linked ? "linked" : null].filter(Boolean).join(" · "),
      detail: singleLine(pkg.importer),
      explanation: [
        `${pkg.specifier} (${pkg.kind}) from ${pkg.importer}`,
        `Requested: ${pkg.requested ?? "not specified"}`,
        `Installed: ${pkg.name ?? "unknown"} ${pkg.version ?? "unknown"} · ${pkg.status}`,
        pkg.manifest, `Active interpretation: ${active.label}`,
      ].filter(Boolean).join("\n\n"),
    });
  }
  return { all: items, uncertain };
}
