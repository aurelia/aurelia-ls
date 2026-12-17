import {
  SEMANTIC_FRAMEWORK_TARGETS,
  SemanticRuntimeAnswerCoverage,
  assessFrameworkMigration,
  frameworkInstallation,
  isRouterRedesignProfile,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkPlacement,
  type SemanticFrameworkProfile,
  type SemanticFrameworkReport,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import type { FrameworkInterpretation, FrameworkReportParams, FrameworkReportResponse } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { stableDigest } from "../utils/stable-digest.js";
import { selectReviewProject } from "./review-project.js";

const targets = (["installed", ...SEMANTIC_FRAMEWORK_TARGETS] as const).map(profile => {
  const label = semanticFrameworkProfileLabel(profile);
  return isRouterRedesignProfile(profile) ? { profile, label, routerOnly: true as const } : { profile, label };
});

function interpretation({ profile, label, revision, rules, summary }: SemanticFrameworkReport["active"]) {
  return { profile, label, revision, rules, summary };
}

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
  if (params?.presentation !== undefined && (params.presentation !== "migration" || compareTo == null)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose an explicit rule comparison target.");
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

  if (params.presentation === "migration" && (answer.page || !answer.analysisBasis?.revision)) {
    return { status: "unavailable" };
  }
  const assessment = params.presentation === "migration" ? assessFrameworkMigration(answer) : null;
  const paths = new Set<string>();
  const observe = (source: { filePath: string } | null, placement?: SemanticFrameworkPlacement) => {
    if (source) paths.add(source.filePath);
    if (placement) paths.add(placement.filePath);
  };
  for (const row of report.active.observations) observe(row, row.placement);
  if (assessment) {
    for (const row of assessment.rows) observe(row.source, row.placement);
  } else {
    for (const rows of [report.proposed?.observations, report.changes, report.unchanged]) {
      for (const row of rows ?? []) observe(row, row.placement);
    }
  }
  const location = await selection.locations(paths);
  function context(placement?: SemanticFrameworkPlacement) {
    if (!placement) return {};
    const { key, label } = placement;
    return { placement: { key, label, source: location(placement) } };
  }
  function at(span: { filePath: string; start: number; end: number } | null) {
    const source = location(span);
    if (!span || !source) return { source: null, excerpt: null };
    const { start, end } = span;
    const text = operation.documents.lookupDocumentSnapshot(source.uri)?.text;
    const excerpt = text == null ? null : text.slice(start, Math.min(end, start + 96)) + (end - start > 96 ? "…" : "");
    return { source, excerpt };
  }
  function site<T extends { filePath: string; start: number; end: number; placement?: SemanticFrameworkPlacement }>(row: T) {
    const { filePath, start, end, placement, ...details } = row;
    return { ...details, ...at({ filePath, start, end }), ...context(placement) };
  }
  const observations = (side: SemanticFrameworkReport["active"]): FrameworkInterpretation => ({
    ...interpretation(side), observations: side.observations.map(site),
  });
  const active = { ...observations(report.active), packages: report.active.packages };
  const installed = assessment?.installed ?? frameworkInstallation(report.active);
  const basis = { ...selection.project, active, installed };
  // Truncation belongs to discovery. Open rules, on the other hand, may
  // belong only to the proposal and must not invalidate an active receipt.
  const activeKey = stableDigest({ ...basis, truncated: answer.coverage === SemanticRuntimeAnswerCoverage.Truncated });
  if (assessment) {
    if (!report.proposed) return { status: "unavailable" };
    const { scope, coverage, counts, areas, summary, limitations } = assessment;
    const review = {
      ...selection.project, activeKey, scope, coverage, counts, areas, summary, limitations, installed,
      active: { ...interpretation(report.active), packages: active.packages },
      proposed: interpretation(report.proposed),
      rows: assessment.rows.map(({ source, placement, ...details }) => ({ ...details, ...at(source), ...context(placement) })),
    };
    return {
      status: "assessment", ...review,
      evidenceKey: stableDigest({ review, revision: assessment.analysisBasis.revision }),
    };
  }
  const review = {
    ...basis, coverage: answer.coverage, targets, activeKey,
    proposed: report.proposed == null ? null : observations(report.proposed),
    changes: report.changes.map(site), unchanged: report.unchanged.map(site), summary: report.summary,
  };
  return {
    status: "review", ...review,
    evidenceKey: stableDigest({ review, revision: answer.analysisBasis?.revision }),
  };
}
