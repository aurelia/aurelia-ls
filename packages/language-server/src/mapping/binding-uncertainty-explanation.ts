import type {
  SemanticBindingDataFlowRow,
  SemanticBindingUncertaintyExplanation,
  SemanticBindingUncertaintyExplanationContender,
  SemanticBindingUncertaintyExplanationResult,
  SemanticRuntimeAnswer,
} from "@aurelia-ls/semantic-runtime";
import {
  CodeActionKind,
  type CodeAction,
  type Position,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type {
  BindingUncertaintyExplanationParams,
  BindingUncertaintyExplanation,
  BindingUncertaintyExplanationContender,
  BindingUncertaintyExplanationLane,
  BindingUncertaintyExplanationSubject,
} from "../protocol.js";
import { AureliaProtocolCommand } from "../protocol.js";
import {
  explanationContainsPosition,
  mapExplanationAppQuery,
  mapExplanationSourceTarget,
  type ExplanationMappingContext,
} from "./explanation.js";
import { codeActionKindMatchesOnly } from "./lsp-types.js";

/**
 * Project one current, exact, materially uncertain binding into an invoked-only
 * command affordance. The command seed contains no semantic conclusion; command
 * execution must query the engine again and re-prove the exact binding carrier.
 */
export function mapBindingUncertaintyExplanationCodeAction(
  answer: SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult>,
  originDocument: TextDocument,
  position: Position,
  only: readonly CodeActionKind[] | undefined,
  context: ExplanationMappingContext,
): CodeAction | null {
  if (!codeActionKindMatchesOnly(CodeActionKind.QuickFix, only)) return null;
  if (`${answer.result}` !== "answered" || `${answer.selection}` !== "exact") return null;
  const semanticExplanation = answer.value.explanation;
  if (semanticExplanation == null || !bindingUncertaintyIsMaterial(semanticExplanation)) return null;
  const subject = mapBindingUncertaintyExplanationSubject(semanticExplanation.subject, context);
  const source = subject.source;
  if (
    source.state !== "available"
    || !context.documentUris.sameDocument(source.location.uri, originDocument.uri)
    || !explanationContainsPosition(source.location.range, position)
    || answer.value.projectKey !== subject.projectKey
  ) {
    return null;
  }
  const seed: BindingUncertaintyExplanationParams = {
    uri: originDocument.uri,
    position,
    range: source.location.range,
    documentVersion: originDocument.version,
    projectKey: subject.projectKey,
  };
  return {
    title: "Explain this Aurelia binding",
    kind: CodeActionKind.QuickFix,
    isPreferred: false,
    command: {
      title: "Explain Aurelia binding",
      command: AureliaProtocolCommand.ExplainBindingUncertainty,
      arguments: [seed],
    },
    data: {
      semanticRuntime: {
        queryKind: "binding-uncertainty-explanation",
        explanationSeed: seed,
      },
    },
  };
}

export function mapBindingUncertaintyExplanation(
  explanation: SemanticBindingUncertaintyExplanation,
  context: ExplanationMappingContext,
): BindingUncertaintyExplanation {
  return {
    ...explanation,
    subject: mapBindingUncertaintyExplanationSubject(explanation.subject, context),
    evidence: {
      lanes: explanation.evidence.lanes.map((lane) =>
        mapBindingUncertaintyExplanationLane(lane, context)
      ),
      blockers: explanation.evidence.blockers.map((blocker) => ({
        ...blocker,
        sources: blocker.sources.map((source) =>
          mapExplanationSourceTarget(source, context)
        ),
      })),
    },
    nextSteps: explanation.nextSteps.map((step) => ({
      ...step,
      source: mapExplanationSourceTarget(step.source, context),
      targetQuery: step.targetQuery == null
        ? null
        : mapExplanationAppQuery(step.targetQuery, context),
    })),
  };
}

export function mapBindingUncertaintyExplanationContender(
  contender: SemanticBindingUncertaintyExplanationContender,
  context: ExplanationMappingContext,
): BindingUncertaintyExplanationContender {
  return {
    ...contender,
    subject: mapBindingUncertaintyExplanationSubject(contender.subject, context),
  };
}

export function mapBindingUncertaintyExplanationSubject(
  subject: SemanticBindingUncertaintyExplanation["subject"],
  context: ExplanationMappingContext,
): BindingUncertaintyExplanationSubject {
  return {
    ...subject,
    source: mapExplanationSourceTarget(subject.source, context),
    expressionSource: mapExplanationSourceTarget(subject.expressionSource, context),
    templateSource: mapExplanationSourceTarget(subject.templateSource, context),
  };
}

function mapBindingUncertaintyExplanationLane(
  lane: SemanticBindingDataFlowRow,
  context: ExplanationMappingContext,
): BindingUncertaintyExplanationLane {
  const { handles: _handles, valueConverterWritebackStages, ...transport } = lane;
  return {
    ...transport,
    sourceAssignmentOccurrenceSource: mapExplanationSourceTarget(
      lane.sourceAssignmentOccurrenceSource,
      context,
    ),
    sourceAssignmentTargetSource: mapExplanationSourceTarget(
      lane.sourceAssignmentTargetSource,
      context,
    ),
    valueConverterWritebackStages: valueConverterWritebackStages.map((stage) => {
      const { handles: _stageHandles, ...stageTransport } = stage;
      return {
        ...stageTransport,
        inputTypeSource: mapExplanationSourceTarget(stage.inputTypeSource, context),
        outputTypeSource: mapExplanationSourceTarget(stage.outputTypeSource, context),
        source: mapExplanationSourceTarget(stage.source, context),
      };
    }),
    expressionSource: mapExplanationSourceTarget(lane.expressionSource, context),
    source: mapExplanationSourceTarget(lane.source, context),
  };
}

function bindingUncertaintyIsMaterial(
  explanation: SemanticBindingUncertaintyExplanation,
): boolean {
  return explanation.uncertainty.state !== "closed"
    || explanation.conclusion.kind !== "flow-proved";
}
