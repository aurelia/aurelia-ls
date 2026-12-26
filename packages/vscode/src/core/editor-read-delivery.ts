import { AsyncLocalStorage } from "node:async_hooks";
import type { CancellationToken } from "vscode";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import { untilContextCancellation } from "./context-readiness.js";
import { beginReadWait, markReadWithdrawal } from "./editor-request-timing.js";
import type { WatchImpact } from "./watch-impact.js";
import { isContentModifiedError } from "./lsp-facade.js";

// Bound waiting for local forwarding, not CPU work in the server.
const SEND_WAIT_MS = 1_000;
// The server may see a changed dependency before the client's 250 ms watcher batch.
const HOVER_RETRY_DELAY_MS = 300;

interface Target {
  readonly key: string;
  readonly language?: string;
  readonly current: () => boolean;
}

interface Attempt {
  readonly connection: symbol;
  readonly method: string;
  readonly key: string;
  readonly token?: CancellationToken;
  contextual: boolean;
  modified: boolean;
  policy?: { current(): boolean; dispose(): void };
}

// The SDK calls sendRequest inside a provider, then converts its result.
// Preserve typed refusal/context facts through conversion without keying
// by a potentially shared cancellation token or exposing them on the wire.
const invocation = new AsyncLocalStorage<Attempt>();

/** One connection's synchronized buffers. A revision advances *before* the
 * SDK has ordered the notification on the connection. In particular a
 * second read at that revision can still overtake a pending didChange. */
export class EditorReadDelivery {
  #revision = 0;
  #uncertain = 0;
  readonly #connection = Symbol();
  readonly #inputs = new Map<string, { pending: number; settled: number; failed: boolean }>();
  readonly #waiters = new Set<() => void>();
  #pending = 0;

  constructor(private readonly contextualRevision: () => number, private readonly watches?: WatchImpact) {}

  invalidate(): void {
    this.#uncertain++;
  }

  async forward(key: string, incremental: boolean, send: () => Promise<void>): Promise<void> {
    const revision = ++this.#revision;
    const input = this.#inputs.get(key) ?? { pending: 0, settled: 0, failed: false };
    this.#inputs.set(key, input);
    this.#pending++;
    input.pending++;
    let sent = false;
    try {
      await send();
      sent = true;
    } finally {
      // Another delta, or completion of an older open out of order, cannot
      // restore a missed base. Require a fresh full open or close on this URI.
      input.failed = !sent || revision < input.settled || (incremental && input.failed);
      input.settled = Math.max(input.settled, revision);
      if (--input.pending === 0 && !input.failed) this.#inputs.delete(key);
      if (--this.#pending === 0) for (const release of this.#waiters) release();
    }
  }

  async #waitForSends(token?: CancellationToken): Promise<void> {
    const stop = beginReadWait("forwarding");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let release!: () => void;
    try {
      const ready = new Promise<void>(resolve => {
        release = resolve;
        this.#waiters.add(release);
        timer = setTimeout(release, SEND_WAIT_MS);
      });
      await (token ? untilContextCancellation(ready, token).catch(() => undefined) : ready);
    } finally {
      this.#waiters.delete(release);
      clearTimeout(timer);
      stop?.();
    }
  }

  /** The provider owns a single replay budget through the SDK's conversion.
   * A direct protocol caller without a provider gets the same wire guard. */
  request<T>(
    method: string, target: Target, token: CancellationToken | undefined,
    send: (attempt: Pick<Attempt, "policy">) => Promise<T>, contextual: (value: T) => boolean,
  ): Promise<T | null> {
    const attempt = invocation.getStore();
    const run = async (turn: Attempt) => {
      try {
        const result = await send(turn);
        turn.contextual = contextual(result);
        return result;
      } catch (error) {
        // The SDK normally turns ContentModified into a null hover.
        turn.modified = isContentModifiedError(error);
        throw error;
      }
    };
    if (attempt?.connection === this.#connection && attempt.method === method
      && attempt.key === target.key && attempt.token === token) return run(attempt);
    return this.read(method, target, token, run);
  }

  async read<T>(
    method: string, target: Target, token: CancellationToken | undefined,
    next: (turn: Attempt) => T | PromiseLike<T>,
    confirm?: () => Promise<Target | null>,
  ): Promise<T | null> {
    if (confirm) {
      const active = await confirm();
      if (!active?.current()) return withdraw();
      target = active;
    }
    const current = () => !token?.isCancellationRequested && target.current();
    const hover = method === "textDocument/hover" && target.language != null && TEMPLATE_LANGUAGE_IDS.has(target.language);
    for (let attempt = 0; ; attempt++) {
      if (this.#pending) {
        await this.#waitForSends(token);
        if (!current()) return withdraw();
      }
      const watches = this.watches;
      if (watches?.waiting(null)) {
        if (!await watches.settle(null, token) || watches.waiting(null) || !current()) return withdraw();
      }
      if (this.#inputs.size || token?.isCancellationRequested || (attempt > 0 && !current())) return withdraw();
      const uncertain = this.#uncertain;
      const sync = this.#revision;
      const since = watches?.begin();
      const context = this.contextualRevision();
      const turn: Attempt = { connection: this.#connection, method, key: target.key, token, modified: false, contextual: false };
      let value: T;
      try {
        value = await invocation.run(turn, () => next(turn));
        if (value != null && current() && since != null && watches?.waiting(since)) {
          if (!await watches.settle(since, token) || watches.waiting(since)) return withdraw();
        }
      } catch (error) {
        if (!turn.modified || !hover || attempt || !current()) throw error;
        await waitForHoverRetry(token);
        if (!current()) throw error;
        continue;
      } finally {
        turn.policy?.dispose();
        watches?.end();
      }
      if (turn.modified && hover && !attempt && current()) {
        await waitForHoverRetry(token);
        if (current()) continue;
      }
      if (!current() || (turn.policy && !turn.policy.current())) return withdraw();
      // Raw watcher noise doesn't establish that a closed input changed.
      // Closed-file proofs stay with the server; route/form projections
      // retain their stricter workspace-wide input guard.
      if (turn.contextual && context !== this.contextualRevision()) return withdraw();
      if (uncertain !== this.#uncertain || (since != null && watches?.uncertain(since))) return withdraw();
      if (sync === this.#revision && (since == null || !watches?.changed(since))) return value;
      if (value == null || !hover || attempt || turn.contextual) return withdraw();
    }
  }
}

function withdraw(): null {
  markReadWithdrawal();
  return null;
}

async function waitForHoverRetry(token: CancellationToken | undefined): Promise<void> {
  const stop = beginReadWait("retry");
  let subscription: { dispose(): void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>(resolve => {
      timer = setTimeout(resolve, HOVER_RETRY_DELAY_MS);
      subscription = token?.onCancellationRequested(() => resolve());
    });
  } finally {
    clearTimeout(timer);
    subscription?.dispose();
    stop?.();
  }
}
