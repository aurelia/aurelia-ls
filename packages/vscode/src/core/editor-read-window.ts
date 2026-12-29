import { AsyncLocalStorage } from "node:async_hooks";
import type { CancellationToken, Disposable, Event, TextDocument, TextEditor } from "vscode";
import { CodeActionTriggerKind, LSPErrorCodes, ResponseError } from "vscode-languageserver-protocol";
import { AureliaProtocolRequest } from "@aurelia-ls/language-server/protocol";
import { beginReadWait } from "./editor-request-timing.js";

const MAX_QUEUE_WAIT_MS = 60_000;
// Allow an already active interaction to hand off to its next command (e.g.
// F12 after hover). A microtask drains before the Workbench can send it.
const HANDOFF_MS = 20;
const MAX_FOREGROUND_TURNS = 3;

const discovery = new AsyncLocalStorage<{ deadline: number; attempted: boolean }>();

/** One bound across an entire discovery read, including currentness retries.
 * A cancellation token can be shared by independent calls; it isn't an ID. */
export function withDiscoveryDeadline<T>(request: () => Promise<T>): Promise<T> {
  return discovery.run({ deadline: performance.now() + MAX_QUEUE_WAIT_MS, attempted: false }, request);
}

/** Re-entering the same discovery call can only use its remaining time. */
export function discoveryDeadline(): number | undefined {
  const pending = discovery.getStore();
  return pending?.attempted ? pending.deadline : undefined;
}

type Turn = "normal" | "foreground" | "inactive";
type WhileWaiting<T> = (offer: (answer: T) => boolean) => () => void;
interface Predecessor {
  readonly token: CancellationToken;
  readonly interest: CancellationToken;
  readonly current: () => boolean;
}

function pending(prior: Predecessor | undefined): boolean {
  return prior != null && !prior.token.isCancellationRequested && !prior.interest.isCancellationRequested && prior.current();
}

interface Waiter {
  readonly uri?: string;
  readonly prior?: Predecessor;
  readonly resume: () => void;
}

/**
 * Foreground work never waits for a slot. A hidden template pull can yield
 * to it or to the active pull it crossed. Keep unrelated pulls, protocol
 * replies, input synchronization and lifecycle traffic off the passive queue.
 */
export class EditorReadWindow {
  #running = 0;
  #foreground = 0;
  #serving = 0;
  #turns = 0;
  #handoff?: ReturnType<typeof setTimeout>;
  #visibility?: Disposable;
  readonly #inactive = new Set<Waiter>();
  readonly #passive = new Set<Waiter>();

  readonly #lastOffer = new WeakMap<TextDocument, number>();
  #repair?: { document: TextDocument; version: number; ready: Promise<void>; finish: () => void };
  #offered = false;

  /** Give a newly reported repair under the caret the marker gesture,
   * not a second passive operation. VS Code's marker auto trigger can
   * supersede an invocation even at the same position. Bound this to one
   * debounce interval (250 ms on 1.151), not the user's think time.
   * Neither overlapping pulls nor continuous edits can extend the slot. */
  offerRepair(document: TextDocument): void {
    if (this.#offered || this.#lastOffer.get(document) === document.version) return;
    this.#lastOffer.set(document, document.version);
    this.#offered = true;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const finish = () => {
      clearTimeout(timer);
      this.#repair = undefined;
      release();
      this.#drain();
    };
    const timer = setTimeout(finish, 250);
    this.#repair = { document, version: document.version, ready, finish };
  }

  afterRepair(document: TextDocument): Promise<void> | undefined {
    const offer = this.#repair;
    return offer?.document === document && offer.version === document.version ? offer.ready : undefined;
  }

  invokeRepair<T>(uri: string | undefined, request: () => Promise<T>): Promise<T> {
    const offer = this.#repair;
    if (!offer || offer.document.isClosed || offer.document.version !== offer.version
      || offer.document.uri.toString() !== uri) return request();
    // Dispatch the real request first. No waiting for its answer, resolve
    // or an automatic provider. None of those can authorize an edit here.
    try { return this.run(request); }
    finally { offer.finish(); }
  }

