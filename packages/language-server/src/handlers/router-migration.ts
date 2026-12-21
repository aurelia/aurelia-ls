import {
  SEMANTIC_ROUTER_MIGRATION_KINDS,
  SEMANTIC_ROUTER_MIGRATION_STATUSES,
  isRouterMigrationTarget,
  type SemanticRouterMigrationDestination,
  type SemanticRouterMigrationOutcome,
  type SemanticRouterMigrationResult,
  type SemanticRouterMigrationSitesRequest,
  type SemanticRouterMigrationSitesResult,
  type SemanticRuntimeAnswer,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import { ROUTER_MIGRATION_RECHECK_PAGES } from "../protocol.js";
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
function validateRequest(params: RouterMigrationParams, unit: "sites" | "rows"): void {
  if (!isRouterMigrationTarget(params?.target)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Router migration requires an explicit, supported router comparison target.");
  }
  const { page, status, kind, currentFile, previousEvidenceKeys: keys } = params;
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
  if (unit === "sites" && ("rowId" in params || "projectKey" in params || "source" in params || "previousEvidenceKeys" in params)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose an open origin and site filters, not a row, project or path.");
  }
  if (keys !== undefined && (!params.siteId || !params.reviewKey || !Array.isArray(keys) || !keys.length
    || keys.length > ROUTER_MIGRATION_RECHECK_PAGES || keys.some(key => !key || !optionalText(key, 128))
    || page?.size === 0 || kind != null || status != null || currentFile != null || params.owner != null || params.rowId != null)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Recheck consecutive placement pages of one unfiltered site.");
  }
}

type Inventory = SemanticRouterMigrationResult | SemanticRouterMigrationSitesResult;

/** Same origin, project admission, and review identity on both surfaces. A site may
 * have more placements than fit on a page; never use one unit's count for another. */
async function admit(
  ctx: ServerContext, params: RouterMigrationParams, operation: SemanticRuntimeLspOperation, unit: "sites" | "rows",
) {
  validateRequest(params, unit);
  const scope = await selectReviewProject(ctx, params, operation);
  if (scope.status === "ready" && params.currentFile && scope.fromConfig) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Choose a template or script for a current-file review.");
  }
  return scope;
}

async function reviewPage<T extends Inventory, Row>(
  ctx: ServerContext, params: RouterMigrationParams, scope: Extract<Awaited<ReturnType<typeof admit>>, { status: "ready" }>,
  unit: "sites" | "rows",
  read: (request: SemanticRouterMigrationSitesRequest) => SemanticRuntimeAnswer<T>,
  project: (row: T["rows"][number], source: Locate) => Row,
) {
  const { projectKey, projectRootUri } = scope.project;
  const { target, kind, status, owner, siteId, currentFile } = params;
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
    ...basis, coverage: answer.coverage, page, rows, selected: result.selected, pageCounts: result.pageCounts,
    manualChecks: result.manualChecks, summary: result.summary,
  };
  const filters = { kind, status, owner, siteId, currentFile };
  const evidenceKey = stableDigest(bySite ? { kind: "sites", review, filters }
    : { review, filters: { ...filters, rowId: params.rowId } });
  return { ...review, status: "review", evidenceKey } as const;
}

export async function handleRouterMigrationSites(
  ctx: ServerContext, params: RouterMigrationSitesParams, operation: SemanticRuntimeLspOperation,
): Promise<RouterMigrationSitesResponse> {
  const scope = await admit(ctx, params, operation, "sites");
  if (scope.status !== "ready") return scope;
  return reviewPage(ctx, params, scope, "sites", request => operation.routerMigrationSites(request),
    (site, source) => ({ ...site, source: source(site.source) }));
}

export async function handleRouterMigration(
  ctx: ServerContext, params: RouterMigrationParams, operation: SemanticRuntimeLspOperation,
): Promise<RouterMigrationResponse> {
  const scope = await admit(ctx, params, operation, "rows");
  if (scope.status !== "ready") return scope;
  const read = (input: RouterMigrationParams) => reviewPage(ctx, input, scope, "rows",
    request => operation.routerMigration({ ...request, rowId: params.rowId }),
    (row, source): RouterMigrationEntry => ({
      ...row, source: source(row.source), ownerSource: source(row.ownerSource),
      placementSource: source(row.placementSource), registration: source(row.registration),
      before: inventoryOutcome(row.before, source), after: inventoryOutcome(row.after, source),
      legacy: inventoryOutcome(row.legacy, source),
    }));
  if (!params.previousEvidenceKeys) return read(params);

  // Only the first cursor comes from the client. Reconstruct the chain under
  // one managed operation; never substitute an inventory key for page proof.
  const evidenceKeys: string[] = [];
  let cursor = params.page?.cursor ?? null;
  for (const previous of params.previousEvidenceKeys) {
    if (evidenceKeys.length && !cursor) return { status: "stale" };
    const result = await read({ ...params, page: { ...params.page, cursor } });
    if (result.status !== "review") return result;
    if (result.evidenceKey !== previous || result.page.cursor !== cursor
      || result.page.exhausted !== (result.page.nextCursor == null)) return { status: "stale" };
    evidenceKeys.push(result.evidenceKey);
    cursor = result.page.nextCursor;
  }
  return { status: "unchanged", evidenceKeys, nextCursor: cursor };
}

/** Collect the unique file owners once for this page, including secondary destinations. */
function* sourcePaths(rows: Inventory["rows"]) {
  for (const row of rows) {
    yield row.source.filePath;
    if (!("id" in row)) continue;
    for (const span of [row.ownerSource, row.placementSource, row.registration]) {
      if (span != null) yield span.filePath;
    }
    for (const outcome of [row.before, row.after, row.legacy]) yield* routerOutcomePaths(outcome);
  }
}

export function* routerOutcomePaths(outcome: SemanticRouterMigrationOutcome | null) {
  if (!outcome) return;
  for (const result of [outcome.destination, outcome.copied, outcome.reload, outcome.saved,
    outcome.previousHref, outcome.previousAddress]) {
    if (result?.declaration) yield result.declaration.filePath;
  }
}

// Inventory and inspection can navigate declarations. Trial edits retain both
// historical roles for comparison, never a path from the hypothetical app.
type Locate = (span: ReviewSpan | null | undefined) => ReviewLocation | null;
export function projectRouterOutcome(value: SemanticRouterMigrationOutcome | null, locate?: Locate): RouterMigrationEditOutcome | null {
  if (!value) return null;
  const project = (to?: SemanticRouterMigrationDestination | null): RouterMigrationDestination | null =>
    to == null ? null : { ...to, declaration: locate?.(to.declaration) ?? null };
  const { summary, disposition, href, address, lookup } = value;
  return {
    summary, disposition, href, address,
    ...(lookup && { lookup }),
    destination: project(value.destination), copied: project(value.copied),
    reload: project(value.reload), saved: project(value.saved),
    previousHref: project(value.previousHref), previousAddress: project(value.previousAddress),
  };
}

export function inventoryOutcome(value: SemanticRouterMigrationOutcome | null, locate: Locate): RouterMigrationOutcome | null {
  const projected = projectRouterOutcome(value, locate);
  if (!projected || value?.previousHref !== undefined || value?.previousAddress !== undefined) return projected;
  // Absence of the pair is not evidence that both entries failed to resolve.
  const { previousHref: _href, previousAddress: _address, ...single } = projected;
  return single;
}
