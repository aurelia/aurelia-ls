import type {
  CloseAction,
  ErrorAction,
  ErrorHandler,
  LanguageClient,
  LanguageClientOptions,
  State,
  StateChangeEvent,
} from "vscode-languageclient/node";
import {
  DidChangeWatchedFilesNotification,
  ErrorCodes,
  FileChangeType,
  LSPErrorCodes,
} from "vscode-languageserver-protocol";
import type {
  CancellationToken,
  CancellationTokenSource,
  Disposable,
  Event,
  EventEmitter,
  ExtensionContext,
  FileSystemWatcher,
  TextDocument,
  Uri,
  WorkspaceFolder,
} from "vscode";
import { AURELIA_HOVER_POLICY_SCHEMA, AURELIA_WATCH_IMPACT_SCHEMA, AureliaProtocolRequest } from "@aurelia-ls/language-server/protocol";
import type {
  AnalysisChangedPayload,
  AureliaInitializeOptions,
  AureliaServerRequests,
  WorkspaceStatusResponse,
} from "@aurelia-ls/language-server/protocol";
import type { AureliaWorkspaceIdentity } from "./types.js";
import { createMiddleware } from "./client-middleware.js";
import { reserveActivationHover } from "./core/queued-hover.js";
import { retireStartupProviders } from "./core/startup-providers.js";
import { TemplateActivity } from "./template-activity.js";
import { WatchImpact } from "./core/watch-impact.js";
import {
  emitExtensionHostObservation,
  extensionHostTailObservationEnabled,
  nextExtensionHostObservationId,
} from "./extension-host-observation.js";
import { SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS, workspaceDocumentSelector } from "./client-languages.js";
import { NativeTypeScriptProblemOwnership } from "./native-typescript-problem-ownership.js";
import { type ClientLogger } from "./log.js";
import type { SupportReportService } from "./support-report.js";
import { beginReadWait } from "./core/editor-request-timing.js";
import type { VscodeApi } from "./vscode-api.js";
import {
  AureliaActivationMode,
  globalActivationTopologyOwner,
  isWorkspaceNativeProjectConfigurationUri,
  type WorkspaceActivationAdmission,
  WorkspaceActivationEvidenceKind,
  orderWorkspaceAdmissions,
  readWorkspaceActivationAdmission,
  readWorkspaceActivationTopology,
  workspaceFolderContainsUri,
  workspaceFolderKey,
  workspaceHasOpenAureliaSource,
  workspaceStatusConfirmsSessionRetention,
} from "./workspace-activation.js";
import { documentUriIdentityKey } from "./core/uri-identity.js";
import { ActivationTrace, AdmissionTrace, type AdmissionReason, type AdmissionPhase } from "./admission-trace.js";

export interface AureliaLanguageClientSession {
  readonly workspace: AureliaWorkspaceIdentity;
  readonly folder: WorkspaceFolder;
  readonly client: LanguageClient;
  readonly activationMode: AureliaActivationMode;
  readonly activationEvidence: WorkspaceActivationEvidenceKind;
  readonly nativeProjectConfigurationUris: readonly Uri[];
  readonly status: WorkspaceStatusResponse | null;
  readonly excludedFolders: readonly WorkspaceFolder[];
  readonly projectRootHintFolders: readonly WorkspaceFolder[];
  readonly fileEvents: readonly FileSystemWatcher[];
  /** Manager-owned server-process incarnation; advances when one LanguageClient restarts its Worker. */
  readonly incarnation: number;
  /** Provider publication state; unavailable retains only bounded recovery/support identity for a retired client. */
  readonly availability: "active" | "restarting" | "unavailable";
}

export interface AureliaSupportIdentityProjector {
  (kind: string, value: string): string;
}

export interface AureliaLanguageClientSupportSessionState {
  readonly workspaceId: string;
  readonly publication: "published" | "transitioning-only";
  readonly activationMode: AureliaActivationMode;
  readonly activationEvidence: WorkspaceActivationEvidenceKind;
  readonly availability: AureliaLanguageClientSession["availability"];
  readonly incarnation: number;
  readonly clientState: "stopped" | "running" | "starting" | "start-failed" | "unknown";
  readonly nativeProjectConfigurationCount: number;
  readonly excludedFolderCount: number;
  readonly projectRootHintCount: number;
  readonly status: null | {
    readonly fingerprintId: string;
    readonly projectAnalysisScope?: "first-aurelia";
    readonly projectAnalysisCounts: WorkspaceStatusResponse["projectAnalysisCounts"];
    readonly nativeProjectConfigurationCount: number;
    readonly nativeProjectConfigurationDiagnosticCount: number;
  };
  readonly recovery: {
    readonly phase: "healthy" | "restarting" | "stabilizing" | "backoff" | "attempting" | "circuit-open";
    readonly consecutiveFailureCount: number;
    readonly automaticRetryScheduled: boolean;
  };
}

export interface AureliaLanguageClientSupportState {
  readonly status: "available";
  readonly admission: ReturnType<AdmissionTrace["snapshot"]>;
  readonly lifecycle: {
    readonly startConsumed: boolean;
    readonly started: boolean;
    readonly acceptingRequests: boolean;
    readonly stopping: boolean;
    readonly lifecycleGeneration: number;
    readonly pendingGlobalReconciliation: boolean;
    readonly pendingTopologyChangeCount: number;
    readonly pendingDiscoveryRetryCount: number;
    readonly retiringClientCount: number;
    readonly transitioningClientCount: number;
    readonly clientFreeRecoveryCount: number;
  };
  readonly sessionCount: number;
  readonly sessions: readonly AureliaLanguageClientSupportSessionState[];
}

/** Whether a document has an active, temporarily unpublished, or absent Aurelia session owner. */
export enum AureliaSemanticSessionState {
  Active = "active",
  Transitioning = "transitioning",
  Unavailable = "unavailable",
  Unowned = "unowned",
}

interface TransitioningSemanticSessionScope {
  readonly session: AureliaLanguageClientSession;
  count: number;
}

export type LanguageClientFactory = (
  id: string,
  name: string,
  serverModule: string,
  clientOptions: LanguageClientOptions,
  lifecycle?: { isRetiring(): boolean; recordRetiringWorkerExit(): void; recordSemanticWork(): void },
) => LanguageClient;

/** Default Worker transport backstop used when initialization cannot settle enough for LanguageClient.stop(). */
export const AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE = Symbol("aurelia.language-client.force-terminate");

type ForceTerminableLanguageClient = LanguageClient & {
  readonly [AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE]?: () => Promise<unknown>;
};

interface ClientRestartControl {
  readonly watches: WatchImpact;
  retiring: boolean;
  retiringWorkerExited: boolean;
  semanticWork: number;
  settleInitialPulls?: (published: boolean) => void;
  automaticRestartUsed: boolean;
  allowAutomaticRestart: () => boolean;
  delegate: ErrorHandler | null;
  handler: ErrorHandler;
}

type WorkspaceRecoveryPhase = "restarting" | "stabilizing" | "backoff" | "attempting" | "circuit-open";

interface WorkspaceRecoveryState {
  session: AureliaLanguageClientSession | null;
  folder: WorkspaceFolder;
  excludedFolders: readonly WorkspaceFolder[];
  consecutiveFailureCount: number;
  lastFailureAt: number;
  phase: WorkspaceRecoveryPhase;
  retryNotBefore: number;
  timer: ReturnType<typeof setTimeout> | null;
}

class AureliaLanguageClientStartError extends Error {
  constructor(
    readonly unavailableSession: AureliaLanguageClientSession,
    readonly stage: "initialize-client" | "workspace-status",
    cause: unknown,
  ) {
    super(`Aurelia language-client session failed while starting: ${errorMessage(cause)}`, { cause });
    this.name = "AureliaLanguageClientStartError";
  }
}

class ServerModuleUnavailableError extends Error {
  readonly code = "AURELIA_SERVER_MODULE_UNAVAILABLE";
}

class AdmissionTimeout extends Error {
  readonly code: string;

  constructor(phase: AdmissionPhase, milliseconds: number) {
    super(`Aurelia ${phase} did not settle within ${milliseconds}ms.`);
    this.code = phase === "workspace-status" ? "AURELIA_WORKSPACE_STATUS_TIMEOUT"
      : phase === "initialize-client" ? "AURELIA_SERVER_START_TIMEOUT"
      : "AURELIA_WORKSPACE_DISCOVERY_TIMEOUT";
  }
}

export interface AureliaLanguageClientOptions {
  readonly createClient: LanguageClientFactory;
  readonly supportReport?: SupportReportService;
}

interface ReconcileOptions {
  readonly reconfirmExisting?: boolean;
}

interface RejectedSessionWitness {
  readonly workspaceKey: string;
  readonly client: LanguageClient;
  readonly fingerprint: string;
  readonly nativeProjectConfigurationUris: readonly Uri[];
  readonly projectRootHintFolders: readonly WorkspaceFolder[];
}

interface ReconcileScope {
  readonly workspaceKeys: ReadonlySet<string>;
  readonly rejectedSession?: RejectedSessionWitness;
}

interface LifecycleIntent {
  readonly generation: number;
  readonly invalidated: Promise<void>;
  invalidate(): void;
}

interface PendingTopologyChange {
  readonly uri: Uri;
  readonly type: FileChangeType;
  readonly workspaceKeys: ReadonlySet<string>;
  readonly notified: WeakSet<LanguageClient>;
}

type LifecycleAwaitResult<T> =
  | { readonly status: "completed"; readonly value: T }
  | { readonly status: "invalidated" };

// vscode-languageclient defaults to two seconds, which is shorter than one cold
// semantic-runtime compilation. Session reconciliation does not wait on this
// process deadline; extension deactivation does, and therefore remains bounded.
const LANGUAGE_SERVER_SHUTDOWN_TIMEOUT_MS = 30_000;
const LANGUAGE_SERVER_START_TIMEOUT_MS = 30_000;
const LANGUAGE_CLIENT_RESTART_GRACE_MS = 250;
// One isolated failure keeps vscode-languageclient's in-place restart. A second rapid failure replaces the client
// after a short backoff; the third opens a circuit. The open circuit has no timer and can be retried only by fresh
// Aurelia source activity, with failed user-triggered attempts throttled so an OOM cannot become a process loop.
const LANGUAGE_CLIENT_FAILURE_WINDOW_MS = 60_000;
const LANGUAGE_CLIENT_STABILITY_RESET_MS = 60_000;
const LANGUAGE_CLIENT_REPLACEMENT_BACKOFF_MS = 2_000;
const LANGUAGE_CLIENT_CIRCUIT_FAILURE_COUNT = 3;
const LANGUAGE_CLIENT_CIRCUIT_RETRY_THROTTLE_MS = 10_000;
const WORKSPACE_STATUS_STALE_RETRY_LIMIT = 2;
// One confirmation budget across SDK synchronization and all retries. A
// busy Worker gets one longer window, not a new wait for every phase sample.
const WORKSPACE_STATUS_TIMEOUT_MS = 30_000;
const BUSY_WORKSPACE_STATUS_TIMEOUT_MS = 120_000;
const WORKSPACE_DISCOVERY_RETRY_DELAY_MS = 250;
// Keep the runtime module free of a vscode-languageclient value import so the
// client core remains testable outside the Extension Host. These are the
// stable public State enum values from vscode-languageclient.
const LANGUAGE_CLIENT_STATE_STOPPED: State = 1;
const LANGUAGE_CLIENT_STATE_RUNNING: State = 2;
const LANGUAGE_CLIENT_STATE_STARTING: State = 3;
const LANGUAGE_CLIENT_STATE_START_FAILED: State = 4;
const LANGUAGE_CLIENT_ERROR_CONTINUE: ErrorAction = 1;
const LANGUAGE_CLIENT_CLOSE_DO_NOT_RESTART: CloseAction = 1;
const LANGUAGE_CLIENT_CLOSE_RESTART: CloseAction = 2;

async function fileExists(vscode: VscodeApi, p: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(vscode.Uri.file(p));
    return true;
  } catch {
    return false;
  }
}

async function uriIsDirectory(vscode: VscodeApi, uri: Uri): Promise<boolean> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    return (stat.type & vscode.FileType.Directory) !== 0;
  } catch {
    return false;
  }
}

async function resolveServerModule(context: ExtensionContext, logger: ClientLogger, vscode: VscodeApi): Promise<string> {
  const override = process.env.AURELIA_LS_SERVER_PATH;
  if (override) {
    if (await fileExists(vscode, override)) {
      logger.log(`[client] using server override: ${override}`);
      return override;
    }
    logger.warn(`[client] override set but not found: ${override}`);
  }
  const candidates = [
    // Bundled (production) - .cjs to avoid ESM/CJS conflict
    vscode.Uri.joinPath(context.extensionUri, "dist", "server", "main.cjs").fsPath,
    // Development (unbundled)
    vscode.Uri.joinPath(context.extensionUri, "..", "language-server", "out", "main.js").fsPath,
  ];
  for (const p of candidates) {
    if (await fileExists(vscode, p)) {
      logger.log(`[client] resolved server module: ${p}`);
      return p;
    }
  }
  const msg = `Cannot locate server module. Tried:\n${candidates.map((c) => `- ${c}`).join("\n")}`;
  logger.error(msg);
  throw new ServerModuleUnavailableError(msg);
}

/** Owns one language-client/server session for each disjoint active VS Code workspace root. */
export class AureliaLanguageClient {
  #sessions = new Map<string, AureliaLanguageClientSession>();
  #logger: ClientLogger;
  #vscode: VscodeApi;
  readonly #nativeHtmlLibrary?: () => Promise<string | null>;

