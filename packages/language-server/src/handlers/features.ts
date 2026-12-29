/**
 * LSP feature handlers: completions, hover, definition, references, rename, code actions.
 *
 * Runtime-retargeted features call semantic-runtime through the LSP session.
 * Runtime-backed handlers preserve ordinary semantic absence and let the
 * shared request boundary classify cancellation, staleness, and failure.
 */
import {
  isRouterMigrationTarget,
  maybeImperativeNavigationTarget,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  type SemanticRuntimeAnswer,
  type SemanticTemplateRenameResult,
} from "@aurelia-ls/semantic-runtime";
import {
  CodeActionKind,
  CodeActionTriggerKind,
  ResponseError,
  LSPErrorCodes,
  SemanticTokensRequest,
  type SemanticTokens,
  type CompletionList,
  type Hover,
  type Definition,
  type Location,
  type LocationLink,
  type WorkspaceEdit,
  type CodeAction,
  type Range,
  DocumentHighlightKind,
  type DocumentHighlight,
  type TextDocumentPositionParams,
  type ReferenceParams,
  type RenameParams,
  type PrepareRenameParams,
  type CodeActionParams,
  type CompletionParams,
  type CancellationToken,
  MessageType,
} from "vscode-languageserver/node";
import type { ServerContext } from "../context.js";
import { observeWorkerConfiguration } from "../worker-request-timing.js";
import { handleDocumentSymbols } from "./document-symbols.js";
import { handleWorkspaceSymbols } from "./workspace-symbols.js";
import { handleSelectionRanges } from "./selection-ranges.js";
import { handleLinkedEditingRange } from "./linked-editing-ranges.js";
import { editInputProblem, renameRefusalEvidence, renameTargetProblem, sourceEditTargetProblem } from "./rename-targets.js";
import { handleFoldingRanges } from "./folding-ranges.js";
import {
  bindingModeInlayHintsEnabled,
  handleInlayHints,
} from "./inlay-hints.js";
import {
  codeActionKindMatchesOnly,
  mapFrameworkCapabilityExplanationCodeActions,
  mapSemanticRuntimeTemplateCodeActions,
  mapSemanticRuntimeUnresolvedTemplateCodeActions,
  mapSemanticRuntimeTemplateDefinition,
  mapSemanticRuntimeTemplateHover,
  mapSemanticRuntimeTemplateCompletions,
  mapSemanticRuntimeTemplateReferences,
  mapSemanticRuntimeTemplateRenameCandidates,
  mapSemanticRuntimeTemplatePrepareRename,
  mapSemanticRuntimeTemplateRenameEdit,
  semanticRuntimeTemplateCodeActionIdentityFromData,
  semanticRuntimeTemplateCodeActionResolveData,
  withSemanticRuntimeTemplateCodeActionResolveRefusal,
  type LookupReadableDocumentFn,
} from "../mapping/lsp-types.js";
import { mapBindingUncertaintyExplanationCodeAction } from "../mapping/binding-uncertainty-explanation.js";
import { mapAttributeInterpretationExplanationCodeAction } from "../mapping/attribute-interpretation-explanation.js";
import {
  AURELIA_HOVER_POLICY_SCHEMA,
  type HoverPolicy,
  templateCodeActionResolveRefusal,
  type RouterComparison,
  type RenameCandidateRefusalData,
  type TemplateCodeActionResolveRefusalKind,
} from "../protocol.js";
import { handleSemanticTokensFull } from "./semantic-tokens.js";
import {
  runSemanticRuntimeDocumentRequest,
  runSemanticRuntimeRequest,
  type ImmediateDocumentRead,
  type SemanticRuntimeDocumentAdmissionFailure,
} from "./request-guard.js";
import { semanticRequestRefusal, SemanticRuntimeLspRequestAbortedError, type SemanticRuntimeLspOperation } from "../runtime/semantic-runtime-session.js";
import { isScriptDocument, isTemplateDocument } from "../utils/document-kind.js";
import { navigationHover } from "../mapping/navigation-hover.js";
import { parentRouteDefinition } from "./navigation-context.js";
import { navigationOffset, navigationSite } from "../mapping/navigation-site.js";

// ============================================================================
// Completion Handler
// ============================================================================

