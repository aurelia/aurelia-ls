import { statSync } from "node:fs";
import {
  LATEST_ROUTER_MIGRATION_TARGET,
  type SemanticRouterMigrationDestination,
  type SemanticRouterMigrationEditOutcome,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import { mapSemanticRuntimeWorkspaceEditRows } from "../mapping/lsp-types.js";
import type {
  RouterMigrationDestination, RouterMigrationEditOutcome, RouterMigrationEditParams,
  RouterMigrationEditPlacement, RouterMigrationEditResponse,
} from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { stableDigest } from "../utils/stable-digest.js";
import { projectEditTargetProblem } from "./rename-targets.js";
import { selectReviewProject } from "./review-project.js";
import { routerReviewIdentity } from "./router-migration.js";

const selectors = new Set(["uri", "documentVersion", "target", "siteId", "revision", "reviewKey", "planKey"]);
const validKey = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 128;

function validateRequest(params: RouterMigrationEditParams): void {
  if (params?.target !== LATEST_ROUTER_MIGRATION_TARGET || !validKey(params.reviewKey)
    || !validKey(params.siteId) || !validKey(params.revision)
    || (params.planKey !== undefined && !validKey(params.planKey))
    || Object.keys(params).some(key => !selectors.has(key))) {
    throw new ResponseError(ErrorCodes.InvalidParams,
      "Select a current #2595 migration site and its exact inventory revision. Do not supply edits or filters.");
  }
}

// The project review owns navigation. The edit comparison needs outcomes, never raw declaration paths.
function destination(value?: SemanticRouterMigrationDestination | null): RouterMigrationDestination | null {
  return value == null ? null : { ...value, declaration: null };
}

function outcome(value: SemanticRouterMigrationEditOutcome | null): RouterMigrationEditOutcome | null {
  return value == null ? null : {
    summary: value.summary, disposition: value.disposition, href: value.href, address: value.address,
    destination: destination(value.destination), copied: destination(value.copied), reload: destination(value.reload),
    saved: destination(value.saved), previousHref: destination(value.previousHref),
    previousAddress: destination(value.previousAddress),
  };
}

/** A read-only proposal. Only the editing client can confirm, recheck and apply it. */
export async function handleRouterMigrationEdit(
  ctx: ServerContext, params: RouterMigrationEditParams, operation: SemanticRuntimeLspOperation,
): Promise<RouterMigrationEditResponse> {
  validateRequest(params);
  const scope = await selectReviewProject(ctx, params, operation);
  if (scope.status !== "ready") return scope;
  const { uri, documentVersion, target, siteId, revision, reviewKey, planKey } = params;
  const { projectKey, projectRootUri } = scope.project;
  const answer = operation.routerMigrationEdit({ projectKey, target, siteId, revision });
  const result = answer.value;
  if (result.status === "stale" || result.projectKey !== projectKey || result.siteId !== siteId
    || result.revision !== revision || result.target !== target || !result.targetRevision
    || !ctx.documentUris.sameDocument(projectRootUri, result.projectRoot)
    || routerReviewIdentity(scope.project, result, ctx.documentUris.key(uri), result.inventoryBasisRevision).reviewKey !== reviewKey) {
    return { status: "stale" };
  }
  const locate = await scope.locations([
    ...result.placements.flatMap(row => row.placementSource ? [row.placementSource.filePath] : []),
    ...(result.edit ? [result.edit.source.filePath] : []),
  ]);
  const placements = result.placements.map((row): RouterMigrationEditPlacement => ({
    rowId: row.rowId, owner: row.owner, placement: row.placement, placementSource: locate(row.placementSource),
    before: outcome(row.before), after: outcome(row.after), legacy: outcome(row.legacy),
    editedBefore: outcome(row.editedBefore), editedAfter: outcome(row.editedAfter), editedLegacy: outcome(row.editedLegacy),
  }));
  const evidence = {
    uri, documentVersion, projectKey, projectRootUri, target, targetRevision: result.targetRevision,
    siteId, revision, reviewKey, placements, reason: result.reason,
    preserves: result.preserves, tradeoffs: result.tradeoffs, manualChecks: result.manualChecks,
  };
  const refuse = (reason: string): RouterMigrationEditResponse => planKey != null
    ? { status: "stale" } : {
      ...evidence, status: "refused", reason, preserves: [], tradeoffs: [],
      // Even if SR proved a trial, the host may find that its physical target is unsafe.
      // Preserve the original placement comparison, not benefits of an unavailable edit.
      placements: placements.map(row => ({ ...row, editedBefore: null, editedAfter: null, editedLegacy: null })),
    };
  if (result.status === "refused") return refuse(result.reason);
  const { edit, proposalId } = result;
  if (result.status !== "proposed" || String(answer.result) !== "answered" || !answer.analysisBasis
    || !edit || !proposalId || !edit.oldText || !edit.newText || edit.oldText === edit.newText) {
    return refuse("The proposal has no verified single replacement.");
  }

  // Check that the edit belongs to this exact operation, not a namesake, and that the
  // planner considered the whole site. Filtering an inventory page cannot narrow authority.
  const site = operation.routerMigration({ projectKey, target, siteId, page: { size: 50 } });
  const first = site.value.rows[0];
  const rowIds = new Set(placements.map(row => row.rowId));
  if (site.value.revision !== revision || site.analysisBasis?.revision !== result.inventoryBasisRevision
    || !first || rowIds.size !== placements.length || placements.length !== site.value.selected.rows
    || placements.length !== site.value.rows.length || site.value.rows.some(row => row.siteId !== siteId || !rowIds.delete(row.id))) {
    return refuse("The change does not account for every placement of this site. Recheck the project.");
  }
  const { source: span, oldText, newText } = edit;
  if (site.value.rows.some(row => !ctx.documentUris.sameDocument(span.filePath, row.source.filePath)
    || span.start !== row.source.start || span.end !== row.source.end || oldText !== row.text)) {
    return refuse("The replacement is outside the selected router operation.");
  }
  const source = locate(span);
  if (!source?.range || source.workspaceDependency) {
    return refuse("This source is shared, outside the selected project, or has no exact editable location.");
  }
  const originDocument = operation.documents.openDocument(uri);
  if (!originDocument || originDocument.version !== documentVersion) return { status: "stale" };
  const mapped = mapSemanticRuntimeWorkspaceEditRows([{
    source: { kind: "router-migration", label: first.operation, path: span.filePath, start: span.start, end: span.end },
    oldText, newText,
  }], {
    documentUris: ctx.documentUris, originDocument,
    lookupDocumentSnapshot: uri => operation.documents.lookupDocumentSnapshot(uri),
    emptyFailure: "There is no exact replacement for this site.",
  });
  const workspaceEdit = mapped.edit;
  if (!workspaceEdit) return refuse(mapped.failures.join(" "));
  const problem = await projectEditTargetProblem(ctx, operation, { projectKey, projectRootDir: scope.projectRootDir }, workspaceEdit);
  if (problem) return refuse(problem);
  // Distinct hard-link names survive realpath and can make a one-site change affect a sibling file.
  if (workspaceEdit.aureliaWorkspaceEditTransaction?.documents[0]?.physicalPath != null) {
    try {
      if (statSync(span.filePath).nlink !== 1) return refuse("The file has other hard links. A one-site change cannot be guaranteed.");
    } catch {
      return refuse("The target file is no longer available.");
    }
  }

  // The transaction authenticates only the edited document. Bind the independent
  // unedited input proof, all mounts and the Worker generation on every replay.
  const key = stableDigest({
    reviewKey, generation: operation.generation.fingerprint, inputs: answer.analysisBasis.revision,
    result, placements, source, workspaceEdit,
  });
  if (planKey != null && planKey !== key) return { status: "stale" };
  return { ...evidence, status: "proposed", proposalId, planKey: key, source, oldText, newText, workspaceEdit };
}
