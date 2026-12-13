import { realpathSync } from "node:fs";
import path from "node:path";
import { AURELIA_PROJECT_CONFIGURATION_FILE_NAME } from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import { URI } from "vscode-uri";
import type { ServerContext } from "../context.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";
import { reviewLocations, type ReviewSpan } from "./review-locations.js";

/** Resolve the active file and every navigation destination inside the same managed read as the review. */
export async function selectReviewProject(
  ctx: ServerContext,
  params: { readonly uri: string; readonly documentVersion: number },
  operation: SemanticRuntimeLspOperation,
) {
  if (typeof params?.uri !== "string" || !params.uri || !Number.isSafeInteger(params.documentVersion)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Project review needs an open document URI and version.");
  }
  const parsed = URI.parse(params.uri);
  const { documentUris } = ctx;
  const origin = documentUris.authoredHostPath(params.uri);
  if (parsed.query || parsed.fragment || origin == null) return { status: "unowned" } as const;
  const document = operation.documents.openDocument(params.uri);
  if (document == null || document.version !== params.documentVersion) return { status: "stale" } as const;
  const owners = documentUris.hasHostFileName(params.uri, AURELIA_PROJECT_CONFIGURATION_FILE_NAME)
    ? (await operation.nativeProjectConfigurations([params.uri])).value.rows
    : (await operation.authoredSourceOwnership(params.uri)).value.owners;
  if (owners.length !== 1) return { status: owners.length === 0 ? "unowned" : "ambiguous" } as const;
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
  if (!inProject(origin)) return { status: "unowned" } as const;

  const location = reviewLocations(ctx, operation);
  const configUri = documentUris.uriForHostPath(path.join(projectRootDir, AURELIA_PROJECT_CONFIGURATION_FILE_NAME));
  const config = (await operation.nativeProjectConfigurations([configUri])).value.rows.find(row =>
    row.projectKey === projectKey && documentUris.sameDocument(row.filePath, configUri));
  const configuration = config == null ? null : {
    source: inProject(config.filePath) ? location(null, config.filePath) : null,
    applicationState: config.applicationState, diagnosticCount: config.diagnosticCount,
  };

  // A workspace can contain nested or overlapping apps. A readable location alone isn't evidence of ownership.
  async function locations(paths: Iterable<string>) {
    const destinations = new Set<string>();
    for (const filePath of new Set(paths)) {
      if (!inProject(filePath)) continue;
      const { owners } = (await operation.authoredSourceOwnership(documentUris.uriForHostPath(filePath))).value;
      if (owners.length === 1 && owners[0]!.projectKey === projectKey) destinations.add(filePath);
    }
    return (span: ReviewSpan | null | undefined) =>
      span != null && destinations.has(span.filePath) ? location(span) : null;
  }

  return {
    status: "ready", origin, locations,
    project: { projectKey, projectRootUri, documentVersion: document.version, configuration },
  } as const;
}

/** Navigation guard only. Source text and version evidence always come from the captured operation. */
function physicalPath(filePath: string): string | null {
  try {
    return realpathSync.native(filePath);
  } catch {
    return null;
  }
}
