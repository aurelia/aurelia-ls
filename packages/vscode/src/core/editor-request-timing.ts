import { AsyncLocalStorage } from "node:async_hooks";
import type { CancellationToken, CodeActionTriggerKind } from "vscode";
import type { Middleware } from "vscode-languageclient/node";
import {
  isEditorReadMethod,
  type AureliaWorkerProgressSnapshot,
  type EditorReadMethod,
  type WorkerRequestTiming,
} from "@aurelia-ls/language-server/protocol";

const MAX_READS = 48;
const MAX_ATTEMPTS = 3;
// VS Code's provider context (not a keybinding or an attribution to a person).
const actionTriggers = { 1: "invoke", 2: "automatic" } as const satisfies Record<CodeActionTriggerKind, string>;
type Wait = "confirmation" | "passive" | "inactive" | "forwarding" | "retry" | "watch" | "admission" | "authoring";
type Outcome = "pending" | "cancelled" | "withdrawn" | "rejected" | "empty" | "returned";

// Classify the guard, never its input: no URI, configuration value, message or error.
const withdrawalReasons = [
  "presentation", "session", "policy", "context", "input-changed", "input-uncertain",
  "watch-changed", "watch-uncertain", "watch-pending", "stale-result", "authoring", "other",
] as const;
export type ReadWithdrawal = typeof withdrawalReasons[number];

interface Attempt {
  readonly admitted: number;
  readonly sent: number;
  readonly method: EditorReadMethod;
  wire?: { worker: number; id: number; posted: number };
  dispatched?: { noticed: number; queuedMs: number };
  progress?: Pick<AureliaWorkerProgressSnapshot, "sequence" | "phase" | "status"> & { received: number };
  server?: Extract<WorkerRequestTiming, { state: "finished" }>;
  settled?: number;
  sdkResult?: number;
  failed?: boolean;
  withdrawnBeforeRetry?: ReadWithdrawal;
}

interface Read {
  readonly ordinal: number;
  readonly workspace: string;
  readonly method: EditorReadMethod;
  readonly origin: "provider" | "facade" | "request";
  readonly codeActionTrigger?: typeof actionTriggers[CodeActionTriggerKind] | "unknown";
  codeActionCount?: number;
  readonly start: number;
  readonly attempts: Attempt[];
  readonly waits: Partial<Record<Wait, number>>;
  waiting?: { reason: Wait; since: number };
  omitted: number;
  outcome: Outcome;
  servedBy?: number;
  withdrawal?: ReadWithdrawal;
  end?: number;
}

// The SDK may convert a result, reschedule a read or issue a second RPC.
// Never use token identity to infer which native provider asked for a reply.
const active = new AsyncLocalStorage<Read>();
const posting = new AsyncLocalStorage<Attempt>();
const ms = (value: number) => Math.max(0, Math.round(value));
const now = () => performance.now();

export function beginReadWait(reason: Wait): (() => void) | undefined {
  const read = active.getStore();
  if (!read || read.end != null) return;
  const waiting = { reason, since: now() };
  read.waiting = waiting;
  return () => {
    if (read.waiting === waiting) {
      read.waits[reason] = (read.waits[reason] ?? 0) + ms(now() - waiting.since);
      delete read.waiting;
    }
  };
}

export function markReadWithdrawal(reason: ReadWithdrawal = "other"): void {
  const read = active.getStore();
  if (read && read.end == null) read.withdrawal = withdrawalReasons.includes(reason) ? reason : "other";
}

/** Capture the parked request. Signal only from its active ownership
 * or hover read when its projected keys actually satisfy this request. A handoff
 * has no wire time of its own; don't charge the same Worker twice. */
export function observeRelatedSourceHandoff(): (method: "aurelia/sourceOwnership" | "textDocument/hover") => void {
  const keys = active.getStore();
  return method => {
    const owner = active.getStore();
    if (keys?.method !== "aurelia/getRelatedFileSources" || owner?.method !== method
      || keys.workspace !== owner.workspace || keys.end != null || owner.end != null || keys.attempts.length) return;
    const reply = owner.attempts.at(-1);
    if (reply?.settled != null && !reply.failed) keys.servedBy ??= owner.ordinal;
  };
}

