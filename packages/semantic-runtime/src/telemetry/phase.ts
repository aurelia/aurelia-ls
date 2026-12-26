import { performance } from 'node:perf_hooks';

import type {
  SemanticRuntimeCountRow,
  SemanticRuntimeDetailDensityRow,
  SemanticRuntimeKernelCountSnapshot,
} from './kernel-density.js';
import {
  diffSemanticRuntimeKernelCounts,
} from './kernel-density.js';
import type {
  SemanticRuntimeMemoryDelta,
  SemanticRuntimeMemorySample,
} from './memory.js';
import {
  diffSemanticRuntimeMemorySamples,
  readSemanticRuntimeMemorySample,
} from './memory.js';
import type { KernelTelemetryReadView } from '../kernel/store.js';
import type { NormalizedSemanticRuntimeTelemetryOptions } from './options.js';

export interface SemanticRuntimePhaseSink {
  readonly phases: SemanticRuntimePhaseTiming<string>[];
  readonly telemetry: NormalizedSemanticRuntimeTelemetryOptions;
  readonly kernel: KernelTelemetryReadView;
}

export interface SemanticRuntimePhaseMemoryProfile {
  readonly before: SemanticRuntimeMemorySample;
  readonly after: SemanticRuntimeMemorySample;
  readonly delta: SemanticRuntimeMemoryDelta;
}

export interface SemanticRuntimePhaseKernelProfile {
  readonly before: SemanticRuntimeKernelCountSnapshot;
  readonly after: SemanticRuntimeKernelCountSnapshot;
  readonly delta: SemanticRuntimeKernelCountSnapshot;
  readonly recordKinds?: readonly SemanticRuntimeCountRow[];
  readonly sourceSpanRoles?: readonly SemanticRuntimeCountRow[];
  readonly productKinds?: readonly SemanticRuntimeCountRow[];
  readonly productDetailKinds?: readonly SemanticRuntimeCountRow[];
  readonly hotDetailKinds?: readonly SemanticRuntimeCountRow[];
  readonly productDetailDensityDelta?: readonly SemanticRuntimeDetailDensityRow[];
  readonly hotDetailDensityDelta?: readonly SemanticRuntimeDetailDensityRow[];
}

export interface SemanticRuntimePhaseTiming<TName extends string = string> {
  readonly name: TName;
  readonly milliseconds: number;
  /** Time spent in this phase after subtracting nested semantic-runtime phases measured on the same sink. */
  readonly exclusiveMilliseconds?: number;
  /** Time spent in nested semantic-runtime phases measured on the same sink. */
  readonly childMilliseconds?: number;
  readonly memory?: SemanticRuntimePhaseMemoryProfile;
  readonly kernel?: SemanticRuntimePhaseKernelProfile;
}

interface SemanticRuntimePhaseStackFrame {
  childMilliseconds: number;
}

const phaseStacks = new WeakMap<SemanticRuntimePhaseTiming<string>[], SemanticRuntimePhaseStackFrame[]>();

export type SemanticRuntimePhaseProgress = 'started' | 'completed' | 'failed';
type PhaseObserver = (name: string, progress: SemanticRuntimePhaseProgress, at?: number) => void;
const phaseObservers = new Set<PhaseObserver>();

/**
 * Observe synchronous phase boundaries without retaining values or enabling detailed profiling.
 * The optional timestamp is a retrospective performance.now() reading. Publication cannot call
 * observers during a mutation, so those events are for elapsed time, not live heap or progress.
 */
export function observeSemanticRuntimePhases(observer: PhaseObserver): () => void {
  phaseObservers.add(observer);
  return () => { phaseObservers.delete(observer); };
}

/** An observation-only boundary for work that has its own construction profile. */
export function observeSemanticRuntimePhase<T>(name: string, read: () => T): T {
  if (phaseObservers.size === 0) return read();
  publishPhaseProgress(name, 'started');
  try {
    const value = read();
    publishPhaseProgress(name, 'completed');
    return value;
  } catch (error) {
    publishPhaseProgress(name, 'failed');
    throw error;
  }
}

function publishPhaseProgress(name: string, progress: SemanticRuntimePhaseProgress, at?: number): void {
  for (const observer of phaseObservers) {
    try {
      if (at == null) observer(name, progress);
      else observer(name, progress, at);
    } catch {
      // Operational evidence must not affect semantic evaluation or its original failure.
    }
  }
}

// Only an observed app commit needs a child interval. Key by the exact
// run, never an ambient flag: validation can enter an unrelated computation.
interface ChildInterval {
  start?: number;
  end?: number;
  completed?: boolean;
}

const childIntervals = new WeakMap<object, ChildInterval>();

