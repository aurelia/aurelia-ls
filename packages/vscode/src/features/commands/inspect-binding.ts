import type { BindingInspection, ReviewLocation } from "@aurelia-ls/language-server/protocol";
import type { CancellationTokenSource, QuickPickItem, TextEditor } from "vscode";
import { SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS } from "../../client-languages.js";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { watchCursor } from "./cursor-review.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";
import { explainInactiveReview, pickReview, projectLabel, type ReviewChoices } from "./review-picker.js";
import { showRouterDetails as showDetails } from "./router-details.js";

type Choice = QuickPickItem & ({ action: "read" | "recheck" } | { action: "open"; source: ReviewLocation });

const target = "Place one cursor on a form binding such as checked.bind or value.bind, or on its bound property.";
const unavailable = "Aurelia couldn't inspect this binding. Check Aurelia LS (Client) in Output.";
const recheck: Choice = { action: "recheck", label: "Recheck Binding" };
const withdrawn: ReviewChoices<Choice> = {
  title: "Binding · inputs changed", placeholder: "Recheck the current cursor before using this result.", items: [recheck],
};
const directions = {
  "source-to-target": "To control only", "target-to-source": "From control only",
  "two-way": "Two-way", open: "Direction uncertain",
};

// Show a named expression only when it accompanies a verified jump.
// Never echo the raw attribute value, a string literal or an icon directive.
function named(label: string, name: string | undefined) {
  if (!name || name.length > 72 || /[\p{Cc}\p{Bidi_Control}]|\$\(/u.test(name)) return label;
  return `${label} · ${name}`;
}

function typeLine(label: string, type: string | null) {
  if (!type || type.length > 120 || /["'`\p{Cc}\p{Bidi_Control}]/u.test(type)) return null;
  return `${label}: ${type}`;
}

function choices(ctx: ClientContext, review: BindingInspection, unsaved: boolean) {
  const { vscode } = ctx;
  const project = projectLabel(ctx, { rootUri: review.projectRootUri, projectKey: review.projectKey });
  const direction = directions[review.direction];
  const title = [review.attribute, review.sourceName, project, unsaved && "unsaved"].filter(Boolean).join(" · ");
  const items: Choice[] = [{
    action: "read", label: review.summary, detail: review.detail ?? undefined, description: direction,
  }];
  const jump = (label: string, source: ReviewLocation | null) => {
    if (!source?.range) return;
    const { line, character } = source.range.start;
    const file = vscode.workspace.asRelativePath(vscode.Uri.parse(source.uri), false);
    items.push({ action: "open", label, description: `${file}:${line + 1}:${character + 1}`, source });
  };
  jump(named("Go to supplied value", review.valueName), review.supplier);
  jump(named("Go to matcher", review.matcherName), review.matcher);
  jump("Go to declaration", review.declaration);
  jump("Go to bound expression", review.expression);
  jump("Go to control binding", review.binding);
  items.push(recheck);
  const valueLabel = review.effect === "map-entry" ? "Key type" : review.effect === "assignment" ? "Control value type" : "Item type";
  const text = [
    review.summary, review.detail, "",
    `${review.control} · ${direction}`,
    review.converters.length ? `Converters as written: ${review.converters.join(" | ")}` : null,
    review.supplier && review.valueName ? `Supplied by: ${review.valueName}` : null,
    review.matcher && review.matcherName ? `Matcher: ${review.matcherName}` : null,
    review.direction !== "target-to-source" ? typeLine("Type reaching the control", review.sourceType) : null,
    typeLine(valueLabel, review.valueType),
  ].filter(line => line != null).join("\n");
  return { title, placeholder: "Enter for the full explanation or choose a source", items, text };
}

/** No arguments from commands, deep links or stale answers can pick an origin or destination. */
export function createBindingInspection(ctx: ClientContext, own: OwnContribution) {
  return projectReviewCommand(ctx, own, unavailable, async cancellation => {
    const { vscode } = ctx;
    const editor = vscode.window.activeTextEditor;
    const document = editor?.document;
    if (!editor || !document || document.uri.scheme !== "file" || document.uri.query || document.uri.fragment
      || !(TEMPLATE_LANGUAGE_IDS.has(document.languageId) || SCRIPT_LANGUAGE_IDS.has(document.languageId))) {
      await vscode.window.showInformationMessage("Open an Aurelia template. " + target);
      return false;
    }
    while (!cancellation.token.isCancellationRequested && vscode.window.activeTextEditor === editor) {
      if (editor.selections.length !== 1) {
        await vscode.window.showInformationMessage(target);
        return false;
      }
      const result = await inspect(ctx, editor, cancellation);
      if (result !== "recheck") return result;
    }
    return false;
  });
}

async function inspect(ctx: ClientContext, editor: TextEditor, cancellation: CancellationTokenSource): Promise<boolean | "recheck"> {
  const { vscode } = ctx;
  const { document } = editor;
  const { token } = cancellation;
  const session = projectReviewSession(ctx, cancellation, "Inspecting form binding");
  if (!session) {
    await explainInactiveReview(ctx, document, token);
    return false;
  }
  const cursor = watchCursor(ctx, editor, session, editor.selection.start);
  if (typeof cursor === "string") {
    await vscode.window.showInformationMessage(cursor);
    return false;
  }
  const { params, watch, ready, here } = cursor;
  const read = () => session.read(() => ctx.lsp.inspectBinding(params, token));
  const stale = async () => here() &&
    (await pickReview(ctx, document, token, watch, withdrawn, withdrawn))?.action === "recheck" ? "recheck" as const : false;
  try {
    const review = await read();
    if (!here()) return false;
    if (!ready() || review?.status === "stale") return await stale();
    if (review?.status !== "review") {
      const message = review?.status === "ambiguous" ? "Multiple projects own this file. Try Aurelia: Check Active File."
        : review?.status === "unowned" ? "No Aurelia project owns this file. Try Aurelia: Check Active File."
        : review?.status === "not-at-binding" ? "No single form binding could be confirmed here. " + target
        : unavailable;
      await vscode.window.showInformationMessage(message);
      return false;
    }
    if (!review.evidenceKey || !sameDocumentUri(vscode, review.uri, document.uri)
      || !sameDocumentUri(vscode, review.binding.uri, document.uri) || review.documentVersion !== params.documentVersion
      || review.position.line !== params.position.line || review.position.character !== params.position.character) return await stale();
    const guard = session.guard(review, [review.binding, review.expression, review.supplier, review.declaration, review.matcher]);
    if (!guard?.ready()) return await stale();
    const fresh = cursor.recheck(review, guard, read);
    const model = choices(ctx, review, guard.unsaved);
    while (here()) {
      const choice = await pickReview(ctx, document, token, watch, model, withdrawn);
      if (!choice || !here()) return false;
      if (choice.action === "recheck") return "recheck";
      if (!await fresh()) return await stale();
      if (choice.action === "open") return await guard.navigate(choice.source, watch) || await stale();
      const selected = await showDetails(vscode, model.title, model.text, [{ title: "Back" }],
        async () => await fresh() || "recheck");
      if (!selected) return false;
      if (selected === "recheck" || !await fresh()) return await stale();
    }
    return false;
  } finally { watch.dispose(); }
}
