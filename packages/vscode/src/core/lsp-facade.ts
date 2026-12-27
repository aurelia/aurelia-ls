import type { CancellationToken, Disposable, WorkspaceEdit } from "vscode";
import { withDiscoveryDeadline } from "./editor-read-window.js";
import { activeOwnershipRead } from "./active-template-ownership.js";
import type { EditorRequestTimings } from "./editor-request-timing.js";
import { LSPErrorCodes, type PrepareRenameParams, type RenameParams } from "vscode-languageserver-protocol";
import {
  AureliaProtocolNotification,
  AureliaProtocolRequest,
  type AureliaServerRequests,
  type ActiveFileCheckParams,
  type ActiveFileCheckResponse,
  type NavigationContextParams,
  type NavigationContextResponse,
  type BindingInspectionResponse,
  type CursorReviewParams,
  type AnalysisLimitationsParams,
  type AppProjectSelectionKind,
  type AttributeInterpretationExplanationParams,
  type BindingUncertaintyExplanationParams,
  type BuildProfileParams,
  type BuildProfileResponse,
  type FrameworkReportParams,
  type FrameworkReportResponse,
  type RouterMigrationParams,
  type RouterMigrationResponse,
  type RouterMigrationSitesParams,
  type RouterMigrationSitesResponse,
  type RouterMigrationEditParams,
  type RouterMigrationEditResponse,
  type RenamePreparation,
  type FrameworkCapabilityExplanationParams,
  type ResourceAvailabilityExplanationParams,
  type ResourceInventoryParams,
  type RelatedFileSourcesResponse,
  type EmbeddedValidationRequest,
  type TemplateResourceAvailabilityResponse,
} from "@aurelia-ls/language-server/protocol";
import type { AureliaLanguageClient, AureliaLanguageClientSession } from "../client-core.js";
import type { ClientLogger } from "../log.js";
import {
  createResourceDiscoveryHostControl,
  type ResourceDiscoveryHostControl,
  type ResourceDiscoveryHostFault,
  type ResourceDiscoveryHostRequest,
} from "../resource-discovery-host-control.js";
import type {
  AnalysisLimitationsSnapshot,
  AttributeInterpretationExplanationSnapshot,
  BindingUncertaintyExplanationSnapshot,
  FrameworkCapabilityExplanationSnapshot,
  ProtocolWorkspaceEdit,
  RelatedFilesResponse,
  RenameFromTsResponse,
  ResourceInventorySnapshot,
  ResourceAvailabilityExplanationSnapshot,
  SourceOwnershipSnapshot,
  TemplateResourceAvailabilitySnapshot,
  AnalysisChangedPayload,
  WorkspaceNotificationPayload,
} from "../types.js";

type FacadeRequests = Omit<AureliaServerRequests,
  typeof AureliaProtocolRequest.SupportSnapshot | typeof AureliaProtocolRequest.WorkspaceStatus
> & {
  "textDocument/prepareRename": { params: PrepareRenameParams; response: RenamePreparation | null };
  "textDocument/rename": { params: RenameParams; response: ProtocolWorkspaceEdit | null };
};

type NotificationHandler = (payload: unknown) => void;
type RequestRetryPolicy = "none" | "read-currentness";

const READ_CURRENTNESS_RETRY_LIMIT = 2;

export interface ResourceInventoryOptions {
  readonly workspaceKey?: string;
  readonly includeTypeSurfaces?: boolean;
  readonly projectSelection?: AppProjectSelectionKind;
  readonly projectKey?: string;
}

export interface AnalysisLimitationsOptions {
  readonly workspaceKey?: string;
  readonly projectSelection?: AppProjectSelectionKind;
}