/** Tap the existing promise. An extra async return between the final
 * presentation check and the SDK would create a new withdrawal race. */
function observe<T>(run: () => T, finish: (failed: boolean, value?: unknown) => void): T {
  try {
    const result = run();
    if (result instanceof Promise) void result.then(value => finish(false, value), () => finish(true));
    else finish(false, result);
    return result;
  } catch (error) {
    finish(true);
    throw error;
  }
}

// The SDK's next resolves after conversion (or SDK error handling). The
// outer provider can still withhold it or wait for a crossed input change.
function timeConversion<A extends unknown[], T>(next: (...args: A) => T): (...args: A) => T {
  return (...args) => {
    const read = active.getStore();
    const before = read?.attempts.at(-1);
    return observe(() => next(...args), () => {
      const last = read?.attempts.at(-1);
      if (last && last !== before && last.settled != null) last.sdkResult = now();
    });
  };
}

/** Per-activation, bounded, and never an input to admission or delivery.
 * Only pseudonymize the workspace at report time. No document text, result
 * values, errors, RPC ids or settings cross the report boundary. */
export class EditorRequestTimings {
  readonly #rows: Read[] = [];
  #ordinal = 0;
  #disposed = false;

  clear(): void {
    this.#disposed = true;
    this.#rows.length = 0;
  }

