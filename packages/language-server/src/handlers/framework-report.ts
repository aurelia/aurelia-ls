import {
  SEMANTIC_FRAMEWORK_TARGETS,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkProfile,
  type SemanticFrameworkReport,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import type { FrameworkInterpretation, FrameworkReportParams, FrameworkReportResponse } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { stableDigest } from "../utils/stable-digest.js";
import { selectReviewProject } from "./review-project.js";

const targets = (["installed", ...SEMANTIC_FRAMEWORK_TARGETS] as const)
  .map(profile => ({ profile, label: semanticFrameworkProfileLabel(profile) }));

/** Project, installed imports, both interpretations and all editor locations share one managed read. */
export async function handleFrameworkReport(
  ctx: ServerContext,
  params: FrameworkReportParams,
  operation: SemanticRuntimeLspOperation,
): Promise<FrameworkReportResponse> {
  const compareTo: SemanticFrameworkProfile | null = params?.compareTo ?? null;
  if (compareTo != null && !targets.some(row => row.profile === compareTo)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose a supported Aurelia framework comparison target.");
  }
  const selection = await selectReviewProject(ctx, params, operation);
  if (selection.status !== "ready") return selection;
  const { projectKey, projectRootUri } = selection.project;
  const answer = operation.frameworkReport(projectKey, compareTo);
  const report = answer.value;
  if (String(answer.result) !== "answered" || report.projectKey !== projectKey
    || !ctx.documentUris.sameDocument(report.projectRoot, projectRootUri)
    || (report.proposed?.profile ?? null) !== compareTo) {
    return { status: "unavailable" };
  }

  const location = await selection.locations([
    ...report.active.observations, ...(report.proposed?.observations ?? []), ...report.changes,
  ].map(row => row.filePath));
  function site<T extends { filePath: string; start: number; end: number }>(row: T) {
    const { filePath, start, end, ...details } = row;
    const source = location(row);
    const text = source == null ? null : operation.documents.lookupDocumentSnapshot(source.uri)?.text;
    const excerpt = text == null ? null : text.slice(start, Math.min(end, start + 96)) + (end - start > 96 ? "…" : "");
    return { ...details, source, excerpt };
  }
  const interpretation = (selection: SemanticFrameworkReport["active"]): FrameworkInterpretation => ({
    profile: selection.profile, label: selection.label, revision: selection.revision,
    rules: selection.rules, summary: selection.summary, observations: selection.observations.map(site),
  });
  const active = { ...interpretation(report.active), packages: report.active.packages };
  const basis = { ...selection.project, active };
  const review = {
    ...basis, targets, activeKey: stableDigest(basis),
    proposed: report.proposed == null ? null : interpretation(report.proposed),
    changes: report.changes.map(site), unchanged: report.unchanged.map(site), summary: report.summary,
  };
  return {
    status: "review", ...review,
    evidenceKey: stableDigest({ review, revision: answer.analysisBasis?.revision }),
  };
}
