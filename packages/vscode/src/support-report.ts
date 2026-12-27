import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { CancellationToken, Disposable, Event, ExtensionContext, Uri } from "vscode";
import type { Middleware } from "vscode-languageclient/node";
import { DocumentDiagnosticRequest, ErrorCodes, LSPErrorCodes } from "vscode-languageserver-protocol";
import type {
  AureliaLanguageClient,
  AureliaLanguageClientSupportState,
  AureliaRequestClient,
} from "./client-core.js";
import {
  AureliaProtocolRequest,
  diagnosticSystemCode,
  readAureliaDiagnosticFailureData,
  readAureliaSupportDiagnosticFailure,
  readAureliaSupportRepeatedStaleDiagnostic,
  readAureliaSupportTypeScriptEnvironment,
  readAureliaWorkerProgressSnapshot,
  type AureliaDiagnosticFailureData,
  type AureliaSupportSnapshotResponse,
} from "@aurelia-ls/language-server/protocol";
import { AureliaCommand } from "./product-contract.js";
import { EditorRequestTimings } from "./core/editor-request-timing.js";
import type { ClientLogger } from "./log.js";
import type { VscodeApi } from "./vscode-api.js";
import type { WorkerProgressEvidence, WorkerTransportEvent } from "./worker-transport.js";
import {
  readWorkspaceActivationTopology,
  workspaceFolderKey,
  type WorkspaceActivationEvidenceKind,
} from "./workspace-activation.js";

export const AURELIA_SUPPORT_REPORT_SCHEMA = "aurelia-support-report/1" as const;

const MAX_WORKER_EVENTS = 64;
const MAX_WORKER_PROGRESS_SAMPLES = 64;
const MAX_LOG_FILES = 8;
const MAX_LOG_BYTES_PER_FILE = 64 * 1_024;
const MAX_TOTAL_LOG_BYTES = 256 * 1_024;
const MAX_LOG_LINES_PER_FILE = 240;
const MAX_SERVER_SNAPSHOTS = 8;
const DEFAULT_SERVER_SNAPSHOT_DEADLINE_MS = 2_500;
const MAX_TOTAL_SERVER_SNAPSHOT_BYTES = 512 * 1_024;

type SupportTransportMode = "worker" | "ipc";

type WorkspaceStartupStage = "activation-preflight" | "resolve-server-module" | "prepare-client" | "initialize-client" | "workspace-status";

interface WorkspaceStartupFailure {
  readonly workspaceUri: string;
  readonly recordedAt: string;
  readonly stage: WorkspaceStartupStage;
  readonly activationEvidence: WorkspaceActivationEvidenceKind | null;
  readonly code: string | number | null;
  nextSuccessfulStart: { readonly recordedAt: string; readonly incarnation: number } | null;
}

interface DiagnosticFailureRecord {
  readonly workspaceUri: string;
  readonly documentUri: string;
  readonly documentVersion: number | null;
  readonly incarnation: number | null;
  readonly recordedAt: string;
  readonly code: number | null;
  readonly serverIncident: AureliaDiagnosticFailureData | null;
  nextSuccessfulPull: {
    readonly recordedAt: string;
    readonly documentVersion: number | null;
    readonly incarnation: number | null;
    readonly kind: "full" | "unchanged";
  } | null;
}

type AcceptedPull = NonNullable<DiagnosticFailureRecord["nextSuccessfulPull"]>;

export interface ResourceExplorerProviderSupportState {
  readonly phase: "empty" | "loading" | "current" | "failed";
  readonly refreshGeneration: number;
  readonly treeRootCount: number;
  readonly hasInventory: boolean;
  readonly updatingAll: boolean;
  readonly updatingWorkspaceCount: number;
  readonly staleWorkspaceCount: number;
  readonly hasIssues: boolean;
  readonly hasAnalysisReview: boolean;
  readonly counts: {
    readonly boundaries: number;
    readonly projects: number;
    readonly resources: number;
    readonly failures: number;
    readonly incomplete: number;
  };
}

export interface ResourceExplorerSupportState {
  readonly visible: boolean;
  readonly acceptingRefreshes: boolean;
  readonly dirtyAll: boolean;
  readonly dirtyWorkspaceCount: number;
  readonly forcedWhileHidden: boolean;
  readonly refreshInFlight: boolean;
  readonly activeRefreshScope: "none" | "all" | "workspace";
  readonly provider: ResourceExplorerProviderSupportState;
}

interface PersistedLogTail {
  readonly channelName: string;
  readonly text: string;
  readonly sourceBytes: number;
  readonly returnedBytes: number;
  readonly truncated: boolean;
}

interface PersistedLogTailRead {
  readonly tails: readonly PersistedLogTail[];
  readonly failures: readonly string[];
}

interface WorkerEventRecord {
  readonly recordedAt: string;
  readonly clientIdDigest: string;
  readonly clientNameDigest: string;
  readonly lifecycle?: WorkerLifecycleEvidence;
  readonly event: WorkerEventEvidence;
}

interface WorkerLifecycleEvidence {
  readonly workerInstance?: number;
  readonly retiring?: boolean;
}

type WorkerEventEvidence =
  | { readonly type: "online" }
  | { readonly type: "progress"; readonly progress: WorkerProgressEvidence }
  | { readonly type: "stdout" | "stderr"; readonly characterCount: number; readonly lineCount: number }
  | {
      readonly type: "error";
      readonly error: {
        readonly name: string;
        readonly code: string | number | null;
        readonly messageKind: "worker-out-of-memory" | "other";
        readonly messageCharacterCount: number;
      };
      readonly lastProgress?: WorkerProgressEvidence;
    }
  | { readonly type: "exit"; readonly code: number }
  | { readonly type: "force-terminate"; readonly graceMilliseconds: number };

export interface SupportReportServiceOptions {
  readonly transportMode: SupportTransportMode;
  readonly now?: () => Date;
  readonly randomSalt?: () => Uint8Array;
  readonly reportId?: () => string;
  readonly readLogTails?: (logUri: Uri) => Promise<PersistedLogTailRead>;
  readonly serverSnapshotDeadlineMilliseconds?: number;
}

/**
 * Owns the user-created support report without exposing a product API or reading
 * authored source/configuration files. Every mutable product surface contributes
 * only its own bounded state projection.
 */
