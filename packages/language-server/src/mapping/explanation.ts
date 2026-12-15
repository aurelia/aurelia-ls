import {
  semanticExactSourceReference,
  SemanticObservedDependencyLocusKind,
  type SemanticAppQuery,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeContinuationRow,
  type SemanticSourceReference,
} from "@aurelia-ls/semantic-runtime";
import type { Position, Range } from "vscode-languageserver/node";
import type { SourceDocument } from "../runtime/source-document.js";
import type {
  FrameworkCapabilityExplanationAnswerTransport,
  FrameworkCapabilityExplanationAppQuery,
  FrameworkCapabilityExplanationFileTarget,
  FrameworkCapabilityExplanationSourceTarget,
} from "../protocol.js";
import type { WorkspaceDocumentUris } from "../utils/document-uri.js";
import {
  semanticSourceRangeForDocument,
  semanticSourceReferenceUri,
} from "./source-locations.js";
import { mapRuntimeAnswer } from "./resource-discovery.js";

export interface ExplanationMappingContext {
  readonly documentUris: WorkspaceDocumentUris;
  readonly lookupDocument: (uri: string) => SourceDocument | null;
}

// Invocation cursors may sit on the right boundary. The exact subject name
// used for command replay is checked separately by the corresponding handler.
export function explanationContainsPosition(range: Range, position: Position): boolean {
  return comparePositions(position, range.start) >= 0 && comparePositions(position, range.end) <= 0;
}

export function comparePositions(left: Position, right: Position): number {
  return left.line - right.line || left.character - right.character;
}

export function mapExplanationAnswer(
  answer: SemanticRuntimeAnswer<unknown>,
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanationAnswerTransport {
  const transport = mapRuntimeAnswer(answer);
  return {
    ...transport,
    continuations: answer.continuations?.map((continuation) =>
      mapExplanationContinuation(continuation, context)
    ),
  };
}

function mapExplanationContinuation(
  continuation: SemanticRuntimeContinuationRow,
  context: ExplanationMappingContext,
) {
  return {
    ...continuation,
    targetQuery: continuation.targetQuery == null
      ? continuation.targetQuery
      : mapExplanationAppQuery(continuation.targetQuery, context),
    evidence: continuation.evidence == null
      ? null
      : {
          ...continuation.evidence,
          sourceFacts: continuation.evidence.sourceFacts.map((fact) => ({
            ...fact,
            source: mapExplanationSourceTarget(fact.source, context),
          })),
        },
  };
}

export function mapExplanationAppQuery(
  query: SemanticAppQuery,
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanationAppQuery {
  const { sourceFile, cursor, observedDependencyLocus, ...transport } = query;
  return {
    ...transport,
    ...(sourceFile === undefined
      ? {}
      : {
          sourceFile: sourceFile == null
            ? null
            : mapExplanationFileTarget(sourceFile.filePath, context),
        }),
    ...(cursor === undefined
      ? {}
      : {
          cursor: cursor == null
            ? null
            : {
                sourceFile: mapExplanationFileTarget(cursor.filePath, context),
                line: cursor.line,
                character: cursor.character,
                ...(cursor.offset === undefined ? {} : { offset: cursor.offset }),
              },
        }),
    ...(observedDependencyLocus === undefined
      ? {}
      : {
          observedDependencyLocus: observedDependencyLocus == null
            ? null
            : observedDependencyLocus.kind !== SemanticObservedDependencyLocusKind.SourceFile
              ? observedDependencyLocus
              : {
                  kind: observedDependencyLocus.kind,
                  sourceFile: mapExplanationFileTarget(
                    observedDependencyLocus.sourceFile.filePath,
                    context,
                  ),
                },
        }),
  };
}

function mapExplanationFileTarget(
  filePath: string,
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanationFileTarget {
  try {
    const uri = semanticSourceReferenceUri({
      kind: "source-file",
      label: filePath,
      path: filePath,
    }, context.documentUris);
    return uri == null
      ? { state: "unavailable", reason: "source-uri-unavailable" }
      : { state: "available", uri };
  } catch {
    return { state: "unavailable", reason: "source-uri-unavailable" };
  }
}

/** Preserve semantic absence separately from URI, text, and range projection failure. */
export function mapExplanationSourceTarget(
  source: SemanticSourceReference | null,
  context: ExplanationMappingContext,
): FrameworkCapabilityExplanationSourceTarget {
  if (source == null) return { state: "absent" };
  const exact = semanticExactSourceReference(source);
  if (exact == null) return { state: "unavailable", reason: "source-range-unavailable" };
  let uri: string | null;
  try {
    uri = semanticSourceReferenceUri(exact, context.documentUris);
  } catch {
    return { state: "unavailable", reason: "source-uri-unavailable" };
  }
  if (uri == null) return { state: "unavailable", reason: "source-uri-unavailable" };
  let document: SourceDocument | null;
  try {
    document = context.lookupDocument(uri);
  } catch {
    return { state: "unavailable", reason: "source-text-unavailable" };
  }
  if (document == null) return { state: "unavailable", reason: "source-text-unavailable" };
  let range: ReturnType<typeof semanticSourceRangeForDocument>;
  try {
    range = semanticSourceRangeForDocument(exact, document);
  } catch {
    return { state: "unavailable", reason: "source-range-unavailable" };
  }
  if (range == null) return { state: "unavailable", reason: "source-range-unavailable" };
  return {
    state: "available",
    location: { uri, range, label: exact.label },
  };
}
