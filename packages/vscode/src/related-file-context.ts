import type { CancellationTokenSource, Disposable } from "vscode";
import type { AureliaLanguageClientSession } from "./client-core.js";
import { SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS } from "./client-languages.js";
import type { ClientContext } from "./core/context.js";
import { INITIAL_CONTEXT_READINESS_TIMEOUT_MS, settlesBeforeDeadline, untilContextCancellation } from "./core/context-readiness.js";
import { analysisCanChangeTemplateOwnership } from "./template-language.js";

interface WorkspaceSources {
  readonly session: AureliaLanguageClientSession;
  readonly incarnation: number;
  visible: readonly string[];
  uris: readonly string[];
  pending?: CancellationTokenSource;
  failed?: boolean;
  ready?: Promise<void>;
  resultId?: string;
}

/**
 * VS Code evaluates resource-scoped when clauses in its renderer, before an extension-host editor-change listener
 * can prove the newly focused document. Ask for the visible editors and publish both ends of proven pairs
 * in advance. No reason to open the other applications in a monorepo or to start on an empty window.
 * The command still reads current destinations and refuses an obsolete invocation.
 */
export class RelatedFileContext implements Disposable {
  readonly #sources = new Map<string, WorkspaceSources>();
  readonly #subscriptions: Disposable[];
  #disposed = false;
  #publishing?: Promise<void>;
  #publicationNeeded = false;

