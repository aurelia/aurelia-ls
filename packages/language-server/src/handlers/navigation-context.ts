import type { SemanticNavigationContext, SemanticNavigationLevel } from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import { navigationOffset, navigationSite } from "../mapping/navigation-site.js";
import type { NavigationContextParams, NavigationContextResponse, NavigationContextRow, NavigationLevel } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isScriptDocument, isTemplateDocument } from "../utils/document-kind.js";
import { stableDigest } from "../utils/stable-digest.js";
import { selectReviewProject } from "./review-project.js";
import { inventoryOutcome, routerOutcomePaths } from "./router-migration.js";

function* sourcePaths(context: SemanticNavigationContext) {
  for (const row of context.rows) {
    for (const source of [row.ownerSource, row.placementSource, row.registration]) {
      if (source) yield source.filePath;
    }
    for (const level of [...row.chain, row.origin, row.start, row.matched]) {
      if (level?.source) yield level.source.filePath;
    }
    yield* routerOutcomePaths(row.outcome);
  }
}

/** Inspect one live source. No comparison target, project, offset, or
 * destination supplied by the editor can influence the interpretation. */
export async function handleNavigationContext(
  ctx: ServerContext, params: NavigationContextParams, operation: SemanticRuntimeLspOperation,
): Promise<NavigationContextResponse> {
  const { uri, position, documentVersion } = params ?? {};
  if (typeof uri !== "string" || !uri || !Number.isSafeInteger(documentVersion)
    || !Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position.character)
    || position.line < 0 || position.character < 0
    || Object.keys(params).some(k => k !== "uri" && k !== "position" && k !== "documentVersion")
    || Object.keys(position).some(k => k !== "line" && k !== "character")) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Inspect Routing Context needs an open file, version and position.");
  }
  if (!isTemplateDocument(params) && !isScriptDocument(params)) return { status: "unavailable" };
  const scope = await selectReviewProject(ctx, params, operation);
  if (scope.status !== "ready") return scope;
  const { originDocument } = scope;
  if (navigationOffset(originDocument, position) == null) return { status: "stale" };

  const answer = await operation.navigationContext(originDocument.uri, position);
  if (String(answer.result) !== "answered" || !answer.analysisBasis?.revision || answer.page) return { status: "unavailable" };
  const { value } = answer;
  if (!value.selection && !value.source && !value.rows.length) return { status: "not-at-route", reason: value.reason };
  const site = navigationSite(value, ctx.documentUris, originDocument, position);
  if (!site) return { status: "stale" };

  const locate = await scope.locations([site.source.filePath, ...sourcePaths(value)]);
  const source = locate(site.source);
  const selection = locate(site.selection);
  if (!source?.range || !selection?.range || source.documentVersion !== documentVersion
    || selection.documentVersion !== documentVersion) return { status: "stale" };
  const level = ({ component, label, depth, source }: SemanticNavigationLevel): NavigationLevel => ({
    component, label, depth, source: locate(source),
  });
  const rows = value.rows.map((row): NavigationContextRow => ({
    owner: row.owner, ownerSource: locate(row.ownerSource),
    placement: row.placement, placementSource: locate(row.placementSource),
    activeProfile: row.activeProfile, installedVersion: row.installedVersion,
    registration: locate(row.registration), chain: row.chain.map(level),
    receiver: row.receiver, explicitContext: row.explicitContext, context: row.context,
    origin: row.origin && level(row.origin), start: row.start && level(row.start), matched: row.matched && level(row.matched),
    prefix: row.prefix, parentSteps: row.parentSteps, mode: row.mode, ancestor: row.ancestor,
    status: row.status, failureCode: row.failureCode, reason: row.reason, outcome: inventoryOutcome(row.outcome, locate),
  }));
  const review = {
    ...scope.project, uri, position, source, selection, text: site.text,
    kind: value.kind, operation: value.operation, rows, reason: value.reason, coverage: answer.coverage,
  };
  return {
    status: "review", ...review,
    evidenceKey: stableDigest({ review, revision: answer.analysisBasis.revision }),
  };
}