  run<T>(request: () => Promise<T>, turn: Turn = "normal"): Promise<T> {
    this.#running++;
    if (turn === "foreground") {
      this.#foreground++;
      clearTimeout(this.#handoff);
      this.#handoff = undefined;
    }
    if (turn === "inactive") this.#serving++;
    const release = () => {
      this.#running--;
      if (turn === "inactive") this.#serving--;
      if (turn === "foreground") {
        this.#foreground--;
        if (this.#inactive.size) {
          this.#turns++;
          if (!this.#foreground && this.#turns < MAX_FOREGROUND_TURNS) {
            this.#handoff = setTimeout(() => {
              this.#handoff = undefined;
              this.#drain();
            }, HANDOFF_MS);
          }
        }
      }
      this.#drain();
    };
    try {
      // Observe settlement without another async return between the
      // provider's final presentation check and the SDK.
      const result = Promise.resolve(request());
      void result.then(release, release);
      return result;
    } catch (error) {
      release();
      // Preserve direct throws as rejections, including protocol refusal data.
      return Promise.resolve().then(() => { throw error; });
    }
  }

  #drain(): void {
    if (this.#inactive.size) {
      // Admit one live pull even during a continuous stream of user requests.
      // A stalled converter on an earlier hover is not occupying the Worker.
      const next = this.#inactive.values().next().value;
      if (!this.#serving && (this.#turns >= MAX_FOREGROUND_TURNS
        || (!this.#foreground && !this.#handoff && !pending(next?.prior)))) {
        this.#turns = 0;
        next?.resume();
      }
    } else if (!this.#running && !this.#repair) {
      this.#offered = false;
      this.#passive.values().next().value?.resume();
    }
  }

  inactive<T>(
    token: CancellationToken, current: () => boolean, request: () => Promise<T>,
    uri: string, onVisible: Event<readonly TextEditor[]>, prior?: Predecessor,
  ): Promise<T> {
    if (!this.#foreground && !this.#inactive.size && !this.#serving && !pending(prior)) return this.run(request);
    // One observer for the whole refresh wave, not one per open tab.
    this.#visibility ??= onVisible(editors => {
      const visible = new Set(editors.map(editor => editor.document.uri.toString()));
      for (const waiter of this.#inactive) {
        if (waiter.uri && visible.has(waiter.uri)) waiter.resume();
      }
    });
    return this.#enqueue(token, current, request, uri, undefined, prior);
  }

  background<T>(
    token: CancellationToken | undefined, current: () => boolean, request: () => Promise<T>,
    whileWaiting?: WhileWaiting<NoInfer<T>>,
  ): Promise<T> {
    const read = discovery.getStore();
    const first = read && !read.attempted;
    if (read) read.attempted = true;
    if (!this.#running && !this.#inactive.size && !this.#repair) return this.run(request);
    return this.#enqueue(token, current, request, undefined, first ? whileWaiting : undefined);
  }

  #enqueue<T>(
    token: CancellationToken | undefined, current: () => boolean, request: () => Promise<T>, uri?: string,
    whileWaiting?: WhileWaiting<T>, prior?: Predecessor,
  ): Promise<T> {
    const queue = uri ? this.#inactive : this.#passive;
    const stop = beginReadWait(uri ? "inactive" : "passive");
    return new Promise<T>(resolve => {
      // Registration can synchronously resume the waiter before it
      // returns a cleanup function. The callback must see an empty slot.
      let stopOffering: (() => void) | undefined = undefined;
      // Another provider's release or a visibility event can drain this
      // queue. The resumed request must still run in its own delivery,
      // timing and retry context, not the context of whoever woke it.
      const resume = AsyncLocalStorage.bind((projection?: { value: T }) => {
        if (!queue.delete(waiter)) return false;
        stop?.();
        stopOffering?.();
        clearTimeout(timer);
        cancellation?.dispose();
        priorCancelled?.dispose();
        editorChanged?.dispose();
        if (projection) {
          resolve(projection.value);
          this.#drain();
          return true;
        }
        if (uri && !queue.size) {
          this.#visibility?.dispose();
          this.#visibility = undefined;
          this.#turns = 0;
          clearTimeout(this.#handoff);
          this.#handoff = undefined;
        }
        // Every withdrawal must still hand off its slot. ContentModified on
        // a diagnostic is *not* safe: the SDK translates it to an empty report.
        resolve(this.run(async () => {
          if (token?.isCancellationRequested) {
            throw new ResponseError(LSPErrorCodes.RequestCancelled, "Cancelled before dispatch.");
          }
          if (!current()) {
            if (uri) {
              throw new ResponseError(LSPErrorCodes.ServerCancelled, "Document changed before dispatch.", { retriggerRequest: true });
            }
            throw new ResponseError(LSPErrorCodes.ContentModified, "Editor changed before dispatch.");
          }
          return request();
        }, uri ? "inactive" : "normal"));
        return false;
      });
      // A stuck predecessor must not disable live readers forever. This
      // bounds queueing only; never time out an actual operation here.
      const end = uri ? undefined : discovery.getStore()?.deadline;
      const remaining = end == null ? MAX_QUEUE_WAIT_MS : Math.max(0, end - performance.now());
      const timer = setTimeout(resume, remaining);
      const waiter = { uri, resume, prior };
      queue.add(waiter);
      // Do not dispose before a synchronously firing subscription returns.
      const cancellation = token?.onCancellationRequested(() => queueMicrotask(resume));
      // The leading wire's release drains normally. Losing interest can
      // release the queue earlier, even if the server hasn't replied.
      const wake = () => queueMicrotask(() => this.#drain());
      const priorCancelled = prior?.token.onCancellationRequested(wake);
      const editorChanged = prior?.interest.onCancellationRequested(wake);
      stopOffering = whileWaiting?.(value =>
        !token?.isCancellationRequested && current() && resume({ value }));
      if (!queue.has(waiter)) stopOffering?.(); // Synchronous offer during registration.
      if (token?.isCancellationRequested || !remaining) resume();
    });
  }
}

export function isBackgroundRead(method: string, params: unknown): boolean {
  switch (method) {
    case "textDocument/codeAction":
      return (params as { context?: { triggerKind?: number } } | undefined)
        ?.context?.triggerKind === CodeActionTriggerKind.Automatic;
    case AureliaProtocolRequest.SourceOwnership:
      // Embedded validation decides whether VS Code must reopen the document
      // in Aurelia HTML. Do not postpone that identity change behind decorations:
      // it can revoke a refactoring already being reviewed in another editor.
      return (params as { embeddedValidation?: unknown } | undefined)?.embeddedValidation == null;
    case "textDocument/documentHighlight":
    case "textDocument/foldingRange":
    case "textDocument/semanticTokens/full":
    case AureliaProtocolRequest.RelatedFileSources:
      return true;
    default:
      return false;
  }
}