  #run<T>(workspace: string, method: EditorReadMethod, origin: Read["origin"], token: CancellationToken | undefined,
    run: () => T, codeActionTrigger?: Read["codeActionTrigger"]): T {
    if (this.#disposed) return run();
    const read: Read = { ordinal: ++this.#ordinal, workspace, method, origin, codeActionTrigger, start: now(),
      attempts: [], waits: {}, omitted: 0, outcome: "pending" };
    if (this.#rows.length === MAX_READS) {
      // Prefer to retain the waiting request even under decoration churn.
      const completed = this.#rows.findIndex(r => r.end != null);
      const drop = completed >= 0 ? completed : this.#rows.findIndex(r => !r.attempts.length);
      // When all reads have already dispatched, keep the oldest blocker.
      this.#rows.splice(drop >= 0 ? drop : this.#rows.length - 1, 1);
    }
    this.#rows.push(read);
    return active.run(read, () => observe(run, (failed, result) => {
      read.end = now();
      read.outcome = token?.isCancellationRequested ? "cancelled"
        : read.withdrawal ? "withdrawn" : failed ? "rejected" : result == null ? "empty" : "returned";
      if (codeActionTrigger && read.outcome === "returned" && Array.isArray(result)) {
        read.codeActionCount = result.length;
      }
    }));
  }

  /** Group custom read retries, including SDK open-document flushing
   * before the wire middleware sees the first request. Never trace edits. */
  facade<T>(workspace: string, method: string, token: CancellationToken | undefined, run: () => T): T {
    return isEditorReadMethod(method) ? this.#run(workspace, method, "facade", token, run) : run();
  }

  /** Wrap the whole provider at its outer edge and the dispatch at its
   * inner edge. Capture the issuer before a different read drains a queue. */
  wrap(workspace: string, middleware: Middleware): Middleware {
    const { sendRequest, provideHover, provideCompletionItem, provideCodeActions, provideDiagnostics, provideDefinition,
      provideReferences, provideDocumentHighlights, provideInlayHints, provideFoldingRanges, provideDocumentSemanticTokens } = middleware;
    const wrapped: Middleware = { ...middleware };
    const provider = <T>(method: EditorReadMethod, token: CancellationToken, run: () => T) =>
      this.#run(workspace, method, "provider", token, run);
    if (provideHover) wrapped.provideHover = (d, p, t, next) =>
      provider("textDocument/hover", t, () => provideHover(d, p, t, timeConversion(next)));
    if (provideDiagnostics) wrapped.provideDiagnostics = (d, previous, t, next) =>
      provider("textDocument/diagnostic", t, () => provideDiagnostics(d, previous, t, timeConversion(next)));
    if (provideDefinition) wrapped.provideDefinition = (d, p, t, next) =>
      provider("textDocument/definition", t, () => provideDefinition(d, p, t, timeConversion(next)));
    if (provideReferences) wrapped.provideReferences = (d, p, c, t, next) =>
      provider("textDocument/references", t, () => provideReferences(d, p, c, t, timeConversion(next)));
    if (provideCompletionItem) wrapped.provideCompletionItem = (d, p, c, t, next) =>
      provider("textDocument/completion", t, () => provideCompletionItem(d, p, c, t, timeConversion(next)));
    // Code actions normally have no provider middleware. Tap the SDK's
    // existing result, never resolve an action or retry a withdrawn offer.
    wrapped.provideCodeActions = (d, r, c, t, next) => {
      const kind = c?.triggerKind;
      const trigger = typeof kind === "number" && Object.hasOwn(actionTriggers, kind) ? actionTriggers[kind] : "unknown";
      return this.#run(workspace, "textDocument/codeAction", "provider", t, () => {
        const timed = timeConversion(next);
        return provideCodeActions ? provideCodeActions(d, r, c, t, timed) : timed(d, r, c, t);
      }, trigger);
    };
    if (provideDocumentHighlights) wrapped.provideDocumentHighlights = (d, p, t, next) =>
      provider("textDocument/documentHighlight", t, () => provideDocumentHighlights(d, p, t, timeConversion(next)));
    if (provideInlayHints) wrapped.provideInlayHints = (d, range, t, next) =>
      provider("textDocument/inlayHint", t, () => provideInlayHints(d, range, t, timeConversion(next)));
    if (provideFoldingRanges) wrapped.provideFoldingRanges = (d, c, t, next) =>
      provider("textDocument/foldingRange", t, () => provideFoldingRanges(d, c, t, timeConversion(next)));
    if (provideDocumentSemanticTokens) wrapped.provideDocumentSemanticTokens = (d, t, next) =>
      provider("textDocument/semanticTokens/full", t, () => provideDocumentSemanticTokens(d, t, timeConversion(next)));
    if (sendRequest) wrapped.sendRequest = (type, params, token, next) => {
      const method = typeof type === "string" ? type : type.method;
      if (!isEditorReadMethod(method) || this.#disposed) return sendRequest(type, params, token, next);
      const send = () => {
        const admitted = now();
        const read = active.getStore()!;
        return sendRequest(type, params, token, (request, values, cancellation) => {
          // A facade can re-read after vetoing its first answer. Keep that
          // evidence with the old attempt, not the result of the retry.
          if (read.withdrawal) {
            const previous = read.attempts.at(-1);
            if (previous) previous.withdrawnBeforeRetry = read.withdrawal;
            delete read.withdrawal;
          }
          const attempt: Attempt = { method, admitted, sent: now() };
          if (read.attempts.length === MAX_ATTEMPTS) {
            read.attempts.shift();
            read.omitted++;
          }
          read.attempts.push(attempt);
          return posting.run(attempt, () => observe(() => next(request, values, cancellation), failed => {
            attempt.settled = now();
            attempt.failed = failed;
          }));
        });
      };
      const read = active.getStore();
      return read && read.origin !== "request" && read.method === method && read.workspace === workspace && read.end == null
        ? send() : this.#run(workspace, method, "request", token, send);
    };
    return wrapped;
  }

  posted(worker: number, id: number, method: string): void {
    const attempt = posting.getStore();
    if (!attempt || attempt.wire || attempt.settled != null || attempt.method !== method) return;
    attempt.wire = { worker, id, posted: now() };
  }

  #attempt(worker: number, id: number): Attempt | undefined {
    for (const read of this.#rows) {
      const attempt = read.attempts.find(a => a.wire?.worker === worker && a.wire.id === id);
      if (attempt) return attempt;
    }
    return undefined;
  }

  sampled(worker: number, id: number, snapshot: AureliaWorkerProgressSnapshot): void {
    const attempt = this.#attempt(worker, id);
    if (!attempt?.dispatched || attempt.server || attempt.settled != null) return;
    const { sequence, phase, status } = snapshot;
    attempt.progress = { sequence, phase, status, received: now() };
  }

  observed(worker: number, timing: WorkerRequestTiming): void {
    const attempt = this.#attempt(worker, timing.requestId);
    if (!attempt) return;
    if (timing.state === "dispatched") {
      attempt.dispatched ??= { noticed: now(), queuedMs: timing.queuedMs };
    } else {
      attempt.server ??= timing;
    }
  }

  /** Keep what was knowable when the report was requested. During the
   * bounded snapshot wait an outstanding read can advance, retry or finish.
   * Revisit only that logical request; no new RPC or pinned history. */
  beginReport(identifyWorkspace: (workspace: string) => string) {
    const start = now();
    const initial = this.snapshot(identifyWorkspace, start);
    return () => {
      const end = now();
      const recent = initial.recent.map(row => {
        if (row.outcome !== "pending" && !row.attempts.some(a => a.workerInstance != null && a.workerMs == null)) return row;
        // An evicted read is unknown. A successor with the same method,
        // workspace or even RPC id cannot stand in for the original.
        const read = this.#rows.find(r => r.ordinal === row.logicalRequest);
        return { ...row, atCollectionEnd: read ? projectRead(read, end) : null };
      });
      return { ...initial, collectionElapsedMs: ms(end - start), recent };
    };
  }

  snapshot(identifyWorkspace: (workspace: string) => string, at = now()) {
    const recent = this.#rows.map(read => ({
      logicalRequest: read.ordinal, workspaceId: identifyWorkspace(read.workspace), method: read.method, origin: read.origin,
      ...(read.codeActionTrigger && { codeActionTrigger: read.codeActionTrigger }),
      ...projectRead(read, at),
    }));
    return { maximumReads: MAX_READS, omittedReads: this.#ordinal - recent.length, recent };
  }
}

