import { createHash } from "node:crypto";
import {
  isSemanticRuntimeAnalysisCurrentnessError,
  ManagedSemanticWorkspaceOperationStaleError,
} from "@aurelia-ls/semantic-runtime";
import {
  type DiagnosticServerCancellationData,
  LSPErrorCodes,
  ResponseError,
  type CancellationToken,
} from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import type { PresentationIssue } from "../runtime/open-document-source-text-overlay.js";
import { diagnosticRequestFailure } from "../diagnostic-failure.js";
import type { AureliaDiagnosticStage } from "../diagnostic-failure-protocol.js";
import {
  isSemanticRuntimeLspRequestAborted,
  SemanticRuntimeLspRequestAbortedError,
  type SemanticRuntimeLspDiagnosticRenderer,
  type SemanticRuntimeLspDiagnosticReport,
  type SemanticRuntimeLspDiagnosticRequest,
  type SemanticRuntimeLspOperation,
} from "../runtime/semantic-runtime-session.js";
import {
  runServerOperation,
  scheduleAnalysisRefreshForRequestCurrentness,
} from "./lifecycle.js";

export type SemanticRuntimeDocumentAdmissionFailure =
  | "outside-workspace"
  | "not-authored"
  | "ambiguous"
  | PresentationIssue;

/** Versioned requests require a live editor, not just readable source bytes.
 * A closed SourceDocument reports version zero to satisfy TextDocument, which
 * is also an actual version a client can send. Keep those cases distinct. */
export function readRequestedDocument(
  ctx: ServerContext,
  operation: SemanticRuntimeLspOperation,
  request: { readonly uri: string; readonly documentVersion: number },
) {
  const document = operation.documents.openDocument(request.uri);
  if (!document) return { status: "unavailable", version: null } as const;
  // Normalizing a URI does not grant another presentation's version.
  const changed = { status: "changed", version: document.version } as const;
  if (document.version !== request.documentVersion) return changed;
  if (document.uri !== request.uri) {
    const presentation = ctx.presentations.inspect(request.uri);
    if (!presentation || presentation.shared || presentation.issue
      || presentation.editor.uri !== document.uri || presentation.editor.version !== document.version) return changed;
  }
  return { status: "current", document } as const;
}

function semanticRuntimeCancellationProbe(
  token: CancellationToken | undefined,
): (() => boolean) | null {
  return token == null ? null : () => token.isCancellationRequested;
}

export async function runSemanticRuntimeRequest<T>(
  ctx: ServerContext,
  feature: string,
  token: CancellationToken,
  request: (operation: SemanticRuntimeLspOperation) => T | Promise<T>,
  uri?: string,
): Promise<T> {
  const observation = beginSupportObservation(ctx, feature, uri);
  try {
    const result = await runServerOperation(ctx, () =>
      ctx.semanticRuntime.runRequest(semanticRuntimeCancellationProbe(token), request));
    observation.finish({ outcome: "succeeded" });
    return result;
  } catch (error) {
    const failure = cancellationPrecedence(error, token);
    observation.finish(supportTerminalFacts(error, failure, token));
    scheduleAnalysisRefreshForRequestCurrentness(ctx, error);
    throw requestFailure(ctx, feature, failure, uri);
  }
}

/**
 * Run an incoming document request only when the current semantic-runtime boot
 * admits that exact source as authored by at least one project. Unkeyed standard providers opt into exact-one
 * admission; project-aware custom requests retain the full candidate set for explicit selection.
 *
 * URI/workspace ownership remains the coarse transport boundary. The runtime
 * answer is the project-specific authority and deliberately belongs to the
 * same managed operation as feature projection, so topology cannot race the gate.
 */
