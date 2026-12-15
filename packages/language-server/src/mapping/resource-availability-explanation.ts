import type {
  SemanticResourceAvailabilityExplanation,
  SemanticResourceAvailabilityExplanationContender,
} from "@aurelia-ls/semantic-runtime";
import type {
  ResourceAvailabilityExplanation,
  ResourceAvailabilityExplanationContender,
  ResourceAvailabilityExplanationSubject,
} from "../protocol.js";
import {
  mapExplanationAppQuery,
  mapExplanationSourceTarget,
  type ExplanationMappingContext,
} from "./explanation.js";
import {
  mapResourceInventoryItem,
  mapTemplateResourceScopeCandidate,
} from "./resource-discovery.js";

export function mapResourceAvailabilityExplanation(
  explanation: SemanticResourceAvailabilityExplanation,
  context: ExplanationMappingContext,
): ResourceAvailabilityExplanation {
  return {
    subject: mapResourceAvailabilityExplanationSubject(explanation.subject, context),
    conclusion: {
      kind: explanation.conclusion.kind,
      title: explanation.conclusion.title,
      explanation: explanation.conclusion.explanation,
      action: explanation.conclusion.action,
    },
    evidence: {
      effectiveResource: explanation.evidence.effectiveResource == null
        ? null
        : mapResourceInventoryItem(explanation.evidence.effectiveResource, context),
      availabilitySource: mapExplanationSourceTarget(
        explanation.evidence.availabilitySource,
        context,
      ),
      exclusion: explanation.evidence.exclusion == null
        ? null
        : {
            reason: explanation.evidence.exclusion.reason,
            lookupKeys: explanation.evidence.exclusion.lookupKeys,
            contenderLane: explanation.evidence.exclusion.contenderLane,
            contenderSource: mapExplanationSourceTarget(
              explanation.evidence.exclusion.contenderSource,
              context,
            ),
            winnerSource: mapExplanationSourceTarget(
              explanation.evidence.exclusion.winnerSource,
              context,
            ),
          },
      configuration: {
        state: explanation.evidence.configuration.state,
        requiredCapability: explanation.evidence.configuration.requiredCapability,
        sources: explanation.evidence.configuration.sources.map((source) =>
          mapExplanationSourceTarget(source, context)
        ),
      },
      blockers: explanation.evidence.blockers.map((blocker) => ({
        kind: blocker.kind,
        seamKindKey: blocker.seamKindKey,
        summary: blocker.summary,
        reasonKinds: blocker.reasonKinds,
        boundaryKinds: blocker.boundaryKinds,
        sources: blocker.sources.map((source) =>
          mapExplanationSourceTarget(source, context)
        ),
      })),
    },
    uncertainty: {
      state: explanation.uncertainty.state,
      reasons: explanation.uncertainty.reasons,
      explanation: explanation.uncertainty.explanation,
    },
    currentness: {
      authority: explanation.currentness.authority,
      explanation: explanation.currentness.explanation,
    },
    nextSteps: explanation.nextSteps.map((step) => ({
      kind: step.kind,
      label: step.label,
      source: mapExplanationSourceTarget(step.source, context),
      relatedQueryKind: step.relatedQueryKind,
      targetQuery: step.targetQuery == null
        ? null
        : mapExplanationAppQuery(step.targetQuery, context),
    })),
  };
}

export function mapResourceAvailabilityExplanationContender(
  contender: SemanticResourceAvailabilityExplanationContender,
  context: ExplanationMappingContext,
): ResourceAvailabilityExplanationContender {
  return {
    conclusionKind: contender.conclusionKind,
    subject: mapResourceAvailabilityExplanationSubject(contender.subject, context),
  };
}

function mapResourceAvailabilityExplanationSubject(
  subject: SemanticResourceAvailabilityExplanation["subject"],
  context: ExplanationMappingContext,
): ResourceAvailabilityExplanationSubject {
  return {
    subjectKey: subject.subjectKey,
    projectKey: subject.projectKey,
    resourceIdentityKey: subject.resourceIdentityKey,
    resourceKind: `${subject.resourceKind}`,
    name: subject.name,
    lookupKind: subject.lookupKind,
    registrationKey: subject.registrationKey,
    resource: mapResourceInventoryItem(subject.resource, context),
    template: mapTemplateResourceScopeCandidate(subject.template, context),
  };
}
