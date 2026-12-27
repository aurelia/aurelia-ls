import { AsyncLocalStorage } from "node:async_hooks";
import type { MessagePort } from "node:worker_threads";
import type { Message, MessageStrategy } from "vscode-jsonrpc/node";
import { observeSemanticRuntimePhases } from "@aurelia-ls/semantic-runtime";
import type { AureliaSupportRequestOutcome } from "./protocol.js";
import {
  isEditorReadMethod, SEMANTIC_READ_PHASES, WORKER_REQUEST_SCHEMA,
  type WorkerPhaseTimes, type WorkerReadPhase, type WorkerRequestTiming,
} from "./worker-request-protocol.js";

const current = new AsyncLocalStorage<TimedRequest>();
const semanticPhases: ReadonlySet<string> = new Set(SEMANTIC_READ_PHASES);
const milliseconds = (value: number) => Math.max(0, Math.round(value));

class TimedRequest {
  readonly phases: WorkerPhaseTimes = {};
  readonly #open = new Map<WorkerReadPhase, { depth: number; started: number }>();
  sequence: number | null = null;
  handlerOutcome?: AureliaSupportRequestOutcome;
  inputCheckpoints = 0;
  done = false;

  constructor(readonly id: number) {}

  get inHandler(): boolean {
    return !this.done && this.#open.has("handler");
  }

  /** Accumulate repeated non-overlapping intervals; a nested interval of the same kind counts once. */
  phase(label: WorkerReadPhase, start: boolean, at = performance.now()): void {
    if (this.done) return;
    const active = this.#open.get(label);
    if (start) {
      if (active) active.depth++;
      else this.#open.set(label, { depth: 1, started: at });
    } else if (active && --active.depth === 0) {
      this.#open.delete(label);
      this.phases[label] = (this.phases[label] ?? 0) + Math.max(0, at - active.started);
    }
  }

  measure(label: WorkerReadPhase): () => void {
    this.phase(label, true);
    return () => this.phase(label, false);
  }
}

/** Sample at the phase boundary. A deferred flush may run in a different
 * async context, and detached callbacks may outlive the handler. */
export function currentWorkerReadId(): number | undefined {
  const request = current.getStore();
  return request?.inHandler ? request.id : undefined;
}

/** A host lookup can use an editor value or verified directory evidence.
 * Count the existing checkpoint without retaining the descriptor, reading
 * the clock, or making any extra call into the project. */
export function observeWorkerInputCheckpoint(): void {
  const request = current.getStore();
  if (request?.inHandler) request.inputCheckpoints++;
}

/** Link to the existing server ledger without changing where its duration starts. */
export function observeWorkerHandler(sequence: number): ((outcome: AureliaSupportRequestOutcome) => void) | undefined {
  const request = current.getStore();
  if (!request || request.done || request.sequence !== null) return;
  request.sequence = sequence;
  const stop = request.measure("handler");
  return outcome => {
    stop();
    request.handlerOutcome = outcome;
  };
}

export function observeWorkerConfiguration(): (() => void) | undefined {
  return current.getStore()?.measure("configuration");
}

/** Worker receipt and JSON-RPC dispatch are separate turns. Queueing before
 * the port is serviced is visible to the client via the dispatch notice,
 * not part of queuedMs. Do not compare clocks across this boundary. */
export function installWorkerRequestTiming(port: MessagePort): MessageStrategy {
  const received = new WeakMap<object, number>();
  const onMessage = (message: unknown) => {
    if (message != null && typeof message === "object" && "method" in message && isEditorReadMethod(message.method)) {
      received.set(message, performance.now());
    }
  };
  port.on("message", onMessage);
  const stop = observeSemanticRuntimePhases((name, status, at?: number) => {
    if (semanticPhases.has(name)) current.getStore()?.phase(name as WorkerReadPhase, status === "started", at);
  });
  port.once("close", () => {
    port.off("message", onMessage);
    stop();
  });
  function publish(event: WorkerRequestTiming): void {
    try { port.postMessage(event); } catch { /* Retirement cannot change a request result. */ }
  }
  return {
    handleMessage(message: Message, next) {
      const arrival = received.get(message);
      if (arrival === undefined || !("id" in message) || typeof message.id !== "number") return next(message);
      const key = { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, requestId: message.id } as const;
      const start = performance.now();
      publish({ ...key, state: "dispatched", queuedMs: milliseconds(start - arrival) });
      const request = new TimedRequest(message.id);
      return current.run(request, async () => {
        try {
          await next(message);
        } finally {
          request.done = true;
          for (const phase of Object.keys(request.phases) as WorkerReadPhase[]) {
            request.phases[phase] = milliseconds(request.phases[phase]!);
          }
          publish({ ...key, state: "finished", elapsedMs: milliseconds(performance.now() - start),
            sequence: request.sequence, phases: request.phases,
            ...(request.handlerOutcome && { handlerOutcome: request.handlerOutcome }),
            ...(request.sequence != null && { inputCheckpoints: request.inputCheckpoints }) });
        }
      });
    },
  };
}
