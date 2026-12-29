import { AsyncLocalStorage } from "node:async_hooks";
import type { CancellationToken } from "vscode";
import { CancellationTokenSource } from "vscode-languageserver-protocol";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import { untilContextCancellation } from "./context-readiness.js";
import { beginReadWait, markReadWithdrawal, type ReadWithdrawal } from "./editor-request-timing.js";
import type { WatchImpact } from "./watch-impact.js";
import { isContentModifiedError, isRequestCancelledError } from "./lsp-facade.js";
import { StartupOwnership } from "./startup-ownership.js";

// Bound waiting for local forwarding, not CPU work in the server.
const SEND_WAIT_MS = 1_000;
// The server may see a changed dependency before the client's 250 ms watcher batch.
const HOVER_RETRY_DELAY_MS = 300;

interface Target {
  readonly key: string;
  readonly language?: string;
  readonly current: () => boolean;
  readonly retired?: () => boolean;
  readonly hoverInterest?: CancellationToken;
  readonly activeCompletion?: () => boolean;
  readonly onStale?: () => never;
  readonly onAccepted?: (current: () => boolean) => void;
}

interface Attempt {
  readonly connection: symbol;
  readonly revision: number;
  readonly method: string;
  readonly key: string;
  readonly token?: CancellationToken;
  contextual: boolean;
  modified: boolean;
  acceptRelated?: () => void;
  policy?: { current(): boolean; dispose(): void };
}

// The SDK calls sendRequest inside a provider, then converts its result.
// Preserve typed refusal/context facts through conversion without keying
// by a potentially shared cancellation token or exposing them on the wire.
const invocation = new AsyncLocalStorage<Attempt>();

// The SDK replaces a rejected JSON-RPC request with its own CancellationError.
// Carry the local interruption evidence only within that observed provider
// invocation, never across attempts which happen to share the same token.
export const observedDiagnostic = new AsyncLocalStorage<{
  readonly uri: string;
  readonly token: CancellationToken;
  interruptedAt?: number;
}>();

/** The converter can outlive the wire reply. Commit the extra projection only
 * if this provider attempt survives conversion, policy and currentness. */
export function onAcceptedHover(uri: string, token: CancellationToken, accept: () => void): boolean {
  const turn = invocation.getStore();
  if (!turn || turn.method !== "textDocument/hover" || turn.key !== uri || turn.token !== token || turn.acceptRelated) return false;
  turn.acceptRelated = accept;
  return true;
}

function hasSuggestions(value: unknown): boolean {
  if (Array.isArray(value)) return value.length !== 0;
  return value != null && typeof value === "object" && "items" in value
    && Array.isArray(value.items) && value.items.length !== 0;
}

/** One connection's synchronized buffers. A revision advances *before* the
 * SDK has ordered the notification on the connection. In particular a
 * second read at that revision can still overtake a pending didChange. */
export class EditorReadDelivery {
  readonly startup = new StartupOwnership();
  readonly #pulls = new Set<CancellationTokenSource>();
  #revision = 0;
  #uncertain = 0;
  readonly #connection = Symbol();
  readonly #inputs = new Map<string, { pending: number; settled: number; failed: boolean }>();
  readonly #waiters = new Set<() => void>();
  readonly #admissions = new Set<() => void>();
  #pending = 0;
  #cleanOpen?: WeakRef<object>;
  #preview?: number;

  constructor(private readonly contextualRevision: () => number, private readonly watches?: WatchImpact) {}

  /** The provider owns its token through conversion, support reporting and
   * any SDK retry. Give only this wire attempt a second cancellation source:
   * the Worker can poll it while synchronous work blocks the next didChange. */
  async diagnostic<T>(
    caller: CancellationToken | undefined,
    send: (wire: CancellationToken | undefined) => Promise<T>,
    uri?: string,
  ): Promise<T> {
    if (!caller || caller.isCancellationRequested) return send(caller);
    const wire = new CancellationTokenSource();
    const subscription = caller.onCancellationRequested(() => wire.cancel());
    this.#pulls.add(wire);
    try {
      return await send(wire.token);
    } catch (error) {
      // The SDK's token is still live. Keep the failed RPC distinct from
      // the reason its provider withdrew, without masking other failures.
      if (wire.token.isCancellationRequested && !caller.isCancellationRequested && isRequestCancelledError(error)) {
        markReadWithdrawal("input-changed");
        const observation = observedDiagnostic.getStore();
        if (observation?.token === caller && observation.uri === uri) {
          observation.interruptedAt = this.contextualRevision();
        }
      }
      throw error;
    } finally {
      this.#pulls.delete(wire);
      subscription.dispose();
      wire.dispose();
    }
  }