/** Routes custom LSP traffic across the active workspace-owned client sessions. */
export class LspFacade implements Disposable {
  #clients: AureliaLanguageClient;
  #logger: ClientLogger;
  #notificationHandlers = new Map<string, Set<NotificationHandler>>();
  #rawNotificationSubscriptions: Disposable[] = [];
  #sessionSubscription: Disposable;
  #lastResourceInventoryIssues = new Map<string, {
    readonly client: AureliaLanguageClientSession["client"];
    readonly incarnation: number;
    readonly signature: string;
  }>();
  #resourceDiscoveryHostControl: ResourceDiscoveryHostControl | undefined;
  #disposed = false;

  constructor(clients: AureliaLanguageClient, logger: ClientLogger, private readonly timings?: EditorRequestTimings) {
    this.#clients = clients;
    this.#logger = logger.child("lsp");
    this.#sessionSubscription = clients.onDidChangeSessions((sessions) => {
      for (const [workspaceKey, previous] of this.#lastResourceInventoryIssues) {
        if (!sessions.some((session) => session.workspace.key === workspaceKey
          && session.client === previous.client
          && session.incarnation === previous.incarnation)) {
          this.#lastResourceInventoryIssues.delete(workspaceKey);
        }
      }
      this.#rebindNotifications();
    });
    this.#resourceDiscoveryHostControl = createResourceDiscoveryHostControl({
      admittedWorkspaceKeys: () => this.#clients.sessions.map((session) => session.workspace.key),
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      this.#sessionSubscription.dispose();
    } catch (error) {
      this.#logger.warn("session-subscription.dispose.failed", undefined, error);
    }
    this.#disposeRawNotifications();
    this.#notificationHandlers.clear();
    this.#lastResourceInventoryIssues.clear();
    this.#resourceDiscoveryHostControl?.dispose();
    this.#resourceDiscoveryHostControl = undefined;
  }

  onNotification<T>(
    method: string,
    handler: (payload: WorkspaceNotificationPayload<T>) => void,
  ): Disposable {
    let handlers = this.#notificationHandlers.get(method);
    if (handlers == null) {
      handlers = new Set();
      this.#notificationHandlers.set(method, handlers);
    }
    handlers.add(handler as NotificationHandler);
    this.#rebindNotifications();
    return {
      dispose: () => {
        const current = this.#notificationHandlers.get(method);
        current?.delete(handler as NotificationHandler);
        if (current?.size === 0) {
          this.#notificationHandlers.delete(method);
          this.#rebindNotifications();
        }
      },
    };
  }

  async getResourceInventory(
    options: ResourceInventoryOptions = {},
    token?: CancellationToken,
  ): Promise<ResourceInventorySnapshot | null> {
    const sessions = options.workspaceKey == null
      ? this.#clients.sessions
      : this.#clients.sessions.filter((session) => session.workspace.key === options.workspaceKey);
    if (sessions.length === 0) return null;
    const controlRequest: ResourceDiscoveryHostRequest = {
      operation: "inventory",
      workspaceKeys: sessions.map((session) => session.workspace.key),
      includeTypeSurfaces: options.includeTypeSurfaces === true,
    };
    const beforeControl = this.#resourceDiscoveryHostControl;
    const controlOrdinal = beforeControl == null
      ? 0
      : await beforeControl.beforeDispatch(controlRequest, token);
    this.#assertSessionCohortCurrent(sessions, options.workspaceKey);
    const params: ResourceInventoryParams = {
      ...(options.includeTypeSurfaces === true ? { includeTypeSurfaces: true } : {}),
      ...(options.projectSelection == null ? {} : { projectSelection: options.projectSelection }),
      ...(options.projectKey == null ? {} : { projectKey: options.projectKey }),
    };
    const rows = await Promise.all(sessions.map(async (session) => {
      try {
        const response = await this.#sendRequest(
          session,
          AureliaProtocolRequest.ResourceInventory,
          params,
          token,
          "read-currentness",
        );
        // An app inventory can't distinguish a library from an empty workspace.
        // Use the existing admission evidence only for the same generation.
        const status = session.status;
        const counts = response.projects.length === 0 && status != null && status.fingerprint === response.fingerprint
          && status.answer.result === "answered" && status.answer.coverage === "complete"
          ? status.projectAnalysisCounts : undefined;
        return {
          ...session.workspace, status: "ready" as const, response,
          ...(counts && { projectAnalysisCounts: counts }),
        };
      } catch (err) {
        if (err instanceof StaleLanguageClientSessionError || isRequestCancelledError(err)) throw err;
        return { ...session.workspace, status: "error" as const, error: errorMessage(err) };
      }
    }));
    this.#assertSessionCohortCurrent(sessions, options.workspaceKey);
    let snapshot: ResourceInventorySnapshot = { workspaces: rows };
    const afterControl = this.#resourceDiscoveryHostControl;
    if (afterControl != null) {
      afterControl.noteInventory(snapshot.workspaces);
      snapshot = await afterControl.afterResponse(
        controlRequest,
        controlOrdinal,
        resourceInventoryFingerprint(snapshot, options.workspaceKey),
        snapshot,
        applyResourceInventoryHostFault,
        token,
      );
      this.#assertSessionCohortCurrent(sessions, options.workspaceKey);
    }
    this.#logResourceInventoryIssues(snapshot.workspaces);
    return snapshot;
  }

  async getAnalysisLimitations(
    options: AnalysisLimitationsOptions = {},
    token?: CancellationToken,
  ): Promise<AnalysisLimitationsSnapshot | null> {
    const sessions = options.workspaceKey == null
      ? this.#clients.sessions
      : this.#clients.sessions.filter((session) => session.workspace.key === options.workspaceKey);
    if (sessions.length === 0) return null;
    const params: AnalysisLimitationsParams | undefined = options.projectSelection == null
      ? undefined
      : { projectSelection: options.projectSelection };
    const workspaces = await Promise.all(sessions.map(async (session) => {
      try {
        const response = await this.#sendRequest(
          session,
          AureliaProtocolRequest.AnalysisLimitations,
          params,
          token,
          "read-currentness",
        );
        return { ...session.workspace, status: "ready" as const, response };
      } catch (error) {
        if (error instanceof StaleLanguageClientSessionError || isRequestCancelledError(error)) throw error;
        return { ...session.workspace, status: "error" as const, error: errorMessage(error) };
      }
    }));
    this.#assertSessionCohortCurrent(sessions, options.workspaceKey);
    const snapshot: AnalysisLimitationsSnapshot = { workspaces };
    this.#logAnalysisLimitationIssues(snapshot);
    return snapshot;
  }

  async getTemplateResourceAvailability(
    uri: string,
    position: { readonly line: number; readonly character: number },
    projectKey?: string,
    templateResourceScopeIdentityKey?: string,
    token?: CancellationToken,
  ): Promise<TemplateResourceAvailabilitySnapshot | null> {
    const session = this.#sessionForUri(uri);
    if (session == null) return null;
    const controlRequest: ResourceDiscoveryHostRequest = {
      operation: "availability",
      workspaceKeys: [session.workspace.key],
      ...(projectKey == null ? {} : { projectKey }),
    };
    const beforeControl = this.#resourceDiscoveryHostControl;
    const controlOrdinal = beforeControl == null
      ? 0
      : await beforeControl.beforeDispatch(controlRequest, token);
    this.#assertSessionCurrent(session);
    let response = await this.#sendRequest(
      session,
      AureliaProtocolRequest.TemplateResourceAvailability,
      {
        uri,
        position: protocolPosition(position),
        ...(projectKey == null ? {} : { projectKey }),
        ...(templateResourceScopeIdentityKey == null ? {} : { templateResourceScopeIdentityKey }),
      },
      token,
    );
    const afterControl = this.#resourceDiscoveryHostControl;
    if (afterControl != null) {
      afterControl.noteAvailability(session.workspace.key, response.projectSelection);
      response = await afterControl.afterResponse(
        controlRequest,
        controlOrdinal,
        response.fingerprint,
        response,
        (value) => ({ applied: false, value }),
        token,
      );
      this.#assertSessionCurrent(session);
    }
    this.#logTemplateAvailabilityIssues(response, session.workspace.key);
    return { ...response, workspace: session.workspace };
  }

  async getFrameworkCapabilityExplanation(
    params: FrameworkCapabilityExplanationParams,
    token?: CancellationToken,
  ): Promise<FrameworkCapabilityExplanationSnapshot | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    const response = await this.#sendRequest(
      session,
      AureliaProtocolRequest.FrameworkCapabilityExplanation,
      params,
      token,
      "read-currentness",
    );
    return { ...response, workspace: session.workspace };
  }

  async getAttributeInterpretationExplanation(
    params: AttributeInterpretationExplanationParams,
    token?: CancellationToken,
  ): Promise<AttributeInterpretationExplanationSnapshot | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    const response = await this.#sendRequest(
      session,
      AureliaProtocolRequest.AttributeInterpretationExplanation,
      params,
      token,
      "read-currentness",
    );
    return { ...response, workspace: session.workspace };
  }

  async getBindingUncertaintyExplanation(
    params: BindingUncertaintyExplanationParams,
    token?: CancellationToken,
  ): Promise<BindingUncertaintyExplanationSnapshot | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    const response = await this.#sendRequest(
      session,
      AureliaProtocolRequest.BindingUncertaintyExplanation,
      params,
      token,
      "read-currentness",
    );
    return { ...response, workspace: session.workspace };
  }

  async getResourceAvailabilityExplanation(
    workspaceKey: string,
    params: ResourceAvailabilityExplanationParams,
    token?: CancellationToken,
  ): Promise<ResourceAvailabilityExplanationSnapshot | null> {
    const session = this.#clients.sessions.find((candidate) => candidate.workspace.key === workspaceKey);
    const sourceSession = this.#sessionForUri(params.uri);
    if (session == null || sourceSession !== session) return null;
    const response = await this.#sendRequest(
      session,
      AureliaProtocolRequest.ResourceAvailabilityExplanation,
      params,
      token,
      "read-currentness",
    );
    return { ...response, workspace: session.workspace };
  }

  async getRelatedFileSources(
    session: AureliaLanguageClientSession,
    token: CancellationToken,
    previousResultId: string | undefined,
    sourceUris: readonly string[],
  ): Promise<RelatedFileSourcesResponse> {
    return this.#sendRequest(
      session, AureliaProtocolRequest.RelatedFileSources, { previousResultId, sourceUris }, token, "read-currentness",
    );
  }

  async getRelatedFiles(uri: string): Promise<RelatedFilesResponse> {
    const session = this.#sessionForUri(uri);
    if (session == null) return [];
    return this.#sendRequest(
      session,
      AureliaProtocolRequest.RelatedFiles,
      { uri },
      undefined,
      "read-currentness",
    );
  }

  async checkActiveFile(params: ActiveFileCheckParams, token: CancellationToken): Promise<ActiveFileCheckResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    try {
      return await this.#sendRequest(session, AureliaProtocolRequest.CheckActiveFile, params, token, "read-currentness");
    } catch (error) {
      if (isContentModifiedError(error) || error instanceof StaleLanguageClientSessionError) return { status: "stale" };
      throw error;
    }
  }

  async inspectBinding(params: CursorReviewParams, token: CancellationToken): Promise<BindingInspectionResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    try {
      return await this.#sendRequest(session, AureliaProtocolRequest.InspectBinding, params, token, "read-currentness");
    } catch (error) {
      if (isContentModifiedError(error) || error instanceof StaleLanguageClientSessionError) return { status: "stale" };
      throw error;
    }
  }

  async getNavigationContext(params: NavigationContextParams, token: CancellationToken): Promise<NavigationContextResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    try {
      return await this.#sendRequest(session, AureliaProtocolRequest.NavigationContext, params, token, "read-currentness");
    } catch (error) {
      if (isContentModifiedError(error) || error instanceof StaleLanguageClientSessionError) return { status: "stale" };
      throw error;
    }
  }

  async getBuildProfile(params: BuildProfileParams, token?: CancellationToken): Promise<BuildProfileResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    return this.#sendRequest(
      session, AureliaProtocolRequest.BuildProfile, params, token, "read-currentness",
    );
  }

  async getFrameworkReport(params: FrameworkReportParams, token: CancellationToken): Promise<FrameworkReportResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    return this.#sendRequest(
      session, AureliaProtocolRequest.FrameworkReport, params, token, "read-currentness",
    );
  }

  async getRouterMigration(params: RouterMigrationParams, token: CancellationToken): Promise<RouterMigrationResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    try {
      return await this.#sendRequest(
        session, AureliaProtocolRequest.RouterMigration, params, token, "read-currentness",
      );
    } catch (error) {
      if (isContentModifiedError(error) || error instanceof StaleLanguageClientSessionError) return { status: "stale" };
      throw error;
    }
  }

  async getRouterMigrationSites(
    params: RouterMigrationSitesParams, token: CancellationToken,
  ): Promise<RouterMigrationSitesResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    try {
      return await this.#sendRequest(
        session, AureliaProtocolRequest.RouterMigrationSites, params, token, "read-currentness",
      );
    } catch (error) {
      if (isContentModifiedError(error) || error instanceof StaleLanguageClientSessionError) return { status: "stale" };
      throw error;
    }
  }

  /** Discovery is opt-in. A session supplies its own admissible entry documents;
   * the caller cannot send arbitrary project keys or filesystem paths. */
  async getRouterProjects(token: CancellationToken, workspaceKey?: string) {
    const sessions = this.#clients.sessions.filter(session =>
      workspaceKey == null || session.workspace.key === workspaceKey);
    const result = await Promise.all(sessions.map(async session => {
      const { workspace, client, incarnation } = session;
      try {
        const { projects } = await this.#sendRequest(
          session, AureliaProtocolRequest.RouterProjects, {}, token, "read-currentness",
        );
        return { workspace, client, incarnation, projects, failed: false };
      } catch (error) {
        if (error instanceof StaleLanguageClientSessionError || isRequestCancelledError(error)) throw error;
        return { workspace, client, incarnation, projects: [], failed: true };
      }
    }));
    this.#assertSessionCohortCurrent(sessions, workspaceKey);
    return result;
  }

  async getRouterMigrationEdit(
    params: RouterMigrationEditParams, token: CancellationToken,
  ): Promise<RouterMigrationEditResponse | null> {
    const session = this.#sessionForUri(params.uri);
    if (session == null) return null;
    try {
      return await this.#sendRequest(
        session, AureliaProtocolRequest.RouterMigrationEdit, params, token, "read-currentness",
      );
    } catch (error) {
      if (isContentModifiedError(error) || error instanceof StaleLanguageClientSessionError) return { status: "stale" };
      throw error;
    }
  }

  async getSourceOwnership(
    uri: string,
    token?: CancellationToken,
    embeddedValidation?: EmbeddedValidationRequest,
  ): Promise<SourceOwnershipSnapshot | null> {
    const session = this.#sessionForUri(uri);
    if (session == null) return null;
    const response = await this.#sendRequest(
      session,
      AureliaProtocolRequest.SourceOwnership,
      embeddedValidation == null ? { uri } : { uri, embeddedValidation },
      token,
      "read-currentness",
    );
    const normalized: SourceOwnershipSnapshot = {
      ...response,
      templateOwned: response.templateOwned === true,
      workspace: session.workspace,
    };
    return normalized;
  }

  async renameFromTs(
    uri: string,
    position: { line: number; character: number },
    newName: string | undefined,
    token?: CancellationToken,
    documentVersion?: number,
  ): Promise<RenameFromTsResponse> {
    const session = this.#sessionForUri(uri);
    if (session == null) {
      return {
        status: "blocked",
        reason: "workspace-unowned",
        message: "No active Aurelia workspace owns this TypeScript document.",
      };
    }
    try {
      const response = await this.#sendRequest(
        session,
        AureliaProtocolRequest.RenameFromTypeScript,
        { uri, position: protocolPosition(position), ...(newName == null ? {} : { newName }), ...(documentVersion == null ? {} : { documentVersion }) },
        token,
      );
      return response ?? {
        status: "blocked",
        reason: "empty-response",
        message: "Aurelia cross-domain rename returned no status.",
      };
    } catch (err) {
      // #sendRequest records the failure without the name or refusal text.
      return {
        status: "blocked",
        reason: "request-failed",
        message: `Aurelia cross-domain rename request failed: ${errorMessage(err)}`,
      };
    }
  }

  async prepareTemplateRename(uri: string, position: { line: number; character: number }, token: CancellationToken) {
    const session = this.#sessionForUri(uri);
    if (!session) return null;
    return this.#sendRequest(session, "textDocument/prepareRename",
      { textDocument: { uri }, position: protocolPosition(position) }, token);
  }

  async renameTemplate(uri: string, position: { line: number; character: number }, newName: string, token: CancellationToken) {
    const session = this.#sessionForUri(uri);
    if (!session) return null;
    return this.#sendRequest(session, "textDocument/rename",
      { textDocument: { uri }, position: protocolPosition(position), newName }, token);
  }

  async convertWorkspaceEdit(
    session: AureliaLanguageClientSession,
    workspaceEdit: ProtocolWorkspaceEdit,
    token: CancellationToken,
  ): Promise<WorkspaceEdit | undefined> {
    this.#assertSessionCurrent(session);
    const edit = await session.client.protocol2CodeConverter.asWorkspaceEdit(workspaceEdit, token);
    this.#assertSessionCurrent(session);
    return edit;
  }

  onAnalysisChanged(
    handler: (payload: WorkspaceNotificationPayload<AnalysisChangedPayload>) => void,
  ): Disposable {
    return this.onNotification(AureliaProtocolNotification.AnalysisChanged, handler);
  }

  #sessionForUri(uri: string): AureliaLanguageClientSession | undefined {
    return this.#clients.sessionForUri(uri);
  }

  #logResourceInventoryIssues(workspaces: ResourceInventorySnapshot["workspaces"]): void {
    for (const workspace of workspaces) {
      if (workspace.status === "error") {
        // #sendRequest already recorded the transport exception with workspace
        // context before it was conserved as an error row.
        this.#lastResourceInventoryIssues.delete(workspace.key);
        continue;
      }
      const issues: Record<string, unknown>[] = [];
      let hasFailure = false;
      for (const project of workspace.response.projects) {
        if (project.status === "error") {
          hasFailure = true;
          issues.push({
            workspace: workspace.key,
            project: project.project.projectKey,
            status: project.status,
            message: project.message,
          });
          continue;
        }
        if (
          project.answer.result === "answered"
          && project.answer.coverage === "complete"
          && !resourceCompletenessHasIssue(project.completeness)
        ) {
          continue;
        }
        hasFailure ||= project.answer.result !== "answered";
        issues.push({
          workspace: workspace.key,
          project: project.project.projectKey,
          result: project.answer.result,
          coverage: project.answer.coverage,
          summary: project.answer.summary,
          completeness: project.completeness,
        });
      }
      const session = this.#clients.sessions.find((candidate) => candidate.workspace.key === workspace.key);
      if (issues.length === 0 || hasFailure || session == null) {
        // A healthy (even partial) observation or any failure ends suppression.
        // Keep every actual failure visible, including repeated identical ones.
        this.#lastResourceInventoryIssues.delete(workspace.key);
      } else {
        // Retain only the last successful warning state per active workspace.
        // Semantic fingerprints and resource rows do not describe a new issue.
        const signature = JSON.stringify(issues);
        const previous = this.#lastResourceInventoryIssues.get(workspace.key);
        if (previous?.client === session.client
          && previous.incarnation === session.incarnation
          && previous.signature === signature) continue;
        this.#lastResourceInventoryIssues.set(workspace.key, {
          client: session.client,
          incarnation: session.incarnation,
          signature,
        });
      }
      for (const issue of issues) this.#logger.warn("resource-inventory.project.issue", issue);
    }
  }

  #logAnalysisLimitationIssues(snapshot: AnalysisLimitationsSnapshot): void {
    for (const workspace of snapshot.workspaces) {
      if (workspace.status === "error") continue;
      for (const project of workspace.response.projects) {
        if (project.status === "error") {
          this.#logger.warn("analysis-limitations.project.issue", {
            workspace: workspace.key,
            project: project.projectKey,
            message: project.message,
          });
          continue;
        }
        if (project.answer.result === "answered") continue;
        this.#logger.warn("analysis-limitations.project.issue", {
          workspace: workspace.key,
          project: project.projectKey,
          result: project.answer.result,
          coverage: project.answer.coverage,
          summary: project.answer.summary,
        });
      }
    }
  }

  #logTemplateAvailabilityIssues(
    response: TemplateResourceAvailabilityResponse,
    workspaceKey: string,
  ): void {
    const selection = response.projectSelection;
    if (selection.status !== "exact") return;
    if (
      selection.answer.result === "answered"
      && selection.answer.coverage === "complete"
      && !resourceCompletenessHasIssue(selection.completeness)
    ) {
      return;
    }
    this.#logger.warn("template-resource-availability.issue", {
      workspace: workspaceKey,
      project: selection.project.projectKey,
      result: selection.answer.result,
      coverage: selection.answer.coverage,
      summary: selection.answer.summary,
      completeness: selection.completeness,
    });
  }

  #sendRequest<M extends keyof FacadeRequests>(
    session: AureliaLanguageClientSession,
    method: M,
    params: FacadeRequests[M]["params"],
    token?: CancellationToken,
    retryPolicy: RequestRetryPolicy = "none",
  ): Promise<FacadeRequests[M]["response"]> {
    const request = () => this.#sendWithRetry(session, method, params, token, retryPolicy);
    const send = method === AureliaProtocolRequest.RelatedFileSources || method === AureliaProtocolRequest.SourceOwnership
      ? () => withDiscoveryDeadline(request)
      : request;
    return this.timings ? this.timings.facade(session.workspace.uri, method, token, send) : send();
  }

  async #sendWithRetry<M extends keyof FacadeRequests>(
    session: AureliaLanguageClientSession,
    method: M,
    params: FacadeRequests[M]["params"],
    token: CancellationToken | undefined,
    retryPolicy: RequestRetryPolicy,
  ): Promise<FacadeRequests[M]["response"]> {
    type Response = FacadeRequests[M]["response"];
    // Both the RPC error and its data can carry authored names and locations.
    // Preserve the original for the rename UI, not the output channel.
    const rename = method === "textDocument/prepareRename" || method === "textDocument/rename"
      || method === AureliaProtocolRequest.RenameFromTypeScript;
    const context = rename ? { method } : { method, workspace: session.workspace.uri };
    const owner = method === AureliaProtocolRequest.SourceOwnership ? activeOwnershipRead(params, token) : undefined;
    for (let attempt = 0; ; attempt += 1) {
      this.#assertSessionCurrent(session);
      const started = performance.now();
      this.#logger.debug("request", {
        ...context,
        hasParams: params != null,
        attempt: attempt + 1,
      });
      try {
        // String-method requests are variadic: a trailing undefined is serialized
        // as a second positional parameter and displaces the server's token.
        // Keep the params slot even when absent: custom handlers take (params, token).
        const result = token == null
          ? await session.client.sendRequest<Response>(method, params)
          : await session.client.sendRequest<Response>(method, params, token);
        this.#assertSessionCurrent(session);
        this.#logger.debug("response", {
          ...context,
          durationMs: Math.round((performance.now() - started) * 10) / 10,
          attempt: attempt + 1,
        });
        return result;
      } catch (error) {
        if (!this.#sessionIsCurrent(session)) {
          throw new StaleLanguageClientSessionError(session, method);
        }
        const requestCancelled = isRequestCancelledError(error);
        if (
          retryPolicy === "read-currentness"
          && attempt + (owner?.yielded ? 1 : 0) < READ_CURRENTNESS_RETRY_LIMIT
          && !token?.isCancellationRequested
          && (isContentModifiedError(error) || requestCancelled)
        ) {
          this.#logger.debug("request.retry", {
            ...context,
            attempt: attempt + 2,
            reason: requestCancelled ? "request-cancelled" : "content-modified",
          });
          continue;
        }
        if (requestCancelled && token?.isCancellationRequested) {
          this.#logger.debug("request.cancelled", {
            ...context,
            durationMs: Math.round((performance.now() - started) * 10) / 10,
            attempt: attempt + 1,
          });
          throw error;
        }
        const failure = {
          ...context,
          durationMs: Math.round((performance.now() - started) * 10) / 10,
          attempt: attempt + 1,
        };
        if (rename) this.#logger.warn("request.failed", { ...failure, reason: renameFailureKind(error) });
        else this.#logger.warn("request.failed", failure, error);
        throw error;
      }
    }
  }

  #sessionIsCurrent(session: AureliaLanguageClientSession): boolean {
    return this.#clients.sessions.some((candidate) =>
      candidate.workspace.key === session.workspace.key
      && candidate.client === session.client
      && candidate.incarnation === session.incarnation
    );
  }

  #assertSessionCurrent(session: AureliaLanguageClientSession): void {
    if (!this.#sessionIsCurrent(session)) {
      throw new StaleLanguageClientSessionError(session);
    }
  }

  #assertSessionCohortCurrent(
    expected: readonly AureliaLanguageClientSession[],
    workspaceKey: string | undefined,
  ): void {
    const current = workspaceKey == null
      ? this.#clients.sessions
      : this.#clients.sessions.filter((session) => session.workspace.key === workspaceKey);
    if (
      current.length !== expected.length
      || expected.some((session) => !current.some((candidate) =>
        candidate.workspace.key === session.workspace.key
        && candidate.client === session.client
        && candidate.incarnation === session.incarnation
      ))
    ) {
      throw new StaleLanguageClientSessionError(expected[0]);
    }
  }

  #rebindNotifications(): void {
    this.#disposeRawNotifications();
    if (this.#disposed) return;
    for (const session of this.#clients.sessions) {
      for (const [method, handlers] of this.#notificationHandlers) {
        if (handlers.size === 0) continue;
        this.#rawNotificationSubscriptions.push(session.client.onNotification(method, (payload: unknown) => {
          if (!this.#sessionIsCurrent(session)) return;
          if (method === AureliaProtocolNotification.AnalysisChanged) {
            if (!isAnalysisChangedPayload(payload)) return;
            if (payload.changeKind === "topology") {
              void this.#dispatchSettledTopologyNotification(method, payload, session);
              return;
            }
          }
          const enriched = workspaceNotificationPayload(payload, session);
          for (const handler of [...(this.#notificationHandlers.get(method) ?? [])]) {
            handler(enriched);
          }
        }));
      }
    }
  }

  async #dispatchSettledTopologyNotification(
    method: string,
    payload: AnalysisChangedPayload,
    observedSession: AureliaLanguageClientSession,
  ): Promise<void> {
    try {
      const retained = await this.#clients.reconfirmSessionTopology(observedSession, payload);
      if (!retained || this.#disposed) return;
      const current = this.#clients.sessions.find((session) =>
        session.workspace.key === observedSession.workspace.key
        && session.client === observedSession.client
      );
      if (current == null) return;
      const enriched = workspaceNotificationPayload(payload, current);
      for (const handler of [...(this.#notificationHandlers.get(method) ?? [])]) {
        handler(enriched);
      }
    } catch (error) {
      this.#logger.warn("topology-reconfirmation.failed", {
        workspace: observedSession.workspace.uri,
        fingerprint: payload.fingerprint,
      }, error);
    }
  }

  #disposeRawNotifications(): void {
    for (const subscription of this.#rawNotificationSubscriptions.splice(0)) {
      try {
        subscription.dispose();
      } catch (error) {
        this.#logger.warn("raw-notification.dispose.failed", undefined, error);
      }
    }
  }
}

