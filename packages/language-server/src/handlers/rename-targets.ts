import path from "node:path";
import { realpathSync } from "node:fs";
import type { ServerContext } from "../context.js";
import type { ProtocolWorkspaceEdit } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isHostPathAtOrUnder } from "../utils/document-uri.js";

/** A mapped span is not edit authority. Check each target against the initiating project in this same read. */
export async function renameTargetProblem(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  origin: string,
  edit: ProtocolWorkspaceEdit,
): Promise<string | null> {
  const { documentUris } = ctx;
  const { owners } = (await operation.authoredSourceOwnership(origin)).value;
  if (owners.length !== 1) return "The selected source does not have a unique Aurelia project.";
  const { projectKey, projectRootDir } = owners[0]!;
  const transaction = edit.aureliaWorkspaceEditTransaction;
  if (!transaction?.documents.length || !edit.aureliaRename) return "The rename has no verifiable project evidence.";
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
    } else {
      try {
        if (documentUris.sameDocument(path.dirname(expected), realpathSync.native(path.dirname(file)))) continue;
      } catch {
        // A new, unsaved file still needs a verifiable parent.
      }
      return `The target folder of ${uri} could not be verified.`;
    }
  }
  return null;
}
