/**
 * LSP lifecycle handlers: initialize, document events, configuration changes
 */
import {
  isRouterMigrationTarget,
  isSemanticRuntimeAnalysisCurrentnessError,
  ManagedSemanticWorkspaceOperationStaleError,
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  SemanticSourceWorldCurrentnessKind,
} from "@aurelia-ls/semantic-runtime";
import {
  CodeActionKind,
  TextDocumentSyncKind,
  FileChangeType,
  DidChangeConfigurationNotification,
  ErrorCodes,
  ResponseError,
  type InitializeParams,
  type InitializeResult,
  type DidChangeWatchedFilesParams,
  type FileEvent,
} from "vscode-languageserver/node";
import path from "node:path";
import type { ServerContext } from "../context.js";
import {
  AURELIA_HOVER_POLICY_SCHEMA, AURELIA_WATCH_IMPACT_SCHEMA, AureliaProtocolNotification, isWatchImpactMarker,
} from "../protocol.js";
import type {
  AnalysisChangedPayload,
  AureliaInitializeOptions,
  AureliaSupportLifecycleSnapshot,
} from "../protocol.js";
import { isAnalyzedSourceDocumentUri } from "../utils/document-kind.js";
import { linkedWorkspaceTarget } from "../runtime/open-document-source-text-overlay.js";
import {
  isSemanticRuntimeLspRequestAborted,
  type SemanticRuntimeLspGeneration,
} from "../runtime/semantic-runtime-session.js";
import { SEMANTIC_TOKENS_LEGEND } from "./semantic-tokens.js";

/** Quiet period before publishing workspace-wide derived analysis. */
const ANALYSIS_REFRESH_DEBOUNCE_MS = 300;
const MAX_ANALYSIS_REFRESH_WAIT_MS = 1_000;

interface LifecycleRefreshState {
  readonly tasks: Set<Promise<unknown>>;
  watchImpact?: boolean;
  readonly openDocumentEffectiveValues: Map<string, { readonly text: string | undefined; readonly conflicts?: readonly string[] }>;
  /** null means movement outside the synchronized event set; no exact URI list can cover this wave. */
  pendingAnalysisChangedSourceUris: Map<string, string> | null;
  lifecycleRegistered: boolean;
  pendingAnalysisRefresh: ReturnType<typeof setTimeout> | null;
  analysisRefreshDeadline: number;
  pendingAnalysisChangeKind: AnalysisChangedPayload["changeKind"] | null;
  shutdown: Promise<void> | null;
  readonly supportCounters: MutableLifecycleSupportCounters;
}

type MutableLifecycleSupportCounters = {
  -readonly [Key in keyof AureliaSupportLifecycleSnapshot["counters"]]: number;
};

const lifecycleRefreshStates = new WeakMap<ServerContext, LifecycleRefreshState>();

function sourceFileStructuralChangePaths(
  ctx: ServerContext,
  changes: readonly FileEvent[],
): readonly string[] {
  const filePaths: string[] = [];
  for (const change of changes) {
    if (change.type !== FileChangeType.Created && change.type !== FileChangeType.Deleted) continue;
    if (!isAnalyzedSourceDocumentUri(change.uri)) continue;
    const filePath = ctx.documentUris.workspaceHostPath(change.uri);
    if (filePath != null) filePaths.push(filePath);
  }
  return filePaths;
}

/** A mass rebuild must not turn a single notification into an unbounded
 * synchronous scan. Beyond this limit skip the optimization, not the events. */
const MAX_WATCH_VALUE_PROBES = 16;

function watchedValueChanges(
  ctx: ServerContext,
  changes: readonly FileEvent[],
) {
  const seen = new Set<string>();
  const sources = new Set<string>();
  const configuration = new Set<string>();
  let probes = 0;
  const repeated = (file: string): boolean => {
    if (++probes <= MAX_WATCH_VALUE_PROBES) {
      return ctx.watchedValues?.isRepeatedWrite(file, name => ctx.readWorkspaceHostFile(name)) === true;
    }
    ctx.watchedValues?.forget([file]);
    return false;
  };
  for (const change of changes) {
    if (change.type !== FileChangeType.Changed) continue;
    const filePath = ctx.documentUris.workspaceHostPath(change.uri);
    if (filePath == null || seen.has(filePath)) continue;
    seen.add(filePath);
    const config = isProjectTopologyConfigurationPath(filePath);
    if (!config && !isAnalyzedSourceDocumentUri(change.uri)) continue;
    const inputs = ctx.presentations.watchedInputs(change.uri, filePath);
    const paths = config ? configuration : sources;
    if (inputs) {
      if (!inputs.length) continue;
      ctx.watchedValues?.forget(inputs);
      for (const input of inputs) paths.add(input);
    } else if ((config || ctx.semanticRuntime.mayDependOnFileContent(filePath)) && !repeated(filePath)) {
      paths.add(filePath);
    }
    if (config) continue;
    const dependency = linkedWorkspaceTarget(ctx.documentUris, filePath);
    if (dependency != null && ctx.presentations.metadata(ctx.documentUris.uriForHostPath(dependency)) == null
      && ctx.semanticRuntime.mayDependOnFileContent(dependency)) {
      ctx.watchedValues?.forget([dependency]);
      sources.add(dependency);
    }
  }
  return { sources: [...sources], configuration: [...configuration] };
}

