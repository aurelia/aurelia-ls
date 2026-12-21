import type { CancellationToken, TextDocument } from "vscode";
import type { RenameCandidateRefusalData, RenameFromTsResponse, RenameReview } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import type { VscodeApi } from "../../vscode-api.js";
import { projectReviewSession } from "../commands/project-review.js";

export function scriptRenameFailure(response: Extract<RenameFromTsResponse, { status: "blocked" | "refused" }>): Error {
  const base = response.message || `Aurelia cross-domain rename ${response.status}: ${response.reason}`;
  // Older peers have no review. Preserve their only location evidence.
  const candidates = response.review ? [] : response.candidates ?? [];
  const locations = candidates.map((candidate) =>
    `${candidate.uri}:${candidate.range.start.line + 1}:${candidate.range.start.character + 1} (${candidate.reason})`
  ).join(", ");
  // Carry the same semantic identity as the template provider's RequestFailed.data.
  const message = locations ? `${base} Unresolved authored locations: ${locations}` : base;
  return Object.assign(new Error(message), { data: response });
}

function fallbackWarning(refusal: Refusal, file: string, note: string, newName?: string, remembered = false): string {
  const { subject, cause, detail } = refusal;
  const to = newName == null ? "" : ` to “${newName}”`;
  if (refusal.uncertainBinding) {
    // VS Code can keep this warning visible through a successful retry.
    // Lead with the specific attempt, even before expanding a clipped toast.
    const source = subject ? `“${subject}” in ${file}` : file;
    const headline = newName == null
      ? `First check: uncertain ${refusal.uncertainBinding}. Rename blocked for ${source}.`
      : `No rename${to}: uncertain ${refusal.uncertainBinding}${remembered ? " (first check)" : ""}. Source: ${source}.`;
    return `${headline}${note} Run Aurelia: Review Framework Version. ${detail}`;
  }
  if (!subject) {
    return `Aurelia rename blocked${to} in ${file}.${note} ${remembered ? "Earlier check: " : ""}${detail}`;
  }
  // A submitted veto is about this attempt. We did not reanalyze the declaration.
  const headline = remembered
    ? `No rename${to}: “${subject}” blocked at first check.`
    : `Cannot rename “${subject}”${to}${cause ? `: ${cause}` : ""}.`;
  return `${headline}${note} Aurelia · ${file}: ${detail}`;
}

export interface Refusal {
  readonly detail: string;
  readonly uncertainBinding?: "<let>" | "event listener";
  readonly subject?: string;
  readonly cause?: string;
  readonly review?: RenameReview;
  readonly observation?: boolean;
  readonly candidates?: RenameCandidateRefusalData["candidates"];
}

/** Only an explicit semantic refusal can identify the subject and affected
 * site. A fallback word range, or the cursor itself, is not that evidence. */
export function refusalFor(error: unknown): Refusal {
  const detail = error instanceof Error ? error.message : String(error);
  if (!(error instanceof Error) || !("data" in error) || !error.data || typeof error.data !== "object") {
    return { detail };
  }
  const data = error.data as Partial<RenameCandidateRefusalData> & { status?: unknown };
  const template = Array.isArray(data.candidates) && Array.isArray(data.mappingFailures);
  if (!template && data.status !== "blocked" && data.status !== "refused") return { detail };
  const subject = typeof data.selectedMemberName === "string" && data.selectedMemberName ? data.selectedMemberName : undefined;
  const base = { detail, subject, review: data.review, candidates: data.candidates };
  switch (data.reason) {
    case "source-not-editable":
      if (template && data.editBlocker === "resource-declaration-not-editable") {
        return { ...base, cause: "declaration outside edit scope" };
      }
      break;
    case "route-parameter-key": return { ...base, cause: "route parameter key" };
    case "name-conflict": return { ...base, cause: "name conflict" };
    case "invalid-new-name": return { ...base, cause: "invalid new name" };
    case "unresolved-candidates":
      switch (data.editBlocker) {
        case "listener-target-unverified": return { ...base, uncertainBinding: "event listener" };
        case "let-target-unverified": return { ...base, uncertainBinding: "<let>" };
        case "observation-target-unverified": return { ...base, observation: true };
        default: return { ...base, cause: "unresolved references" };
      }
    case "incomplete-template-coverage": return { ...base, cause: "incomplete template analysis" };
  }
  return base;
}

function guidance({ uncertainBinding, observation, cause }: Refusal, preparing = false) {
  if (uncertainBinding) {
    return `Uncertain ${uncertainBinding}. Run Aurelia: Review Framework Version → Inspect packages by importer.`;
  }
  if (observation) return "Check what this key observes. Changing the field alone can stop updates.";
  if (cause === "route parameter key") {
    if (preparing) return "The router supplies this key.";
    return "The router supplies this key. Changing its type won’t rename it. Rename the local field instead, or review the route and its callers.";
  }
  if (cause === "name conflict") return "This name could change what the code reads. Try a different name.";
  return "Check the other use before renaming. References alone don’t prove a safe edit.";
}

