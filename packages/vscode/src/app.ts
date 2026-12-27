import type {
  CancellationTokenSource,
  Disposable,
  ExtensionContext,
  LogOutputChannel,
  TextDocument,
} from "vscode";
import type { AureliaLanguageClient } from "./client-core.js";
import type { ClientLogger } from "./log.js";
import type { VscodeApi } from "./vscode-api.js";
import { createClientContext, type ClientContext } from "./core/context.js";
import { ActiveTemplateOwnership } from "./core/active-template-ownership.js";
import { INITIAL_CONTEXT_READINESS_TIMEOUT_MS, settlesBeforeDeadline, untilContextCancellation } from "./core/context-readiness.js";
import { ErrorReporter } from "./core/errors.js";
import type { ClientFeature } from "./core/feature.js";
import { LspFacade } from "./core/lsp-facade.js";
import { sourceOwnershipTemplateOwned, type SourceOwnershipSnapshot } from "./types.js";
import { sameDocumentUri } from "./core/uri-identity.js";
import {
  isTemplateLanguageId,
  OwnedTemplateLanguageController,
} from "./template-language.js";
import { emitWorkerRestartContextObservation } from "./worker-restart-host-control.js";
import type { SupportReportService } from "./support-report.js";

const INITIAL_CONTEXT_RETRY_DELAY_MS = 1_000;
const INITIAL_PROVIDER_GRACE_MS = 6_000;

/** Owns feature contributions even when extension teardown races an asynchronous feature activation. */
class FeatureActivationScope implements Disposable {
  readonly #logger: ClientLogger;
  #contributions: Disposable[] = [];
  #open = true;

  constructor(logger: ClientLogger) {
    this.#logger = logger;
  }

  get isOpen(): boolean {
    return this.#open;
  }

