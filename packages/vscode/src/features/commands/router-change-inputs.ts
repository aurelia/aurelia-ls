import type { ReviewLocation } from "@aurelia-ls/language-server/protocol";
import { hasSynchronizedLanguage } from "../../client-languages.js";
import type { ClientContext } from "../../core/context.js";
import { sameDocumentUri } from "../../core/uri-identity.js";

/** An off-page file can affect every placement. A version guard on an already dirty
 * editor isn't enough if its language mode never sent that version to this Worker. */
export function unsynchronizedRouterInput(ctx: ClientContext, origin: string): string | null {
  const { vscode, languageClient } = ctx;
  const owner = languageClient.sessionForUri(origin);
  if (!owner) return null;
  for (const doc of vscode.workspace.textDocuments) {
    if (!doc.isDirty || doc.isClosed || doc.isUntitled || hasSynchronizedLanguage(doc)
      || !/\.(?:[cm]?[jt]sx?|html|jsonc?|css)$/iu.test(doc.uri.path)
      || languageClient.sessionForUri(doc.uri)?.client !== owner.client) continue;
    const name = vscode.workspace.asRelativePath(doc.uri, true);
    return `Aurelia cannot see unsaved changes in ${name} in this language mode. Save or discard them, or restore the source language, then recheck.`;
  }
  return null;
}

/** Applying a WorkspaceEdit to a closed target makes VS Code decode and normalize it.
 * A raw-byte hash alone cannot tell us whether this will move columns or rewrite unrelated lines. */
export async function verifyRouterEditorText(ctx: ClientContext, source: ReviewLocation): Promise<void> {
  const { vscode } = ctx;
  const uri = vscode.Uri.parse(source.uri, true);
  const name = vscode.workspace.asRelativePath(uri, true);
  const open = vscode.workspace.textDocuments.find(doc => sameDocumentUri(vscode, doc.uri, uri));
  // An existing dirty editor is already the submitted text authority. Do not compare
  // its unrelated unsaved edits against disk or force an implicit save.
  if (open?.isDirty) return;
  const bytes = await vscode.workspace.fs.readFile(uri);
  const utf16 = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le"
    : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : null;
  let decoded: string;
  try {
    decoded = new TextDecoder(utf16 ?? "utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`The encoding of ${name} is uncertain. Verify and save the text as UTF-8 before rechecking.`);
  }
  if (/\r(?!\n)/u.test(decoded) || (decoded.includes("\r\n") && /(?<!\r)\n/u.test(decoded))) {
    throw new Error(`${name} has mixed or unsupported line endings. Choose and save a consistent line ending before rechecking.`);
  }
  if (open) {
    if (open.getText() !== decoded) {
      throw new Error(`${name} differs from its saved text. Check the encoding and reopen or save before rechecking.`);
    }
    return;
  }

  // Check resource settings and language overrides before allowing the editor to
  // implicitly create the target model. A BOM, when present, must still round-trip.
  const languageId = /\.html$/iu.test(uri.path) ? "html"
    : /\.[cm]?tsx?$/iu.test(uri.path) ? "typescript" : "javascript";
  const languages = [languageId, ...(languageId === "html" ? ["aurelia-html"] : /x$/iu.test(uri.path) ? [languageId + "react"] : [])];
  const scopes = [uri, ...languages.map(languageId => ({ uri, languageId }))];
  for (const scope of scopes) {
    const settings = vscode.workspace.getConfiguration("files", scope);
    const encoding = settings.get<string>("encoding", "utf8").toLowerCase();
    if (settings.get<boolean>("autoGuessEncoding", false) || (encoding !== "utf8" && encoding !== "utf8bom")
      || decoded.includes("\0")) {
      throw new Error(`Open ${name} and verify the encoding before rechecking. A closed file may decode differently in VS Code.`);
    }
  }
}
