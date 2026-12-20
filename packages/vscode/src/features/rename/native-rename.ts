import type { CancellationToken, Position, ProviderResult, Range, TextDocument, WorkspaceEdit } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";
import type { ProtocolWorkspaceEdit, RenameCandidateRefusalData } from "@aurelia-ls/language-server/protocol";

type Location = Range | { range: Range; placeholder: string; selectionKey?: string };
interface Refusal {
  readonly detail: string;
  readonly uncertainBinding?: "<let>" | "event listener";
  readonly subject?: string;
  readonly cause?: string;
}
interface Claim {
  readonly version: number;
  readonly current: () => boolean;
  readonly refusal?: Refusal;
  readonly selectionKey?: string;
}

const changed = "The source or Aurelia workspace changed. Retry the rename.";

function refusalFor(error: unknown): Refusal {
  const detail = error instanceof Error ? error.message : String(error);
  if (!(error instanceof Error) || !("data" in error) || !error.data || typeof error.data !== "object") {
    return { detail };
  }
  // Only use labels supplied by a semantic rename refusal. Other requests
  // (including stale checks and edit validation) may also throw errors with data.
  const data = error.data as Partial<RenameCandidateRefusalData> & { status?: unknown };
  const template = Array.isArray(data.candidates) && Array.isArray(data.mappingFailures);
  if (!template && data.status !== "blocked" && data.status !== "refused") return { detail };
  const subject = data.selectedMemberName;
  if (data.reason === "unresolved-candidates"
    && (data.editBlocker === "let-target-unverified" || data.editBlocker === "listener-target-unverified")) {
    return { detail, subject: typeof subject === "string" ? subject : undefined,
      uncertainBinding: data.editBlocker === "let-target-unverified" ? "<let>" : "event listener" };
  }
  if (typeof subject !== "string" || !subject) return { detail };
  switch (data.reason) {
    case "source-not-editable":
      // Other branches include an unverified token or an affected *use* outside the project.
      if (template && data.editBlocker === "resource-declaration-not-editable") {
        return { detail, subject, cause: "declaration outside edit scope" };
      }
      break;
    case "name-conflict": return { detail, subject, cause: "name conflict" };
    case "invalid-new-name": return { detail, subject, cause: "invalid new name" };
    case "unresolved-candidates": return { detail, subject, cause: "unresolved references" };
    case "incomplete-template-coverage": return { detail, subject, cause: "incomplete template analysis" };
  }
  return { detail, subject };
}

function warning(refusal: Refusal, file: string, newName?: string, remembered = false): string {
  const { subject, cause, detail } = refusal;
  const to = newName == null ? "" : ` to “${newName}”`;
  if (refusal.uncertainBinding) {
    // VS Code can keep this warning visible through a successful retry.
    // Lead with the specific attempt, even before expanding a clipped toast.
    const source = subject ? `“${subject}” in ${file}` : file;
    const headline = newName == null
      ? `First check: uncertain ${refusal.uncertainBinding}. Rename blocked for ${source}.`
      : `No rename${to}: uncertain ${refusal.uncertainBinding}${remembered ? " (first check)" : ""}. Source: ${source}.`;
    return `${headline} Run Aurelia: Review Framework Version. ${detail}`;
  }
  if (!subject) {
    return `Aurelia rename blocked${to} in ${file}: ${remembered ? "Earlier check: " : ""}${detail}`;
  }
  // A submitted veto is about this attempt. We did not reanalyze the declaration.
  const headline = remembered
    ? `No rename${to}: “${subject}” blocked at first check.`
    : `Cannot rename “${subject}”${to}${cause ? `: ${cause}` : ""}.`;
  return `${headline} Aurelia · ${file}: ${detail}`;
}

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
export function nativeRenameBoundary(vscode: VscodeApi) {
  // Another editor or command can prepare a different location while F2 still owns its
  // input. Only a completed prepare at the same position can supersede an abandoned one.
  const claims = new WeakMap<TextDocument, Map<string, Claim>>();
  const warn = (document: TextDocument, refusal: Refusal, newName?: string, remembered = false) => {
    const file = document.uri.path.split("/").at(-1) || document.uri.toString();
    void vscode.window.showWarningMessage(warning(refusal, file, newName, remembered));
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
        remember({ version, current, selectionKey: "selectionKey" in location ? location.selectionKey : undefined });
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
      work: (selectionKey?: string) => ProviderResult<WorkspaceEdit>,
    ): Promise<WorkspaceEdit | undefined> {
      const key = renamePositionKey(position);
      const locations = claims.get(document);
      const claim = locations?.get(key);
      const version = document.version;
      try {
        if (token?.isCancellationRequested) return undefined;
        if (claim?.refusal != null) {
          warn(document, claim.refusal, newName, true);
          return new vscode.WorkspaceEdit();
        }
        if (claim && (claim.version !== version || !claim.current())) throw new Error(changed);
        const edit = await work(claim?.selectionKey);
        if (token?.isCancellationRequested) return undefined;
        if (document.isClosed || document.version !== version || (claim && (edit == null || !claim.current()))) {
          throw new Error(changed);
        }
        return edit ?? undefined;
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