  constructor(private readonly ctx: ClientContext) {
    this.#subscriptions = [
      ctx.languageClient.onDidChangeSessions(() => this.#reconcile(true)),
      ctx.vscode.window.onDidChangeVisibleTextEditors(() => this.#reconcile()),
      ctx.vscode.window.onDidChangeActiveTextEditor(() => this.#reconcile()),
      ctx.lsp.onAnalysisChanged((change) => {
        const entry = this.#sources.get(change.workspace.key);
        if (entry && analysisCanChangeTemplateOwnership(ctx, change)) this.#refresh(entry);
      }),
    ];
    // Reset any previous activation's key while the workbench is live, not during host teardown.
    void this.#publish();
    this.#reconcile();
  }

  async waitForInitialSources(): Promise<void> {
    const deadline = Date.now() + INITIAL_CONTEXT_READINESS_TIMEOUT_MS;
    while (!this.#disposed) {
      const uri = this.ctx.vscode.window.activeTextEditor?.document.uri;
      const session = uri && this.ctx.languageClient.sessionForUri(uri);
      // Only wait for reads already issued for actual editors. A later editor creates its own demand.
      const workspaces = session ? [this.#sources.get(session.workspace.key)] : [...this.#sources.values()];
      const reads = workspaces.flatMap(entry => entry?.pending && entry.ready && !entry.resultId ? [entry.ready] : []);
      if (this.#publishing) reads.push(this.#publishing);
      if (reads.length === 0) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || !await settlesBeforeDeadline(Promise.all(reads), remaining)) return;
      // A session change or analysis notification may have superseded an initial read while it was pending.
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const sub of this.#subscriptions) sub.dispose();
    for (const entry of this.#sources.values()) entry.pending?.cancel();
    this.#sources.clear();
  }

  #reconcile(sessionsChanged = false): void {
    if (this.#disposed) return;
    const window = this.ctx.vscode.window;
    const sessions = this.ctx.languageClient.sessions;
    const demand = new Map<string, { session: AureliaLanguageClientSession; uris: Set<string> }>();
    const editors = sessions.length ? [...window.visibleTextEditors, window.activeTextEditor] : [];
    for (const editor of editors) {
      const doc = editor?.document;
      if (!doc || doc.isClosed || !(SCRIPT_LANGUAGE_IDS.has(doc.languageId) || TEMPLATE_LANGUAGE_IDS.has(doc.languageId))) continue;
      const session = this.ctx.languageClient.sessionForUri(doc.uri);
      if (!session) continue;
      const key = session.workspace.key;
      const group = demand.get(key) ?? { session, uris: new Set<string>() };
      group.uris.add(doc.uri.toString());
      demand.set(key, group);
    }
    let withdrawn = false;
    for (const [key, entry] of this.#sources) {
      const session = demand.get(key)?.session;
      if (session?.client === entry.session.client && session.incarnation === entry.incarnation) {
        if (sessionsChanged) {
          // A surviving parent may have lost a subtree. Forget the previous proof,
          // not just its published keys, so a later withdrawal cannot revive it.
          const retained = this.#ownedUris(session, entry.uris);
          if (retained.length !== entry.uris.length) {
            entry.uris = retained;
            delete entry.resultId;
            withdrawn = true;
          }
        }
        continue;
      }
      entry.pending?.cancel();
      this.#sources.delete(key);
      withdrawn = true;
    }
    if (withdrawn) void this.#publish();
    for (const [key, { session, uris }] of demand) {
      const visible = [...uris].sort();
      const existing = this.#sources.get(key);
      if (existing && !existing.failed && visible.length === existing.visible.length
        && visible.every((uri, i) => uri === existing.visible[i])) continue;
      const entry: WorkspaceSources = existing ?? { session, incarnation: session.incarnation, visible, uris: [] };
      entry.visible = visible;
      this.#sources.set(key, entry);
      // Switching to a confirmed counterpart should not repeat the very query that offered Alt+R.
      if (!entry.pending && !entry.failed && visible.every(uri => entry.uris.includes(uri))) continue;
      this.#refresh(entry);
    }
  }

  #refresh(entry: WorkspaceSources): void {
    entry.pending?.cancel();
    const cancellation = new this.ctx.vscode.CancellationTokenSource();
    entry.pending = cancellation;
    entry.failed = false;
    const request = this.ctx.lsp.getRelatedFileSources(entry.session, cancellation.token, entry.resultId, entry.visible);
    entry.ready = untilContextCancellation(request, cancellation.token).then(({ uris, resultId }) => {
      if (cancellation.token.isCancellationRequested || this.#sources.get(entry.session.workspace.key) !== entry) return;
      if (uris != null) {
        entry.uris = this.#ownedUris(entry.session, uris);
        // A filtered list cannot honor a future "unchanged" response for the complete set.
        if (entry.uris.length === uris.length) entry.resultId = resultId;
        else delete entry.resultId;
      }
      // resultId confirms the source list, not whether VS Code accepted the last aggregate key.
      return this.#publish(uris != null);
    }).catch((error: unknown) => {
      if (!cancellation.token.isCancellationRequested) {
        entry.failed = true;
        this.ctx.logger.warn("Could not refresh Open Related File command contexts.", undefined, error);
      }
    }).finally(() => {
      if (entry.pending === cancellation) delete entry.pending;
      cancellation.dispose();
    });
  }

  #ownedUris(session: AureliaLanguageClientSession, uris: readonly string[]): string[] {
    // VS Code and the server can serialize the same file URI differently.
    return uris.flatMap(text => {
      const uri = this.ctx.vscode.Uri.parse(text, true);
      return this.ctx.languageClient.sessionForUri(uri)?.client === session.client ? [uri.toString()] : [];
    });
  }

  async #publish(changed = true): Promise<void> {
    if (changed) this.#publicationNeeded = true;
    // Serialize writes. The first waiter publishes the latest live union; other waiters share that write.
    if (this.#publishing) await this.#publishing;
    if (this.#disposed || !this.#publicationNeeded || this.#publishing) return this.#publishing;
    this.#publicationNeeded = false;
    this.#publishing = this.#writeContext().finally(() => { this.#publishing = undefined; });
    return this.#publishing;
  }

  async #writeContext(): Promise<void> {
    try {
      const values: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
      for (const { uris } of this.#sources.values()) {
        for (const uri of uris) values[uri] = true;
      }
      await this.ctx.vscode.commands.executeCommand("setContext", "aurelia.relatedFileUris", values);
    } catch (error) {
      if (this.#disposed) return;
      const superseded = this.#publicationNeeded;
      this.#publicationNeeded = true;
      if (superseded && error instanceof Error && (error.name === "Canceled" || error.message === "Canceled")) return;
      this.ctx.logger.warn("Could not publish Open Related File command contexts.", undefined, error);
    }
  }
}