  readonly #createClient: LanguageClientFactory;
  readonly #supportReport: SupportReportService | undefined;
  readonly #admission = new AdmissionTrace();
  readonly #templateActivity: TemplateActivity;
  readonly #nativeProblemOwnership = new WeakMap<LanguageClient, NativeTypeScriptProblemOwnership>();
  #context: ExtensionContext | null = null;
  #serverModule: Promise<string> | null = null;
  #lifecycle: Disposable | null = null;
  readonly #sessionsChanged: EventEmitter<readonly AureliaLanguageClientSession[]>;
  readonly onDidChangeSessions: Event<readonly AureliaLanguageClientSession[]>;
  #transitionTail: Promise<void> = Promise.resolve();
  readonly #retirements = new Map<LanguageClient, Promise<void>>();
  readonly #clientStateSubscriptions = new Map<LanguageClient, Disposable>();
  readonly #clientRestartControls = new WeakMap<LanguageClient, ClientRestartControl>();
  readonly #stoppedClientRecoveryTimers = new Map<LanguageClient, ReturnType<typeof setTimeout>>();
  readonly #startingClientRecoveryTimers = new Map<LanguageClient, ReturnType<typeof setTimeout>>();
  readonly #workspaceRecoveries = new Map<string, WorkspaceRecoveryState>();
  readonly #recordedClientFailures = new WeakSet<LanguageClient>();
  #lifecycleIntent = createLifecycleIntent(0);
  #pendingTopologyChanges = new Map<string, PendingTopologyChange>();
  readonly #admissions = new WeakMap<LanguageClient, {
    intent: LifecycleIntent; until: number; confirmed: boolean;
  }>();
  #editorInterest?: CancellationTokenSource;
  // A global request dominates later topology-only requests until one current
  // pass completes, so watcher churn cannot narrow away a workspace/policy change.
  #pendingGlobalReconciliation = false;
  #acceptingLifecycleRequests = false;
  #startConsumed = false;
  #initialHover: ReturnType<typeof reserveActivationHover>;
  #stopRequest: Promise<void> | null = null;
  #started = false;
  #sourceAdmissionTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #pendingOpenFolders = new Set<string>();
  readonly #pendingAdmissionKeys = new Set<string>();
  readonly #discoveryRetries = new Set<string>();
  #discoveryRetryTimer?: ReturnType<typeof setTimeout>;
  #waitingForSourceAdmission = false;
  #pendingSourceReconfirmation = false;
  readonly #latestTopologyByClient = new Map<LanguageClient, { fingerprint: string; changed: LifecycleIntent }>();
  readonly #transitioningSemanticScopes = new Map<LanguageClient, TransitioningSemanticSessionScope>();

  constructor(
    logger: ClientLogger,
    vscode: VscodeApi,
    options: AureliaLanguageClientOptions,
  ) {
    this.#logger = logger;
    this.#vscode = vscode;
    const html = vscode.extensions?.getExtension("vscode.html-language-features");
    if (html) {
      const library = vscode.Uri.joinPath(html.extensionUri, "server", "lib", "jquery.d.ts");
      let value: Promise<string | null> | undefined;
      this.#nativeHtmlLibrary = () => value ??= Promise.resolve(vscode.workspace.fs.readFile(library))
        .then(bytes => new TextDecoder().decode(bytes), () => null);
    }
    this.#createClient = options.createClient;
    this.#supportReport = options.supportReport;
    this.#sessionsChanged = new vscode.EventEmitter<readonly AureliaLanguageClientSession[]>();
    this.onDidChangeSessions = this.#sessionsChanged.event;
    this.#templateActivity = new TemplateActivity(vscode, this.onDidChangeSessions);
    this.#initialHover = reserveActivationHover(vscode);
  }

  get sessions(): readonly AureliaLanguageClientSession[] {
    return [...this.#sessions.values()]
      .filter((session) => session.availability === "active")
      .sort((left, right) => left.workspace.uri.localeCompare(right.workspace.uri));
  }

  /** Bounded client-owned lifecycle facts for a user-created privacy projection. */
  supportState(identify: AureliaSupportIdentityProjector): AureliaLanguageClientSupportState {
    const supportSessions = new Map<LanguageClient, {
      readonly session: AureliaLanguageClientSession;
      readonly publication: AureliaLanguageClientSupportSessionState["publication"];
    }>();
    for (const session of this.#sessions.values()) {
      supportSessions.set(session.client, { session, publication: "published" });
    }
    for (const entry of this.#transitioningSemanticScopes.values()) {
      if (!supportSessions.has(entry.session.client)) {
        supportSessions.set(entry.session.client, {
          session: entry.session,
          publication: "transitioning-only",
        });
      }
    }
    const sessions = [...supportSessions.values()].map(({
      session,
      publication,
    }): AureliaLanguageClientSupportSessionState => {
      const recovery = this.#workspaceRecoveries.get(session.workspace.key);
      return {
        workspaceId: identify("workspace", session.workspace.uri),
        publication,
        activationMode: session.activationMode,
        activationEvidence: session.activationEvidence,
        availability: session.availability,
        incarnation: session.incarnation,
        clientState: languageClientStateLabel(session.client.state),
        nativeProjectConfigurationCount: session.nativeProjectConfigurationUris.length,
        excludedFolderCount: session.excludedFolders.length,
        projectRootHintCount: session.projectRootHintFolders.length,
        status: session.status == null
          ? null
          : {
              fingerprintId: identify("semantic-fingerprint", session.status.fingerprint),
              ...(session.status.projectAnalysisScope === "first-aurelia" && { projectAnalysisScope: "first-aurelia" as const }),
              // Only local, bounded facts: an override can supply extra properties
              // or arbitrary strings even in a structurally valid workspace status.
              projectAnalysisCounts: session.status.projectAnalysisCounts.flatMap(({ analysisKind, count }) =>
                ["app-world", "resource-library-authoring", "aurelia-package-inspection", "outside-aurelia"].includes(analysisKind)
                  && Number.isSafeInteger(count) && count >= 0 ? [{ analysisKind, count }] : []),
              nativeProjectConfigurationCount: session.status.nativeProjectConfigurations.rows.length,
              nativeProjectConfigurationDiagnosticCount:
                session.status.nativeProjectConfigurations.rows.reduce(
                  (count, row) => Number.isSafeInteger(row.diagnosticCount) && row.diagnosticCount >= 0
                    ? count + row.diagnosticCount : count,
                  0,
                ),
            },
        recovery: {
          phase: recovery?.phase ?? "healthy",
          consecutiveFailureCount: Math.min(
            recovery?.consecutiveFailureCount ?? 0,
            LANGUAGE_CLIENT_CIRCUIT_FAILURE_COUNT,
          ),
          automaticRetryScheduled: recovery?.timer != null && recovery.phase === "backoff",
        },
      };
    }).sort((left, right) => left.workspaceId.localeCompare(right.workspaceId));
    return Object.freeze({
      status: "available",
      admission: this.#admission.snapshot(identify),
      lifecycle: Object.freeze({
        startConsumed: this.#startConsumed,
        started: this.#started,
        acceptingRequests: this.#acceptingLifecycleRequests,
        stopping: this.#stopRequest != null,
        lifecycleGeneration: this.#lifecycleIntent.generation,
        pendingGlobalReconciliation: this.#pendingGlobalReconciliation,
        pendingTopologyChangeCount: this.#pendingTopologyChanges.size,
        pendingDiscoveryRetryCount: this.#discoveryRetries.size,
        retiringClientCount: this.#retirements.size,
        transitioningClientCount: this.#transitioningSemanticScopes.size,
        clientFreeRecoveryCount: [...this.#workspaceRecoveries.values()]
          .filter((recovery) => recovery.session == null).length,
      }),
      sessionCount: sessions.length,
      sessions: Object.freeze(sessions.map((session) => Object.freeze(session))),
    });
  }

  get hasSessions(): boolean {
    return this.sessions.length > 0;
  }

  clientForUri(uri: string | Uri): LanguageClient | undefined {
    return this.sessionForUri(uri)?.client;
  }

  sessionForUri(uri: string | Uri): AureliaLanguageClientSession | undefined {
    const target = typeof uri === "string" ? this.#vscode.Uri.parse(uri) : uri;
    return this.sessions
      .filter((session) =>
        workspaceFolderContainsUri(session.folder, target)
        && !session.excludedFolders.some((folder) => workspaceFolderContainsUri(folder, target))
      )
      .sort((left, right) => right.folder.uri.fsPath.length - left.folder.uri.fsPath.length)[0];
  }

  semanticSessionStateForUri(uri: string | Uri): AureliaSemanticSessionState {
    if (this.sessionForUri(uri) != null) {
      return AureliaSemanticSessionState.Active;
    }
    const target = typeof uri === "string" ? this.#vscode.Uri.parse(uri) : uri;
    const recovery = this.#workspaceRecoveryForUri(target);
    // Keep the native rename fallback closed while a replacement is actually
    // scheduled or running. A dormant open circuit still yields to the host.
    if (recovery?.phase === "attempting" || (recovery?.phase === "backoff" && recovery.timer != null)) {
      return this.#isDisabledUri(target) ? AureliaSemanticSessionState.Unowned : AureliaSemanticSessionState.Transitioning;
    }
    if (this.#unavailableSessionForUri(target) != null || recovery?.session === null) {
      return AureliaSemanticSessionState.Unavailable;
    }
    if (this.#pendingAdmissionKeys.size || this.#pendingOpenFolders.size || this.#discoveryRetries.size) {
      const topology = readWorkspaceActivationTopology(this.#vscode);
      if (!topology.isDisabled(target) && topology.folders.some(folder => {
        if (!workspaceFolderContainsUri(folder, target)) return false;
        const key = workspaceFolderKey(folder);
        return this.#pendingAdmissionKeys.has(key) || this.#discoveryRetries.has(key)
          || (this.#pendingOpenFolders.has(key)
            && workspaceHasOpenAureliaSource(this.#vscode, folder, topology.excludedFoldersFor(folder)));
      })) return AureliaSemanticSessionState.Transitioning;
    }
    const transitioningSessions = new Map<LanguageClient, AureliaLanguageClientSession>();
    for (const session of this.#sessions.values()) {
      if (session.availability === "restarting") transitioningSessions.set(session.client, session);
    }
    for (const entry of this.#transitioningSemanticScopes.values()) {
      transitioningSessions.set(entry.session.client, entry.session);
    }
    const transitioning = [...transitioningSessions.values()]
      .filter((session) =>
        workspaceFolderContainsUri(session.folder, target)
        && !session.excludedFolders.some((folder) => workspaceFolderContainsUri(folder, target))
      )
      .sort((left, right) => right.folder.uri.fsPath.length - left.folder.uri.fsPath.length)[0];
    return transitioning == null
      ? AureliaSemanticSessionState.Unowned
      : AureliaSemanticSessionState.Transitioning;
  }

  async start(context: ExtensionContext): Promise<void> {
    if (this.#startConsumed || this.#stopRequest != null) {
      throw new Error("Aurelia language-client ownership may start only once.");
    }
    this.#startConsumed = true;
    try {
      await this.#startInitialSessions(context);
    } finally {
      this.#releaseInitialHover();
    }
  }

  #releaseInitialHover(): void {
    this.#initialHover?.dispose();
    this.#initialHover = undefined;
  }

  async #startInitialSessions(context: ExtensionContext): Promise<void> {
    this.#acceptingLifecycleRequests = true;
    // A package/config watcher can supersede initial admission after one
    // folder has published. Its successor must still admit *all* folders,
    // not just those containing the changed file.
    this.#pendingGlobalReconciliation = true;
    const intent = this.#advanceLifecycleIntent();
    // Install synchronously. An early settings change can supersede initial
    // admission, but must not prevent registration of the lifecycle itself.
    this.#context = context;
    this.#ensureLifecycleStarted();
    for (const folder of this.#vscode.workspace.workspaceFolders ?? []) {
      this.#pendingAdmissionKeys.add(workspaceFolderKey(folder));
    }
    await this.#enqueueTransition(async () => {
      if (!this.#isCurrentLifecycle(intent)) return;
      await this.#runReconcile(false, intent, null, "initial");
    });
  }

  reconcile(options: ReconcileOptions = {}): Promise<void> {
    if (!this.#acceptingLifecycleRequests) return Promise.resolve();
    this.#pendingGlobalReconciliation = true;
    return this.#enqueueReconcile(options);
  }

  #enqueueReconcile(options: ReconcileOptions = {}, reason: AdmissionReason = "reconcile"): Promise<void> {
    if (!this.#acceptingLifecycleRequests) return Promise.resolve();
    const releaseTransitionScopes = this.#retainTransitioningSemanticScopes();
    const intent = this.#advanceLifecycleIntent();
    return this.#enqueueTransition(async () => {
      try {
        if (!this.#isCurrentLifecycle(intent)) return;
        const scope = this.#pendingGlobalReconciliation
          ? null
          : topologyReconcileScope(this.#pendingTopologyChanges);
        await this.#runReconcile(options.reconfirmExisting === true, intent, scope, reason);
      } finally {
        releaseTransitionScopes();
      }
    });
  }

  #retainTransitioningSemanticScopes(): () => void {
    const sessions = new Map<LanguageClient, AureliaLanguageClientSession>();
    for (const session of this.#sessions.values()) {
      sessions.set(session.client, session);
    }
    for (const entry of this.#transitioningSemanticScopes.values()) {
      sessions.set(entry.session.client, entry.session);
    }
    for (const session of sessions.values()) {
      const entry = this.#transitioningSemanticScopes.get(session.client);
      if (entry == null) {
        this.#transitioningSemanticScopes.set(session.client, { session, count: 1 });
      } else {
        entry.count += 1;
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const session of sessions.values()) {
        const entry = this.#transitioningSemanticScopes.get(session.client);
        if (entry == null) continue;
        entry.count -= 1;
        if (entry.count === 0) {
          this.#transitioningSemanticScopes.delete(session.client);
        }
      }
    };
  }

  /** Reconfirm one settled semantic topology before consumers query a possibly withdrawing session. */
  async reconfirmSessionTopology(
    observedSession: AureliaLanguageClientSession,
    payload: AnalysisChangedPayload,
  ): Promise<boolean> {
    if (payload.changeKind !== "topology") return true;
    if (!this.#acceptingLifecycleRequests) return false;
    const releaseTransitionScopes = this.#retainTransitioningSemanticScopes();
    const intent = this.#lifecycleIntent;
    const previous = this.#latestTopologyByClient.get(observedSession.client);
    const topology = previous?.fingerprint === payload.fingerprint
      ? previous
      : { fingerprint: payload.fingerprint, changed: createLifecycleIntent(intent.generation) };
    if (previous !== topology) previous?.changed.invalidate();
    this.#latestTopologyByClient.set(observedSession.client, topology);
    let shouldDispatch = false;
    try {
      await this.#enqueueTransition(async () => {
        if (!this.#isCurrentLifecycle(intent)) return;
        const current = this.#sessions.get(observedSession.workspace.key);
        if (current?.client !== observedSession.client || current.availability !== "active") return;
        if (this.#latestTopologyByClient.get(current.client) !== topology) return;
        if (current.activationMode === AureliaActivationMode.On || current.status?.fingerprint === payload.fingerprint) {
          shouldDispatch = true;
          return;
        }

        const candidatesResult = await this.#admissionStep(
          intent, current.workspace.key, "topology", "native-configurations",
          () => this.#refreshNativeProjectConfigurationCandidates(current),
          { superseded: topology.changed.invalidated },
        );
        if (candidatesResult.status === "invalidated") return;
        const nativeProjectConfigurationUris = candidatesResult.value;
        if (this.#latestTopologyByClient.get(current.client) !== topology) return;
        const statusResult = await this.#readWorkspaceStatus(
          intent, current.workspace.key, "topology", current.client, nativeProjectConfigurationUris,
          undefined, topology.changed.invalidated,
        );
        if (statusResult.status === "invalidated" || !this.#isCurrentLifecycle(intent)) return;
        if (this.#latestTopologyByClient.get(current.client) !== topology) return;
        if (statusResult.status === "timed-out") {
          this.#recordWorkspaceFailure(current);
          this.#publishUnavailableSession({ ...current, status: null }, true);
          return;
        }
        const status = statusResult.value;
        if (status == null) {
          this.#replaceSessionMetadata(current, nativeProjectConfigurationUris, null);
          shouldDispatch = true;
          return;
        }
        if (status.fingerprint !== payload.fingerprint) {
          return;
        }
        if (workspaceStatusConfirmsSessionRetention(this.#vscode, status, nativeProjectConfigurationUris)) {
          this.#replaceSessionMetadata(current, nativeProjectConfigurationUris, status);
          shouldDispatch = true;
          return;
        }

        this.#replaceSessionMetadata(current, nativeProjectConfigurationUris, status);
        const workspaceKeys = containmentConnectedWorkspaceKeys(
          this.#vscode.workspace.workspaceFolders ?? [],
          current.folder,
        );
        await this.#reconcileSessions(false, intent, {
          workspaceKeys,
          rejectedSession: {
            workspaceKey: current.workspace.key,
            client: current.client,
            fingerprint: payload.fingerprint,
            nativeProjectConfigurationUris,
            projectRootHintFolders: current.projectRootHintFolders,
          },
        });
      });
      return shouldDispatch;
    } finally {
      releaseTransitionScopes();
    }
  }

  stop(): Promise<void> {
    return this.#stopRequest ??= this.#runStop();
  }

  async #runStop(): Promise<void> {
    this.#releaseInitialHover();
    if (!this.#acceptingLifecycleRequests && !this.#started) return;
    this.#acceptingLifecycleRequests = false;
    this.#advanceLifecycleIntent();
    this.#started = false;
    if (this.#sourceAdmissionTimer != null) {
      clearTimeout(this.#sourceAdmissionTimer);
      this.#sourceAdmissionTimer = null;
    }
    this.#lifecycle?.dispose();
    this.#lifecycle = null;
    this.#pendingTopologyChanges.clear();
    this.#pendingOpenFolders.clear();
    this.#pendingAdmissionKeys.clear();
    clearTimeout(this.#discoveryRetryTimer);
    this.#discoveryRetryTimer = undefined;
    this.#discoveryRetries.clear();
    this.#pendingSourceReconfirmation = false;
    this.#pendingGlobalReconciliation = false;
    this.#latestTopologyByClient.clear();
    for (const recovery of this.#workspaceRecoveries.values()) {
      if (recovery.timer != null) clearTimeout(recovery.timer);
    }
    this.#workspaceRecoveries.clear();
    const sessions = [...this.#sessions.values()];
    this.#publishSessions(new Map());
    for (const session of sessions) {
      if (session.availability !== "unavailable") {
        void this.#retireSession(session);
      }
    }
    await this.#enqueueTransition(async () => {
      await this.#drainRetirements();
      this.#sessionsChanged.dispose();
      this.#logger.log("[client] stopped");
    });
  }

  #ensureLifecycleStarted(): void {
    if (this.#started) return;
    const lifecycle: Disposable[] = [];
    try {
      this.#installLifecycleListeners(lifecycle);
      this.#lifecycle = this.#vscode.Disposable.from(...lifecycle);
      this.#started = true;
    } catch (error) {
      this.#vscode.Disposable.from(...lifecycle).dispose();
      this.#lifecycle = null;
      this.#started = false;
      throw error;
    }
  }

  #installLifecycleListeners(lifecycle: Disposable[]): void {
    // A provider can outlive an editor switch, even when the user comes
    // back to the same buffer. Revoke the option to wait or ask again.
    const revokeInterest = () => {
      const previous = this.#editorInterest;
      this.#editorInterest = undefined;
      previous?.cancel();
      previous?.dispose();
    };
    lifecycle.push({ dispose: revokeInterest });
    lifecycle.push(this.#vscode.window.onDidChangeActiveTextEditor(revokeInterest));
    lifecycle.push(this.#vscode.workspace.onDidChangeConfiguration(event => {
      const uri = this.#vscode.window.activeTextEditor?.document.uri;
      if (this.#editorInterest && uri && (event.affectsConfiguration("aurelia.routerComparison", uri)
        || event.affectsConfiguration("aurelia.activationMode", uri))) revokeInterest();
    }));
    if (this.#vscode.languages?.onDidChangeDiagnostics) {
      lifecycle.push(this.#vscode.languages.onDidChangeDiagnostics(event => {
        const clients = new Set<LanguageClient>();
        for (const uri of event.uris) {
          const owner = this.sessionForUri(uri.toString());
          if (owner != null && this.#nativeProblemOwnership.get(owner.client)?.changed(uri)) clients.add(owner.client);
        }
        for (const client of clients) client.getFeature("textDocument/diagnostic").refresh();
      }));
    }
    for (const pattern of ["**/package.json", "**/aurelia.project.json"]) {
      const watcher = this.#vscode.workspace.createFileSystemWatcher(pattern);
      // Register each disposable before acquiring the next one can throw.
      lifecycle.push(watcher);
      lifecycle.push(watcher.onDidCreate(uri => this.#handleActivationFileChange(uri, FileChangeType.Created)));
      lifecycle.push(watcher.onDidChange(uri => this.#handleActivationFileChange(uri, FileChangeType.Changed)));
      lifecycle.push(watcher.onDidDelete(uri => this.#handleActivationFileChange(uri, FileChangeType.Deleted)));
    }
    lifecycle.push(this.#vscode.workspace.onDidChangeWorkspaceFolders(() => {
      this.#requestReconcile({ reconfirmExisting: true });
    }));
    lifecycle.push(this.#vscode.workspace.onDidOpenTextDocument((document) => {
      this.#requestUnavailableRecoveryForDocument(document);
      if (
        SCRIPT_LANGUAGE_IDS.has(document.languageId)
        && !this.#isDisabledUri(document.uri)
        && this.sessionForUri(document.uri) == null
      ) {
        const folder = readWorkspaceActivationTopology(this.#vscode).owningFolder(document.uri);
        if (folder != null) this.#scheduleSourceAdmission(folder);
      }
    }));
    lifecycle.push(this.#vscode.workspace.onDidChangeTextDocument((event) => {
      this.#requestUnavailableRecoveryForDocument(event.document);
    }));
    lifecycle.push(this.#vscode.workspace.onDidSaveTextDocument((document) => {
      this.#requestUnavailableRecoveryForDocument(document);
      const session = this.sessionForUri(document.uri);
      if (
        SCRIPT_LANGUAGE_IDS.has(document.languageId)
        && !this.#isDisabledUri(document.uri)
        && (session == null || session.activationEvidence === WorkspaceActivationEvidenceKind.OpenSourceDocument)
      ) {
        this.#scheduleSourceAdmission();
      }
    }));
    lifecycle.push(this.#vscode.workspace.onDidCloseTextDocument((document) => {
      for (const session of this.sessions) this.#nativeProblemOwnership.get(session.client)?.forget(document.uri);
      if (
        SCRIPT_LANGUAGE_IDS.has(document.languageId)
        && !this.#isDisabledUri(document.uri)
        && this.sessionForUri(document.uri)?.activationEvidence === WorkspaceActivationEvidenceKind.OpenSourceDocument
      ) {
        this.#scheduleSourceAdmission();
      }
    }));
  }

  #handleActivationFileChange(uri: Uri, changeType: FileChangeType): void {
    this.#templateActivity.preview.invalidate();
    const topology = readWorkspaceActivationTopology(this.#vscode);
    const owner = globalActivationTopologyOwner(topology, uri);
    if (owner == null || !this.#acceptingLifecycleRequests) return;
    const change: PendingTopologyChange = {
      uri,
      type: changeType,
      workspaceKeys: containmentConnectedWorkspaceKeys(topology.folders, owner),
      notified: new WeakSet(),
    };
    this.#pendingTopologyChanges.set(uri.toString(), change);
    const session = this.sessionForUri(uri);
    const transition = this.#enqueueReconcile({ reconfirmExisting: true }, "topology");
    const intent = this.#lifecycleIntent;
    void transition.catch((error) => {
      this.#logger.warn(`[client] workspace reconciliation failed: ${errorMessage(error)}`);
    });
    if (!session) return;
    // Admission may retain a client after a transient status failure. Only
    // this event's delivered notification AND a positive status for this
    // incarnation can authorize a fresh read in place of the old one.
    const deliveredHere = () => {
      const current = this.sessionForUri(uri);
      return change.notified.has(session.client)
        && current?.client === session.client && current.incarnation === session.incarnation;
    };
    const admission = () => {
      const check = this.#admissions.get(session.client);
      return check?.intent === intent && this.#isCurrentLifecycle(intent) && deliveredHere() ? check : undefined;
    };
    this.#clientRestartControls.get(session.client)?.watches.activation(
      { uri: uri.toString(), type: changeType },
      transition.then(() => admission()?.confirmed === true && !this.#pendingTopologyChanges.has(uri.toString()), () => false),
      () => this.#lifecycleIntent.generation === intent.generation + 1 && deliveredHere(),
      () => admission()?.until,
    );
  }

  #scheduleSourceAdmission(openedIn?: WorkspaceFolder): void {
    if (openedIn == null) this.#pendingSourceReconfirmation = true;
    else this.#pendingOpenFolders.add(workspaceFolderKey(openedIn));
    if (this.#sourceAdmissionTimer != null) {
      clearTimeout(this.#sourceAdmissionTimer);
    }
    this.#sourceAdmissionTimer = setTimeout(() => {
      this.#sourceAdmissionTimer = null;
      if (this.#pendingSourceReconfirmation) {
        // A save/close can remove the only activation evidence. It must not
        // disappear behind an open, even when both share one debounce.
        this.#pendingSourceReconfirmation = false;
        this.#consumePendingOpens();
        this.#requestReconcile({ reconfirmExisting: true });
        return;
      }
      void this.#drainPendingOpens().catch(error => {
        this.#logger.warn(`[client] source admission failed: ${errorMessage(error)}`);
      });
    }, 300);
  }

  #consumePendingOpens(): boolean {
    // Both debounce paths must transfer source-only rename protection to
    // the next preflight before relinquishing the pending-open keys.
    if (!this.#pendingOpenFolders.size) return false;
    let needsAdmission = false;
    const topology = readWorkspaceActivationTopology(this.#vscode);
    for (const folder of topology.folders) {
      const key = workspaceFolderKey(folder);
      if (!this.#pendingOpenFolders.has(key) || this.sessionForUri(folder.uri) != null
        || topology.isDisabled(folder.uri) || this.#workspaceRecoveryForUri(folder.uri) != null) continue;
      needsAdmission = true;
      const excluded = topology.excludedFoldersFor(folder);
      if (workspaceHasOpenAureliaSource(this.#vscode, folder, excluded)) this.#pendingAdmissionKeys.add(key);
    }
    this.#pendingOpenFolders.clear();
    return needsAdmission;
  }

  async #drainPendingOpens(): Promise<void> {
    // A restored script may arrive while the SDK is starting or an admission
    // proof is in flight. Opening it does not invalidate either. Re-evaluate
    // against the final publication, not an earlier empty session snapshot.
    if (this.#waitingForSourceAdmission) return;
    this.#waitingForSourceAdmission = true;
    try {
      let tail: Promise<void>;
      do {
        tail = this.#transitionTail;
        await tail;
        if (!this.#acceptingLifecycleRequests || this.#sourceAdmissionTimer != null) return;
      } while (tail !== this.#transitionTail);
      if (!this.#consumePendingOpens()) return;
      this.#pendingGlobalReconciliation = true;
    } finally {
      this.#waitingForSourceAdmission = false;
    }
    await this.#enqueueReconcile({}, "source-open");
  }

  #requestUnavailableRecoveryForDocument(document: Pick<TextDocument, "languageId" | "uri">): void {
    if (
      (!TEMPLATE_LANGUAGE_IDS.has(document.languageId) && !SCRIPT_LANGUAGE_IDS.has(document.languageId))
      || this.#isDisabledUri(document.uri)
    ) {
      return;
    }
    const recovery = this.#workspaceRecoveryForUri(document.uri);
    if (recovery == null) return;
    this.#armWorkspaceRecovery(workspaceFolderKey(recovery.folder), "source document activity");
  }

  #unavailableSessionForUri(uri: Uri): AureliaLanguageClientSession | null {
    return [...this.#sessions.values()]
      .filter((session) =>
        session.availability === "unavailable"
        && workspaceFolderContainsUri(session.folder, uri)
        && !session.excludedFolders.some((folder) => workspaceFolderContainsUri(folder, uri))
      )
      .sort((left, right) => right.folder.uri.fsPath.length - left.folder.uri.fsPath.length)[0]
      ?? null;
  }

  #workspaceRecoveryForUri(uri: Uri): WorkspaceRecoveryState | null {
    return [...this.#workspaceRecoveries.values()]
      .filter((recovery) =>
        workspaceFolderContainsUri(recovery.folder, uri)
        && !recovery.excludedFolders.some((folder) => workspaceFolderContainsUri(folder, uri))
      )
      .sort((left, right) => right.folder.uri.fsPath.length - left.folder.uri.fsPath.length)[0]
      ?? null;
  }

  #isDisabledUri(uri: Uri): boolean {
    return readWorkspaceActivationTopology(this.#vscode).isDisabled(uri);
  }

  async #runReconcile(
    reconfirmExisting: boolean,
    intent: LifecycleIntent,
    scope: ReconcileScope | null = null,
    reason: AdmissionReason = "reconcile",
  ): Promise<void> {
    const topologyChanges = new Map(this.#pendingTopologyChanges);
    const delivered = await this.#notifyTopologyChanges(topologyChanges, intent);
    if (!this.#isCurrentLifecycle(intent)) return;
    await this.#reconcileSessions(reconfirmExisting || topologyChanges.size > 0, intent, scope, reason);
    if (!this.#isCurrentLifecycle(intent)) return;
    if (scope == null) this.#pendingGlobalReconciliation = false;
    for (const [key, change] of topologyChanges) {
      if (delivered.has(key) && this.#pendingTopologyChanges.get(key) === change) {
        this.#pendingTopologyChanges.delete(key);
      }
    }
    // An early session publication can still be rolled back while a later
    // folder is starting. Only the completed global pass proves admission.
    if (scope == null && extensionHostTailObservationEnabled()) {
      for (const session of this.sessions) {
        const observationId = nextExtensionHostObservationId("workspace-admission");
        if (observationId != null) {
          emitExtensionHostObservation({
            source: "workspace-lifecycle", observationId, phase: "admitted",
            generation: intent.generation, workspaceUri: session.workspace.uri,
          });
        }
      }
    }
  }

  async #notifyTopologyChanges(
    topologyChanges: ReadonlyMap<string, PendingTopologyChange>,
    intent: LifecycleIntent,
  ): Promise<ReadonlySet<string>> {
    const bySession = new Map<AureliaLanguageClientSession, Array<readonly [string, PendingTopologyChange]>>();
    const delivered = new Set<string>();
    for (const [key, change] of topologyChanges) {
      const session = this.sessionForUri(change.uri);
      if (session == null) {
        // A newly admitted server starts from the current host state, so no
        // retiring or absent process needs this historical notification.
        delivered.add(key);
        continue;
      }
      const changes = bySession.get(session) ?? [];
      changes.push([key, change]);
      bySession.set(session, changes);
    }
    for (const [session, entries] of bySession) {
      try {
        const result = await this.#admissionStep(
          intent, session.workspace.key, "topology", "topology-notification",
          () => session.client.sendNotification(DidChangeWatchedFilesNotification.type.method, {
            changes: entries.map(([, change]) => ({
              uri: change.uri.toString(),
              type: change.type,
            })),
          }),
        );
        if (result.status === "invalidated") return delivered;
        for (const [key, change] of entries) {
          change.notified.add(session.client);
          delivered.add(key);
        }
      } catch (error) {
        this.#logger.warn(`[client] project topology notification failed for ${session.workspace.uri}: ${errorMessage(error)}`);
      }
    }
    return delivered;
  }

  /** A timed-out search is not a negative result, nor a server crash.
   * Retry after the current pass, without invalidating sibling startups.
   * A real intervening pass over this folder consumes the same opportunity. */
  #scheduleDiscoveryRetry(): void {
    if (!this.#acceptingLifecycleRequests || this.#discoveryRetryTimer || !this.#discoveryRetries.size) return;
    const timer = setTimeout(() => {
      const intent = this.#lifecycleIntent;
      void this.#enqueueTransition(async () => {
        if (!this.#isCurrentLifecycle(intent) || !this.#discoveryRetries.size) return;
        const topology = readWorkspaceActivationTopology(this.#vscode);
        const workspaceKeys = new Set<string>();
        for (const key of this.#discoveryRetries) {
          const folder = topology.folders.find(candidate => workspaceFolderKey(candidate) === key);
          if (!folder || topology.isDisabled(folder.uri) || this.sessionForUri(folder.uri)
            || this.#workspaceRecoveries.has(key)) {
            this.#discoveryRetries.delete(key);
            continue;
          }
          // A recovered parent can displace an admitted descendant. Keep
          // the normal fallback if semantic confirmation rejects the parent.
          for (const sibling of containmentConnectedWorkspaceKeys(topology.folders, folder)) workspaceKeys.add(sibling);
        }
        if (!workspaceKeys.size) return;
        const release = this.#retainTransitioningSemanticScopes();
        try {
          await this.#reconcileSessions(false, intent, { workspaceKeys }, "discovery-retry");
        } finally {
          release();
        }
      }).catch(error => {
        this.#discoveryRetries.clear();
        this.#logger.warn(`[client] workspace discovery retry failed: ${errorMessage(error)}`);
      }).finally(() => {
        if (this.#discoveryRetryTimer !== timer) return;
        this.#discoveryRetryTimer = undefined;
        this.#scheduleDiscoveryRetry();
      });
    }, 0);
    timer.unref?.();
    this.#discoveryRetryTimer = timer;
  }

  async #reconcileSessions(
    reconfirmExisting: boolean,
    intent: LifecycleIntent,
    scope: ReconcileScope | null = null,
    reason: AdmissionReason = "topology",
  ): Promise<void> {
    const retrying = [...this.#discoveryRetries].filter(key => scope == null || scope.workspaceKeys.has(key));
    try {
      await this.#admitSessions(reconfirmExisting, intent, scope, reason);
    } finally {
      if (this.#isCurrentLifecycle(intent)) {
        for (const key of retrying) this.#discoveryRetries.delete(key);
      }
      // Only a superseding global pass can inherit still-pending candidates.
      if (this.#isCurrentLifecycle(intent) || !this.#pendingGlobalReconciliation) this.#pendingAdmissionKeys.clear();
    }
  }

  async #discoverAdmissions(
    folders: readonly WorkspaceFolder[],
    topology: ReturnType<typeof readWorkspaceActivationTopology>,
    previousSessions: ReadonlyMap<string, AureliaLanguageClientSession>,
    intent: LifecycleIntent,
    reason: AdmissionReason,
  ): Promise<WorkspaceActivationAdmission[] | null> {
    const admissions: WorkspaceActivationAdmission[] = [];

    for (const folder of folders) {
      const key = workspaceFolderKey(folder);
      const existing = previousSessions.get(key);
      const mode = topology.modeFor(folder);
      let admission: WorkspaceActivationAdmission | null = null;
      if (!topology.isDisabled(folder.uri)) {
        const cancellation = new this.#vscode.CancellationTokenSource();
        const preflight = new ActivationTrace(LANGUAGE_SERVER_START_TIMEOUT_MS);
        let completed = false;
        try {
          const result = await this.#admissionStep(
            intent, key, reason, "activation-preflight",
            () => readWorkspaceActivationAdmission(this.#vscode, folder, topology.excludedFoldersFor(folder), {
              token: cancellation.token, trace: preflight, current: () => this.#isCurrentLifecycle(intent),
            }),
            { preflight },
          );
          if (result.status === "invalidated") return null;
          completed = true;
          admission = result.value;
        } catch (error) {
          if (this.#isCurrentLifecycle(intent)) {
            this.#supportReport?.recordWorkspaceStartupFailure(key, "activation-preflight", null, error);
            if (!existing && reason !== "discovery-retry" && !this.#workspaceRecoveries.has(key)) {
              this.#discoveryRetries.add(key);
              this.#scheduleDiscoveryRetry();
            }
          }
          this.#logger.warn(`[client] activation preflight failed for ${key}: ${errorMessage(error)}`);
        } finally {
          if (!completed) cancellation.cancel();
          cancellation.dispose();
        }
      }
      if (!this.#isCurrentLifecycle(intent)) return null;
      if (admission != null) {
        this.#pendingAdmissionKeys.add(key);
        admissions.push(admission);
      } else if (existing != null && !topology.isDisabled(folder.uri)) {
        // Once semantic-runtime has confirmed a source-only workspace, keep the
        // session long enough to let that authority re-evaluate future changes.
        admissions.push({
          folder,
          mode,
          evidence: existing.activationEvidence,
          nativeProjectConfigurationUris: existing.nativeProjectConfigurationUris,
        });
      } else {
        this.#pendingAdmissionKeys.delete(key);
      }
    }
    return admissions;
  }

  async #admitSessions(
    reconfirmExisting: boolean,
    intent: LifecycleIntent,
    scope: ReconcileScope | null,
    reason: AdmissionReason,
  ): Promise<void> {
    const previousSessions = new Map(this.#sessions);
    const topology = readWorkspaceActivationTopology(this.#vscode);
    const folders = scope == null
      ? topology.folders
      : topology.folders.filter(folder => scope.workspaceKeys.has(workspaceFolderKey(folder)));
    const discover = (group: readonly WorkspaceFolder[]) =>
      this.#discoverAdmissions(group, topology, previousSessions, intent, reason);
    // Only the empty first publication can admit before all searches have
    // settled. Reconciliation needs the entire candidate set to withdraw
    // previous owners and decide which recovery state to preserve.
    const groups = reason === "initial" && !scope && !previousSessions.size && !this.#workspaceRecoveries.size
      ? topology.openingGroups(this.#vscode.window.activeTextEditor?.document.uri) : [];
    const opening = groups.length > 1 ? readyOpeningAdmissions(groups, discover) : null;
    const admissions = opening ? [] : await discover(folders);
    if (!admissions || !this.#isCurrentLifecycle(intent)) return;

    const nextSessions = new Map(previousSessions);
    const createdSessions: AureliaLanguageClientSession[] = [];
    const rollbackCreatedSessions = (): void => {
      // Stop can clear the authoritative publication while an invalidated await
      // unwinds, so never reconstruct live state from this pass's older snapshot.
      const publishedSessions = new Map(this.#sessions);
      let publishedStateChanged = false;
      // If the SDK already advanced this client's incarnation, its restart
      // observer owns recovery. Retiring it here would cancel the only timer
      // that can resume an interrupted global pass after a terminal stop.
      const rolledBack = createdSessions.filter(created => {
        const current = publishedSessions.get(created.workspace.key);
        return current?.client !== created.client || current.incarnation === created.incarnation;
      });
      for (const created of rolledBack) {
        if (nextSessions.get(created.workspace.key)?.client === created.client) {
          nextSessions.delete(created.workspace.key);
        }
        if (publishedSessions.get(created.workspace.key)?.client === created.client) {
          publishedSessions.delete(created.workspace.key);
          publishedStateChanged = true;
        }
      }
      if (publishedStateChanged) {
        // A reconcile publishes each admitted root as soon as it is usable. If a
        // newer lifecycle intent invalidates a later await, withdraw every client
        // created by this pass before stopping it so the queued pass cannot inherit
        // a retired client as an established session.
        this.#publishSessions(publishedSessions);
      }
      for (const created of rolledBack) void this.#retireSession(created);
    };
    const retireActiveSession = (session: AureliaLanguageClientSession): void => {
      if (nextSessions.get(session.workspace.key)?.client === session.client) {
        nextSessions.delete(session.workspace.key);
        this.#publishSessions(new Map(nextSessions));
      }
      this.#clearWorkspaceRecovery(session.workspace.key);
      if (session.availability !== "unavailable") {
        void this.#retireSession(session);
      }
    };

    const admissionKeys = new Set(admissions.map((admission) => workspaceFolderKey(admission.folder)));
    for (const [workspaceKey, recovery] of this.#workspaceRecoveries) {
      if (
        recovery.session == null
        && (scope == null || scope.workspaceKeys.has(workspaceKey))
        && !admissionKeys.has(workspaceKey)
      ) {
        this.#clearWorkspaceRecovery(workspaceKey);
      }
    }
    for (const session of previousSessions.values()) {
      if (scope != null && !scope.workspaceKeys.has(session.workspace.key)) continue;
      if (!admissionKeys.has(session.workspace.key)) {
        retireActiveSession(session);
      }
    }

    const accepted: WorkspaceActivationAdmission[] = [];
    for await (const admission of opening ?? orderWorkspaceAdmissions(admissions)) {
      if (!this.#isCurrentLifecycle(intent)) {
        rollbackCreatedSessions();
        return;
      }
      if (accepted.some((owner) => workspaceFolderContainsUri(owner.folder, admission.folder.uri))) {
        continue;
      }
      const key = workspaceFolderKey(admission.folder);
      const excludedFolders = topology.excludedFoldersFor(admission.folder);
      let projectRootHintFoldersResult: LifecycleAwaitResult<readonly WorkspaceFolder[]>;
      try {
        projectRootHintFoldersResult = await this.#admissionStep(
          intent, key, reason, "project-root-hints",
          () => this.#liveProjectRootHintFolders(topology, admission.folder),
        );
      } catch (error) {
        if (!(error instanceof AdmissionTimeout)) throw error;
        this.#logger.warn(`[client] workspace discovery failed for ${key}: ${errorMessage(error)}`);
        this.#supportReport?.recordWorkspaceStartupFailure(key, "activation-preflight", admission.evidence, error);
        if (!previousSessions.has(key) && reason !== "discovery-retry" && !this.#workspaceRecoveries.has(key)) {
          this.#discoveryRetries.add(key);
          this.#scheduleDiscoveryRetry();
        }
        this.#pendingAdmissionKeys.delete(key);
        continue;
      }
      if (projectRootHintFoldersResult.status === "invalidated") {
        rollbackCreatedSessions();
        return;
      }
      const projectRootHintFolders = projectRootHintFoldersResult.value;
      if (
        scope?.rejectedSession?.workspaceKey === key
        && scope.rejectedSession.client === nextSessions.get(key)?.client
        && admission.mode === AureliaActivationMode.Auto
        && sameUris(
          scope.rejectedSession.nativeProjectConfigurationUris,
          admission.nativeProjectConfigurationUris,
        )
        && sameWorkspaceFolders(
          scope.rejectedSession.projectRootHintFolders,
          projectRootHintFolders,
        )
      ) {
        const rejected = nextSessions.get(key);
        if (rejected != null) retireActiveSession(rejected);
        continue;
      }
      // An outer root wins disjoint ownership. Withdraw any currently active
      // descendants before the outer candidate starts; if semantic confirmation
      // rejects it, the ordered pass can admit those descendants again.
      for (const owned of [...nextSessions.values()]) {
        if (
          owned.workspace.key !== key
          && workspaceFolderContainsUri(admission.folder, owned.folder.uri)
        ) {
          retireActiveSession(owned);
        }
      }

      let session = nextSessions.get(key);
      let createdSession = false;
      const workspaceRecovery = this.#workspaceRecoveries.get(key);
      if (session == null && workspaceRecovery != null && workspaceRecovery.session == null) {
        if (workspaceRecovery.phase !== "attempting") {
          accepted.push(admission);
          continue;
        }
      }
      const unavailableSession = session?.availability === "unavailable" ? session : null;
      if (session?.availability === "restarting") {
        accepted.push(admission);
        continue;
      }
      if (unavailableSession != null) {
        if (workspaceRecovery?.phase !== "attempting") {
          accepted.push(admission);
          continue;
        }
        session = undefined;
      }
      if (
        session != null
        && (
          !sameWorkspaceFolders(session.excludedFolders, excludedFolders)
          || !sameWorkspaceFolders(session.projectRootHintFolders, projectRootHintFolders)
        )
      ) {
        retireActiveSession(session);
        session = undefined;
      }
      if (session == null) {
        let recoveryStartFailed = false;
        const status = this.#templateActivity.starting(admission.folder, excludedFolders);
        try {
          session = await this.#createStartedSession(
            admission,
            excludedFolders,
            projectRootHintFolders,
            intent,
            reason,
          ) ?? undefined;
        } catch (error) {
          if (error instanceof AureliaLanguageClientStartError) {
            if (this.#isCurrentLifecycle(intent)) {
              this.#supportReport?.recordWorkspaceStartupFailure(key, error.stage, admission.evidence, error.cause);
            }
            recoveryStartFailed = true;
            const failedSession = {
              ...error.unavailableSession,
              incarnation: (unavailableSession?.incarnation ?? 0) + 1,
            };
            accepted.push(admission);
            this.#recordWorkspaceFailure(failedSession);
            nextSessions.set(key, this.#publishUnavailableSession(failedSession, false));
          } else {
            if (this.#isCurrentLifecycle(intent)) {
              const stage = error instanceof ServerModuleUnavailableError ? "resolve-server-module" : "prepare-client";
              this.#supportReport?.recordWorkspaceStartupFailure(key, stage, admission.evidence, error);
            }
            recoveryStartFailed = true;
            accepted.push(admission);
            const recovery = this.#recordClientFreeWorkspaceFailure(
              admission.folder,
              excludedFolders,
            );
            this.#scheduleWorkspaceRecovery(recovery);
            const currentUnavailable = nextSessions.get(key);
            if (currentUnavailable?.availability === "unavailable") {
              this.#publishSessions(new Map(nextSessions).set(key, { ...currentUnavailable }));
            }
          }
          this.#logger.warn(`[client] failed to start ${key}: ${errorMessage(error)}`);
        } finally {
          status.dispose();
        }
        if (session != null) {
          createdSession = true;
          createdSessions.push(session);
        }
        if (!this.#isCurrentLifecycle(intent)) {
          rollbackCreatedSessions();
          return;
        }
        if (session == null) {
          this.#pendingAdmissionKeys.delete(key);
          if (
            !recoveryStartFailed
            && (
              unavailableSession != null
              || (workspaceRecovery != null && workspaceRecovery.session == null)
            )
          ) {
            nextSessions.delete(key);
            this.#clearWorkspaceRecovery(key);
            this.#publishSessions(new Map(nextSessions));
          }
          continue;
        }
        if (unavailableSession != null) {
          session = {
            ...session,
            incarnation: unavailableSession.incarnation + 1,
          };
        }
      } else if (reconfirmExisting && admission.mode === AureliaActivationMode.Auto) {
        // A live hover can borrow the remaining first status window, not
        // restart it or inherit the longer deadline used by a busy server.
        const check = { intent, until: performance.now() + WORKSPACE_STATUS_TIMEOUT_MS, confirmed: false };
        this.#admissions.set(session.client, check);
        const statusResult = await this.#readWorkspaceStatus(
          intent, key, reason, session.client, admission.nativeProjectConfigurationUris,
        );
        if (statusResult.status === "invalidated" || !this.#isCurrentLifecycle(intent)) {
          rollbackCreatedSessions();
          return;
        }
        if (statusResult.status === "timed-out") {
          this.#recordWorkspaceFailure(session);
          nextSessions.set(key, this.#publishUnavailableSession({ ...session, status: null }, true));
          accepted.push(admission);
          continue;
        }
        const status = statusResult.value;
        if (
          status != null
          && !workspaceStatusConfirmsSessionRetention(
            this.#vscode,
            status,
            admission.nativeProjectConfigurationUris,
          )
        ) {
          retireActiveSession(session);
          this.#pendingAdmissionKeys.delete(key);
          continue;
        }
        check.confirmed = status != null;
        if (status != null && status !== session.status) {
          session = { ...session, status };
        }
      }
      if (
        session.activationMode !== admission.mode
        || session.activationEvidence !== admission.evidence
        || !sameUris(session.nativeProjectConfigurationUris, admission.nativeProjectConfigurationUris)
      ) {
        session = {
          ...session,
          activationMode: admission.mode,
          activationEvidence: admission.evidence,
          nativeProjectConfigurationUris: admission.nativeProjectConfigurationUris,
        };
      }
      nextSessions.set(key, session);
      this.#publishSessions(new Map(nextSessions));
      this.#pendingAdmissionKeys.delete(key);
      if (createdSession) {
        this.#markWorkspaceRunning(session);
        this.#supportReport?.recordWorkspaceStarted(session.workspace.uri, session.incarnation);
      }
      accepted.push(admission);
    }

    if (!this.#isCurrentLifecycle(intent)) {
      rollbackCreatedSessions();
      return;
    }
    const acceptedKeys = new Set(accepted.map((admission) => workspaceFolderKey(admission.folder)));
    for (const session of [...nextSessions.values()]) {
      if (scope != null && !scope.workspaceKeys.has(session.workspace.key)) continue;
      if (!acceptedKeys.has(session.workspace.key)) {
        retireActiveSession(session);
      }
    }
  }

  async #admissionStep<T>(
    intent: LifecycleIntent,
    key: string,
    reason: AdmissionReason,
    phase: AdmissionPhase,
    operation: () => Promise<T>,
    options: {
      attempt?: number;
      preflight?: ActivationTrace;
      deadline?: (timerFired?: boolean) => { remaining: number; budget: number };
      superseded?: Promise<void>;
      evaluate?: (value: T) => "confirmed" | "rejected";
      retry?: (error: unknown) => boolean;
    } = {},
  ): Promise<LifecycleAwaitResult<T>> {
    if (!this.#isCurrentLifecycle(intent)) return { status: "invalidated" };
    const finish = this.#admission.begin(key, intent.generation, reason, phase, options.attempt, options.preflight);
    const invalidated = (): LifecycleAwaitResult<T> => {
      finish(this.#acceptingLifecycleRequests ? "superseded" : "stopped");
      return { status: "invalidated" };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { remaining, budget } = options.deadline?.() ?? {
        remaining: LANGUAGE_SERVER_START_TIMEOUT_MS, budget: LANGUAGE_SERVER_START_TIMEOUT_MS,
      };
      if (remaining <= 0) throw new AdmissionTimeout(phase, budget);
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const extended = options.deadline?.(true);
          if (extended && extended.budget > budget && extended.remaining > 0) {
            timer = setTimeout(() => reject(new AdmissionTimeout(phase, extended.budget)), extended.remaining);
            timer.unref?.();
          } else {
            reject(new AdmissionTimeout(phase, extended?.budget ?? budget));
          }
        }, remaining);
        timer.unref?.();
      });
      const supersession = options.superseded == null
        ? intent.invalidated : Promise.race([intent.invalidated, options.superseded]);
      const result = await Promise.race([
        operation().then((value): LifecycleAwaitResult<T> => ({ status: "completed", value })),
        deadline,
        supersession.then((): LifecycleAwaitResult<T> => ({ status: "invalidated" })),
      ]);
      if (result.status === "invalidated" || !this.#isCurrentLifecycle(intent)) return invalidated();
      finish(options.evaluate?.(result.value) ?? "completed");
      return result;
    } catch (error) {
      if (!this.#isCurrentLifecycle(intent)) return invalidated();
      finish(error instanceof AdmissionTimeout ? "timed-out" : options.retry?.(error) ? "retry" : "failed");
      throw error;
    } finally {
      if (timer != null) clearTimeout(timer);
    }
  }

  async #readWorkspaceStatus(
    intent: LifecycleIntent,
    key: string,
    reason: AdmissionReason,
    client: LanguageClient,
    nativeProjectConfigurationUris: readonly Uri[],
    startupEvidence?: WorkspaceActivationEvidenceKind,
    superseded?: Promise<void>,
  ): Promise<LifecycleAwaitResult<WorkspaceStatusResponse | null> | { status: "timed-out"; error: AdmissionTimeout }> {
    const requests: AureliaRequestClient = client;
    const started = Date.now();
    const control = this.#clientRestartControls.get(client);
    const workAtStart = control?.semanticWork;
    let budget = WORKSPACE_STATUS_TIMEOUT_MS;
    const deadline = (timerFired = false) => {
      const elapsed = Date.now() - started;
      if ((timerFired || elapsed >= budget) && budget === WORKSPACE_STATUS_TIMEOUT_MS
        && control != null && !control.retiring && control.semanticWork !== workAtStart) {
        // A compiler phase can run synchronously for longer than the silence
        // threshold. The same request still has to prove this workspace.
        budget = BUSY_WORKSPACE_STATUS_TIMEOUT_MS;
        this.#logger.info(`[client] workspace status still pending for ${key}; observed semantic work, waiting up to ${budget}ms total`);
      }
      return { remaining: budget - Math.max(0, elapsed), budget };
    };
    const params = {
      projectAnalysisScope: "first-aurelia" as const,
      nativeProjectConfigurationUris: nativeProjectConfigurationUris.map(uri => uri.toString()),
    };
    let discoveryRetried = false;
    let delay = false;
    for (let attempt = 1; ; attempt++) {
      const cancellation = new this.#vscode.CancellationTokenSource();
      let pause: ReturnType<typeof setTimeout> | undefined;
      const retry = (error: unknown) => attempt <= WORKSPACE_STATUS_STALE_RETRY_LIMIT
        && (hasErrorCode(error, LSPErrorCodes.ContentModified)
          || (!discoveryRetried && hasErrorCode(error, LSPErrorCodes.RequestFailed)));
      try {
        const result = await this.#admissionStep(intent, key, reason, "workspace-status", async () => {
          if (delay) {
            await new Promise<void>(resolve => { pause = setTimeout(resolve, WORKSPACE_DISCOVERY_RETRY_DELAY_MS); });
            if (cancellation.token.isCancellationRequested) return null;
          }
          return requests.sendRequest(AureliaProtocolRequest.WorkspaceStatus, params, cancellation.token);
        }, {
          attempt,
          deadline,
          superseded,
          evaluate: value => workspaceStatusConfirmsSessionRetention(this.#vscode, value, nativeProjectConfigurationUris)
            ? "confirmed" : "rejected",
          retry,
        });
        if (result.status === "invalidated") cancellation.cancel();
        return result;
      } catch (error) {
        const stale = hasErrorCode(error, LSPErrorCodes.ContentModified);
        if (startupEvidence != null && (!stale || !retry(error))) {
          this.#supportReport?.recordWorkspaceStartupFailure(key, "workspace-status", startupEvidence, error);
        }
        if (error instanceof AdmissionTimeout) {
          cancellation.cancel();
          this.#logger.warn(`[client] workspace status timed out for ${key}; retiring server after ${budget}ms`);
          return { status: "timed-out", error };
        }
        if (retry(error)) {
          // A moving tsconfig can surface as RequestFailed during discovery.
          // It is not proof of staleness. Keep the error visible and allow
          // just one delayed new read; never relax semantic confirmation.
          delay = !stale;
          if (delay) {
            discoveryRetried = true;
            this.#logger.warn(`[client] workspace status request failed for ${key}; retrying once: ${errorMessage(error)}`);
          } else {
            this.#logger.log(`[client] workspace status changed during read for ${key}; retrying (${attempt + 1}/${WORKSPACE_STATUS_STALE_RETRY_LIMIT + 1})`);
          }
          continue;
        }
        // A superseded semantic answer cannot authorize dispatch of an old
        // topology fingerprint. Ordinary transport errors remain distinct.
        if (stale) throw error;
        // The SDK's state observer cannot recover a connection that closed
        // before publication. Transfer it to the bounded startup circuit.
        if (startupEvidence != null && (hasErrorCode(error, ErrorCodes.PendingResponseRejected)
          || hasErrorCode(error, ErrorCodes.ConnectionInactive))) throw error;
        this.#logger.warn(`[client] workspace status unavailable for ${key}: ${errorMessage(error)}`);
        return { status: "completed", value: null };
      } finally {
        if (pause != null) clearTimeout(pause);
        cancellation.dispose();
      }
    }
  }

  async #createStartedSession(
    admission: WorkspaceActivationAdmission,
    excludedFolders: readonly WorkspaceFolder[],
    projectRootHintFolders: readonly WorkspaceFolder[],
    intent: LifecycleIntent,
    reason: AdmissionReason,
  ): Promise<AureliaLanguageClientSession | null> {
    const context = this.#context;
    if (context == null) {
      throw new Error("Cannot create an Aurelia workspace session before extension activation.");
    }
    if (this.#serverModule == null) {
      const pending = resolveServerModule(context, this.#logger, this.#vscode);
      this.#serverModule = pending;
      void pending.catch(() => {
        if (this.#serverModule === pending) this.#serverModule = null;
      });
    }
    const key = workspaceFolderKey(admission.folder);
    const resolving = this.#serverModule;
    const serverModuleResult = await this.#admissionStep(
      intent, key, reason, "resolve-server-module", () => resolving,
    ).catch(error => {
      if (this.#serverModule === resolving) this.#serverModule = null;
      throw error;
    });
    if (serverModuleResult.status === "invalidated") return null;
    const serverModule = serverModuleResult.value;
    const fileEvents = this.#createSessionWatchers(admission.folder);
    let client: LanguageClient | undefined;
    let start: Promise<void> | undefined;
    let startCompleted = false;
    const nativeOwnership = new NativeTypeScriptProblemOwnership(uri => this.#vscode.languages.getDiagnostics(uri));
    const restartControl = createClientRestartControl(() =>
      this.#workspaceMayUseAutomaticRestart(key));
    const published = initialWorkspaceConfirmation(restartControl);
    const admissionReady = admission.mode === AureliaActivationMode.Auto ? published : undefined;
    const isRetiring = () => restartControl.retiring;
    const middlewareClient = {
      watches: restartControl.watches,
      templateActivity: this.#templateActivity,
      startingProvider: (document: TextDocument) => {
        if (!restartControl.settleInitialPulls || !this.#isCurrentLifecycle(intent)
          || !workspaceFolderContainsUri(admission.folder, document.uri)
          || excludedFolders.some(folder => workspaceFolderContainsUri(folder, document.uri))
          || this.#isDisabledUri(document.uri)) return;
        return published;
      },
      editorInterest: (document: TextDocument) => {
        if (!this.#acceptingLifecycleRequests || this.#vscode.window.activeTextEditor?.document !== document) return;
        return (this.#editorInterest ??= new this.#vscode.CancellationTokenSource()).token;
      },
      get initialConfirmation() {
        return restartControl.settleInitialPulls ? admissionReady : undefined;
      },
      get client() {
        return client;
      },
      currentIncarnation: (candidate: LanguageClient, uri?: string): number | null => {
        const session = uri == null
          ? this.sessions.find((entry) => entry.client === candidate)
          : this.sessionForUri(uri);
        return session?.client === candidate ? session.incarnation : null;
      },
    };
    const clientOptions: LanguageClientOptions = {
      workspaceFolder: admission.folder,
      // LSP document filters and VS Code filesystem watchers have no subtractive
      // subtree form. Keep their registration coarse, then send the immutable
      // boundary to the server, which rejects excluded events and requests before
      // semantic-runtime work. Client-side commands use sessionForUri as the same gate.
      documentSelector: workspaceDocumentSelector(admission.folder),
      initializationOptions: {
        excludedWorkspaceRootUris: excludedFolders.map((folder) => folder.uri.toString()),
        projectRootHintUris: projectRootHintFolders.map((folder) => folder.uri.toString()),
        projectConfigurationParserDiagnostics: "client",
        typeScriptProgramDiagnostics: "client",
        // A LanguageClient registration disappears when its Worker exits, even mid-F2.
        // Keep the native handle on the extension's lifetime and issue the RPCs via our facade.
        clientRegistersRename: true,
        watchImpact: AURELIA_WATCH_IMPACT_SCHEMA,
        hoverPolicy: AURELIA_HOVER_POLICY_SCHEMA,
      } satisfies AureliaInitializeOptions,
      synchronize: { fileEvents },
      // The server requests one standard pull refresh after its semantic source
      // generation settles. An additional client pull on every didChange races
      // that refresh, cancels the expensive first request, and repeats the same
      // analysis. VS Code still owns open/focus priority, cancellation, and the
      // diagnostic collection itself.
      diagnosticPullOptions: { onChange: false, onFocus: true },
      errorHandler: restartControl.handler,
      middleware: createMiddleware(
        this.#vscode, this.#logger, middlewareClient, nativeOwnership, this.#supportReport,
        this.#supportReport?.diagnosticRequestMiddleware(
          admission.folder.uri.toString(),
          () => client == null ? null : middlewareClient.currentIncarnation(client),
          this.#logger,
          isRetiring,
        ),
      ),
    };
    if (admissionReady && clientOptions.middleware) {
      deferInitialDiagnostics(clientOptions.middleware, restartControl, admissionReady);
    }
    if (clientOptions.middleware && this.#supportReport?.requestTimings) {
      clientOptions.middleware = this.#supportReport.requestTimings.wrap(admission.folder.uri.toString(), clientOptions.middleware);
    }
    const workspace: AureliaWorkspaceIdentity = {
      key,
      name: admission.folder.name,
      uri: admission.folder.uri.toString(),
    };
    try {
      const clientResult = await this.#admissionStep(
        intent, key, reason, "prepare-client",
        () => Promise.resolve(this.#createClient(
          `aurelia-ls:${key}`,
          `Aurelia Language Server (${admission.folder.name})`,
          serverModule,
          clientOptions,
          {
            isRetiring,
            recordRetiringWorkerExit() {
              if (restartControl.retiring) restartControl.retiringWorkerExited = true;
            },
            recordSemanticWork() { restartControl.semanticWork++; },
          },
        )),
      );
      if (clientResult.status === "invalidated") {
        disposeWatchers(fileEvents, this.#logger, workspace.uri);
        return null;
      }
      client = clientResult.value;
      if (reason === "initial") this.#initialHover?.attach(client, key);
      if (this.#nativeHtmlLibrary) {
        client.onRequest(AureliaProtocolRequest.NativeHtmlScriptLibrary, this.#nativeHtmlLibrary);
      }
      this.#nativeProblemOwnership.set(client, nativeOwnership);
      restartControl.delegate = typeof client.createDefaultErrorHandler === "function"
        ? client.createDefaultErrorHandler()
        : fallbackClientErrorHandler();
      this.#clientRestartControls.set(client, restartControl);
      if (typeof client.onNotification === "function") restartControl.watches.attach(client);
      const starting = client;
      const startResult = await this.#admissionStep(
        intent, key, reason, "initialize-client",
        () => start = starting.start(),
      );
      if (startResult.status === "invalidated") {
        if (start != null) this.#retireAfterStart(client, start, fileEvents, workspace.uri);
        else disposeWatchers(fileEvents, this.#logger, workspace.uri);
        return null;
      }
      startCompleted = true;
      this.#observeClientState(client);
      let status: WorkspaceStatusResponse | null = null;
      if (admission.mode === AureliaActivationMode.Auto) {
        const statusResult = await this.#readWorkspaceStatus(
          intent, key, reason, client, admission.nativeProjectConfigurationUris, admission.evidence,
        );
        if (statusResult.status === "invalidated") {
          disposeWatchers(fileEvents, this.#logger, workspace.uri);
          void this.#retireClient(client, workspace.uri);
          return null;
        }
        if (statusResult.status === "timed-out") throw statusResult.error;
        status = statusResult.value;
      }
      if (
        admission.mode === AureliaActivationMode.Auto
        && !workspaceStatusConfirmsSessionRetention(
          this.#vscode,
          status,
          admission.nativeProjectConfigurationUris,
        )
      ) {
        this.#logger.log(`[client] semantic project shape did not confirm candidate workspace ${workspace.uri}`);
        disposeWatchers(fileEvents, this.#logger, workspace.uri);
        void this.#retireClient(client, workspace.uri);
        return null;
      }
      this.#logger.log(
        `[client] started ${workspace.uri} from ${admission.evidence}`,
      );
      const session: AureliaLanguageClientSession = {
        workspace,
        folder: admission.folder,
        client,
        activationMode: admission.mode,
        activationEvidence: admission.evidence,
        nativeProjectConfigurationUris: admission.nativeProjectConfigurationUris,
        status,
        excludedFolders,
        projectRootHintFolders,
        fileEvents,
        incarnation: 1,
        availability: "active",
      };
      return session;
    } catch (error) {
      const unavailableSession: AureliaLanguageClientSession | null = client == null
        ? null
        : {
            workspace,
            folder: admission.folder,
            client,
            activationMode: admission.mode,
            activationEvidence: admission.evidence,
            nativeProjectConfigurationUris: admission.nativeProjectConfigurationUris,
            status: null,
            excludedFolders,
            projectRootHintFolders,
            fileEvents: [],
            incarnation: 1,
            availability: "unavailable",
          };
      if (client != null) {
        if (start != null && !startCompleted) {
          this.#retireAfterStart(client, start, fileEvents, workspace.uri, 0);
        } else {
          void this.#retireClient(client, workspace.uri);
        }
      }
      disposeWatchers(fileEvents, this.#logger, workspace.uri);
      if (unavailableSession != null) {
        throw new AureliaLanguageClientStartError(unavailableSession, startCompleted ? "workspace-status" : "initialize-client", error);
      }
      throw error;
    }
  }

  async #liveProjectRootHintFolders(
    topology: ReturnType<typeof readWorkspaceActivationTopology>,
    owner: WorkspaceFolder,
  ): Promise<readonly WorkspaceFolder[]> {
    const candidates = topology.projectRootHintFoldersFor(owner);
    const existence = await Promise.all(candidates.map(async (folder) => ({
      folder,
      exists: await uriIsDirectory(this.#vscode, folder.uri),
    })));
    return existence.filter((entry) => entry.exists).map((entry) => entry.folder);
  }

  #createSessionWatchers(folder: WorkspaceFolder): FileSystemWatcher[] {
    return [
      "**/*.{html,css,json,ts,tsx,js,jsx,mts,cts,mjs,cjs}",
    ].map(glob => {
      const watcher = this.#vscode.workspace.createFileSystemWatcher(new this.#vscode.RelativePattern(folder, glob));
      // These listeners share the watcher's lifetime. SDK forwarding
      // starts only after initialization, and can itself be batched.
      const withdraw = () => this.#templateActivity.preview.invalidate();
      watcher.onDidCreate(withdraw);
      watcher.onDidChange(withdraw);
      watcher.onDidDelete(withdraw);
      return watcher;
    });
  }

  #workspaceMayUseAutomaticRestart(workspaceKey: string): boolean {
    const recovery = this.#workspaceRecoveries.get(workspaceKey);
    if (recovery == null) return true;
    const withinFailureWindow = Date.now() - recovery.lastFailureAt <= LANGUAGE_CLIENT_FAILURE_WINDOW_MS;
    const nextFailureCount = withinFailureWindow
      ? recovery.consecutiveFailureCount + 1
      : 1;
    return nextFailureCount < 2;
  }

  #recordWorkspaceFailure(session: AureliaLanguageClientSession): WorkspaceRecoveryState {
    const now = Date.now();
    const existing = this.#workspaceRecoveries.get(session.workspace.key);
    if (existing?.timer != null) clearTimeout(existing.timer);
    // Time spent awaiting a failed automatic recovery is not healthy uptime.
    // A slow initialize + status pair can itself consume the whole window.
    const consecutiveFailureCount = existing != null
      && (existing.phase === "attempting" || now - existing.lastFailureAt <= LANGUAGE_CLIENT_FAILURE_WINDOW_MS)
        ? existing.consecutiveFailureCount + 1
        : 1;
    const recovery: WorkspaceRecoveryState = {
      session,
      folder: session.folder,
      excludedFolders: session.excludedFolders,
      consecutiveFailureCount,
      lastFailureAt: now,
      phase: "restarting",
      retryNotBefore: 0,
      timer: null,
    };
    this.#workspaceRecoveries.set(session.workspace.key, recovery);
    return recovery;
  }

  #recordClientFreeWorkspaceFailure(
    folder: WorkspaceFolder,
    excludedFolders: readonly WorkspaceFolder[],
  ): WorkspaceRecoveryState {
    const workspaceKey = workspaceFolderKey(folder);
    const now = Date.now();
    const existing = this.#workspaceRecoveries.get(workspaceKey);
    if (existing?.timer != null) clearTimeout(existing.timer);
    const consecutiveFailureCount = existing != null
      && (existing.phase === "attempting" || now - existing.lastFailureAt <= LANGUAGE_CLIENT_FAILURE_WINDOW_MS)
        ? existing.consecutiveFailureCount + 1
        : 1;
    const recovery: WorkspaceRecoveryState = {
      session: existing?.session ?? null,
      folder,
      excludedFolders,
      consecutiveFailureCount,
      lastFailureAt: now,
      phase: "restarting",
      retryNotBefore: 0,
      timer: null,
    };
    this.#workspaceRecoveries.set(workspaceKey, recovery);
    return recovery;
  }

  #markWorkspaceRunning(session: AureliaLanguageClientSession): void {
    const recovery = this.#workspaceRecoveries.get(session.workspace.key);
    if (recovery == null) return;
    if (recovery.timer != null) clearTimeout(recovery.timer);
    recovery.session = session;
    recovery.phase = "stabilizing";
    recovery.retryNotBefore = 0;
    const timer = setTimeout(() => {
      if (
        this.#workspaceRecoveries.get(session.workspace.key) !== recovery
        || this.#sessions.get(session.workspace.key)?.client !== session.client
        || this.#sessions.get(session.workspace.key)?.availability !== "active"
      ) {
        return;
      }
      recovery.timer = null;
      this.#workspaceRecoveries.delete(session.workspace.key);
      const restartControl = this.#clientRestartControls.get(session.client);
      if (restartControl != null) restartControl.automaticRestartUsed = false;
    }, LANGUAGE_CLIENT_STABILITY_RESET_MS);
    timer.unref?.();
    recovery.timer = timer;
  }

  #publishUnavailableSession(
    failedSession: AureliaLanguageClientSession,
    retireClient: boolean,
  ): AureliaLanguageClientSession {
    const recovery = this.#workspaceRecoveries.get(failedSession.workspace.key)
      ?? this.#recordWorkspaceFailure(failedSession);
    const unavailable: AureliaLanguageClientSession = {
      ...failedSession,
      availability: "unavailable",
    };
    recovery.session = unavailable;
    const next = new Map(this.#sessions);
    next.set(unavailable.workspace.key, unavailable);
    this.#scheduleWorkspaceRecovery(recovery);
    this.#publishSessions(next);
    if (retireClient) {
      void this.#retireSession(failedSession);
    }
    return unavailable;
  }

  #scheduleWorkspaceRecovery(recovery: WorkspaceRecoveryState, minimumDelay = 0): void {
    const workspaceKey = workspaceFolderKey(recovery.folder);
    const workspaceUri = recovery.folder.uri.toString();
    if (recovery.consecutiveFailureCount >= LANGUAGE_CLIENT_CIRCUIT_FAILURE_COUNT) {
      recovery.phase = "circuit-open";
      recovery.retryNotBefore = recovery.consecutiveFailureCount === LANGUAGE_CLIENT_CIRCUIT_FAILURE_COUNT
        ? Date.now()
        : Date.now() + LANGUAGE_CLIENT_CIRCUIT_RETRY_THROTTLE_MS;
      this.#logger.error(
        `[client] server unavailable for ${workspaceUri} after `
        + `${recovery.consecutiveFailureCount} rapid failures; edit or reopen an Aurelia source to retry`,
      );
      return;
    }

    const delay = Math.max(minimumDelay, recovery.consecutiveFailureCount === 1
      ? 0
      : LANGUAGE_CLIENT_REPLACEMENT_BACKOFF_MS);
    if (delay === 0) {
      this.#logger.info(`[client] replacing unavailable server for ${workspaceUri}`);
    } else {
      this.#logger.warn(
        `[client] server unavailable for ${workspaceUri}; retrying in ${delay}ms`,
      );
    }
    recovery.phase = "backoff";
    recovery.retryNotBefore = Date.now() + delay;
    const timer = setTimeout(() => {
      if (this.#workspaceRecoveries.get(workspaceKey) !== recovery) return;
      recovery.timer = null;
      this.#armWorkspaceRecovery(workspaceKey, "bounded automatic recovery");
    }, delay);
    timer.unref?.();
    recovery.timer = timer;
  }

  #armWorkspaceRecovery(workspaceKey: string, reason: string): void {
    if (!this.#acceptingLifecycleRequests) return;
    const recovery = this.#workspaceRecoveries.get(workspaceKey);
    const session = this.#sessions.get(workspaceKey);
    const publishedUnavailable = session?.availability === "unavailable";
    if (
      recovery == null
      || (!publishedUnavailable && recovery.session != null)
      || recovery.phase === "attempting"
      || Date.now() < recovery.retryNotBefore
    ) {
      return;
    }
    if (recovery.timer != null) clearTimeout(recovery.timer);
    recovery.timer = null;
    const fallbackPhase = recovery.phase === "circuit-open" ? "circuit-open" : "backoff";
    const fallbackDelay = fallbackPhase === "circuit-open"
      ? LANGUAGE_CLIENT_CIRCUIT_RETRY_THROTTLE_MS
      : LANGUAGE_CLIENT_REPLACEMENT_BACKOFF_MS;
    recovery.phase = "attempting";
    recovery.retryNotBefore = 0;
    if (publishedUnavailable) {
      recovery.session = session;
      const next = new Map(this.#sessions);
      next.set(workspaceKey, { ...session });
      this.#publishSessions(next);
    }
    this.#logger.info(`[client] retrying unavailable server for ${recovery.folder.uri.toString()} (${reason})`);
    void this.#runWorkspaceRecoveryAttempt(
      workspaceKey,
      recovery,
      fallbackPhase,
      fallbackDelay,
    );
  }

  async #runWorkspaceRecoveryAttempt(
    workspaceKey: string,
    recovery: WorkspaceRecoveryState,
    fallbackPhase: "backoff" | "circuit-open",
    fallbackDelay: number,
  ): Promise<void> {
    // Recovery is subordinate to the current lifecycle and owns only this workspace. It neither invalidates an
    // unrelated in-flight reconcile nor spends status reads or withdrawal decisions on disjoint roots.
    const intent = this.#lifecycleIntent;
    try {
      await this.#enqueueTransition(async () => {
        if (!this.#isCurrentLifecycle(intent)) return;
        await this.#reconcileSessions(true, intent, {
          workspaceKeys: new Set([workspaceKey]),
        }, "recovery");
      });
    } catch (error) {
      this.#logger.warn(
        `[client] unavailable workspace recovery failed for ${recovery.folder.uri.toString()}: ${errorMessage(error)}`,
      );
    } finally {
      this.#settleWorkspaceRecoveryAttempt(
        workspaceKey,
        recovery,
        fallbackPhase,
        fallbackDelay,
        !this.#isCurrentLifecycle(intent),
      );
    }
  }

  #settleWorkspaceRecoveryAttempt(
    workspaceKey: string,
    recovery: WorkspaceRecoveryState,
    fallbackPhase: "backoff" | "circuit-open",
    fallbackDelay: number,
    superseded: boolean,
  ): void {
    if (
      this.#workspaceRecoveries.get(workspaceKey) !== recovery
      || recovery.phase !== "attempting"
    ) {
      return;
    }
    const owned = this.#sessions.get(workspaceKey);
    if (owned?.availability === "active") {
      this.#markWorkspaceRunning(owned);
      return;
    }
    if (superseded && fallbackPhase === "backoff") {
      // Another workspace's watcher can preempt this proof. Restore the
      // unspent automatic attempt, not a dormant backoff with no timer.
      this.#scheduleWorkspaceRecovery(recovery, fallbackDelay);
    } else {
      recovery.phase = fallbackPhase;
      recovery.retryNotBefore = Date.now() + fallbackDelay;
    }
    if (owned?.availability === "unavailable") {
      const next = new Map(this.#sessions);
      next.set(workspaceKey, { ...owned });
      this.#publishSessions(next);
    }
    this.#logger.warn(
      `[client] unavailable workspace recovery for ${recovery.folder.uri.toString()} did not consume its attempt`,
    );
  }

  #clearWorkspaceRecovery(workspaceKey: string): void {
    const recovery = this.#workspaceRecoveries.get(workspaceKey);
    if (recovery?.timer != null) clearTimeout(recovery.timer);
    this.#workspaceRecoveries.delete(workspaceKey);
  }

  #requestReconcile(options: ReconcileOptions): void {
    void this.reconcile(options).catch((error) => {
      this.#logger.warn(`[client] workspace reconciliation failed: ${errorMessage(error)}`);
    });
  }

  #retireAfterStart(
    client: LanguageClient,
    start: Promise<void>,
    fileEvents: readonly FileSystemWatcher[],
    workspaceUri: string,
    forceAfterMilliseconds = LANGUAGE_SERVER_START_TIMEOUT_MS,
  ): void {
    this.#markClientRetiring(client);
    disposeWatchers(fileEvents, this.#logger, workspaceUri);
    // vscode-languageclient cannot stop while initialization is in flight.
    // Attach retirement to that owned start instead of blocking extension
    // shutdown on a third-party promise that may never settle.
    const forceTimer = setTimeout(() => {
      const terminate = (client as ForceTerminableLanguageClient)[AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE];
      if (terminate == null) return;
      this.#logger.warn(`[client] force-terminating an unresponsive starting server for ${workspaceUri}`);
      void terminate().catch((error: unknown) => {
        this.#logger.warn(`[client] failed to force-terminate ${workspaceUri}: ${errorMessage(error)}`);
      });
    }, forceAfterMilliseconds);
    forceTimer.unref?.();
    void start
      .then(
        () => this.#retireClient(client, workspaceUri),
        () => undefined,
      )
      .finally(() => {
        clearTimeout(forceTimer);
        disposeWatchers(fileEvents, this.#logger, workspaceUri);
      });
  }

  #retireSession(session: AureliaLanguageClientSession): Promise<void> {
    // Shutdown can finish retiring an early publication before the
    // interrupted opening pass reaches its rollback.
    if (this.#clientRestartControls.get(session.client)?.retiring) {
      return this.#retirements.get(session.client) ?? Promise.resolve();
    }
    this.#latestTopologyByClient.delete(session.client);
    this.#disposeClientStateObservation(session.client);
    disposeWatchers(session.fileEvents, this.#logger, session.workspace.uri);
    return this.#retireClient(session.client, session.workspace.uri);
  }

  #observeClientState(client: LanguageClient): void {
    if (this.#clientStateSubscriptions.has(client)) return;
    const subscription = client.onDidChangeState((event) => {
      this.#handleClientStateChange(client, event);
    });
    this.#clientStateSubscriptions.set(client, subscription);
  }

  #handleClientStateChange(client: LanguageClient, event: StateChangeEvent): void {
    if (
      event.newState === LANGUAGE_CLIENT_STATE_STOPPED
      || event.newState === LANGUAGE_CLIENT_STATE_START_FAILED
    ) {
      this.#clientRestartControls.get(client)?.watches.reset();
      this.#clearStartingClientRecovery(client);
      const session = this.#sessionForClient(client);
      if (session == null) return;
      // Session publication is an independent lifecycle writer. Invalidate any
      // reconcile snapshot captured before this server-process transition so it
      // cannot republish the stopped incarnation after an awaited status read.
      this.#advanceLifecycleIntent();
      this.#latestTopologyByClient.delete(client);
      let restartingSession = session;
      if (session.availability === "active") {
        const next = new Map(this.#sessions);
        restartingSession = {
          ...session,
          incarnation: session.incarnation + 1,
          availability: "restarting",
        };
        next.set(session.workspace.key, restartingSession);
        this.#logger.warn(`[client] server connection stopped for ${session.workspace.uri}; semantic state is re-proving`);
        this.#publishSessions(next);
      }
      if (!this.#recordedClientFailures.has(client)) {
        this.#recordedClientFailures.add(client);
        this.#recordWorkspaceFailure(restartingSession);
      }
      this.#scheduleStoppedClientRecovery(client);
      return;
    }
    if (event.newState === LANGUAGE_CLIENT_STATE_STARTING) {
      this.#clearStoppedClientRecovery(client);
      this.#scheduleStartingClientRecovery(client);
      return;
    }
    if (event.newState !== LANGUAGE_CLIENT_STATE_RUNNING) return;
    this.#recordedClientFailures.delete(client);
    this.#clearStoppedClientRecovery(client);
    this.#clearStartingClientRecovery(client);
    const session = this.#sessionForClient(client);
    if (session?.availability !== "restarting") return;
    this.#advanceLifecycleIntent();
    const next = new Map(this.#sessions);
    const activeSession: AureliaLanguageClientSession = { ...session, availability: "active" };
    next.set(session.workspace.key, activeSession);
    this.#logger.log(`[client] server connection restarted for ${session.workspace.uri}; semantic incarnation ${session.incarnation} is active`);
    this.#publishSessions(next);
    this.#markWorkspaceRunning(activeSession);
    // The replacement Worker starts from current host inputs, but its original
    // initialization boundary may have become obsolete during downtime.
    this.#requestReconcile({ reconfirmExisting: true });
  }

  #scheduleStoppedClientRecovery(client: LanguageClient): void {
    this.#clearStoppedClientRecovery(client);
    const timer = setTimeout(() => {
      if (this.#stoppedClientRecoveryTimers.get(client) !== timer) return;
      this.#stoppedClientRecoveryTimers.delete(client);
      const session = this.#sessionForClient(client);
      if (
        session?.availability !== "restarting"
        || client.state === LANGUAGE_CLIENT_STATE_STARTING
        || client.state === LANGUAGE_CLIENT_STATE_RUNNING
      ) {
        return;
      }
      this.#publishUnavailableSession(session, true);
      if (this.#pendingGlobalReconciliation) this.#requestReconcile({ reconfirmExisting: true });
    }, LANGUAGE_CLIENT_RESTART_GRACE_MS);
    this.#stoppedClientRecoveryTimers.set(client, timer);
  }

  #clearStoppedClientRecovery(client: LanguageClient): void {
    const timer = this.#stoppedClientRecoveryTimers.get(client);
    if (timer == null) return;
    clearTimeout(timer);
    this.#stoppedClientRecoveryTimers.delete(client);
  }

  #scheduleStartingClientRecovery(client: LanguageClient): void {
    this.#clearStartingClientRecovery(client);
    const timer = setTimeout(() => {
      if (this.#startingClientRecoveryTimers.get(client) !== timer) return;
      this.#startingClientRecoveryTimers.delete(client);
      const session = this.#sessionForClient(client);
      if (
        session?.availability !== "restarting"
        || client.state !== LANGUAGE_CLIENT_STATE_STARTING
      ) {
        return;
      }
      this.#publishUnavailableSession(session, true);
      if (this.#pendingGlobalReconciliation) this.#requestReconcile({ reconfirmExisting: true });
    }, LANGUAGE_SERVER_START_TIMEOUT_MS);
    timer.unref?.();
    this.#startingClientRecoveryTimers.set(client, timer);
  }

  #clearStartingClientRecovery(client: LanguageClient): void {
    const timer = this.#startingClientRecoveryTimers.get(client);
    if (timer == null) return;
    clearTimeout(timer);
    this.#startingClientRecoveryTimers.delete(client);
  }

  #disposeClientStateObservation(client: LanguageClient): void {
    this.#clearStoppedClientRecovery(client);
    this.#clearStartingClientRecovery(client);
    const subscription = this.#clientStateSubscriptions.get(client);
    this.#clientStateSubscriptions.delete(client);
    try {
      subscription?.dispose();
    } catch (error) {
      this.#logger.warn(`[client] failed to dispose language-client state observation: ${errorMessage(error)}`);
    }
  }

  #sessionForClient(client: LanguageClient): AureliaLanguageClientSession | undefined {
    return [...this.#sessions.values()].find((session) => session.client === client);
  }

  #retireClient(client: LanguageClient, workspaceUri: string): Promise<void> {
    const existing = this.#retirements.get(client);
    if (existing != null) return existing;
    this.#markClientRetiring(client);
    this.#disposeClientStateObservation(client);
    const terminate = (client as ForceTerminableLanguageClient)[AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE];
    let forceStarting: Promise<unknown> = Promise.resolve();
    if (client.state === LANGUAGE_CLIENT_STATE_STARTING && terminate != null) {
      this.#logger.warn(`[client] force-terminating an unresponsive starting server for ${workspaceUri}`);
      forceStarting = terminate().catch((error: unknown) => {
        this.#logger.warn(`[client] failed to force-terminate starting server ${workspaceUri}: ${errorMessage(error)}`);
      });
    }
    const retirement = forceStarting
      .then(() => stopClient(client, this.#logger, workspaceUri, this.#clientRestartControls.get(client)))
      .finally(() => {
        if (this.#retirements.get(client) === retirement) {
          this.#retirements.delete(client);
        }
      });
    this.#retirements.set(client, retirement);
    return retirement;
  }

  #markClientRetiring(client: LanguageClient): void {
    retireStartupProviders(client);
    const control = this.#clientRestartControls.get(client);
    if (control != null) {
      control.retiring = true;
      control.watches.dispose();
      control.settleInitialPulls?.(false);
    }
  }

  async #drainRetirements(): Promise<void> {
    while (this.#retirements.size > 0) {
      await Promise.all([...this.#retirements.values()]);
    }
  }

  #enqueueTransition(operation: () => Promise<void>): Promise<void> {
    const result = this.#transitionTail.then(operation, operation);
    this.#transitionTail = result.catch(() => {});
    return result;
  }

  #advanceLifecycleIntent(): LifecycleIntent {
    this.#templateActivity.preview.invalidate();
    const previous = this.#lifecycleIntent;
    const next = createLifecycleIntent(previous.generation + 1);
    this.#lifecycleIntent = next;
    previous.invalidate();
    if (previous.generation > 0) this.#releaseInitialHover();
    return next;
  }

  #isCurrentLifecycle(intent: LifecycleIntent): boolean {
    return this.#acceptingLifecycleRequests
      && intent === this.#lifecycleIntent;
  }

  #publishSessions(nextSessions: Map<string, AureliaLanguageClientSession>): void {
    if (sameSessions(this.#sessions, nextSessions)) return;
    this.#sessions = nextSessions;
    const active = this.sessions;
    for (const session of active) {
      this.#clientRestartControls.get(session.client)?.settleInitialPulls?.(true);
    }
    this.#sessionsChanged.fire(active);
  }

  #replaceSessionMetadata(
    session: AureliaLanguageClientSession,
    nativeProjectConfigurationUris: readonly Uri[],
    status: WorkspaceStatusResponse | null,
  ): void {
    if (this.#sessions.get(session.workspace.key)?.client !== session.client) return;
    this.#sessions.set(session.workspace.key, {
      ...session,
      nativeProjectConfigurationUris,
      status: status ?? session.status,
    });
  }

  async #refreshNativeProjectConfigurationCandidates(
    session: AureliaLanguageClientSession,
  ): Promise<readonly Uri[]> {
    const openConfigurations = this.#vscode.workspace.textDocuments
      .map((document) => document.uri)
      .filter((uri) => isWorkspaceNativeProjectConfigurationUri(session.folder, uri));
    const known = [...openConfigurations, ...session.nativeProjectConfigurationUris]
      .filter((uri) => !session.excludedFolders.some((excluded) => workspaceFolderContainsUri(excluded, uri)));
    const openKeys = new Set(openConfigurations
      .map((uri) => documentUriIdentityKey(this.#vscode, uri))
      .filter((key): key is string => key != null));
    const retained = await Promise.all(known.map(async (uri) => {
      const key = documentUriIdentityKey(this.#vscode, uri);
      if (key != null && openKeys.has(key)) return uri;
      try {
        await this.#vscode.workspace.fs.stat(uri);
        return uri;
      } catch {
        return null;
      }
    }));
    const byIdentity = new Map<string, Uri>();
    for (const uri of retained) {
      if (uri == null) continue;
      const key = documentUriIdentityKey(this.#vscode, uri);
      if (key != null && !byIdentity.has(key)) byIdentity.set(key, uri);
    }
    return [...byIdentity.values()].sort((left, right) => left.toString().localeCompare(right.toString()));
  }
}

/** Direct reads outside LspFacade: startup admission and detached support collection. */
export interface AureliaRequestClient {
  sendRequest<M extends keyof AureliaServerRequests>(
    method: M, params: AureliaServerRequests[M]["params"], token?: CancellationToken,
  ): Promise<AureliaServerRequests[M]["response"]>;
}

function hasErrorCode(error: unknown, code: number): boolean {
  try {
    return error != null
      && typeof error === "object"
      && "code" in error
      && error.code === code;
  } catch {
    return false;
  }
}

async function stopClient(
  client: LanguageClient,
  logger: ClientLogger,
  workspaceUri: string,
  control: ClientRestartControl | undefined,
): Promise<void> {
  try {
    await client.stop(LANGUAGE_SERVER_SHUTDOWN_TIMEOUT_MS);
  } catch (error) {
    if (
      control?.retiring && control.retiringWorkerExited
      && hasErrorCode(error, ErrorCodes.PendingResponseRejected)
    ) {
      logger.debug(`[client] retiring Worker exited with shutdown pending for ${workspaceUri}`);
      return;
    }
    // Retire every independent workspace even when one server has already failed.
    logger.warn(`[client] failed to stop ${workspaceUri}: ${errorMessage(error)}`);
  }
}

function disposeWatchers(
  watchers: readonly FileSystemWatcher[],
  logger?: ClientLogger,
  workspaceUri?: string,
): void {
  for (const watcher of watchers) {
    try {
      watcher.dispose();
    } catch (error) {
      logger?.warn(
        `[client] failed to dispose a file watcher${workspaceUri == null ? "" : ` for ${workspaceUri}`}: ${errorMessage(error)}`,
      );
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameSessions(
  left: ReadonlyMap<string, AureliaLanguageClientSession>,
  right: ReadonlyMap<string, AureliaLanguageClientSession>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, session] of left) {
    if (right.get(key) !== session) return false;
  }
  return true;
}

function sameWorkspaceFolders(
  left: readonly WorkspaceFolder[],
  right: readonly WorkspaceFolder[],
): boolean {
  return left.length === right.length
    && left.every((folder, index) => workspaceFolderKey(folder) === workspaceFolderKey(right[index]!));
}

function languageClientStateLabel(
  state: State,
): AureliaLanguageClientSupportSessionState["clientState"] {
  switch (state) {
    case LANGUAGE_CLIENT_STATE_STOPPED:
      return "stopped";
    case LANGUAGE_CLIENT_STATE_RUNNING:
      return "running";
    case LANGUAGE_CLIENT_STATE_STARTING:
      return "starting";
    case LANGUAGE_CLIENT_STATE_START_FAILED:
      return "start-failed";
    default:
      return "unknown";
  }
}

/** Allow one discovery to make progress beside a blocked provider without
 * starting a file search per workspace at once. Only the admission loop
 * starts clients, publishes sessions or rolls back a superseded pass. */
async function* readyOpeningAdmissions(
  groups: readonly (readonly WorkspaceFolder[])[],
  discover: (group: readonly WorkspaceFolder[]) => Promise<WorkspaceActivationAdmission[] | null>,
) {
  const pending = new Map<number, Promise<{ index: number; candidates: WorkspaceActivationAdmission[] | null }>>();
  let next = 0;
  while (pending.size || next < groups.length) {
    while (pending.size < 2 && next < groups.length) {
      const index = next++;
      pending.set(index, discover(groups[index]!).then(candidates => ({ index, candidates })));
    }
    const { index, candidates } = await Promise.race(pending.values());
    pending.delete(index);
    if (candidates == null) return;
    yield* orderWorkspaceAdmissions(candidates);
  }
}

function containmentConnectedWorkspaceKeys(
  folders: readonly WorkspaceFolder[],
  origin: WorkspaceFolder,
): ReadonlySet<string> {
  const connected = new Map<string, WorkspaceFolder>([[workspaceFolderKey(origin), origin]]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of folders) {
      const key = workspaceFolderKey(folder);
      if (connected.has(key)) continue;
      if ([...connected.values()].some((candidate) =>
        workspaceFolderContainsUri(candidate, folder.uri)
        || workspaceFolderContainsUri(folder, candidate.uri)
      )) {
        connected.set(key, folder);
        changed = true;
      }
    }
  }
  return new Set(connected.keys());
}

function topologyReconcileScope(
  changes: ReadonlyMap<string, PendingTopologyChange>,
): ReconcileScope {
  const workspaceKeys = new Set<string>();
  for (const change of changes.values()) {
    for (const key of change.workspaceKeys) workspaceKeys.add(key);
  }
  return { workspaceKeys };
}

function sameUris(left: readonly Uri[], right: readonly Uri[]): boolean {
  return left.length === right.length
    && left.every((uri, index) => uri.toString() === right[index]!.toString());
}

function createLifecycleIntent(generation: number): LifecycleIntent {
  let invalidated = false;
  let resolveInvalidation!: () => void;
  const invalidation = new Promise<void>((resolve) => {
    resolveInvalidation = resolve;
  });
  return {
    generation,
    invalidated: invalidation,
    invalidate() {
      if (invalidated) return;
      invalidated = true;
      resolveInvalidation();
    },
  };
}

function initialWorkspaceConfirmation(control: ClientRestartControl): Promise<boolean> {
  return new Promise(resolve => {
    control.settleInitialPulls = accepted => {
      delete control.settleInitialPulls;
      resolve(accepted);
    };
  });
}

/** The SDK starts visible-document pulls during provider registration. Running
 * them immediately can put full template compilation ahead of the much smaller
 * workspace proof, consuming its whole budget. Defer the pulls, not didOpen:
 * the proof must still see restored drafts. Do not invent a clean result for a
 * live editor; let the normal provider take its current snapshot at release. */
function deferInitialDiagnostics(
  middleware: NonNullable<LanguageClientOptions["middleware"]>,
  control: ClientRestartControl,
  published: Promise<boolean>,
): void {
  const provide = middleware.provideDiagnostics;
  if (!provide) return;
  let ready = false;
  void published.then(accepted => { ready = accepted; });
  middleware.provideDiagnostics = (document, previous, token, next) => {
    if (ready) return provide(document, previous, token, next);
    const stop = beginReadWait("confirmation");
    return published.then(accepted => {
      stop?.();
      if (!accepted || control.retiring || token.isCancellationRequested) return undefined;
      return provide(document, previous, token, next);
    });
  };
}

function createClientRestartControl(
  allowAutomaticRestart: () => boolean,
): ClientRestartControl {
  const control: ClientRestartControl = {
    watches: new WatchImpact(),
    retiring: false,
    retiringWorkerExited: false,
    semanticWork: 0,
    automaticRestartUsed: false,
    allowAutomaticRestart,
    delegate: null,
    handler: fallbackClientErrorHandler(),
  };
  const handler: ErrorHandler = {
    error: (error, message, count) => control.delegate?.error(error, message, count)
      ?? { action: LANGUAGE_CLIENT_ERROR_CONTINUE },
    closed: () => {
      if (control.retiring) {
        return {
          action: LANGUAGE_CLIENT_CLOSE_DO_NOT_RESTART,
          handled: true,
          message: "Aurelia language-client retirement closed its server transport.",
        };
      }
      if (control.automaticRestartUsed || !control.allowAutomaticRestart()) {
        return {
          action: LANGUAGE_CLIENT_CLOSE_DO_NOT_RESTART,
          handled: true,
          message: "Aurelia bounded automatic Worker restart to prevent a repeated failure loop.",
        };
      }
      control.automaticRestartUsed = true;
      return control.delegate?.closed()
        ?? { action: LANGUAGE_CLIENT_CLOSE_RESTART };
    },
  };
  control.handler = handler;
  return control;
}

function fallbackClientErrorHandler(): ErrorHandler {
  return {
    error: () => ({ action: LANGUAGE_CLIENT_ERROR_CONTINUE }),
    closed: () => ({ action: LANGUAGE_CLIENT_CLOSE_RESTART }),
  };
}
