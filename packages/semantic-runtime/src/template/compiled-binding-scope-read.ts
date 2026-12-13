import { describeAddress, sourceReferenceForParserSpan, type SemanticSourceReference } from '../api/source-reference.js';
import type { RuntimeExpressionAstValue } from '../expression/runtime-ast-value.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { runtimeConnectableObservedAccessUseDrafts } from '../observation/connectable-observed-dependency.js';
import { RuntimeExpressionAccessForm } from '../runtime-expression/runtime-expression-access-use.js';
import { collectRuntimeTemplateAccessUseDrafts } from '../runtime-expression/template-access-use-collector.js';
import { sourceAddressHandleForRuntimeExpressionSpan } from './runtime-expression-source-address.js';
import type { TemplateCompilerContextFamilyValueContext } from './template-compiler-context-family-value.js';
import {
  TemplateCompilerFrameworkBindingMode,
  TemplateCompilerFrameworkInstructionType as Instruction,
  type TemplateCompilerRuntimeInstructionFamilyValue,
  type TemplateCompilerRuntimeInstructionValue,
} from './template-instruction-runtime-value.js';
import {
  CompilerTransformedTemplateElement,
  CompilerTransformedTemplateText,
  CompilerTransformedTextKind,
} from './template-structure.js';

/**
 * One complete, unwrapped source evaluation under the ordinary renderer. Resolve and observe the scope at
 * evaluation time, then observe/read the member only for a non-null receiver. This is not a count of distinct
 * observers or a guarantee about runtime providers, aliasing, writes, strictness or the result type. Content
 * bindings still have their separate Array-result observation, Node handling and queued update semantics.
 */
export type TemplateCompilerCompiledHandoffScopeRead = (
  | { readonly target: 'text'; readonly propIndex: null }
  | { readonly target: 'element-property'; readonly propIndex: number }
) & {
  readonly scope: Extract<RuntimeExpressionAstValue, { $kind: 'AccessScope' }>;
  readonly member: Pick<Extract<RuntimeExpressionAstValue, { $kind: 'AccessMember' }>, 'name' | 'optional'> | null;
  /** A direct enclosing iterator declares this name; override-context lookup and rebinding still apply. */
  readonly iteratorLocal: boolean;
  readonly source: SemanticSourceReference;
  readonly scopeSource: SemanticSourceReference;
  readonly memberSource: SemanticSourceReference | null;
};

/** Project only final, source-backed evaluations, not all parses in the compiler's instruction inventory. */
export function compiledBindingScopeReads(
  instructions: TemplateCompilerRuntimeInstructionFamilyValue,
  context: TemplateCompilerContextFamilyValueContext,
  rowIndex: number,
  value: TemplateCompilerRuntimeInstructionValue,
  store: KernelStore,
): readonly TemplateCompilerCompiledHandoffScopeRead[] {
  const target = context.rows[rowIndex]!.geometry.logicalTarget;
  if (value.type === Instruction.TextBinding && target instanceof CompilerTransformedTemplateText
    && target.textKind === CompilerTransformedTextKind.BindingPlaceholder) {
    return projectRead(value.from, null);
  }
  if (value.type !== Instruction.HydrateElement || !(target instanceof CompilerTransformedTemplateElement)) return [];
  return value.props.flatMap((prop, index) =>
    prop.type === Instruction.PropertyBinding && prop.mode === TemplateCompilerFrameworkBindingMode.ToView
      ? projectRead(prop.from, index)
      : []
  );

  function projectRead(from: RuntimeExpressionAstValue, propIndex: number | null): TemplateCompilerCompiledHandoffScopeRead[] {
    const member = from.$kind === 'AccessMember' && !from.accessGlobal ? from : null;
    const scope = member?.object ?? from;
    if (scope.$kind !== 'AccessScope') return [];
    const expression = instructions.bindingSourceFor(from);
    if (expression == null) return [];
    // At topology depth there are no checker-based access resolutions. Spend the same parser-owned
    // access and connectable laws as binding observation, without inventing a rendered binding instance.
    const accesses = collectRuntimeTemplateAccessUseDrafts({ expression });
    const dependencies = runtimeConnectableObservedAccessUseDrafts(accesses, null, expression);
    const root = dependencies[0]?.accessUse;
    const leaf = dependencies[1]?.accessUse;
    if (dependencies.length !== (member == null ? 1 : 2)
      || root?.accessForm !== RuntimeExpressionAccessForm.Scope || root.nameSourceSpan == null
      || (member != null && (leaf?.accessForm !== RuntimeExpressionAccessForm.Member || leaf.nameSourceSpan == null))) {
      return [];
    }
    const file = sourceFileAddressForAddress(store, sourceAddressHandleForRuntimeExpressionSpan(expression.span));
    if (file == null) return [];
    const anchor = describeAddress(store, file.handle);
    const source = { ...sourceReferenceForParserSpan(file.path, expression.span, 'range', anchor), anchor };
    return [{
      ...(propIndex == null ? { target: 'text', propIndex } as const : { target: 'element-property', propIndex } as const),
      scope,
      member: member == null ? null : { name: member.name, optional: member.optional },
      iteratorLocal: scope.ancestor === 0 && scope.name === iteratorDeclaration(instructions, context),
      source,
      scopeSource: sourceReferenceForParserSpan(file.path, root.nameSourceSpan, 'name', source),
      memberSource: leaf?.nameSourceSpan == null ? null : sourceReferenceForParserSpan(file.path, leaf.nameSourceSpan, 'name', source),
    }];
  }
}

function iteratorDeclaration(
  instructions: TemplateCompilerRuntimeInstructionFamilyValue,
  context: TemplateCompilerContextFamilyValueContext,
): string | null {
  const owner = context.owner.instruction;
  const parent = owner == null ? null : instructions.valueForInstruction(owner);
  if (parent?.type !== Instruction.HydrateTemplateController || parent.def.definition !== context) return null;
  const iterator = parent.props[0];
  return parent.props.length === 1 && iterator?.type === Instruction.IteratorBinding
    && iterator.forOf.$kind === 'ForOfStatement' && iterator.forOf.declaration.$kind === 'BindingIdentifier'
    ? iterator.forOf.declaration.name
    : null;
}