export class SupportReportService implements Disposable {
  readonly requestTimings = new EditorRequestTimings();
  readonly #extension: ExtensionContext;
  readonly #vscode: VscodeApi;
  readonly #transportMode: SupportTransportMode;
  readonly #now: () => Date;
  readonly #randomSalt: () => Uint8Array;
  readonly #reportId: () => string;
  readonly #readLogTails: (logUri: Uri) => Promise<PersistedLogTailRead>;
  readonly #serverSnapshotDeadlineMilliseconds: number;
  readonly #workerEvents: WorkerEventRecord[] = [];
  readonly #workerProgress: WorkerEventRecord[] = [];
  #omittedWorkerProgressSamples = 0;
  #firstDiagnosticFailure: DiagnosticFailureRecord | null = null;
  // SDK fallbacks and cancelled conversions are not recoveries. Correlate a
  // genuine subsequent wire result with the provider's final publication guard.
  readonly #recoveries = new WeakMap<CancellationToken, Omit<AcceptedPull, "recordedAt">>();
  #firstWorkspaceStartupFailure: WorkspaceStartupFailure | null = null;
  readonly #workerIdentityKey = randomBytes(32);
  #languageClient: AureliaLanguageClient | null = null;
  #resourceExplorerState: (() => ResourceExplorerSupportState) | null = null;
  #disposed = false;

  constructor(
    extension: ExtensionContext,
    vscode: VscodeApi,
    options: SupportReportServiceOptions,
  ) {
    this.#extension = extension;
    this.#vscode = vscode;
    this.#transportMode = options.transportMode;
    this.#now = options.now ?? (() => new Date());
    this.#randomSalt = options.randomSalt ?? (() => randomBytes(32));
    this.#reportId = options.reportId ?? randomUUID;
    this.#readLogTails = options.readLogTails ?? readPersistedSupportLogTails;
    this.#serverSnapshotDeadlineMilliseconds = options.serverSnapshotDeadlineMilliseconds
      ?? DEFAULT_SERVER_SNAPSHOT_DEADLINE_MS;
  }

