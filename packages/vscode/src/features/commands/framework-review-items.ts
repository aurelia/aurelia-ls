import type {
  FrameworkInterpretation,
  FrameworkReportParams,
  FrameworkReview,
  ReviewLocation,
} from "@aurelia-ls/language-server/protocol";
import type { QuickPickItem } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";

interface Choice extends QuickPickItem {
  readonly compareTo: Exclude<FrameworkReportParams["compareTo"], undefined>;
}

export interface ReviewItem extends QuickPickItem {
  readonly explanation?: string;
  readonly source?: ReviewLocation | null;
}

function installation({ active }: FrameworkReview): string {
  const versions = [...new Set(active.packages.flatMap(pkg => pkg.version == null ? [] : [pkg.version]))];
  const uncertain = active.packages.filter(pkg => pkg.status !== "resolved").length;
  return [
    `Installed: ${versions.join(", ") || "no version established"}`,
    ...(uncertain ? [`${uncertain} import(s) need review`] : []),
  ].join(" · ");
}

export function frameworkChoices(review: FrameworkReview): Choice[] {
  return [
    { label: "Inspect active interpretation", description: review.active.label, detail: installation(review), compareTo: null },
    ...review.targets.filter(target => target.profile !== review.active.profile).map(target => ({
      label: `Compare with ${target.label}`, description: target.profile, compareTo: target.profile,
    })),
  ];
}

const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();

export function frameworkReviewItems(vscode: VscodeApi, review: FrameworkReview, unsaved: boolean): ReviewItem[] {
  const { active, proposed, configuration, changes } = review;
  const items: ReviewItem[] = [];
  const group = (label: string) => items.push({ label, kind: vscode.QuickPickItemKind.Separator });
  const locate = (source: ReviewLocation | null) => {
    if (!source) return "Source unavailable";
    const file = vscode.workspace.asRelativePath(vscode.Uri.parse(source.uri, true), true);
    const start = source.range?.start;
    return start == null ? file : `${file}:${start.line + 1}:${start.character + 1}`;
  };
  const identity = (selection: FrameworkInterpretation) =>
    [selection.label, selection.revision, selection.summary].filter(Boolean).join("\n");
  const scope = "Only the listed behaviors were reviewed. Missing or unknown evidence is not a compatibility check.";
  items.push({
    label: proposed == null ? "Active interpretation" : changes.length === 0
      ? "No confirmed site changes" : `${changes.length} site change${changes.length === 1 ? "" : "s"}`,
    description: unsaved ? "Includes unsaved editor text" : undefined,
    detail: installation(review),
    explanation: [
      `Active: ${identity(active)}`,
      proposed == null ? null : `Comparison only: ${identity(proposed)}`,
      review.summary, installation(review), scope,
    ].filter(Boolean).join("\n\n"),
  });
  if (configuration != null) {
    const { source, applicationState, diagnosticCount } = configuration;
    items.push({
      label: `aurelia.project.json · ${applicationState}`, description: locate(source), source,
      detail: diagnosticCount ? `${diagnosticCount} configuration diagnostic(s) — check Problems` : active.label,
      explanation: `Active: ${identity(active)}\n\nProject configuration: ${applicationState}. ${diagnosticCount} diagnostic(s). Check Problems for details.`,
    });
  }
  if (proposed != null && changes.length) {
    group("Changes at authored sites");
    for (const { source, excerpt, rule, before, after, message } of changes) {
      items.push({
        label: singleLine(excerpt || rule), description: locate(source), source,
        detail: singleLine(message),
        explanation: [
          `${rule} · ${locate(source)}`, `Active · ${active.label}\n${before ?? "No observation"}`,
          `Comparison · ${proposed.label}\n${after ?? "No observation"}`,
        ].join("\n\n"),
      });
    }
  }
  if (review.unchanged.length) group("Unchanged behavior");
  for (const { source, excerpt, rule, message } of review.unchanged) {
    items.push({
      label: singleLine(excerpt || rule), description: locate(source), source, detail: singleLine(message),
      explanation: `Unchanged · ${rule} · ${locate(source)}\n\n${message}`,
    });
  }
  const sides = proposed == null ? [active] : [active, proposed];
  // The runtime deliberately withholds a comparison if either side is open. In those groups, retain
  // the other side's known observations too; it may be the only source-backed evidence available.
  const openRules = new Set(sides.flatMap(side => [
    ...side.rules.filter(row => row.state === "unknown").map(row => row.id),
    ...side.observations.filter(row => row.state === "unknown").map(row => row.rule),
  ]));
  for (const state of ["unknown", "known"] as const) {
    for (const side of sides) {
      const rows = side.observations.filter(row => row.state === state
        && (proposed == null || openRules.has(row.rule)));
      if (!rows.length) continue;
      const role = side === active ? "Active" : "Comparison";
      group(`${role} · ${state === "known" ? "Observed behavior" : "Needs review"}`);
      for (const { source, excerpt, rule, message } of rows) {
        items.push({
          label: singleLine(excerpt || rule), description: locate(source), source, detail: singleLine(message),
          explanation: `${role}: ${side.label}\n${rule} · ${locate(source)}\n\n${message}`,
        });
      }
    }
  }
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
      description: [pkg.status, pkg.linked ? "linked" : null].filter(Boolean).join(" · "),
      detail: singleLine(pkg.importer),
      explanation: [
        `${pkg.specifier} (${pkg.kind}) from ${pkg.importer}`,
        `Requested: ${pkg.requested ?? "not specified"}`,
        `Installed: ${pkg.name ?? "unknown"} ${pkg.version ?? "unknown"} · ${pkg.status}`,
        pkg.manifest, `Active interpretation: ${active.label}`,
      ].filter(Boolean).join("\n\n"),
    });
  }
  return items;
}