export async function runSemanticRuntimeDocumentRequest<T>(
  ctx: ServerContext,
  feature: string,
  token: CancellationToken,
  uri: string,
  whenUnavailable: (
    operation: SemanticRuntimeLspOperation,
    failure: SemanticRuntimeDocumentAdmissionFailure,
  ) => T | Promise<T>,
  request: (operation: SemanticRuntimeLspOperation) => T | Promise<T>,
  options: {
    readonly requireExactProjectOwner?: boolean;
    /** A clean close or same-text version change can outlive the mapper's presentation check. */
    readonly assertCurrent?: () => void;
    /** An optional independent read. Undefined requires fresh admission
     * for the normal request; no receipt or authority crosses this boundary. */
    readonly preflight?: (operation: SemanticRuntimeLspOperation) => Promise<T | undefined>;
    readonly immediate?: ImmediateDocumentRead<T>;
  } = {},
): Promise<T> {
  const observation = beginSupportObservation(ctx, feature, uri);
  try {
    const admitted = <R>(read: (operation: SemanticRuntimeLspOperation) => R | Promise<R>) =>
      ctx.semanticRuntime.runRequest<T | R>(
        semanticRuntimeCancellationProbe(token),
        async (operation) => {
          if (!ctx.ownsDocument(uri)) {
            return await whenUnavailable(operation, "outside-workspace");
          }
          const ownership = await operation.authoredSourceOwnership(uri);
          const ownerCount = ownership.value.owners.length;
          if (
            ownerCount === 0
            || (options.requireExactProjectOwner === true && ownerCount !== 1)
          ) {
            return await whenUnavailable(
              operation,
              ownerCount === 0 ? "not-authored" : "ambiguous",
            );
          }
          return await read(operation);
        },
      );
    let assertActive: (() => void) | undefined;
    const result = await runServerOperation(ctx, () => {
      if (options.immediate && !token.isCancellationRequested && ctx.ownsDocument(uri)) {
        options.assertCurrent?.();
        try {
          const hit = options.immediate(semanticRuntimeCancellationProbe(token));
          if (hit) {
            assertActive = hit.assertActive;
            return Promise.resolve(hit.value);
          }
        } catch (error) {
          // A discarded private proposal has issued nothing. Still refresh
          // dependent views on a previously silent change, then admit once.
          if (!(error instanceof ManagedSemanticWorkspaceOperationStaleError)) throw error;
          scheduleAnalysisRefreshForRequestCurrentness(ctx, error);
        }
        options.assertCurrent?.();
        if (token.isCancellationRequested) throw new SemanticRuntimeLspRequestAbortedError("cancelled");
      }
      if (!options.preflight) return admitted(request);
      return admitted(options.preflight).then(early => {
        if (token.isCancellationRequested) throw new SemanticRuntimeLspRequestAbortedError("cancelled");
        return early === undefined ? admitted(request) : early;
      });
    });
    assertActive?.();
    options.assertCurrent?.();
    observation.finish({ outcome: "succeeded" });
    return result;
  } catch (error) {
    const failure = cancellationPrecedence(error, token);
    observation.finish(supportTerminalFacts(error, failure, token));
    scheduleAnalysisRefreshForRequestCurrentness(ctx, error);
    throw requestFailure(ctx, feature, failure, uri);
  }
}

export type ImmediateDocumentRead<T> = (cancelled: (() => boolean) | null) =>
  { readonly value: T; readonly assertActive: () => void } | undefined;

/**
 * Run a diagnostic pull without laundering server-side invalidation into an empty report.
 *
 * LSP 3.17 gives diagnostics a dedicated cancellation contract: a server that invalidates
 * an in-flight pull must return `ServerCancelled` with `retriggerRequest: true`. The VS Code
 * language client treats generic `ContentModified` as a successful empty fallback instead.
 */