function projectTopologyConfigurationChangePaths(
  ctx: ServerContext,
  changes: readonly FileEvent[],
): readonly string[] {
  const filePaths: string[] = [];
  for (const change of changes) {
    if (change.type !== FileChangeType.Created && change.type !== FileChangeType.Deleted) continue;
    const hostPath = ctx.documentUris.workspaceHostPath(change.uri);
    if (hostPath == null) continue;
    if (!isProjectTopologyConfigurationPath(hostPath)) continue;
    filePaths.push(hostPath);
  }
  return filePaths;
}

function isProjectTopologyConfigurationPath(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  // Project shape reads dependency scope and workspace membership from package
  // and TypeScript manifests. Native Aurelia configuration contributes authored
  // membership directly, so every authority transition for these files is topology.
  return base === "package.json"
    || base === "jsconfig.json"
    || base === "tsconfig.json"
    || (base.startsWith("tsconfig.") && base.endsWith(".json"))
    || base === "aurelia.project.json";
}

function recordProjectTopologyChanged(
  ctx: ServerContext,
  reason: string,
  filePaths: readonly string[],
): void {
  const support = lifecycleRefreshState(ctx).supportCounters;
  support.topologyInvalidations += 1;
  support.topologyInvalidatedFileCount += filePaths.length;
  ctx.watchedValues?.clear();
  ctx.semanticRuntime.recordProjectTopologyChanged(filePaths);
  ctx.logger.info(`[workspace] semantic-runtime invalidated (${reason})`);
  scheduleAnalysisRefresh(ctx, reason, "topology");
}

function recordSourceTextChanged(
  ctx: ServerContext,
  reason: string,
  filePaths: readonly string[],
): void {
  const support = lifecycleRefreshState(ctx).supportCounters;
  support.sourceTextInvalidations += 1;
  support.sourceTextInvalidatedFileCount += filePaths.length;
  ctx.semanticRuntime.recordSourceTextChanged(filePaths);
  ctx.logger.log(`${reason}: semantic-runtime source generation advanced for ${filePaths.length} file(s)`);
  scheduleAnalysisRefresh(
    ctx,
    reason,
    "source-text",
    filePaths.map((filePath) => ctx.documentUris.uriForHostPath(filePath)),
  );
}

function recordProjectConfigurationChanged(
  ctx: ServerContext,
  reason: string,
  filePaths: readonly string[],
): void {
  const support = lifecycleRefreshState(ctx).supportCounters;
  support.configurationInvalidations += 1;
  support.configurationInvalidatedFileCount += filePaths.length;
  ctx.semanticRuntime.recordProjectConfigurationChanged(filePaths);
  ctx.logger.log(`${reason}: semantic-runtime configuration value advanced for ${filePaths.length} file(s)`);
  // Configuration remains topology-significant to host presentation (ownership/context may change), while the shared
  // source-world receipt—not the LSP ingress classifier—decides whether this exact value changed source membership.
  scheduleAnalysisRefresh(ctx, reason, "topology");
}

function scheduleAnalysisRefresh(
  ctx: ServerContext,
  reason: string,
  changeKind: AnalysisChangedPayload["changeKind"],
  changedSourceUris: readonly string[] = [],
): void {
  const state = lifecycleRefreshState(ctx);
  if (state.shutdown != null || ctx.isWorkerRetiring?.()) return;
  state.supportCounters.analysisRefreshSchedules += 1;
  if (changeKind === "source-text") {
    // An empty list tells clients to re-prove ownership. Never narrow that signal to a
    // coincident HTML/CSS edit, even if the exact edit arrived before the unknown one.
    if (changedSourceUris.length === 0) {
      state.pendingAnalysisChangedSourceUris = null;
    } else if (state.pendingAnalysisChangedSourceUris != null) {
      for (const uri of changedSourceUris) {
        state.pendingAnalysisChangedSourceUris.set(ctx.documentUris.key(uri), uri);
      }
    }
  }
  state.pendingAnalysisChangeKind = dominantAnalysisChangeKind(
    state.pendingAnalysisChangeKind,
    changeKind,
  );
  if (state.pendingAnalysisRefresh != null) {
    state.supportCounters.analysisRefreshCoalesces += 1;
    clearTimeout(state.pendingAnalysisRefresh);
  } else {
    state.analysisRefreshDeadline = Date.now() + MAX_ANALYSIS_REFRESH_WAIT_MS;
  }
  state.pendingAnalysisRefresh = setTimeout(() => {
    state.pendingAnalysisRefresh = null;
    const settledChangeKind = state.pendingAnalysisChangeKind ?? changeKind;
    const settledChangedSourceUris = [...(state.pendingAnalysisChangedSourceUris?.values() ?? [])]
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    state.pendingAnalysisChangeKind = null;
    state.pendingAnalysisChangedSourceUris = new Map();
    state.supportCounters.analysisWavesStarted += 1;
    ctx.logger.log(`[workspace] processing settled analysis (${reason})`);
    runLifecycleTask(ctx, "workspace analysis refresh", () =>
      notifyAnalysisChanged(ctx, settledChangeKind, settledChangedSourceUris));
  }, Math.max(0, Math.min(ANALYSIS_REFRESH_DEBOUNCE_MS, state.analysisRefreshDeadline - Date.now())));
}