function resourceInventoryFingerprint(
  snapshot: ResourceInventorySnapshot,
  workspaceKey: string | undefined,
): string | null {
  if (workspaceKey == null) {
    if (snapshot.workspaces.length !== 1) return null;
    const [workspace] = snapshot.workspaces;
    return workspace?.status === "ready" ? workspace.response.fingerprint : null;
  }
  const fingerprints = snapshot.workspaces.flatMap((workspace) =>
    workspace.status === "ready" && workspace.key === workspaceKey
      ? [workspace.response.fingerprint]
      : []
  );
  return fingerprints.length === 1 ? fingerprints[0]! : null;
}

function applyResourceInventoryHostFault(
  snapshot: ResourceInventorySnapshot,
  fault: ResourceDiscoveryHostFault,
): { readonly applied: boolean; readonly value: ResourceInventorySnapshot } {
  let applied = false;
  const message = `Resource discovery host control ${fault.stableCode}.`;
  const workspaces = snapshot.workspaces.map((workspace) => {
    if (fault.effect === "newest-error-once") {
      if (workspace.key !== fault.workspaceKey || workspace.status !== "ready") return workspace;
      applied = true;
      return {
        key: workspace.key,
        name: workspace.name,
        uri: workspace.uri,
        status: "error" as const,
        error: message,
      };
    }
    if (workspace.status !== "ready") return workspace;
    if (fault.effect === "project-error-once" && workspace.key !== fault.workspaceKey) return workspace;
    const projects = workspace.response.projects.map((project) => {
      if (project.status !== "ready") return project;
      if (fault.effect === "project-error-once" && project.project.projectKey !== fault.projectKey) return project;
      applied = true;
      return {
        status: "error" as const,
        project: project.project,
        message,
      };
    });
    return { ...workspace, response: { ...workspace.response, projects } };
  });
  return { applied, value: { workspaces } };
}

