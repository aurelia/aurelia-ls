import { LSPErrorCodes, MessageType, ResponseError, type Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  canonicalTypeSystemPath,
  isSemanticRuntimeAnalysisCurrentnessError,
  type FrameworkRegistrationCapability,
  ManagedSemanticWorkspaceOperationStaleError,
  ManagedSemanticWorkspaceSession,
  semanticRuntimeOptionsForWorkspaceDescriptor,
  semanticWorkspaceDescriptorForRuntimeOptions,
  semanticWorkspaceDescriptorKey,
  semanticSourceReferenceContainsOffset,
  appDiagnosticPresentation,
  InquiryContinuationKind,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputCurrentnessMode,
  SemanticRuntimeProjectInputReadKind,
  SemanticAppQueryKind,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimePageCursorProblemKind,
  type SemanticAttributeInterpretationExplanationResult,
  type SemanticAnalysisLimitationsResult,
  type SemanticApplicationEntrypointPolicy,
  type SemanticTemplateDocumentOwnershipResult,
  type SemanticBindingUncertaintyExplanationResult,
  type SemanticBuildProfile,
  type SemanticFrameworkProfile,
  type SemanticFrameworkReport,
  type SemanticRouterMigrationRequest,
  type SemanticRouterMigrationResult,
  type SemanticRouterMigrationSitesRequest,
  type SemanticRouterMigrationSitesResult,
  type SemanticSourceFilesResult,
  type SemanticRouterMigrationEditRequest,
  type SemanticRouterMigrationEditResult,
  type ManagedSemanticWorkspaceOperationContext,
  type ManagedSemanticWorkspaceOperationReceipt,
  type ManagedSemanticWorkspaceRuntimeReadFacade,
  type SemanticRuntimeProjectInputHost,
  type SemanticRuntimeProjectInputCurrentnessPolicy,
  type SemanticAppDiagnosticsResult,
  type SemanticFrameworkCapabilityExplanationResult,
  type SemanticResourceDefinitionsResult,
  type SemanticResourceAvailabilityExplanationResult,
  type SemanticResourceInventoryResult,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeContinuationRow,
  type SemanticRuntimeSessionAnalysisCacheOverviewRequest,
  type SemanticRuntimeSessionAnalysisCacheOverviewResult,
  type SemanticRuntimeSourceCursorInput,
  type SemanticRuntimeSummary,
  type SemanticNativeProjectConfigurationsResult,
  type SemanticNavigationContext,
  type SemanticAuthoredSourceOwnershipResult,
  type SemanticProjectCandidateSummary,
  type SemanticProjectSelection,
  type SemanticProjectConfigurationDiagnosticsResult,
  type SemanticTemplateResourceAvailabilityResult,
  type SemanticTemplateInlayHintsResult,
  type SemanticTemplateCompletionResult,
  type SemanticTemplateCodeActionsResult,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateHoverDeclaration,
  type SemanticTemplateDiagnosticsResult,
  type SemanticTemplateFoldingRangesResult,
  type SemanticTemplateReferencesResult,
  type SemanticTemplateRenameResult,
  type SemanticTemplateSemanticTokensResult,
  type SemanticWorkspaceDescriptor,
} from "@aurelia-ls/semantic-runtime";
import type { DocumentUri, WorkspaceDocumentUris } from "../utils/document-uri.js";
import { languageIdForSource } from "../utils/document-kind.js";
import { stableDigest } from "../utils/stable-digest.js";
import { loadExtensionHostTestSemanticWorkspaceDescriptor } from "./extension-host-test-topology.js";
import type { AureliaSupportSemanticSessionSnapshot, RouterComparison } from "../protocol.js";
import { SourceDocument } from "./source-document.js";
import { relatedFileSourceUris } from "../mapping/related-files.js";
import { presentEditorCursor } from "@aurelia-ls/semantic-runtime/editor-cursor";
import { mapSemanticRuntimeTemplateCompletions, mapSemanticRuntimeTemplateHover } from "../mapping/lsp-types.js";

export interface SemanticRuntimeLspOpenDocumentMetadata {
  readonly uri: DocumentUri;
  readonly languageId: string;
  readonly version: number;
}

export interface SemanticRuntimeLspDocumentSnapshot {
  readonly uri: DocumentUri;
  readonly languageId: string;
  readonly version: number | null;
  readonly text: string;
}

export type SemanticRuntimeLspDeferredEffect =
  | {
      readonly kind: "log";
      readonly level: "log" | "info" | "warn";
      readonly message: string;
    }
  | {
      readonly kind: "show-message";
      readonly type: MessageType;
      readonly message: string;
    };

export interface SemanticRuntimeLspOperationDocuments {
  openDocument(uri: DocumentUri): TextDocument | null;
  ensureProgramDocument(uri: DocumentUri): TextDocument | null;
  lookupDocumentSnapshot(uri: DocumentUri): SemanticRuntimeLspDocumentSnapshot | null;
  lookupWorkspaceDocument(uri: DocumentUri): SourceDocument | null;
  lookupReadableDocument(uri: DocumentUri, purpose?: "definition"): SourceDocument | null;
}

export interface SemanticRuntimeLspOperation {
  readonly generation: SemanticRuntimeLspGeneration;
  readonly documents: SemanticRuntimeLspOperationDocuments;

