import type { CancellationToken, Disposable } from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { DidChangeWatchedFilesNotification, type FileEvent } from "vscode-languageserver-protocol";
import {
  AURELIA_WATCH_IMPACT_SCHEMA, AureliaProtocolNotification, isWatchImpactMarker,
} from "@aurelia-ls/language-server/protocol";
import { untilContextCancellation } from "./context-readiness.js";
import { beginReadWait } from "./editor-request-timing.js";

const WINDOW_MS = 250;
const WAIT_MS = 1_000;
const MAX_PENDING_RECEIPTS = 128;

interface Batch {
  id: number;
  changes: FileEvent[];
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Activation {
  id: number;
  event: FileEvent;
  unmatched: number;
  deliveredBeforeNext?: () => boolean;
  admissionDeadline?: () => number | undefined;
  approved?: boolean;
}

/** One watcher stream per client. Only active readers need impact receipts.
 * New reads wait for the SDK hand-off, not earlier readers' acknowledgments.
 * Batch ids never repeat, even if a Worker is replaced under this client. */
export class WatchImpact {
  #id = 0;
  #changed = 0;
  #unknown = 0;
  #readers = 0;
  #queue?: Batch;
  #registration?: Disposable;
  #client?: LanguageClient;
  #failed: FileEvent[] = [];
  #session = 0;
  #activation?: Activation;
  readonly #sending = new Set<number>();
  readonly #pending = new Set<number>();
  readonly #waiters = new Set<() => void>();

  attach(client: LanguageClient): void {
    // The SDK restores this subscription on every Worker restart.
    this.#registration = client.onNotification(AureliaProtocolNotification.WatchImpact, (data: unknown) => {
      if (!isWatchImpactMarker(data) || !("changed" in data) || typeof data.changed !== "boolean"
        || !this.#pending.delete(data.id)) return;
      if (data.changed) this.#changed = Math.max(this.#changed, data.id);
      this.#notify();
    });
    this.#client = client;
  }

  reset(): void {
    this.#session++;
    this.#failed = [];
    this.#unknown = ++this.#id;
    const queue = this.#queue;
    if (queue) {
      this.#queue = undefined;
      clearTimeout(queue.timer);
      queue.resolve(); // A retired connection must never flush into its successor.
    }
    this.#pending.clear();
    this.#activation = undefined;
    this.#sending.clear();
    this.#notify();
  }

  /** Package and native config events have a separate, global sender.
   * Re-admission can prove it is safe to ask again, never that the old
   * answer was unchanged. Keep at most one overlapping handoff alive. */
  activation(
    event: FileEvent, admitted: Promise<boolean>, deliveredBeforeNext?: () => boolean,
    admissionDeadline?: () => number | undefined,
  ): void {
    if (!this.#readers && !this.#waiters.size) return;
    const previous = this.#activation;
    // One rewrite can fire twice during preflight. Only transfer the wait
    // if the previous notification was delivered, not merely queued. Its
    // eventual admission cannot approve anything: only the last id can.
    const repeated = previous && previous.event.uri === event.uri && previous.event.type === event.type
      && previous.unmatched < MAX_PENDING_RECEIPTS && previous.deliveredBeforeNext?.();
    if (previous && !repeated) this.#unknown = this.#id;
    const id = ++this.#id;
    this.#activation = { id, event, deliveredBeforeNext, admissionDeadline, unmatched: repeated ? previous.unmatched + 1 : 1 };
    if (previous) this.#notify();
    const finish = (ok: boolean) => {
      if (this.#activation?.id !== id) return;
      this.#activation.approved = ok;
      this.#activation = undefined;
      if (ok) this.#changed = Math.max(this.#changed, id);
      else this.#unknown = Math.max(this.#unknown, id);
      this.#notify();
    };
    void admitted.then(finish, () => finish(false));
  }

  /** Only suppress the SDK duplicate while the exact global handoff
   * is pending. A missing, different or later event stays uncertain. */
  matchesActivation(event: FileEvent): boolean {
    const active = this.#activation;
    if (!active || !active.unmatched || active.event.uri !== event.uri || active.event.type !== event.type) return false;
    active.unmatched--;
    return true;
  }

  dispose(): void {
    this.reset();
    this.#registration?.dispose();
    this.#registration = undefined;
    this.#client = undefined;
  }

  /** For negotiated sessions, preserve all file events in the original order
   * but bound the SDK's trailing debounce. Otherwise continuous writes can
   * indefinitely postpone the only notification that can release a reader. */
  observe(event: FileEvent, fallback: () => Promise<void>): Promise<void> {
    const offered: unknown = this.#client?.initializeResult?.capabilities.experimental;
    if (offered == null || typeof offered !== "object" || !("aureliaWatchImpact" in offered)
      || offered.aureliaWatchImpact !== AURELIA_WATCH_IMPACT_SCHEMA) {
      const id = ++this.#id;
      this.#sending.add(id);
      this.#changed = id;
      this.#notify();
      return this.#post(id, fallback);
    }
    if (!this.#queue) {
      const id = ++this.#id;
      this.#sending.add(id);
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
      const flush = () => { if (this.#queue?.id === id) this.#flush(); };
      const timer = setTimeout(flush, WINDOW_MS);
      this.#queue = { id, changes: [], promise, resolve, reject, timer };
      if (this.#waiters.size) queueMicrotask(flush);
    }
    this.#queue.changes.push(event);
    this.#notify();
    return this.#queue.promise;
  }

  #flush(): void {
    const batch = this.#queue;
    const client = this.#client;
    if (!batch || !client) return;
    this.#queue = undefined;
    clearTimeout(batch.timer);
    const { id } = batch;
    const changes = this.#failed.concat(batch.changes);
    this.#failed = [];
    const session = this.#session;
    const marker = this.#readers > 0;
    if (marker) {
      if (this.#pending.size >= MAX_PENDING_RECEIPTS) {
        this.#unknown = id;
        this.#pending.clear();
      }
      this.#pending.add(id);
    }
    void this.#post(id, () => client.sendNotification(DidChangeWatchedFilesNotification.type.method, {
      changes,
      ...(marker && { aureliaWatchImpact: { schema: AURELIA_WATCH_IMPACT_SCHEMA, id } }),
    })).then(batch.resolve, error => {
      // Match the SDK's recovery: return rejected events to the next
      // normal batch. Never deliver a retired session's queue to a new one.
      if (session === this.#session) this.#failed = changes.concat(this.#failed);
      batch.reject(error);
    });
  }

  async #post(id: number, send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (error) {
      this.#unknown = Math.max(this.#unknown, id);
      this.#pending.delete(id);
      throw error;
    } finally {
      this.#sending.delete(id);
      this.#notify();
    }
  }

