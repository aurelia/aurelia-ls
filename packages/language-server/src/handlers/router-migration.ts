import {
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  isRouterRedesignProfile,
  type SemanticRouterMigrationDestination,
  type SemanticRouterMigrationOutcome,
  type SemanticRouterMigrationResult,
  type SemanticRouterMigrationSitesRequest,
  type SemanticRouterMigrationSitesResult,
  type SemanticRuntimeAnswer,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import type {
  ReviewLocation, RouterMigrationDestination, RouterMigrationEditOutcome, RouterMigrationEntry, RouterMigrationOutcome,
  RouterMigrationParams, RouterMigrationResponse, RouterMigrationReview,
  RouterMigrationSitesParams, RouterMigrationSitesResponse,
} from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { stableDigest } from "../utils/stable-digest.js";
import { selectReviewProject } from "./review-project.js";
import type { ReviewSpan } from "./review-locations.js";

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

type Inventory = SemanticRouterMigrationResult | SemanticRouterMigrationSitesResult;

/** Same origin, project admission, and review identity on both surfaces. A site may
 * have more placements than fit on a page; never use one unit's count for another. */
async function reviewPage<T extends Inventory, Row>(
  ctx: ServerContext, params: RouterMigrationParams, operation: SemanticRuntimeLspOperation,
  unit: "sites" | "rows",
  read: (request: SemanticRouterMigrationSitesRequest) => SemanticRuntimeAnswer<T>,
  project: (row: T["rows"][number], source: Locate) => Row,
) {
  validateRequest(params);
  if (unit === "sites" && ("rowId" in params || "projectKey" in params || "source" in params)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose an open origin and site filters, not a row, project or path.");
  }
  const scope = await selectReviewProject(ctx, params, operation);
  if (scope.status !== "ready") return scope;
  const { projectKey, projectRootUri } = scope.project;
  const { target, kind, status, owner, siteId, currentFile } = params;
  if (currentFile && scope.fromConfig) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose a template or script for a current-file review.");
  }
  const answer = read({
    projectKey, target, kind, status, owner, siteId,
    source: currentFile ? { filePath: scope.origin } : undefined,
    page: { size: params.page?.size ?? (unit === "sites" ? 50 : 25), cursor: params.page?.cursor ?? null }, pagePolicy,
  });
  const { value: result, page } = answer;
  if (page?.cursorProblem || result.selectionProblem) return { status: "stale" } as const;
  const bySite = "inventoryBasisRevision" in result;
  const revision = bySite ? result.inventoryBasisRevision : answer.analysisBasis?.revision;
  if (String(answer.result) !== "answered" || !page || !answer.analysisBasis || !revision
    || bySite !== (unit === "sites") || page.totalRows !== result.selected[unit]
    || result.projectKey !== projectKey || !ctx.documentUris.sameDocument(result.projectRoot, projectRootUri)
    || result.target !== target || !result.targetRevision || !result.revision
    || result.rows.length !== page.returnedRows || result.rows.length > pagePolicy.maxSize) {
    return { status: "unavailable" } as const;
  }

  // A dependency-only edit must invalidate even an unfiltered first-page navigation.
  const basis = routerReviewIdentity(scope.project, result, ctx.documentUris.key(params.uri), revision);
  if (params.reviewKey != null && params.reviewKey !== basis.reviewKey) return { status: "stale" } as const;
  const observed = new Set(result.rows.filter(row => row.kind !== "template").map(row => row.source.filePath));
  const locate = await scope.locations(sourcePaths(result.rows), observed);
  const rows = result.rows.map(row => project(row, span => locate(span, row.kind === "template" ? undefined : row.source)));
  const review = {
    ...basis, page, rows, selected: result.selected, pageCounts: result.pageCounts,
    manualChecks: result.manualChecks, summary: result.summary,
  };
  const filters = { kind, status, owner, siteId, currentFile };
  const evidenceKey = stableDigest(bySite ? { kind: "sites", review, filters }
    : { review, filters: { ...filters, rowId: params.rowId } });
  return { ...review, status: "review", coverage: answer.coverage, evidenceKey } as const;
}

export function handleRouterMigrationSites(
  ctx: ServerContext, params: RouterMigrationSitesParams, operation: SemanticRuntimeLspOperation,
): Promise<RouterMigrationSitesResponse> {
  return reviewPage(ctx, params, operation, "sites", request => operation.routerMigrationSites(request),
    (site, source) => ({ ...site, source: source(site.source) }));
}

export function handleRouterMigration(
  ctx: ServerContext, params: RouterMigrationParams, operation: SemanticRuntimeLspOperation,
): Promise<RouterMigrationResponse> {
  return reviewPage(ctx, params, operation, "rows", request => operation.routerMigration({ ...request, rowId: params.rowId }),
    (row, source): RouterMigrationEntry => ({
      ...row, source: source(row.source), ownerSource: source(row.ownerSource),
      placementSource: source(row.placementSource), registration: source(row.registration),
      before: inventoryOutcome(row.before, source), after: inventoryOutcome(row.after, source),
      legacy: inventoryOutcome(row.legacy, source),
    }));
}

/** Collect the unique file owners once for this page, including secondary destinations. */
function* sourcePaths(rows: Inventory["rows"]) {
  for (const row of rows) {
    yield row.source.filePath;
    if (!("id" in row)) continue;
    for (const span of [row.ownerSource, row.placementSource, row.registration]) {
      if (span != null) yield span.filePath;
    }
    for (const outcome of [row.before, row.after, row.legacy]) {
      if (!outcome) continue;
      for (const result of [outcome.destination, outcome.copied, outcome.reload, outcome.saved,
        outcome.previousHref, outcome.previousAddress]) {
        if (result?.declaration) yield result.declaration.filePath;
      }
    }
  }
}

// Only the inventory has navigable declarations. Trial edits retain both
// historical roles for comparison, never a path from the hypothetical app.
type Locate = (span: ReviewSpan | null | undefined) => ReviewLocation | null;
export function projectRouterOutcome(value: SemanticRouterMigrationOutcome | null, locate?: Locate): RouterMigrationEditOutcome | null {
  if (!value) return null;
  const project = (to?: SemanticRouterMigrationDestination | null): RouterMigrationDestination | null =>
    to == null ? null : { ...to, declaration: locate?.(to.declaration) ?? null };
  const { summary, disposition, href, address } = value;
  return {
    summary, disposition, href, address,
    destination: project(value.destination), copied: project(value.copied),
    reload: project(value.reload), saved: project(value.saved),
    previousHref: project(value.previousHref), previousAddress: project(value.previousAddress),
  };
}

function inventoryOutcome(value: SemanticRouterMigrationOutcome | null, locate: Locate): RouterMigrationOutcome | null {
  const projected = projectRouterOutcome(value, locate);
  if (!projected || value?.previousHref !== undefined || value?.previousAddress !== undefined) return projected;
  // Absence of the pair is not evidence that both entries failed to resolve.
  const { previousHref: _href, previousAddress: _address, ...single } = projected;
  return single;
}
