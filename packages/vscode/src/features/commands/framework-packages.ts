import type { FrameworkReview } from "@aurelia-ls/language-server/protocol";
import type { ReviewItem } from "./framework-review-items.js";
import { candidate, isFullPreview, previews, previewRevision, routerProfile, type Preview } from "./router-target.js";

type Installation = FrameworkReview["installed"];
type Edge = FrameworkReview["active"]["packages"][number];

function tsRedirect(edge: Edge): boolean {
  return "tsRemap" in edge && edge.tsRemap === true;
}

export function advertised({ versions }: Installation): string {
  if (!versions.length) return "No manifest version established";
  return (versions.length === 1 ? "Advertised: " : "Mixed manifests: ") + versions.join(", ");
}

export function uniqueEntries(info: Installation, pin: Preview): number {
  return (pin === candidate ? info.candidateEntries : info.freezeEntries) ?? 0;
}

export function importWarnings(info: Installation, packages: readonly Edge[]): string {
  return [
    ...previews.flatMap(pin => {
      const [first, ...rest] = (pin === candidate ? info.differentFromCandidate : info.differentFromFreeze) ?? [];
      const files = uniqueEntries(info, pin);
      return [
        first && `Differs from ${routerProfile(pin)}: ${first}${rest.length ? ` +${rest.length}` : ""}`,
        files && `${files} JS file${files === 1 ? "" : "s"} match${files === 1 ? "es" : ""} only the ${routerProfile(pin)}`,
      ];
    }),
    info.declarationIssues && `Check ${info.declarationIssues} type file${info.declarationIssues === 1 ? "" : "s"} vs release`,
    info.remapped?.length && "Vite may redirect imports",
    packages.some(tsRedirect) && "Check TypeScript redirects",
    packages.some(edge => edge.viteAliasRisk) && "Check possible Vite alias",
    "unresolvedTypes" in info && typeof info.unresolvedTypes === "number" && info.unresolvedTypes > 0
      && `${info.unresolvedTypes} unresolved type-only reference${info.unresolvedTypes === 1 ? "" : "s"}`,
    info.conflicts && (info.candidateEntries || info.freezeEntries
      ? `${info.conflicts} import${info.conflicts === 1 ? "" : "s"} differ${info.conflicts === 1 ? "s" : ""} from release`
      : `${info.conflicts} JS conflict${info.conflicts === 1 ? "" : "s"}`),
    info.preview && "PR build requested",
    info.variantIssues && `${info.variantIssues} other entry file${info.variantIssues === 1 ? "" : "s"} to check`,
    info.multipleCopies.length && `Multiple copies: ${info.multipleCopies.join(", ")}`,
    info.unresolved && `${info.unresolved} unresolved`,
    info.linked && "Linked",
    info.unverified && `${info.unverified} unverified import${info.unverified === 1 ? "" : "s"}`,
  ].filter(Boolean).join(" · ");
}

export function packageSummary(info: Installation, packages: readonly Edge[]): string {
  const issues = importWarnings(info, packages);
  if (issues) return `${advertised(info)} · ${issues}`;
  const runtime = packages.filter(edge => edge.kind !== "type");
  if (!runtime.length || !runtime.every(edge => edge.build?.state === "matched")) return advertised(info);
  return `${advertised(info)} · Selected JS entries match${info.sharedEntries ? " · shared across builds: " + info.sharedEntries : ""}`;
}

function implementation({ kind, build }: Edge): string {
  if (kind === "type") return "Types only · not a runtime import";
  switch (build?.state) {
    case "matched":
      return build.matches.length > 1 ? `Selected JS shared by ${build.matches.map(routerProfile).join(", ")}` : "Selected JS matches";
    case "conflict": return build.matches.length === 1 && isFullPreview(build.matches[0])
      ? `Selected JS matches only the ${routerProfile(build.matches[0])} · not the published release`
      : `JS conflicts with manifest · matches ${build.matches.map(routerProfile).join(", ")}`;
    case "unrecognized": return "JS not recognized";
    default: return "JS not verified";
  }
}

/** Show individual probes, including distinct conditional entries for one importer.
 * Neither a path supplied by a package nor its manifest is a navigation authority. */