  readonly own = <T extends Disposable>(contribution: T): T => {
    if (this.#open) {
      this.#contributions.push(contribution);
    } else {
      disposeOwned(this.#logger, "late feature contribution", [contribution]);
    }
    return contribution;
  };

  dispose(): void {
    if (!this.#open) return;
    this.#open = false;
    const contributions = this.#contributions;
    this.#contributions = [];
    disposeOwned(this.#logger, "feature contributions", [...contributions].reverse());
  }
}

export interface ClientAppServices {
  readonly vscode: VscodeApi;
  /** Non-owning logger view over outputChannel. */
  readonly logger: ClientLogger;
  /** Root output resource owned by ClientApp. */
  readonly outputChannel: LogOutputChannel;
  readonly languageClient: AureliaLanguageClient;
  readonly supportReport?: SupportReportService;
  readonly features: readonly ClientFeature[];
}

interface WorkspaceAnalysisVersion {
  readonly sequence: number;
  readonly fingerprint: string;
}

/** Owns the single extension-lifetime composition of client contributions. */
export class ClientApp {
  readonly #extension: ExtensionContext;
  readonly #services: ClientAppServices;
  #ctx: ClientContext | null = null;
  #lsp: LspFacade | null = null;
  #templateLanguage: OwnedTemplateLanguageController | null = null;
  #subscriptions: readonly Disposable[] = [];
  #featureActivation: FeatureActivationScope | null = null;
  #contextTransition: Promise<void> = Promise.resolve();
  #contextCommit: Promise<void> = Promise.resolve();
  #contextCancellation: CancellationTokenSource | null = null;
  #contextReadinessRetry: ReturnType<typeof setTimeout> | null = null;
  readonly #ownershipReadinessChecked = new WeakMap<object, number>();
  #contextRequest = 0;
  #analysisSequence = 0;
  readonly #analysisVersions = new Map<string, WorkspaceAnalysisVersion>();
  #activationStarted = false;
  #releaseActivation: (() => void) | null = null;
  #deactivation: Promise<void> | null = null;

  constructor(extension: ExtensionContext, services: ClientAppServices) {
    this.#extension = extension;
    this.#services = services;
  }

  get ctx(): ClientContext | null {
    return this.#ctx;
  }

  async activate(): Promise<void> {
    if (this.#activationStarted) {
      throw new Error("Aurelia client application activation may run only once.");
    }
    this.#activationStarted = true;

    const { vscode, logger, languageClient, supportReport, features } = this.#services;
    const errors = new ErrorReporter(logger, vscode);
    try {
      await setClientContextKeys(vscode, false, false, false, null);
      if (this.#deactivation != null) return;

      const lsp = new LspFacade(languageClient, logger, supportReport?.requestTimings);
      this.#lsp = lsp;
      const ctx = createClientContext({
        extension: this.#extension,
        vscode,
        logger,
        errors,
        languageClient,
        lsp,
        ...(supportReport == null ? {} : { supportReport }),
      });
      this.#ctx = ctx;

      const templateLanguage = new OwnedTemplateLanguageController(ctx);
      this.#templateLanguage = templateLanguage;

      this.#subscriptions = this.#registerStateListeners(ctx);
      // Start with neutral ownership. The same listeners handle the first
      // confirmed session and every later change of workspace ownership.
      void this.#queueContextTransition(ctx);
      await this.#awaitInitialContextReadiness(ctx);
      if (this.#ctx !== ctx || this.#deactivation != null) return;
      templateLanguage.start();
      const featureActivation = new FeatureActivationScope(ctx.logger);
      this.#featureActivation = featureActivation;
      await activateFeatures(ctx, features, featureActivation);
      if (this.#ctx !== ctx || this.#deactivation != null) return;

      // Returning before provider registration loses the very first native
      // completion: VS Code does not replay it. But the workbench also waits
      // for activate() before dispatching Create Support Report. Give the
      // first session one bounded head start, not a deadline per folder.
      const firstSessionOrStop = new Promise<void>(resolve => { this.#releaseActivation = resolve; });
      const discovery = languageClient.start(this.#extension).catch((error: unknown) => {
        if (this.#ctx === ctx) logger.error("[client] workspace discovery failed", undefined, error);
      });
      try {
        await settlesBeforeDeadline(Promise.race([discovery, firstSessionOrStop]), INITIAL_PROVIDER_GRACE_MS);
      } finally {
        // Expiry releases commands only. The manager still owns admission,
        // cancellation and the eventual publication of each workspace.
        this.#releaseActivation = null;
      }
    } catch (error) {
      this.#deactivation ??= this.#deactivate(error);
      await this.#deactivation;
      throw error;
    }
  }

  deactivate(): Promise<void> {
    return this.#deactivation ??= this.#deactivate(null);
  }

  #registerStateListeners(ctx: ClientContext): readonly Disposable[] {
    const synchronizeContext = () => {
      void this.#queueContextTransition(ctx);
    };
    const synchronizeActiveDocumentContext = (document: TextDocument) => {
      const activeDocument = ctx.vscode.window.activeTextEditor?.document;
      if (activeDocument == null || !sameDocumentUri(ctx.vscode, activeDocument.uri, document.uri)) return;
      synchronizeContext();
    };
    const subscriptions: Disposable[] = [];
    try {
      subscriptions.push(ctx.languageClient.onDidChangeSessions(() => {
        if (ctx.languageClient.hasSessions) this.#releaseActivation?.();
        const activeWorkspaceKeys = new Set(
          ctx.languageClient.sessions.map((session) => session.workspace.key),
        );
        for (const workspaceKey of this.#analysisVersions.keys()) {
          if (!activeWorkspaceKeys.has(workspaceKey)) this.#analysisVersions.delete(workspaceKey);
        }
        synchronizeContext();
      }));
      subscriptions.push(ctx.vscode.window.onDidChangeActiveTextEditor(synchronizeContext));
      // VS Code closes and reopens a document when its language mode changes.
      // Re-prove the durable template context for that active document.
      subscriptions.push(ctx.vscode.workspace.onDidOpenTextDocument(synchronizeActiveDocumentContext));
      subscriptions.push(ctx.vscode.workspace.onDidCloseTextDocument(synchronizeActiveDocumentContext));
      subscriptions.push(ctx.lsp.onAnalysisChanged((payload) => {
        this.#analysisVersions.set(payload.workspace.key, {
          sequence: ++this.#analysisSequence,
          fingerprint: payload.fingerprint,
        });
        const document = ctx.vscode.window.activeTextEditor?.document;
        const session = document == null ? undefined : ctx.languageClient.sessionForUri(document.uri);
        if (session?.workspace.key === payload.workspace.key) {
          void this.#queueContextTransition(ctx);
        }
      }));
      subscriptions.push(ctx.vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration("aurelia.activationMode")) return;
        void ctx.errors.capture("configuration.activationMode", async () => {
          await ctx.languageClient.reconcile({ reconfirmExisting: true });
          await this.#queueContextTransition(ctx);
        }, { notify: false });
      }));
      return subscriptions;
    } catch (error) {
      disposeOwned(ctx.logger, "partially registered client subscriptions", subscriptions.reverse());
      throw error;
    }
  }

  #queueContextTransition(ctx: ClientContext, retry = false, replaces?: symbol): Promise<void> {
    const request = ++this.#contextRequest;
    this.#cancelContextRequest();
    const cancellation = new ctx.vscode.CancellationTokenSource();
    this.#contextCancellation = cancellation;
    const transition = this.#resolveContextTransition(ctx, request, cancellation, retry, replaces);
    const settled = transition.catch((error) => {
      if (this.#ctx !== ctx && isContextCancellation(error)) return;
      ctx.logger.warn(`[client] context transition failed: ${errorMessage(error)}`);
    }).finally(() => {
      if (this.#contextCancellation === cancellation) {
        this.#contextCancellation = null;
      }
      cancellation.dispose();
    });
    this.#contextTransition = Promise.all([this.#contextTransition, settled]).then(() => undefined);
    return transition;
  }

  async #awaitInitialContextReadiness(ctx: ClientContext): Promise<void> {
    const deadline = Date.now() + INITIAL_CONTEXT_READINESS_TIMEOUT_MS;
    while (this.#ctx === ctx) {
      const request = this.#contextRequest;
      const transition = this.#contextTransition;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || !await settlesBeforeDeadline(transition, remaining)) {
        ctx.logger.warn(
          `[client] initial document context did not settle within ${INITIAL_CONTEXT_READINESS_TIMEOUT_MS}ms; `
          + "activating features without assuming ownership",
        );
        this.#cancelContextRequest();
        this.#scheduleContextReadinessRetry(ctx, this.#contextRequest);
        return;
      }
      if (request === this.#contextRequest && transition === this.#contextTransition) {
        return;
      }
    }
  }

