import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import {
  AURELIA_PROJECT_CONFIGURATION_FILE_NAME,
  inferSourceFileRole,
  SemanticProjectConfigurationApplicationState,
  SemanticRuntimeAnswerResult,
  SourceFileRole,
  type SemanticProjectCandidateSummary,
} from "@aurelia-ls/semantic-runtime";
import type { ServerContext } from "../context.js";
import type { RouterProject, RouterProjectsResponse } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";
import { stableDigest } from "../utils/stable-digest.js";
import { reviewLocations } from "./review-locations.js";

function physicalPath(file: string): string | null {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
}

/** Project discovery is a read of boot admissions, not a scan of files named "app" or "main".
 * The chosen document only starts a new review. It grants no access to another project's edits. */
export async function handleRouterProjects(
  ctx: ServerContext, operation: SemanticRuntimeLspOperation,
): Promise<RouterProjectsResponse> {
  const { documentUris } = ctx;
  const workspace = documentUris.workspaceRoot;
  if (!workspace) return { projects: [] };
  const summary = await operation.workspaceSummary();
  if (summary.result !== SemanticRuntimeAnswerResult.Answered) return { projects: [] };
  const { appCandidates, workspaceKey, nativeProjectConfigurationCount } = summary.value;
  const physicalWorkspace = physicalPath(workspace);
  const excluded = documentUris.excludedWorkspaceRoots.map(physicalPath);
  const locate = reviewLocations(ctx, operation);

  // The workspace itself can be opened through a junction. Interior links must not turn
  // a local-looking script into a sibling app's document, even if both have identical text.
  const direct = (file: string) => {
    if (!physicalWorkspace || !documentUris.ownsDocument(file)) return false;
    const resolved = physicalPath(file);
    return resolved != null && !excluded.some(root => root && isHostPathAtOrUnder(resolved, root))
      && documentUris.sameDocument(resolved, path.join(physicalWorkspace, path.relative(workspace, file)));
  };
  const eligible = (file: string) => {
    if (!direct(file)) return false;
    try {
      const info = statSync(file);
      return info.isFile() && info.nlink === 1;
    } catch {
      return false;
    }
  };

  async function anchorFor({ projectKey, rootDir }: SemanticProjectCandidateSummary) {
    const config = path.join(rootDir, AURELIA_PROJECT_CONFIGURATION_FILE_NAME);
    if (nativeProjectConfigurationCount > 0 && eligible(config)) {
      const answer = await operation.nativeProjectConfigurations([documentUris.uriForHostPath(config)]);
      const [row] = answer.value.rows;
      if (answer.result === SemanticRuntimeAnswerResult.Answered && answer.value.rows.length === 1
        && row?.projectKey === projectKey && row.applicationState === SemanticProjectConfigurationApplicationState.Applied
        && documentUris.sameDocument(row.projectRootDir, rootDir) && documentUris.sameDocument(row.filePath, config)) {
        const anchor = locate(null, config);
        if (anchor) return { anchor, role: "native-configuration" };
      }
    }

    const files = await operation.sourceFiles(projectKey);
    if (files.result !== SemanticRuntimeAnswerResult.Answered) return null;
    for (const row of files.value.rows) {
      const role = inferSourceFileRole(row.path);
      if (row.projectKey !== projectKey || row.role !== String(role)
        || (role !== SourceFileRole.AppSource && role !== SourceFileRole.Template)) continue;
      // SourceFiles returns admission paths relative to this project, not the workspace.
      const file = path.resolve(rootDir, row.path);
      if (!isHostPathAtOrUnder(file, rootDir) || !eligible(file)) continue;
      const ownership = await operation.authoredSourceOwnership(documentUris.uriForHostPath(file));
      const [owner] = ownership.value.owners;
      if (ownership.result !== SemanticRuntimeAnswerResult.Answered || ownership.value.owners.length !== 1
        || owner?.projectKey !== projectKey || owner.role !== role
        || !documentUris.sameDocument(owner.projectRootDir, rootDir)
        || !documentUris.sameDocument(ownership.value.sourceFilePath, file)) continue;
      const anchor = locate(null, file);
      if (anchor) return { anchor, role };
    }
    return null;
  }

  const keys = new Map<string, number>();
  const roots = new Map<string, number>();
  for (const { projectKey, rootDir } of appCandidates) {
    const root = documentUris.key(rootDir);
    keys.set(projectKey, (keys.get(projectKey) ?? 0) + 1);
    roots.set(root, (roots.get(root) ?? 0) + 1);
  }
  const projects: RouterProject[] = [];
  for (const project of appCandidates) {
    const { projectKey, rootDir } = project;
    if (!documentUris.ownsDocument(rootDir)) continue;
    const projectRootUri = documentUris.uriForHostPath(rootDir);
    const ambiguous = keys.get(projectKey) !== 1 || roots.get(documentUris.key(rootDir)) !== 1;
    const available = !ambiguous && direct(rootDir);
    const selected = available ? await anchorFor(project) : null;
    const reason = ambiguous ? "Several apps share a project identity. Open an unambiguous project folder."
      : !available ? "This project folder is missing, excluded or reached through a link."
      : !selected ? "No uniquely owned script, template or usable aurelia.project.json was found in this app."
      : null;
    // Recomputed on selection; never use the request epoch or another project's edits as this anchor's identity.
    const scopeKey = stableDigest({
      workspaceKey, physicalWorkspace, projectKey, projectRootUri, role: selected?.role, anchor: selected?.anchor.uri,
    });
    const key = stableDigest({ scopeKey, selected, reason });
    projects.push({ projectKey, projectRootUri, scopeKey, key, anchor: selected?.anchor ?? null, reason });
  }
  return { projects };
}
