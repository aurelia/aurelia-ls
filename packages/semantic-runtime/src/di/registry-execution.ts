import ts from 'typescript';

import {
  type StaticEvaluationRuntimeHost,
} from '../evaluation/evaluator.js';
import { readEvaluationEnumerableOwnEntries } from '../evaluation/enumerable-own-properties.js';
import { evaluationValueGraphOwner } from '../evaluation/evaluation-graph.js';
import { StaticEvaluationSessionFork } from '../evaluation/evaluation-session.js';
import { readStaticStringArrayValue } from '../evaluation/expression-reader.js';
import { executeStaticFunctionEffects } from '../evaluation/function-execution.js';
import type { StaticIntrinsicEvaluationHost } from '../evaluation/intrinsics.js';
import {
  StaticInvocationKind,
  StaticInvocationNotApplicable,
  staticInvocationValue,
  type StaticInvocationFrame,
  type StaticInvocationOccurrence,
} from '../evaluation/invocation.js';
import {
  type StaticEvaluationPolicy,
} from '../evaluation/policy.js';
import { delegateStaticEvaluationRuntimeHost } from '../evaluation/runtime-host.js';
import { EvaluationOpenSeamKind, type EvaluationOpenSeam } from '../evaluation/seams.js';
import type { EvaluationExpressionAbruptCompletion } from '../evaluation/completion.js';
import {
  EvaluationValueKind,
  type EvaluationClassValue,
  type EvaluationFunctionValue,
  type EvaluationValue,
} from '../evaluation/values.js';
import { evaluationValuesShareLineage } from '../evaluation/value-relation.js';
import { classifyEvaluatedRegistrationValue, EvaluatedRegistrationClassificationKind } from '../registration/evaluated-registration-classifier.js';

export type DiRegistryContainerCallHandler = (
  frame: StaticInvocationFrame,
  host: StaticIntrinsicEvaluationHost,
) => EvaluationValue;

/** Candidate-local answer from one evaluator-backed registry invocation. */
export class DiRegistryExecutionResult {
  constructor(
    readonly value: EvaluationValue | null,
    readonly abruptCompletion: EvaluationExpressionAbruptCompletion | null,
    /** Pressure that directly qualifies the returned value. */
    readonly openSeams: readonly EvaluationOpenSeam[],
    /** Every unresolved boundary reached while executing effects, including discarded expression results. */
    readonly auditOpenSeams: readonly EvaluationOpenSeam[],
    readonly handledInvocations: readonly StaticInvocationOccurrence<ts.CallExpression>[],
    /** Modeled evaluator writes performed by this registry invocation. */
    readonly mutationCount: number,
  ) {}
}