/**
 * Converge every client-owned semantic view when an ordinary request is the
 * first observer of source-world movement outside the synchronized event set.
 *
 * Request-generation staleness is already owned by an editor/watcher event and
 * must not create a duplicate wave. Managed source-world and answer-proof
 * currentness failures are different: without this handoff the individual
 * request fails safely, but no AnalysisChanged notification tells the other
 * providers and custom host caches to re-prove their state.
 */
export function scheduleAnalysisRefreshForRequestCurrentness(
  ctx: ServerContext,
  error: unknown,
): boolean {
  if (!lifecycleRefreshState(ctx).lifecycleRegistered) return false;
  const discovered = discoveredAnalysisChangeKind(error);
  if (discovered == null) return false;
  lifecycleRefreshState(ctx).supportCounters.requestCurrentnessRefreshes += 1;
  scheduleAnalysisRefresh(ctx, "request-discovered semantic currentness", discovered);
  return true;
}

function dominantAnalysisChangeKind(
  current: AnalysisChangedPayload["changeKind"] | null,
  incoming: AnalysisChangedPayload["changeKind"],
): AnalysisChangedPayload["changeKind"] {
  return current === "topology" || incoming === "topology" ? "topology" : "source-text";
}

export function handleInitialize(ctx: ServerContext, params: InitializeParams): InitializeResult {
  lifecycleRefreshState(ctx).supportCounters.initialize += 1;
  const rootUri = initializeRootUri(ctx, params);
  const options = initializeOptions(params.initializationOptions);
  try {
    ctx.configureWorkspace(
      rootUri,
      options.excludedWorkspaceRootUris,
      options.projectRootHintUris,
    );
  } catch (error) {
    throw new ResponseError(
      ErrorCodes.InvalidParams,
      error instanceof Error ? error.message : String(error),
    );
  }
  ctx.clientSupportsCodeActionResolveEdit = params.capabilities.textDocument?.codeAction?.dataSupport === true
    && params.capabilities.textDocument.codeAction.resolveSupport?.properties.includes("edit") === true;
  ctx.projectConfigurationParserDiagnostics = options.projectConfigurationParserDiagnostics ?? "semantic-runtime";
  ctx.typeScriptProgramDiagnostics = options.typeScriptProgramDiagnostics ?? "semantic-runtime";
  ctx.routerComparison = options.routerComparison;
  lifecycleRefreshState(ctx).watchImpact = options.watchImpact === AURELIA_WATCH_IMPACT_SCHEMA;
  ctx.clientSupport.configurationPull = params.capabilities.workspace?.configuration === true;
  ctx.clientSupport.hoverPolicy = ctx.clientSupport.configurationPull && options.hoverPolicy === AURELIA_HOVER_POLICY_SCHEMA;
  ctx.clientSupport.configurationChangeRegistration =
    params.capabilities.workspace?.didChangeConfiguration?.dynamicRegistration === true;
  ctx.clientSupport.inlayHintRefresh = params.capabilities.workspace?.inlayHint?.refreshSupport === true;
  ctx.clientSupport.semanticTokensRefresh = params.capabilities.workspace?.semanticTokens?.refreshSupport === true;
  ctx.clientSupport.diagnosticRefresh = params.capabilities.workspace?.diagnostics?.refreshSupport === true;
  ctx.logger.info(`initialize: root=${rootUri}`);

  return {
    capabilities: {
      ...(options.watchImpact || ctx.clientSupport.hoverPolicy ? { experimental: {
        ...(options.watchImpact && { aureliaWatchImpact: options.watchImpact }),
        ...(ctx.clientSupport.hoverPolicy && { aureliaHoverPolicy: {
          schema: AURELIA_HOVER_POLICY_SCHEMA, routerComparisons: SEMANTIC_ROUTER_MIGRATION_TARGETS,
        } }),
      } } : {}),
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: ["<", " ", ".", ":", "@", "$", "{"] },
      hoverProvider: true,
      definitionProvider: { workDoneProgress: false },
      documentHighlightProvider: true,
      referencesProvider: true,
      ...(options.clientRegistersRename ? {} : { renameProvider: { prepareProvider: true } }),
      codeActionProvider: {
        codeActionKinds: [CodeActionKind.QuickFix],
        resolveProvider: true,
      },
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      selectionRangeProvider: true,
      linkedEditingRangeProvider: true,
      foldingRangeProvider: true,
      inlayHintProvider: true,
      semanticTokensProvider: {
        legend: SEMANTIC_TOKENS_LEGEND,
        full: true,
      },
      diagnosticProvider: {
        identifier: "aurelia",
        interFileDependencies: true,
        workspaceDiagnostics: false,
      },
    },
  };
}

