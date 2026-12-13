import type { CancellationToken, Position, ProviderResult, Range, TextDocument, WorkspaceEdit } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";

type Location = Range | { range: Range; placeholder: string };
interface Claim {
  readonly position: Position;
  readonly version: number;
  readonly current: () => boolean;
  readonly refusal?: string;
}

const changed = "The source or Aurelia workspace changed. Retry the rename.";

/**
 * VS Code's RenameSkeleton tries later providers on both undefined and rejectReason (including
 * thrown Errors). A declined Aurelia edit must not become a TS-only rename or HTML tag rename.
 * Claim the location during preparation and consume a refusal with an empty edit at execution.
 * No WorkspaceEdit is ever applied here: a successful provider returns its single plan to VS Code.
 */
export function nativeRenameBoundary(vscode: VscodeApi) {
  const claims = new WeakMap<TextDocument, Claim>();
  const warn = (message: string) => {
    void vscode.window.showWarningMessage(`Aurelia rename blocked: ${message}`);
  };

  return {
    async prepare(
      document: TextDocument, position: Position, token: CancellationToken,
      current: () => boolean, work: () => ProviderResult<Location>,
    ): Promise<Location | undefined> {
      const version = document.version;
      claims.delete(document);
      try {
        const location = await work();
        if (token?.isCancellationRequested || location == null) return undefined;
        if (document.isClosed || document.version !== version || !current()) throw new Error(changed);
        claims.set(document, { position, version, current });
        return location;
      } catch (error) {
        if (token?.isCancellationRequested) return undefined;
        const refusal = error instanceof Error ? error.message : String(error);
        claims.set(document, { position, version, current, refusal });
        warn(refusal);
        // Rejecting prepare lets the built-in provider skip Aurelia altogether. The local word
        // is only a UI anchor for the refusal, not authority to generate a replacement.
        return document.getWordRangeAtPosition(position)
          ?? { range: new vscode.Range(position, position), placeholder: "Rename unavailable" };
      }
    },
    async edits(
      document: TextDocument, position: Position, token: CancellationToken,
      work: () => ProviderResult<WorkspaceEdit>,
    ): Promise<WorkspaceEdit | undefined> {
      const prepared = claims.get(document);
      const claim = prepared?.position.line === position.line && prepared.position.character === position.character
        ? prepared : null;
      const version = document.version;
      try {
        if (token?.isCancellationRequested) return undefined;
        if (claim?.refusal) throw new Error(claim.refusal);
        if (claim && (claim.version !== version || !claim.current())) throw new Error(changed);
        const edit = await work();
        if (token?.isCancellationRequested) return undefined;
        if (document.isClosed || document.version !== version || (claim && (edit == null || !claim.current()))) {
          throw new Error(changed);
        }
        return edit ?? undefined;
      } catch (error) {
        if (token?.isCancellationRequested) return undefined;
        warn(error instanceof Error ? error.message : String(error));
        return new vscode.WorkspaceEdit();
      }
    },
  };
}
