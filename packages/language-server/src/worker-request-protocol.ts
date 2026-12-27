import type { AureliaSupportRequestOutcome } from "./protocol.js";

/** Negotiated Worker-only observations. Never add anything to JSON-RPC requests or results. */
export const WORKER_REQUEST_SCHEMA = "aurelia-worker-request/1" as const;

export const EDITOR_READ_METHODS = [
  "textDocument/hover", "textDocument/completion", "textDocument/definition", "textDocument/references",
  "textDocument/diagnostic", "textDocument/inlayHint", "textDocument/semanticTokens/full",
  "textDocument/foldingRange", "textDocument/documentHighlight", "textDocument/codeAction",
  "aurelia/sourceOwnership", "aurelia/getRelatedFileSources", "aurelia/getRelatedFiles",
  "aurelia/workspaceStatus", "aurelia/resourceInventory", "aurelia/analysisLimitations",
] as const;
export type EditorReadMethod = typeof EDITOR_READ_METHODS[number];
export function isEditorReadMethod(value: unknown): value is EditorReadMethod {
  return EDITOR_READ_METHODS.includes(value as EditorReadMethod);
}

export const SEMANTIC_READ_PHASES = [
  "app-preflight", "app-construction", "app-commit", "child-preparation", "overlay-build",
  "overlay-diagnostics", "operation-validation", "type-system", "template-compilation", "workspace-discovery",
  "compact-ownership", "ownership-sources",
] as const;
export const WORKER_READ_PHASES = ["configuration", "handler", ...SEMANTIC_READ_PHASES] as const;
export type WorkerReadPhase = typeof WORKER_READ_PHASES[number];
export type WorkerPhaseTimes = Partial<Record<WorkerReadPhase, number>>;

/** All durations are local to the Worker. Phases can nest; these are not summable. */
export type WorkerRequestTiming = {
  readonly aureliaWorkerRequest: typeof WORKER_REQUEST_SCHEMA;
  readonly requestId: number;
} & (
  | { readonly state: "dispatched"; readonly queuedMs: number }
  | { readonly state: "finished"; readonly elapsedMs: number; readonly sequence: number | null;
      /** The ledger's classification for this handler, not the SDK or provider outcome. */
      readonly handlerOutcome?: AureliaSupportRequestOutcome;
      /** Live project-host checkpoints within the handler, not OS calls or distinct files. */
      readonly inputCheckpoints?: number;
      readonly phases: WorkerPhaseTimes }
);

export function isWorkerTimingEnvelope(value: unknown): boolean {
  return value != null && typeof value === "object" && !("jsonrpc" in value)
    && "aureliaWorkerRequest" in value && value.aureliaWorkerRequest === WORKER_REQUEST_SCHEMA;
}

function counter(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Never retain an arbitrary Worker string, field or object in a support report. */
export function readWorkerRequestTiming(value: unknown): WorkerRequestTiming | null {
  if (!isWorkerTimingEnvelope(value)) return null;
  const row = value as Record<string, unknown>;
  if (!counter(row.requestId)) return null;
  const key = { aureliaWorkerRequest: WORKER_REQUEST_SCHEMA, requestId: row.requestId } as const;
  if (row.state === "dispatched" && counter(row.queuedMs)) {
    return { ...key, state: row.state, queuedMs: row.queuedMs };
  }
  if (row.state !== "finished" || !counter(row.elapsedMs) || !(row.sequence === null || counter(row.sequence))
    || !row.phases || typeof row.phases !== "object" || Array.isArray(row.phases)) return null;
  const phases: WorkerPhaseTimes = {};
  for (const phase of WORKER_READ_PHASES) {
    const ms = (row.phases as Record<string, unknown>)[phase];
    if (ms === undefined) continue;
    if (!counter(ms)) return null;
    phases[phase] = ms;
  }
  const outcome = row.handlerOutcome;
  return {
    ...key, state: row.state, elapsedMs: row.elapsedMs, sequence: row.sequence, phases,
    ...(row.sequence !== null && (outcome === "succeeded" || outcome === "client-cancelled"
      || outcome === "stale" || outcome === "failed") && { handlerOutcome: outcome }),
    ...(row.sequence !== null && counter(row.inputCheckpoints) && { inputCheckpoints: row.inputCheckpoints }),
  };
}