export async function handleCompletion(
  ctx: ServerContext,
  params: CompletionParams,
  operation: SemanticRuntimeLspOperation,
): Promise<CompletionList> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return { isIncomplete: false, items: [] };
  if (!isTemplateDocument(doc)) return { isIncomplete: false, items: [] };

  const response = await operation.templateCompletions(
    doc.uri,
    params.position,
  );
  const mapping = mapSemanticRuntimeTemplateCompletions(response, {
    documentUris: ctx.documentUris,
    originDocument: doc,
  });
  if (mapping.value == null) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `Aurelia completion edit mapping was blocked: ${mapping.failures.join(" ")}`,
    );
  }
  if (
    response.coverage !== SemanticRuntimeAnswerCoverage.Complete
    || response.value.missingInputs.length > 0
  ) {
    operation.deferEffect({
      kind: "log",
      level: "info",
      message: `[completion] semantic coverage is ${response.coverage}; missing inputs: ${response.value.missingInputs.join(", ") || "none"}`,
    });
  }
  return mapping.value;
}

// ============================================================================
// Hover Handler
// ============================================================================

export async function handleHover(
  ctx: ServerContext,
  params: TextDocumentPositionParams,
  operation: SemanticRuntimeLspOperation,
  routerComparison?: RouterComparison,
): Promise<Hover | null> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return null;
  if (isScriptDocument(doc)) {
    const file = ctx.documentUris.authoredHostPath(doc.uri);
    const offset = navigationOffset(doc, params.position);
    if (!file || offset == null || !maybeImperativeNavigationTarget(file, doc.getText(), offset)) return null;
    const answer = await operation.navigationContext(doc.uri, params.position);
    if (answer.result !== SemanticRuntimeAnswerResult.Answered) return null;
    const site = navigationSite(answer.value, ctx.documentUris, doc, params.position);
    return site ? navigationHover(answer.value, site) : null;
  }
  if (!isTemplateDocument(doc)) return null;

  const response = routerComparison == null
    ? await operation.templateHover(doc.uri, params.position)
    : await operation.templateCursorInfo(doc.uri, params.position, routerComparison);
  const mapping = mapSemanticRuntimeTemplateHover(response, {
    documentUris: ctx.documentUris,
    originDocument: doc,
    position: params.position,
  });
  if (mapping.failures.length > 0) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `Aurelia hover mapping was blocked: ${mapping.failures.join(" ")}`,
    );
  }
  return mapping.value;
}

/**
 * Configuration round trips precede managed admission. A valid new analysis
 * cannot reinterpret the old cursor or range. Version alone can repeat across
 * close/reopen, and a different URI can now supply the same canonical source.
 */
function capturePresentation(ctx: ServerContext, uri: string): () => void {
  const { isCurrent } = ctx.presentations.capture(uri);
  return () => {
    if (!isCurrent()) throw new SemanticRuntimeLspRequestAbortedError("stale");
  };
}

/** Resolve per-resource presentation policy outside the managed operation.
 * The SDK may supply the exact answer with the request. Otherwise a later
 * diagnostic can run an entire compilation before the Worker sees the reply. */
async function hoverRouterComparison(
  ctx: ServerContext,
  params: TextDocumentPositionParams & { readonly aureliaHoverPolicy?: HoverPolicy },
  token: CancellationToken,
): Promise<RouterComparison | undefined> {
  if (!ctx.clientSupport.configurationPull) return ctx.routerComparison;
  const uri = params.textDocument.uri;
  if (!ctx.ownsDocument(uri) || !isTemplateDocument({ uri }) || token.isCancellationRequested) return;
  const policy = params.aureliaHoverPolicy;
  if (ctx.clientSupport.hoverPolicy && policy?.schema === AURELIA_HOVER_POLICY_SCHEMA && policy.scopeUri === uri) {
    if (policy.routerComparison === "off") return;
    if (isRouterMigrationTarget(policy.routerComparison)) return policy.routerComparison;
  }
  const stop = observeWorkerConfiguration();
  try {
    // A Worker receives a poll-only SharedArrayBuffer token. Passing it to an
    // outgoing request subscribes to unsupported cancellation events. Check it
    // here and at documentRequest admission instead, as for other scoped policy.
    const value: unknown = await ctx.connection.workspace.getConfiguration({
      scopeUri: uri, section: "aurelia.routerComparison",
    });
    if (!token.isCancellationRequested && isRouterMigrationTarget(value)) return value;
  } catch {
    if (!token.isCancellationRequested) ctx.logger.warn("[hover] Router comparison setting unavailable; using the active project rules.");
  } finally {
    stop?.();
  }
}

