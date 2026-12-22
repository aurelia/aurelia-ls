import type { AureliaSupportIdentityProjector } from "./client-core.js";

export type AdmissionPhase =
  | "activation-preflight" | "project-root-hints" | "resolve-server-module"
  | "prepare-client" | "initialize-client" | "native-configurations" | "workspace-status" | "topology-notification";
export type AdmissionReason = "initial" | "recovery" | "reconcile" | "topology" | "source-open";
type Outcome = "completed" | "confirmed" | "rejected" | "failed" | "timed-out" | "superseded" | "stopped" | "retry";

interface AdmissionStep {
  readonly workspaceUri: string;
  readonly generation: number;
  readonly reason: AdmissionReason;
  readonly phase: AdmissionPhase;
  readonly attempt: number;
  readonly started: number;
}

interface FinishedStep extends AdmissionStep {
  readonly outcome: Outcome;
  readonly elapsedMs: number;
}

const recentLimit = 32;

/** The manager serializes admissions, including recovery. Track the step being
 * awaited even before there is a client or a session to ask for a snapshot.
 * Never retain raw error objects, arbitrary response data or document paths.
 */
export class AdmissionTrace {
  #current: AdmissionStep | null = null;
  readonly #recent: FinishedStep[] = [];

  begin(workspaceUri: string, generation: number, reason: AdmissionReason, phase: AdmissionPhase, attempt = 1) {
    const step = { workspaceUri, generation, reason, phase, attempt, started: Date.now() };
    this.#current = step;
    return (outcome: Outcome): void => {
      this.#current = null;
      if (this.#recent.length === recentLimit) this.#recent.shift();
      this.#recent.push({ ...step, outcome, elapsedMs: elapsed(step) });
    };
  }

  snapshot(identify: AureliaSupportIdentityProjector) {
    const sample = (step: AdmissionStep | FinishedStep) => Object.freeze({
      workspaceId: identify("workspace", step.workspaceUri),
      generation: step.generation,
      phase: step.phase,
      reason: step.reason,
      attempt: step.attempt,
      elapsedMs: "elapsedMs" in step ? step.elapsedMs : elapsed(step),
      outcome: "outcome" in step ? step.outcome : "pending" as const,
    });
    return Object.freeze({
      current: this.#current == null ? null : sample(this.#current),
      recent: Object.freeze(this.#recent.map(sample)),
    });
  }
}

function elapsed(step: AdmissionStep): number {
  return Math.max(0, Date.now() - step.started);
}