/** Keep the file and cause in the visible warning. The full names and
 * locations are available from Details, including other disputed sites. */
function brief(value: string) {
  const chars = Array.from(value);
  return chars.length <= 32 ? value : chars.slice(0, 20).join("") + "…" + chars.slice(-10).join("");
}

const show = "Show Location";
const details = "Details";

type RenameAttempt =
  | { kind: "native"; newName?: string; remembered: boolean }
  | { kind: "preview"; newName?: string; token: CancellationToken };

export async function showRenameRefusal(
  vscode: VscodeApi, ctx: ClientContext | undefined, document: TextDocument, refusal: Refusal,
  attempt: RenameAttempt,
): Promise<void> {
  const { newName } = attempt;
  const remembered = attempt.kind === "native" && attempt.remembered;
  // F2 may still show an input for the refusal anchor, or announce success
  // for the empty edit that prevents a partial rename by another provider.
  // Preview Rename owns its own UI and never takes that path.
  const preparing = attempt.kind === "native" && newName == null;
  const note = attempt.kind === "preview" ? "" : preparing ? " Esc closes the rename box." : " No edits.";
  const outcome = attempt.kind === "native" && newName != null
    ? "If VS Code announces success with “Made no edits”, nothing was renamed. Undo could revert an earlier change."
    : undefined;
  const { review, subject, candidates = [] } = refusal;
  const file = document.uri.path.split("/").at(-1) || document.uri.toString();
  const at = review?.source?.range?.start;
  if (!ctx || !review || !at || typeof review.source.uri !== "string") {
    const warning = fallbackWarning(refusal, file, note, newName, remembered);
    const message = refusal.observation ? `${warning} ${guidance(refusal)}` : warning;
    if (!outcome) {
      await vscode.window.showWarningMessage(message);
    } else if (await vscode.window.showWarningMessage(message, details) === details) {
      await vscode.window.showInformationMessage("Rename blocked", { modal: true, detail: `${outcome}\n\n${message}` });
    }
    return;
  }
  const uri = vscode.Uri.parse(review.source.uri, true);
  const target = uri.path.split("/").at(-1) || uri.path;
  const where = `${brief(target)}:${at.line + 1}:${at.character + 1}`;
  const first = newName == null
    ? `Cannot rename${subject ? ` “${brief(subject)}”` : ""}`
    : `No rename to “${brief(newName)}”${remembered ? " (first check)" : ""}`;
  const more = candidates.length > 1 ? ` (${candidates.length} candidates)` : "";
  const advice = guidance(refusal, preparing);
  const message = `${first} · ${where}${more}.` + (preparing ? ` ${advice}${note}` : `${note} ${advice}`);
  const owner = ctx.languageClient.sessionForUri(document.uri);
  const client = owner && new WeakRef(owner.client);
  const incarnation = owner?.incarnation;
  const choice = await vscode.window.showWarningMessage(message, show, details);
  if (attempt.kind === "preview" && attempt.token.isCancellationRequested) return;
  if (choice === details) {
    const locations = new Set([`${vscode.workspace.asRelativePath(uri, true)}:${at.line + 1}:${at.character + 1}`]);
    for (const candidate of candidates) {
      const fileName = vscode.workspace.asRelativePath(vscode.Uri.parse(candidate.uri, true), true);
      const { line, character } = candidate.range.start;
      locations.add(`${fileName}:${line + 1}:${character + 1}`);
    }
    await vscode.window.showInformationMessage(message, {
      modal: true,
      detail: [
        outcome, subject && `Selected: ${subject} in ${file}`, newName && `Requested: ${newName}`, refusal.detail,
        [...locations].join("\n"),
      ].filter(Boolean).join("\n\n"),
    });
    return;
  }
  if (choice !== show) return;

  // Notifications can outlive the F2 widget, a successful retry and even a
  // Worker. Install no watchers while waiting for the user. Reuse the review
  // command's guard for this read-only jump, never re-run or apply an edit.
  const current = ctx.languageClient.sessionForUri(document.uri);
  const cancel = new vscode.CancellationTokenSource();
  try {
    if (current && client?.deref() === current.client && incarnation === current.incarnation
      && !document.isClosed && vscode.window.activeTextEditor?.document === document) {
      const session = projectReviewSession(ctx, cancel, "Checking rename location");
      const guard = session?.guard(review, [review.source]);
      if (session && guard) {
        const watch = session.watchProject();
        try {
          if (await guard.navigate(review.source, watch)) return;
        } finally {
          watch.dispose();
        }
      }
    }
  } catch {
    // A missing file and a stale source both need a fresh request.
  } finally {
    cancel.dispose();
  }
  await vscode.window.showInformationMessage("That rename location is no longer current. Run Aurelia: Preview Rename again.");
}