  /** The queue can outlive a provider's inputs even if its own text
   * didn't change. Match the exact invocation, not merely a shared token. */
  crossedInput(method: string, key: string | undefined, token: CancellationToken | undefined): boolean {
    const turn = invocation.getStore();
    return turn?.connection === this.#connection && turn.method === method && turn.key === key
      && turn.token === token && turn.revision !== this.#revision;
  }

  invalidate(): void {
    this.#uncertain++;
    for (const cancel of this.#admissions) cancel();
  }

  async forward(key: string, kind: "open" | "change" | "close", send: () => Promise<void>, cleanScript?: object): Promise<void> {
    const revision = ++this.#revision;
    this.#preview = kind === "close" && cleanScript && this.#cleanOpen?.deref() === cleanScript ? revision : undefined;
    this.#cleanOpen = kind === "open" && cleanScript ? new WeakRef(cleanScript) : undefined;
    for (const cancel of this.#admissions) cancel();
    const input = this.#inputs.get(key) ?? { pending: 0, settled: 0, failed: false };
    this.#inputs.set(key, input);
    this.#pending++;
    input.pending++;
    // A real edit already makes every earlier pull on this connection
    // undeliverable, even for another file. Interrupt that work only after
    // the SDK posts the edit, never a successor issued during the handoff.
    const obsolete = kind === "change" && this.#pulls.size ? [...this.#pulls] : undefined;
    let sent = false;
    try {
      await send();
      sent = true;
      if (obsolete) for (const pull of obsolete) if (this.#pulls.has(pull)) pull.cancel();
    } finally {
      // Another delta, or completion of an older open out of order, cannot
      // restore a missed base. Require a fresh full open or close on this URI.
      input.failed = !sent || revision < input.settled || (kind === "change" && input.failed);
      if (input.failed) this.#cleanOpen = this.#preview = undefined;
      input.settled = Math.max(input.settled, revision);
      if (--input.pending === 0 && !input.failed) this.#inputs.delete(key);
      if (--this.#pending === 0) for (const release of this.#waiters) release();
    }
  }

  async #awaitAdmission(
    admission: { ready: Promise<void>; cancel: () => void },
    caller: CancellationToken, interest: CancellationToken,
  ): Promise<void> {
    const stop = beginReadWait("admission");
    const { cancel } = admission;
    this.#admissions.add(cancel);
    let callerChanged: { dispose(): void } | undefined;
    let editorChanged: { dispose(): void } | undefined;
    try {
      callerChanged = caller.onCancellationRequested(cancel);
      editorChanged = interest.onCancellationRequested(cancel);
      if (caller.isCancellationRequested || interest.isCancellationRequested) cancel();
      await admission.ready;
    } finally {
      this.#admissions.delete(cancel);
      cancel(); // Also release the admission if listener setup threw.
      callerChanged?.dispose();
      editorChanged?.dispose();
      stop?.();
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
    const withdraw = (reason: ReadWithdrawal): null => {
      if (token?.isCancellationRequested) return null;
      markReadWithdrawal(reason);
      return target.onStale?.() ?? null;
    };
    const superseded = () => withdraw(target.retired?.() ? "session" : "presentation");
    if (confirm) {
      const active = await confirm();
      if (!active?.current()) return superseded();
      target = active;
    }
    let recovering = false;
    const current = () => !token?.isCancellationRequested && target.current()
      && (!recovering || (!target.hoverInterest?.isCancellationRequested && target.activeCompletion?.() !== false));
    const hover = method === "textDocument/hover" && target.language != null && TEMPLATE_LANGUAGE_IDS.has(target.language);
    for (let attempt = 0; ; attempt++) {
      if (this.#pending) {
        await this.#waitForSends(token);
        if (!current()) return superseded();
      }
      const watches = this.watches;
      if (watches?.waiting(null)) {
        const settled = await watches.settle(null, token);
        if (!current()) return superseded();
        if (!settled || watches.waiting(null)) return withdraw(watches.waiting(null) ? "watch-pending" : "watch-uncertain");
      }
      if (token?.isCancellationRequested || (attempt > 0 && !current())) return superseded();
      if (this.#inputs.size) return withdraw("input-uncertain");
      const uncertain = this.#uncertain;
      const sync = this.#revision;
      const since = watches?.begin();
      const context = this.contextualRevision();
      const turn: Attempt = { connection: this.#connection, revision: sync, method, key: target.key, token, modified: false, contextual: false };
      let value: T | null;
      try {
        value = await invocation.run(turn, () => next(turn));
        if (value != null && current() && since != null && watches?.waiting(since)) {
          const settled = await watches.settle(since, token);
          if (!current()) return superseded();
          // A real confirmation can be behind synchronous analysis. Give
          // only a still-live ordinary provider its existing one retry.
          // Never hold or release the old projection as a valid answer.
          const interest = target.hoverInterest;
          if (!settled && hover && !attempt && !turn.contextual && !turn.modified && token && interest
            && !interest.isCancellationRequested && uncertain === this.#uncertain && !this.#inputs.size) {
            const admission = watches.reserveHover(since);
            if (admission) {
              recovering = true;
              value = null;
              const inputs = this.#revision;
              markReadWithdrawal("watch-pending");
              await this.#awaitAdmission(admission, token, interest);
              if (!current()) return superseded();
              if (turn.policy && !turn.policy.current()) return withdraw("policy");
              if (inputs !== this.#revision || uncertain !== this.#uncertain) return withdraw("input-changed");
              if (!admission.current()) return withdraw(watches.uncertain(since) ? "watch-uncertain" : "watch-pending");
              continue;
            }
          }
          if (!settled || watches.waiting(since)) return withdraw(watches.uncertain(since) ? "watch-uncertain" : "watch-pending");
        }
        // A modifier gesture can briefly open a definition under the
        // pointer. If the clean open alone overtook this answer, give its
        // close a chance to arrive before spending the single fresh read.
        // Never accept the old answer, even when both were clean.
        const interest = target.hoverInterest;
        if (hover && !attempt && value != null && !turn.contextual && !turn.modified && token && interest
          && this.#revision === sync + 1 && this.#cleanOpen && this.contextualRevision() === context
          && this.#uncertain === uncertain && current() && !interest.isCancellationRequested) {
          recovering = true;
          let cancel!: () => void;
          const ready = new Promise<void>(resolve => { cancel = resolve; });
          const timer = setTimeout(cancel, HOVER_RETRY_DELAY_MS);
          try {
            await this.#awaitAdmission({ ready, cancel }, token, interest);
          } finally {
            clearTimeout(timer);
          }
        }
      } catch (error) {
        if (!turn.modified || !hover || attempt || !current()) throw error;
        markReadWithdrawal("stale-result");
        await waitForHoverRetry(token);
        if (!current()) throw error;
        continue;
      } finally {
        turn.policy?.dispose();
        watches?.end();
      }
      if (turn.modified && hover && !attempt && current()) {
        markReadWithdrawal("stale-result");
        await waitForHoverRetry(token);
        if (current()) continue;
      }
      if (!current()) return superseded();
      if (turn.policy && !turn.policy.current()) return withdraw("policy");
      // Raw watcher noise doesn't establish that a closed input changed.
      // Closed-file proofs stay with the server; route/form projections
      // retain their stricter workspace-wide input guard.
      if (turn.contextual && context !== this.contextualRevision()) return withdraw("context");
      if (uncertain !== this.#uncertain) return withdraw("input-uncertain");
      if (since != null && watches?.uncertain(since)) return withdraw("watch-uncertain");
      if (sync === this.#revision && (since == null || !watches?.changed(since))) {
        if (hover && value != null && !turn.modified && context === this.contextualRevision()) turn.acceptRelated?.();
        if (target.onAccepted) {
          // A command context can be queued behind a previous publication.
          // After releasing watch receipts any new input revokes this handoff.
          const input = this.contextualRevision();
          target.onAccepted(() => current() && sync === this.#revision && uncertain === this.#uncertain
            && input === this.contextualRevision());
        }
        return value;
      }
      const reason = sync !== this.#revision ? "input-changed" : "watch-changed";
      if (value == null || attempt || turn.contextual) return withdraw(reason);
      if (!hover) {
        // Ctrl+Space can open and immediately close the declaration under
        // the pointer. Even a clean preview may transfer newer bytes. Ask
        // once more only for the same live invocation, never reuse the list.
        // A clean open leaves the contextual revision alone; close adds one.
        if (!target.activeCompletion?.() || !token || !hasSuggestions(value) || this.#inputs.size
          || this.#preview !== sync + 2 || this.contextualRevision() !== context + 1
          || (since != null && watches?.changed(since))) return withdraw(reason);
        recovering = true;
      }
      markReadWithdrawal(reason);
    }
  }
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
