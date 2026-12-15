import type {
  SemanticAttributeInterpretationExplanation,
  SemanticAttributeInterpretationExplanationContender,
  SemanticAttributeInterpretationExplanationResult,
  SemanticRuntimeAnswer,
} from "@aurelia-ls/semantic-runtime";
import { CodeActionKind, type CodeAction, type Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type {
  AttributeInterpretationExplanation,
  AttributeInterpretationExplanationContender,
  AttributeInterpretationExplanationParams,
  AttributeInterpretationExplanationSubject,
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
 * Project only an engine-selected Aurelia-shaped attribute. The command seed is
 * the exact authored name range; execution must query and re-prove it again.
 */
export function mapAttributeInterpretationExplanationCodeAction(
  answer: SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult>,
  originDocument: TextDocument,
  position: Position,
  only: readonly CodeActionKind[] | undefined,
  context: ExplanationMappingContext,
): CodeAction | null {
  if (!codeActionKindMatchesOnly(CodeActionKind.QuickFix, only)) return null;
  if (`${answer.result}` !== "answered" || `${answer.selection}` !== "exact") return null;
  const explanation = answer.value.explanation;
  if (explanation == null || explanation.conclusion.kind === "plain-attribute") return null;
  const subject = mapAttributeInterpretationExplanationSubject(explanation.subject, context);
  if (
    subject.nameSource.state !== "available"
    || !context.documentUris.sameDocument(subject.nameSource.location.uri, originDocument.uri)
    || !explanationContainsPosition(subject.nameSource.location.range, position)
    || answer.value.projectKey !== subject.projectKey
  ) {
    return null;
  }
  const range = subject.nameSource.location.range;
  const seed: AttributeInterpretationExplanationParams = {
    uri: originDocument.uri,
    position: range.start,
    range,
    documentVersion: originDocument.version,
    projectKey: subject.projectKey,
  };
  return {
    title: "Explain how Aurelia uses this attribute",
    kind: CodeActionKind.QuickFix,
    isPreferred: false,
    command: {
      title: "Explain how Aurelia uses this attribute",
      command: AureliaProtocolCommand.ExplainAttributeInterpretation,
      arguments: [seed],
    },
    data: {
      semanticRuntime: {
        queryKind: "attribute-interpretation-explanation",
        explanationSeed: seed,
      },
    },
  };
}

export function mapAttributeInterpretationExplanation(
  explanation: SemanticAttributeInterpretationExplanation,
  context: ExplanationMappingContext,
): AttributeInterpretationExplanation {
  return {
    ...explanation,
    subject: mapAttributeInterpretationExplanationSubject(explanation.subject, context),
    evidence: {
      syntax: {
        ...explanation.evidence.syntax,
        nameSource: mapExplanationSourceTarget(
          explanation.evidence.syntax.nameSource,
          context,
        ),
        targetSource: mapExplanationSourceTarget(
          explanation.evidence.syntax.targetSource,
          context,
        ),
        commandSource: mapExplanationSourceTarget(
          explanation.evidence.syntax.commandSource,
          context,
        ),
      },
      classification: explanation.evidence.classification,
      valueSites: explanation.evidence.valueSites.map((site) => ({
        ...site,
        source: mapExplanationSourceTarget(site.source, context),
      })),
      lowerings: explanation.evidence.lowerings.map((lowering) => ({
        ...lowering,
        source: mapExplanationSourceTarget(lowering.source, context),
      })),
      effects: explanation.evidence.effects.map((effect) => ({
        ...effect,
        source: mapExplanationSourceTarget(effect.source, context),
      })),
      issues: explanation.evidence.issues.map((issue) => ({
        ...issue,
        source: mapExplanationSourceTarget(issue.source, context),
        relatedSources: issue.relatedSources.map((source) =>
          mapExplanationSourceTarget(source, context)
        ),
      })),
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

export function mapAttributeInterpretationExplanationContender(
  contender: SemanticAttributeInterpretationExplanationContender,
  context: ExplanationMappingContext,
): AttributeInterpretationExplanationContender {
  return {
    ...contender,
    subject: mapAttributeInterpretationExplanationSubject(contender.subject, context),
  };
}

export function mapAttributeInterpretationExplanationSubject(
  subject: SemanticAttributeInterpretationExplanation["subject"],
  context: ExplanationMappingContext,
): AttributeInterpretationExplanationSubject {
  return {
    ...subject,
    source: mapExplanationSourceTarget(subject.source, context),
    nameSource: mapExplanationSourceTarget(subject.nameSource, context),
    valueSource: mapExplanationSourceTarget(subject.valueSource, context),
    templateSource: mapExplanationSourceTarget(subject.templateSource, context),
  };
}