  attachLanguageClient(languageClient: AureliaLanguageClient): void {
    if (this.#disposed) return;
    this.#languageClient = languageClient;
  }

  recordWorkspaceStartupFailure(
    workspaceUri: string,
    stage: WorkspaceStartupStage,
    activationEvidence: WorkspaceActivationEvidenceKind | null,
    error: unknown,
  ): void {
    if (this.#disposed || this.#firstWorkspaceStartupFailure != null) return;
    const code = errorCode(error);
    // Keep protocol numbers and known local setup codes. Third-party errors can put authored text in any field.
    const knownCode = typeof code === "number" ? Number.isSafeInteger(code) : code != null && WORKSPACE_STARTUP_CODES.has(code);
    this.#firstWorkspaceStartupFailure = {
      workspaceUri, recordedAt: this.#now().toISOString(), stage, activationEvidence, code: knownCode ? code : null,
      nextSuccessfulStart: null,
    };
  }

  recordWorkspaceStarted(workspaceUri: string, incarnation: number): void {
    const first = this.#firstWorkspaceStartupFailure;
    if (first != null && first.workspaceUri === workspaceUri && first.nextSuccessfulStart == null) {
      first.nextSuccessfulStart = { recordedAt: this.#now().toISOString(), incarnation };
    }
  }

  /** Observe the wire result before the SDK maps cancellation and lost connections to provider fallbacks. */
  diagnosticRequestMiddleware(
    workspaceUri: string,
    currentIncarnation: () => number | null,
    logger: Pick<ClientLogger, "warn">,
    isRetiring?: () => boolean,
  ): NonNullable<Middleware["sendRequest"]> {
    return (type, params, token, next) => {
      const method = typeof type === "string" ? type : type.method;
      // A pull already in flight when the failure arrives cannot establish subsequent recovery.
      const first = this.#firstDiagnosticFailure;
      if (method !== DocumentDiagnosticRequest.method || this.#disposed || first?.nextSuccessfulPull != null) {
        return next(type, params, token);
      }
      const uri = (params as { textDocument?: { uri?: string } } | undefined)?.textDocument?.uri;
      if (typeof uri !== "string" || (first != null && (first.workspaceUri !== workspaceUri || first.documentUri !== uri))) {
        return next(type, params, token);
      }
      const version = this.#vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri)?.version;
      const documentVersion = version != null && Number.isSafeInteger(version) ? version : null;
      const incarnation = currentIncarnation();
      if (token) this.#recoveries.delete(token);
      return next(type, params, token).then((result) => {
        if (first != null && first.nextSuccessfulPull == null && token && !token.isCancellationRequested && !this.#disposed) {
          const report = result as { kind?: unknown; items?: unknown; resultId?: unknown } | null;
          if ((report?.kind === "full" && Array.isArray(report.items)) || (report?.kind === "unchanged" && typeof report.resultId === "string")) {
            this.#recoveries.set(token, { documentVersion, incarnation, kind: report.kind });
          }
        }
        return result;
      }, (error: unknown) => {
        const code = errorCode(error);
        if (!this.#disposed && this.#firstDiagnosticFailure == null
          && code !== LSPErrorCodes.RequestCancelled && code !== LSPErrorCodes.ServerCancelled && code !== LSPErrorCodes.ContentModified) {
          const serverIncident = readAureliaDiagnosticFailureData(
            error != null && typeof error === "object" && "data" in error ? error.data : null,
          );
          // JSON-RPC rejects pending pulls when stop disposes the connection. Query this client's
          // intent now: the request can predate publication and another client can already own the URI.
          // Leave the original rejection to the SDK; cancellation alone isn't evidence of retirement.
          if (code === ErrorCodes.PendingResponseRejected && serverIncident == null && isRetiring?.() === true) throw error;
          this.#firstDiagnosticFailure = {
            workspaceUri, documentUri: uri, documentVersion, incarnation, recordedAt: this.#now().toISOString(),
            code: typeof code === "number" && Number.isSafeInteger(code) ? code : null,
            serverIncident, nextSuccessfulPull: null,
          };
          logger.warn("Diagnostic pull failed. Run Aurelia: Create Support Report for the first error.", {
            code: this.#firstDiagnosticFailure.code, incidentId: serverIncident?.incidentId, stage: serverIncident?.stage,
          });
        }
        throw error;
      });
    };
  }

  /** Called after conversion, currentness and native diagnostic ownership checks. */
  acceptDiagnosticResult(token: CancellationToken, uri: string, version: number | undefined, incarnation: number | null): void {
    const first = this.#firstDiagnosticFailure;
    const recovery = this.#recoveries.get(token);
    this.#recoveries.delete(token);
    if (!first || first.nextSuccessfulPull || !recovery || token.isCancellationRequested || this.#disposed
      || uri !== first.documentUri || recovery.documentVersion !== version
      || incarnation == null || recovery.incarnation !== incarnation) return;
    first.nextSuccessfulPull = { ...recovery, recordedAt: this.#now().toISOString() };
  }

  registerResourceExplorerState(
    read: () => ResourceExplorerSupportState,
  ): Disposable {
    if (this.#disposed) return { dispose() {} };
    this.#resourceExplorerState = read;
    return {
      dispose: () => {
        if (this.#resourceExplorerState === read) this.#resourceExplorerState = null;
      },
    };
  }

  recordWorkerTransportEvent(
    client: Readonly<{ id: string; name: string }> & WorkerLifecycleEvidence,
    event: WorkerTransportEvent,
  ): void {
    if (this.#disposed) return;
    const records = event.type === "progress" ? this.#workerProgress : this.#workerEvents;
    const { workerInstance, retiring } = client;
    const lifecycleEvent = event.type === "online" || event.type === "error"
      || event.type === "exit" || event.type === "force-terminate";
    records.push({
      recordedAt: this.#now().toISOString(),
      clientIdDigest: privateIngressIdentity(this.#workerIdentityKey, "language-client", client.id),
      clientNameDigest: privateIngressIdentity(this.#workerIdentityKey, "language-client-name", client.name),
      lifecycle: lifecycleEvent ? {
        ...(workerInstance != null && Number.isSafeInteger(workerInstance) && workerInstance > 0 ? { workerInstance } : {}),
        ...(typeof retiring === "boolean" ? { retiring } : {}),
      } : undefined,
      event: projectWorkerEventAtIngress(event),
    });
    const limit = event.type === "progress" ? MAX_WORKER_PROGRESS_SAMPLES : MAX_WORKER_EVENTS;
    if (records.length > limit) {
      const omitted = records.length - limit;
      records.splice(0, omitted);
      if (event.type === "progress") this.#omittedWorkerProgressSamples += omitted;
    }
  }

  registerCommand(): Disposable {
    return this.#vscode.commands.registerCommand(
      AureliaCommand.CreateSupportReport,
      () => this.openReport(),
    );
  }

  async openReport(): Promise<void> {
    const report = await this.createReport();
    const document = await this.#vscode.workspace.openTextDocument({
      language: "json",
      content: `${JSON.stringify(report, null, 2)}\n`,
    });
    await this.#vscode.window.showTextDocument(document, { preview: false });
  }

  async createReport(): Promise<Readonly<Record<string, unknown>>> {
    const createdAt = this.#now();
    const identities = new SupportReportIdentities(this.#randomSalt());
    const failures: Array<{ readonly section: string; readonly reason: string }> = [];
    const client = this.#readClientState(identities, failures);
    const workspace = this.#workspaceState(identities);
    // Capture before the snapshot RPC: an unresponsive Worker may recover
    // or the active document change while that request is in flight.
    const finishEditorRequests = this.requestTimings.beginReport(uri => identities.id("workspace", uri));
    const first = this.#firstDiagnosticFailure;
    const startup = this.#firstWorkspaceStartupFailure;
    const explorer = this.#readResourceExplorerState(failures);
    const [servers, logs] = await Promise.all([
      this.#readServerSnapshots(identities, failures),
      this.#readPersistedLogs(identities, failures),
    ]);
    const report = {
      schemaVersion: AURELIA_SUPPORT_REPORT_SCHEMA,
      reportId: this.#reportId(),
      createdAt: createdAt.toISOString(),
      privacy: {
        automaticUpload: false,
        sourceFilesRead: false,
        configurationFilesRead: false,
        packageManifestsRead: false,
        identityPolicy: "fresh per-report HMAC pseudonyms",
        liveServerSnapshots:
          "Bounded counters and classified diagnostic failure details, including the server bundle hash and frame coordinates. Collection is skipped for explicit server overrides.",
        workerProgress: "bounded phase labels and heap counters retained across Worker failures",
        persistedLogs: "bounded log classifications and per-report line fingerprints, without log message text",
        persistedLogCaveat:
          "Local Output channels can contain project data. Their messages are not included here. Review the report before sharing.",
        diagnosticFailure: "First unexpected diagnostic failure this activation and the next accepted pull for that document. No error message text is copied.",
        reviewBeforeSharing: true,
      },
      product: this.#productState(),
      workspace,
      client,
      editorRequests: finishEditorRequests(),
      firstWorkspaceStartupFailure: startup == null ? null : {
        workspaceId: identities.id("workspace", startup.workspaceUri),
        recordedAt: startup.recordedAt,
        stage: startup.stage,
        activationEvidence: startup.activationEvidence,
        code: startup.code,
        nextSuccessfulStart: startup.nextSuccessfulStart,
      },
      firstDiagnosticFailure: first == null ? null : {
        method: DocumentDiagnosticRequest.method,
        recordedAt: first.recordedAt,
        workspaceId: identities.id("workspace", first.workspaceUri),
        documentId: identities.id("document", first.documentUri),
        documentVersion: first.documentVersion,
        incarnation: first.incarnation,
        code: first.code,
        connectionClosed: diagnosticConnectionClosed(first),
        message: diagnosticFailureSummary(first),
        serverIncident: first.serverIncident,
        nextSuccessfulPull: first.nextSuccessfulPull,
      },
      worker: {
        transportMode: this.#transportMode,
        serverOverridePresent: process.env.AURELIA_LS_SERVER_PATH != null,
        recentEvents: this.#workerEvents.map((record) =>
          projectWorkerEvent(record, identities)),
        recentProgress: this.#workerProgress.map((record) => projectWorkerEvent(record, identities)),
        omittedProgressSamples: this.#omittedWorkerProgressSamples,
        maximumProgressSamples: MAX_WORKER_PROGRESS_SAMPLES,
      },
      servers,
      resourceExplorer: explorer,
      persistedLogs: logs,
      collection: {
        complete: failures.length === 0,
        failures,
      },
    } as const;
    return deepFreeze(report);
  }

  dispose(): void {
    this.#disposed = true;
    this.requestTimings.clear();
    this.#firstDiagnosticFailure = null;
    this.#firstWorkspaceStartupFailure = null;
    this.#languageClient = null;
    this.#resourceExplorerState = null;
    this.#workerEvents.splice(0);
    this.#workerProgress.splice(0);
  }

  #readClientState(
    identities: SupportReportIdentities,
    failures: Array<{ readonly section: string; readonly reason: string }>,
  ): AureliaLanguageClientSupportState | Readonly<{ status: "unavailable" }> {
    const languageClient = this.#languageClient;
    if (languageClient == null) return { status: "unavailable" };
    try {
      return languageClient.supportState((kind, value) => identities.id(kind, value));
    } catch (error) {
      failures.push({ section: "client", reason: safeFailureReason(error) });
      return { status: "unavailable" };
    }
  }

  #readResourceExplorerState(
    failures: Array<{ readonly section: string; readonly reason: string }>,
  ): ResourceExplorerSupportState | Readonly<{ status: "unavailable" }> {
    const read = this.#resourceExplorerState;
    if (read == null) return { status: "unavailable" };
    try {
      return deepFreeze(projectExplorerState(read()));
    } catch (error) {
      failures.push({ section: "resourceExplorer", reason: safeFailureReason(error) });
      return { status: "unavailable" };
    }
  }

  async #readServerSnapshots(
    identities: SupportReportIdentities,
    failures: Array<{ readonly section: string; readonly reason: string }>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const languageClient = this.#languageClient;
    if (languageClient == null) return { status: "unavailable" };
    if (process.env.AURELIA_LS_SERVER_PATH != null) {
      failures.push({ section: "servers", reason: "ServerOverridePresent" });
      return { status: "unavailable", reason: "ServerOverridePresent" };
    }
    const collectionStartedAt = this.#now().toISOString();
    const startLifecycleGeneration = readClientLifecycleGeneration(languageClient, identities);
    const sessions = [...(languageClient.sessions ?? [])]
      .sort((left, right) => left.workspace.key.localeCompare(right.workspace.key));
    const selected = sessions.slice(0, MAX_SERVER_SNAPSHOTS);
    const identitySalt = identities.requestSalt();
    const settled = await Promise.allSettled(selected.map(async (session) => {
      const client: AureliaRequestClient = session.client;
      const rawSnapshot: AureliaSupportSnapshotResponse = await withDeadline(
        (token) => client.sendRequest(
          AureliaProtocolRequest.SupportSnapshot,
          { identitySalt },
          token,
        ),
        this.#serverSnapshotDeadlineMilliseconds,
      );
      const snapshot = projectServerSnapshot(rawSnapshot);
      if (snapshot == null) {
        throw Object.assign(new Error("Server returned an incompatible support snapshot."), {
          code: "SUPPORT_SNAPSHOT_INCOMPATIBLE",
        });
      }
      if (!languageClient.sessions.some((candidate) =>
        candidate.workspace.key === session.workspace.key
        && candidate.client === session.client
        && candidate.incarnation === session.incarnation
      )) {
        throw Object.assign(new Error("Language server session changed during support collection."), {
          code: "SUPPORT_SNAPSHOT_SESSION_CHANGED",
        });
      }
      return {
        workspaceId: identities.id("workspace", session.workspace.uri),
        incarnation: session.incarnation,
        status: "available" as const,
        snapshot,
      };
    }));
    let remainingBytes = MAX_TOTAL_SERVER_SNAPSHOT_BYTES;
    const snapshots = settled.map((result, index) => {
      if (result.status === "fulfilled") {
        const bytes = Buffer.byteLength(JSON.stringify(result.value.snapshot), "utf8");
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          return result.value;
        }
        failures.push({ section: `servers[${index}]`, reason: "SnapshotSizeLimitExceeded" });
        return {
          workspaceId: result.value.workspaceId,
          incarnation: result.value.incarnation,
          status: "unavailable" as const,
          reason: "SnapshotSizeLimitExceeded",
        };
      }
      const session = selected[index]!;
      failures.push({
        section: `servers[${index}]`,
        reason: safeFailureReason(result.reason),
      });
      return {
        workspaceId: identities.id("workspace", session.workspace.uri),
        incarnation: session.incarnation,
        status: "unavailable" as const,
        reason: safeFailureReason(result.reason),
      };
    });
    if (sessions.length > selected.length) {
      failures.push({ section: "servers", reason: "SessionLimitExceeded" });
    }
    const endLifecycleGeneration = readClientLifecycleGeneration(languageClient, identities);
    return deepFreeze({
      status: "available",
      collectionStartedAt,
      collectionCompletedAt: this.#now().toISOString(),
      clientLifecycleGenerationStart: startLifecycleGeneration,
      clientLifecycleGenerationEnd: endLifecycleGeneration,
      clientStateChangedDuringCollection:
        startLifecycleGeneration == null
        || endLifecycleGeneration == null
        || startLifecycleGeneration !== endLifecycleGeneration,
      sessionCount: sessions.length,
      snapshots,
      omittedSessionCount: Math.max(0, sessions.length - selected.length),
      maximumSnapshotBytes: MAX_TOTAL_SERVER_SNAPSHOT_BYTES,
      returnedSnapshotBytes: MAX_TOTAL_SERVER_SNAPSHOT_BYTES - remainingBytes,
    });
  }

