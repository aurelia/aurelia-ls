import type { SemanticBuildProfile } from "@aurelia-ls/semantic-runtime";
import { DiagnosticSeverity, ErrorCodes, ResponseError, type Diagnostic } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import { semanticSourceRangeForDocument } from "../mapping/source-locations.js";
import {
  aureliaWorkspaceEditContentRevision,
  type BuildProfileLocation,
  type BuildProfileParams,
  type BuildProfileResponse,
  type BuildProfileReview,
} from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import type { SourceDocument } from "../runtime/source-document.js";
import { stableDigest } from "../utils/stable-digest.js";

/** Project selection, both Vite defaults, and the source locations belong to one managed read. */
export async function handleBuildProfile(
  ctx: ServerContext,
  params: BuildProfileParams,
  operation: SemanticRuntimeLspOperation,
): Promise<BuildProfileResponse> {
  if (typeof params?.uri !== "string" || !params.uri || !Number.isSafeInteger(params.documentVersion)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Build review needs an open document URI and version.");
  }
  if (!ctx.ownsDocument(params.uri)) return { status: "unowned" };
  const document = operation.documents.openDocument(params.uri);
  if (document == null || document.version !== params.documentVersion) return { status: "stale" };
  const { owners } = (await operation.authoredSourceOwnership(params.uri)).value;
  if (owners.length !== 1) return { status: owners.length === 0 ? "unowned" : "ambiguous" };
  const { projectKey, projectRootDir } = owners[0]!;
  const profiles = readBuildProfiles(ctx, operation, projectKey);
  if (profiles == null) return { status: "unavailable" };
  const review = {
    projectKey, projectRootUri: ctx.documentUris.uriForHostPath(projectRootDir),
    documentVersion: document.version, profiles,
  };
  return { status: "review", ...review, evidenceKey: stableDigest(review) };
}

function readBuildProfiles(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  projectKey: string,
): readonly BuildProfileReview[] | null {
  const profiles: BuildProfileReview[] = [];
  const files = new Map<string, { document: SourceDocument; contentRevision: string }>();
  const location = (
    source: SemanticBuildProfile["source"],
    filePath = source?.filePath,
  ): BuildProfileLocation | null => {
    if (filePath == null) return null;
    const uri = ctx.documentUris.uriForHostPath(filePath);
    if (!ctx.ownsDocument(uri)) return null;
    let file = files.get(uri);
    if (file == null) {
      const document = operation.documents.lookupReadableDocument(uri);
      if (document == null) return null;
      const editorText = document.getText({
        start: { line: 0, character: 0 }, end: document.positionAt(document.snapshot.text.length),
      });
      file = { document, contentRevision: aureliaWorkspaceEditContentRevision(editorText) };
      files.set(uri, file);
    }
    const { document, contentRevision } = file;
    const range = source == null ? null : semanticSourceRangeForDocument({
      kind: "build-configuration", label: filePath, path: filePath, start: source.start, end: source.end,
    }, document);
    if (source != null && range == null) return null;
    return { uri, range, documentVersion: document.snapshot.version, contentRevision };
  };
  for (const command of ["build", "serve"] as const) {
    const answer = operation.buildProfile(projectKey, command);
    const profile = answer.value;
    if (`${answer.result}` !== "answered" || profile.projectKey !== projectKey || profile.command !== command) return null;
    profiles.push({
      command, status: profile.status, summary: profile.summary, options: profile.options,
      providerModule: profile.providerModule, providerImport: location(profile.providerImport),
      config: location(null, profile.configPath ?? undefined), source: location(profile.source),
      diagnostics: profile.diagnostics.map(({ code, message, severity, source }) =>
        ({ code, message, severity, source: location(source) })),
    });
  }
  return profiles;
}

/** Only source-backed configuration issues enter Problems. One finding shared by both defaults stays one row. */
export function buildProfileDiagnostics(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  projectKey: string,
  uri: string,
): Diagnostic[] {
  const results = new Map<string, Diagnostic>();
  for (const profile of readBuildProfiles(ctx, operation, projectKey) ?? []) {
    for (const { source, code, message, severity } of profile.diagnostics) {
      if (source?.range == null || !ctx.documentUris.sameDocument(source.uri, uri)) continue;
      const key = JSON.stringify([code, source.range, message, severity]);
      results.set(key, {
        code, source: "aurelia", range: source.range,
        message: `${results.has(key) ? "Vite" : "Vite " + profile.command}: ${message}`,
        severity: severity === "error" ? DiagnosticSeverity.Error
          : severity === "warning" ? DiagnosticSeverity.Warning : DiagnosticSeverity.Information,
      });
    }
  }
  return [...results.values()];
}
