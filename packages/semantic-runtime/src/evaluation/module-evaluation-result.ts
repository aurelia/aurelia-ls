import type ts from 'typescript';
import type { EvaluationCompletion } from './completion.js';
import type { ModuleEnvironmentRecord } from './environment.js';
import type { StaticEvaluationRuntimeHost } from './evaluator.js';
import type { StaticEvaluationExecutionTopology } from './execution-topology.js';
import {
  isStaticInvocationOccurrence,
  type StaticInvocationEvaluation,
  type StaticInvocationOccurrence,
} from './invocation.js';
import { DefaultStaticEvaluationPolicy, type StaticEvaluationPolicy } from './policy.js';
import { DefaultStaticEvaluationRuntimeHost } from './runtime-host.js';
import type { EvaluationOpenSeam } from './seams.js';

export interface StaticModuleWrite {
  readonly receiver: symbol;
  readonly name: string | undefined;
  readonly target: ts.Expression | undefined;
  readonly statement: ts.Statement;
  readonly ordinal: number;
}

/**
 * Last modeled writes during module execution. An initializer and a late
 * helper call can write the same property from the same function body.
 * Keep the calling statement, not a read of the final lexical environment.
 * Index by lineage token: no values or writable snapshots escape here.
 */
export class StaticModuleWrites {
  readonly byReceiver: ReadonlyMap<symbol, ReadonlyMap<string | undefined, ts.Statement>>;
  private readonly targets = new WeakSet<ts.Expression>();

  constructor(writes: readonly StaticModuleWrite[]) {
    const latest = new Map<symbol, Map<string | undefined, ts.Statement>>();
    for (const { receiver, name, statement, target } of writes) {
      const fields = latest.get(receiver);
      if (fields) fields.set(name, statement);
      else latest.set(receiver, new Map([[name, statement]]));
      if (target) this.targets.add(target);
    }
    this.byReceiver = latest;
  }

  hasEvaluatedTarget(node: ts.Expression): boolean {
    return this.targets.has(node);
  }
}

/** Retained result of evaluating one source module. */
export class StaticModuleEvaluationResult {
  /** Reached invocation leaves in the definite root execution lane. */
  readonly invocationEvaluations: readonly StaticInvocationEvaluation[];
  /** Calls and constructions that reached the modeled invocation operation. */
  readonly invocations: readonly StaticInvocationOccurrence[];

  constructor(
    /** Module key whose source file was evaluated. */
    readonly moduleKey: string,
    /** Environment record after the evaluator's module-body pass. */
    readonly environment: ModuleEnvironmentRecord,
    /** Final module-body completion. */
    readonly completion: EvaluationCompletion,
    /** Explicit open seams produced while evaluating this module. */
    readonly openSeams: readonly EvaluationOpenSeam[],
    /** Definite and mutually exclusive execution evidence retained for this module. */
    readonly executionTopology: StaticEvaluationExecutionTopology,
    /** Policy used by follow-up expression reads against this module environment. */
    readonly policy: StaticEvaluationPolicy = DefaultStaticEvaluationPolicy,
    /** Runtime host used by follow-up expression reads against this module environment. */
    readonly runtimeHost: StaticEvaluationRuntimeHost = DefaultStaticEvaluationRuntimeHost,
    /** Reached module writes; absence is not evidence that no other effect was possible. */
    readonly writes?: StaticModuleWrites,
  ) {
    this.invocationEvaluations = executionTopology.invocationEvaluations;
    this.invocations = this.invocationEvaluations.filter(isStaticInvocationOccurrence);
  }
}