export function packageItem(edge: Edge, active: string, leadWithImporter = false): ReviewItem {
  const request = edge.previewRequest ? "PR build (URL withheld)" : edge.requested ?? "Not specified or withheld";
  const declared = edge.version ?? "version unavailable";
  const label = edge.name ?? edge.specifier;
  const basis = implementation(edge);
  const matches = edge.build?.matches.filter(isFullPreview) ?? [];
  const variants = edge.build?.variantIssues;
  const different = previews.flatMap(pin => {
    const files = pin === candidate ? edge.candidateDifferences : edge.freezeDifferences;
    return files?.length ? [{ label: routerProfile(pin), files: files.join(", ") }] : [];
  });
  const declarations = edge.declarationIssues;
  const checkTypes = declarations?.length ? `Check types vs published release: ${declarations.join(", ")}` : undefined;
  const parts = edge.importer.split(/[\\/]/u);
  const lastPackage = parts.lastIndexOf("node_modules");
  const from = lastPackage >= 0 ? parts.slice(lastPackage + 1).join("/")
    : parts.length > 4 ? `…/${parts.slice(-3).join("/")}` : edge.importer;
  const command = (mode: NonNullable<Edge["viteRemap"]>) => mode === "both" ? "build and serve" : mode;
  const redirect = edge.viteRemap && `Vite resolution (${command(edge.viteRemap)})`;
  const ts = tsRedirect(edge);
  const possible = edge.viteAliasRisk && `Possible Vite alias (${command(edge.viteAliasRisk)})`;
  const qualifiers = [
    ...different.map(({ label }) => `Differs from ${label}`),
    redirect, possible, ts && "TypeScript redirect",
    checkTypes && "Declaration mismatch",
    edge.previewRequest && "PR request", variants?.length && "Check other entries", edge.status !== "resolved" && edge.status,
    edge.linked && "linked", edge.mode, edge.role, edge.kind,
  ].filter(Boolean).join(" · ");
  const lines = [
    leadWithImporter && `From ${from} · Active: ${active}`,
    ...different.map(({ label, files }) => `Missing or different from the ${label}: ${files}. Verify the files used by this app.`),
    redirect && `${redirect}: check aliases, deduplication and preserveSymlinks against the file Vite actually loads.`,
    ts && "TypeScript and bare JavaScript resolution disagree. Check your path mappings against the module your app loads.",
    possible && `${possible}: the analyzer cannot tell whether the pattern matches this import. Check which file Vite actually loads.`,
    `Manifest: ${edge.name ?? "name unavailable"} · ${declared} · ${edge.status}`,
    `Requested: ${request}`,
    checkTypes,
    checkTypes && "These declarations are missing or differ from the advertised release. This can be expected for an unreleased build. Check the types your project resolves separately from the JavaScript it runs.",
    basis,
    matches.length && `Unreleased: ${matches.map(pin => `${routerProfile(pin)} at ${previewRevision(pin)}`).join(", ")}. This file does not identify the entire installation.`,
    edge.build?.reason,
    edge.previewRequest && "Check which build is installed. A PR can advertise the version of a different release.",
    `${edge.specifier} (${qualifiers}) from ${edge.importer}`,
    edge.manifest && `Manifest file: ${edge.manifest}`,
    edge.resolvedFile && `Resolved file: ${edge.resolvedFile}`,
    edge.runtimeFile && `JavaScript candidate: ${edge.runtimeFile}`,
    !leadWithImporter && `Active interpretation: ${active}`,
    "A match concerns this entry, not the whole package or the code your build runs.",
  ];
  return {
    label: `${label} · ${declared}`, description: leadWithImporter ? `from ${from} · ${qualifiers}` : qualifiers,
    detail: [...different.map(({ label, files }) => `vs ${label}: ${files}`),
      (redirect || possible) && "Check Vite resolution", ts && "Check TypeScript paths",
      basis, variants?.length && `Check ${variants.join(", ")}`,
      checkTypes, !leadWithImporter && `from ${from}`]
      .filter(Boolean).join(" · "),
    explanation: lines.filter(Boolean).join("\n\n"),
  };
}

export function differsFromPreview(edge: Edge): boolean {
  return !!(edge.candidateDifferences?.length || edge.freezeDifferences?.length);
}

export function needsReview(edge: Edge): boolean {
  if (differsFromPreview(edge) || edge.declarationIssues?.length || edge.status !== "resolved" || tsRedirect(edge)) return true;
  return edge.kind !== "type" && (!!edge.previewRequest || !!edge.viteRemap || !!edge.viteAliasRisk || edge.linked || !!edge.build?.variantIssues?.length
    || edge.build?.state !== "matched");
}