function initializeOptions(value: unknown): AureliaInitializeOptions {
  if (value == null) {
    return {
      excludedWorkspaceRootUris: [],
      projectRootHintUris: [],
      projectConfigurationParserDiagnostics: "semantic-runtime",
      typeScriptProgramDiagnostics: "semantic-runtime",
    };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ResponseError(ErrorCodes.InvalidParams, "Aurelia initialization options must be an object.");
  }
  const options = value as Record<string, unknown>;
  const clientRegistersRename = options["clientRegistersRename"];
  if (clientRegistersRename !== undefined && typeof clientRegistersRename !== "boolean") {
    throw new ResponseError(ErrorCodes.InvalidParams, "Aurelia clientRegistersRename must be a boolean.");
  }
  const comparison = options["routerComparison"];
  const routerComparison = isRouterMigrationTarget(comparison) ? comparison : undefined;
  if (comparison != null && comparison !== "off" && routerComparison == null) {
    throw new ResponseError(ErrorCodes.InvalidParams,
      `Aurelia routerComparison must be 'off' or one of: ${SEMANTIC_ROUTER_MIGRATION_TARGETS.join(", ")}.`);
  }
  return {
    routerComparison,
    clientRegistersRename,
    watchImpact: options["watchImpact"] === AURELIA_WATCH_IMPACT_SCHEMA ? AURELIA_WATCH_IMPACT_SCHEMA : undefined,
    hoverPolicy: options["hoverPolicy"] === AURELIA_HOVER_POLICY_SCHEMA ? AURELIA_HOVER_POLICY_SCHEMA : undefined,
    excludedWorkspaceRootUris: initializeUriArrayOption(options, "excludedWorkspaceRootUris"),
    projectRootHintUris: initializeUriArrayOption(options, "projectRootHintUris"),
    projectConfigurationParserDiagnostics: initializeProjectConfigurationParserDiagnosticsOption(options),
    typeScriptProgramDiagnostics: initializeTypeScriptProgramDiagnosticsOption(options),
  };
}

function initializeTypeScriptProgramDiagnosticsOption(
  options: Readonly<Record<string, unknown>>,
): NonNullable<AureliaInitializeOptions["typeScriptProgramDiagnostics"]> {
  const value = options["typeScriptProgramDiagnostics"];
  if (value == null) return "semantic-runtime";
  if (value === "semantic-runtime" || value === "client") return value;
  throw new ResponseError(
    ErrorCodes.InvalidParams,
    "Aurelia typeScriptProgramDiagnostics must be 'semantic-runtime' or 'client'.",
  );
}

function initializeProjectConfigurationParserDiagnosticsOption(
  options: Readonly<Record<string, unknown>>,
): NonNullable<AureliaInitializeOptions["projectConfigurationParserDiagnostics"]> {
  const value = options["projectConfigurationParserDiagnostics"];
  if (value == null) return "semantic-runtime";
  if (value === "semantic-runtime" || value === "client") return value;
  throw new ResponseError(
    ErrorCodes.InvalidParams,
    "Aurelia projectConfigurationParserDiagnostics must be 'semantic-runtime' or 'client'.",
  );
}

function initializeUriArrayOption(
  options: Readonly<Record<string, unknown>>,
  key: "excludedWorkspaceRootUris" | "projectRootHintUris",
): readonly string[] {
  const value = options[key];
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === "string")) {
    throw new ResponseError(
      ErrorCodes.InvalidParams,
      `Aurelia ${key} must be an array of document URI strings.`,
    );
  }
  return value;
}

function initializeRootUri(ctx: ServerContext, params: InitializeParams): string {
  const rootUri = params.rootUri
    ?? params.workspaceFolders?.[0]?.uri
    ?? (params.rootPath == null ? null : ctx.documentUris.uriForHostPath(params.rootPath));
  if (rootUri == null) {
    throw new ResponseError(
      ErrorCodes.InvalidParams,
      "Aurelia language server requires a filesystem-backed workspace root.",
    );
  }
  return rootUri;
}

