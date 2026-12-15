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

/** Repeated placements and URL roles often name the same declaration.
 * Reuse the digest and exact ranges only inside this managed read; callers
 * still authorize every use before projecting it. */
export function reviewLocations(ctx: ServerContext, operation: SemanticRuntimeLspOperation) {
  const files = new Map<string, {
    document: SourceDocument; contentRevision: string; spans: Map<string, ReviewLocation>;
  }>();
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
      file = { document, contentRevision: aureliaWorkspaceEditContentRevision(editorText), spans: new Map() };
      files.set(uri, file);
    }
    const { document, contentRevision, spans } = file;
    if (source && (!Number.isSafeInteger(source.start) || !Number.isSafeInteger(source.end))) return null;
    const key = source == null ? "" : `${source.start}:${source.end}`;
    const cached = spans.get(key);
    if (cached) return cached;
    const range = source == null ? null : semanticSourceRangeForDocument({
      kind: "project-review", label: filePath, path: filePath, start: source.start, end: source.end,
    }, document);
    if (source != null && range == null) return null;
    const location = { uri, range, documentVersion: document.snapshot.version, contentRevision };
    spans.set(key, location);
    return location;
  };
}
