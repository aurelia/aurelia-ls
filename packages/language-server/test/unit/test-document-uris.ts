import path from "node:path";
import { OpenDocumentSourceTextOverlay, type EditorPresentations } from "../../src/runtime/open-document-source-text-overlay.js";
import { pathToFileURL } from "node:url";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";

export function emptyPresentations(uris: WorkspaceDocumentUris): EditorPresentations {
  return new OpenDocumentSourceTextOverlay({
    all: () => [], get: () => undefined,
    onDidOpen: () => {}, onDidChangeContent: () => {}, onDidClose: () => {},
  }, uris);
}

export function testWorkspaceDocumentUris(workspaceRoot: string): WorkspaceDocumentUris {
  const documentUris = new WorkspaceDocumentUris();
  documentUris.configure(pathToFileURL(path.resolve(workspaceRoot)).toString());
  return documentUris;
}
