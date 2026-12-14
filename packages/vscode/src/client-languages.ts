import type { TextDocument, WorkspaceFolder } from "vscode";
import type { LanguageClientOptions } from "vscode-languageclient/node";

export const SCRIPT_LANGUAGE_IDS: ReadonlySet<string> = new Set([
  "typescript", "typescriptreact", "javascript", "javascriptreact",
]);
export const TEMPLATE_LANGUAGE_IDS: ReadonlySet<string> = new Set(["html", "aurelia-html"]);

const sourceLanguages = new Set([...TEMPLATE_LANGUAGE_IDS, ...SCRIPT_LANGUAGE_IDS, "css"]);
const configLanguages = new Set(["jsonc", "json"]);
const configFile = "aurelia.project.json";

/** Check only the current language of a URI already selected for this client's pull. */
export function hasSynchronizedLanguage(document: TextDocument): boolean {
  return sourceLanguages.has(document.languageId)
    || (configLanguages.has(document.languageId) && document.uri.path.endsWith(`/${configFile}`));
}

export function workspaceDocumentSelector(folder: WorkspaceFolder): LanguageClientOptions["documentSelector"] {
  // The client converts these protocol filters to VS Code RelativePatterns before registration.
  const baseUri = folder.uri.toString();
  const scheme = folder.uri.scheme;
  return [
    ...[...sourceLanguages].map(language => ({ scheme, language, pattern: { baseUri, pattern: "**/*" } })),
    ...[...configLanguages].map(language => ({ scheme, language, pattern: { baseUri, pattern: `**/${configFile}` } })),
  ];
}