function tracksSynchronizedDocumentValue(uri: string, filePath: string): boolean {
  return isProjectTopologyConfigurationPath(filePath) || isAnalyzedSourceDocumentUri(uri);
}

function editorComparableWorkspaceHostText(
  ctx: ServerContext,
  filePath: string,
): string | undefined {
  const text = ctx.readWorkspaceHostFile(filePath);
  // VS Code consumes the UTF-8 BOM as file encoding metadata and omits it from
  // TextDocument.getText(). Normalize only the host side: a BOM authored in the
  // editor buffer remains a real text change instead of being erased here.
  return text?.startsWith("\uFEFF") === true ? text.slice(1) : text;
}

function rememberOpenDocumentHostValue(
  ctx: ServerContext,
  uri: string,
  filePath: string,
  competingAlias: boolean,
): void {
  const values = lifecycleRefreshState(ctx).openDocumentEffectiveValues;
  const key = ctx.documentUris.key(uri);
  // A second clean alias can withdraw a dirty input at a third spelling even when
  // the new editor itself perfectly matches the saved bytes.
  if (!values.has(key)) values.set(key, { text: competingAlias ? undefined : editorComparableWorkspaceHostText(ctx, filePath) });
}

function synchronizedDocumentValueChanged(
  ctx: ServerContext,
  uri: string,
  filePath: string,
  text: string,
): boolean {
  const state = lifecycleRefreshState(ctx);
  const key = ctx.documentUris.key(uri);
  const previous = state.openDocumentEffectiveValues.get(key)
    ?? { text: editorComparableWorkspaceHostText(ctx, filePath) };
  // A losing buffer can be edited back into agreement (or closed) without
  // changing the text seen by the compiler. Its old notice still needs a refresh.
  const conflicts = ctx.presentations.inspect(uri)?.conflicts ?? [];
  state.openDocumentEffectiveValues.set(key, { text, conflicts });
  return previous.text !== text || (previous.conflicts?.length ?? 0) !== conflicts.length
    || conflicts.some((alias) => !previous.conflicts?.includes(alias));
}

function closedDocumentValueChanged(
  ctx: ServerContext,
  uri: string,
  filePath: string,
  synchronizedText: string,
): boolean {
  const state = lifecycleRefreshState(ctx);
  const key = ctx.documentUris.key(uri);
  const previous = state.openDocumentEffectiveValues.get(key)?.text ?? synchronizedText;
  // A second presentation URI may still own this file. The overlay has
  // already processed didClose and selected the remaining synchronized buffer.
  const remaining = ctx.presentations.metadata(uri);
  const document = remaining == null ? null : ctx.documents.get(remaining.uri);
  if (document != null) {
    return synchronizedDocumentValueChanged(ctx, uri, filePath, document.getText());
  }
  state.openDocumentEffectiveValues.delete(key);
  return previous !== editorComparableWorkspaceHostText(ctx, filePath);
}

/**
 * Registers all lifecycle handlers on the connection and documents.
 */
