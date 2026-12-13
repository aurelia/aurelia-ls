import { realpathSync } from "node:fs";
import path from "node:path";
import {
  AURELIA_PROJECT_CONFIGURATION_FILE_NAME,
  SEMANTIC_FRAMEWORK_TARGETS,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkProfile,
  type SemanticFrameworkReport,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import { URI } from "vscode-uri";
import type { ServerContext } from "../context.js";
import type { FrameworkInterpretation, FrameworkReportParams, FrameworkReportResponse } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";
import { stableDigest } from "../utils/stable-digest.js";
import { reviewLocations } from "./review-locations.js";

const targets = (["installed", ...SEMANTIC_FRAMEWORK_TARGETS] as const)
  .map(profile => ({ profile, label: semanticFrameworkProfileLabel(profile) }));

/** Project, installed imports, both interpretations and all editor locations share one managed read. */
export async function handleFrameworkReport(
  ctx: ServerContext,
  params: FrameworkReportParams,
  operation: SemanticRuntimeLspOperation,
): Promise<FrameworkReportResponse> {
  if (typeof params?.uri !== "string" || !params.uri || !Number.isSafeInteger(params.documentVersion)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Framework review needs an open document URI and version.");
  }
  const compareTo: SemanticFrameworkProfile | null = params.compareTo ?? null;
  if (compareTo != null && !targets.some(row => row.profile === compareTo)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose a supported Aurelia framework comparison target.");
  }
  const parsed = URI.parse(params.uri);
  if (parsed.query || parsed.fragment || !ctx.ownsDocument(params.uri)) return { status: "unowned" };
  const document = operation.documents.openDocument(params.uri);
  if (document == null || document.version !== params.documentVersion) return { status: "stale" };
  const { documentUris } = ctx;
  const fromConfig = documentUris.hasHostFileName(params.uri, AURELIA_PROJECT_CONFIGURATION_FILE_NAME);
  const owners = fromConfig
    ? (await operation.nativeProjectConfigurations([params.uri])).value.rows
    : (await operation.authoredSourceOwnership(params.uri)).value.owners;
  if (owners.length !== 1) return { status: owners.length === 0 ? "unowned" : "ambiguous" };
  const { projectKey, projectRootDir } = owners[0]!;
  const projectRootUri = documentUris.uriForHostPath(projectRootDir);
  const projectPath = physicalPath(projectRootDir);
  const excluded = documentUris.excludedWorkspaceRoots.map(physicalPath);
  const inProject = (filePath: string) => {
    if (!isHostPathAtOrUnder(filePath, projectRootDir) || projectPath == null) return false;
    const uri = documentUris.uriForHostPath(filePath);
    if (!ctx.ownsDocument(uri)) return false;
    // A synchronized new file can legitimately precede its first save.
    const resolved = physicalPath(filePath) ?? (operation.documents.openDocument(uri) == null
      ? null : physicalPath(path.dirname(filePath)));
    return resolved != null && isHostPathAtOrUnder(resolved, projectPath)
      && !excluded.some(root => root != null && isHostPathAtOrUnder(resolved, root));
  };
  const origin = documentUris.authoredHostPath(params.uri);
  if (origin == null || !inProject(origin)) return { status: "unowned" };
  const answer = operation.frameworkReport(projectKey, compareTo);
  const report = answer.value;
  if (String(answer.result) !== "answered" || report.projectKey !== projectKey
    || !documentUris.sameDocument(report.projectRoot, projectRootUri)
    || (report.proposed?.profile ?? null) !== compareTo) {
    return { status: "unavailable" };
  }

  const location = reviewLocations(ctx, operation);
  const configUri = documentUris.uriForHostPath(path.join(projectRootDir, AURELIA_PROJECT_CONFIGURATION_FILE_NAME));
  const config = (await operation.nativeProjectConfigurations([configUri])).value.rows.find(row =>
    row.projectKey === projectKey && documentUris.sameDocument(row.filePath, configUri));
  const configuration = config == null ? null : {
    source: inProject(config.filePath) ? location(null, config.filePath) : null,
    applicationState: config.applicationState, diagnosticCount: config.diagnosticCount,
  };

  // A workspace can contain nested or overlapping apps. A readable location alone isn't evidence of ownership.
  const destinations = new Set<string>();
  const paths = new Set([
    ...report.active.observations, ...(report.proposed?.observations ?? []), ...report.changes,
  ].map(row => row.filePath));
  for (const filePath of paths) {
    if (!inProject(filePath)) continue;
    const { owners } = (await operation.authoredSourceOwnership(documentUris.uriForHostPath(filePath))).value;
    if (owners.length === 1 && owners[0]!.projectKey === projectKey) destinations.add(filePath);
  }
  function site<T extends { filePath: string; start: number; end: number }>(row: T) {
    const { filePath, start, end, ...details } = row;
    const source = destinations.has(filePath) ? location(row) : null;
    const text = source == null ? null : operation.documents.lookupDocumentSnapshot(source.uri)?.text;
    const excerpt = text == null ? null : text.slice(start, Math.min(end, start + 96)) + (end - start > 96 ? "…" : "");
    return { ...details, source, excerpt };
  }
  const interpretation = (selection: SemanticFrameworkReport["active"]): FrameworkInterpretation => ({
    profile: selection.profile, label: selection.label, revision: selection.revision,
    rules: selection.rules, summary: selection.summary, observations: selection.observations.map(site),
  });
  const active = { ...interpretation(report.active), packages: report.active.packages };
  const basis = { projectKey, projectRootUri, documentVersion: document.version, configuration, active };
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

/** Navigation guard only. Source text and version evidence always come from the captured operation. */
function physicalPath(filePath: string): string | null {
  try {
    return realpathSync.native(filePath);
  } catch {
    return null;
  }
}