// ============================================================================
// Definition Handler
// ============================================================================

export async function handleDefinition(
  ctx: ServerContext,
  params: TextDocumentPositionParams,
  operation: SemanticRuntimeLspOperation,
): Promise<Definition | LocationLink[] | null> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return null;
  if (!isTemplateDocument(doc)) return null;

  const lookupDocument: LookupReadableDocumentFn = (uri) => operation.documents.lookupReadableDocument(uri, "definition");
  const response = await operation.templateCursorInfo(
    doc.uri,
    params.position,
  );
  const mapping = mapSemanticRuntimeTemplateDefinition(response, lookupDocument, {
    documentUris: ctx.documentUris,
    originDocument: doc,
  });
  if (mapping.failures.length > 0) {
    if (mapping.value == null) {
      throw new ResponseError(LSPErrorCodes.RequestFailed, `Aurelia definition mapping was blocked: ${mapping.failures.join(" ")}`);
    }
    operation.deferEffect({
      kind: "log",
      level: "warn",
      message: `[definition] omitted unmapped declaration targets: ${mapping.failures.join(" ")}`,
    });
  }
  return mapping.value ?? parentRouteDefinition(ctx, operation, doc, params.position, response.value);
}

// ============================================================================
// References Handler
// ============================================================================

export async function handleReferences(
  ctx: ServerContext,
  params: ReferenceParams,
  operation: SemanticRuntimeLspOperation,
): Promise<Location[] | null> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return null;

  const lookupDocument: LookupReadableDocumentFn = (uri) => operation.documents.lookupReadableDocument(uri);
  const response = await operation.templateReferences(
    doc.uri,
    params.position,
    params.context.includeDeclaration,
  );
  const mapping = mapSemanticRuntimeTemplateReferences(response, lookupDocument, {
    documentUris: ctx.documentUris,
    originDocument: doc,
    scope: "workspace",
  });
  if (response.result !== SemanticRuntimeAnswerResult.Answered) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `Aurelia references mapping was blocked: ${mapping.failures.join(" ")}`,
    );
  }
  if (mapping.failures.length > 0) {
    operation.deferEffect({
      kind: "log",
      level: "warn",
      message: `[references] omitted source-backed rows: ${mapping.failures.join(" ")}`,
    });
  }
  const candidateCount = response.value.candidateRows.length;
  const coverageOpen = response.coverage !== SemanticRuntimeAnswerCoverage.Complete;
  if (coverageOpen || candidateCount > 0 || mapping.failures.length > 0) {
    operation.deferEffect({
      kind: "show-message",
      type: mapping.failures.length > 0 ? MessageType.Warning : MessageType.Info,
      message: referenceCoverageMessage(
        mapping.value?.length ?? 0,
        candidateCount,
        mapping.failures.length,
        coverageOpen,
      ),
    });
  }
  return mapping.value;
}

// ============================================================================
// Document Highlight Handler
// ============================================================================

export async function handleDocumentHighlight(
  ctx: ServerContext,
  params: TextDocumentPositionParams,
  operation: SemanticRuntimeLspOperation,
): Promise<DocumentHighlight[] | null> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return null;
  if (!isTemplateDocument(doc)) return null;

  const lookupDocument: LookupReadableDocumentFn = (uri) => operation.documents.lookupReadableDocument(uri);
  const response = await operation.templateReferences(
    doc.uri,
    params.position,
    true,
    "origin-document",
  );
  const mapping = mapSemanticRuntimeTemplateReferences(response, lookupDocument, {
    documentUris: ctx.documentUris,
    originDocument: doc,
    scope: "origin-document",
  });
  if (response.result !== SemanticRuntimeAnswerResult.Answered) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `Aurelia document highlight mapping was blocked: ${mapping.failures.join(" ")}`,
    );
  }
  if (mapping.failures.length > 0) {
    operation.deferEffect({
      kind: "log",
      level: "warn",
      message: `[documentHighlight] omitted source-backed rows: ${mapping.failures.join(" ")}`,
    });
  }
  const locations = mapping.value;
  if (!locations) return null;

  const originUri = ctx.documentUris.resolve(doc.uri).uri;
  const highlights = locations
    .filter((location) => ctx.documentUris.sameDocument(location.uri, originUri))
    .map((location): DocumentHighlight => ({
      range: location.range,
      kind: DocumentHighlightKind.Text,
    }));

  return highlights.length > 0 ? highlights : null;
}