  #scheduleContextReadinessRetry(ctx: ClientContext, request: number, replaces?: symbol): void {
    if (this.#contextReadinessRetry != null) return;
    this.#contextReadinessRetry = setTimeout(() => {
      this.#contextReadinessRetry = null;
      if (this.#ctx === ctx && this.#contextRequest === request) {
        void this.#queueContextTransition(ctx, true, replaces);
      }
    }, INITIAL_CONTEXT_RETRY_DELAY_MS);
  }

  async #resolveContextTransition(
    ctx: ClientContext,
    request: number,
    cancellation: CancellationTokenSource,
    retry: boolean,
    replaces?: symbol,
  ): Promise<void> {
    const active = ctx.languageClient.hasSessions;
    const document = ctx.vscode.window.activeTextEditor?.document;
    const uri = document?.uri.toString() ?? null;
    const languageId = document?.languageId ?? null;
    const session = document == null ? undefined : ctx.languageClient.sessionForUri(document.uri);
    const workspaceKey = session?.workspace.key ?? null;
    const analysisVersion = workspaceKey == null
      ? null
      : this.#analysisVersions.get(workspaceKey) ?? null;
    let ownership: SourceOwnershipSnapshot | null = null;
    let activeRead: ActiveTemplateOwnership | undefined;
    if (uri != null && document != null && session != null) {
      // Never carry a positive answer from a previous editor or semantic generation while
      // the exact server-owned answer for this document is still in flight.
      await this.#queueContextCommit(
        ctx,
        request,
        uri,
        languageId,
        session.client,
        session.workspace.key,
        session.incarnation,
        active,
        false,
        false,
      );
      if (!this.#contextRequestIsCurrent(
        ctx,
        request,
        uri,
        languageId,
        session.client,
        session.incarnation,
      )) return;
      // The first real session may arrive after activation. Give each
      // incarnation one startup retry, not a deadline on every read. A busy
      // server may still answer the retry or a later edit; a newer request,
      // editor, incarnation or shutdown can still revoke that answer.
      const needsReadiness = !retry && this.#featureActivation != null
        && this.#ownershipReadinessChecked.get(session.client) !== session.incarnation;
      const deadline = !needsReadiness ? null : setTimeout(() => {
        if (this.#contextCancellation !== cancellation || this.#ctx !== ctx) return;
        this.#ownershipReadinessChecked.set(session.client, session.incarnation);
        const waitingFor = activeRead?.waitingFor;
        this.#cancelContextRequest();
        this.#scheduleContextReadinessRetry(ctx, request, activeRead?.turn);
        ctx.logger.warn("[client] initial document ownership timed out; retrying once"
          + (waitingFor ? ` (paused to let this template's ${waitingFor} request finish first)` : ""));
      }, INITIAL_CONTEXT_READINESS_TIMEOUT_MS);
      try {
        activeRead = new ActiveTemplateOwnership(document, cancellation.token, needsReadiness, replaces);
        ownership = await untilContextCancellation(
          activeRead.run(() => ctx.lsp.getSourceOwnership(uri, cancellation.token)),
          cancellation.token,
        );
        if (this.#contextCancellation === cancellation) {
          this.#ownershipReadinessChecked.set(session.client, session.incarnation);
        }
      } catch (error) {
        if (!cancellation.token.isCancellationRequested) {
          ctx.logger.warn(`[client] source ownership unavailable for ${uri}: ${errorMessage(error)}`);
        }
      } finally {
        if (deadline != null) clearTimeout(deadline);
      }
    }

    if (!this.#contextRequestIsCurrent(
      ctx,
      request,
      uri,
      languageId,
      session?.client,
      session?.incarnation ?? null,
    )) return;
    const latestAnalysis = workspaceKey == null
      ? null
      : this.#analysisVersions.get(workspaceKey) ?? null;
    if (
      ownership != null
      && latestAnalysis != null
      && latestAnalysis.sequence !== analysisVersion?.sequence
      && latestAnalysis.fingerprint !== ownership.fingerprint
    ) {
      void this.#queueContextTransition(ctx);
      return;
    }

    const documentOwned = ownership != null
      && uri != null
      && workspaceKey != null
      && ownership.workspace.key === workspaceKey
      && sameDocumentUri(ctx.vscode, ownership.sourceUri, uri)
      && ownership.owners.length > 0;
    const templateOwned = documentOwned
      && ownership != null
      && sourceOwnershipTemplateOwned(ownership);
    await this.#queueContextCommit(
      ctx,
      request,
      uri,
      languageId,
      session?.client,
      session?.workspace.key ?? null,
      session?.incarnation ?? null,
      active,
      documentOwned,
      templateOwned,
      activeRead,
    );
    // The facade has finished: a queued commit can still cross an input.
    // Give that narrow race one fresh read, never another readiness timer.
    if (!retry && activeRead?.superseded && this.#contextRequestIsCurrent(
      ctx, request, uri, languageId, session?.client, session?.incarnation ?? null,
    )) void this.#queueContextTransition(ctx, true);
  }

  #queueContextCommit(
    ctx: ClientContext,
    request: number,
    uri: string | null,
    languageId: string | null,
    sessionClient: unknown,
    workspaceKey: string | null,
    incarnation: number | null,
    active: boolean,
    documentOwned: boolean,
    templateOwned: boolean,
    read?: ActiveTemplateOwnership,
  ): Promise<void> {
    const commit = this.#contextCommit.then(async () => {
      if (!this.#contextRequestIsCurrent(ctx, request, uri, languageId, sessionClient, incarnation)
        || read?.superseded) return;
      await setClientContextKeys(ctx.vscode, active, documentOwned, templateOwned, languageId);
      if (!this.#contextRequestIsCurrent(ctx, request, uri, languageId, sessionClient, incarnation)
        || read?.superseded) {
        const currentLanguageId = ctx.vscode.window.activeTextEditor?.document.languageId ?? null;
        await setClientContextKeys(
          ctx.vscode,
          ctx.languageClient.hasSessions,
          false,
          false,
          currentLanguageId,
        );
        return;
      }
      emitWorkerRestartContextObservation({
        active,
        documentOwned,
        templateOwned,
        languageId,
        workspaceKey,
        incarnation,
      });
    });
    this.#contextCommit = commit.catch((error) => {
      if (this.#ctx !== ctx && isContextCancellation(error)) return;
      ctx.logger.warn(`[client] context commit failed: ${errorMessage(error)}`);
    });
    return commit;
  }

  #contextRequestIsCurrent(
    ctx: ClientContext,
    request: number,
    uri: string | null,
    languageId: string | null,
    sessionClient: unknown,
    incarnation: number | null,
  ): boolean {
    if (request !== this.#contextRequest || this.#ctx !== ctx) return false;
    const document = ctx.vscode.window.activeTextEditor?.document;
    const currentUri = document?.uri.toString() ?? null;
    if (currentUri !== uri) return false;
    if ((document?.languageId ?? null) !== languageId) return false;
    const currentSession = document == null ? undefined : ctx.languageClient.sessionForUri(document.uri);
    return currentSession?.client === sessionClient
      && (currentSession?.incarnation ?? null) === incarnation;
  }

  #cancelContextRequest(): void {
    const cancellation = this.#contextCancellation;
    this.#contextCancellation = null;
    if (cancellation == null) return;
    cancellation.cancel();
    cancellation.dispose();
  }

  async #deactivate(activationError: unknown): Promise<void> {
    const { vscode, logger, languageClient } = this.#services;
    this.#ctx = null;
    this.#releaseActivation?.();
    this.#contextRequest += 1;
    this.#cancelContextRequest();
    if (this.#contextReadinessRetry != null) {
      clearTimeout(this.#contextReadinessRetry);
      this.#contextReadinessRetry = null;
    }

    disposeOwned(logger, "client subscriptions", [...this.#subscriptions].reverse());
    this.#subscriptions = [];
    this.#analysisVersions.clear();
    const templateLanguage = this.#templateLanguage;
    this.#templateLanguage = null;
    // Cancel template reads and withdraw consumers before stopping the
    // manager. Waiting here can deadlock on a request to that same server,
    // or let another folder publish a client during teardown.
    const restored = templateLanguage?.disposeAsync().catch((error: unknown) => {
      logger.error("[client] template language restoration failed", undefined, error);
    });
    const featureActivation = this.#featureActivation;
    this.#featureActivation = null;
    featureActivation?.dispose();
    disposeOwned(logger, "LSP facade", this.#lsp == null ? [] : [this.#lsp]);
    this.#lsp = null;

    try {
      await languageClient.stop();
    } catch (error) {
      logger.error("[client] language client shutdown failed", undefined, error);
    }
    await Promise.all([this.#contextTransition, this.#contextCommit, restored]);
    try {
      await setClientContextKeys(vscode, false, false, false, null);
    } catch (error) {
      // During window shutdown the workbench can already be gone. A rejected
      // reset on a live host (including activation rollback) is still useful.
      if (activationError != null || !isContextCancellation(error)) {
        logger.error("[client] context reset failed", undefined, error);
      }
    }
    if (activationError != null) {
      logger.error("[client] activation rolled back", undefined, activationError);
    }
    this.#services.outputChannel.dispose();
  }
}

function isContextCancellation(error: unknown): boolean {
  return error instanceof Error && (error.name === "Canceled" || error.message === "Canceled");
}

async function activateFeatures(
  ctx: ClientContext,
  features: readonly ClientFeature[],
  activation: FeatureActivationScope,
): Promise<void> {
  try {
    for (const feature of features) {
      if (!activation.isOpen) return;
      ctx.logger.info(`[features] activating: ${feature.id}`);
      await feature.activate(ctx, activation.own);
      if (!activation.isOpen) return;
    }
  } catch (error) {
    activation.dispose();
    throw error;
  }
}

function disposeOwned(logger: ClientLogger, owner: string, disposables: readonly Disposable[]): void {
  for (const disposable of disposables) {
    try {
      disposable.dispose();
    } catch (error) {
      logger.error(`[client] ${owner} disposal failed`, undefined, error);
    }
  }
}

function setClientContextKeys(
  vscode: VscodeApi,
  active: boolean,
  documentOwned: boolean,
  templateOwned: boolean,
  activeDocumentLanguageId: string | null,
): Promise<unknown[]> {
  const activeTemplateOwned = templateOwned && isTemplateLanguageId(activeDocumentLanguageId);
  return Promise.all([
    vscode.commands.executeCommand("setContext", "aurelia.active", active),
    vscode.commands.executeCommand("setContext", "aurelia.documentOwned", documentOwned),
    vscode.commands.executeCommand("setContext", "aurelia.activeTemplateOwned", activeTemplateOwned),
  ]);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
