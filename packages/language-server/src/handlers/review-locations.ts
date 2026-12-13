import type { ServerContext } from "../context.js";
import { semanticSourceRangeForDocument } from "../mapping/source-locations.js";
import { aureliaWorkspaceEditContentRevision, type ReviewLocation } from "../protocol.js";
import type { SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import type { SourceDocument } from "../runtime/source-document.js";

export interface ReviewSpan {
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
}

/** Reuse one editor-visible digest per source, never across managed operations. */
export function reviewLocations(ctx: ServerContext, operation: SemanticRuntimeLspOperation) {
  const files = new Map<string, { document: SourceDocument; contentRevision: string }>();
  return (source: ReviewSpan | null, filePath = source?.filePath): ReviewLocation | null => {
    if (filePath == null) return null;
    const uri = ctx.documentUris.uriForHostPath(filePath);
    if (!ctx.ownsDocument(uri)) return null;
    let file = files.get(uri);
    if (file == null) {
      const document = operation.documents.lookupReadableDocument(uri);
      if (document == null) return null;
      // Closed snapshots include the file BOM, but the client will open the decoded editor text.
      const editorText = document.getText({
        start: { line: 0, character: 0 }, end: document.positionAt(document.snapshot.text.length),
      });
      file = { document, contentRevision: aureliaWorkspaceEditContentRevision(editorText) };
      files.set(uri, file);
    }
    const { document, contentRevision } = file;
    const range = source == null ? null : semanticSourceRangeForDocument({
      kind: "project-review", label: filePath, path: filePath, start: source.start, end: source.end,
    }, document);
    if (source != null && range == null) return null;
    return { uri, range, documentVersion: document.snapshot.version, contentRevision };
  };
}