  async #readPersistedLogs(
    identities: SupportReportIdentities,
    failures: Array<{ readonly section: string; readonly reason: string }>,
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    let read: PersistedLogTailRead;
    try {
      read = await this.#readLogTails(this.#extension.logUri);
    } catch (error) {
      failures.push({ section: "persistedLogs", reason: safeFailureReason(error) });
      return [];
    }
    for (const reason of read.failures) {
      failures.push({ section: "persistedLogs", reason: reason.startsWith("Could not enumerate")
        ? "LogDirectoryUnavailable" : "LogFileUnavailable" });
    }
    return read.tails.map((tail) => ({
      channelId: identities.id("log-channel", tail.channelName),
      sourceBytes: tail.sourceBytes,
      returnedBytes: tail.returnedBytes,
      truncated: tail.truncated,
      lines: sanitizePersistedLogText(tail.text, identities),
    }));
  }

  #workspaceState(identities: SupportReportIdentities): Readonly<Record<string, unknown>> {
    const topology = readWorkspaceActivationTopology(this.#vscode);
    const folders = topology.folders.map((folder) => ({
      workspaceId: identities.id("workspace", workspaceFolderKey(folder)),
      activationMode: topology.modeFor(folder),
      excluded: topology.isDisabled(folder.uri),
    })).sort((left, right) => left.workspaceId.localeCompare(right.workspaceId));
    const documents = this.#vscode.workspace.textDocuments;
    const languageCounts = new Map<string, number>();
    const language = (id: string) => standardLanguages.has(id) ? id : identities.id("language", id);
    for (const document of documents) {
      const id = language(document.languageId);
      languageCounts.set(id, (languageCounts.get(id) ?? 0) + 1);
    }
    const active = this.#vscode.window.activeTextEditor?.document;
    const activeFolder = active == null ? undefined : topology.owningFolder(active.uri);
    return {
      folderCount: folders.length,
      folders,
      openDocumentCount: documents.length,
      openDocumentLanguages: [...languageCounts.entries()]
        .map(([languageId, count]) => ({ languageId, count }))
        .sort((left, right) => left.languageId.localeCompare(right.languageId)),
      activeDocument: active == null
        ? null
        : {
            documentId: identities.id("document", active.uri.toString()),
            workspaceId: activeFolder == null ? null : identities.id("workspace", workspaceFolderKey(activeFolder)),
            languageId: language(active.languageId),
            version: Number.isSafeInteger(active.version) ? active.version : null,
            semanticSessionState: this.#languageClient?.semanticSessionStateForUri(active.uri) ?? "unavailable",
          },
    };
  }

  #productState(): Readonly<Record<string, unknown>> {
    const vscodeEnvironment = this.#vscode as VscodeApi & {
      readonly version?: string;
      readonly env?: { readonly remoteName?: string; readonly uiKind?: number };
    };
    const packageJson = this.#extension.extension.packageJSON as Readonly<Record<string, unknown>>;
    return {
      extensionId: this.#extension.extension.id,
      extensionVersion: stringField(packageJson, "version"),
      extensionMode: this.#extension.extensionMode,
      vscodeVersion: vscodeEnvironment.version ?? null,
      remoteExtensionHost: vscodeEnvironment.env?.remoteName != null,
      uiKind: vscodeEnvironment.env?.uiKind ?? null,
      process: {
        platform: process.platform,
        architecture: process.arch,
        node: process.versions.node,
        electron: process.versions.electron ?? null,
      },
    };
  }
}

