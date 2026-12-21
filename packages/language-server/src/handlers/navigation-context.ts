import {
  hookParameterContrast, navigationLookupOpen, SemanticRuntimeAnswerCoverage, SemanticRuntimeAnswerSelection,
  type SemanticNavigationContext, type SemanticNavigationLevel, type SemanticTemplateCursorInfoResult,
} from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError, type LocationLink, type Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { ServerContext } from "../context.js";
import { navigationOffset, navigationSite } from "../mapping/navigation-site.js";
import type {
  ActiveNavigationProjection, NavigationContextParams, NavigationContextResponse, NavigationContextRow,
  NavigationLevel, NavigationParameterIncoming, NavigationReader,
} from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isScriptDocument, isTemplateDocument } from "../utils/document-kind.js";
import { stableDigest } from "../utils/stable-digest.js";
import type { ReviewSpan } from "./review-locations.js";
import { selectReviewProject } from "./review-project.js";
import { inventoryOutcome, routerOutcomePaths } from "./router-migration.js";

type Row = SemanticNavigationContext["rows"][number];

function* sourcePaths({ rows, reader }: SemanticNavigationContext) {
  function* placement(row: Row) {
    for (const source of [row.ownerSource, row.placementSource, row.registration]) {
      if (source) yield source.filePath;
    }
    for (const level of [...row.chain, row.origin, row.start, row.matched]) {
      if (level?.source) yield level.source.filePath;
    }
    yield* routerOutcomePaths(row.outcome);
    if (row.parameters) {
      for (const level of row.parameters.chain) if (level.source) yield level.source.filePath;
      for (const read of row.parameters.reads) yield read.source.filePath;
    }
  }
  for (const row of rows) yield* placement(row);
  if (!reader) return;
  yield reader.read.source.filePath;
  for (const owner of reader.owners) {
    if (owner.registration) yield owner.registration.filePath;
    for (const level of owner.chain) if (level.source) yield level.source.filePath;
  }
  for (const input of reader.incoming ?? []) {
    yield input.source.filePath;
    yield input.read.source.filePath;
    yield* placement(input.row);
  }
}

/** Only fill an absent HTML definition. A path is not a declaration;
 * use the proved active placement's destination, not an href, a fallback
 * route, a comparison or another app's similarly named registration. */