// ============================================================================
// Rename Handler
// ============================================================================

export function handlePrepareRename(
  ctx: ServerContext,
  params: PrepareRenameParams,
  operation: SemanticRuntimeLspOperation,
): Promise<{ range: Range; placeholder: string } | null> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return Promise.resolve(null);
  if (!isTemplateDocument(doc)) return Promise.resolve(null);

  return operation.templateRename(doc.uri, params.position).then(async (response) => {
    if (response.value.status !== "available") {
      if (response.value.reason !== "cursor-not-on-renameable-reference"
        && response.value.reason !== "no-source-backed-member" && response.value.reason !== "no-aurelia-references") {
        const candidateMapping = mapSemanticRuntimeTemplateRenameCandidates(
          response,
          (uri) => operation.documents.lookupReadableDocument(uri),
          { documentUris: ctx.documentUris, originDocument: doc },
        );
        throw renameCandidateResponseError(response, candidateMapping, await renameRefusalEvidence(ctx, operation, doc, response));
      }
      return null;
    }
    return mapSemanticRuntimeTemplatePrepareRename(response, {
      documentUris: ctx.documentUris,
      originDocument: doc,
    });
  });
}

export async function handleRename(
  ctx: ServerContext,
  params: RenameParams,
  operation: SemanticRuntimeLspOperation,
): Promise<WorkspaceEdit | null> {
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return null;
  if (!isTemplateDocument(doc)) return null;

  const response = await operation.templateRename(
    doc.uri,
    params.position,
    params.newName,
  );
  if (response.value.status !== "available") {
    const candidateMapping = mapSemanticRuntimeTemplateRenameCandidates(
      response,
      (uri) => operation.documents.lookupReadableDocument(uri),
      { documentUris: ctx.documentUris, originDocument: doc },
    );
    throw renameCandidateResponseError(response, candidateMapping, await renameRefusalEvidence(ctx, operation, doc, response));
  }
  const mapping = mapSemanticRuntimeTemplateRenameEdit(response, (uri) => operation.documents.lookupDocumentSnapshot(uri), {
    documentUris: ctx.documentUris,
    originDocument: doc,
  });
  if (mapping.edit == null) {
    throw new ResponseError(
      LSPErrorCodes.RequestFailed,
      `Rename to '${params.newName}' was blocked: ${mapping.failures.join(" ")}`,
    );
  }
  return mapping.edit;
}

function renameCandidateResponseError(
  response: SemanticRuntimeAnswer<SemanticTemplateRenameResult>,
  mapping: ReturnType<typeof mapSemanticRuntimeTemplateRenameCandidates>,
  evidence: Awaited<ReturnType<typeof renameRefusalEvidence>>,
): ResponseError<RenameCandidateRefusalData> {
  const { reason, displayText } = response.value;
  const message = displayText || response.summary;
  const data: RenameCandidateRefusalData = {
    reason,
    ...evidence,
    candidates: mapping.value,
    mappingFailures: mapping.failures,
  };
  return semanticRequestRefusal(message, data);
}

function referenceCoverageMessage(
  verifiedLocationCount: number,
  candidateCount: number,
  mappingFailureCount: number,
  coverageOpen: boolean,
): string {
  const qualifications: string[] = [];
  if (candidateCount > 0) {
    qualifications.push(
      `${candidateCount} same-name ${candidateCount === 1 ? "usage could" : "usages could"} not be verified`,
    );
  }
  if (mappingFailureCount > 0) {
    qualifications.push(
      `${mappingFailureCount} source-backed ${mappingFailureCount === 1 ? "reference could" : "references could"} not be mapped`,
    );
  }
  if (coverageOpen && candidateCount === 0) {
    qualifications.push("full reference coverage could not be proven");
  }
  return `Aurelia found ${verifiedLocationCount} verified ${verifiedLocationCount === 1 ? "reference" : "references"}; ${qualifications.join("; ")}.`;
}

