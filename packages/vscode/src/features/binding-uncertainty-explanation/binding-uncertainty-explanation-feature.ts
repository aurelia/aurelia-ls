import type {
  BindingUncertaintyExplanation,
  BindingUncertaintyExplanationParams,
  BindingUncertaintyExplanationResponse,
} from "@aurelia-ls/language-server/protocol";
import type { ClientFeature } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { AureliaCommand } from "../../product-contract.js";
import type { VscodeApi } from "../../vscode-api.js";
import {
  exactExplanation,
  explanationActionOrigin,
  isExplanationActionSeed,
  presentVerifiedExplanation,
  protocolPositionWithinRange,
  protocolRangesEqual,
} from "../explanation/native-explanation.js";

const INVALID_ACTION_MESSAGE =
  "This Aurelia binding explanation is no longer valid. Request code actions again.";
const STALE_ACTION_MESSAGE =
  "This Aurelia binding changed before it could be explained. Request code actions again.";
const INCOMPLETE_ANSWER_MESSAGE =
  "Aurelia could not produce a current explanation for this binding.";
const AMBIGUOUS_SUBJECT_MESSAGE =
  "Aurelia found multiple current bindings at this cursor and cannot explain one safely yet.";
const REQUEST_FAILED_MESSAGE =
  "Aurelia could not load this binding explanation. Try the quick fix again.";

/** Presents one engine-owned explanation seeded by a command-only binding code action. */
export const BindingUncertaintyExplanationFeature: ClientFeature = {
  id: "binding-uncertainty-explanation",
  activate: (ctx, own) => {
    own(ctx.vscode.commands.registerCommand(AureliaCommand.ExplainBindingUncertainty, (value: unknown) =>
      ctx.errors.capture("command.explainBindingUncertainty", async () => {
        const origin = await explanationActionOrigin(
          ctx.vscode, bindingUncertaintyExplanationSeed(value), INVALID_ACTION_MESSAGE,
        );
        if (!origin) return false;
        const { document, seed } = origin;
        return presentVerifiedExplanation(ctx.vscode, document, seed, {
          request: () => ctx.lsp.getBindingUncertaintyExplanation(seed),
          select: response => currentExplanation(ctx.vscode, seed, response),
          subjectKey: explanation => explanation.subject.subjectKey,
          refusal: explanationRefusalMessage,
          staleMessage: STALE_ACTION_MESSAGE,
          unavailableMessage: "The exact source for this binding explanation could not be opened.",
        });
      }, { notify: false }).then(async (outcome) => {
        if (!outcome.ok) await ctx.vscode.window.showInformationMessage(REQUEST_FAILED_MESSAGE);
        return outcome;
      })));
  },
};

function bindingUncertaintyExplanationSeed(value: unknown): BindingUncertaintyExplanationParams | null {
  return isExplanationActionSeed(value) && protocolPositionWithinRange(value.position, value.range)
    ? value
    : null;
}

function currentExplanation(
  vscode: VscodeApi,
  seed: BindingUncertaintyExplanationParams,
  response: BindingUncertaintyExplanationResponse | null,
): BindingUncertaintyExplanation | null {
  const explanation = exactExplanation(seed, response);
  if (!explanation) return null;
  const subject = explanation.subject;
  if (
    subject.projectKey !== seed.projectKey
    || subject.subjectKey.length === 0
    || subject.source.state !== "available"
    || !sameDocumentUri(vscode, subject.source.location.uri, seed.uri)
    || !protocolRangesEqual(subject.source.location.range, seed.range)
    || !protocolPositionWithinRange(seed.position, subject.source.location.range)
  ) {
    return null;
  }
  return explanation;
}

function explanationRefusalMessage(response: BindingUncertaintyExplanationResponse | null): string {
  if (response?.result.status === "refused") {
    switch (response.result.refusal.kind) {
      case "subjectAmbiguous":
        return AMBIGUOUS_SUBJECT_MESSAGE;
      case "documentUnavailable":
      case "sourceNotAuthored":
      case "documentVersionMismatch":
      case "subjectAbsent":
      case "subjectMismatch":
        return STALE_ACTION_MESSAGE;
      case "semanticAnswerUnavailable":
      case "subjectSourceUnavailable":
        return INCOMPLETE_ANSWER_MESSAGE;
    }
  }
  return INCOMPLETE_ANSWER_MESSAGE;
}