export function registerLifecycleHandlers(ctx: ServerContext): void {
  lifecycleRefreshState(ctx).lifecycleRegistered = true;
  ctx.connection.onInitialize((params) => handleInitialize(ctx, params));
  ctx.connection.onShutdown(() => shutdownLifecycle(ctx));

  ctx.connection.onInitialized(() => {
    runLifecycleTask(ctx, "configuration registration", () => registerInlayHintConfigurationChanges(ctx));
  });

  ctx.documents.onDidOpen((e) => {
    lifecycleRefreshState(ctx).supportCounters.documentOpen += 1;
    const filePath = ctx.documentUris.workspaceHostPath(e.document.uri);
    if (filePath == null || !tracksSynchronizedDocumentValue(e.document.uri, filePath)) return;
    const state = lifecycleRefreshState(ctx);
    if (state.shutdown != null) return;
    ctx.watchedValues?.forget([filePath]);
    rememberOpenDocumentHostValue(ctx, e.document.uri, filePath, ctx.presentations.synchronizedInputs(e.document, filePath).competingAlias);
    ctx.logger.log(`didOpen ${e.document.uri}`);
  });

  ctx.connection.onDidChangeConfiguration(() => {
    if (!ctx.clientSupport.inlayHintRefresh) return;
    requestClientRefresh(ctx, "inlay hints", () =>
      ctx.connection.languages.inlayHint.refresh());
  });

  ctx.connection.onDidChangeWatchedFiles((e: DidChangeWatchedFilesParams) => {
    if (!e.changes?.length) return;
    const state = lifecycleRefreshState(ctx);
    state.supportCounters.watchedFileBatches += 1;
    // A reply already on the way can cross this notification. Confirm
    // processing, not just receipt, and never acknowledge a failed batch.
    const acknowledge = (changed: boolean) => {
      const marker = "aureliaWatchImpact" in e && e.aureliaWatchImpact;
      if (!state.watchImpact || !isWatchImpactMarker(marker) || ctx.isWorkerRetiring?.()
        || !e.changes.every(event => typeof event.uri === "string" && event.uri.length > 0
          && (event.type === FileChangeType.Created || event.type === FileChangeType.Changed || event.type === FileChangeType.Deleted))) return;
      runLifecycleTask(ctx, "watch impact", () =>
        ctx.connection.sendNotification(AureliaProtocolNotification.WatchImpact, { schema: marker.schema, id: marker.id, changed }));
    };
    const changes = e.changes.filter((change) => ctx.documentUris.workspaceHostPath(change.uri) != null);
    if (changes.length === 0) return acknowledge(false);

    const structuralPaths = [...new Set([
      ...projectTopologyConfigurationChangePaths(ctx, changes),
      // Source create/delete is deliberately a broad structural event. Semantic-runtime owns whether the refreshed
      // source world admits it; coarse watcher eligibility never grants authored ownership by itself.
      ...sourceFileStructuralChangePaths(ctx, changes),
    ])];
    if (structuralPaths.length > 0) {
      ctx.logger.log("didChangeWatchedFiles: structural workspace input changed, reloading project");
      recordProjectTopologyChanged(ctx, "watched files", structuralPaths);
      return acknowledge(true);
    }

    const { configuration, sources } = watchedValueChanges(ctx, changes);
    if (configuration.length > 0) {
      ctx.logger.log("didChangeWatchedFiles: project configuration value changed");
      recordProjectConfigurationChanged(ctx, "watched files", configuration);
    }

    if (sources.length > 0) {
      ctx.logger.log("didChangeWatchedFiles: analyzed source content changed");
      recordSourceTextChanged(ctx, "watched files", sources);
    }
    acknowledge(configuration.length > 0 || sources.length > 0);
  });

  ctx.documents.onDidChangeContent((e) => {
    lifecycleRefreshState(ctx).supportCounters.documentSynchronizations += 1;
    const uri = e.document.uri;
    const filePath = ctx.documentUris.workspaceHostPath(uri);
    if (filePath == null) return;
    const state = lifecycleRefreshState(ctx);
    if (state.shutdown != null) return;
    // TextDocuments emits this event for both didOpen and didChange. It is the
    // single point where the synchronized client text becomes authoritative.
    ctx.logger.log(`document text synchronized ${uri}@${e.document.version}`);
    if (!tracksSynchronizedDocumentValue(uri, filePath)) return;
    if (!synchronizedDocumentValueChanged(ctx, uri, filePath, e.document.getText())) {
      ctx.logger.log(`document text synchronization retained host value ${uri}`);
      return;
    }
    const { paths } = ctx.presentations.synchronizedInputs(e.document, filePath);
    ctx.watchedValues?.forget(paths);
    if (isProjectTopologyConfigurationPath(filePath)) {
      recordProjectConfigurationChanged(ctx, "project configuration text synchronization", paths);
      return;
    }
    recordSourceTextChanged(ctx, "document text synchronization", paths);
  });

  ctx.documents.onDidClose((e) => {
    lifecycleRefreshState(ctx).supportCounters.documentClose += 1;
    const uri = e.document.uri;
    const filePath = ctx.documentUris.workspaceHostPath(uri);
    if (filePath == null) return;
    ctx.logger.log(`didClose ${uri}`);

    const state = lifecycleRefreshState(ctx);
    if (state.shutdown != null) return;
    // A clean final close transfers authority without changing editor-visible text. Input reads may
    // have used the synchronized buffer's push guarantee; they must now validate disk (including BOM).
    // This is not a user edit and must not schedule an analysis/diagnostics wave.
    if (!tracksSynchronizedDocumentValue(uri, filePath)) return;
    const { paths, competingAlias } = ctx.presentations.synchronizedInputs(e.document, filePath);
    ctx.watchedValues?.forget(paths);
    if (!closedDocumentValueChanged(ctx, uri, filePath, e.document.getText()) && !competingAlias) {
      if (ctx.presentations.metadata(uri) == null) ctx.semanticRuntime.releaseSynchronizedFile(filePath);
      ctx.logger.log(`document close retained host value ${uri}`);
      return;
    }
    if (isProjectTopologyConfigurationPath(filePath)) {
      recordProjectConfigurationChanged(ctx, "project configuration close", paths);
      return;
    }
    recordSourceTextChanged(ctx, "document close", paths);
  });
}

async function registerInlayHintConfigurationChanges(ctx: ServerContext): Promise<void> {
  if (!ctx.clientSupport.configurationChangeRegistration) return;
  // vscode-languageclient's configurationSection push is deprecated. Register only the
  // invalidation signal, then pull the effective value for each document URI on request.
  await ctx.connection.client.register(DidChangeConfigurationNotification.type, {
    section: "aurelia.inlayHints",
  });
}