// ============================================================================
// Code Action Handler
// ============================================================================

export async function handleCodeAction(
  ctx: ServerContext,
  params: CodeActionParams,
  operation: SemanticRuntimeLspOperation,
): Promise<CodeAction[] | null> {
  if (!codeActionKindMatchesOnly(CodeActionKind.QuickFix, params.context.only)) {
    return null;
  }
  const doc = operation.documents.ensureProgramDocument(params.textDocument.uri);
  if (!doc) return null;
  if (!isTemplateDocument(doc)) return null;

  const menu = ctx.clientSupportsCodeActionResolveEdit
    ? await operation.actionMenu?.(doc.uri, params.range.start, params.context.triggerKind === CodeActionTriggerKind.Invoked)
    : undefined;
  const response = menu?.repairs ?? await operation.templateCodeActions(
    doc.uri,
    params.range.start,
  );
  const mappingOptions = {
    documentUris: ctx.documentUris,
    originDocument: doc,
    only: params.context.only,
    diagnostics: params.context.diagnostics,
    onMappingFailure: (row: { readonly title: string }, failures: readonly string[]) => {
      operation.deferEffect({
        kind: "log",
        level: "warn",
        message: `[codeAction] skipped unsafe code action "${row.title}": ${failures.join(" ")}`,
      });
    },
  };
  const repairActions = ctx.clientSupportsCodeActionResolveEdit
    ? mapSemanticRuntimeUnresolvedTemplateCodeActions(response, (uri) => operation.documents.lookupDocumentSnapshot(uri), {
        ...mappingOptions,
        position: params.range.start,
      })
    : mapSemanticRuntimeTemplateCodeActions(response, (uri) => operation.documents.lookupDocumentSnapshot(uri), mappingOptions);
  const explanationActions = mapFrameworkCapabilityExplanationCodeActions(
    params.context.diagnostics,
    doc,
    params.context.only,
  );
  const bindingExplanationAction = params.context.triggerKind === CodeActionTriggerKind.Invoked
    ? mapBindingUncertaintyExplanationCodeAction(
        menu?.binding ?? await operation.bindingUncertaintyExplanation(null, doc.uri, params.range.start),
        doc,
        params.range.start,
        params.context.only,
        {
          documentUris: ctx.documentUris,
          lookupDocument: (uri) => operation.documents.lookupReadableDocument(uri),
        },
      )
    : null;
  const attributeExplanationAction = params.context.triggerKind === CodeActionTriggerKind.Invoked
    ? mapAttributeInterpretationExplanationCodeAction(
        menu?.attribute ?? await operation.attributeInterpretationExplanation(null, doc.uri, params.range.start),
        doc,
        params.range.start,
        params.context.only,
        {
          documentUris: ctx.documentUris,
          lookupDocument: (uri) => operation.documents.lookupReadableDocument(uri),
        },
      )
    : null;
  const actions = [
    ...(repairActions ?? []),
    ...explanationActions,
    ...(bindingExplanationAction == null ? [] : [bindingExplanationAction]),
    ...(attributeExplanationAction == null ? [] : [attributeExplanationAction]),
  ];
  return actions.length === 0 ? null : actions;
}

