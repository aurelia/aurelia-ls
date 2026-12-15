import type {
  AttributeInterpretationExplanation,
  AttributeInterpretationExplanationParams,
  AttributeInterpretationExplanationResponse,
} from "@aurelia-ls/language-server/protocol";
import type { TextDocument } from "vscode";
import type { ClientFeature } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { AureliaCommand } from "../../product-contract.js";
import type { VscodeApi } from "../../vscode-api.js";
import {
  compareProtocolPositions,
  exactExplanation,
  explanationActionOrigin,
  isExplanationActionSeed,
  presentNativeExplanation,
  presentVerifiedExplanation,
  protocolRangesEqual,
} from "../explanation/native-explanation.js";
import { attributeDetail, readAuthoredRange } from "./attribute-detail.js";

const INVALID_ACTION_MESSAGE =
  "This Aurelia attribute explanation is no longer valid. Request code actions again.";
const STALE_ACTION_MESSAGE =
  "This Aurelia attribute changed before it could be explained. Request code actions again.";
const INCOMPLETE_ANSWER_MESSAGE =
  "Aurelia could not produce a current explanation for this attribute.";
const AMBIGUOUS_SUBJECT_MESSAGE =
  "Aurelia found multiple current interpretations for this attribute and cannot explain one safely yet.";
const REQUEST_FAILED_MESSAGE =
  "Aurelia could not load this attribute explanation. Try the quick fix again.";

/** Presents one engine-owned explanation seeded by a command-only attribute-name code action. */
export const AttributeInterpretationExplanationFeature: ClientFeature = {
  id: "attribute-interpretation-explanation",
  activate: (ctx, own) => {
    own(ctx.vscode.commands.registerCommand(AureliaCommand.ExplainAttributeInterpretation, (value: unknown) =>
      ctx.errors.capture("command.explainAttributeInterpretation", async () => {
        const origin = await explanationActionOrigin(
          ctx.vscode, attributeInterpretationExplanationSeed(value), INVALID_ACTION_MESSAGE,
        );
        if (!origin) return false;
        const { document, seed } = origin;
        return presentVerifiedExplanation(ctx.vscode, document, seed, {
          request: () => ctx.lsp.getAttributeInterpretationExplanation(seed),
          select: response => currentExplanation(ctx.vscode, document, seed, response),
          subjectKey: explanation => explanation.subject.subjectKey,
          refusal: explanationRefusalMessage,
          staleMessage: STALE_ACTION_MESSAGE,
          unavailableMessage: "The exact source for this attribute explanation could not be opened.",
          present: explanation => presentNativeExplanation(ctx.vscode, {
            ...explanation,
            conclusion: {
              title: explanation.conclusion.title,
              explanation: attributeDetail(ctx.vscode, document, explanation),
              action: "",
            },
          }, step => step.kind === "requery" ? "Show attribute" : step.label),
        });
      }, { notify: false }).then(async (outcome) => {
        if (!outcome.ok) await ctx.vscode.window.showInformationMessage(REQUEST_FAILED_MESSAGE);
        return outcome;
      })));
  },
};

function attributeInterpretationExplanationSeed(value: unknown): AttributeInterpretationExplanationParams | null {
  return isExplanationActionSeed(value) && compareProtocolPositions(value.position, value.range.start) === 0
    ? value
    : null;
}

function currentExplanation(
  vscode: VscodeApi,
  document: TextDocument,
  seed: AttributeInterpretationExplanationParams,
  response: AttributeInterpretationExplanationResponse | null,
): AttributeInterpretationExplanation | null {
  const explanation = exactExplanation(seed, response);
  if (!explanation) return null;
  const subject = explanation.subject;
  if (
    subject.projectKey !== seed.projectKey
    || subject.subjectKey.length === 0
    || subject.rawName.length === 0
    || subject.nameSource.state !== "available"
    || !sameDocumentUri(vscode, subject.nameSource.location.uri, seed.uri)
    || !protocolRangesEqual(subject.nameSource.location.range, seed.range)
    || compareProtocolPositions(seed.position, subject.nameSource.location.range.start) !== 0
    || readAuthoredRange(vscode, document, seed.range) !== subject.rawName
  ) {
    return null;
  }
  // A requery is actionable here only when its destination is the exact
  // authored name. Check this on both reads, keeping the original step key.
  const nextSteps = explanation.nextSteps.filter(step =>
    step.kind === "inspect-source"
    || (step.kind === "requery" && step.relatedQueryKind === "attribute-interpretation-explanation"
      && step.source.state === "available"
      && sameDocumentUri(vscode, step.source.location.uri, seed.uri)
      && protocolRangesEqual(step.source.location.range, seed.range))
  );
  return { ...explanation, nextSteps };
}

function explanationRefusalMessage(response: AttributeInterpretationExplanationResponse | null): string {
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