function projectRead(read: Read, at: number) {
  const last = read.attempts.at(-1);
  const end = read.end ?? at;
  return {
    outcome: read.end == null ? "pending" : read.outcome,
    ...(read.codeActionCount != null && { codeActionCount: read.codeActionCount }),
    ...(read.servedBy != null && read.outcome === "returned" && !read.attempts.length && { servedBy: read.servedBy }),
    ...(read.outcome === "withdrawn" && { withdrawal: read.withdrawal }),
    issuedAgoMs: ms(at - read.start), elapsedMs: ms(end - read.start),
    waiting: read.waiting ? { reason: read.waiting.reason, elapsedMs: ms(end - read.waiting.since) } : null,
    waitsMs: { ...read.waits },
    // Includes SDK conversion AND any final client-side guard, not UI painting.
    providerTailMs: read.origin === "provider" && last?.settled != null ? ms(end - last.settled) : null,
    omittedAttempts: read.omitted,
    attempts: read.attempts.map((a, index) => ({
      attempt: index + read.omitted + 1,
      ...(a.withdrawnBeforeRetry && { withdrawnBeforeRetry: a.withdrawnBeforeRetry }),
      middlewareOffsetMs: ms(a.admitted - read.start),
      dispatchOffsetMs: ms(a.sent - read.start),
      rpcMs: ms((a.settled ?? at) - a.sent), rpcOutcome: a.settled == null ? "pending" : a.failed ? "rejected" : "resolved",
      replyToSdkMs: a.sdkResult != null && a.settled != null ? ms(a.sdkResult - a.settled) : null,
      workerInstance: a.wire?.worker ?? null,
      postOffsetMs: a.wire ? ms(a.wire.posted - read.start) : null,
      // A round trip to a dispatch notification, not one-way queue time.
      postToDispatchNoticeMs: a.wire && a.dispatched ? ms(a.dispatched.noticed - a.wire.posted) : null,
      receiptToDispatchMs: a.dispatched?.queuedMs ?? null,
      // A sample seen by the host, not a phase duration or proof that
      // the Worker is still in that phase. No extra snapshot RPC.
      ...(!a.server && a.settled == null && read.end == null && {
        dispatchNoticeAgoMs: a.dispatched ? ms(at - a.dispatched.noticed) : null,
        lastWorkerProgress: a.progress ? {
          sequence: a.progress.sequence, phase: a.progress.phase, status: a.progress.status,
          receivedAgoMs: ms(at - a.progress.received),
        } : null,
      }),
      workerMs: a.server?.elapsedMs ?? null,
      ...(a.server?.inputCheckpoints != null && { inputCheckpoints: a.server.inputCheckpoints }),
      serverSequence: a.server?.sequence ?? null,
      handlerOutcome: a.server?.handlerOutcome ?? null,
      phasesMs: a.server ? { ...a.server.phases } : null,
    })),
  };
}