async function notifyAnalysisChanged(
  ctx: ServerContext,
  changeKind: AnalysisChangedPayload["changeKind"],
  changedSourceUris: readonly string[],
): Promise<void> {
  const retiring = () => lifecycleRefreshState(ctx).shutdown != null || ctx.isWorkerRetiring?.() === true;
  if (retiring()) return;
  let generation: SemanticRuntimeLspGeneration;
  try {
    generation = await ctx.semanticRuntime.runRequest(
      null,
      (operation) => operation.generation,
    );
  } catch (error) {
    if (retiring()) return;
    if (!isSettledAnalysisStale(error)) throw error;
    lifecycleRefreshState(ctx).supportCounters.analysisWaveStaleRetries += 1;
    // A pull can discover source-world movement which did not arrive through the
    // editor event stream. Retry from a new managed ingress instead of publishing
    // or logging a generation which failed egress currentness.
    const discovered = discoveredAnalysisChangeKind(error);
    scheduleAnalysisRefresh(
      ctx,
      "managed analysis currentness retry",
      discovered === "topology" ? "topology" : changeKind,
      discovered == null ? changedSourceUris : [],
    );
    return;
  }
  if (retiring()) return;
  const analysisChanged: AnalysisChangedPayload = changeKind === "source-text"
    ? {
        fingerprint: generation.fingerprint,
        changeKind,
        changedSourceUris,
      }
    : {
        fingerprint: generation.fingerprint,
        changeKind,
      };
  await ctx.connection.sendNotification(AureliaProtocolNotification.AnalysisChanged, analysisChanged);
  lifecycleRefreshState(ctx).supportCounters.analysisWavesPublished += 1;
  if (retiring()) return;
  // This is the single post-change diagnostic scheduler. The client deliberately
  // disables pull-on-change: starting a speculative pull before this semantic
  // generation settles would race this refresh and repeat the same expensive
  // analysis. One source can invalidate diagnostics owned by any visible file,
  // so the standard workspace refresh remains project-wide.
  if (ctx.clientSupport.diagnosticRefresh) {
    lifecycleRefreshState(ctx).supportCounters.diagnosticRefreshRequests += 1;
    requestClientRefresh(ctx, "diagnostics", () =>
      ctx.connection.languages.diagnostics.refresh());
  }
  if (ctx.clientSupport.inlayHintRefresh) {
    lifecycleRefreshState(ctx).supportCounters.inlayHintRefreshRequests += 1;
    requestClientRefresh(ctx, "inlay hints", () =>
      ctx.connection.languages.inlayHint.refresh());
  }
  if (ctx.clientSupport.semanticTokensRefresh) {
    lifecycleRefreshState(ctx).supportCounters.semanticTokenRefreshRequests += 1;
    requestClientRefresh(ctx, "semantic tokens", () =>
      ctx.connection.languages.semanticTokens.refresh());
  }
}

function isSettledAnalysisStale(error: unknown): boolean {
  return error instanceof ManagedSemanticWorkspaceOperationStaleError
    || (isSemanticRuntimeLspRequestAborted(error) && error.reason === "stale");
}

/** A plain epoch retry preserves the original scope. A managed discovery cannot name all changed files. */
function discoveredAnalysisChangeKind(error: unknown): AnalysisChangedPayload["changeKind"] | null {
  const managedStale = managedOperationStaleCause(error);
  if (managedStale?.currentnessKind === SemanticSourceWorldCurrentnessKind.FreshBootRequired) return "topology";
  if (managedStale != null || (isSemanticRuntimeLspRequestAborted(error)
    && isSemanticRuntimeAnalysisCurrentnessError(error.cause))) return "source-text";
  return null;
}

function managedOperationStaleCause(
  error: unknown,
): ManagedSemanticWorkspaceOperationStaleError | null {
  if (error instanceof ManagedSemanticWorkspaceOperationStaleError) return error;
  if (isSemanticRuntimeLspRequestAborted(error)
      && error.cause instanceof ManagedSemanticWorkspaceOperationStaleError) {
    return error.cause;
  }
  return null;
}

/**
 * LSP refresh methods are server-to-client requests despite their command-like API.
 * Their response only acknowledges client scheduling; it is not semantic work. Joining
 * that response to the shutdown drain deadlocks when a client waits for `shutdown`
 * while retiring the providers that would answer the refresh request.
 */
function requestClientRefresh(
  ctx: ServerContext,
  label: string,
  request: () => Promise<void>,
): void {
  void Promise.resolve().then(request).catch((error: unknown) => {
    if (lifecycleRefreshState(ctx).shutdown != null) return;
    ctx.watchedValues?.clear();
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    ctx.logger.warn(`[workspace] ${label} refresh request failed: ${message}`);
  });
}

