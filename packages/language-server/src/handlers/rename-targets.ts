import path from "node:path";
import { realpathSync, statSync } from "node:fs";
import type { ServerContext } from "../context.js";
import {
  semanticExactSourceReference, SemanticRuntimeAnswerSelection,
  type SemanticRuntimeAnswer, type SemanticTemplateRenameResult,
} from "@aurelia-ls/semantic-runtime";
import type { ProtocolWorkspaceEdit, RenameRefusalEvidence } from "../protocol.js";
import { semanticSourceReferenceFilePath } from "../mapping/source-locations.js";
import { selectReviewProject } from "./review-project.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";

type EditSourceContext = Pick<ServerContext, "documentUris"> & {
  readonly presentations: Pick<ServerContext["presentations"], "editBlockers">;
};

/** Both rename entrances must explain the same refusal. A candidate is
 * not an edit; even a jump into the project needs its own location proof. */
export async function renameRefusalEvidence(
  ctx: ServerContext, operation: SemanticRuntimeLspOperation,
  origin: { readonly uri: string; readonly version: number },
  answer: SemanticRuntimeAnswer<SemanticTemplateRenameResult>,
): Promise<RenameRefusalEvidence> {
  const { selectedMemberName, activeSource, editBlocker, blockingSource, candidateRows } = answer.value;
  const evidence = {
    ...(answer.selection === SemanticRuntimeAnswerSelection.Exact && activeSource && selectedMemberName ? { selectedMemberName } : {}),
    ...(editBlocker ? { editBlocker } : {}),
  };
  const site = semanticExactSourceReference(blockingSource ?? candidateRows[0]?.source ?? null);
  if (!site || site.start == null || site.end == null || site.start >= site.end) return evidence;
  const filePath = semanticSourceReferenceFilePath(site, ctx.documentUris);
  if (!filePath) return evidence;
  const scope = await selectReviewProject(ctx, { uri: origin.uri, documentVersion: origin.version }, operation);
  if (scope.status !== "ready") return evidence;
  const locate = await scope.locations([filePath]);
  const source = locate({ filePath, start: site.start, end: site.end });
  if (!source?.range) return evidence;
  const { projectRootUri, documentVersion } = scope.project;
  return { ...evidence, review: { projectRootUri, documentVersion, source } };
}

/** Do not infer the absence of a use from the last editor that synchronized it. */
export async function editInputProblem(
  ctx: EditSourceContext,
  operation: SemanticRuntimeLspOperation,
  scope: { readonly origin: string; readonly includePeers?: boolean } | { readonly projectKey: string },
): Promise<string | null> {
  const inputs = ctx.presentations.editBlockers();
  if (!inputs.length) return null;
  const owners = "projectKey" in scope
    ? [scope] : (await operation.authoredSourceOwnership(scope.origin)).value.owners;
  if (owners.length !== 1) return "The selected source does not have a unique Aurelia project.";
  const projectKey = owners[0]!.projectKey;
  // The negative answer can depend on peer templates without enumerating
  // those readers. The authoring project alone cannot settle competing
  // presentations of an input read by another project.
  const includePeers = "origin" in scope && scope.includePeers;
  for (const { sourceUri, editorUri, reason } of inputs) {
    const membership = await operation.authoredSourceOwnership(sourceUri);
    if (membership.value.owners.some(owner => includePeers || owner.projectKey === projectKey)) {
      if (reason === "retargeted") {
        return `The link to ${editorUri} changed while the file was open. Preserve your draft and reopen the file before editing.`;
      }
      return `Multiple open documents refer to ${sourceUri}. Close the duplicate and retry the edit.`;
    }
  }
  return null;
}

/** A mapped span is not edit authority. Check each target against the initiating project in this same read. */
export async function renameTargetProblem(
  ctx: EditSourceContext,
  operation: SemanticRuntimeLspOperation,
  origin: string,
  edit: ProtocolWorkspaceEdit,
): Promise<string | null> {
  if (!edit.aureliaRename) return "The rename has no verifiable project evidence.";
  return sourceEditTargetProblem(ctx, operation, origin, edit);
}

export async function sourceEditTargetProblem(
  ctx: EditSourceContext,
  operation: SemanticRuntimeLspOperation,
  origin: string,
  edit: ProtocolWorkspaceEdit,
): Promise<string | null> {
  const { owners } = (await operation.authoredSourceOwnership(origin)).value;
  if (owners.length !== 1) return "The selected source does not have a unique Aurelia project.";
  return projectEditTargetProblem(ctx, operation, owners[0]!, edit);
}

/** Project ownership must come from the current managed read, never a project id supplied by the editor. */
export async function projectEditTargetProblem(
  ctx: EditSourceContext,
  operation: SemanticRuntimeLspOperation,
  { projectKey, projectRootDir }: { readonly projectKey: string; readonly projectRootDir: string },
  edit: ProtocolWorkspaceEdit,
): Promise<string | null> {
  const { documentUris } = ctx;
  const transaction = edit.aureliaWorkspaceEditTransaction;
  if (!transaction?.documents.length) return "The edit has no verifiable source transaction.";
  let physicalRoot: string;
  try {
    physicalRoot = realpathSync.native(projectRootDir);
  } catch {
    return "The project folder is no longer available.";
  }
  for (const { uri, physicalPath } of transaction.documents) {
    const file = documentUris.authoredHostPath(uri);
    if (!file || !isHostPathAtOrUnder(file, projectRootDir)) return `The target ${uri} is outside this project.`;
    const target = (await operation.authoredSourceOwnership(uri)).value;
    if (target.owners.length !== 1 || target.owners[0]!.projectKey !== projectKey) {
      return `The target ${uri} does not belong exclusively to this project.`;
    }
    // A linked workspace itself is fine. A nested link can silently redirect a text edit into
    // an excluded tree or another app. Do not rely solely on lexical containment or equal bytes.
    const expected = path.join(physicalRoot, path.relative(projectRootDir, file));
    if (physicalPath != null) {
      if (!documentUris.sameDocument(expected, physicalPath)) return `The target ${uri} is a physical alias.`;
      // Another hard link survives realpath and could let a text edit
      // affect a sibling source, including one outside the project.
      try {
        const info = statSync(file);
        if (!info.isFile() || info.nlink !== 1) return `The target ${uri} is not a regular file or has other hard links.`;
      } catch {
        return "The target file is no longer available.";
      }
    } else {
      try {
        if (documentUris.sameDocument(path.dirname(expected), realpathSync.native(path.dirname(file)))) continue;
      } catch {
        // A new, unsaved file still needs a verifiable parent.
      }
      return `The target folder of ${uri} could not be verified.`;
    }
  }
  return editInputProblem(ctx, operation, { projectKey });
}
