import ts from 'typescript';
import type { KernelStore } from '../kernel/store.js';
import type { RuntimeBindingDataFlow } from '../observation/runtime-binding-observation.js';
import { readVisibleTemplateResourceDefinition } from '../template/compiler-resource-lookup.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { checkerTypeShapeHasUnresolvedBase } from '../type-system/checker-related-types.js';
import { readCheckerTypeShape } from '../type-system/checker-type-shape-access.js';
import { RuntimeValueConverterWritebackStageState } from '../type-system/value-converter-writeback.js';

/** Project the method behind the actual reverse stage for both Inspect and
 * diagnostic guidance. An identity method can preserve the input type too. */
export function reverseConverterMethod(store: KernelStore, flow: RuntimeBindingDataFlow) {
  const stages = flow.valueConverterWritebackStages;
  if (!stages.length) return null;
  const stage = stages[0]!;
  if (stages.length !== 1) return { state: 'unknown' } as const;
  const definition = readVisibleTemplateResourceDefinition(store, stage.application.resource);
  const shape = readCheckerTypeShape(store, definition?.target.targetType);
  const type = shape?.carrier;
  if (!type) return { state: 'unknown' } as const;
  const method = checkerPropertySymbol(type.checker, type.type, 'fromView');
  const declared = method?.declarations?.find((d): d is ts.MethodDeclaration => ts.isMethodDeclaration(d) && !!d.body);
  if (declared) return { state: 'present', method: declared } as const;
  // Only trust pass-through on a closed class with no corresponding
  // member, not an optional callback or unresolved runtime installation.
  if (!method && type.type.isClass() && !checkerTypeShapeHasUnresolvedBase(shape)
    && stage.projectionState === RuntimeValueConverterWritebackStageState.Type
    && stage.inputType?.productHandle != null && stage.inputType.productHandle === stage.outputType?.productHandle
    && type.type.symbol?.declarations?.some(d => ts.isClassDeclaration(d) && !d.getSourceFile().isDeclarationFile
      && !d.members.some(m => ts.isConstructorDeclaration(m) || (m.name && ts.isComputedPropertyName(m.name))))) {
    return { state: 'absent', name: stage.converterName } as const;
  }
  return { state: 'unknown' } as const;
}

export type ReverseConverterMethod = ReturnType<typeof reverseConverterMethod>;
