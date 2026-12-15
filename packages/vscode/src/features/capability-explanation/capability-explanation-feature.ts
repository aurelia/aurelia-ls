import type {
  FrameworkCapabilityExplanation,
  FrameworkCapabilityExplanationParams,
  FrameworkCapabilityExplanationResponse,
} from "@aurelia-ls/language-server/protocol";
import type { ClientFeature } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { AureliaCommand } from "../../product-contract.js";
import type { VscodeApi } from "../../vscode-api.js";
import {
  compareProtocolPositions,
  exactExplanation,
  explanationActionOrigin,
  isExplanationActionSeed,
  presentVerifiedExplanation,
  protocolPositionWithinRange,
  protocolRangesOverlap,
} from "../explanation/native-explanation.js";

const INVALID_ACTION_MESSAGE =
  "This Aurelia explanation action is no longer valid. Request code actions again.";
const STALE_ACTION_MESSAGE =
  "This Aurelia diagnostic changed before it could be explained. Request code actions again.";
const INCOMPLETE_ANSWER_MESSAGE =
  "Aurelia could not produce a current explanation for this diagnostic.";
const AMBIGUOUS_SUBJECT_MESSAGE =
  "Aurelia found multiple current matches for this diagnostic and cannot explain it safely yet.";
const REQUEST_FAILED_MESSAGE =
  "Aurelia could not load this diagnostic explanation. Try the quick fix again.";

/** Presents one engine-owned explanation seeded by a command-only diagnostic quick fix. */
export const CapabilityExplanationFeature: ClientFeature = {
  id: "capability-explanation",
  activate: (ctx, own) => {
    own(ctx.vscode.commands.registerCommand(AureliaCommand.ExplainFrameworkCapability, (value: unknown) =>
      ctx.errors.capture("command.explainFrameworkCapability", async () => {
        const origin = await explanationActionOrigin(
          ctx.vscode, frameworkCapabilityExplanationSeed(value), INVALID_ACTION_MESSAGE,
        );
        if (!origin) return false;
        const { document, seed } = origin;
        return presentVerifiedExplanation(ctx.vscode, document, seed, {
          request: () => ctx.lsp.getFrameworkCapabilityExplanation(seed),
          select: response => currentExplanation(ctx.vscode, seed, response),
          subjectKey: explanationSubjectKey,
          refusal: explanationRefusalMessage,
          staleMessage: STALE_ACTION_MESSAGE,
          unavailableMessage: "The exact source for this explanation could not be opened.",
        });
      }, { notify: false }).then(async (outcome) => {
        if (!outcome.ok) await ctx.vscode.window.showInformationMessage(REQUEST_FAILED_MESSAGE);
        return outcome;
      })));
  },
};

function frameworkCapabilityExplanationSeed(value: unknown): FrameworkCapabilityExplanationParams | null {
  if (!isExplanationActionSeed(value) || compareProtocolPositions(value.position, value.range.start) !== 0
    || !("frameworkCapability" in value) || typeof value.frameworkCapability !== "string"
    || value.frameworkCapability.length === 0) return null;
  // The server owns the capability vocabulary and distinguishes an unknown capability.
  return value as FrameworkCapabilityExplanationParams;
}

function currentExplanation(
  vscode: VscodeApi,
  seed: FrameworkCapabilityExplanationParams,
  response: FrameworkCapabilityExplanationResponse | null,
): FrameworkCapabilityExplanation | null {
  const explanation = exactExplanation(seed, response);
  if (!explanation) return null;
  const subject = explanation.subject;
  if (
    subject.projectKey !== seed.projectKey
    || subject.requiredCapability !== seed.frameworkCapability
    || subject.source.state !== "available"
    || !sameDocumentUri(vscode, subject.source.location.uri, seed.uri)
    || !protocolPositionWithinRange(seed.position, subject.source.location.range)
    || !protocolRangesOverlap(seed.range, subject.source.location.range)
  ) {
    return null;
  }
  return explanation;
}

function explanationRefusalMessage(response: FrameworkCapabilityExplanationResponse | null): string {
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
      case "invalidFrameworkCapability":
        return INVALID_ACTION_MESSAGE;
      case "semanticAnswerUnavailable":
      case "subjectSourceUnavailable":
        return INCOMPLETE_ANSWER_MESSAGE;
    }
  }
  return INCOMPLETE_ANSWER_MESSAGE;
}

function explanationSubjectKey(explanation: FrameworkCapabilityExplanation): string {
  const subject = explanation.subject;
  const source = subject.source.state === "available"
    ? [subject.source.location.uri, subject.source.location.range]
    : [subject.source.state];
  return JSON.stringify([
    subject.projectKey,
    subject.authoredName,
    subject.siteKind,
    subject.demandKind,
    subject.requiredCapability,
    source,
  ]);
}