/** @internal The owner, including generation acceptance, has returned before any child events escape. */
export function observeAppCommit<T extends { readonly committedGeneration: unknown }>(run: object, commit: () => T): T {
  if (!phaseObservers.size) return commit();
  publishPhaseProgress('app-commit', 'started');
  const child: ChildInterval = {};
  childIntervals.set(run, child);
  let committed = false;
  try {
    const result = commit();
    committed = result.committedGeneration != null;
    return result;
  } finally {
    childIntervals.delete(run);
    if (child.start != null && child.end != null) {
      publishPhaseProgress('child-preparation', 'started', child.start);
      publishPhaseProgress('child-preparation', child.completed ? 'completed' : 'failed', child.end);
    }
    publishPhaseProgress('app-commit', committed ? 'completed' : 'failed');
  }
}

/** @internal Record time only. In particular do not dispatch a callback between proof and publication. */
export function timeChildPreparation<T>(run: object, prepare: () => T): T {
  const child = childIntervals.get(run);
  if (!child) return prepare();
  child.start = performance.now();
  try {
    const result = prepare();
    child.completed = true;
    return result;
  } finally {
    child.end = performance.now();
  }
}

/** Measure a named semantic-runtime phase, optionally sampling memory and kernel density at its boundary. */
export function measureSemanticRuntimePhase<TName extends string, TValue>(
  phases: SemanticRuntimePhaseTiming<TName>[],
  name: TName,
  kernel: KernelTelemetryReadView,
  telemetry: NormalizedSemanticRuntimeTelemetryOptions,
  read: () => TValue,
): TValue {
  const stack = phaseStackFor(phases);
  const frame: SemanticRuntimePhaseStackFrame = { childMilliseconds: 0 };
  const memoryBefore = telemetry.capturePhaseMemory
    ? readSemanticRuntimeMemorySample()
    : null;
  const kernelMarker = telemetry.capturePhaseKernelBreakdowns || telemetry.capturePhaseDetailDensity
    ? kernel.markObservation()
    : null;
  const kernelBefore = telemetry.capturePhaseKernel
    ? kernel.readKernelCountSnapshot()
    : null;
  stack.push(frame);
  const started = performance.now();
  if (phaseObservers.size !== 0) publishPhaseProgress(name, 'started');
  try {
    const value = read();
    const memoryAfter = telemetry.capturePhaseMemory
      ? readSemanticRuntimeMemorySample()
      : null;
    const kernelAfter = telemetry.capturePhaseKernel
      ? kernel.readKernelCountSnapshot()
      : null;
    const density = kernelMarker == null || !telemetry.capturePhaseKernelBreakdowns
      ? null
      : kernel.readDensitySince(kernelMarker);
    const detailDensity = kernelMarker == null || !telemetry.capturePhaseDetailDensity
      ? null
      : kernel.readDetailDensitySince(kernelMarker);
    const milliseconds = performance.now() - started;
    stack.pop();
    const parent = stack[stack.length - 1] ?? null;
    if (parent != null) {
      parent.childMilliseconds += milliseconds;
    }
    phases.push({
      name,
      milliseconds,
      exclusiveMilliseconds: Math.max(0, milliseconds - frame.childMilliseconds),
      childMilliseconds: frame.childMilliseconds,
      ...(memoryBefore == null || memoryAfter == null
        ? {}
        : {
          memory: {
            before: memoryBefore,
            after: memoryAfter,
            delta: diffSemanticRuntimeMemorySamples(memoryAfter, memoryBefore),
          },
        }),
      ...(kernelBefore == null || kernelAfter == null
        ? {}
        : {
          kernel: {
            before: kernelBefore,
            after: kernelAfter,
            delta: diffSemanticRuntimeKernelCounts(kernelAfter, kernelBefore),
            ...(density == null
              ? {}
              : {
                recordKinds: density.recordKinds,
                sourceSpanRoles: density.sourceSpanRoles,
                productKinds: density.productKinds,
                productDetailKinds: density.productDetailKinds,
                hotDetailKinds: density.hotDetailKinds,
              }),
            ...(detailDensity == null
              ? {}
              : {
                productDetailDensityDelta: detailDensity.productDetailDensity,
                hotDetailDensityDelta: detailDensity.hotDetailDensity,
              }),
          },
        }),
    });
    if (phaseObservers.size !== 0) publishPhaseProgress(name, 'completed');
    return value;
  } catch (error) {
    stack.pop();
    if (phaseObservers.size !== 0) publishPhaseProgress(name, 'failed');
    throw error;
  }
}

function phaseStackFor(phases: SemanticRuntimePhaseTiming<string>[]): SemanticRuntimePhaseStackFrame[] {
  let stack = phaseStacks.get(phases);
  if (stack != null) {
    return stack;
  }
  stack = [];
  phaseStacks.set(phases, stack);
  return stack;
}
