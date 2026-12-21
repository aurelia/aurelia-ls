import { semanticExactSourceReference, type SemanticFormWrite, type SemanticSourceReference } from "@aurelia-ls/semantic-runtime";
import type { Hover, Position, Range } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { ActiveFormProjection } from "../protocol.js";
import type { WorkspaceDocumentUris } from "../utils/document-uri.js";
import { renderHoverCard, type HoverCard } from "./hover-card.js";
import { navigationOffset } from "./navigation-site.js";
import { semanticSourceReferenceFilePath } from "./source-locations.js";

export function bindingSpan(uris: WorkspaceDocumentUris, source: SemanticSourceReference | null) {
  const exact = semanticExactSourceReference(source);
  if (exact?.start == null || exact.end == null || !Number.isSafeInteger(exact.start)
    || !Number.isSafeInteger(exact.end) || exact.start < 0 || exact.end <= exact.start) return null;
  const filePath = semanticSourceReferenceFilePath(exact, uris);
  return filePath ? { filePath, start: exact.start, end: exact.end } : null;
}

/** Recheck the producer's selected occurrence, not a textual search for
 * "checked" or another reference to the receiving property. */
export function formSite(
  write: SemanticFormWrite, uris: WorkspaceDocumentUris, document: TextDocument, position: Position,
) {
  const binding = bindingSpan(uris, write.bindingSource);
  const expression = bindingSpan(uris, write.expressionSource);
  const offset = navigationOffset(document, position);
  if (!binding || offset == null || !uris.sameDocument(binding.filePath, document.uri)) return null;
  const text = document.getText();
  if (binding.end > text.length || expression && (!uris.sameDocument(expression.filePath, document.uri)
    || expression.end > text.length)) return null;
  const target = binding.start <= offset && offset < binding.end;
  const selected = target ? binding : expression;
  if (!selected || offset < selected.start || offset >= selected.end) return null;
  return {
    write, binding, expression, target, offset, attribute: text.slice(binding.start, binding.end),
    range: { start: document.positionAt(selected.start), end: document.positionAt(selected.end) },
  };
}

export function formHover(
  site: NonNullable<ReturnType<typeof formSite>>,
  existing?: { card: HoverCard; markdown: string; range: Range },
): (Hover & ActiveFormProjection) | null {
  // Only augment the selected identity; never replace a warning or move
  // a member hover onto a larger expression (e.g. its converter).
  if (existing?.card.status) return null;
  const range = existing?.range ?? site.range;
  const { identity, context = [] } = existing?.card ?? {};
  // Keep the command identity, scope relationship and especially a
  // deprecation before considering optional docs or the command cue.
  const important = context.filter(line => line.priority !== "tertiary");
  if (important.length >= 2) return null;
  const cue = { prefix: "With the text cursor here: F1 ·", value: "Aurelia: Inspect Binding" };
  const value = renderHoverCard({
    identity: identity ?? { language: "html", authored: site.attribute },
    separateContextLines: true,
    context: !context.length ? [{ prefix: site.write.summary }, { ...cue, priority: "tertiary" }] : [
      ...important,
      { prefix: site.write.summary, tertiary: cue },
      ...context.filter(line => line.priority === "tertiary"),
    ],
  });
  if (!value) return null;
  return {
    aureliaFormWrite: true,
    ...(existing && { aureliaBindingMarkdown: existing.markdown }),
    range, contents: { kind: "markdown", value },
  };
}
