import { isDeepStrictEqual } from "node:util";
import type {
  NavigationContextParams, NavigationContextResponse, NavigationContextReview,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, TextEditor } from "vscode";
import { SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS } from "../../client-languages.js";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { inspectRouterPackages } from "./review-framework.js";
import { explainInactiveReview, pickReview, type ReviewChoices } from "./review-picker.js";
import { showRouterDetails } from "./router-details.js";
import { contextChoices, contextDetails, recheckRouting, type ContextChoice } from "./routing-context-items.js";
import { parameterChoices, type ParameterView } from "./routing-parameters.js";
import type { createRouterMigrationReview } from "./review-router-migration.js";

type CompareSite = ReturnType<typeof createRouterMigrationReview>["fromCursor"];

const target = "Place one cursor on a load target, router call argument or route parameter read.";
const unavailable = "Aurelia couldn't inspect this routing context. Check Aurelia LS (Client) in Output.";
const withdrawn: ReviewChoices<ContextChoice> = {
  title: "Routing context · inputs changed", placeholder: "Recheck the current cursor before using this result.",
  items: [recheckRouting],
};

function refusal(value: Exclude<NavigationContextResponse, NavigationContextReview>) {
  switch (value.status) {
    case "ambiguous": return "Multiple projects own this file. Run Aurelia: Check Active File to compare them.";
    case "unowned": return "No Aurelia project owns this file. Check its folder and exclusions with Aurelia: Check Active File.";
    case "not-at-route": return [value.reason, target, "Try getRouteParameters, a direct template key or the input to loading or canLoad."].filter(Boolean).join(" ");
    default: return unavailable;
  }
}

/** Read the editor at invocation. Neither contributed commands nor deep links can
 * provide a project, cursor, migration target or a source for the jump. */
export function createRoutingContextInspection(ctx: ClientContext, own: OwnContribution, compareSite: CompareSite) {
  return projectReviewCommand(ctx, own, unavailable, async cancellation => {
    const { vscode } = ctx;
    const editor = vscode.window.activeTextEditor;
    const document = editor?.document;
    if (!editor || !document || document.uri.scheme !== "file" || document.uri.query || document.uri.fragment
      || !(TEMPLATE_LANGUAGE_IDS.has(document.languageId) || SCRIPT_LANGUAGE_IDS.has(document.languageId))) {
      await vscode.window.showInformationMessage("Open an Aurelia template or script. " + target);
      return false;
    }
    while (!cancellation.token.isCancellationRequested && vscode.window.activeTextEditor === editor) {
      if (editor.selections.length !== 1) {
        await vscode.window.showInformationMessage(target);
        return false;
      }
      const result = await inspect(ctx, editor, cancellation, compareSite);
      if (result !== "recheck") return result;
    }
    return false;
  });
}

async function inspect(
  ctx: ClientContext, editor: TextEditor, cancellation: CancellationTokenSource, compareSite: CompareSite,
): Promise<boolean | "recheck"> {
  const { vscode, lsp } = ctx;
  const { document } = editor;
  const { token } = cancellation;
  const session = projectReviewSession(ctx, cancellation, "Inspecting routing context");
  if (!session) {
    await explainInactiveReview(ctx, document, token);
    return false;
  }
  const { line, character } = editor.selection.active;
  const params: NavigationContextParams = { ...session.params, position: { line, character } };
  const hidden = () => unsynchronizedReviewInput(ctx, params.uri);
  const blocked = hidden();
  if (blocked) {
    await vscode.window.showInformationMessage(blocked);
    return false;
  }
  const watch = session.watchProject();
  const here = () => session.sameOrigin() && vscode.window.activeTextEditor === editor;
  const moved = () => editor.selections.length !== 1 || editor.selection.active.line !== line
    || editor.selection.active.character !== character;
  watch.monitor(invalidate => vscode.window.onDidChangeTextEditorSelection(event => {
    if (event.textEditor === editor && moved()) invalidate();
  }));
  watch.monitor(invalidate => vscode.window.onDidChangeActiveTextEditor(active => {
    if (active !== editor) invalidate();
  }));
  const ready = () => here() && session.current() && !moved() && !watch.revision && !hidden();
  const read = () => session.read(() => lsp.getNavigationContext(params, token));
  const stale = async () => here() &&
    (await pickReview(ctx, document, token, watch, withdrawn, withdrawn))?.action === "recheck" ? "recheck" as const : false;
  try {
    const review = await read();
    if (!here()) return false;
    if (!ready() || review?.status === "stale") return await stale();
    if (review?.status !== "review") {
      await vscode.window.showInformationMessage(review ? refusal(review) : unavailable);
      return false;
    }
    if (!review.evidenceKey || !sameDocumentUri(vscode, review.uri, document.uri)
      || !sameDocumentUri(vscode, review.selection.uri, document.uri) || review.documentVersion !== params.documentVersion
      || review.position.line !== line || review.position.character !== character) return await stale();
    const guard = session.guard(review, [review.selection]);
    if (!guard?.ready()) return await stale();

    // A watcher catches transient changes; a fresh query also catches inputs which never sent a file event.
    const fresh = async () => {
      if (!ready() || !guard.ready()) return false;
      const next = await read();
      return ready() && guard.ready() && isDeepStrictEqual(next, review);
    };
    let row = review.rows.length === 1 ? review.rows[0] : undefined;
    let parameters: ParameterView | undefined = review.reader && { kind: "incoming", reader: review.reader };
    while (here()) {
      if (!ready() || !guard.ready()) return await stale();
      const model: ReviewChoices<ContextChoice> = parameters ? parameterChoices(ctx, review, parameters, guard.unsaved)
        : contextChoices(ctx, review, row, guard.unsaved);
      const choice = await pickReview(ctx, document, token, watch, model, withdrawn);
      if (!choice || !here()) return false;
      if (choice.action === "recheck") return "recheck";
      if (!await fresh()) return await stale();
      switch (choice.action) {
        case "parameters": parameters = choice.view; break;
        case "placement": row = choice.row; break;
        case "back": row = undefined; break;
        case "packages": {
          const result = await inspectRouterPackages(ctx, cancellation, session, watch, review, fresh);
          if (!here() || result === "done") return false;
          if (result === "recheck") return "recheck";
          if (result === "changed" || !await fresh()) return await stale();
          if (result === "unavailable") {
            await vscode.window.showInformationMessage(
              "Package evidence for this app is unavailable. Run Aurelia: Review Framework Version and inspect packages by importer.",
            );
            return false;
          }
          break;
        }
        case "compare": {
          const result = await compareSite(cancellation, session, review, fresh);
          if (result === "opened" || result === "applied") return true;
          if (result === "recheck" || result === "applied-recheck") return "recheck";
          if (!here() || result === "cancelled") return false;
          if (result === "stale" || !await fresh()) return await stale();
          if (result === "unavailable") {
            await vscode.window.showInformationMessage(
              "No exact migration site matched this operation in the active app. Check the whole app with Review Router Migration to 2.0.",
            );
            return false;
          }
          break;
        }
        case "explain":
        case "details": {
          const text = choice.action === "explain" ? choice.explanation : contextDetails(review, row);
          const selected = await showRouterDetails(vscode, model.title, text, [{ title: "Back" }],
            async () => await fresh() || "recheck");
          if (!selected) return false;
          if (selected === "recheck" || !await fresh()) return await stale();
          break;
        }
        case "open": {
          const destination = session.guard(review, [review.selection, choice.source]);
          if (await destination?.navigate(choice.source, watch)) return true;
          return await stale();
        }
      }
    }
    return false;
  } finally { watch.dispose(); }
}
