import { SemanticRuntimeAnswerResult } from "@aurelia-ls/semantic-runtime";
import { ErrorCodes, ResponseError } from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import { bindingSpan, formSite } from "../mapping/form-hover.js";
import { navigationOffset } from "../mapping/navigation-site.js";
import type { BindingInspectionResponse, CursorReviewParams } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isScriptDocument, isTemplateDocument } from "../utils/document-kind.js";
import { stableDigest } from "../utils/stable-digest.js";
import { selectReviewProject } from "./review-project.js";

export async function inspectBinding(
  ctx: ServerContext, params: CursorReviewParams, operation: SemanticRuntimeLspOperation,
): Promise<BindingInspectionResponse> {
  const { uri, position } = params ?? {};
  if (typeof uri !== "string" || !uri || !Number.isSafeInteger(params?.documentVersion)
    || !Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position.character)
    || position.line < 0 || position.character < 0
    || Object.keys(params).some(k => k !== "uri" && k !== "position" && k !== "documentVersion")
    || Object.keys(position).some(k => k !== "line" && k !== "character")) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Inspect Binding needs an open file, version and position.");
  }
  if (!isTemplateDocument(params) && !isScriptDocument(params)) return { status: "unavailable" };
  const scope = await selectReviewProject(ctx, params, operation);
  if (scope.status !== "ready") return scope;
  const { originDocument } = scope;
  if (navigationOffset(originDocument, position) == null) return { status: "stale" };
  const answer = await operation.templateCursorInfo(originDocument.uri, position);
  if (answer.result !== SemanticRuntimeAnswerResult.Answered || !answer.analysisBasis?.revision || answer.page) {
    return { status: "unavailable" };
  }
  const write = answer.value.formWrite;
  if (!write) return { status: "not-at-binding" };
  const site = formSite(write, ctx.documentUris, originDocument, position);
  if (!site) return { status: "stale" };

  const supplier = bindingSpan(ctx.documentUris, write.valueSource);
  const matcher = bindingSpan(ctx.documentUris, write.matcherSource);
  const declaration = bindingSpan(ctx.documentUris, write.declarationSource);
  const locate = await scope.locations([site.binding, declaration, supplier, matcher].flatMap(span => span ? [span.filePath] : []));
  const resolve = (span: typeof supplier) => {
    const result = locate(span);
    return result?.range && !ctx.presentations.inspect(result.uri)?.issue ? result : null;
  };
  const binding = resolve(site.binding);
  if (!binding || binding.documentVersion !== params.documentVersion) return { status: "stale" };
  const { control, direction, effect, summary, detail, sourceName, sourceType, valueType, converters } = write;
  const valueLocation = resolve(supplier);
  const matcherLocation = resolve(matcher);
  const review = {
    uri, position, documentVersion: params.documentVersion,
    projectKey: scope.project.projectKey, projectRootUri: scope.project.projectRootUri,
    attribute: site.attribute, control, direction, effect, summary, detail, sourceName, sourceType, valueType, converters,
    binding, expression: resolve(site.expression), declaration: resolve(declaration),
    supplier: valueLocation, matcher: matcherLocation,
    ...(valueLocation && write.valueName && { valueName: write.valueName }),
    ...(matcherLocation && write.matcherName && { matcherName: write.matcherName }),
  };
  return { status: "review", ...review, evidenceKey: stableDigest({ review, revision: answer.analysisBasis.revision }) };
}
