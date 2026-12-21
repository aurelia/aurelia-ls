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

// Type displays can contain verbatim option or object literals. This is
// a view of types, not value inspection. Never derive types from these strings.
function display(type: string | null | undefined) {
  return type && type.length <= 120 && !/["'`\p{Cc}\p{Bidi_Control}]/u.test(type) ? type : null;
}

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
  const getter = bindingSpan(ctx.documentUris, write.getterSource ?? null);
  const setter = bindingSpan(ctx.documentUris, write.setterSource ?? null);
  const converter = bindingSpan(ctx.documentUris, write.converterSource ?? null);
  const fromView = bindingSpan(ctx.documentUris, write.fromViewSource ?? null);
  const spans = [site.binding, declaration, supplier, matcher, getter, setter, converter, fromView];
  const locate = await scope.locations(spans.flatMap(span => span ? [span.filePath] : []));
  const resolve = (span: typeof supplier) => {
    const result = locate(span);
    return result?.range && !ctx.presentations.inspect(result.uri)?.issue ? result : null;
  };
  const binding = resolve(site.binding);
  if (!binding || binding.documentVersion !== params.documentVersion) return { status: "stale" };
  const { control, direction, effect, summary, detail, sourceName, converters } = write;
  const destinationType = display(write.destinationType);
  const writeType = display(write.writeType);
  const valueLocation = resolve(supplier);
  const matcherLocation = resolve(matcher);
  const review = {
    uri, position, documentVersion: params.documentVersion,
    projectKey: scope.project.projectKey, projectRootUri: scope.project.projectRootUri,
    attribute: site.attribute, control, direction, effect, summary, detail, sourceName, converters,
    sourceType: display(write.sourceType), valueType: display(write.valueType),
    ...(writeType && { writeType }), ...(destinationType && { destinationType }),
    ...(write.fromView && { reverseMethod: write.fromView }), ...(write.mismatch && { mismatch: write.mismatch }),
    ...(write.controlText && { controlText: write.controlText }), ...(write.textWrite && { textWrite: write.textWrite }),
    binding, expression: resolve(site.expression), declaration: resolve(declaration),
    supplier: valueLocation, matcher: matcherLocation,
    getter: resolve(getter), setter: resolve(setter), converter: resolve(converter), fromView: resolve(fromView),
    ...(valueLocation && write.valueName && { valueName: write.valueName }),
    ...(matcherLocation && write.matcherName && { matcherName: write.matcherName }),
  };
  return { status: "review", ...review, evidenceKey: stableDigest({ review, revision: answer.analysisBasis.revision }) };
}
