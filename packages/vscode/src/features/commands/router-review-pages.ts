import { isDeepStrictEqual } from "node:util";
import { ROUTER_MIGRATION_RECHECK_PAGES } from "@aurelia-ls/language-server/protocol";
import type {
  RouterMigrationParams, RouterMigrationReview,
  RouterMigrationSiteReview, RouterMigrationSitesResponse, RouterMigrationSitesParams,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationToken } from "vscode";
import type { LspFacade } from "../../core/lsp-facade.js";

type Page = RouterMigrationSiteReview | RouterMigrationReview;
type Failure = Exclude<RouterMigrationSitesResponse, RouterMigrationSiteReview>;
type Selection<T extends Page> = { readonly status: "review"; readonly first: T; readonly rows: T["rows"] }
  | Failure;

/** Site summaries can be limited independently of placements. Only the
 * unfiltered inventory and origin are common across those projections. */
export function sameRouterInventory(first: Page, other: Page) {
  return first.reviewKey === other.reviewKey && first.target === other.target
    && first.targetRevision === other.targetRevision && first.revision === other.revision
    && first.projectKey === other.projectKey && first.projectRootUri === other.projectRootUri
    && first.documentVersion === other.documentVersion && first.activeProfile === other.activeProfile
    && isDeepStrictEqual(first.totals, other.totals) && isDeepStrictEqual(first.configuration, other.configuration);
}

export function sameRouterSelection(first: Page, other: Page) {
  return sameRouterInventory(first, other) && first.coverage === other.coverage
    && isDeepStrictEqual(first.selected, other.selected) && isDeepStrictEqual(first.manualChecks, other.manualChecks);
}

/** Never publish a partial page prefix as a searchable project. Every later page
 * must remain in this same app, revision, pin and cursor domain. */
async function collect<T extends Page>(
  token: CancellationToken, target: RouterMigrationParams["target"], reviewKey: string | undefined,
  read: (cursor: string | null, key: string | undefined) => Promise<T | Failure | null>,
  id: (row: T["rows"][number]) => string,
): Promise<Selection<T>> {
  const identities = new Set<string>();
  const cursors = new Set<string>();
  const rows: T["rows"][number][] = [];
  let first: T | undefined;
  let cursor: string | null = null;
  do {
    if (token.isCancellationRequested) return { status: "stale" };
    const result = await read(cursor, first?.reviewKey ?? reviewKey);
    if (!result || result.status !== "review") return result ?? { status: "unavailable" };
    if (token.isCancellationRequested || result.target !== target || !result.reviewKey
      || (reviewKey && result.reviewKey !== reviewKey)) return { status: "stale" };
    first ??= result;
    const { page } = result;
    if (!sameRouterSelection(first, result)
      || page.totalRows !== first.page.totalRows || page.cursorProblem || page.cursor !== cursor
      || !Number.isSafeInteger(page.totalRows) || page.totalRows < 0 || page.returnedRows !== result.rows.length
      || page.exhausted !== (page.nextCursor == null) || (page.nextCursor && !result.rows.length)) {
      return { status: "stale" };
    }
    for (const row of result.rows) {
      const key = id(row);
      if (!key || identities.has(key) || rows.length >= page.totalRows) return { status: "stale" };
      identities.add(key);
      rows.push(row);
    }
    cursor = page.nextCursor;
    if (cursor != null) {
      if (!cursor || cursors.has(cursor) || rows.length >= page.totalRows) return { status: "stale" };
      cursors.add(cursor);
    }
  } while (cursor);
  if (rows.length !== first.page.totalRows) return { status: "stale" };
  return { status: "review", first, rows: rows as T["rows"] };
}

export function readRouterSites(
  lsp: Pick<LspFacade, "getRouterMigrationSites">, params: RouterMigrationSitesParams, token: CancellationToken,
) {
  return collect<RouterMigrationSiteReview>(token, params.target, params.reviewKey, (cursor, reviewKey) =>
    lsp.getRouterMigrationSites({ ...params, reviewKey, page: { size: 50, cursor } }, token), row => row.siteId);
}

export async function readRouterPlacements(
  lsp: Pick<LspFacade, "getRouterMigration">,
  params: Required<Pick<RouterMigrationParams, "uri" | "documentVersion" | "target" | "reviewKey" | "siteId">>,
  token: CancellationToken,
) {
  const { uri, documentVersion, target, reviewKey, siteId } = params;
  // No owner, page, file or status filter is allowed to suppress a counterexample.
  const pages: RouterMigrationReview[] = [];
  const request = (cursor: string | null) => ({ uri, documentVersion, target, reviewKey, siteId, page: { size: 50, cursor } });
  const detail = await collect<RouterMigrationReview>(token, target, reviewKey, async cursor => {
    const result = await lsp.getRouterMigration(request(cursor), token);
    if (result?.status === "unchanged") return { status: "stale" };
    if (result?.status === "review") {
      if (!result.evidenceKey || result.rows.some(row => row.siteId !== siteId)) return { status: "stale" };
      pages.push(result);
    }
    return result;
  }, row => row.id);
  if (detail.status !== "review") return detail;
  if (!detail.rows.length) return { status: "stale" } as const;

  // Keep the original, fully drained chain local to this inspection. A
  // server predating conditional reads ignores the extra selector and sends
  // one ordinary page. Check that page in full before advancing by one.
  const revalidate = async () => {
    for (let i = 0; i < pages.length;) {
      if (token.isCancellationRequested) return false;
      const batch = pages.slice(i, i + ROUTER_MIGRATION_RECHECK_PAGES);
      const first = batch[0]!;
      const previousEvidenceKeys = batch.map(page => page.evidenceKey);
      const response = await lsp.getRouterMigration({
        ...request(first.page.cursor), previousEvidenceKeys,
      }, token);
      if (token.isCancellationRequested || !response) return false;
      if (response.status === "review") {
        if (!isDeepStrictEqual(first, response)) return false;
        i++;
      } else {
        if (response.status !== "unchanged" || "rows" in response
          || response.nextCursor !== batch.at(-1)!.page.nextCursor
          || !isDeepStrictEqual(response.evidenceKeys, previousEvidenceKeys)) return false;
        i += batch.length;
      }
    }
    return true;
  };
  return { ...detail, revalidate };
}
