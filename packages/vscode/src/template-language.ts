import type {
  CancellationTokenSource,
  ConfigurationChangeEvent,
  DiagnosticCollection,
  Disposable,
  TextDocument,
} from "vscode";
import { aureliaWorkspaceEditContentRevision, type EmbeddedValidationRequest } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "./core/context.js";
import { documentUriIdentityKey, sameDocumentUri } from "./core/uri-identity.js";
import {
  sourceOwnershipTemplateOwned,
  type AnalysisChangedPayload,
  type SourceOwnershipSnapshot,
  type WorkspaceNotificationPayload,
} from "./types.js";

export const HTML_LANGUAGE_ID = "html";
export const AURELIA_HTML_LANGUAGE_ID = "aurelia-html";
export const TEMPLATE_DIAGNOSTICS_SUPPRESS_NATIVE_CONFIGURATION =
  "aurelia.templateDiagnostics.suppressNative";

export function isTemplateLanguageId(languageId: string | null | undefined): boolean {
  return languageId === HTML_LANGUAGE_ID || languageId === AURELIA_HTML_LANGUAGE_ID;
}

interface LanguageRequest {
  readonly generation: number;
  readonly document: TextDocument;
  readonly uri: string;
  readonly languageId: string;
  readonly suppressNativeDiagnostics: boolean;
  readonly embeddedValidation?: EmbeddedValidationRequest;
  readonly sessionClient: unknown;
  readonly cancellation: CancellationTokenSource;
}

/**
 * Owns the reversible language-mode projection for every open HTML template.
 * Semantic source ownership is the sole admission authority; the controller
 * never infers template status from filenames, paths, or client-side roles.
 */
export class OwnedTemplateLanguageController implements Disposable {
  readonly #ctx: ClientContext;
  readonly #subscriptions: Disposable[] = [];
  readonly #generationByDocument = new Map<string, number>();
  readonly #cancellationByDocument = new Map<string, CancellationTokenSource>();
  readonly #controllerOwnedDocuments = new Set<string>();
  readonly #settledOwnershipDocuments = new Set<string>();
  readonly #dirtyOwnershipDocuments = new Set<string>();
  readonly #modeChanges = new Set<string>();
  readonly #modeChangeTailByDocument = new Map<string, Promise<void>>();
  readonly #modeChangeOwnerByDocument = new Map<string, symbol>();
  #diagnostics?: DiagnosticCollection;
  #generation = 0;
  #disposed = false;
  #disposePromise: Promise<void> | null = null;

