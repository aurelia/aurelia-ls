import type {
  RouterMigrationParams, RouterMigrationResponse, RouterMigrationReview,
  RouterMigrationSiteReview, RouterMigrationSitesResponse, RouterMigrationSitesParams,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationToken } from "vscode";
import type { LspFacade } from "../../core/lsp-facade.js";

type Response = RouterMigrationSitesResponse | RouterMigrationResponse;
type Page = RouterMigrationSiteReview | RouterMigrationReview;
type Selection<T extends Page> = { readonly status: "review"; readonly first: T; readonly rows: T["rows"] }
  | Exclude<Response, Page>;

/** Never publish a partial page prefix as a searchable project. Every later page
 * must remain in this same app, revision, pin and cursor domain. */
async function collect<T extends Page>(
  token: CancellationToken, target: RouterMigrationParams["target"], reviewKey: string | undefined,
  read: (cursor: string | null, key: string | undefined) => Promise<T | Exclude<Response, Page> | null>,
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
    if (first.reviewKey !== result.reviewKey || first.targetRevision !== result.targetRevision
      || first.revision !== result.revision || first.projectKey !== result.projectKey
      || first.projectRootUri !== result.projectRootUri || first.documentVersion !== result.documentVersion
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
  const detail = await collect<RouterMigrationReview>(token, target, reviewKey, cursor =>
    lsp.getRouterMigration({ uri, documentVersion, target, reviewKey, siteId, page: { size: 50, cursor } }, token),
  row => row.id);
  if (detail.status === "review" && (!detail.rows.length || detail.rows.some(row => row.siteId !== siteId))) {
    return { status: "stale" } as const;
  }
  return detail;
}