export async function handleCodeActionResolve(
  ctx: ServerContext,
  action: CodeAction,
  operation: SemanticRuntimeLspOperation,
): Promise<CodeAction> {
  const resolve = semanticRuntimeTemplateCodeActionResolveData(action.data);
  if (resolve == null) {
    return action;
  }
  const doc = operation.documents.ensureProgramDocument(resolve.textDocument.uri);
  if (doc == null || !isTemplateDocument(doc)) {
    operation.deferEffect({
      kind: "log",
      level: "warn",
      message: `[codeAction/resolve] source document is no longer available: ${resolve.textDocument.uri}`,
    });
    return refusedResolvedCodeAction(action, "sourceDocumentUnavailable");
  }

  let requestedPlanMappingFailureCount = 0;
  // Ask the current owner again. No plan, edit, or input receipt saved
  // when presenting the menu is ever consumed as authorization here.
  const response = ctx.clientSupportsCodeActionResolveEdit && operation.actionMenu
    ? (await operation.actionMenu(doc.uri, resolve.position, false)).repairs
    : await operation.templateCodeActions(doc.uri, resolve.position);
  const candidates = mapSemanticRuntimeTemplateCodeActions(
    response,
    (uri) => operation.documents.lookupDocumentSnapshot(uri),
    {
      documentUris: ctx.documentUris,
      originDocument: doc,
      diagnostics: action.diagnostics,
      onMappingFailure: (row, failures, actionIdentity) => {
        if (actionIdentity === resolve.actionIdentity) {
          requestedPlanMappingFailureCount += 1;
        }
        operation.deferEffect({
          kind: "log",
          level: "warn",
          message: `[codeAction/resolve] skipped unsafe code action "${row.title}": ${failures.join(" ")}`,
        });
      },
    },
  ) ?? [];
  const matches = candidates.filter((candidate) =>
    semanticRuntimeTemplateCodeActionIdentityFromData(candidate.data) === resolve.actionIdentity
  );
  const matchingPlanCount = matches.length + requestedPlanMappingFailureCount;
  if (matchingPlanCount !== 1 || matches[0]?.edit == null) {
    operation.deferEffect({
      kind: "log",
      level: "warn",
      message: `[codeAction/resolve] action is no longer uniquely applicable: ${action.title} (${matchingPlanCount} current matching plan(s))`,
    });
    return refusedResolvedCodeAction(
      action,
      matchingPlanCount > 1
        ? "semanticPlanAmbiguous"
        : requestedPlanMappingFailureCount === 1
          ? "editMappingFailed"
          : "semanticPlanNoLongerMatches",
    );
  }
  if (action.title !== matches[0].title || action.command != null) {
    return refusedResolvedCodeAction(action, "semanticPlanNoLongerMatches");
  }
  return { ...action, edit: matches[0].edit };
}

// Check each edit-bearing action at wire egress, just as for rename.
// Lazy seeds and command-only explanations do not authorize any edit.
async function codeActionTargetProblem(
  ctx: ServerContext, operation: SemanticRuntimeLspOperation, origin: string, action: CodeAction,
): Promise<boolean> {
  if (!action.edit) return false;
  const reason = await sourceEditTargetProblem(ctx, operation, origin, action.edit);
  if (!reason) return false;
  operation.deferEffect({ kind: "log", level: "warn", message: `[codeAction] skipped unsafe edit: ${reason}` });
  return true;
}

function refusedResolvedCodeAction(
  action: CodeAction,
  kind: TemplateCodeActionResolveRefusalKind,
): CodeAction {
  return withSemanticRuntimeTemplateCodeActionResolveRefusal(
    action,
    templateCodeActionResolveRefusal(kind),
  );
}

// ============================================================================
// Handler Registration
// ============================================================================