  deferEffect(effect: SemanticRuntimeLspDeferredEffect): void;
  workspaceSummary(includeProjects?: boolean): Promise<SemanticRuntimeAnswer<SemanticRuntimeSummary>>;
  projectCandidates(selection: SemanticProjectSelection): SemanticRuntimeAnswer<readonly SemanticProjectCandidateSummary[]>;
  sourceFiles(projectKey: string): Promise<SemanticRuntimeAnswer<SemanticSourceFilesResult>>;
  authoredSourceOwnership(uri: DocumentUri): Promise<SemanticRuntimeAnswer<SemanticAuthoredSourceOwnershipResult>>;
  buildProfile(projectKey: string, command: "build" | "serve"): SemanticRuntimeAnswer<SemanticBuildProfile>;
  frameworkReport(projectKey: string, compareTo: SemanticFrameworkProfile | null): SemanticRuntimeAnswer<SemanticFrameworkReport>;
  routerMigration(request: Omit<SemanticRouterMigrationRequest, "inquiryProfile" | "signal">): SemanticRuntimeAnswer<SemanticRouterMigrationResult>;
  routerMigrationSites(request: Omit<SemanticRouterMigrationSitesRequest, "inquiryProfile" | "signal">): SemanticRuntimeAnswer<SemanticRouterMigrationSitesResult>;
  routerMigrationEdit(request: Omit<SemanticRouterMigrationEditRequest, "inquiryProfile" | "signal">): SemanticRuntimeAnswer<SemanticRouterMigrationEditResult>;
  nativeProjectConfigurations(sourceUris: readonly DocumentUri[]): Promise<SemanticRuntimeAnswer<SemanticNativeProjectConfigurationsResult>>;
  analysisLimitations(projectKey: string): Promise<SemanticRuntimeAnswer<SemanticAnalysisLimitationsResult>>;
  frameworkCapabilityExplanation(
    projectKey: string,
    uri: DocumentUri,
    position: Position,
    frameworkCapability: FrameworkRegistrationCapability,
  ): Promise<SemanticRuntimeAnswer<SemanticFrameworkCapabilityExplanationResult>>;
  bindingUncertaintyExplanation(
    projectKey: string | null,
    uri: DocumentUri,
    position: Position,
  ): Promise<SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult>>;
  attributeInterpretationExplanation(
    projectKey: string | null,
    uri: DocumentUri,
    position: Position,
  ): Promise<SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult>>;
  projectConfigurationDiagnostics(uri: DocumentUri): Promise<SemanticRuntimeAnswer<SemanticProjectConfigurationDiagnosticsResult>>;
  templateCompletions(uri: DocumentUri, position: Position): Promise<SemanticRuntimeAnswer<SemanticTemplateCompletionResult>>;
  appDiagnostics(document: TextDocument): Promise<SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>>;
  navigationContext(uri: DocumentUri, position: Position, includeIncoming?: boolean): Promise<SemanticRuntimeAnswer<SemanticNavigationContext>>;
  templateHover(uri: DocumentUri, position: Position): Promise<SemanticRuntimeAnswer<SemanticTemplateHoverDeclaration | SemanticTemplateCursorInfoResult>>;
  templateCursorInfo(uri: DocumentUri, position: Position, routerComparison?: RouterComparison): Promise<SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>>;
  templateReferences(
    uri: DocumentUri, position: Position, includeDeclaration: boolean, scope?: "workspace" | "origin-document",
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateReferencesResult>>;
  templateRename(uri: DocumentUri, position: Position, newName?: string | null): Promise<SemanticRuntimeAnswer<SemanticTemplateRenameResult>>;
  templateRenameFromTypeScript(uri: DocumentUri, position: Position, newName?: string | null): Promise<SemanticRuntimeAnswer<SemanticTemplateRenameResult>>;
  actionMenu?(uri: DocumentUri, position: Position, invoked: boolean): Promise<{
    repairs: SemanticRuntimeAnswer<SemanticTemplateCodeActionsResult>;
    binding?: SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult>;
    attribute?: SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult>;
  }>;
  templateDiagnosticAbsentAt(uri: DocumentUri, position: Position): Promise<boolean>;
  templateCodeActions(uri: DocumentUri, position: Position): Promise<SemanticRuntimeAnswer<SemanticTemplateCodeActionsResult>>;
  resourceDefinitions(uri?: DocumentUri): Promise<SemanticRuntimeAnswer<SemanticResourceDefinitionsResult>>;
  resourceInventory(
    projectKey: string,
    includeTypeSurfaces: boolean,
    applicationEntrypointPolicy?: SemanticApplicationEntrypointPolicy,
  ): Promise<SemanticRuntimeAnswer<SemanticResourceInventoryResult>>;
  projectsOwningDocument(document: TextDocument): Promise<readonly SemanticProjectCandidateSummary[]>;
  templateResourceAvailability(
    projectKey: string,
    uri: DocumentUri,
    position: Position,
    templateResourceScopeIdentityKey: string | null,
    applicationEntrypointPolicy?: SemanticApplicationEntrypointPolicy,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult>>;
  resourceAvailabilityExplanation(
    projectKey: string,
    uri: DocumentUri,
    position: Position,
    resourceIdentityKey: string,
    templateResourceScopeIdentityKey: string | null,
  ): Promise<SemanticRuntimeAnswer<SemanticResourceAvailabilityExplanationResult>>;
  templateDocumentOwnership(
    project: string | { readonly sourceFilePath: string } | { readonly projectKey: string; readonly includeOwnershipAnalysisKind: true },
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult>>;
  templateInlayHints(document: TextDocument): Promise<SemanticRuntimeAnswer<SemanticTemplateInlayHintsResult>>;
  templateSemanticTokens(document: TextDocument): Promise<SemanticRuntimeAnswer<SemanticTemplateSemanticTokensResult>>;
  templateFoldingRanges(document: TextDocument): Promise<SemanticRuntimeAnswer<SemanticTemplateFoldingRangesResult>>;
}

export interface SemanticRuntimeLspSessionOptions {
  readonly isWorkerRetiring?: () => boolean;
  readonly documentUris: WorkspaceDocumentUris;
  readonly projectInputHost: SemanticRuntimeProjectInputHost;
  /** Exact host reads whose mutations are completely covered by this LSP session's event stream. */
  readonly projectInputCurrentnessPolicy?: SemanticRuntimeProjectInputCurrentnessPolicy | null;
  /** Presentation metadata only; operation text always comes from the managed exact-read authority. */
  readonly openDocumentMetadata: (uri: DocumentUri) => SemanticRuntimeLspOpenDocumentMetadata | null;
  readonly activeTemplateIdentity?: (fileName: string) => object | null;
  /** A linked editor may provide semantic input without owning the requested document URI. */
  readonly linkedPresentationUri?: (fileName: string) => DocumentUri | null | undefined;
  /** Publish one typed effect after the managed operation has passed final egress validation. */
  readonly publishEffect: (effect: SemanticRuntimeLspDeferredEffect) => void | PromiseLike<void>;
}

export interface SemanticRuntimeLspGeneration {
  readonly requestEpoch: number;
  readonly workspaceGeneration: number;
  readonly sourceWorldRevision: string;
  readonly fingerprint: string;
}

export interface SemanticRuntimeLspDiagnosticRequest {
  readonly uri: DocumentUri;
  readonly identifier: string | null;
  readonly previousResultId: string | null;
  readonly projectionKey: string;
}

export type SemanticRuntimeLspDiagnosticReport<TItem> =
  | {
      readonly kind: "full";
      readonly resultId: string;
      readonly items: TItem[];
    }
  | {
      readonly kind: "unchanged";
      readonly resultId: string;
    };

export type SemanticRuntimeLspDiagnosticRenderer<TItem> = (
  operation: SemanticRuntimeLspOperation,
) => readonly TItem[] | PromiseLike<readonly TItem[]>;

export type SemanticRuntimeLspRequestAbortReason = "cancelled" | "stale";

interface SemanticRuntimeLspWorkspaceSession {
  readonly descriptorKey: string;
  readonly session: ManagedSemanticWorkspaceSession;
}

interface SemanticRuntimeLspRequestState {
  readonly requestEpoch: number;
  readonly workspaceGeneration: number;
  readonly isCancellationRequested: (() => boolean) | null;
  readonly workspace: SemanticRuntimeLspWorkspaceSession;
}

interface SemanticRuntimeLspOperationScope {
  readonly session: SemanticRuntimeLspSession;
  readonly parent: SemanticRuntimeLspOperationScope | null;
  readonly assertActive: () => void;
  active: boolean;
}

type SemanticRuntimeLspLifecycleAction = "configure-workspace" | "dispose";

interface SemanticRuntimeLspRequestToken {
  readonly requestEpoch: number;
  readonly isCancellationRequested: (() => boolean) | null;
  readonly context: ManagedSemanticWorkspaceOperationContext;
  readonly generation: SemanticRuntimeLspGeneration;
  readonly documents: SemanticRuntimeLspOperationDocumentsScope;
  readonly runtime: ManagedSemanticWorkspaceRuntimeReadFacade;
  readonly effects: SemanticRuntimeLspDeferredEffect[];
  active: boolean;
}

interface SemanticRuntimeLspOperationCompletion<TResult> {
  readonly value: TResult;
  readonly effects: readonly SemanticRuntimeLspDeferredEffect[];
}

interface SemanticRuntimeLspDiagnosticCacheEntry {
  readonly documentKey: string;
  readonly presentationKey: string;
  readonly resultId: string;
  readonly receipt: ManagedSemanticWorkspaceOperationReceipt;
  readonly publishOrdinal: number;
  readonly requestEpoch: number;
  readonly presentation?: WeakRef<object>;
}

type SemanticRuntimeLspDiagnosticOperationOutcome<TItem> =
  | {
      readonly kind: "full";
      readonly presentationKey: string;
      readonly items: TItem[];
    }
  | {
      readonly kind: "unchanged";
      readonly presentationKey: string;
      readonly resultId: string;
    };

const MAX_DIAGNOSTIC_CACHE_ENTRIES = 256;
const DIAGNOSTIC_RESULT_ID_SCHEMA = "semantic-runtime-lsp-diagnostic-result/v1";
const semanticRuntimeLspOperationScopes = new AsyncLocalStorage<SemanticRuntimeLspOperationScope>();

/** Poll exact request-owned callback work without binding shared workspace admission to its first waiter. */
export function checkpointSemanticRuntimeLspOperation(): void {
  const scope = semanticRuntimeLspOperationScopes.getStore();
  if (scope?.active === true) {
    scope.assertActive();
  }
}

/** A Worker token can change during synchronous CPU work but cannot accept event subscriptions.
 * Poll it at the runtime's traversal and publication checkpoints, not during shared workspace boot. */
function reviewSignal(): AbortSignal {
  const controller = new AbortController();
  const { signal } = controller;
  signal.throwIfAborted = () => {
    if (signal.aborted) throw signal.reason;
    try {
      checkpointSemanticRuntimeLspOperation();
    } catch (error) {
      controller.abort(error);
      throw error;
    }
  };
  return signal;
}

interface SemanticRuntimePageDrainOptions<
  TPageValue,
  TRow,
  TResultValue,
> {
  readonly label: string;
  readonly readPage: (
    cursor: string | null | undefined,
  ) => Promise<SemanticRuntimeAnswer<TPageValue>>;
  readonly rowsForValue: (value: TPageValue) => readonly TRow[];
  readonly mergeValue: (
    terminalValue: TPageValue,
    rows: readonly TRow[],
  ) => TResultValue;
  readonly assertActive: () => void;
}

/** Drain one semantic result family without weakening its answer envelope. */
export async function drainSemanticRuntimePages<
  TPageValue,
  TRow,
  TResultValue,
>(
  options: SemanticRuntimePageDrainOptions<TPageValue, TRow, TResultValue>,
): Promise<SemanticRuntimeAnswer<TResultValue>> {
  const rows: TRow[] = [];
  const semanticContinuations = new Map<string, SemanticRuntimeContinuationRow>();
  const seenCursors = new Set<string>();
  let cursor: string | null | undefined;
  let totalRows: number | null = null;
  let firstAnswer: SemanticRuntimeAnswer<TPageValue> | null = null;
  let terminalAnswer: SemanticRuntimeAnswer<TPageValue> | null = null;

  while (terminalAnswer == null) {
    options.assertActive();
    const answer = await options.readPage(cursor);
    options.assertActive();

    if (firstAnswer == null) {
      firstAnswer = answer;
    } else {
      // Another request can widen the admitted app between pages without
      // changing any buffer. Discard the whole read, not the later rows.
      if (answer.result === SemanticRuntimeAnswerResult.Invalid && cursor != null && answer.page?.cursor === cursor
        && answer.page.cursorProblem?.kind === SemanticRuntimePageCursorProblemKind.Stale) {
        throw new SemanticRuntimeLspRequestAbortedError("stale");
      }
      assertSemanticRuntimePageAxis(options.label, "result", firstAnswer.result, answer.result);
      assertSemanticRuntimePageAxis(options.label, "selection", firstAnswer.selection, answer.selection);
      assertSemanticRuntimePageAxis(options.label, "coverage", firstAnswer.coverage, answer.coverage);
    }

    const pageRows = options.rowsForValue(answer.value);
    const rowCollection: unknown = pageRows;
    if (!Array.isArray(rowCollection)) {
      throw new Error(
        `Semantic runtime returned ${options.label} without a row collection `
        + `(result=${answer.result}; selection=${answer.selection}; coverage=${answer.coverage}): ${answer.summary}`,
      );
    }
    const page = answer.page;
    if (page == null) {
      if (cursor != null) {
        throw new Error(`Semantic runtime omitted ${options.label} page metadata after a page cursor.`);
      }
    } else {
      const requestedCursor = cursor ?? null;
      if (page.cursor !== requestedCursor) {
        throw new Error(`Semantic runtime returned ${options.label} page metadata for a different cursor.`);
      }
      if (page.cursorProblem != null) {
        throw new Error(`Semantic runtime rejected a server-issued ${options.label} page cursor: ${page.cursorProblem.message}`);
      }
      if (page.returnedRows !== pageRows.length) {
        throw new Error(
          `Semantic runtime reported ${page.returnedRows} ${options.label} row(s) but returned ${pageRows.length}.`,
        );
      }
      if (totalRows == null) {
        totalRows = page.totalRows;
      } else if (page.totalRows !== totalRows) {
        throw new Error(
          `Semantic runtime changed ${options.label} total rows while paging: expected ${totalRows}, received ${page.totalRows}.`,
        );
      }
    }

    for (const row of pageRows) rows.push(row);
    for (const continuation of answer.continuations ?? []) {
      if (continuation.kind === InquiryContinuationKind.NextPage) {
        continue;
      }
      semanticContinuations.set(
        semanticRuntimeContinuationTransportIdentity(continuation),
        continuation,
      );
    }

    const nextCursor = answer.page?.nextCursor ?? null;
    if (nextCursor == null) {
      if (answer.page != null && !answer.page.exhausted) {
        throw new Error(
          `Semantic runtime ended ${options.label} paging before reporting exhaustion.`,
        );
      }
      terminalAnswer = answer;
      continue;
    }

    if (answer.page?.exhausted === true) {
      throw new Error(
        `Semantic runtime reported an exhausted ${options.label} page with a next cursor.`,
      );
    }
    if (seenCursors.has(nextCursor)) {
      throw new Error(
        `Semantic runtime repeated a ${options.label} page cursor.`,
      );
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  if (totalRows != null && rows.length !== totalRows) {
    throw new Error(
      `Semantic runtime exhausted ${options.label} paging after ${rows.length} of ${totalRows} row(s).`,
    );
  }

  const continuations = [...semanticContinuations.values()];
  return {
    ...terminalAnswer,
    summary: `Returned ${rows.length} ${options.label}(s).`,
    value: options.mergeValue(terminalAnswer.value, rows),
    page: null,
    continuations: continuations.length === 0 ? undefined : continuations,
  };
}

function assertSemanticRuntimePageAxis(
  label: string,
  axis: "result" | "selection" | "coverage",
  expected: string,
  received: string,
): void {
  if (received !== expected) {
    throw new Error(
      `Semantic runtime changed ${label} ${axis} while paging: expected ${expected}, received ${received}.`,
    );
  }
}

function semanticRuntimeContinuationTransportIdentity(
  continuation: SemanticRuntimeContinuationRow,
): string {
  const serialized = JSON.stringify(continuation);
  if (serialized == null) {
    throw new Error("Semantic runtime returned a continuation that cannot be serialized.");
  }
  return serialized;
}

export class SemanticRuntimeLspRequestAbortedError extends Error {
  constructor(
    readonly reason: SemanticRuntimeLspRequestAbortReason,
    cause?: unknown,
  ) {
    super(`Semantic runtime LSP request ${reason}.`, cause === undefined ? undefined : { cause });
    this.name = "SemanticRuntimeLspRequestAbortedError";
  }
}

export function isSemanticRuntimeLspRequestAborted(
  error: unknown,
): error is SemanticRuntimeLspRequestAbortedError {
  return error instanceof SemanticRuntimeLspRequestAbortedError;
}

// A refusal containing semantic evidence is still an answer. Don't infer
// this from the wire error code: a real handler failure can use it too.
const semanticRefusal = Symbol("semantic-refusal");
export function semanticRequestRefusal<T>(message: string, data: T): ResponseError<T> {
  return Object.assign(new ResponseError<T>(LSPErrorCodes.RequestFailed, message, data), { [semanticRefusal]: true });
}

/** Raised before an operation callback can mutate or dispose its own outer LSP session. */
export class SemanticRuntimeLspReentrantLifecycleError extends Error {
  readonly code = "SEMANTIC_RUNTIME_LSP_REENTRANT_LIFECYCLE" as const;

  constructor(readonly action: SemanticRuntimeLspLifecycleAction) {
    super(
      `Cannot ${action === "configure-workspace" ? "configure the workspace" : "dispose the session"} `
      + "from one of its active request callbacks.",
    );
    this.name = "SemanticRuntimeLspReentrantLifecycleError";
  }
}

export class SemanticRuntimeLspSession {
  private readonly isWorkerRetiring?: () => boolean;
  private readonly sessionIdentity = randomUUID();
  private readonly projectInputAuthority: SemanticRuntimeProjectInputAuthority;
  private readonly synchronizedReads = new Set<string>();
  private readonly documentUris: WorkspaceDocumentUris;
  private readonly openDocumentMetadata: SemanticRuntimeLspSessionOptions["openDocumentMetadata"];
  private readonly activeTemplateIdentity: SemanticRuntimeLspSessionOptions["activeTemplateIdentity"];
  private readonly linkedPresentationUri: SemanticRuntimeLspSessionOptions["linkedPresentationUri"];
  private readonly publishEffect: SemanticRuntimeLspSessionOptions["publishEffect"];
  private readonly retiringSessions = new Set<Promise<void>>();
  private readonly retirementFailures: unknown[] = [];
  private readonly diagnosticCache = new Map<string, SemanticRuntimeLspDiagnosticCacheEntry>();
  private workspace: SemanticRuntimeLspWorkspaceSession | null = null;
  private workspaceBoundaryKey: string;
  private workspaceGeneration = 0;
  private requestEpoch = 0;
  private diagnosticPublishOrdinal = 0;
  private closing = false;
  private disposal: Promise<void> | null = null;

  constructor(
    options: SemanticRuntimeLspSessionOptions,
  ) {
    this.documentUris = options.documentUris;
    this.isWorkerRetiring = options.isWorkerRetiring;
    this.openDocumentMetadata = options.openDocumentMetadata;
    this.activeTemplateIdentity = options.activeTemplateIdentity;
    this.linkedPresentationUri = options.linkedPresentationUri;
    this.publishEffect = options.publishEffect;
    const boundary = semanticWorkspaceBoundary(options.documentUris, []);
    this.workspaceBoundaryKey = boundary.key;
    // Only reads explicitly proved by the host policy may trust document/event push. Every other mutable input remains
    // pull-validated, including dependencies and filesystem structure outside complete watcher coverage.
    const policy = options.projectInputCurrentnessPolicy;
    this.projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
      options.projectInputHost,
      policy == null ? null : {
        authorityForRead: descriptor => {
          const currentness = policy.authorityForRead(descriptor);
          if (!this.closing && currentness?.mode === SemanticRuntimeProjectInputCurrentnessMode.PushObserved
            && (descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
              || descriptor.kind === SemanticRuntimeProjectInputReadKind.FileExistence)) {
            // An operation-local read or a retained older lease need not appear in the latest
            // project generation. Remember the push grant, not the current generation's manifest.
            this.synchronizedReads.add(this.documentUris.key(descriptor.fileName));
          }
          return currentness;
        },
      },
    );
    this.workspace = this.createManagedWorkspace(boundary);
  }

  configureWorkspace(projectRootHints: readonly string[] = []): void {
    this.assertLifecycleNotReentrant("configure-workspace");
    this.assertOpen();
    const boundary = semanticWorkspaceBoundary(this.documentUris, projectRootHints);
    if (this.workspaceBoundaryKey === boundary.key) {
      return;
    }
    const replacement = this.createManagedWorkspace(boundary);
    this.clearDiagnosticCache();
    this.workspaceBoundaryKey = boundary.key;
    this.requestEpoch += 1;
    this.workspaceGeneration += 1;
    this.synchronizedReads.clear();
    this.projectInputAuthority.advance(null);
    const retired = this.workspace;
    this.workspace = replacement;
    if (retired != null) {
      this.retireManagedWorkspace(retired.session);
    }
  }

  recordProjectTopologyChanged(filePaths: readonly string[] = []): void {
    this.assertOpen();
    this.clearDiagnosticCache();
    this.requestEpoch += 1;
    this.workspaceGeneration += 1;
    this.synchronizedReads.clear();
    this.projectInputAuthority.advance(filePaths.length === 0
      ? null
      : filePaths.map((filePath) => new SemanticRuntimeProjectInputChange(
          SemanticRuntimeProjectInputChangeKind.StructuralMembership,
          filePath,
        )));
  }

  mayDependOnFileContent(filePath: string): boolean {
    if (this.workspace?.session.mayDependOnFileContent(filePath) !== false) return true;
    const readKey = this.projectInputAuthority.fileContentReadKey(filePath);
    for (const entry of this.diagnosticCache.values()) {
      if (entry.receipt.observesProjectInput(readKey)) return true;
    }
    return false;
  }

  /** Retire the push-only witness on final close, independently of any change to the editor-visible text. */
  releaseSynchronizedFile(filePath: string): void {
    this.assertOpen();
    if (!this.synchronizedReads.delete(this.documentUris.key(filePath))) return;
    this.projectInputAuthority.advance([
      new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, filePath),
    ]);
  }

  recordSourceTextChanged(filePaths: readonly string[]): void {
    if (filePaths.length === 0) {
      throw new Error("A source-text change must identify at least one workspace file.");
    }
    this.evictDiagnosticCacheForFilePaths(filePaths);
    this.recordFileValuesChanged(filePaths);
  }

  /**
   * Revoke exact configuration values without claiming that source membership changed.
   * The retained source-world receipt decides whether the new value changes its semantic plan.
   */
  recordProjectConfigurationChanged(filePaths: readonly string[]): void {
    if (filePaths.length === 0) {
      throw new Error("A project-configuration change must identify at least one workspace file.");
    }
    this.clearDiagnosticCache();
    this.recordFileValuesChanged(filePaths);
  }

  private recordFileValuesChanged(filePaths: readonly string[]): void {
    this.assertOpen();
    for (const filePath of filePaths) this.synchronizedReads.delete(this.documentUris.key(filePath));
    this.projectInputAuthority.advance(filePaths.map((filePath) =>
      new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, filePath)));
    this.requestEpoch += 1;
  }

  /** Revoke every captured request operation without inventing a source or topology change. */
  invalidateRequests(): void {
    this.requestEpoch += 1;
  }

  dispose(): Promise<void> {
    this.assertLifecycleNotReentrant("dispose");
    if (this.disposal != null) {
      return this.disposal;
    }
    this.closing = true;
    this.synchronizedReads.clear();
    this.requestEpoch += 1;
    this.clearDiagnosticCache();
    const activeWorkspace = this.workspace;
    this.workspace = null;
    if (activeWorkspace != null) {
      this.retireManagedWorkspace(activeWorkspace.session);
    }
    const disposal = this.finishDisposal();
    this.disposal = disposal;
    return disposal;
  }

  /** One registered cursor read, not an arbitrary operation or retained response. */
  tryPresentCursor(
    kind: "hover" | "completion",
    uri: DocumentUri,
    position: Position,
    cancelled: (() => boolean) | null,
    checkPresentation: () => void,
    relatedVersion?: number,
  ) {
    const state = this.captureRequestState(cancelled);
    this.assertRequestStateActive(state);
    const file = this.documentUris.authoredHostPath(uri);
    const metadata = this.openDocumentMetadata(uri);
    if (!file || metadata?.uri !== uri || this.linkedPresentationUri?.(file) !== undefined) return;
    const scope: SemanticRuntimeLspOperationScope = {
      session: this, active: true, parent: semanticRuntimeLspOperationScopes.getStore() ?? null,
      assertActive: () => {
        this.assertRequestStateActive(state);
        checkPresentation();
      },
    };
    try {
      let document: SourceDocument;
      return semanticRuntimeLspOperationScopes.run(scope, () => {
        let refusal: string | undefined;
        const result = state.workspace.session[presentEditorCursor](kind, file, text => {
          document = new SourceDocument(Object.freeze({ ...metadata, text }));
          return { filePath: file, line: position.line, character: position.character, offset: document.offsetAt(position) };
        }, cursor => {
          const options = { documentUris: this.documentUris, originDocument: document, position };
          if (cursor.kind === "completion") {
            const mapped = mapSemanticRuntimeTemplateCompletions(cursor.answer, options);
            if (mapped.value) return { kind: cursor.kind, value: mapped.value };
            refusal = "completion edit mapping was blocked: " + mapped.failures.join(" ");
          } else {
            const mapped = mapSemanticRuntimeTemplateHover(cursor.answer, options);
            if (!mapped.failures.length) {
              if (cursor.related && mapped.value) {
                const key = canonicalTypeSystemPath(file);
                const { ownership, uniqueSources } = cursor.related;
                const uris = relatedFileSourceUris(ownership, this.documentUris, new Set([key])).filter(uri => {
                  const local = this.documentUris.authoredHostPath(uri);
                  return local && uniqueSources.has(canonicalTypeSystemPath(local));
                });
                if (uris.some(uri => this.documentUris.sameDocument(uri, file))) {
                  const resultId = stableDigest(uris);
                  return { kind: cursor.kind, value: { ...mapped.value, aureliaRelatedSources: {
                    documentVersion: metadata.version, resultId, uris,
                  } } };
                }
              }
              return { kind: cursor.kind, value: mapped.value };
            }
            refusal = "hover mapping was blocked: " + mapped.failures.join(" ");
          }
          return undefined;
        }, scope.assertActive, kind === "hover" && Number.isSafeInteger(relatedVersion) && relatedVersion === metadata.version);
        scope.assertActive();
        if (!result) return;
        if (result.value === undefined) {
          throw new ResponseError(LSPErrorCodes.RequestFailed, `Aurelia ${refusal ?? "cursor mapping failed."}`);
        }
        // The operation lease ends here. Retain only the request guard
        // for the turn between the synchronous read and protocol delivery.
        return { ...result.value, assertActive: () => this.assertRequestStateActive(state) };
      });
    } catch (error) {
      // Only a private proof failure can be re-admitted, never the loss
      // of the request, its presentation or the original workspace.
      scope.assertActive();
      if (error instanceof ManagedSemanticWorkspaceOperationStaleError) throw error;
      this.throwRequestFailure(state, error);
    } finally {
      scope.active = false;
    }
  }

  async runRequest<TResult>(
    isCancellationRequested: (() => boolean) | null,
    callback: (operation: SemanticRuntimeLspOperation) => TResult | PromiseLike<TResult>,
  ): Promise<TResult> {
    if (typeof callback !== "function") {
      throw new TypeError("Semantic-runtime LSP request callback must be a function.");
    }
    const state = this.captureRequestState(isCancellationRequested);
    this.assertRequestStateActive(state);
    let completed: SemanticRuntimeLspOperationCompletion<TResult> | ResponseError<unknown>;
    try {
      // Admission and reconciliation are shared by every waiter. Only the consumer callback below enters the exact
      // request scope, so one cancelled waiter cannot abort workspace progress owned by the session.
      completed = await state.workspace.session.run((context) =>
        this.runOperationCallback(state, context, (operation) => callback(operation)).catch((error: unknown) => {
          // Return the refusal through normal receipt validation, without
          // committing any effects from the failed callback.
          if (error instanceof ResponseError && semanticRefusal in error) return error;
          throw error;
        }));
    } catch (error) {
      this.throwRequestFailure(state, error);
    }
    this.assertRequestStateActive(state);
    if (completed instanceof ResponseError) throw completed;
    try {
      for (const effect of completed.effects) {
        this.assertRequestStateActive(state);
        await this.publishEffect(effect);
        this.assertRequestStateActive(state);
      }
    } catch (error) {
      this.throwRequestFailure(state, error);
    }
    this.assertRequestStateActive(state);
    return completed.value;
  }

  /** Read detached session-retention telemetry through the managed shared control boundary. */
  async analysisCacheOverview(
    request: SemanticRuntimeSessionAnalysisCacheOverviewRequest = {},
  ): Promise<SemanticRuntimeSessionAnalysisCacheOverviewResult> {
    const state = this.captureRequestState(null);
    this.assertRequestStateActive(state);
    try {
      const value = await state.workspace.session.analysisCacheOverview(
        request,
        (answer) => structuredClone(answer.value),
      );
      this.assertRequestStateActive(state);
      return value;
    } catch (error) {
      this.throwRequestFailure(state, error);
    }
  }

  /** Cheap lifecycle counters only; this does not acquire, open, or reconcile a semantic workspace incarnation. */
  supportState(): AureliaSupportSemanticSessionSnapshot {
    return Object.freeze({
      workspaceConfigured: this.workspace != null,
      workspaceGeneration: this.workspaceGeneration,
      requestEpoch: this.requestEpoch,
      diagnosticCacheEntries: this.diagnosticCache.size,
      retiringWorkspaceCount: this.retiringSessions.size,
      retirementFailureCount: this.retirementFailures.length,
      closing: this.closing,
      disposalStarted: this.disposal != null,
    });
  }

  /** Existing-incarnation cache counters only; never boots, reconciles, opens, or deepens semantic analysis. */
  detachedAnalysisCacheOverview(
    request: SemanticRuntimeSessionAnalysisCacheOverviewRequest = {},
  ): SemanticRuntimeSessionAnalysisCacheOverviewResult | null {
    const workspace = this.workspace;
    if (workspace == null) return null;
    return workspace.session.tryAnalysisCacheOverview(
      request,
      (answer) => structuredClone(answer.value),
    );
  }

  async runDiagnosticRequest<TItem>(
    isCancellationRequested: (() => boolean) | null,
    request: SemanticRuntimeLspDiagnosticRequest,
    render: SemanticRuntimeLspDiagnosticRenderer<TItem>,
    isPresentationCurrent?: () => boolean,
  ): Promise<SemanticRuntimeLspDiagnosticReport<TItem>> {
    if (typeof render !== "function") {
      throw new TypeError("Semantic-runtime LSP diagnostic renderer must be a function.");
    }
    const normalizedRequest = normalizeSemanticRuntimeLspDiagnosticRequest(request);
    const state = this.captureRequestState(isCancellationRequested);
    // A replacement editor can have the same text and semantic epoch. A
    // response guard alone is too late to stop mapper effects or cache writes.
    const requireCurrent = () => {
      this.assertRequestStateActive(state);
      if (isPresentationCurrent?.() === false) throw new SemanticRuntimeLspRequestAbortedError("stale");
    };
    requireCurrent();
    const publishOrdinal = ++this.diagnosticPublishOrdinal;
    const documentKey = this.documentUris.key(normalizedRequest.uri);
    const cacheKey = diagnosticCacheKey(documentKey, normalizedRequest);
    const cachedReport = this.diagnosticCache.get(cacheKey);
    if (cachedReport && cachedReport.resultId === normalizedRequest.previousResultId
      && cachedReport.requestEpoch === state.requestEpoch) {
      // The completed report already includes the exact mapping reads. A
      // matching presentation needs a fresh proof, not another composition
      // followed by a second validation of the same proof at egress.
      const identity = cachedReport.presentation?.deref();
      const samePresentation = () => this.diagnosticIdentity(normalizedRequest.uri, cachedReport.presentationKey) === identity;
      if (identity && samePresentation() && state.workspace.session.isCurrentForDelivery(cachedReport.receipt)
        && samePresentation()) {
        requireCurrent();
        if (this.diagnosticCache.get(cacheKey) === cachedReport
          && this.publishDiagnosticCacheEntry(cacheKey, { ...cachedReport, publishOrdinal })) {
          return { kind: "unchanged", resultId: cachedReport.resultId };
        }
      }
      requireCurrent();
    }
    let presentation: WeakRef<object> | undefined;

    const completed = await this.runOperationWithReceipt<
      SemanticRuntimeLspDiagnosticOperationOutcome<TItem>
    >(
      state,
      (operation, context) => {
        const snapshot = operation.documents.lookupDocumentSnapshot(normalizedRequest.uri);
        const presentationKey = diagnosticPresentationKey(
          this.documentUris,
          normalizedRequest.uri,
          snapshot,
        );
        const identity = snapshot?.version != null ? this.diagnosticIdentity(normalizedRequest.uri, presentationKey) : undefined;
        if (identity) presentation = new WeakRef(identity);
        const cached = this.diagnosticCache.get(cacheKey);
        if (
          cached != null
          && cached.resultId === normalizedRequest.previousResultId
          && cached.presentationKey === presentationKey
          && context.tryAbsorbReceipt(cached.receipt)
        ) {
          return {
            kind: "unchanged" as const,
            presentationKey,
            resultId: cached.resultId,
          };
        }
        return Promise.resolve(render(operation)).then((items) => ({
          kind: "full" as const,
          presentationKey,
          items: [...items],
        }));
      },
    );

    let receipt: ManagedSemanticWorkspaceOperationReceipt | null = completed.receipt;
    try {
      try {
        for (const effect of completed.value.effects) {
          requireCurrent();
          await this.publishEffect(effect);
        }
      } catch (error) {
        this.throwRequestFailure(state, error);
      }
      requireCurrent();
      const outcome = completed.value.value;
      const resultId = outcome.kind === "unchanged"
        ? outcome.resultId
        : diagnosticResultId(
            this.sessionIdentity,
            cacheKey,
            outcome.presentationKey,
            receipt,
            outcome.items,
          );
      const published = this.publishDiagnosticCacheEntry(cacheKey, {
        documentKey,
        presentationKey: outcome.presentationKey,
        resultId,
        receipt,
        publishOrdinal,
        requestEpoch: state.requestEpoch,
        presentation,
      });
      if (published) {
        receipt = null;
      }
      return outcome.kind === "unchanged"
        ? { kind: "unchanged", resultId }
        : { kind: "full", resultId, items: outcome.items };
    } finally {
      receipt?.dispose();
    }
  }

  private async runOperationCallback<TResult>(
    state: SemanticRuntimeLspRequestState,
    context: ManagedSemanticWorkspaceOperationContext,
    callback: (
      operation: SemanticRuntimeLspOperation,
      context: ManagedSemanticWorkspaceOperationContext,
    ) => TResult | PromiseLike<TResult>,
  ): Promise<SemanticRuntimeLspOperationCompletion<TResult>> {
    this.assertRequestStateActive(state);
    const generation = Object.freeze({
      requestEpoch: state.requestEpoch,
      workspaceGeneration: state.workspaceGeneration,
      sourceWorldRevision: context.sourceWorldRevision,
      fingerprint: `semantic-runtime:${this.sessionIdentity}:workspace-${state.workspaceGeneration}:source-world-${context.sourceWorldRevision}:request-${state.requestEpoch}`,
    });
    const token = this.createRequestToken(state, context, generation);
    const operation = this.createOperation(token);
    const operationScope: SemanticRuntimeLspOperationScope = {
      session: this,
      parent: semanticRuntimeLspOperationScopes.getStore() ?? null,
      assertActive: () => this.assertRequestTokenActive(token),
      active: true,
    };
    try {
      const value = await semanticRuntimeLspOperationScopes.run(
        operationScope,
        () => callback(operation, context),
      );
      this.assertRequestTokenActive(token);
      return Object.freeze({
        value,
        effects: Object.freeze([...token.effects]),
      });
    } finally {
      operationScope.active = false;
      token.active = false;
      token.documents.close();
    }
  }

  private async runOperationWithReceipt<TResult>(
    state: SemanticRuntimeLspRequestState,
    callback: (
      operation: SemanticRuntimeLspOperation,
      context: ManagedSemanticWorkspaceOperationContext,
    ) => TResult | PromiseLike<TResult>,
  ): Promise<{
    readonly value: SemanticRuntimeLspOperationCompletion<TResult>;
    readonly receipt: ManagedSemanticWorkspaceOperationReceipt;
  }> {
    try {
      // Receipt admission shares the same workspace transition; request cancellation begins with its callback.
      return await state.workspace.session.runWithReceipt((context) =>
        this.runOperationCallback(state, context, callback));
    } catch (error) {
      this.throwRequestFailure(state, error);
    }
  }

  /** Only a uniquely active, versioned template at the exact requested
   * presentation is eligible. All other cases still use a managed snapshot. */
  private diagnosticIdentity(uri: DocumentUri, presentationKey: string): object | undefined {
    if (!this.activeTemplateIdentity) return;
    try {
      const file = this.documentUris.authoredHostPath(uri);
      const metadata = this.openDocumentMetadata(uri);
      if (file == null || metadata?.uri !== uri || this.linkedPresentationUri?.(file) !== undefined
        || diagnosticPresentationKey(this.documentUris, uri, metadata) !== presentationKey) return;
      const identity = this.activeTemplateIdentity(file);
      return identity != null && typeof identity === "object" ? identity : undefined;
    } catch {
      return;
    }
  }

  private publishDiagnosticCacheEntry(
    cacheKey: string,
    entry: SemanticRuntimeLspDiagnosticCacheEntry,
  ): boolean {
    const existing = this.diagnosticCache.get(cacheKey);
    if (existing != null && existing.publishOrdinal > entry.publishOrdinal) {
      return false;
    }
    if (existing != null) {
      this.diagnosticCache.delete(cacheKey);
      if (existing.receipt !== entry.receipt) existing.receipt.dispose();
    }
    this.diagnosticCache.set(cacheKey, Object.freeze(entry));
    while (this.diagnosticCache.size > MAX_DIAGNOSTIC_CACHE_ENTRIES) {
      const oldestKey = this.diagnosticCache.keys().next().value;
      if (oldestKey == null) break;
      const oldest = this.diagnosticCache.get(oldestKey);
      this.diagnosticCache.delete(oldestKey);
      oldest?.receipt.dispose();
    }
    return true;
  }

  private evictDiagnosticCacheForFilePaths(filePaths: readonly string[]): void {
    const changedDocumentKeys = new Set(filePaths.map((filePath) =>
      this.documentUris.key(filePath)));
    for (const [cacheKey, entry] of this.diagnosticCache) {
      if (!changedDocumentKeys.has(entry.documentKey)) continue;
      this.diagnosticCache.delete(cacheKey);
      entry.receipt.dispose();
    }
  }

  private clearDiagnosticCache(): void {
    for (const entry of this.diagnosticCache.values()) {
      entry.receipt.dispose();
    }
    this.diagnosticCache.clear();
  }

  private createManagedWorkspace(
    boundary: ReturnType<typeof semanticWorkspaceBoundary>,
  ): SemanticRuntimeLspWorkspaceSession | null {
    if (boundary.descriptor == null) {
      return null;
    }
    const runtimeOptions = semanticRuntimeOptionsForWorkspaceDescriptor(boundary.descriptor, {
      projectInputAuthority: this.projectInputAuthority,
    });
    return Object.freeze({
      descriptorKey: boundary.key,
      session: new ManagedSemanticWorkspaceSession({ ...runtimeOptions, activeTemplateIdentity: this.activeTemplateIdentity }),
    });
  }

  private retireManagedWorkspace(session: ManagedSemanticWorkspaceSession): void {
    let retirement: Promise<void>;
    try {
      retirement = session.dispose();
    } catch (error) {
      this.retirementFailures.push(error);
      return;
    }
    const tracked = retirement.then(
      () => {
        this.retiringSessions.delete(tracked);
      },
      (error: unknown) => {
        this.retiringSessions.delete(tracked);
        this.retirementFailures.push(error);
      },
    );
    this.retiringSessions.add(tracked);
  }

  private async finishDisposal(): Promise<void> {
    await Promise.all([...this.retiringSessions]);
    if (this.retirementFailures.length === 1) {
      throw this.retirementFailures[0];
    }
    if (this.retirementFailures.length > 1) {
      throw new AggregateError(
        [...this.retirementFailures],
        "Failed to retire one or more managed semantic-runtime LSP workspaces.",
      );
    }
  }

  private captureRequestState(
    isCancellationRequested: (() => boolean) | null,
  ): SemanticRuntimeLspRequestState {
    this.assertOpen();
    const workspace = this.workspace;
    if (workspace == null) {
      throw new Error("Cannot run a semantic-runtime LSP request before the workspace is configured.");
    }
    const retiring = this.isWorkerRetiring;
    return Object.freeze({
      requestEpoch: this.requestEpoch,
      workspaceGeneration: this.workspaceGeneration,
      isCancellationRequested: retiring == null ? isCancellationRequested
        : () => retiring() || isCancellationRequested?.() === true,
      workspace,
    });
  }

  private createRequestToken(
    state: SemanticRuntimeLspRequestState,
    context: ManagedSemanticWorkspaceOperationContext,
    generation: SemanticRuntimeLspGeneration,
  ): SemanticRuntimeLspRequestToken {
    // The liveness closures need the fully assembled token but are not invoked by construction.
    // eslint-disable-next-line prefer-const
    let token!: SemanticRuntimeLspRequestToken;
    const documents = new SemanticRuntimeLspOperationDocumentsScope(
      this.documentUris,
      this.openDocumentMetadata,
      this.linkedPresentationUri,
      context,
      () => this.assertRequestTokenActive(token),
      (error) => this.throwOperationFailure(token, error),
    );
    const runtime = managedSemanticRuntimeReadFacadeForLspOperation(
      context.runtime,
      () => this.assertRequestTokenActive(token),
      (error) => this.throwOperationFailure(token, error),
    );
    token = {
      requestEpoch: state.requestEpoch,
      isCancellationRequested: state.isCancellationRequested,
      context,
      generation,
      effects: [],
      active: true,
      documents,
      runtime,
    };
    return token;
  }

  private createOperation(token: SemanticRuntimeLspRequestToken): SemanticRuntimeLspOperation {
    const operation: SemanticRuntimeLspOperation = {
      generation: token.generation,
      documents: token.documents,
      deferEffect: (effect) => {
        this.assertRequestTokenActive(token);
        token.effects.push(normalizeSemanticRuntimeLspDeferredEffect(effect));
      },
      workspaceSummary: (includeProjects) => this.workspaceSummary(token, includeProjects),
      projectCandidates: (selection) => this.runtimeForOperation(token).projectCandidates(selection, "lsp-cursor"),
      sourceFiles: projectKey => this.collectRows<SemanticSourceFilesResult>(
        this.runtimeForOperation(token), SemanticAppQueryKind.SourceFiles, 200, { projectKey }, token,
      ),
      authoredSourceOwnership: (uri) => this.authoredSourceOwnership(uri, token),
      buildProfile: (projectKey, command) => this.runtimeForOperation(token).buildProfile({
        projectKey, command, inquiryProfile: "lsp-cursor",
      }),
      frameworkReport: (projectKey, compareTo) => this.runtimeForOperation(token).frameworkReport({
        projectKey, compareTo, inquiryProfile: "lsp-cursor", signal: reviewSignal(),
      }),
      routerMigration: (request) => this.runtimeForOperation(token).routerMigration({
        ...request, inquiryProfile: "lsp-cursor", signal: reviewSignal(),
      }),
      routerMigrationSites: request => this.runtimeForOperation(token).routerMigrationSites({
        ...request, inquiryProfile: "lsp-cursor", signal: reviewSignal(),
      }),
      routerMigrationEdit: (request) => this.runtimeForOperation(token).routerMigrationEdit({
        ...request, inquiryProfile: "lsp-cursor", signal: reviewSignal(),
      }),
      nativeProjectConfigurations: (sourceUris) => this.nativeProjectConfigurations(sourceUris, token),
      analysisLimitations: (projectKey) => this.analysisLimitations(projectKey, token),
      frameworkCapabilityExplanation: (projectKey, uri, position, frameworkCapability) =>
        this.frameworkCapabilityExplanation(projectKey, uri, position, frameworkCapability, token),
      bindingUncertaintyExplanation: (projectKey, uri, position) =>
        this.bindingUncertaintyExplanation(projectKey, uri, position, token),
      attributeInterpretationExplanation: (projectKey, uri, position) =>
        this.attributeInterpretationExplanation(projectKey, uri, position, token),
      projectConfigurationDiagnostics: (uri) => this.projectConfigurationDiagnostics(uri, token),
      templateCompletions: (uri, position) => this.templateCompletions(uri, position, token),
      appDiagnostics: (document) => this.appDiagnostics(document, token),
      navigationContext: (uri, position, includeIncoming) => this.navigationContext(uri, position, token, includeIncoming),
      templateHover: (uri, position) => this.runtimeForOperation(token).templateHover(this.cursorRequest(uri, position, token)),
      templateCursorInfo: (uri, position, routerComparison) => this.templateCursorInfo(uri, position, token, routerComparison),
      templateReferences: (uri, position, includeDeclaration, scope = "workspace") =>
        this.templateReferences(uri, position, includeDeclaration, scope, token),
      templateRename: (uri, position, newName) => this.templateRename(uri, position, token, newName),
      templateRenameFromTypeScript: (uri, position, newName) =>
        this.templateRenameFromTypeScript(uri, position, token, newName),
      actionMenu: (uri, position, invoked) => this.actionMenu(uri, position, invoked, token),
      templateDiagnosticAbsentAt: (uri, position) => this.templateDiagnosticAbsentAt(uri, position, token),
      templateCodeActions: (uri, position) => this.templateCodeActions(uri, position, token),
      resourceDefinitions: uri => this.resourceDefinitions(token, uri),
      resourceInventory: (projectKey, includeTypeSurfaces, applicationEntrypointPolicy) =>
        this.resourceInventory(projectKey, includeTypeSurfaces, token, applicationEntrypointPolicy),
      projectsOwningDocument: (document) => this.projectsOwningDocument(document, token),
      templateResourceAvailability: (
        projectKey,
        uri,
        position,
        templateResourceScopeIdentityKey,
        applicationEntrypointPolicy,
      ) =>
        this.templateResourceAvailability(
          projectKey,
          uri,
          position,
          templateResourceScopeIdentityKey,
          token,
          applicationEntrypointPolicy,
        ),
      resourceAvailabilityExplanation: (
        projectKey,
        uri,
        position,
        resourceIdentityKey,
        templateResourceScopeIdentityKey,
      ) => this.resourceAvailabilityExplanation(
        projectKey,
        uri,
        position,
        resourceIdentityKey,
        templateResourceScopeIdentityKey,
        token,
      ),
      templateDocumentOwnership: (project) => this.templateDocumentOwnership(project, token),
      templateInlayHints: (document) => this.templateInlayHints(document, token),
      templateSemanticTokens: (document) => this.templateSemanticTokens(document, token),
      templateFoldingRanges: (document) => this.templateFoldingRanges(document, token),
    };
    return Object.freeze(operation);
  }

  private assertRequestTokenActive(token: SemanticRuntimeLspRequestToken): void {
    if (!token.active) {
      throw new Error("Cannot use a semantic-runtime LSP operation after its request callback has closed.");
    }
    if (token.isCancellationRequested?.() === true) {
      throw new SemanticRuntimeLspRequestAbortedError("cancelled");
    }
    if (token.requestEpoch !== this.requestEpoch) {
      throw new SemanticRuntimeLspRequestAbortedError("stale");
    }
  }

  private throwOperationFailure(token: SemanticRuntimeLspRequestToken, error: unknown): never {
    this.assertRequestTokenActive(token);
    if (isSemanticRuntimeAnalysisCurrentnessError(error)) {
      throw new SemanticRuntimeLspRequestAbortedError("stale", error);
    }
    throw error;
  }

  private assertRequestStateActive(state: SemanticRuntimeLspRequestState): void {
    if (state.isCancellationRequested?.() === true) {
      throw new SemanticRuntimeLspRequestAbortedError("cancelled");
    }
    if (state.requestEpoch !== this.requestEpoch || state.workspace !== this.workspace) {
      throw new SemanticRuntimeLspRequestAbortedError("stale");
    }
  }

  private throwRequestFailure(state: SemanticRuntimeLspRequestState, error: unknown): never {
    if (state.isCancellationRequested?.() === true) {
      throw new SemanticRuntimeLspRequestAbortedError("cancelled", error);
    }
    if (state.requestEpoch !== this.requestEpoch || state.workspace !== this.workspace) {
      throw new SemanticRuntimeLspRequestAbortedError("stale", error);
    }
    if (
      error instanceof ManagedSemanticWorkspaceOperationStaleError
      || isSemanticRuntimeAnalysisCurrentnessError(error)
    ) {
      throw new SemanticRuntimeLspRequestAbortedError("stale", error);
    }
    throw error;
  }

  private assertOpen(): void {
    if (this.closing) {
      throw new Error("Cannot use a semantic-runtime LSP session after disposal has begun.");
    }
  }

  private assertLifecycleNotReentrant(action: SemanticRuntimeLspLifecycleAction): void {
    for (
      let scope: SemanticRuntimeLspOperationScope | null =
        semanticRuntimeLspOperationScopes.getStore() ?? null;
      scope != null;
      scope = scope.parent
    ) {
      if (scope.active && scope.session === this) {
        throw new SemanticRuntimeLspReentrantLifecycleError(action);
      }
    }
  }

  private workspaceSummary(
    token: SemanticRuntimeLspRequestToken,
    includeProjects = false,
  ): Promise<SemanticRuntimeAnswer<SemanticRuntimeSummary>> {
    const runtime = this.runtimeForOperation(token);
    if (includeProjects) {
      return drainSemanticRuntimePages({
        label: "workspace project",
        assertActive: () => this.assertRequestTokenActive(token),
        readPage: (cursor) => Promise.resolve(runtime.summary({ projectPage: { size: 200, cursor }, inquiryProfile: "lsp-cursor" })),
        rowsForValue: (value) => value.projects,
        mergeValue: (value, projects) => ({ ...value, projects }),
      });
    }
    const answer = runtime.summary({ projectPage: { size: 0 }, inquiryProfile: "lsp-cursor" });
    this.assertRequestTokenActive(token);
    return Promise.resolve(answer);
  }

  private authoredSourceOwnership(
    uri: DocumentUri,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticAuthoredSourceOwnershipResult>> {
    const sourceFilePath = this.documentUriHostPath(uri);
    const runtime = this.runtimeForOperation(token);
    const answer = runtime.authoredSourceOwnership({ sourceFilePath, inquiryProfile: "lsp-cursor" });
    this.assertRequestTokenActive(token);
    return Promise.resolve(answer);
  }

  private async nativeProjectConfigurations(
    sourceUris: readonly DocumentUri[],
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticNativeProjectConfigurationsResult>> {
    const sourceFilePaths = sourceUris.flatMap((uri) => {
      const filePath = this.documentUris.authoredHostPath(uri);
      return filePath == null ? [] : [filePath];
    });
    const runtime = this.runtimeForOperation(token);
    return drainSemanticRuntimePages({
      label: "native project configuration",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => Promise.resolve(runtime.nativeProjectConfigurations({
        sourceFilePaths,
        page: { size: 200, cursor },
        inquiryProfile: "lsp-cursor",
      })),
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows) => ({ ...terminalValue, rows }),
    });
  }

  private async projectConfigurationDiagnostics(
    uri: DocumentUri,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticProjectConfigurationDiagnosticsResult>> {
    const sourceFilePath = this.documentUriHostPath(uri);
    const runtime = this.runtimeForOperation(token);
    return drainSemanticRuntimePages({
      label: "native project-configuration diagnostic",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => Promise.resolve(runtime.projectConfigurationDiagnostics({
        sourceFilePaths: [sourceFilePath],
        page: { size: 200, cursor },
        inquiryProfile: "lsp-cursor",
      })),
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows) => ({ ...terminalValue, rows }),
    });
  }

  private async templateCompletions(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateCompletionResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    return drainSemanticRuntimePages({
      label: "template completion",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateCompletions,
        sourceFilePath: cursorInput.filePath,
        cursor: cursorInput,
        // The editor always drains completion. Ask for the full list without a JSON page budget.
        page: { cursor },
        pagePolicy: { templateCompletions: "all" },
        inquiryProfile: "lsp-cursor",
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticTemplateCompletionResult>>,
      rowsForValue: (value) => value.candidates,
      mergeValue: (terminalValue, candidates) => ({
        ...terminalValue,
        candidates,
      }),
    });
  }

  private async appDiagnostics(
    document: TextDocument,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>> {
    const runtime = this.runtimeForOperation(token);
    const filePath = this.documentHostPath(document);
    return drainSemanticRuntimePages({
      label: "app diagnostic",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.AppDiagnostics,
        sourceFile: { filePath },
        sourceFilePath: filePath,
        page: { size: 200, cursor },
        inquiryProfile: "lsp-diagnostics",
        diagnosticProjection: "type-projection",
        analysisDepth: "binding-observation",
        includeAuthoringTemplates: true,
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows) => ({
        ...terminalValue,
        displayText: `${rows.length} app diagnostic row(s).`,
        rows,
        presentation: appDiagnosticPresentation(rows, true),
      }),
    });
  }

  private async navigationContext(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
    includeIncoming = false,
  ): Promise<SemanticRuntimeAnswer<SemanticNavigationContext>> {
    const runtime = this.runtimeForOperation(token);
    const cursor = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.NavigationContext, sourceFilePath: cursor.filePath, cursor,
      ...(includeIncoming && { includeIncoming }),
      inquiryProfile: "lsp-cursor", includeAuthoringTemplates: true, appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticNavigationContext>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private cursorRequest(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
    routerComparison?: RouterComparison,
  ) {
    const cursorInput = this.operationSourceCursor(uri, position, token);
    return {
      kind: SemanticAppQueryKind.TemplateCursorInfo,
      ...(routerComparison == null ? {} : { routerComparison }),
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      inquiryProfile: "lsp-cursor",
      diagnosticProjection: "type-projection",
      analysisDepth: "binding-observation",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    } as const;
  }

  private async templateCursorInfo(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
    routerComparison?: RouterComparison,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>> {
    const answer = await this.runtimeForOperation(token).answerAppQuery(
      this.cursorRequest(uri, position, token, routerComparison),
    ) as SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async templateReferences(
    uri: DocumentUri,
    position: Position,
    includeDeclaration: boolean,
    scope: "workspace" | "origin-document",
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateReferencesResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    return drainSemanticRuntimePages({
      label: "template reference",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateReferences,
        sourceFilePath: cursorInput.filePath,
        // A highlight needs every owner of this template but no unrelated
        // authoring templates. Find References still needs the whole family.
        ...(scope === "origin-document" ? { originDocumentOnly: true } : {}),
        cursor: cursorInput,
        includeDeclaration,
        page: { size: 200, cursor },
        inquiryProfile: "lsp-cursor",
        diagnosticProjection: "type-projection",
        analysisDepth: "binding-observation",
        includeAuthoringTemplates: true,
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticTemplateReferencesResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows) => ({
        ...terminalValue,
        displayText: `${rows.length} template reference row(s).`,
        rows,
      }),
    });
  }

  private async templateRename(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
    newName?: string | null,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateRenameResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateRename,
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      ...(newName == null ? {} : { newName }),
      inquiryProfile: "lsp-cursor",
      diagnosticProjection: "type-projection",
      analysisDepth: "binding-observation",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticTemplateRenameResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async templateRenameFromTypeScript(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
    newName?: string | null,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateRenameResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateRenameFromTypeScript,
      // F2 may otherwise give TypeScript sole control before the user
      // types a destination or the compiler changes underneath the input.
      retainDormantListeners: true,
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      ...(newName == null ? {} : { newName }),
      inquiryProfile: "lsp-cursor",
      diagnosticProjection: "type-projection",
      analysisDepth: "binding-observation",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticTemplateRenameResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  /** Automatic empty-context lightbulbs are common at startup. Every repair
   * starts from the same raw template diagnostic scan, not from the
   * editor's (possibly empty) list. A complete page with no touching source
   * can prove absence; it can never authorize an edit. */
  private async templateDiagnosticAbsentAt(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<boolean> {
    const runtime = this.runtimeForOperation(token);
    const cursor = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateDiagnostics,
      sourceFile: { filePath: cursor.filePath },
      sourceFilePath: cursor.filePath,
      inquiryProfile: "lsp-cursor",
      diagnosticProjection: "type-projection",
      analysisDepth: "binding-observation",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
      page: { size: 200 },
    }) as SemanticRuntimeAnswer<SemanticTemplateDiagnosticsResult>;
    this.assertRequestTokenActive(token);
    const { page, value } = answer;
    if (answer.result !== SemanticRuntimeAnswerResult.Answered || answer.coverage !== SemanticRuntimeAnswerCoverage.Complete
      || answer.diagnosticOmissions?.length || cursor.offset == null || value.templateScope.request !== "template-file"
      || value.templateScope.representation !== "represented" || value.templateScope.discoveryTruncated
      || !page?.exhausted || page.cursor != null || page.nextCursor != null
      || page.cursorProblem != null || page.returnedRows !== value.rows.length || page.totalRows !== value.rows.length) return false;
    // Test a superset of the repair selector. An offset on an anchor in
    // another file can force the normal plan, not exclude a real repair.
    return !value.rows.some(row => semanticSourceReferenceContainsOffset(row.source, cursor.offset));
  }

  private async actionMenu(
    uri: DocumentUri, position: Position, invoked: boolean, token: SemanticRuntimeLspRequestToken,
  ) {
    const runtime = this.runtimeForOperation(token);
    const cursor = this.operationSourceCursor(uri, position, token);
    const result = await runtime.answerAppQueries({
      documentActionMenu: true,
      queries: [
        { kind: SemanticAppQueryKind.TemplateCodeActions, cursor, diagnosticProjection: "type-projection" },
        ...(invoked ? [
          { kind: SemanticAppQueryKind.BindingUncertaintyExplanation, cursor },
          { kind: SemanticAppQueryKind.AttributeInterpretationExplanation, cursor },
        ] : []),
      ],
      sourceFilePath: cursor.filePath, inquiryProfile: "lsp-cursor",
      analysisDepth: "binding-observation", includeAuthoringTemplates: true, appRetention: "retain-app",
    });
    this.assertRequestTokenActive(token);
    const [repairs, binding, attribute] = result.value.rows;
    if (repairs?.queryKind !== SemanticAppQueryKind.TemplateCodeActions
      || (invoked && (binding?.queryKind !== SemanticAppQueryKind.BindingUncertaintyExplanation
        || attribute?.queryKind !== SemanticAppQueryKind.AttributeInterpretationExplanation))) {
      throw new Error("Missing code action menu response.");
    }
    return {
      repairs: repairs.answer as SemanticRuntimeAnswer<SemanticTemplateCodeActionsResult>,
      binding: binding?.answer as SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult> | undefined,
      attribute: attribute?.answer as SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult> | undefined,
    };
  }

  private async templateCodeActions(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateCodeActionsResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateCodeActions,
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      inquiryProfile: "lsp-cursor",
      diagnosticProjection: "type-projection",
      analysisDepth: "binding-observation",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticTemplateCodeActionsResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async resourceDefinitions(
    token: SemanticRuntimeLspRequestToken,
    uri?: DocumentUri,
  ): Promise<SemanticRuntimeAnswer<SemanticResourceDefinitionsResult>> {
    const runtime = this.runtimeForOperation(token);
    // Preserve the script's boot owner. The workspace-symbol request
    // has no single origin and still uses the original project-wide path.
    const selected = uri == null ? {} : { sourceFilePath: this.documentUriHostPath(uri) };
    return this.collectRows(runtime, SemanticAppQueryKind.ResourceDefinitions, 500, selected, token);
  }

  private async resourceInventory(
    projectKey: string,
    includeTypeSurfaces: boolean,
    token: SemanticRuntimeLspRequestToken,
    applicationEntrypointPolicy?: SemanticApplicationEntrypointPolicy,
  ): Promise<SemanticRuntimeAnswer<SemanticResourceInventoryResult>> {
    const runtime = this.runtimeForOperation(token);
    return drainSemanticRuntimePages({
      label: "resource inventory",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.ResourceInventory,
        projectKey,
        ...(applicationEntrypointPolicy == null ? {} : { applicationEntrypointPolicy }),
        templateAnalysisBreadth: "resource-local",
        includeTypeSurfaces,
        page: { size: 500, cursor },
        inquiryProfile: "lsp-cursor",
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticResourceInventoryResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows) => ({
        ...terminalValue,
        rows,
      }),
    });
  }

  private async analysisLimitations(
    projectKey: string,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticAnalysisLimitationsResult>> {
    const runtime = this.runtimeForOperation(token);
    return drainSemanticRuntimePages({
      label: "analysis limitation",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.AnalysisLimitations,
        projectKey,
        templateAnalysisBreadth: "resource-local",
        page: { size: 500, cursor },
        inquiryProfile: "lsp-cursor",
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticAnalysisLimitationsResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows) => ({
        ...terminalValue,
        displayText: `Returned ${rows.length} analysis limitation(s).`,
        rows,
      }),
    });
  }

  private async frameworkCapabilityExplanation(
    projectKey: string,
    uri: DocumentUri,
    position: Position,
    frameworkCapability: FrameworkRegistrationCapability,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticFrameworkCapabilityExplanationResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.FrameworkCapabilityExplanation,
      projectKey,
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      frameworkCapability,
      inquiryProfile: "lsp-cursor",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticFrameworkCapabilityExplanationResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async bindingUncertaintyExplanation(
    projectKey: string | null,
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.BindingUncertaintyExplanation,
      ...(projectKey == null ? {} : { projectKey }),
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      inquiryProfile: "lsp-cursor",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async attributeInterpretationExplanation(
    projectKey: string | null,
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.AttributeInterpretationExplanation,
      ...(projectKey == null ? {} : { projectKey }),
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      inquiryProfile: "lsp-cursor",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async projectsOwningDocument(
    document: TextDocument,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<readonly SemanticProjectCandidateSummary[]> {
    const ownership = await this.authoredSourceOwnership(document.uri, token);
    const projectKeys = ownership.value.owners.map(owner => owner.projectKey);
    if (!projectKeys.length) return [];
    return this.runtimeForOperation(token).projectCandidates({ projectKeys }, "lsp-cursor").value
      .filter(project => project.shapeKind === "aurelia-app");
  }

  private async templateResourceAvailability(
    projectKey: string,
    uri: DocumentUri,
    position: Position,
    templateResourceScopeIdentityKey: string | null,
    token: SemanticRuntimeLspRequestToken,
    applicationEntrypointPolicy?: SemanticApplicationEntrypointPolicy,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateResourceAvailability,
      projectKey,
      ...(applicationEntrypointPolicy == null ? {} : { applicationEntrypointPolicy }),
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      ...(templateResourceScopeIdentityKey == null ? {} : { templateResourceScopeIdentityKey }),
      inquiryProfile: "lsp-cursor",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async resourceAvailabilityExplanation(
    projectKey: string,
    uri: DocumentUri,
    position: Position,
    resourceIdentityKey: string,
    templateResourceScopeIdentityKey: string | null,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticResourceAvailabilityExplanationResult>> {
    const runtime = this.runtimeForOperation(token);
    const cursorInput = this.operationSourceCursor(uri, position, token);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.ResourceAvailabilityExplanation,
      projectKey,
      sourceFilePath: cursorInput.filePath,
      cursor: cursorInput,
      resourceIdentityKey,
      ...(templateResourceScopeIdentityKey == null ? {} : { templateResourceScopeIdentityKey }),
      inquiryProfile: "lsp-cursor",
      analysisDepth: "runtime-topology",
      includeAuthoringTemplates: true,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticResourceAvailabilityExplanationResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async templateDocumentOwnership(
    project: Parameters<SemanticRuntimeLspOperation["templateDocumentOwnership"]>[0],
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult>> {
    const runtime = this.runtimeForOperation(token);
    // Both Related and language-mode admission need the same compact source
    // set. The runtime can seal it without opening a full app, or reuse a
    // compatible warm app. Never ask for feature handles or dormant templates.
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateDocumentOwnership,
      ...(typeof project === "string" ? { projectKey: project } : project),
      inquiryProfile: "lsp-cursor",
      analysisDepth: "runtime-topology",
      templateAnalysisBreadth: "resource-local",
      includeAuthoringTemplates: false,
      appRetention: "retain-app",
    }) as SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult>;
    this.assertRequestTokenActive(token);
    return answer;
  }

  private async templateInlayHints(
    document: TextDocument,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateInlayHintsResult>> {
    const runtime = this.runtimeForOperation(token);
    const filePath = this.documentHostPath(document);
    return drainSemanticRuntimePages({
      label: "template inlay hint",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateInlayHints,
        sourceFile: { filePath },
        sourceFilePath: filePath,
        page: { size: 200, cursor },
        inquiryProfile: "lsp-cursor",
        analysisDepth: "binding-observation",
        includeAuthoringTemplates: true,
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticTemplateInlayHintsResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (_terminalValue, rows) => ({
        displayText: `${rows.length} template inlay hint row(s).`,
        rows,
      }),
    });
  }

  private async templateSemanticTokens(
    document: TextDocument,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateSemanticTokensResult>> {
    const runtime = this.runtimeForOperation(token);
    const filePath = this.documentHostPath(document);
    return drainSemanticRuntimePages({
      label: "template semantic token",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateSemanticTokens,
        sourceFile: { filePath },
        sourceFilePath: filePath,
        page: { size: 500, cursor },
        inquiryProfile: "lsp-cursor",
        analysisDepth: "runtime-topology",
        templateAnalysisBreadth: "resource-local",
        includeAuthoringTemplates: true,
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticTemplateSemanticTokensResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (_terminalValue, rows) => ({
        displayText: `${rows.length} template semantic token row(s).`,
        rows,
      }),
    });
  }

  private async templateFoldingRanges(
    document: TextDocument,
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateFoldingRangesResult>> {
    const runtime = this.runtimeForOperation(token);
    const filePath = this.documentHostPath(document);
    return drainSemanticRuntimePages({
      label: "template folding range",
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateFoldingRanges,
        sourceFile: { filePath },
        sourceFilePath: filePath,
        page: { size: 500, cursor },
        inquiryProfile: "lsp-cursor",
        analysisDepth: "runtime-topology",
        templateAnalysisBreadth: "resource-local",
        includeAuthoringTemplates: true,
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<SemanticTemplateFoldingRangesResult>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (_terminalValue, rows) => ({
        displayText: `${rows.length} template folding range row(s).`,
        rows,
      }),
    });
  }

  private runtimeForOperation(token: SemanticRuntimeLspRequestToken): ManagedSemanticWorkspaceRuntimeReadFacade {
    this.assertRequestTokenActive(token);
    return token.runtime;
  }

  private operationSourceCursor(
    uri: DocumentUri,
    position: Position,
    token: SemanticRuntimeLspRequestToken,
  ): SemanticRuntimeSourceCursorInput {
    const document = token.documents.ensureProgramDocument(uri);
    if (document == null) {
      throw new Error(`Cannot resolve an operation-owned document for cursor input: ${uri}`);
    }
    const filePath = this.documentHostPath(document);
    return {
      filePath,
      line: position.line,
      character: position.character,
      offset: document.offsetAt(position),
    };
  }

  private documentHostPath(document: TextDocument): string {
    return this.documentUriHostPath(document.uri);
  }

  private documentUriHostPath(uri: DocumentUri): string {
    const filePath = this.documentUris.authoredHostPath(uri);
    if (filePath == null) {
      throw new Error(`Cannot project document URI into the workspace host: ${uri}`);
    }
    return filePath;
  }

  private async collectRows<T extends { readonly rows: readonly unknown[] }>(
    runtime: ManagedSemanticWorkspaceRuntimeReadFacade,
    kind: SemanticAppQueryKind,
    pageSize: number,
    extraRequest: Record<string, unknown> = {},
    token: SemanticRuntimeLspRequestToken,
  ): Promise<SemanticRuntimeAnswer<T>> {
    return drainSemanticRuntimePages({
      label: kind,
      assertActive: () => this.assertRequestTokenActive(token),
      readPage: (cursor) => runtime.answerAppQuery({
        kind,
        ...extraRequest,
        page: { size: pageSize, cursor },
        inquiryProfile: "lsp-cursor",
        includeAuthoringTemplates: true,
        appRetention: "retain-app",
      }) as Promise<SemanticRuntimeAnswer<T>>,
      rowsForValue: (value) => value.rows,
      mergeValue: (terminalValue, rows): T => ({
        ...terminalValue,
        rows,
      }),
    });
  }

}

class SemanticRuntimeLspOperationDocumentsScope implements SemanticRuntimeLspOperationDocuments {
  private active = true;
  // Share only the immutable documents within this operation. Access checks
  // still run at each entry point; a readable dependency is not an edit target.
  private readonly workspaceDocuments = new Map<DocumentUri, SourceDocument | null>();
  private readonly externalDocuments = new Map<DocumentUri, SourceDocument | null>();

  constructor(
    private readonly documentUris: WorkspaceDocumentUris,
    private readonly openDocumentMetadata: SemanticRuntimeLspSessionOptions["openDocumentMetadata"],
    private readonly linkedPresentationUri: SemanticRuntimeLspSessionOptions["linkedPresentationUri"],
    private readonly context: ManagedSemanticWorkspaceOperationContext,
    private readonly assertRequestActive: () => void,
    private readonly throwOperationFailure: (error: unknown) => never,
  ) {}

  openDocument(uri: DocumentUri): TextDocument | null {
    this.assertActive();
    if (!this.documentUris.ownsDocument(uri)) {
      return null;
    }
    return this.workspaceDocument(uri, "open");
  }

  ensureProgramDocument(uri: DocumentUri): SourceDocument | null {
    this.assertActive();
    return this.documentUris.ownsDocument(uri) ? this.lookupWorkspaceDocument(uri) : null;
  }

  lookupDocumentSnapshot(uri: DocumentUri): SemanticRuntimeLspDocumentSnapshot | null {
    return this.ensureProgramDocument(uri)?.snapshot ?? null;
  }

  lookupWorkspaceDocument(uri: DocumentUri): SourceDocument | null {
    this.assertActive();
    return this.workspaceDocument(uri, "workspace");
  }

  private workspaceDocument(uri: DocumentUri, scope: "open" | "workspace"): SourceDocument | null {
    const canonical = this.documentUris.resolve(uri).uri;
    if (this.workspaceDocuments.has(canonical)) {
      const document = this.workspaceDocuments.get(canonical) ?? null;
      return scope === "open" && document?.snapshot.version == null ? null : document;
    }
    const filePath = this.documentUris.workspaceHostPath(canonical);
    if (filePath == null) {
      this.workspaceDocuments.set(canonical, null);
      return null;
    }
    const metadata = this.readOpenDocumentMetadata(canonical);
    // A clean open need not change the semantic generation. Pin the version
    // and BOM policy only with the bytes, never on a metadata-only miss.
    if (scope === "open" && metadata == null) return null;
    // A linked dirty dependency is authoritative for analysis, but its text cannot establish
    // cursor coordinates or a versionless workspace edit against the other path on disk.
    // Nor can a dirty locator lend its version to new disk bytes after retargeting.
    if (this.linkedPresentationUri?.(filePath) !== undefined) {
      this.workspaceDocuments.set(canonical, null);
      return null;
    }
    const text = this.readSourceText(filePath);
    const snapshot = text == null
      ? null
      : Object.freeze({
          uri: metadata?.uri ?? canonical,
          languageId: metadata?.languageId ?? languageIdForSource(filePath),
          version: metadata?.version ?? null,
          text,
        });
    const document = snapshot == null ? null : new SourceDocument(snapshot);
    this.workspaceDocuments.set(canonical, document);
    return document;
  }

  lookupReadableDocument(uri: DocumentUri, purpose?: "definition"): SourceDocument | null {
    this.assertActive();
    const document = this.lookupWorkspaceDocument(uri);
    if (document != null) return document;
    const resolved = this.documentUris.resolve(uri);
    const canonical = resolved.uri;
    if (resolved.hostPath == null) return null;
    const presentation = this.linkedPresentationUri?.(resolved.hostPath);
    if (presentation !== undefined) {
      // F12 can follow a unique live alias, but never invent coordinates on the saved dependency.
      // Do not change the document lookup used for edits, diagnostics or request admission.
      if (purpose !== "definition" || !presentation) return null;
      const live = this.ensureProgramDocument(presentation);
      return live?.snapshot.version != null && live.snapshot.text === this.readSourceText(resolved.hostPath)
        ? live : null;
    }
    if (this.documentUris.workspaceHostPath(canonical) != null) return null;
    if (!this.externalDocuments.has(canonical)) {
      const text = this.readSourceText(resolved.hostPath);
      this.externalDocuments.set(canonical, text == null ? null : new SourceDocument(Object.freeze({
        uri: canonical, languageId: languageIdForSource(canonical), version: null, text,
      })));
    }
    return this.externalDocuments.get(canonical) ?? null;
  }

  close(): void {
    this.active = false;
    this.workspaceDocuments.clear();
    this.externalDocuments.clear();
  }

  private readOpenDocumentMetadata(uri: DocumentUri): SemanticRuntimeLspOpenDocumentMetadata | null {
    this.assertActive();
    let metadata: SemanticRuntimeLspOpenDocumentMetadata | null;
    try {
      metadata = this.openDocumentMetadata(uri);
    } catch (error) {
      this.throwOperationFailure(error);
    }
    this.assertActive();
    if (metadata != null && !this.documentUris.sameDocument(metadata.uri, uri)) {
      throw new Error(
        `Open-document metadata for '${metadata.uri}' does not describe requested document '${uri}'.`,
      );
    }
    return metadata;
  }

  private readSourceText(filePath: string): string | undefined {
    this.assertActive();
    let text: string | undefined;
    try {
      text = this.context.readSourceText(filePath);
    } catch (error) {
      this.throwOperationFailure(error);
    }
    this.assertActive();
    return text;
  }

  private assertActive(): void {
    if (!this.active) {
      throw new Error("Cannot use semantic-runtime LSP operation documents after request egress.");
    }
    this.assertRequestActive();
  }
}

function managedSemanticRuntimeReadFacadeForLspOperation(
  runtime: ManagedSemanticWorkspaceRuntimeReadFacade,
  assertActive: () => void,
  throwOperationFailure: (error: unknown) => never,
): ManagedSemanticWorkspaceRuntimeReadFacade {
  const methods = new Map<PropertyKey, (...args: readonly unknown[]) => unknown>();
  return new Proxy(Object.create(null) as ManagedSemanticWorkspaceRuntimeReadFacade, {
    get(_target, property) {
      const value = Reflect.get(runtime, property, runtime) as unknown;
      if (typeof value !== "function") {
        return value;
      }
      const existing = methods.get(property);
      if (existing != null) {
        return existing;
      }
      const method = (...args: readonly unknown[]): unknown => {
        assertActive();
        let result: unknown;
        try {
          result = Reflect.apply(value, runtime, args);
        } catch (error) {
          throwOperationFailure(error);
        }
        if (isPromiseLike(result)) {
          return Promise.resolve(result).then(
            (answer) => {
              assertActive();
              return answer;
            },
            (error: unknown) => throwOperationFailure(error),
          );
        }
        assertActive();
        return result;
      };
      methods.set(property, method);
      return method;
    },
  });
}

function normalizeSemanticRuntimeLspDiagnosticRequest(
  request: SemanticRuntimeLspDiagnosticRequest,
): SemanticRuntimeLspDiagnosticRequest {
  if (request == null || typeof request !== "object") {
    throw new TypeError("Semantic-runtime LSP diagnostic request must be an object.");
  }
  if (typeof request.uri !== "string" || request.uri.length === 0) {
    throw new TypeError("Semantic-runtime LSP diagnostic request URI must be a non-empty string.");
  }
  if (request.identifier !== null && typeof request.identifier !== "string") {
    throw new TypeError("Semantic-runtime LSP diagnostic identifier must be a string or null.");
  }
  if (request.previousResultId !== null && typeof request.previousResultId !== "string") {
    throw new TypeError("Semantic-runtime LSP previous diagnostic result ID must be a string or null.");
  }
  if (typeof request.projectionKey !== "string" || request.projectionKey.length === 0) {
    throw new TypeError("Semantic-runtime LSP diagnostic projection key must be a non-empty string.");
  }
  return Object.freeze({
    uri: request.uri,
    identifier: request.identifier,
    previousResultId: request.previousResultId,
    projectionKey: request.projectionKey,
  });
}

function diagnosticCacheKey(
  documentKey: string,
  request: SemanticRuntimeLspDiagnosticRequest,
): string {
  return stableDigest({
    schema: "semantic-runtime-lsp-diagnostic-cache-key/v1",
    documentKey,
    identifier: request.identifier,
    projectionKey: request.projectionKey,
  });
}

function diagnosticPresentationKey(
  documentUris: WorkspaceDocumentUris,
  requestedUri: DocumentUri,
  snapshot: Omit<SemanticRuntimeLspDocumentSnapshot, "text"> | null,
): string {
  return stableDigest({
    schema: "semantic-runtime-lsp-diagnostic-presentation/v1",
    document: snapshot == null
      ? {
          present: false,
          uri: documentUris.resolve(requestedUri).uri,
        }
      : {
          present: true,
          uri: snapshot.uri,
          languageId: snapshot.languageId,
          version: snapshot.version,
        },
  });
}

function diagnosticResultId(
  sessionIdentity: string,
  cacheKey: string,
  presentationKey: string,
  receipt: ManagedSemanticWorkspaceOperationReceipt,
  items: readonly unknown[],
): string {
  return `${sessionIdentity}:diagnostic-${stableDigest({
    schema: DIAGNOSTIC_RESULT_ID_SCHEMA,
    cacheKey,
    presentationKey,
    analysisBasisRevision: receipt.analysisBasis.revision,
    items,
  })}`;
}

function normalizeSemanticRuntimeLspDeferredEffect(
  effect: SemanticRuntimeLspDeferredEffect,
): SemanticRuntimeLspDeferredEffect {
  if (effect == null || typeof effect !== "object") {
    throw new TypeError("Semantic-runtime LSP deferred effect must be an object.");
  }
  if (effect.kind === "log") {
    if (
      effect.level !== "log"
      && effect.level !== "info"
      && effect.level !== "warn"
    ) {
      throw new TypeError("Semantic-runtime LSP log effect has an unsupported level.");
    }
    if (typeof effect.message !== "string") {
      throw new TypeError("Semantic-runtime LSP log effect message must be a string.");
    }
    return Object.freeze({ kind: effect.kind, level: effect.level, message: effect.message });
  }
  if (effect.kind === "show-message") {
    if (
      effect.type !== MessageType.Error
      && effect.type !== MessageType.Warning
      && effect.type !== MessageType.Info
      && effect.type !== MessageType.Log
    ) {
      throw new TypeError("Semantic-runtime LSP show-message effect has an unsupported message type.");
    }
    if (typeof effect.message !== "string") {
      throw new TypeError("Semantic-runtime LSP show-message effect message must be a string.");
    }
    return Object.freeze({ kind: effect.kind, type: effect.type, message: effect.message });
  }
  throw new TypeError("Semantic-runtime LSP deferred effect has an unsupported kind.");
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" && value != null) || typeof value === "function"
  ) && typeof (value as { readonly then?: unknown }).then === "function";
}

function semanticWorkspaceBoundary(
  documentUris: WorkspaceDocumentUris,
  projectRootHints: readonly string[],
): {
  readonly key: string;
  readonly projectRootHints: readonly string[];
  readonly descriptor: SemanticWorkspaceDescriptor | null;
} {
  if (documentUris.workspaceRoot == null) {
    return {
      key: 'semantic-workspace:unconfigured',
      projectRootHints: [],
      descriptor: null,
    };
  }
  const testDescriptor = loadExtensionHostTestSemanticWorkspaceDescriptor(documentUris.workspaceRoot);
  const descriptor = testDescriptor ?? semanticWorkspaceDescriptorForRuntimeOptions({
    workspaceRoot: documentUris.workspaceRoot,
    excludedWorkspaceRoots: documentUris.excludedWorkspaceRoots,
    projectRootHints,
  });
  if (testDescriptor == null && descriptor.projectTopology.kind !== 'discover') {
    throw new Error('Ordinary LSP workspace topology must use semantic-runtime project discovery.');
  }
  return {
    key: semanticWorkspaceDescriptorKey(descriptor),
    projectRootHints: descriptor.projectTopology.kind === 'discover'
      ? descriptor.projectTopology.projectRootHints
      : [],
    descriptor,
  };
}