export async function runSemanticRuntimeDiagnosticRequest<TItem>(
  ctx: ServerContext,
  token: CancellationToken,
  request: SemanticRuntimeLspDiagnosticRequest,
  render: (
    operation: SemanticRuntimeLspOperation,
    setStage: (stage: AureliaDiagnosticStage) => void,
  ) => ReturnType<SemanticRuntimeLspDiagnosticRenderer<TItem>>,
): Promise<SemanticRuntimeLspDiagnosticReport<TItem>> {
  const observation = beginSupportObservation(ctx, "diagnostics", request.uri);
  const { version: documentVersion, isCurrent } = ctx.presentations.capture(request.uri);
  const requestEpoch = documentVersion == null ? undefined : ctx.semanticRuntime.supportState?.().requestEpoch;
  let stage: AureliaDiagnosticStage = "session";
  try {
    const result = await runServerOperation(ctx, () =>
      ctx.semanticRuntime.runDiagnosticRequest(
        semanticRuntimeCancellationProbe(token),
        request,
        async (operation) => {
          stage = "document";
          const result = await render(operation, (next) => { stage = next; });
          // Receipt validation, cache commit and other post-render work belong to the session.
          stage = "session";
          return result;
        },
        isCurrent,
      ));
    // A clean close/reopen can keep the semantic receipt valid without
    // preserving the editor that started the pull. This includes cache hits.
    if (!isCurrent()) throw new SemanticRuntimeLspRequestAbortedError("stale");
    observation.finish({ outcome: "succeeded" });
    return result;
  } catch (error) {
    scheduleAnalysisRefreshForRequestCurrentness(ctx, error);
    const failure = cancellationPrecedence(error, token);
    const terminal = supportTerminalFacts(error, failure, token);
    if (terminal.outcome === "failed") {
      const incident = diagnosticRequestFailure(failure, stage);
      observation.finish({ ...terminal, diagnosticFailure: incident.facts });
      ctx.logger.error(`[diagnostics] incident ${incident.facts.incidentId} (${stage}, code ${incident.facts.code}) for ${request.uri}: ${incident.localDetail}`);
      throw incident.response;
    }
    const staleDiagnostic = terminal.outcome === "stale" && documentVersion != null && requestEpoch != null
      && isCurrent() && ctx.semanticRuntime.supportState().requestEpoch === requestEpoch
      ? diagnosticInputStaleness(failure, stage, documentVersion, requestEpoch)
      : undefined;
    observation.finish({ ...terminal, staleDiagnostic });
    if (isSemanticRuntimeRequestStale(failure)) {
      ctx.logger.log(
        `[diagnostics] stale semantic-runtime request for ${request.uri}${semanticRuntimeStaleFacts(failure)}`,
      );
      throw new ResponseError<DiagnosticServerCancellationData>(
        LSPErrorCodes.ServerCancelled,
        "Aurelia diagnostics changed while the request was running.",
        { retriggerRequest: true },
      );
    }
    throw requestFailure(ctx, "diagnostics", failure, request.uri);
  }
}

export function requestFailure(
  ctx: ServerContext,
  feature: string,
  error: unknown,
  uri?: string,
): ResponseError<unknown> {
  const location = uri == null ? "" : ` for ${uri}`;
  if (error instanceof ResponseError) {
    return error;
  }
  if (isSemanticRuntimeLspRequestAborted(error)) {
    const code = error.reason === "cancelled"
      ? LSPErrorCodes.RequestCancelled
      : LSPErrorCodes.ContentModified;
    // Client cancellation is routine provider supersession. Keep it in the bounded support ledger without flooding
    // the user-facing output channel; stale requests remain actionable currentness evidence and are still logged.
    if (error.reason === "stale") {
      ctx.logger.log(
        `[${feature}] stale semantic-runtime request${location}${semanticRuntimeStaleFacts(error)}`,
      );
    }
    return new ResponseError(code, error.reason === "cancelled"
      ? `Aurelia ${feature} request was cancelled.`
      : `Aurelia ${feature} request used stale document content.`);
  }
  if (error instanceof ManagedSemanticWorkspaceOperationStaleError) {
    ctx.logger.log(
      `[${feature}] stale semantic-runtime request${location}${semanticRuntimeStaleFacts(error)}`,
    );
    return new ResponseError(
      LSPErrorCodes.ContentModified,
      `Aurelia ${feature} request used stale document content.`,
    );
  }

  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  ctx.logger.error(`[${feature}] failed${location}: ${detail}`);
  return new ResponseError(
    LSPErrorCodes.RequestFailed,
    `Aurelia ${feature} failed. See the Aurelia language server output for details.`,
  );
}

