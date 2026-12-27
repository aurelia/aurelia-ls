import type { CancellationToken, Position, ProviderResult, Range, TextDocument, WorkspaceEdit } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";
import type { GuardedNativeRename, ProtocolWorkspaceEdit } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import { refusalFor, showRenameRefusal, type Refusal } from "./rename-refusal.js";

type Location = Range | { range: Range; placeholder: string; selectionKey?: string; guardedNativeRename?: GuardedNativeRename };
interface Claim {
  readonly version: number;
  readonly current: () => boolean;
  readonly refusal?: Refusal;
  readonly selectionKey?: string;
  readonly guard?: GuardedNativeRename;
}

const changed = "The source or Aurelia workspace changed. Retry the rename.";

export function renamePositionKey(position: Position): string {
  return `${position.line}:${position.character}`;
}

/** Recheck the whole semantic plan, not just hashes of the files it would edit. */
export function assertRenamePlan(
  selectionKey: string | undefined, edit: ProtocolWorkspaceEdit, current: ProtocolWorkspaceEdit | null,
): void {
  const expected = edit.aureliaRename;
  if (!expected?.planKey || !expected.selectionKey || !current?.aureliaRename
    || (selectionKey != null && selectionKey !== expected.selectionKey)
    || current.aureliaRename.selectionKey !== expected.selectionKey || current.aureliaRename.planKey !== expected.planKey) {
    throw new Error("The rename plan or its project inputs changed. Review the rename again.");
  }
}

/**
 * VS Code's RenameSkeleton tries later providers on both undefined and rejectReason (including
 * thrown Errors). A declined Aurelia edit must not become a TS-only rename or HTML tag rename.
 * Claim the location during preparation and consume a refusal with an empty edit at execution.
 * No WorkspaceEdit is ever applied here: a successful provider returns its single plan to VS Code.
 */
export function nativeRenameBoundary(vscode: VscodeApi, ctx?: ClientContext) {
  // Another editor or command can prepare a different location while F2 still owns its
  // input. Only a completed prepare at the same position can supersede an abandoned one.
  const claims = new WeakMap<TextDocument, Map<string, Claim>>();
  const warn = (document: TextDocument, refusal: Refusal, newName?: string, remembered = false) => {
    // A failed notification must never release the native provider veto.
    void showRenameRefusal(vscode, ctx, document, refusal, { kind: "native", newName, remembered })
      .catch(() => ctx?.logger.warn("Could not display the Aurelia rename refusal."));
  };

  return {
    async prepare(
      document: TextDocument, position: Position, token: CancellationToken,
      current: () => boolean, work: () => ProviderResult<Location>,
    ): Promise<Location | undefined> {
      const version = document.version;
      const key = renamePositionKey(position);
      const remember = (claim: Claim) => {
        let locations = claims.get(document);
        if (!locations) claims.set(document, locations = new Map<string, Claim>());
        locations.set(key, claim);
      };
      try {
        const location = await work();
        if (token?.isCancellationRequested) return undefined;
        if (document.isClosed || document.version !== version) throw new Error(changed);
        if (location == null) {
          // A second consumer can probe the same position while F2 still owns its
          // widget. "No provider" during retirement is not a new semantic decision
          // about the old input. Keep its one-shot veto until submit or re-prepare.
          const previous = claims.get(document)?.get(key);
          if (previous && (previous.version !== version || previous.current())) claims.get(document)?.delete(key);
          return undefined;
        }
        if (!current()) throw new Error(changed);
        remember({ version, current, selectionKey: "selectionKey" in location ? location.selectionKey : undefined,
          guard: "guardedNativeRename" in location ? location.guardedNativeRename : undefined });
        return location;
      } catch (error) {
        if (token?.isCancellationRequested) return undefined;
        const refusal = refusalFor(error);
        remember({ version, current, refusal });
        warn(document, refusal);
        // Rejecting prepare lets the built-in provider skip Aurelia altogether. The local word
        // is only a UI anchor for the refusal, not authority to generate a replacement.
        return document.getWordRangeAtPosition(position)
          ?? { range: new vscode.Range(position, position), placeholder: "Rename unavailable" };
      }
    },
    async edits(
      document: TextDocument, position: Position, newName: string, token: CancellationToken,
      work: (selectionKey?: string, guard?: GuardedNativeRename) => ProviderResult<WorkspaceEdit>,
    ): Promise<WorkspaceEdit | null | undefined> {
      const key = renamePositionKey(position);
      const locations = claims.get(document);
      const claim = locations?.get(key);
      const version = document.version;
      try {
        if (token?.isCancellationRequested) return undefined;
        if (claim?.refusal != null) {
          // The old explanation still applies to that attempt. Its jump
          // belongs to the original editor and Worker, not a replacement.
          const refusal = document.version === claim.version && claim.current()
            ? claim.refusal : { ...claim.refusal, review: undefined };
          warn(document, refusal, newName, true);
          return new vscode.WorkspaceEdit();
        }
        if (claim && (claim.version !== version || !claim.current())) throw new Error(changed);
        const edit = await work(claim?.selectionKey, claim?.guard);
        if (token?.isCancellationRequested) return undefined;
        // Only a guarded selection can explicitly yield to TypeScript. Preserve
        // this null through the nested activation provider. Undefined is still
        // a lost claim, not permission to fall through.
        const handoff = claim?.guard != null && edit === null;
        if (document.isClosed || document.version !== version || (handoff && locations?.get(key) !== claim)
          || (claim && ((!handoff && edit == null) || !claim.current()))) {
          throw new Error(changed);
        }
        return handoff ? null : edit ?? undefined;
      } catch (error) {
        if (token?.isCancellationRequested) return undefined;
        warn(document, refusalFor(error), newName);
        return new vscode.WorkspaceEdit();
      } finally {
        if (claim && locations?.get(key) === claim && !token?.isCancellationRequested) locations.delete(key);
      }
    },
  };
}
