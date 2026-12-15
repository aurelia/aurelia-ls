import type ts from 'typescript';
import { executeDiRegistryFunction } from '../di/registry-execution.js';
import { StaticEvaluationSessionFork } from '../evaluation/evaluation-session.js';
import { EvaluationOpenSeamKind, type EvaluationOpenSeam } from '../evaluation/seams.js';
import {
  EvaluationObjectValue,
  type EvaluationModuleNamespaceValue,
  type EvaluationValue,
} from '../evaluation/values.js';
import { registrationKeyObservationForEvaluatedValue } from '../registration/evaluated-registration-factory.js';
import { projectEvaluatedRegistrationValue } from '../registration/evaluated-registration-projector.js';
import { evaluatedRegistryRegisterFunction } from '../registration/evaluated-registration-value.js';
import { RegistrationAdmissionKind } from '../registration/registration-admission.js';
import { RegistrationCarrierKind, type RegistrationAdmissionObservation } from '../registration/registration-observation.js';
import type { ResourceRecognitionContext } from './resource-recognition-context.js';
import { sourceFileAddressHandleForNode } from './resource-source-address.js';

/**
 * Hydration offers each component dependency to its child container. Use the
 * same evaluator-backed dispatch as application registration, not a second
 * read of TypeScript exports or the resource inventory.
 */
export function componentNamespaceRegistrations(
  context: ResourceRecognitionContext,
  expression: ts.Expression,
  value: EvaluationModuleNamespaceValue,
  openSeams: readonly EvaluationOpenSeam[],
): readonly RegistrationAdmissionObservation[] | null {
  const source = (node: ts.Node) => sourceFileAddressHandleForNode(context, node);
  const project = (
    carrier: ts.Expression,
    entry: EvaluationValue,
    pressure: readonly EvaluationOpenSeam[],
  ) => projectEvaluatedRegistrationValue(
    {
      sourceFileAddressHandleForNode: source,
      registrationKeyObservationForValue: (key, keyValue) =>
        registrationKeyObservationForEvaluatedValue(key, keyValue, source),
    },
    carrier,
    entry,
    pressure,
    RegistrationAdmissionKind.ContainerRegisterArgument,
    RegistrationCarrierKind.ContainerRegisterCall,
  );
  const registry = evaluatedRegistryRegisterFunction(value);
  if (!registry) return project(expression, value, openSeams);

  // An exported register function replaces enumeration altogether. Interpret
  // it in a fork: a component-local registration cannot mutate the shared
  // module evaluation. Only definitely reached container calls grant keys.
  const evaluation = context.readAdmittedNodeContext(registry.declaration)?.evaluation;
  if (!evaluation || openSeams.length) return null;
  const fork = new StaticEvaluationSessionFork(evaluation.runtimeHost);
  const host = fork.forkRuntimeHost(evaluation.runtimeHost);
  const receiver = fork.forkValue(value);
  const register = evaluatedRegistryRegisterFunction(receiver);
  if (!register) return null;
  const container = new EvaluationObjectValue(new Map(), false, register.declaration);
  const execution = executeDiRegistryFunction(
    register, receiver, container, [], register.declaration, evaluation.policy, host,
    (frame, effects) => frame.propertyKey === 'register'
      ? container
      : effects.unknown('Component registry requires an unavailable container service.',
        frame.node, frame.moduleKey, EvaluationOpenSeamKind.DynamicCall),
  );
  if (execution.abruptCompletion || execution.auditOpenSeams.length) return null;
  const admissions: RegistrationAdmissionObservation[] = [];
  for (const invocation of execution.handledInvocations) {
    const args = invocation.argumentList;
    if (!args.shape.hasExactOrder || !args.shape.hasExactElements) return null;
    for (const element of args.elements) {
      const nested = project(element.expression ?? invocation.node, element.value, element.openSeams);
      if (nested == null) return null;
      admissions.push(...nested);
    }
  }
  return admissions;
}
