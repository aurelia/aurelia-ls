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
    info.multipleCopies.length && "Multiple copies",
    info.unresolved && `${info.unresolved} unresolved`,
    info.linked && "Linked",
    info.unverified && `${info.unverified} unverified imports`,
  ].filter(Boolean).join(" · ");
}

export function packageSummary(info: Installation): string {
  return [advertised(info), importWarnings(info)].filter(Boolean).join(" · ");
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
  const qualifiers = [
    edge.previewRequest && "PR request", edge.status !== "resolved" && edge.status,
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
    detail: `${basis} · ${edge.importer}`,
    explanation: lines.filter(Boolean).join("\n\n"),
  };
}

export function needsReview(edge: Edge): boolean {
  return edge.kind !== "type" && (edge.status !== "resolved" || !!edge.previewRequest || edge.linked
    || edge.build?.state !== "matched");
}