export function registerFeatureHandlers(ctx: ServerContext): void {
  ctx.connection.onCompletion((params, token) => {
    const uri = params.textDocument.uri;
    const current = capturePresentation(ctx, uri);
    return documentRequest(ctx, "completion", token, uri,
      (): CompletionList => ({ isIncomplete: false, items: [] }),
      guard => handleCompletion(ctx, params, guard), current, undefined, cancelled => {
        if (!isTemplateDocument({ uri }) || ctx.presentations.inspect(uri)?.issue) return;
        const hit = ctx.semanticRuntime.tryPresentCursor?.("completion", uri, params.position, cancelled, current);
        return hit?.kind === "completion" ? hit : undefined;
      });
  });
  ctx.connection.onHover(async (params, token) => {
    const uri = params.textDocument.uri;
    const assertCurrent = capturePresentation(ctx, uri);
    if (!token.isCancellationRequested && isScriptDocument(params.textDocument)
      && !ctx.presentations.mayBeNavigationTarget(uri, params.position)) return null;
    const target = await hoverRouterComparison(ctx, params, token);
    return documentRequest(ctx, "hover", token, uri, () => null, async guard => {
      const hover = await handleHover(ctx, params, guard, target);
      assertCurrent();
      return hover;
    }, assertCurrent, undefined, target != null || !isTemplateDocument({ uri }) ? undefined : cancelled => {
      if (ctx.presentations.inspect(uri)?.issue) return;
      const version = (params as { aureliaRelatedVersion?: number }).aureliaRelatedVersion;
      const hit = ctx.semanticRuntime.tryPresentCursor?.("hover", uri, params.position, cancelled, assertCurrent, version);
      return hit?.kind === "hover" ? hit : undefined;
    });
  });
  ctx.connection.onDefinition((params, token) => documentRequest(ctx, "definition", token, params.textDocument.uri,
    () => null,
    (guard) => handleDefinition(ctx, params, guard)));
  ctx.connection.onReferences((params, token) => documentRequest(ctx, "references", token, params.textDocument.uri,
    () => null,
    (guard) => handleReferences(ctx, params, guard)));
  ctx.connection.onDocumentHighlight((params, token) => documentRequest(ctx, "documentHighlight", token, params.textDocument.uri,
    () => null,
    (guard) => handleDocumentHighlight(ctx, params, guard)));
  const unavailableRename = (uri: string) => (_operation: SemanticRuntimeLspOperation, failure: SemanticRuntimeDocumentAdmissionFailure) => {
    if (failure === "retargeted-presentation") {
      throw new ResponseError(LSPErrorCodes.RequestFailed, `The link to ${uri} changed. Preserve your draft and reopen the file before editing.`);
    }
    if (failure === "conflicting-presentation") {
      throw new ResponseError(LSPErrorCodes.RequestFailed, `Multiple open documents disagree about ${uri}. Close the duplicate and retry the rename.`);
    }
    if (failure === "ambiguous") {
      throw new ResponseError(LSPErrorCodes.RequestFailed, "Multiple Aurelia projects own this source. Rename is unsafe.");
    }
    return null;
  };
  ctx.connection.onPrepareRename((params, token) => documentRequest(ctx, "prepareRename", token, params.textDocument.uri,
    unavailableRename(params.textDocument.uri),
    async guard => {
      const reason = await editInputProblem(ctx, guard, { origin: params.textDocument.uri });
      if (reason) throw new ResponseError(LSPErrorCodes.RequestFailed, reason);
      return handlePrepareRename(ctx, params, guard);
    }));
  ctx.connection.onRenameRequest((params, token) => documentRequest(ctx, "rename", token, params.textDocument.uri,
    unavailableRename(params.textDocument.uri),
    async guard => {
      const edit = await handleRename(ctx, params, guard);
      if (edit) {
        const reason = await renameTargetProblem(ctx, guard, params.textDocument.uri, edit);
        if (reason) throw new ResponseError(LSPErrorCodes.RequestFailed, reason);
      }
      return edit;
    }));
  ctx.connection.onCodeAction((params, token) => {
    const uri = params.textDocument.uri;
    const automatic = params.context.triggerKind === CodeActionTriggerKind.Automatic
      && !params.context.diagnostics.length && isTemplateDocument(params.textDocument)
      && codeActionKindMatchesOnly(CodeActionKind.QuickFix, params.context.only);
    // Promotion to the full repair graph can retire the narrower diagnostic
    // proof. Finish the latter first; never transfer its authority to an edit.
    const current = automatic ? capturePresentation(ctx, uri) : undefined;
    return documentRequest(ctx, "codeAction", token, uri, () => null, async guard => {
      const actions = await handleCodeAction(ctx, params, guard);
      if (!actions || ctx.clientSupportsCodeActionResolveEdit) return actions;
      const available: CodeAction[] = [];
      for (const action of actions) {
        if (!await codeActionTargetProblem(ctx, guard, uri, action)) available.push(action);
      }
      return available.length ? available : null;
    }, current, automatic && !ctx.clientSupportsCodeActionResolveEdit ? async guard => {
      if (!guard.documents.openDocument(uri)) return undefined;
      return await guard.templateDiagnosticAbsentAt(uri, params.range.start) ? null : undefined;
    } : undefined);
  });
  ctx.connection.onCodeActionResolve((action, token) => {
    const uri = semanticRuntimeTemplateCodeActionResolveData(action.data)?.textDocument.uri;
    return uri == null
      ? request(ctx, "codeAction/resolve", token, undefined, (guard) => handleCodeActionResolve(ctx, action, guard))
      : documentRequest(ctx, "codeAction/resolve", token, uri,
          () => refusedResolvedCodeAction(action, "semanticPlanNoLongerMatches"),
          async guard => {
            const resolved = await handleCodeActionResolve(ctx, action, guard);
            return await codeActionTargetProblem(ctx, guard, uri, resolved)
              ? refusedResolvedCodeAction(action, "editMappingFailed") : resolved;
          });
  });
  ctx.connection.onDocumentSymbol((params, token) =>
    isScriptDocument(params.textDocument)
      ? documentRequest(ctx, "documentSymbol", token, params.textDocument.uri,
          () => null,
          (guard) => handleDocumentSymbols(ctx, params, guard))
      : Promise.resolve(null));
  ctx.connection.onWorkspaceSymbol((params, token) => request(ctx, "workspaceSymbol", token, undefined,
    (guard) => handleWorkspaceSymbols(ctx, params, guard)));
  ctx.connection.onSelectionRanges((params, token) => documentRequest(ctx, "selectionRange", token, params.textDocument.uri,
    () => null,
    (guard) => handleSelectionRanges(ctx, params, guard)));
  ctx.connection.languages.onLinkedEditingRange((params, token) => documentRequest(ctx, "linkedEditingRange", token, params.textDocument.uri,
    () => null,
    (guard) => handleLinkedEditingRange(ctx, params, guard)));
  ctx.connection.onFoldingRanges((params, token) => documentRequest(ctx, "foldingRange", token, params.textDocument.uri,
    () => null,
    (guard) => handleFoldingRanges(ctx, params, guard)));

  // Inlay hints — binding mode resolution
  ctx.connection.languages.inlayHint.on(async (params, token) => {
    const uri = params.textDocument.uri;
    const assertCurrent = capturePresentation(ctx, uri);
    const enabled = await bindingModeInlayHintsEnabled(ctx, uri);
    if (!enabled && !token.isCancellationRequested) {
      return null;
    }
    return documentRequest(ctx, "inlayHints", token, uri, () => null,
      (operation) => handleInlayHints(ctx, params, operation), assertCurrent);
  });


  ctx.connection.onRequest(SemanticTokensRequest.type, (params, token) =>
    documentRequest(ctx, "semanticTokens", token, params.textDocument.uri,
      (): SemanticTokens => ({ data: [] }),
      async (guard) => await handleSemanticTokensFull(ctx, params, guard) ?? { data: [] }));
}

