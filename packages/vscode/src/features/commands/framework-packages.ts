import type { FrameworkReview } from "@aurelia-ls/language-server/protocol";
import type { ReviewItem } from "./framework-review-items.js";

type Installation = FrameworkReview["installed"];
type Edge = FrameworkReview["active"]["packages"][number];

export function advertised({ versions }: Installation): string {
  if (!versions.length) return "No manifest version established";
  return (versions.length === 1 ? "Advertised: " : "Mixed manifests: ") + versions.join(", ");
}

export function importWarnings(info: Installation): string {
  return [
    info.conflicts && `${info.conflicts} JS conflict${info.conflicts === 1 ? "" : "s"}`,
    info.preview && "PR build requested",
    info.variantIssues && `${info.variantIssues} other entry file${info.variantIssues === 1 ? "" : "s"} to check`,
    info.multipleCopies.length && "Multiple copies",
    info.unresolved && `${info.unresolved} unresolved`,
    info.linked && "Linked",
    info.unverified && `${info.unverified} unverified import${info.unverified === 1 ? "" : "s"}`,
  ].filter(Boolean).join(" · ");
}

export function packageSummary(info: Installation, packages: readonly Edge[]): string {
  const issues = importWarnings(info);
  if (issues) return `${advertised(info)} · ${issues}`;
  const runtime = packages.filter(edge => edge.kind !== "type");
  if (!runtime.length || !runtime.every(edge => edge.build?.state === "matched")) return advertised(info);
  const shared = runtime.some(edge => (edge.build?.matches.length ?? 0) > 1);
  return `${advertised(info)} · Selected JS entries match${shared ? " · some shared across releases" : ""}`;
}

function implementation({ kind, build }: Edge): string {
  if (kind === "type") return "Types only · not a runtime import";
  switch (build?.state) {
    case "matched":
      return build.matches.length > 1 ? `JS shared by ${build.matches.join(", ")}` : "JS matches advertised release";
    case "conflict": return `JS conflicts with manifest · matches ${build.matches.join(", ")}`;
    case "unrecognized": return "JS not recognized";
    default: return "JS not verified";
  }
}

/** Show individual probes, including distinct conditional entries for one importer.
 * Neither a path supplied by a package nor its manifest is a navigation authority. */
export function packageItem(edge: Edge, active: string): ReviewItem {
  const request = edge.previewRequest ? "PR build (URL withheld)" : edge.requested ?? "Not specified or withheld";
  const declared = edge.version ?? "version unavailable";
  const label = edge.name ?? edge.specifier;
  const basis = implementation(edge);
  const variants = edge.build?.variantIssues;
  const parts = edge.importer.split(/[\\/]/u);
  const lastPackage = parts.lastIndexOf("node_modules");
  const from = lastPackage < 0 ? edge.importer : parts.slice(lastPackage + 1).join("/");
  const qualifiers = [
    edge.previewRequest && "PR request", variants?.length && "Check other entries", edge.status !== "resolved" && edge.status,
    edge.linked && "linked", edge.mode, edge.role, edge.kind,
  ].filter(Boolean).join(" · ");
  const lines = [
    `Manifest: ${edge.name ?? "name unavailable"} · ${declared} · ${edge.status}`,
    `Requested: ${request}`,
    basis,
    edge.build?.reason,
    edge.previewRequest && "Check which build is installed. A PR can advertise the version of a different release.",
    `${edge.specifier} (${qualifiers}) from ${edge.importer}`,
    edge.manifest && `Manifest file: ${edge.manifest}`,
    edge.resolvedFile && `Resolved file: ${edge.resolvedFile}`,
    edge.runtimeFile && `JavaScript candidate: ${edge.runtimeFile}`,
    `Active interpretation: ${active}`,
    "A match concerns this entry, not the whole package or the code your build runs.",
  ];
  return {
    label: `${label} · ${declared}`, description: qualifiers,
    detail: [basis, variants?.join(", "), `from ${from}`].filter(Boolean).join(" · "),
    explanation: lines.filter(Boolean).join("\n\n"),
  };
}

export function needsReview(edge: Edge): boolean {
  return edge.kind !== "type" && (edge.status !== "resolved" || !!edge.previewRequest || edge.linked || !!edge.build?.variantIssues?.length
    || edge.build?.state !== "matched");
}