/** A server response may already have reached the Explorer before rendering
 * fails. Don't spread its values or let a string-valued length become a counter. */
function projectExplorerState(state: ResourceExplorerSupportState): ResourceExplorerSupportState {
  const flag = (value: boolean) => {
    if (typeof value !== "boolean") throw new TypeError("Invalid Explorer flag.");
    return value;
  };
  const count = (value: number) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("Invalid Explorer count.");
    return value;
  };
  const { activeRefreshScope, provider } = state;
  const { phase, counts } = provider;
  if (!["none", "all", "workspace"].includes(activeRefreshScope)
    || !["empty", "loading", "current", "failed"].includes(phase)) {
    throw new TypeError("Invalid Explorer refresh state.");
  }
  return {
    activeRefreshScope, visible: flag(state.visible), acceptingRefreshes: flag(state.acceptingRefreshes),
    dirtyAll: flag(state.dirtyAll), dirtyWorkspaceCount: count(state.dirtyWorkspaceCount),
    forcedWhileHidden: flag(state.forcedWhileHidden), refreshInFlight: flag(state.refreshInFlight),
    provider: {
      phase, refreshGeneration: count(provider.refreshGeneration), treeRootCount: count(provider.treeRootCount),
      hasInventory: flag(provider.hasInventory), updatingAll: flag(provider.updatingAll),
      updatingWorkspaceCount: count(provider.updatingWorkspaceCount), staleWorkspaceCount: count(provider.staleWorkspaceCount),
      hasIssues: flag(provider.hasIssues), hasAnalysisReview: flag(provider.hasAnalysisReview),
      counts: {
        boundaries: count(counts.boundaries), projects: count(counts.projects), resources: count(counts.resources),
        failures: count(counts.failures), incomplete: count(counts.incomplete),
      },
    },
  };
}

function readClientLifecycleGeneration(
  languageClient: AureliaLanguageClient,
  identities: SupportReportIdentities,
): number | null {
  try {
    const generation = languageClient
      .supportState((kind, value) => identities.id(kind, value))
      .lifecycle.lifecycleGeneration;
    return Number.isSafeInteger(generation) ? generation : null;
  } catch {
    return null;
  }
}

export async function readPersistedSupportLogTails(logUri: Uri): Promise<PersistedLogTailRead> {
  if (logUri.scheme !== "file") {
    return { tails: [], failures: ["The extension log directory is not a local file URI."] };
  }
  const root = path.resolve(logUri.fsPath);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    return { tails: [], failures: [`Could not enumerate extension logs: ${safeFailureReason(error)}`] };
  }
  const candidates = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".log"))
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, MAX_LOG_FILES);
  const tails: PersistedLogTail[] = [];
  const failures: string[] = [];
  let remainingBytes = MAX_TOTAL_LOG_BYTES;
  for (const entry of candidates) {
    if (remainingBytes <= 0) break;
    const filePath = path.resolve(root, entry.name);
    if (path.dirname(filePath) !== root) continue;
    try {
      const fileStat = await stat(filePath);
      const requestedBytes = Math.min(fileStat.size, MAX_LOG_BYTES_PER_FILE, remainingBytes);
      const buffer = Buffer.alloc(requestedBytes);
      const handle = await open(filePath, "r");
      let bytesRead = 0;
      try {
        if (requestedBytes > 0) {
          const read = await handle.read(buffer, 0, requestedBytes, Math.max(0, fileStat.size - requestedBytes));
          bytesRead = read.bytesRead;
        }
      } finally {
        await handle.close();
      }
      remainingBytes -= bytesRead;
      tails.push({
        channelName: entry.name,
        text: buffer.subarray(0, bytesRead).toString("utf8"),
        sourceBytes: fileStat.size,
        returnedBytes: bytesRead,
        truncated: bytesRead < fileStat.size,
      });
    } catch (error) {
      failures.push(`Could not read one extension log: ${safeFailureReason(error)}`);
    }
  }
  return { tails, failures };
}