export function shutdownLifecycle(ctx: ServerContext): Promise<void> {
  const state = lifecycleRefreshState(ctx);
  if (state.shutdown != null) {
    return state.shutdown;
  }
  state.supportCounters.shutdown += 1;
  const shutdown = Promise.resolve().then(() => {
    if (state.pendingAnalysisRefresh != null) {
      clearTimeout(state.pendingAnalysisRefresh);
      state.pendingAnalysisRefresh = null;
    }
    state.pendingAnalysisChangeKind = null;
    state.pendingAnalysisChangedSourceUris = null;
    state.openDocumentEffectiveValues.clear();
    ctx.watchedValues?.clear();
    ctx.semanticRuntime.invalidateRequests();

    // LSP shutdown retires this dedicated server process. Waiting for obsolete
    // requests here deadlocks with clients that wait for the shutdown response
    // before cancelling providers and their in-flight requests. Revoke guards,
    // answer shutdown, and retain task settlement only as deferred cleanup for
    // hosts that do not immediately follow with the standard `exit` notification.
    const tasks = [...state.tasks];
    void Promise.allSettled(tasks)
      .then(() => ctx.semanticRuntime.dispose())
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.stack ?? error.message : String(error);
        ctx.logger.error(`semantic session retirement failed: ${message}`);
      });
  });
  state.shutdown = shutdown;
  return shutdown;
}

function runLifecycleTask(
  ctx: ServerContext,
  label: string,
  operation: () => Promise<void>,
): void {
  if (lifecycleRefreshState(ctx).shutdown != null) return;
  void runServerOperation(ctx, operation).then(
    () => undefined,
    (error: unknown) => {
      lifecycleRefreshState(ctx).supportCounters.backgroundTaskFailures += 1;
      ctx.watchedValues?.clear();
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      ctx.logger.error(`${label} failed: ${message}`);
    },
  );
}

/** Own one foreground or background operation until it settles so shutdown can drain it. */
export async function runServerOperation<T>(
  ctx: ServerContext,
  operation: () => T | Promise<T>,
): Promise<T> {
  const state = lifecycleRefreshState(ctx);
  if (state.shutdown != null) {
    throw new Error("Aurelia language server is shutting down.");
  }
  const task = Promise.resolve().then(operation);
  state.tasks.add(task);
  try {
    return await task;
  } finally {
    state.tasks.delete(task);
  }
}

function lifecycleRefreshState(ctx: ServerContext): LifecycleRefreshState {
  const existing = lifecycleRefreshStates.get(ctx);
  if (existing != null) {
    return existing;
  }
  const state: LifecycleRefreshState = {
    tasks: new Set(),
    openDocumentEffectiveValues: new Map(),
    pendingAnalysisChangedSourceUris: new Map(),
    lifecycleRegistered: false,
    pendingAnalysisRefresh: null,
    analysisRefreshDeadline: 0,
    pendingAnalysisChangeKind: null,
    shutdown: null,
    supportCounters: createLifecycleSupportCounters(),
  };
  lifecycleRefreshStates.set(ctx, state);
  return state;
}

/** Detached count-only lifecycle view; no source values or identities cross this boundary. */
export function readLifecycleSupportSnapshot(ctx: ServerContext): AureliaSupportLifecycleSnapshot {
  const state = lifecycleRefreshState(ctx);
  return Object.freeze({
    registered: state.lifecycleRegistered,
    shuttingDown: state.shutdown != null,
    trackedTaskCount: state.tasks.size,
    trackedOpenDocumentCount: state.openDocumentEffectiveValues.size,
    pendingAnalysisRefresh: state.pendingAnalysisRefresh != null,
    pendingAnalysisChangeKind: state.pendingAnalysisChangeKind,
    pendingChangedSourceCount: state.pendingAnalysisChangedSourceUris?.size ?? 0,
    counters: Object.freeze({ ...state.supportCounters }),
  });
}

function createLifecycleSupportCounters(): MutableLifecycleSupportCounters {
  return {
    initialize: 0,
    shutdown: 0,
    documentOpen: 0,
    documentSynchronizations: 0,
    documentClose: 0,
    watchedFileBatches: 0,
    topologyInvalidations: 0,
    topologyInvalidatedFileCount: 0,
    sourceTextInvalidations: 0,
    sourceTextInvalidatedFileCount: 0,
    configurationInvalidations: 0,
    configurationInvalidatedFileCount: 0,
    requestCurrentnessRefreshes: 0,
    analysisRefreshSchedules: 0,
    analysisRefreshCoalesces: 0,
    analysisWavesStarted: 0,
    analysisWavesPublished: 0,
    analysisWaveStaleRetries: 0,
    backgroundTaskFailures: 0,
    diagnosticRefreshRequests: 0,
    inlayHintRefreshRequests: 0,
    semanticTokenRefreshRequests: 0,
  };
}