function isSemanticRuntimeRequestStale(error: unknown): boolean {
  return error instanceof ManagedSemanticWorkspaceOperationStaleError
    || (isSemanticRuntimeLspRequestAborted(error) && error.reason === "stale");
}

const STALE_EVIDENCE_ITEM_LIMIT = 8;

/** Recognize the same bounded input-validation cause without retaining file paths in the request ledger. */
function diagnosticInputStaleness(error: unknown, stage: AureliaDiagnosticStage, documentVersion: number, requestEpoch: number) {
  const cause = isSemanticRuntimeLspRequestAborted(error) ? error.cause : error;
  if (!(cause instanceof ManagedSemanticWorkspaceOperationStaleError) && !isSemanticRuntimeAnalysisCurrentnessError(cause)) return;
  const { changedReadKeys, changedFacets, changedSemanticFactKeys } = cause;
  const currentness = cause instanceof ManagedSemanticWorkspaceOperationStaleError ? cause.analysisCurrentness : cause;
  const invalidGenerations = currentness?.invalidGenerationKeys ?? [];
  if (changedReadKeys.length === 0 || [changedReadKeys, changedFacets, changedSemanticFactKeys, invalidGenerations]
    .some(keys => keys.length > STALE_EVIDENCE_ITEM_LIMIT)) return;
  const inputSignature = createHash("sha256").update(JSON.stringify([
    cause.name, cause.reason, currentness?.reason, currentness?.answerLeaseKind,
    ...(cause instanceof ManagedSemanticWorkspaceOperationStaleError
      ? [cause.currentnessKind, cause.previousSourceWorldRevision, cause.nextSourceWorldRevision, cause.analysisBasisRevision] : []),
    [...changedReadKeys].sort(), [...changedFacets].sort(), [...changedSemanticFactKeys].sort(), [...invalidGenerations].sort(),
  ])).digest("hex");
  return { stage, documentVersion, requestEpoch, inputSignature,
    changedInputCount: changedReadKeys.length, fileContentMismatch: changedFacets.includes("file-content") };
}

function semanticRuntimeStaleFacts(error: unknown): string {
  if (error instanceof ManagedSemanticWorkspaceOperationStaleError) {
    return formattedStaleFacts(managedOperationStaleFacts(error));
  }
  if (!isSemanticRuntimeLspRequestAborted(error) || error.reason !== "stale") {
    return "";
  }
  if (error.cause instanceof ManagedSemanticWorkspaceOperationStaleError) {
    return formattedStaleFacts(managedOperationStaleFacts(error.cause));
  }
  if (isSemanticRuntimeAnalysisCurrentnessError(error.cause)) {
    return formattedStaleFacts({
      staleOrigin: "analysis-currentness",
      analysisReason: error.cause.reason,
      answerLeaseKind: error.cause.answerLeaseKind,
      invalidGenerationKeys: boundedStaleEvidence(error.cause.invalidGenerationKeys),
      invalidGenerationKeyCount: error.cause.invalidGenerationKeys.length,
      changedReadKeys: boundedStaleEvidence(error.cause.changedReadKeys),
      changedReadKeyCount: error.cause.changedReadKeys.length,
      changedFacets: boundedStaleEvidence(error.cause.changedFacets),
      changedFacetCount: error.cause.changedFacets.length,
      changedSemanticFactKeys: boundedStaleEvidence(error.cause.changedSemanticFactKeys),
      changedSemanticFactKeyCount: error.cause.changedSemanticFactKeys.length,
    });
  }
  return formattedStaleFacts({
    staleOrigin: "request-generation",
    causeName: nominalCauseName(error.cause),
  });
}

