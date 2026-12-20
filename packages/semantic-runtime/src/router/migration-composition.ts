import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import { findVisibleTemplateResource } from '../template/compiler-resource-lookup.js';
import { bindingExpressionAstForProduct } from '../template/expression-parse-product.js';
import {
  HydrateElementInstruction, InterpolationInstruction, PropertyBindingInstruction, SetPropertyInstruction,
  SpreadValueBindingInstruction,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { isRuntimeAuComposeInstruction } from '../template/runtime-composition-compiler-demand.js';
import { boundCompositionTargets, finiteCompositionNames } from '../template/runtime-composition-names.js';
import type { RouterOptionsModel } from './model.js';

/** AuCompose._getDefinition looks up names in the construction context
 * but can take a constructor or instance directly. A composed controller
 * is not a direct template child: its routing context and forwarded inputs
 * have not been verified by the static placement walk. Keep this a veto,
 * not a new placement inferred from a registration or a class name. */
export function compositionRisks(
  store: ProductDetailReadView, app: AureliaAppWorldProjectEmission, signal: AbortSignal | undefined,
  children: ReadonlyMap<ProductHandle, ReadonlyMap<IdentityHandle, readonly { child: IdentityHandle }[]>>,
) {
  const candidates = new Map<ProductHandle, Set<IdentityHandle>>();
  for (const { compilation, runtimeAnalysis } of app.templates.resources) {
    signal?.throwIfAborted();
    const world = compilation.compilerWorld;
    const root = world.world.appRoot?.productHandle;
    if (root == null) continue;
    const include = (product: ProductHandle | null) => {
      const definition = app.resourceIndex.lookupByProduct(product);
      if (definition?.type !== ResourceDefinitionKind.CustomElement || definition.target.identityHandle == null) return;
      const owners = candidates.get(root) ?? new Set<IdentityHandle>();
      owners.add(definition.target.identityHandle);
      candidates.set(root, owners);
    };

    // The composition inquiry admits only the selected built-in. Keep
    // candidates even when the class wasn't registered under a string key.
    const composition = runtimeAnalysis.runtimeComposition;
    for (const controller of composition.controllers) {
      for (const component of controller.resolvedComponents) include(component.definitionProductHandle);
    }
    for (const context of composition.contexts) {
      if (!context.componentBinding) continue;
      const host = runtimeAnalysis.runtimeRendering.readController(context.hostControllerProductHandle);
      if (!host) continue;
      const targets = boundCompositionTargets(store, runtimeAnalysis, host, context);
      if (targets) for (const product of targets.values()) include(product);
    }

    // A current value or checker candidate is not a lifetime bound. Cover
    // unrendered branches too. A finite literal choice may select only its
    // named winners; an open binding could also select other visible names.
    let open = false;
    for (const instruction of compilation.compiledTemplate.instructions) {
      if (!(instruction instanceof HydrateElementInstruction) || !isRuntimeAuComposeInstruction(store, instruction)) continue;
      for (const handle of instruction.bindableInstructionProductHandles) {
        const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
        let names: Iterable<string> | null;
        if (binding instanceof SetPropertyInstruction && binding.targetProperty === 'component') {
          names = [binding.value];
        } else if (binding instanceof PropertyBindingInstruction && binding.targetProperty === 'component') {
          names = finiteCompositionNames(bindingExpressionAstForProduct(store, binding.expressionProductHandle));
        } else if ((binding instanceof InterpolationInstruction && binding.target === 'component')
          || (binding instanceof SpreadValueBindingInstruction && binding.target === '$bindables')) {
          names = null;
        } else continue;
        if (!names) {
          open = true;
          break;
        }
        for (const name of names) {
          const target = findVisibleTemplateResource(world.resourceScope, ResourceDefinitionKind.CustomElement, name);
          include(target?.definitionProductHandle ?? null);
        }
      }
      if (open) break;
    }
    if (open) {
      for (const { winner } of world.resourceScope.lookups) include(winner.definitionProductHandle);
    }
  }
  // A composed shell can itself render a shared navigation component.
  // Set iteration visits newly added children once, even in recursive views.
  for (const [root, owners] of candidates) {
    const graph = children.get(root);
    if (!graph) continue;
    for (const owner of owners) {
      signal?.throwIfAborted();
      for (const { child } of graph.get(owner) ?? []) owners.add(child);
    }
  }
  return (owner: IdentityHandle | null | undefined, options: RouterOptionsModel | null): string | null => {
    const root = options?.appRoot.productHandle;
    if (owner == null || root == null || !candidates.get(root)?.has(owner)) return null;
    return 'An au-compose in this app may also host this navigation. Check the composed routing context and supplied inputs before editing.';
  };
}
