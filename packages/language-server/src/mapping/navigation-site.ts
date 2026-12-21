import type { SemanticNavigationContext } from "@aurelia-ls/semantic-runtime";
import type { Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { WorkspaceDocumentUris } from "../utils/document-uri.js";

/** TextDocument.offsetAt normally clamps an invalid line or character.
 * An explicit selection must never slide onto the last route in a file. */
export function navigationOffset(document: TextDocument, position: Position): number | null {
  if (!Number.isSafeInteger(position?.line) || !Number.isSafeInteger(position.character)
    || position.line < 0 || position.character < 0) return null;
  const offset = document.offsetAt(position);
  const point = document.positionAt(offset);
  return point.line === position.line && point.character === position.character ? offset : null;
}

/** Hover and inspection share the same exact, half-open authored selection.
 * Check the whole operation too: the same literal can occur twice with
 * different receivers, options and therefore different destinations. */
export function navigationSite(
  value: SemanticNavigationContext,
  uris: WorkspaceDocumentUris,
  document: TextDocument,
  position: Position,
) {
  const { source, selection, text } = value;
  if (!source || !selection || !text
    || !uris.sameDocument(source.filePath, document.uri)
    || !uris.sameDocument(selection.filePath, document.uri)
    || ![source.start, source.end, selection.start, selection.end].every(Number.isSafeInteger)
    || source.start < 0 || selection.start < source.start || selection.end > source.end) return null;
  const offset = navigationOffset(document, position);
  if (offset == null || offset < selection.start || offset >= selection.end) return null;
  const input = document.getText();
  if (source.end > input.length || input.slice(source.start, source.end) !== text) return null;
  return {
    source, selection, text, offset, token: input.slice(selection.start, selection.end),
    range: { start: document.positionAt(selection.start), end: document.positionAt(selection.end) },
  };
}

export type NavigationSite = NonNullable<ReturnType<typeof navigationSite>>;