function managedOperationStaleFacts(
  error: ManagedSemanticWorkspaceOperationStaleError,
): Readonly<Record<string, string | number | null | readonly string[]>> {
  const invalidGenerationKeys = error.analysisCurrentness?.invalidGenerationKeys ?? [];
  return {
    staleOrigin: "managed-operation",
    managedReason: error.reason,
    currentnessKind: error.currentnessKind,
    previousSourceWorldRevision: error.previousSourceWorldRevision,
    nextSourceWorldRevision: error.nextSourceWorldRevision,
    analysisBasisRevision: error.analysisBasisRevision,
    changedReadKeys: boundedStaleEvidence(error.changedReadKeys),
    changedReadKeyCount: error.changedReadKeys.length,
    changedFacets: boundedStaleEvidence(error.changedFacets),
    changedFacetCount: error.changedFacets.length,
    changedSemanticFactKeys: boundedStaleEvidence(error.changedSemanticFactKeys),
    changedSemanticFactKeyCount: error.changedSemanticFactKeys.length,
    analysisReason: error.analysisCurrentness?.reason ?? null,
    answerLeaseKind: error.analysisCurrentness?.answerLeaseKind ?? null,
    invalidGenerationKeys: boundedStaleEvidence(invalidGenerationKeys),
    invalidGenerationKeyCount: invalidGenerationKeys.length,
  };
}

function boundedStaleEvidence(values: readonly string[]): readonly string[] {
  return values.length <= STALE_EVIDENCE_ITEM_LIMIT
    ? values
    : values.slice(0, STALE_EVIDENCE_ITEM_LIMIT);
}

function nominalCauseName(cause: unknown): string | null {
  return cause instanceof Error ? cause.name : null;
}

function formattedStaleFacts(
  facts: Readonly<Record<string, string | number | null | readonly string[]>>,
): string {
  return `; stale-facts=${JSON.stringify(facts)}`;
}

function cancellationPrecedence(
  error: unknown,
  token: CancellationToken,
): unknown {
  return token.isCancellationRequested && isSemanticRuntimeRequestStale(error)
    ? new SemanticRuntimeLspRequestAbortedError("cancelled", error)
    : error;
}

function supportTerminalFacts(
  originalError: unknown,
  visibleError: unknown,
  token: CancellationToken,
) {
  const underlyingStale = staleCause(originalError) != null;
  const clientCancellationRequested = token.isCancellationRequested;
  const outcome = (isSemanticRuntimeLspRequestAborted(visibleError) && visibleError.reason === "cancelled")
    || (visibleError instanceof ResponseError && visibleError.code === LSPErrorCodes.RequestCancelled)
    ? "client-cancelled" as const
    : staleCause(visibleError) != null
      || (visibleError instanceof ResponseError && (
        visibleError.code === LSPErrorCodes.ContentModified
        || visibleError.code === LSPErrorCodes.ServerCancelled
      ))
      ? "stale" as const
      : "failed" as const;
  return {
    outcome,
    clientCancellationRequested,
    underlyingStale,
    staleFacts: staleCause(originalError) ?? staleCause(visibleError),
  };
}

function staleCause(error: unknown) {
  if (error instanceof ManagedSemanticWorkspaceOperationStaleError) {
    return {
      origin: "managed-operation" as const,
      currentnessKind: error.currentnessKind == null ? null : String(error.currentnessKind),
      reason: error.reason,
      answerLeaseKind: error.analysisCurrentness?.answerLeaseKind ?? null,
    };
  }
  if (!isSemanticRuntimeLspRequestAborted(error)) return null;
  if (error.cause instanceof ManagedSemanticWorkspaceOperationStaleError) {
    return staleCause(error.cause);
  }
  if (isSemanticRuntimeAnalysisCurrentnessError(error.cause)) {
    return {
      origin: "analysis-currentness" as const,
      currentnessKind: null,
      reason: error.cause.reason,
      answerLeaseKind: error.cause.answerLeaseKind,
    };
  }
  if (error.reason === "stale") {
    return {
      origin: "request-generation" as const,
      currentnessKind: null,
      reason: error.reason,
      answerLeaseKind: null,
    };
  }
  return null;
}

function beginSupportObservation(
  ctx: ServerContext,
  feature: string,
  uri?: string,
) {
  // Focused embedding/test hosts predating the support surface remain valid; the production context always owns it.
  return ctx.supportLedger?.beginRequest(feature, uri) ?? { finish() {} };
}