  #notify(): void {
    for (const waiter of this.#waiters) waiter();
  }

  begin(): number {
    this.#readers++;
    // A diagnostic can start with an open batch. A subsequent write
    // coalesced into that same id must be included in the overlap proof.
    return this.#queue ? this.#queue.id - 1 : this.#id;
  }

  end(): void {
    if (--this.#readers === 0) {
      this.#pending.clear();
      // Another provider may still be awaiting admission before begin().
      if (!this.#waiters.size) this.#activation = undefined;
    }
  }

  /** null at entry means only ordering is required. At delivery every
   * crossing batch must also have been classified by this exact Worker. */
  waiting(since: number | null): boolean {
    if (this.#sending.size || this.#activation) return true;
    if (since != null) for (const id of this.#pending) if (id > since) return true;
    return false;
  }

  changed(since: number): boolean {
    return this.#changed > since;
  }

  uncertain(since: number): boolean {
    return this.#unknown > since;
  }

  /** After the ordinary watch wait, an unresolved batch is never a reason
   * to keep waiting. Only a specific, already notified workspace status can
   * authorize a new hover. A later notice cannot inherit this reservation. */
  reserveHover(since: number) {
    const active = this.#activation;
    if (!active || active.id <= since || this.uncertain(since) || this.#sending.size) return;
    for (const id of this.#pending) if (id > since) return;
    const until = active.admissionDeadline?.();
    if (until == null || !Number.isFinite(until) || until <= performance.now()) return;
    const last = this.#id;
    let confirmed = false;
    const current = () => confirmed && this.#id === last && !this.uncertain(since)
      && active.admissionDeadline?.() === until && performance.now() < until;
    let cancel!: () => void;
    const ready = new Promise<void>(resolve => {
      const finish = () => {
        if (!this.#waiters.delete(check)) return;
        confirmed = active.approved === true;
        clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (this.#id !== last || this.#activation !== active || this.uncertain(since)) finish();
      };
      const timer = setTimeout(finish, until - performance.now());
      this.#waiters.add(check);
      cancel = finish;
    });
    return { ready, current, cancel };
  }

  async settle(since: number | null, token?: CancellationToken): Promise<boolean> {
    const before = this.#unknown;
    const stop = beginReadWait("watch");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let check!: () => void;
    try {
      const ready = new Promise<boolean>(resolve => {
        check = () => {
          if (before !== this.#unknown) resolve(false);
          else if (!this.waiting(since)) resolve(true);
        };
        this.#waiters.add(check);
        // Bound the *reader*, not the Worker: synchronous analysis may run
        // much longer than this before returning the candidate to validate.
        timer = setTimeout(() => resolve(false), WAIT_MS);
        this.#flush();
        check();
      });
      return await (token ? untilContextCancellation(ready, token).catch(() => false) : ready);
    } finally {
      this.#waiters.delete(check);
      if (!this.#readers && !this.#waiters.size) this.#activation = undefined;
      clearTimeout(timer);
      stop?.();
    }
  }
}
