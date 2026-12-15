import type {
  SemanticFrameworkCapabilityExplanation,
  SemanticFrameworkCapabilityExplanationContender,
} from "@aurelia-ls/semantic-runtime";
import type {
  FrameworkCapabilityExplanation,
  FrameworkCapabilityExplanationContender,
  FrameworkCapabilityExplanationSubject,
} from "../protocol.js";
import { mapExplanationAppQuery, mapExplanationSourceTarget, type ExplanationMappingContext } from "./explanation.js";

export function mapFrameworkCapabilityExplanation(
  explanation: SemanticFrameworkCapabilityExplanation,
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanation {
  return {
    ...explanation,
    subject: mapFrameworkCapabilityExplanationSubject(explanation.subject, context),
    evidence: {
      admission: {
        ...explanation.evidence.admission,
        sources: explanation.evidence.admission.sources.map((source) =>
          mapExplanationSourceTarget(source, context)
        ),
      },
      configuration: {
        ...explanation.evidence.configuration,
        sources: explanation.evidence.configuration.sources.map((source) =>
          mapExplanationSourceTarget(source, context)
        ),
      },
      package: {
        ...explanation.evidence.package,
        evidence: explanation.evidence.package.evidence.map((row) => ({
          evidenceKind: row.evidenceKind,
          packageName: row.packageName,
          moduleName: row.moduleName,
          scope: row.scope,
          source: mapExplanationSourceTarget(row.source, context),
        })),
      },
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

export function mapFrameworkCapabilityExplanationContender(
  contender: SemanticFrameworkCapabilityExplanationContender,
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanationContender {
  return {
    ...contender,
    subject: mapFrameworkCapabilityExplanationSubject(contender.subject, context),
  };
}

function mapFrameworkCapabilityExplanationSubject(
  subject: SemanticFrameworkCapabilityExplanation["subject"],
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanationSubject {
  return {
    ...subject,
    source: mapExplanationSourceTarget(subject.source, context),
    templateSource: mapExplanationSourceTarget(subject.templateSource, context),
  };
}
