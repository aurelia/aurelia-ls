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
  explanationDocument,
  explanationDocumentIsCurrent,
  explanationStepKey,
  isNonNegativeInteger,
  isProtocolPositionLike,
  isProtocolRangeLike,
  openExplanationSource,
  presentNativeExplanation,
  protocolPositionWithinRange,
  protocolRangesEqual,
  sourceBackedExplanationSteps,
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
        const seed = attributeInterpretationExplanationSeed(value);
        if (seed == null) {
          await ctx.vscode.window.showInformationMessage(INVALID_ACTION_MESSAGE);
          return false;
        }
        const document = await explanationDocument(ctx.vscode, seed.uri);
        if (document == null) {
          await ctx.vscode.window.showInformationMessage(INVALID_ACTION_MESSAGE);
          return false;
        }
        const invocationVersion = document.version;
        if (invocationVersion !== seed.documentVersion) {
          await ctx.vscode.window.showInformationMessage(STALE_ACTION_MESSAGE);
          return false;
        }

        const response = await ctx.lsp.getAttributeInterpretationExplanation(seed);
        if (!explanationDocumentIsCurrent(ctx.vscode, document, seed, invocationVersion)) {
          await ctx.vscode.window.showInformationMessage(STALE_ACTION_MESSAGE);
          return false;
        }
        const current = currentExplanation(ctx.vscode, document, seed, response);
        if (current == null) {
          await ctx.vscode.window.showInformationMessage(explanationRefusalMessage(response));
          return false;
        }

        const selected = await presentNativeExplanation(ctx.vscode, {
          ...current,
          conclusion: {
            title: current.conclusion.title,
            explanation: attributeDetail(ctx.vscode, document, current),
            action: "",
          },
        }, step => step.kind === "requery" ? "Show attribute" : step.label);
        if (selected == null) return true;
        if (!explanationDocumentIsCurrent(ctx.vscode, document, seed, invocationVersion)) {
          await ctx.vscode.window.showInformationMessage(STALE_ACTION_MESSAGE);
          return false;
        }

        const freshResponse = await ctx.lsp.getAttributeInterpretationExplanation(seed);
        if (!explanationDocumentIsCurrent(ctx.vscode, document, seed, invocationVersion)) {
          await ctx.vscode.window.showInformationMessage(STALE_ACTION_MESSAGE);
          return false;
        }
        const fresh = currentExplanation(ctx.vscode, document, seed, freshResponse);
        if (fresh == null || fresh.subject.subjectKey !== current.subject.subjectKey) {
          await ctx.vscode.window.showInformationMessage(STALE_ACTION_MESSAGE);
          return false;
        }
        const matchingSteps = sourceBackedExplanationSteps(fresh)
          .filter((step) => explanationStepKey(step) === selected.stepKey);
        if (matchingSteps.length !== 1) {
          await ctx.vscode.window.showInformationMessage(STALE_ACTION_MESSAGE);
          return false;
        }
        const step = matchingSteps[0]!;
        return openExplanationSource(
          ctx.vscode,
          step.source,
          "The exact source for this attribute explanation could not be opened.",
          step.kind === "requery" ? document : undefined,
        );
      }, { notify: false }).then(async (outcome) => {
        if (!outcome.ok) await ctx.vscode.window.showInformationMessage(REQUEST_FAILED_MESSAGE);
        return outcome;
      })));
  },
};

function attributeInterpretationExplanationSeed(
  value: unknown,
): AttributeInterpretationExplanationParams | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate["uri"] !== "string"
    || candidate["uri"].length === 0
    || typeof candidate["projectKey"] !== "string"
    || candidate["projectKey"].length === 0
    || !isNonNegativeInteger(candidate["documentVersion"])
    || !isProtocolPositionLike(candidate["position"])
    || !isProtocolRangeLike(candidate["range"])
    || !protocolPositionWithinRange(candidate["position"], candidate["range"])
    || compareProtocolPositions(candidate["position"], candidate["range"].start) !== 0
  ) {
    return null;
  }
  return candidate as unknown as AttributeInterpretationExplanationParams;
}

function currentExplanation(
  vscode: VscodeApi,
  document: TextDocument,
  seed: AttributeInterpretationExplanationParams,
  response: AttributeInterpretationExplanationResponse | null,
): AttributeInterpretationExplanation | null {
  if (
    response == null
    || response.documentVersion !== seed.documentVersion
    || response.answer?.result !== "answered"
    || response.answer.selection !== "exact"
    || response.answer.coverage === "not-applicable"
    || response.result.status !== "explained"
  ) {
    return null;
  }
  const explanation = response.result.explanation;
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