function protocolPosition(position: { readonly line: number; readonly character: number }): {
  readonly line: number;
  readonly character: number;
} {
  return { line: position.line, character: position.character };
}

function resourceCompletenessHasIssue(completeness: {
  readonly unnamedDefinitions: number;
  readonly unresolvedModules: number;
  readonly openVisibility: number;
}): boolean {
  return completeness.unnamedDefinitions > 0
    || completeness.unresolvedModules > 0
    || completeness.openVisibility > 0;
}

function isAnalysisChangedPayload(value: unknown): value is AnalysisChangedPayload {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  if (typeof payload["fingerprint"] !== "string") return false;
  if (payload["changeKind"] === "topology") return true;
  return payload["changeKind"] === "source-text"
    && Array.isArray(payload["changedSourceUris"])
    && payload["changedSourceUris"].every((uri): uri is string => typeof uri === "string");
}

function workspaceNotificationPayload(
  payload: unknown,
  session: AureliaLanguageClientSession,
): unknown {
  if (payload != null && typeof payload === "object" && !Array.isArray(payload)) {
    return { ...(payload as Record<string, unknown>), workspace: session.workspace };
  }
  return { value: payload, workspace: session.workspace };
}

class StaleLanguageClientSessionError extends Error {
  constructor(session?: AureliaLanguageClientSession, method?: string) {
    super(
      `Aurelia workspace session changed${method == null ? "" : ` during ${method}`}`
      + `${session == null ? "" : ` for ${session.workspace.uri}`}; retry the operation.`,
    );
    this.name = "StaleLanguageClientSessionError";
  }
}

function requestErrorCode(error: unknown): unknown {
  try {
    return error != null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function renameFailureKind(error: unknown): string {
  switch (requestErrorCode(error)) {
    case LSPErrorCodes.RequestFailed: return "request-failed";
    case LSPErrorCodes.RequestCancelled: return "request-cancelled";
    case LSPErrorCodes.ServerCancelled: return "server-cancelled";
    case LSPErrorCodes.ContentModified: return "content-modified";
    default: return "other";
  }
}

export function isContentModifiedError(error: unknown): boolean {
  return requestErrorCode(error) === LSPErrorCodes.ContentModified;
}

export function isRequestCancelledError(error: unknown): boolean {
  return requestErrorCode(error) === LSPErrorCodes.RequestCancelled;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
