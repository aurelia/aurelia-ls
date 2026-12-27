import { performance } from "node:perf_hooks";
import type { AureliaSupportIdentityProjector } from "./client-core.js";

export type AdmissionPhase =
  | "activation-preflight" | "project-root-hints" | "resolve-server-module"
  | "prepare-client" | "initialize-client" | "native-configurations" | "workspace-status" | "topology-notification";
export type AdmissionReason = "initial" | "recovery" | "reconcile" | "topology" | "source-open" | "discovery-retry";
type Outcome = "completed" | "confirmed" | "rejected" | "failed" | "timed-out" | "superseded" | "stopped" | "retry";

type ActivationStage = "settings" | "search" | "selection" | "manifest-read" | "open-source";

/** Search and read intervals include time until the extension host can
 * resume. Host activity spans the entire event loop, not just Aurelia. */
export class ActivationTrace {
  readonly #started = Date.now();
  readonly #loop = performance.eventLoopUtilization();
  #since = this.#started;
  #stage: ActivationStage = "settings";
  #search = 0;
  #load = 0;
  #reads = 0;
  searchResults = 0;
  configurations = 0;
  manifests = 0;
  failedReads = 0;
  malformed = 0;

  constructor(private readonly budget: number) {}

  enter(stage: ActivationStage): void {
    const now = Date.now();
    const spent = Math.max(0, now - this.#since);
    if (this.#stage === "search") this.#search += spent;
    if (this.#stage === "manifest-read") this.#load += spent;
    if (stage === "manifest-read") this.#reads++;
    this.#since = now;
    this.#stage = stage;
  }

  snapshot() {
    const now = Date.now();
    const current = Math.max(0, now - this.#since);
    return Object.freeze({
      stage: this.#stage,
      searchMs: this.#search + (this.#stage === "search" ? current : 0),
      searchResults: this.searchResults,
      configurations: this.configurations,
      manifests: this.manifests,
      manifestReads: this.#reads,
      failedReads: this.failedReads,
      malformed: this.malformed,
      manifestReadMs: this.#load + (this.#stage === "manifest-read" ? current : 0),
      eventLoopActiveMs: Math.max(0, Math.round(performance.eventLoopUtilization(this.#loop).active)),
      overrunMs: Math.max(0, now - this.#started - this.budget),
    });
  }
}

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
  readonly preflight?: ReturnType<ActivationTrace["snapshot"]>;
}

const recentLimit = 32;

/** Session publication is serial but the opening searches may overlap.
 * Keep the oldest live step visible until its own operation settles.
 * Never retain raw error objects, arbitrary response data or document paths.
 */
export class AdmissionTrace {
  readonly #active = new Map<AdmissionStep, ActivationTrace | undefined>();
  readonly #recent: FinishedStep[] = [];

  begin(workspaceUri: string, generation: number, reason: AdmissionReason, phase: AdmissionPhase, attempt = 1,
    preflight?: ActivationTrace) {
    const step = { workspaceUri, generation, reason, phase, attempt, started: Date.now() };
    this.#active.set(step, preflight);
    return (outcome: Outcome): void => {
      if (!this.#active.delete(step)) return;
      if (this.#recent.length === recentLimit) this.#recent.shift();
      this.#recent.push({ ...step, outcome, elapsedMs: elapsed(step), preflight: preflight?.snapshot() });
    };
  }

  snapshot(identify: AureliaSupportIdentityProjector) {
    const sample = (step: AdmissionStep | FinishedStep) => {
      const preflight = "outcome" in step ? step.preflight : this.#active.get(step)?.snapshot();
      return Object.freeze({
        workspaceId: identify("workspace", step.workspaceUri),
        generation: step.generation,
        phase: step.phase,
        reason: step.reason,
        attempt: step.attempt,
        elapsedMs: "elapsedMs" in step ? step.elapsedMs : elapsed(step),
        outcome: "outcome" in step ? step.outcome : "pending" as const,
        ...(preflight && { preflight }),
      });
    };
    const [current, ...concurrent] = Array.from(this.#active.keys(), sample);
    return Object.freeze({
      current: current ?? null,
      ...(concurrent.length && { concurrent: Object.freeze(concurrent) }),
      recent: Object.freeze(this.#recent.map(sample)),
    });
  }
}

function elapsed(step: AdmissionStep): number {
  return Math.max(0, Date.now() - step.started);
}