export function sanitizePersistedLogText(
  text: string,
  identities: SupportReportIdentities,
): readonly string[] {
  return text
    .replaceAll("\u0000", "")
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .slice(-MAX_LOG_LINES_PER_FILE)
    .map((line) => sanitizeLogLine(line, identities));
}

export class SupportReportIdentities {
  readonly #key: Uint8Array;

  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw new Error("Support report identity salt must contain exactly 32 bytes.");
    this.#key = Uint8Array.from(key);
  }

  id(kind: string, value: string): string {
    const digest = createHmac("sha256", this.#key)
      .update(kind)
      .update("\0")
      .update(value)
      .digest("hex")
      .slice(0, 20);
    return `${safeIdentityKind(kind)}:${digest}`;
  }

  /** Local request token for server-side per-report pseudonyms. Never include this value in report JSON. */
  requestSalt(): string {
    return Buffer.from(this.#key).toString("base64url");
  }
}

async function withDeadline<T>(
  request: (token: CancellationToken) => Promise<T>,
  deadlineMilliseconds: number,
): Promise<T> {
  if (!Number.isFinite(deadlineMilliseconds) || deadlineMilliseconds <= 0) {
    throw new RangeError("Support report server deadline must be a positive finite duration.");
  }
  const cancellation = new SupportRequestCancellation();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      request(cancellation.token),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          cancellation.cancel();
          reject(Object.assign(new Error("Server support snapshot timed out."), {
            code: "SUPPORT_SNAPSHOT_TIMEOUT",
          }));
        }, deadlineMilliseconds);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer != null) clearTimeout(timer);
    cancellation.dispose();
  }
}

class SupportRequestCancellation {
  readonly #listeners = new Set<(event: unknown) => unknown>();
  readonly #tokenState: {
    isCancellationRequested: boolean;
    onCancellationRequested: Event<unknown>;
  };
  #cancelled = false;
  readonly token: CancellationToken;

  constructor() {
    this.#tokenState = {
      isCancellationRequested: false,
      onCancellationRequested: ((listener: (event: unknown) => unknown): Disposable => {
        if (this.#cancelled) {
          listener(undefined);
          return { dispose() {} };
        }
        this.#listeners.add(listener);
        return { dispose: () => this.#listeners.delete(listener) };
      }) as Event<unknown>,
    };
    this.token = this.#tokenState;
  }

  cancel(): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    this.#tokenState.isCancellationRequested = true;
    for (const listener of [...this.#listeners]) listener(undefined);
    this.#listeners.clear();
  }

  dispose(): void {
    this.#listeners.clear();
  }
}

function isCacheCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function projectServerSnapshot(value: unknown): AureliaSupportSnapshotResponse | null {
  if (
    value == null
    || typeof value !== "object"
    || Array.isArray(value)
    || (value as Record<string, unknown>)["schemaVersion"] !== "aurelia-support-snapshot/1"
  ) {
    return null;
  }
  // A server override can return arbitrary JSON. Re-serialize through the exact v1 property catalog so unknown fields
  // cannot bypass the support report's privacy or payload assumptions merely by spoofing the schema version.
  const projected = JSON.parse(JSON.stringify(value, [...SERVER_SUPPORT_PROPERTY_ALLOWLIST])) as AureliaSupportSnapshotResponse;
  if (projected?.schemaVersion !== "aurelia-support-snapshot/1") return null;
  // These optional fields only have meaning at their original cache level. Older snapshots may omit them.
  const cache = "analysisCache" in value ? value.analysisCache : null;
  if (projected.analysisCache?.status === "available" && cache != null && typeof cache === "object"
    && "compactOwnershipCount" in cache && isCacheCount(cache.compactOwnershipCount)) {
    Object.assign(projected.analysisCache, { compactOwnershipCount: cache.compactOwnershipCount });
  }
  if (projected.analysisCache?.status === "available" && Array.isArray(projected.analysisCache.cachedApps)
    && cache != null && typeof cache === "object" && "cachedApps" in cache && Array.isArray(cache.cachedApps)) {
    for (const [index, app] of projected.analysisCache.cachedApps.entries()) {
      const raw: unknown = cache.cachedApps[index];
      if (app == null || raw == null || typeof raw !== "object") continue;
      if ("runtimeTemplateFileCount" in raw && isCacheCount(raw.runtimeTemplateFileCount)) {
        Object.assign(app, { runtimeTemplateFileCount: raw.runtimeTemplateFileCount });
      }
      if ("typeScript" in raw) {
        Object.assign(app, { typeScript: readAureliaSupportTypeScriptEnvironment(raw.typeScript) });
      }
    }
  }
  const requests = "requests" in value ? value.requests : null;
  if (requests != null && typeof requests === "object" && ("firstDiagnosticFailure" in requests || "firstRepeatedStaleDiagnostic" in requests)) {
    return { ...projected, requests: { ...projected.requests,
      ...("firstDiagnosticFailure" in requests && { firstDiagnosticFailure: readAureliaSupportDiagnosticFailure(requests.firstDiagnosticFailure) }),
      ...("firstRepeatedStaleDiagnostic" in requests && {
        firstRepeatedStaleDiagnostic: readAureliaSupportRepeatedStaleDiagnostic(requests.firstRepeatedStaleDiagnostic),
      }),
    } };
  }
  return projected;
}

