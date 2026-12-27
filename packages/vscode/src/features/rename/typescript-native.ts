import type { Disposable, Position, TextDocument } from "vscode";
import { AureliaSemanticSessionState } from "../../client-core.js";
import { SCRIPT_LANGUAGE_IDS } from "../../client-languages.js";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";

type Method = "textDocument/prepareRename" | "textDocument/rename";
type Request = {
  readonly params: {
    readonly textDocument: { readonly uri: string };
    readonly position: { readonly line: number; readonly character: number };
    readonly newName?: unknown;
  };
};
type NativeApi = {
  registerLspMiddleware?(
    method: Method,
    transform: (result: unknown, request: Request) => Promise<unknown>,
  ): Disposable;
};

function isScript(document: TextDocument): boolean {
  return document.uri.scheme === "file" && SCRIPT_LANGUAGE_IDS.has(document.languageId) && !document.isClosed;
}

/**
 * VS Code uses the first provider that prepares a rename. The separately
 * installed native TypeScript extension can register after us, at which
 * point it would rename only the TS occurrences of a template member.
 * Ask that provider to yield, never to synthesize or apply an Aurelia edit.
 */
export function coordinateNativeTypeScriptRename(
  ctx: ClientContext,
  own: OwnContribution,
  isNativeOnly: (document: TextDocument, position: Position, newName?: string) => Promise<boolean>,
): void {
  const { vscode, languageClient } = ctx;
  const extension = vscode.extensions?.getExtension<NativeApi | undefined>("TypeScriptTeam.native-preview");
  if (!extension) return;

  let disposed = false;
  const hooks: Disposable[] = [];
  own({ dispose() {
    disposed = true;
    for (const hook of hooks.splice(0)) hook.dispose();
  } });

  function intercept(method: Method) {
    return async (result: unknown, { params }: Request) => {
      if (disposed || result == null || !params?.textDocument?.uri || !params.position) return result;
      const { uri } = params.textDocument;
      const document = vscode.workspace.textDocuments.find(open =>
        isScript(open) && sameDocumentUri(vscode, open.uri, uri));
      if (!document) return result;
      const state = languageClient.semanticSessionStateForUri(document.uri);
      if (state === AureliaSemanticSessionState.Unowned || state === AureliaSemanticSessionState.Unavailable) return result;
      // The native client treats defaultBehavior as an absent location, but
      // treats null at prepare time as a rejection. Direct edits yield null.
      const defer = method === "textDocument/prepareRename" ? { defaultBehavior: true } : null;
      const owner = languageClient.sessionForUri(document.uri);
      if (!owner || state !== AureliaSemanticSessionState.Active) return defer;
      const { version, languageId } = document;
      const { client, incarnation } = owner;
      try {
        const { line, character } = params.position;
        // A new name can capture an untouched template read even when the
        // old name has no uses. A prepare verdict cannot authorize that edit.
        let newName: string | undefined;
        if (method === "textDocument/rename") {
          if (typeof params.newName !== "string" || !params.newName.trim()) return defer;
          newName = params.newName;
        }
        const nativeOnly = await isNativeOnly(document, new vscode.Position(line, character), newName);
        const current = languageClient.sessionForUri(document.uri);
        // Keep native ranges (including quoted names) only after a current
        // not-applicable result. The ordinary Aurelia provider does its own
        // prepare, refusal and transaction checks on the actual F2 request.
        if (nativeOnly && !document.isClosed && version === document.version && languageId === document.languageId
          && languageClient.semanticSessionStateForUri(document.uri) === AureliaSemanticSessionState.Active
          && current?.client === client && current.incarnation === incarnation) return result;
      } catch {
        // Throwing from middleware would restore the partial native answer.
      }
      return defer;
    };
  }

  const attach = async () => {
    const unavailable = () => ctx.logger.warn(
      "Native TypeScript rename integration unavailable. Use Aurelia: Preview Rename for cross-file edits.",
    );
    try {
      const api = extension.isActive ? extension.exports : await extension.activate();
      if (disposed || !api) return;
      if (typeof api.registerLspMiddleware !== "function") {
        unavailable();
        return;
      }
      let incomplete = false;
      for (const method of ["textDocument/prepareRename", "textDocument/rename"] as const) {
        try {
          hooks.push(api.registerLspMiddleware(method, intercept(method)));
        } catch {
          // Middleware support is per method; keep any supported protection.
          incomplete = true;
        }
      }
      if (incomplete) unavailable();
    } catch {
      if (!disposed) unavailable();
    }
  };

  // Only wait on activation when a script triggers it anyway. In particular
  // do not start a TypeScript server just because an HTML file opened.
  if (extension.isActive || vscode.workspace.textDocuments.some(isScript)) void attach();
  else {
    const listener = vscode.workspace.onDidOpenTextDocument(document => {
      if (!isScript(document)) return;
      listener.dispose();
      void attach();
    });
    hooks.push(listener);
  }
}