export async function parentRouteDefinition(
  ctx: ServerContext, operation: SemanticRuntimeLspOperation, document: TextDocument,
  position: Position, cursor: SemanticTemplateCursorInfoResult,
): Promise<(LocationLink & ActiveNavigationProjection)[] | null> {
  const value = cursor.navigationContext;
  if (!value || value.kind !== "template" || value.operation !== "load" || value.reason
    || value.rows.length !== 1 || cursor.html.attributeName !== "load"
    || cursor.selectedExpression || cursor.selectedMember
    // A literal load still has a primary path/route bindable. The
    // attribute name, other bindables and commands are not this operand.
    || (cursor.selectedBindable && cursor.selectedBindable.usagePresentationKind !== "resource-primary")) return null;
  const row = value.rows[0]!;
  const target = row.outcome?.destination;
  if (row.prefix !== "parent" || row.explicitContext || row.status !== "planned" || row.reason
    || !row.origin || !row.start || !row.matched || !row.activeProfile
    || !target?.declaration || (target.match !== "path" && target.match !== "id")) return null;
  const site = navigationSite(value, ctx.documentUris, document, position);
  if (!site || !site.token.startsWith("../")) return null;
  const scope = await selectReviewProject(ctx, { uri: document.uri, documentVersion: document.version }, operation);
  if (scope.status !== "ready") return null;
  const locate = await scope.locations([target.declaration.filePath]);
  const source = locate(target.declaration);
  if (!source?.range || ctx.presentations.inspect(source.uri)?.issue) return null;
  return [{
    aureliaNavigation: true, originSelectionRange: site.range,
    targetUri: source.uri, targetRange: source.range, targetSelectionRange: source.range,
  }];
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

  // Inspect asks for incoming examples. Automatic hover must not search
  // the app for links on every parameter reader.
  const answer = await operation.navigationContext(originDocument.uri, position, true);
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
  const located = <T extends { readonly source: ReviewSpan | null }>({ source, ...rest }: T) =>
    ({ ...rest, source: locate(source) });
  // A full operation is evidence, not necessarily a re-inspectable token.
  // Never substitute its first or last character for an absent selection.
  const inside = (source: ReviewSpan, token?: ReviewSpan) =>
    token && source.filePath === token.filePath && source.start <= token.start && token.start < token.end && token.end <= source.end
      ? locate(token) : null;
  const locatedRead = <T extends { readonly source: ReviewSpan; readonly method?: ReviewSpan }>({ source, method, ...rest }: T) =>
    ({ ...rest, source: locate(source), method: inside(source, method) });
  const placement = (row: Row): NavigationContextRow => ({
    owner: row.owner, ownerSource: locate(row.ownerSource),
    placement: row.placement, placementSource: locate(row.placementSource),
    activeProfile: row.activeProfile, installedVersion: row.installedVersion,
    registration: locate(row.registration), chain: row.chain.map(level),
    receiver: row.receiver, explicitContext: row.explicitContext, context: row.context,
    origin: row.origin && level(row.origin), start: row.start && level(row.start), matched: row.matched && level(row.matched),
    prefix: row.prefix, parentSteps: row.parentSteps, mode: row.mode, ancestor: row.ancestor,
    status: row.status, failureCode: row.failureCode, reason: row.reason, outcome: inventoryOutcome(row.outcome, locate),
    ...(row.parameters && { parameters: {
      query: row.parameters.query, reason: row.parameters.reason,
      contrast: row.status === "planned" ? hookParameterContrast(row.parameters) ?? undefined : undefined,
      chain: row.parameters.chain.map(located), reads: row.parameters.reads.map(locatedRead),
    } }),
  });

  let reader: NavigationReader | undefined;
  let coverage = answer.coverage;
  if (value.reader) {
    const { read, owners, key, incoming } = value.reader;
    const examples: NavigationParameterIncoming[] = [];
    let reason = value.reader.reason;
    for (const input of incoming ?? []) {
      const location = locate(input.source);
      // A reverse edge is not permission to show another project's text.
      // Protect the complete example, not just its jump.
      if (!location?.range || ctx.presentations.inspect(location.uri)?.issue) {
        coverage = SemanticRuntimeAnswerCoverage.Open;
        continue;
      }
      const document = operation.documents.lookupReadableDocument(location.uri);
      if (!input.text || document?.getText(location.range) !== input.text) return { status: "stale" };
      examples.push({
        source: location, selection: inside(input.source, input.selection),
        text: input.text, operation: input.operation, kind: input.kind,
        row: placement(input.row), read: locatedRead(input.read),
      });
    }
    if (incoming && incoming.length !== examples.length) {
      reason = [reason, "Some incoming sources could not be verified in this project."].filter(Boolean).join(" ");
    }
    reader = {
      key, read: locatedRead(read), incoming: incoming ? examples : null, reason,
      owners: owners.map(({ registration, chain, ...owner }) => ({
        ...owner, registration: locate(registration), chain: chain.map(located),
      })),
    };
  }
  // A parameter may be unsettled while the dispatch is closed. Don't
  // promote an ambiguous or incomplete lookup just to enable comparison.
  const lookupCoverage = !reader && value.rows.some(row => row.parameters)
    ? navigationLookupOpen(value)
      || (coverage !== SemanticRuntimeAnswerCoverage.Complete && answer.selection !== SemanticRuntimeAnswerSelection.Exact)
      ? "open" as const : "complete" as const
    : undefined;
  const review = {
    ...scope.project, uri, position, source, selection, text: site.text,
    ...(lookupCoverage && { lookupCoverage }),
    kind: value.kind, operation: value.operation, rows: value.rows.map(placement),
    ...(reader && { reader }), reason: value.reason, coverage,
  };
  return {
    status: "review", ...review,
    evidenceKey: stableDigest({ review, revision: answer.analysisBasis.revision }),
  };
}