  constructor(ctx: ClientContext) {
    this.#ctx = ctx;
    const reconcileAll = () => this.reconcileAll();
    this.#subscriptions.push(ctx.languageClient.onDidChangeSessions(reconcileAll));
    this.#subscriptions.push(ctx.lsp.onAnalysisChanged((payload) => {
      this.#reconcileAnalysis(payload);
    }));
    this.#subscriptions.push(ctx.vscode.workspace.onDidOpenTextDocument((document) => {
      this.#handleOpen(document);
    }));
    this.#subscriptions.push(ctx.vscode.workspace.onDidChangeTextDocument(({document, contentChanges}) => {
      if (contentChanges?.length === 0 || !isTemplateLanguageId(document.languageId)) return;
      const key = documentUriIdentityKey(ctx.vscode, document.uri);
      if (key == null || templateDiagnosticsSuppressNative(ctx, document)) return;
      this.#diagnostics?.delete(document.uri);
      if (this.#controllerOwnedDocuments.has(key) || this.#cancellationByDocument.has(key) || embeddedCandidate(document.getText())) {
        this.#scheduleLatest(key, document);
      }
    }));
    this.#subscriptions.push(ctx.vscode.workspace.onDidCloseTextDocument((document) => {
      this.#handleClose(document);
    }));
    this.#subscriptions.push(ctx.vscode.workspace.onDidChangeConfiguration((event) => {
      this.#reconcileConfiguration(event);
    }));
  }

  start(): void {
    this.reconcileAll();
  }

  reconcileAll(): void {
    if (this.#disposed) return;
    const openKeys = new Set<string>();
    for (const document of this.#ctx.vscode.workspace.textDocuments) {
      const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
      if (key != null) openKeys.add(key);
      if (isTemplateLanguageId(document.languageId)) {
        this.#schedule(document);
      }
    }
    for (const key of this.#generationByDocument.keys()) {
      if (!openKeys.has(key)) this.#invalidate(key);
    }
  }

  #reconcileAnalysis(payload: WorkspaceNotificationPayload<AnalysisChangedPayload>): void {
    if (this.#disposed) return;
    const reproveSettled = analysisCanChangeTemplateOwnership(this.#ctx, payload);
    for (const document of this.#ctx.vscode.workspace.textDocuments) {
      if (!isTemplateLanguageId(document.languageId)) continue;
      const session = this.#ctx.languageClient.sessionForUri(document.uri);
      if (session?.workspace.key !== payload.workspace.key) continue;
      const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
      if (key == null) continue;
      if (
        !templateDiagnosticsSuppressNative(this.#ctx, document)
        && !this.#controllerOwnedDocuments.has(key)
        && !embeddedCandidate(document.getText())
      ) {
        continue;
      }
      if (!reproveSettled && this.#settledOwnershipDocuments.has(key)) continue;
      this.#scheduleLatest(key, document);
    }
  }

  #reconcileConfiguration(event: ConfigurationChangeEvent): void {
    if (this.#disposed) return;
    for (const document of this.#ctx.vscode.workspace.textDocuments) {
      if (
        isTemplateLanguageId(document.languageId)
        && (event.affectsConfiguration(TEMPLATE_DIAGNOSTICS_SUPPRESS_NATIVE_CONFIGURATION, document.uri)
          || event.affectsConfiguration("html.validate", document.uri)
          || event.affectsConfiguration("css", document.uri)
          || event.affectsConfiguration("js/ts.implicitProjectConfig", document.uri))
      ) {
        this.#schedule(document);
      }
    }
  }

  #scheduleLatest(key: string, document: TextDocument): void {
    const inFlight = this.#cancellationByDocument.get(key);
    if (inFlight == null) {
      this.#schedule(document);
      return;
    }
    // Both an embedded edit and a settled notification invalidate the old proof.
    // Conserve one newest retry while the previous transport call is unwinding.
    this.#settledOwnershipDocuments.delete(key);
    this.#dirtyOwnershipDocuments.add(key);
    inFlight.cancel();
  }

  dispose(): void {
    void this.disposeAsync();
  }

  disposeAsync(): Promise<void> {
    return this.#disposePromise ??= this.#runDispose();
  }

  async #runDispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const subscription of this.#subscriptions.splice(0).reverse()) {
      subscription.dispose();
    }
    for (const key of [...this.#generationByDocument.keys()]) this.#invalidate(key);
    // Superseded ownership reads can never change a document again, even if
    // the server ignores cancellation. Only actual language switches must
    // finish before restoring the documents we changed.
    const settledPending = await Promise.allSettled(this.#modeChangeTailByDocument.values());
    this.#reportRejected("template language transition", settledPending);
    const restore = this.#ctx.vscode.workspace.textDocuments
      .filter((document) => {
        const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
        return key != null
          && this.#controllerOwnedDocuments.has(key)
          && document.languageId === AURELIA_HTML_LANGUAGE_ID;
      })
      .map((document) => this.#setLanguage(document, HTML_LANGUAGE_ID));
    const settledRestore = await Promise.allSettled(restore);
    this.#reportRejected("template language restoration", settledRestore);
    this.#diagnostics?.dispose();
    this.#controllerOwnedDocuments.clear();
    this.#settledOwnershipDocuments.clear();
    this.#dirtyOwnershipDocuments.clear();
  }

  #handleOpen(document: TextDocument): void {
    const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
    if (key == null) return;
    if (this.#modeChanges.has(key)) return;
    if (isTemplateLanguageId(document.languageId)) this.#schedule(document);
  }

  #handleClose(document: TextDocument): void {
    const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
    if (key == null) return;
    // The old projection never survives a close, even during a mode switch.
    // A successful switch republishes for its replacement; a real close or a
    // competing language change may never produce another template event.
    this.#diagnostics?.delete(document.uri);
    // A language change also closes the original document. Defer deciding
    // whether that close was self-induced until the API returns its exact
    // replacement; failed or displaced transitions clean the mark below.
    if (this.#modeChanges.has(key)) return;
    this.#controllerOwnedDocuments.delete(key);
    this.#settledOwnershipDocuments.delete(key);
    this.#dirtyOwnershipDocuments.delete(key);
    this.#invalidate(key);
  }

  #schedule(document: TextDocument): void {
    const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
    if (key == null) return;
    this.#settledOwnershipDocuments.delete(key);
    this.#dirtyOwnershipDocuments.delete(key);
    this.#invalidate(key);
    if (this.#modeChanges.has(key)) {
      // The host language switch cannot be cancelled and will replace this
      // document. Its convergence check schedules one request against the
      // replacement, so do not prove ownership against the displaced mode.
      return;
    }
    const cancellation = new this.#ctx.vscode.CancellationTokenSource();
    const suppressNativeDiagnostics = templateDiagnosticsSuppressNative(this.#ctx, document);
    const request: LanguageRequest = {
      generation: ++this.#generation,
      document,
      uri: document.uri.toString(),
      languageId: document.languageId,
      suppressNativeDiagnostics,
      embeddedValidation: suppressNativeDiagnostics ? undefined : embeddedValidationRequest(this.#ctx, document),
      sessionClient: this.#ctx.languageClient.sessionForUri(document.uri)?.client,
      cancellation,
    };
    this.#generationByDocument.set(key, request.generation);
    this.#cancellationByDocument.set(key, cancellation);
    void this.#resolve(key, request)
      .then((settled) => {
        if (
          settled
          && this.#cancellationByDocument.get(key) === cancellation
          && !this.#dirtyOwnershipDocuments.has(key)
        ) {
          this.#settledOwnershipDocuments.add(key);
        }
      })
      .catch(async (error) => {
        if (!cancellation.token.isCancellationRequested && !this.#disposed) {
          try {
            await this.#restoreControllerOwnedAfterOwnershipFailure(key, request);
          } catch (restoreError) {
            this.#ctx.logger.warn(
              `[client] template language ownership failure restoration failed for ${request.uri}: ${errorMessage(restoreError)}`,
            );
          }
          this.#ctx.logger.warn(`[client] template language ownership unavailable for ${request.uri}: ${errorMessage(error)}`);
        }
      })
      .finally(() => {
        const ownsRequestSlot = this.#cancellationByDocument.get(key) === cancellation;
        if (ownsRequestSlot) {
          this.#cancellationByDocument.delete(key);
        }
        cancellation.dispose();
        if (!ownsRequestSlot || !this.#dirtyOwnershipDocuments.delete(key) || this.#disposed) return;
        const current = this.#ctx.vscode.workspace.textDocuments.find((candidate) =>
          sameDocumentUri(this.#ctx.vscode, candidate.uri, request.document.uri)
        );
        if (current != null && isTemplateLanguageId(current.languageId)) {
          this.#schedule(current);
        }
      });
  }

  async #restoreControllerOwnedAfterOwnershipFailure(key: string, request: LanguageRequest): Promise<void> {
    if (!this.#isCurrent(key, request)) return;
    this.#diagnostics?.delete(request.document.uri);
    if (!this.#controllerOwnedDocuments.has(key)) return;
    if (request.document.languageId !== AURELIA_HTML_LANGUAGE_ID) return;
    await this.#projectLanguage(key, request, HTML_LANGUAGE_ID);
  }

  async #resolve(key: string, request: LanguageRequest): Promise<boolean> {
    let ownership: SourceOwnershipSnapshot | null = null;
    if ((request.suppressNativeDiagnostics || request.embeddedValidation) && request.sessionClient != null) {
      ownership = await this.#ctx.lsp.getSourceOwnership(request.uri, request.cancellation.token, request.embeddedValidation);
    }
    if (!this.#isCurrent(key, request)) return false;
    const templateOwned = ownership != null
      && sourceOwnershipTemplateOwned(ownership)
      && sameDocumentUri(this.#ctx.vscode, ownership.sourceUri, request.uri)
      && ownership.workspace.key === this.#ctx.languageClient.sessionForUri(request.document.uri)?.workspace.key;
    const selective = templateOwned && ownership?.owners.length === 1 && request.embeddedValidation;
    if (selective && ownership?.embeddedValidation?.revision !== selective.revision) {
      // An edit can reach the editor before the server sees didChange. The next settled analysis wave retries.
      return false;
    }
    const diagnostics = selective ? ownership?.embeddedValidation?.diagnostics : null;
    const languageId = templateOwned && (request.suppressNativeDiagnostics || diagnostics != null)
      ? AURELIA_HTML_LANGUAGE_ID : HTML_LANGUAGE_ID;
    const mayRestore = languageId !== HTML_LANGUAGE_ID || this.#controllerOwnedDocuments.has(key);
    if (mayRestore && request.document.languageId !== languageId) {
      await this.#projectLanguage(key, request, languageId);
      if (!this.#isCurrentMode(key, request, languageId)) return false;
    }
    if (diagnostics?.length) {
      const { vscode } = this.#ctx;
      this.#diagnostics ??= vscode.languages.createDiagnosticCollection("aurelia-embedded");
      this.#diagnostics.set(request.document.uri, diagnostics.map(diagnostic => {
        const { start, end } = diagnostic.range;
        const range = new vscode.Range(start.line, start.character, end.line, end.character);
        const message = typeof diagnostic.message === "string" ? diagnostic.message : diagnostic.message.value;
        const mapped = new vscode.Diagnostic(range, message, (diagnostic.severity ?? 1) - 1);
        mapped.source = diagnostic.source;
        mapped.code = diagnostic.code;
        return mapped;
      }));
    } else {
      this.#diagnostics?.delete(request.document.uri);
    }
    return true;
  }

  async #projectLanguage(key: string, request: LanguageRequest, languageId: string): Promise<void> {
    let failure = "the host retained the previous language";
    try {
      await this.#setLanguage(request.document, languageId, () => this.#isCurrent(key, request));
    } catch (error) {
      failure = errorMessage(error);
    }
    if (this.#disposed || this.#isCurrentMode(key, request, languageId)) return;
    if (this.#isCurrent(key, request)) {
      // Failing to install a mode does not invalidate the ownership inputs. Leave the proof
      // unsettled for the next event instead of immediately retrying the same rejected switch.
      this.#diagnostics?.delete(request.document.uri);
      this.#ctx.logger.warn(`[client] could not set ${languageId} for ${request.uri}: ${failure}`);
      return;
    }
    // The host can replace a document, or inputs can change while a switch cannot be
    // cancelled. Reconcile the current document only if no newer request already owns it.
    const active = this.#cancellationByDocument.get(key);
    if (active != null && (active !== request.cancellation || this.#dirtyOwnershipDocuments.has(key))) return;
    const current = this.#ctx.vscode.workspace.textDocuments.find(document =>
      sameDocumentUri(this.#ctx.vscode, document.uri, request.document.uri));
    if (current != null && isTemplateLanguageId(current.languageId)) this.#schedule(current);
  }

  #isCurrent(key: string, request: LanguageRequest): boolean {
    if (this.#disposed || request.cancellation.token.isCancellationRequested) return false;
    if (this.#generationByDocument.get(key) !== request.generation) return false;
    const current = this.#ctx.vscode.workspace.textDocuments.find((document) =>
      sameDocumentUri(this.#ctx.vscode, document.uri, request.document.uri)
    );
    if (current !== request.document || current.languageId !== request.languageId) return false;
    if (templateDiagnosticsSuppressNative(this.#ctx, current) !== request.suppressNativeDiagnostics) return false;
    return this.#ctx.languageClient.sessionForUri(current.uri)?.client === request.sessionClient;
  }

  #isCurrentMode(key: string, request: LanguageRequest, languageId: string): boolean {
    if (this.#disposed || request.cancellation.token.isCancellationRequested) return false;
    if (this.#generationByDocument.get(key) !== request.generation) return false;
    const current = this.#ctx.vscode.workspace.textDocuments.find((document) =>
      sameDocumentUri(this.#ctx.vscode, document.uri, request.document.uri)
    );
    return current != null
      && current.languageId === languageId
      && (!request.embeddedValidation || aureliaWorkspaceEditContentRevision(current.getText()) === request.embeddedValidation.revision)
      && templateDiagnosticsSuppressNative(this.#ctx, current) === request.suppressNativeDiagnostics
      && this.#ctx.languageClient.sessionForUri(current.uri)?.client === request.sessionClient;
  }

  async #setLanguage(
    document: TextDocument,
    languageId: string,
    isCurrent: (() => boolean) | null = null,
  ): Promise<void> {
    const key = documentUriIdentityKey(this.#ctx.vscode, document.uri);
    if (key == null || document.languageId === languageId) return;
    const previous = this.#modeChangeTailByDocument.get(key) ?? Promise.resolve();
    const owner = Symbol(key);
    const transition = previous
      .catch(() => {})
      .then(async () => {
        if (isCurrent != null && !isCurrent()) return;
        await this.#setLanguageNow(key, document, languageId);
      })
      .finally(() => {
        if (this.#modeChangeOwnerByDocument.get(key) === owner) {
          this.#modeChangeTailByDocument.delete(key);
          this.#modeChangeOwnerByDocument.delete(key);
        }
      });
    this.#modeChangeTailByDocument.set(key, transition);
    this.#modeChangeOwnerByDocument.set(key, owner);
    await transition;
  }

  async #setLanguageNow(key: string, document: TextDocument, languageId: string): Promise<void> {
    const currentBeforeChange = this.#ctx.vscode.workspace.textDocuments.find((candidate) =>
      sameDocumentUri(this.#ctx.vscode, candidate.uri, document.uri)
    );
    if (currentBeforeChange !== document || currentBeforeChange.languageId === languageId) return;
    this.#modeChanges.add(key);
    try {
      const replacement = await this.#ctx.vscode.languages.setTextDocumentLanguage(document, languageId);
      const current = this.#ctx.vscode.workspace.textDocuments.find((candidate) =>
        sameDocumentUri(this.#ctx.vscode, candidate.uri, document.uri)
      );
      if (current !== replacement || current.languageId !== languageId) {
        if (current !== document) this.#controllerOwnedDocuments.delete(key);
        return;
      }
      if (languageId === AURELIA_HTML_LANGUAGE_ID) {
        this.#controllerOwnedDocuments.add(key);
      } else {
        this.#controllerOwnedDocuments.delete(key);
      }
    } catch (error) {
      const current = this.#ctx.vscode.workspace.textDocuments.find((candidate) =>
        sameDocumentUri(this.#ctx.vscode, candidate.uri, document.uri)
      );
      if (current !== document) this.#controllerOwnedDocuments.delete(key);
      throw error;
    } finally {
      this.#modeChanges.delete(key);
    }
  }

  #invalidate(key: string): void {
    this.#generationByDocument.delete(key);
    const cancellation = this.#cancellationByDocument.get(key);
    this.#cancellationByDocument.delete(key);
    cancellation?.cancel();
  }

  #reportRejected(label: string, results: readonly PromiseSettledResult<unknown>[]): void {
    for (const result of results) {
      if (result.status === "rejected") {
        this.#ctx.logger.warn(`[client] ${label} failed: ${errorMessage(result.reason)}`);
      }
    }
  }
}

/** Cheap admission filter only. The server requires matching compiler-owned delimiters in a real embedded region. */
function embeddedCandidate(text: string): boolean {
  // This filter only saves an ownership/semantic-token round trip. The server's HTML parser and compiler
  // still decide whether an actual embedded value contains an Aurelia expression.
  const possibleHole = /\$\{|&(?:#|dollar;|lbrace;|lcub;)/u;
  if (!possibleHole.test(text)) return false;
  const attributes = /\b(?:style|on\w+)\s*=\s*(?=("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]+))/giu;
  for (const attribute of text.matchAll(attributes)) {
    // The lookahead leaves later attribute names visible even after a quotation in a comment or recovery region.
    if (possibleHole.test(attribute[1]!)) return true;
  }
  const rawTextElements = /<(script|style)(?=[\s/>])[\s\S]*?(?:<\/\1(?=[\s>])|$)/giu;
  for (const [element] of text.matchAll(rawTextElements)) {
    if (possibleHole.test(element)) return true;
  }
  return false;
}

function embeddedValidationRequest(ctx: ClientContext, document: TextDocument): EmbeddedValidationRequest | undefined {
  const text = document.getText();
  if (!embeddedCandidate(text)) return undefined;
  const html = ctx.vscode.workspace.getConfiguration("html", document.uri);
  const css = ctx.vscode.workspace.getConfiguration("css", document.uri);
  const styles = html.get<boolean>("validate.styles", true) && css.get<boolean>("validate", true);
  const scripts = html.get<boolean>("validate.scripts", true);
  if (!styles && !scripts) return undefined;
  // Absence only. Don't infer which region contains the interpolation from
  // an attribute-shaped string in a comment or malformed markup. Keep the
  // server's parser and compiler authoritative whenever both could occur.
  if (!styles && !/<script|on\w+\s*=/iu.test(text)) return undefined;
  if (!scripts && !/style/iu.test(text)) return undefined;
  // WorkspaceConfiguration returns proxies for objects. The Worker transport needs structured-cloneable values.
  const lint: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(css.get<Record<string, unknown>>("lint", {}))) {
    if (typeof value === "string") lint[key] = value;
    if (Array.isArray(value) && value.every((item): item is string => typeof item === "string")) lint[key] = [...value];
  }
  const javascript = ctx.vscode.workspace.getConfiguration("js/ts", document.uri);
  return {
    revision: aureliaWorkspaceEditContentRevision(text), styles, scripts,
    css: { lint },
    useNativeHtmlScriptLibrary: scripts && ctx.vscode.extensions?.getExtension("vscode.html-language-features") != null,
    javascript: {
      strictNullChecks: javascript.get<boolean>("implicitProjectConfig.strictNullChecks"),
      experimentalDecorators: javascript.get<boolean>("implicitProjectConfig.experimentalDecorators"),
    },
  };
}

function templateDiagnosticsSuppressNative(ctx: ClientContext, document: TextDocument): boolean {
  return ctx.vscode.workspace
    .getConfiguration("aurelia", document.uri)
    .get<boolean>("templateDiagnostics.suppressNative", false) === true;
}

export function analysisCanChangeTemplateOwnership(
  ctx: ClientContext,
  payload: WorkspaceNotificationPayload<AnalysisChangedPayload>,
): boolean {
  if (payload.changeKind === "topology") return true;
  // An exact script edit may add, remove, or redirect an external-template
  // association. HTML/CSS/JSON value edits cannot change that association, so
  // settled ownership proofs remain valid. An empty future/legacy wave stays
  // conservative rather than suppressing a necessary proof.
  if (payload.changedSourceUris.length === 0) return true;
  return payload.changedSourceUris.some((uri) => sourceUriCanChangeTemplateOwnership(ctx, uri));
}

function sourceUriCanChangeTemplateOwnership(ctx: ClientContext, uri: string): boolean {
  try {
    const source = ctx.vscode.Uri.parse(uri, true);
    if (source.scheme !== "file") return true;
    const sourcePath = source.path.toLowerCase();
    // Only exact passive web/config source shapes are proven unable to redirect
    // an external-template association. Unknown extensions and URI schemes fail
    // conservatively into a workspace ownership reproof.
    return !/\.(?:html?|css|jsonc?)$/.test(sourcePath);
  } catch {
    return true;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
