import { realpathSync } from "node:fs";
import path from "node:path";
import { AURELIA_PROJECT_CONFIGURATION_FILE_NAME } from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import { URI } from "vscode-uri";
import type { ServerContext } from "../context.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";
import { reviewLocations, type ReviewSpan } from "./review-locations.js";
import { matchesRequestedVersion } from "./request-guard.js";

/** A workspace may itself be a link. Project roots, discovery anchors and
 * shared modules must resolve directly under that workspace's physical root. */
export function reviewWorkspace(documentUris: ServerContext["documentUris"]) {
  const workspace = documentUris.workspaceRoot;
  const physicalWorkspace = workspace && physicalPath(workspace);
  const excluded = documentUris.excludedWorkspaceRoots.map(physicalPath);
  const isExcluded = (resolved: string) => excluded.some(root => root && isHostPathAtOrUnder(resolved, root));
  function directPath(file: string): string | null {
    if (!workspace || !physicalWorkspace || !documentUris.ownsDocument(file)) return null;
    const resolved = physicalPath(file);
    const expected = path.join(physicalWorkspace, path.relative(workspace, file));
    return resolved && !isExcluded(resolved) && documentUris.sameDocument(resolved, expected) ? resolved : null;
  }
  return { physicalWorkspace, directPath, isExcluded };
}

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
  if (document == null || !matchesRequestedVersion(ctx, params, document)) return { status: "stale" } as const;
  const fromConfig = documentUris.hasHostFileName(params.uri, AURELIA_PROJECT_CONFIGURATION_FILE_NAME);
  const owners = fromConfig
    ? (await operation.nativeProjectConfigurations([params.uri])).value.rows
    : (await operation.authoredSourceOwnership(params.uri)).value.owners;
  if (owners.length !== 1) return { status: owners.length === 0 ? "unowned" : "ambiguous" } as const;
  const { projectKey, projectRootDir } = owners[0]!;
  const projectRootUri = documentUris.uriForHostPath(projectRootDir);
  const { directPath, isExcluded } = reviewWorkspace(documentUris);
  const projectPath = directPath(projectRootDir);
  if (!projectPath) return { status: "unowned" } as const;
  const contained = (filePath: string) => {
    if (!isHostPathAtOrUnder(filePath, projectRootDir)) return false;
    const uri = documentUris.uriForHostPath(filePath);
    if (!ctx.ownsDocument(uri)) return false;
    // A synchronized new file can legitimately precede its first save.
    const resolved = physicalPath(filePath) ?? (operation.documents.openDocument(uri) == null
      ? null : physicalPath(path.dirname(filePath)));
    return resolved != null && isHostPathAtOrUnder(resolved, projectPath) && !isExcluded(resolved);
  };
  if (!contained(origin)) return { status: "unowned" } as const;

  const location = reviewLocations(ctx, operation);
  const configUri = documentUris.uriForHostPath(path.join(projectRootDir, AURELIA_PROJECT_CONFIGURATION_FILE_NAME));
  const config = (await operation.nativeProjectConfigurations([configUri])).value.rows.find(row =>
    row.projectKey === projectKey && documentUris.sameDocument(row.filePath, configUri));
  const configuration = config == null ? null : {
    source: contained(config.filePath) ? location(null, config.filePath) : null,
    applicationState: config.applicationState, diagnosticCount: config.diagnosticCount,
  };

  // A workspace can contain nested or overlapping apps. A readable location alone isn't evidence of ownership.
  async function locations(paths: Iterable<string>, observedModules?: ReadonlySet<string>) {
    const destinations = new Set<string>();
    const shared = new Set<string>();
    for (const filePath of new Set(paths)) {
      const local = isHostPathAtOrUnder(filePath, projectRootDir);
      if (local) {
        if (!contained(filePath)) continue;
      } else {
        if (!observedModules?.has(filePath) || !directPath(filePath)
          || !ctx.ownsDocument(documentUris.uriForHostPath(filePath))) continue;
      }
      const { owners } = (await operation.authoredSourceOwnership(documentUris.uriForHostPath(filePath))).value;
      if (local && owners.length === 1 && owners[0]!.projectKey === projectKey) destinations.add(filePath);
      // Only a primary site reached through this app's semantic graph may authorize an external
      // workspace module. The enclosing workspace can own it; a sibling project cannot.
      if (!local && owners.every(owner => isHostPathAtOrUnder(projectRootDir, owner.projectRootDir))) shared.add(filePath);
    }
    return (span: ReviewSpan | null | undefined, primary?: ReviewSpan) => {
      if (!span) return null;
      if (destinations.has(span.filePath)) return location(span);
      // Another placement happening to share this page must never grant a secondary source.
      const dependency = primary?.filePath === span.filePath && shared.has(span.filePath) ? location(span) : null;
      return dependency && { ...dependency, workspaceDependency: true as const };
    };
  }

  return {
    status: "ready", origin, fromConfig, locations, projectRootDir,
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