/** Execute one exact registry function while delegating reached container calls to its owning DI consumer. */
export function executeDiRegistryFunction(
  registerFunction: EvaluationFunctionValue,
  registryValue: EvaluationValue,
  containerValue: EvaluationValue,
  parameterValues: readonly EvaluationValue[],
  invocationNode: ts.Node,
  basePolicy: StaticEvaluationPolicy,
  baseRuntimeHost: StaticEvaluationRuntimeHost,
  onContainerCall: DiRegistryContainerCallHandler,
): DiRegistryExecutionResult {
  const graph = baseRuntimeHost.evaluationValueGraph;
  const evaluationRegisterFunction = graph?.adoptExternal(registerFunction) ?? registerFunction;
  const evaluationRegistryValue = graph?.adoptExternal(registryValue) ?? registryValue;
  const evaluationContainerValue = graph?.adoptExternal(containerValue) ?? containerValue;
  const evaluationParameterValues = parameterValues.map((value) => graph?.adoptExternal(value) ?? value);
  const handledInvocations = new Set<StaticInvocationFrame['identity']>();
  const runtimeHost = delegateStaticEvaluationRuntimeHost(
    baseRuntimeHost,
    (frame, host) => {
      if (
        frame.kind !== StaticInvocationKind.Call
        || !ts.isCallExpression(frame.node)
        || frame.thisValue?.value !== evaluationContainerValue
        || frame.propertyKey == null
      ) {
        return StaticInvocationNotApplicable;
      }
      if (host.checkpoint().openSeamCount > 0) {
        return staticInvocationValue(evaluationContainerValue);
      }
      // Only offer the modeled declarations when this call still spends
      // *their* keys. A registry can hide a declaration or change its metadata
      // first, including through an array or object passed to register.
      if (evaluationRegistryValue.kind === EvaluationValueKind.ModuleNamespace && frame.propertyKey === 'register'
        && !moduleRegistrationKeysCurrent(frame)) {
        return staticInvocationValue(host.unknown(
          'A module registry offered a local declaration or changed resource keys before registration.',
          frame.node, frame.moduleKey, EvaluationOpenSeamKind.DynamicCall,
        ));
      }
      handledInvocations.add(frame.identity);
      return staticInvocationValue(onContainerCall(frame, host));
    },
  );
  const result = executeStaticFunctionEffects(
    evaluationRegisterFunction,
    invocationNode,
    basePolicy,
    runtimeHost,
    [evaluationContainerValue, ...evaluationParameterValues],
    evaluationRegistryValue,
  );
  return new DiRegistryExecutionResult(
    result.value,
    result.abruptCompletion,
    result.openSeams,
    result.auditOpenSeams,
    result.invocations.filter((invocation): invocation is StaticInvocationOccurrence<ts.CallExpression> =>
      invocation.kind === StaticInvocationKind.Call
      && ts.isCallExpression(invocation.node)
      && invocation.thisValue != null
      && evaluationValuesShareLineage(invocation.thisValue.value, evaluationContainerValue)
      && invocation.propertyKey != null
      && handledInvocations.has(invocation.identity)
    ),
    result.mutationCount,
  );
}

function moduleRegistrationKeysCurrent(frame: StaticInvocationFrame): boolean {
  const pending = frame.argumentList.elements.map(entry => entry.value);
  const seen = new Set<EvaluationValue>();
  while (pending.length > 0) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    const kind = classifyEvaluatedRegistrationValue(value)?.kind;
    if (kind === EvaluatedRegistrationClassificationKind.RecursiveCarrier) {
      const entries = readEvaluationEnumerableOwnEntries(value);
      if (entries == null || entries.mayHaveUnknownEntries || entries.mayHaveUnknownOrder) return false;
      for (const entry of entries.entries) pending.push(entry.value);
    } else if (kind === EvaluatedRegistrationClassificationKind.PlainClass) {
      // Walk the execution forks, not a module export list. A private class
      // can be offered too; an inner namesake created by the registry has
      // no parent declaration and must not read the outer class's metadata.
      let current = value;
      let owner = evaluationValueGraphOwner(current);
      while (owner instanceof StaticEvaluationSessionFork) {
        const previous = owner.sourceValue(current);
        if (previous == null || previous.kind !== current.kind) return false;
        if (current.kind === EvaluationValueKind.Class && previous.kind === EvaluationValueKind.Class
          && !sameStaticResourceKeys(previous, current)) return false;
        current = previous;
        owner = evaluationValueGraphOwner(current);
      }
    }
  }
  return true;
}

function sameStaticResourceKeys(before: EvaluationClassValue, after: EvaluationClassValue): boolean {
  const left = before.properties.get('$au')?.value;
  const right = after.properties.get('$au')?.value;
  if (left == null && right == null) return true;
  if (left?.kind !== EvaluationValueKind.Object || right?.kind !== EvaluationValueKind.Object) return false;
  for (const key of ['name', 'type']) {
    const original = left.properties.get(key)?.value;
    const current = right.properties.get(key)?.value;
    if (original !== current && (original?.kind !== EvaluationValueKind.String
      || current?.kind !== EvaluationValueKind.String || original.value !== current.value)) return false;
  }
  for (const [a, b] of [[left, right], [before, after]] as const) {
    const original = a.properties.get('aliases')?.value;
    const current = b.properties.get('aliases')?.value;
    if (original === current) continue;
    const expected = original == null ? [] : readStaticStringArrayValue(original);
    const actual = current == null ? [] : readStaticStringArrayValue(current);
    if (!expected || !actual || expected.length !== actual.length
      || expected.some((alias, index) => alias !== actual[index])) return false;
  }
  return true;
}