const SERVER_SUPPORT_PROPERTY_ALLOWLIST = [
  "addresses",
  "ageMilliseconds",
  "aggregateCount",
  "aggregates",
  "analysisCache",
  "analysisDepth",
  "analysisRefreshCoalesces",
  "analysisRefreshSchedules",
  "analysisWavesPublished",
  "analysisWavesStarted",
  "analysisWaveStaleRetries",
  "answered",
  "answerLeaseKind",
  "answerLocalKernelPolicy",
  "approximatePayloadBytes",
  "architecture",
  "arrayBuffersBytes",
  "authoringTemplateLimit",
  "authoringTemplateSourceFileCount",
  "backgroundTaskFailures",
  "bounds",
  "budgetDisposedRecords",
  "bypasses",
  "cachedAppCount",
  "cachedApps",
  "capacityEvictions",
  "capturedAt",
  "childRecords",
  "claims",
  "clearedEntries",
  "clearedSourceTextCharacters",
  "clearedTypeSystemDependencySourceFiles",
  "clearedTypeSystemDependencySourceTextCharacters",
  "clearOperations",
  "clientCancellationRequested",
  "clientCancelled",
  "clientCancelledWithUnderlyingStale",
  "closing",
  "configurationInvalidatedFileCount",
  "configurationInvalidations",
  "count",
  "counters",
  "createdRecords",
  "currentnessKind",
  "declarationEntries",
  "declarationSourceTextCharacters",
  "defaultLibraryEntries",
  "defaultLibrarySourceTextCharacters",
  "diagnosticCacheEntries",
  "diagnosticRefreshRequests",
  "disposalStarted",
  "disposed",
  "disposedHotDetails",
  "disposedKernelHandleCharacters",
  "disposedKernelRecords",
  "disposedProductDetails",
  "distinctCanonicalPaths",
  "documentSynchronizations",
  "documentClose",
  "documentId",
  "documentOpen",
  "dominantSourceTextBucket",
  "duplicateCanonicalPathEntries",
  "durationMilliseconds",
  "entries",
  "entryLimit",
  "evidence",
  "externalBytes",
  "externalDeclarationEntries",
  "externalDeclarationSourceTextCharacters",
  "failed",
  "feature",
  "handleCharacters",
  "heapLimitBytes",
  "heapTotalBytes",
  "heapUsedBytes",
  "hits",
  "hotDetailKinds",
  "hotDetails",
  "identities",
  "includeAuthoringTemplates",
  "inFlight",
  "inFlightCount",
  "initialize",
  "inlayHintRefreshRequests",
  "inquiryProfile",
  "itemCount",
  "key",
  "lifecycle",
  "materializations",
  "maxDepth",
  "maximumBreakdownRows",
  "maximumCachedApps",
  "maximumDurationMilliseconds",
  "maximumFeatureAggregates",
  "maximumInFlightRows",
  "maximumRecentTerminals",
  "maximumSerializedBytes",
  "memory",
  "milliseconds",
  "misses",
  "name",
  "netHotDetailDelta",
  "netKernelHandleCharacterDelta",
  "netKernelRecordDelta",
  "netProductDetailDelta",
  "nodeModuleEntries",
  "nodeModuleSourceTextCharacters",
  "nodeVersion",
  "oldestInFlightAgeMilliseconds",
  "omittedAggregateCount",
  "omittedCachedAppCount",
  "omittedInFlightCount",
  "omittedRecentTerminalCount",
  "openSeamKinds",
  "openSeams",
  "origin",
  "outcome",
  "pending",
  "pendingAnalysisChangeKind",
  "pendingAnalysisRefresh",
  "pendingChangedSourceCount",
  "phaseCount",
  "platform",
  "process",
  "productDetailKinds",
  "productDetails",
  "productKinds",
  "products",
  "profile",
  "programDeclarationSourceFileCount",
  "programDefaultLibrarySourceFileCount",
  "programNodeModuleSourceFileCount",
  "programProjectSourceFileCount",
  "programSourceFileCount",
  "programSourceTextCharacters",
  "projectId",
  "projectionOnly",
  "provenance",
  "queryClaims",
  "queryTypeProjection",
  "reason",
  "recentTerminalCount",
  "recentTerminals",
  "recordKinds",
  "registered",
  "requestCurrentnessRefreshes",
  "requestEpoch",
  "requests",
  "retainedAnswerBytes",
  "retainedAnswerHits",
  "retainedAnswerValues",
  "retainedRecordLimit",
  "retainedRecords",
  "retentionKind",
  "retirementFailureCount",
  "retiringWorkspaceCount",
  "rootRecords",
  "rssBytes",
  "rssOtherBytes",
  "runtimeQueryClaims",
  "schemaVersion",
  "semanticSession",
  "semanticTokenRefreshRequests",
  "sequence",
  "shutdown",
  "shuttingDown",
  "sourceTextCharacterLimit",
  "sourceTextCharacters",
  "sourceTextInvalidatedFileCount",
  "sourceTextInvalidations",
  "stale",
  "staleFacts",
  "started",
  "staticCatalog",
  "status",
  "succeeded",
  "suggestedClearPolicy",
  "suggestedClearSourceTextCharacters",
  "supersededRevisionEvictions",
  "templateAnalysisBreadth",
  "topologyInvalidatedFileCount",
  "topologyInvalidations",
  "topPhases",
  "totalDurationMilliseconds",
  "totalMilliseconds",
  "totalRecords",
  "trackedOpenDocumentCount",
  "trackedTaskCount",
  "typeSystemAcquisitionKind",
  "typeSystemAcquisitionMilliseconds",
  "typeSystemConstructionMilliseconds",
  "typeSystemDependencyCache",
  "typeSystemProjectCount",
  "underlyingStale",
  "uptimeMilliseconds",
  "v8DetachedContextCount",
  "v8ExternalMemoryBytes",
  "v8HeapAvailableBytes",
  "v8HeapPhysicalBytes",
  "v8MallocedMemoryBytes",
  "v8NativeContextCount",
  "v8PeakMallocedMemoryBytes",
  "watchedFileBatches",
  "workspaceConfigured",
  "workspaceGeneration",
  "workspaceKernel",
  "writes",
  "writeSourceTextCharacters",
] as const;

