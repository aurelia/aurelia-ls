import ts from 'typescript';

import type { AppRoot } from '../configuration/app-root.js';
import {
  aureliaFacadeEvaluationForValue,
  aureliaFrameworkRegistrationEvaluationForValue,
  type AureliaFrameworkRegistrationEvaluation,
} from '../configuration/aurelia-evaluation-runtime.js';
import type { ConfigurationKernelEmission } from '../configuration/configuration-kernel-emitter.js';
import { EvaluationCompletionKind } from '../evaluation/completion.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { EvaluationValueKind } from '../evaluation/values.js';
import type { ProductHandle } from '../kernel/handles.js';
import { RegistrationAdmissionKind } from '../registration/registration-admission.js';
import { FrameworkRegistrationKind } from '../registration/registration-reference.js';

/**
 * Select the implementation behind the admitted StandardConfiguration, not a component's
 * decorator import or the file that called .app(). This is pre-DI evidence only: compiler
 * construction still requires the actual consulting container's provider.
 */
export function standardConfigurationImporters(
  configuration: ConfigurationKernelEmission,
  root: AppRoot,
  evaluation: StaticProjectEvaluationResult,
  onDefaultConstructor?: (node: ts.NewExpression) => void,
): readonly ts.StringLiteralLike[] {
  const { evaluationBindings: bindings } = configuration;
  const containers = new Set<ProductHandle>();
  const receiver = configuration.containers.find(row => row.productHandle === root.container.productHandle);
  for (let current = receiver ?? null; current != null; current = current.parent) {
    containers.add(current.productHandle);
  }
  const targets = new Set(containers);
  for (const facade of configuration.aurelias) {
    if (facade.container.productHandle != null && containers.has(facade.container.productHandle)) {
      targets.add(facade.productHandle);
    }
  }
  const admissions = new Set(configuration.steps.flatMap(step =>
    step.targetProductHandle != null && targets.has(step.targetProductHandle)
      ? step.registrationAdmissionProductHandles : []));
  const imports = new Set<ts.StringLiteralLike>();
  const record = (node: ts.Node): void => {
    const statement = ts.findAncestor(node, ancestor => ts.isImportDeclaration(ancestor) || ts.isExportDeclaration(ancestor));
    const specifier = statement?.moduleSpecifier;
    if (specifier != null && ts.isStringLiteralLike(specifier)) imports.add(specifier);
  };
  for (const admission of configuration.registrationAdmissions) {
    if (!admissions.has(admission.productHandle)
      || bindings.frameworkRegistrationKindForAdmissionEvidence(admission) !== FrameworkRegistrationKind.StandardConfiguration) {
      continue;
    }
    const node = bindings.runtimeValueSourceNodeForProduct(admission.productHandle);
    if (node == null) continue;
    if (admission.admissionKind === RegistrationAdmissionKind.AureliaFacadeDefault) {
      // Static Aurelia.app/register supplies the facade as the receiver. new Aurelia() supplies
      // it as the constructor. A shared factory's syntax alone does not distinguish its roots.
      for (const invocation of evaluation.executionOrderInvocations) {
        if (invocation.node !== node || invocation.completion.kind !== EvaluationCompletionKind.Normal) continue;
        const owner = aureliaFacadeEvaluationForValue(invocation.completion.value);
        const facade = owner == null ? null : bindings.aureliasByEvaluation.get(owner);
        if (facade == null || !targets.has(facade.productHandle)) continue;
        const value = ts.isNewExpression(node) ? invocation.callee.value : invocation.thisValue?.value;
        if (value?.kind === EvaluationValueKind.Function && value.node != null) {
          record(value.node);
          if (ts.isNewExpression(node)) onDefaultConstructor?.(node);
        }
      }
    } else if (ts.isCallExpression(node)) {
      const offered = aureliaFrameworkRegistrationEvaluationForValue(
        bindings.registrationCarrierForAdmission(admission.productHandle)?.value ?? null,
      );
      const source = customizedRegistrySource(evaluation, node, offered);
      if (source != null) record(source);
    } else {
      record(node);
    }
  }
  return [...imports];
}

/** Snapshot values differ by reference. Follow a customize chain through registration identities instead. */
function customizedRegistrySource(
  evaluation: StaticProjectEvaluationResult,
  source: ts.Node,
  offered: AureliaFrameworkRegistrationEvaluation | null,
): ts.Node | null {
  const seen = new Set<AureliaFrameworkRegistrationEvaluation>();
  while (ts.isCallExpression(source)) {
    if (offered == null || seen.has(offered)) return null;
    seen.add(offered);
    const call = evaluation.executionOrderInvocations.find(invocation =>
      invocation.node === source && invocation.completion.kind === EvaluationCompletionKind.Normal
        && aureliaFrameworkRegistrationEvaluationForValue(invocation.completion.value) === offered);
    const registry = call?.thisValue?.value;
    if (registry?.kind !== EvaluationValueKind.Object || registry.node == null) return null;
    offered = aureliaFrameworkRegistrationEvaluationForValue(registry);
    if (offered?.kind !== FrameworkRegistrationKind.StandardConfiguration) return null;
    source = registry.node;
  }
  return source;
}