function documentRequest<T>(
  ctx: ServerContext,
  feature: string,
  token: CancellationToken,
  uri: string,
  whenUnavailable: (operation: SemanticRuntimeLspOperation, failure: SemanticRuntimeDocumentAdmissionFailure) => T | Promise<T>,
  handler: (operation: SemanticRuntimeLspOperation) => T | Promise<T>,
  assertCurrent?: () => void,
  preflight?: (operation: SemanticRuntimeLspOperation) => Promise<T | undefined>,
  immediate?: ImmediateDocumentRead<T>,
): Promise<T> {
  // Standard LSP document requests carry no Aurelia project selector. Multiple exact owners must therefore fall back
  // neutrally; project-aware custom requests use their own wrapper and preserve the candidate set for user selection.
  return runSemanticRuntimeDocumentRequest(
    ctx,
    feature,
    token,
    uri,
    whenUnavailable,
    (operation) => {
      assertCurrent?.();
      const issue = ctx.presentations.inspect(uri)?.issue;
      return issue ? whenUnavailable(operation, issue) : handler(operation);
    },
    {
      requireExactProjectOwner: true,
      assertCurrent,
      immediate,
      preflight: preflight && (async operation => {
        assertCurrent?.();
        return ctx.presentations.inspect(uri)?.issue ? undefined : preflight(operation);
      }),
    },
  );
}

function request<T>(
  ctx: ServerContext,
  feature: string,
  token: CancellationToken,
  uri: string | undefined,
  handler: (operation: SemanticRuntimeLspOperation) => T | Promise<T>,
): Promise<T> {
  return runSemanticRuntimeRequest(ctx, feature, token, handler, uri);
}

export { SEMANTIC_TOKENS_LEGEND } from "./semantic-tokens.js";
