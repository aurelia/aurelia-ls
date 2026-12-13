import type { Container } from '../di/container.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import type { RuntimeExpressionAstValue } from '../expression/runtime-ast-value.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { bindingExpressionAstForProduct } from './expression-parse-product.js';
import { TemplateBindingMode } from './instruction-ir.js';
import { PropertyBinding } from './runtime-binding.js';
import type { CompositionContext } from './runtime-composition.js';
import type { RuntimeControllerFrame } from './runtime-controller.js';
import type { RuntimeRenderingEmission } from './runtime-rendering-materializer.js';

/** AuCompose looks up a string component with its construction hydration context, not its spread locator. */
export function compositionConstructionContainer(
  input: { readonly runtimeRendering: RuntimeRenderingEmission },
  controller: RuntimeControllerFrame,
): Container | null {
  const owner = controller.readConstructionHydrationContext()?.controller.productHandle;
  return owner == null ? null : input.runtimeRendering.readController(owner)?.containerFrame ?? null;
}

/**
 * Enumerate all possible successful results without evaluating a condition. A current value or checker union
 * is not a lifetime bound. Wrappers, calls and mutable reads in result position have no such proof.
 */
export function finiteCompositionNames(ast: ExpressionAstNode | RuntimeExpressionAstValue | null): ReadonlySet<string> | null {
  if (ast == null) return null;
  const pending = [ast];
  const names = new Set<string>();
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.$kind === 'Paren') pending.push(node.expression);
    else if (node.$kind === 'Conditional') pending.push(node.no, node.yes);
    else if (node.$kind === 'PrimitiveLiteral' && typeof node.value === 'string' && node.value.length > 0) names.add(node.value);
    else return null;
  }
  return names;
}

/** Resolve every authored outcome at the actual invocation. Preserve misses even on a currently inactive arm. */
export function boundCompositionTargets(
  store: ProductDetailReadView,
  input: { readonly runtimeRendering: RuntimeRenderingEmission },
  controller: RuntimeControllerFrame,
  context: CompositionContext,
): ReadonlyMap<string, ProductHandle | null> | null {
  const handle = context.componentBinding?.productHandle;
  if (handle == null || context.staticComponent != null || context.templateBinding != null || context.staticTemplate != null) return null;
  const binding = input.runtimeRendering.readBinding(handle);
  if (!(binding instanceof PropertyBinding) || binding.expressionProductHandle !== context.componentExpressionProductHandle
    || (binding.bindingMode !== TemplateBindingMode.ToView && binding.bindingMode !== TemplateBindingMode.OneTime)) return null;
  const names = finiteCompositionNames(bindingExpressionAstForProduct(store, binding.expressionProductHandle));
  if (names == null) return null;
  const container = compositionConstructionContainer(input, controller);
  const targets = new Map<string, ProductHandle | null>();
  for (const name of names) {
    targets.set(name, container?.find('custom-element', name).resourceSlot?.resourceProductHandle ?? null);
  }
  return targets;
}
