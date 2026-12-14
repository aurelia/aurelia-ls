import {
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  isRouterRedesignProfile,
  type SemanticRouterMigrationDestination,
  type SemanticRouterMigrationEntry,
  type SemanticRouterMigrationOutcome,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import type {
  RouterMigrationDestination, RouterMigrationEntry, RouterMigrationOutcome,
  RouterMigrationParams, RouterMigrationResponse, RouterMigrationReview,
} from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { stableDigest } from "../utils/stable-digest.js";
import { selectReviewProject } from "./review-project.js";

const pagePolicy = { maxSize: 50, maxRowsJsonBytes: 128 * 1024 };

/** Covers the whole inventory and origin, independent of any page, filter or selected edit. */
export function routerReviewIdentity(
  project: Pick<RouterMigrationReview, "projectKey" | "projectRootUri" | "documentVersion" | "configuration">,
  result: Pick<RouterMigrationReview, "target" | "targetRevision" | "activeProfile" | "revision" | "totals">,
  origin: string,
  revisionOfInputs: string,
) {
  const { target, targetRevision, activeProfile, revision, totals } = result;
  const basis = { ...project, target, targetRevision, activeProfile, revision, totals };
  return { ...basis, reviewKey: stableDigest({ ...basis, origin, revisionOfInputs }) };
}

function optionalText(value: unknown, limit: number): boolean {
  return value === undefined || typeof value === "string" && value.length > 0 && value.length <= limit;
}

/** Never forward a client-selected project, source path, policy or alternate target into the managed runtime. */
function validateRequest(params: RouterMigrationParams): void {
  if (!isRouterRedesignProfile(params?.target)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Router migration requires an explicit, supported #2595 target.");
  }
  const { page, status, kind, currentFile } = params;
  if ((status !== undefined && !SEMANTIC_ROUTER_MIGRATION_STATUSES.includes(status))
    || (kind !== undefined && !SEMANTIC_ROUTER_MIGRATION_KINDS.includes(kind))
    || (currentFile !== undefined && typeof currentFile !== "boolean")
    || !optionalText(params.owner, 1024) || !optionalText(params.rowId, 128)
    || !optionalText(params.siteId, 128) || !optionalText(params.reviewKey, 128)
    || (page !== undefined && (!page || typeof page !== "object" || Array.isArray(page)
      || (page.size !== undefined && (!Number.isSafeInteger(page.size) || page.size < 0))
      || !optionalText(page.cursor ?? undefined, 512)))) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Invalid Aurelia router migration filter, review key or page.");
  }
}

/** Collect the unique file owners once for this page, including secondary destinations. */
function* sourcePaths(rows: readonly SemanticRouterMigrationEntry[]) {
  for (const row of rows) {
    for (const span of [row.source, row.ownerSource, row.placementSource, row.registration]) {
      if (span != null) yield span.filePath;
    }
    for (const outcome of [row.before, row.after, row.legacy]) {
      if (!outcome) continue;
      for (const result of [outcome.destination, outcome.copied, outcome.reload, outcome.saved]) {
        if (result?.declaration) yield result.declaration.filePath;
      }
    }
  }
}

export async function handleRouterMigration(
  ctx: ServerContext,
  params: RouterMigrationParams,
  operation: SemanticRuntimeLspOperation,
): Promise<RouterMigrationResponse> {
  validateRequest(params);
  const scope = await selectReviewProject(ctx, params, operation);
  if (scope.status !== "ready") return scope;
  const { projectKey, projectRootUri } = scope.project;
  const { target, kind, status, owner, rowId, siteId, currentFile } = params;
  if (currentFile && scope.fromConfig) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose a template or script for a current-file review.");
  }
  const filters = { kind, status, owner, rowId, siteId, currentFile };
  const answer = operation.routerMigration({
    projectKey, target, kind, status, owner, rowId, siteId,
    source: currentFile ? { filePath: scope.origin } : undefined,
    page: { size: params.page?.size ?? 25, cursor: params.page?.cursor ?? null }, pagePolicy,
  });
  const result = answer.value;
  const page = answer.page;
  if (page?.cursorProblem || result.selectionProblem) return { status: "stale" };
  if (String(answer.result) !== "answered" || !page || !answer.analysisBasis
    || result.projectKey !== projectKey || !ctx.documentUris.sameDocument(result.projectRoot, projectRootUri)
    || result.target !== target || !result.targetRevision || !result.revision
    || result.rows.length !== page.returnedRows || result.rows.length > pagePolicy.maxSize) {
    return { status: "unavailable" };
  }

  // This key covers the entire inventory, not merely the page or selected source. A dependency-only edit
  // must not allow a continuation (or even a first-page navigation) to inherit earlier evidence.
  const basis = routerReviewIdentity(scope.project, result, ctx.documentUris.key(params.uri), answer.analysisBasis.revision);
  if (params.reviewKey != null && params.reviewKey !== basis.reviewKey) return { status: "stale" };

  const observedModules = new Set(result.rows.filter(row => row.kind !== "template").map(row => row.source.filePath));
  const locate = await scope.locations(sourcePaths(result.rows), observedModules);
  const rows = result.rows.map((row): RouterMigrationEntry => {
    const source = (span: Parameters<typeof locate>[0]) => locate(span, row.kind === "template" ? undefined : row.source);
    const destination = (value?: SemanticRouterMigrationDestination | null): RouterMigrationDestination | null =>
      value == null ? null : { ...value, declaration: source(value.declaration) };
    const outcome = (value: SemanticRouterMigrationOutcome | null): RouterMigrationOutcome | null =>
      value == null ? null : {
        ...value, destination: destination(value.destination), copied: destination(value.copied),
        reload: destination(value.reload), saved: destination(value.saved),
      };
    return {
      ...row, source: source(row.source), ownerSource: source(row.ownerSource),
      placementSource: source(row.placementSource), registration: source(row.registration),
      before: outcome(row.before), after: outcome(row.after), legacy: outcome(row.legacy),
    };
  });
  const review = {
    ...basis, selected: result.selected, pageCounts: result.pageCounts,
    page, rows, manualChecks: result.manualChecks, summary: result.summary,
  };
  return {
    ...review, status: "review", coverage: answer.coverage,
    evidenceKey: stableDigest({ review, filters }),
  };
}