function projectWorkerEvent(
  record: WorkerEventRecord,
  identities: SupportReportIdentities,
): Readonly<Record<string, unknown>> {
  const base = {
    recordedAt: record.recordedAt,
    clientId: identities.id("language-client", record.clientIdDigest),
    clientNameId: identities.id("language-client-name", record.clientNameDigest),
    type: record.event.type,
    ...record.lifecycle,
  };
  switch (record.event.type) {
    case "progress":
      return { ...base, ...record.event.progress };
    case "online":
      return base;
    case "stdout":
    case "stderr":
      return { ...base, characterCount: record.event.characterCount, lineCount: record.event.lineCount };
    case "error":
      return {
        ...base,
        ...(record.event.lastProgress == null ? {} : { lastProgress: record.event.lastProgress }),
        error: {
          name: record.event.error.name,
          code: errorCode(record.event.error),
          messageKind: record.event.error.messageKind,
          messageCharacterCount: record.event.error.messageCharacterCount,
        },
      };
    case "exit":
      return { ...base, code: record.event.code };
    case "force-terminate":
      return { ...base, graceMilliseconds: record.event.graceMilliseconds };
  }
}

function projectWorkerEventAtIngress(event: WorkerTransportEvent): WorkerEventEvidence {
  switch (event.type) {
    case "progress":
      return { type: event.type, progress: projectWorkerProgress(event.progress) };
    case "online":
      return { type: event.type };
    case "stdout":
    case "stderr":
      return {
        type: event.type,
        characterCount: event.text.length,
        lineCount: lineCount(event.text),
      };
    case "error": {
      const code = safeWorkerErrorCode(errorCode(event.error));
      return {
        type: event.type,
        ...(event.lastProgress == null ? {} : { lastProgress: projectWorkerProgress(event.lastProgress) }),
        error: {
          name: safeErrorName(event.error.name),
          code,
          messageKind: code === "ERR_WORKER_OUT_OF_MEMORY"
            || /(?:heap out of memory|reaching memory limit)/iu.test(event.error.message)
            ? "worker-out-of-memory"
            : "other",
          messageCharacterCount: event.error.message.length,
        },
      };
    }
    case "exit":
      return { type: event.type, code: event.code };
    case "force-terminate":
      return { type: event.type, graceMilliseconds: event.graceMilliseconds };
  }
}

function projectWorkerProgress(value: WorkerProgressEvidence): WorkerProgressEvidence {
  const snapshot = readAureliaWorkerProgressSnapshot(value.snapshot);
  if (snapshot == null || !Number.isSafeInteger(value.workerInstance) || value.workerInstance < 1) {
    throw new TypeError("Invalid Worker progress evidence.");
  }
  return { workerInstance: value.workerInstance, snapshot };
}

function safeWorkerErrorCode(code: string | number | null): string | number | null {
  if (typeof code === "number") return Number.isSafeInteger(code) ? code : null;
  return diagnosticSystemCode(code);
}

function privateIngressIdentity(key: Uint8Array, kind: string, value: string): string {
  return createHmac("sha256", key)
    .update(kind)
    .update("\0")
    .update(value)
    .digest("hex")
    .slice(0, 20);
}

const standardLanguages = new Set([
  "html", "aurelia-html", "typescript", "typescriptreact", "javascript", "javascriptreact",
  "json", "jsonc", "css", "scss", "less", "plaintext", "markdown",
]);
const errorNames = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "ResponseError"]);
const supportCodes = new Set([
  "SUPPORT_SNAPSHOT_TIMEOUT", "SUPPORT_SNAPSHOT_INCOMPATIBLE", "SUPPORT_SNAPSHOT_SESSION_CHANGED",
]);

function diagnosticConnectionClosed(first: DiagnosticFailureRecord): boolean {
  return first.serverIncident == null
    && (first.code === ErrorCodes.PendingResponseRejected || first.code === ErrorCodes.ConnectionInactive);
}

function diagnosticFailureSummary(first: DiagnosticFailureRecord): string {
  if (first.serverIncident) return "Aurelia diagnostics failed during " + first.serverIncident.stage + ".";
  if (diagnosticConnectionClosed(first)) {
    return "The language server connection closed during diagnostics.";
  }
  return first.code === ErrorCodes.InternalError
    ? "The language server reported an internal diagnostic error."
    : "The diagnostic request failed.";
}

function safeErrorName(name: string): string {
  return errorNames.has(name) ? name : "Error";
}

// Error and log prose may contain arbitrary user content, including short values
// that look just like ordinary words. Export classifications, never excerpts.
function sanitizeLogLine(line: string, identities: SupportReportIdentities): string {
  const match = /^(?:\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} )?\[(trace|debug|info|warn|warning|error)\]\s*/iu.exec(line);
  const level = match?.[1]?.toLowerCase() ?? "other";
  const text = line.slice(match?.[0].length ?? 0);
  const category = /diagnostic/iu.test(text) ? "diagnostics"
    : /worker/iu.test(text) ? "worker"
    : /workspace/iu.test(text) ? "workspace"
    : /language server/iu.test(text) ? "server"
    : "other";
  return "[" + level + "] " + category + " <" + identities.id("log-line", text) + ">";
}

function safeFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return "UnknownError";
  const raw = errorCode(error);
  const code = typeof raw === "string" && supportCodes.has(raw) ? raw : diagnosticSystemCode(raw);
  const name = safeErrorName(error.name);
  return code == null ? name : name + " (" + code + ")";
}

function errorCode(error: unknown): string | number | null {
  try {
    if (error == null || typeof error !== "object" || !("code" in error)) return null;
    const code = error.code;
    return typeof code === "string" || typeof code === "number" ? code : null;
  } catch {
    return null;
  }
}

const WORKSPACE_STARTUP_CODES = new Set([
  "AURELIA_SERVER_MODULE_UNAVAILABLE", "AURELIA_SERVER_START_TIMEOUT",
  "AURELIA_WORKSPACE_DISCOVERY_TIMEOUT", "AURELIA_WORKSPACE_STATUS_TIMEOUT",
  "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_WORKER_OUT_OF_MEMORY",
  "EACCES", "EPERM", "ENOENT", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT",
]);

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r?\n/u).length;
}

function safeIdentityKind(kind: string): string {
  return kind.replace(/[^a-z0-9-]/giu, "-").toLowerCase();
}

function stringField(record: Readonly<Record<string, unknown>>, key: string): string | null {
  return typeof record[key] === "string" ? record[key] : null;
}

function deepFreeze<T>(value: T): T {
  if (value == null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
