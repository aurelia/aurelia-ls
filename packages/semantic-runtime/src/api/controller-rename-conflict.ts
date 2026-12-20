import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { AddressHandle, ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { CustomAttributeDefinition } from '../resources/custom-attribute-definition.js';
import { BindableContributionKind } from '../resources/bindable-definition.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { createLoadReceiverReader, RouterResourceInstructionKind, selectedRouterAttribute } from '../router/resource-selection.js';
import { routeConfigIndex } from '../router/route-topology-index.js';
import { routerViewModelHookKindForName, RouterViewModelHookKind } from '../router/route-view-model-hook.js';
import { componentLifecycleHookName, ComponentLifecycleHookName } from '../template/component-lifecycle-source.js';
import { bindingExpressionAstForProduct } from '../template/expression-parse-product.js';
import {
  HydrateAttributeInstruction, InterpolationInstruction, MultiAttrInstruction,
  PropertyBindingInstruction, SetPropertyInstruction, TemplateBindingMode,
} from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import { CheckerTypeShapeAccess } from '../type-system/checker-type-shape-access.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { describeAddress, semanticExactSourceReference, type SemanticSourceReference } from './source-reference.js';

/** LoadCustomAttribute.attribute defaults to href. Null means the property
 * key is not fixed, not that the attribute has no effect. */
function outputProperty(store: KernelStore, load: HydrateAttributeInstruction): string | null {
  let key: string | undefined;
  for (const handle of load.bindingInstructionProductHandles) {
    const binding = store.readProductDetail(TemplateProductDetails.Instruction, handle);
    if (binding == null) return null;
    if (binding instanceof InterpolationInstruction || binding instanceof MultiAttrInstruction) {
      if (binding.target === 'attribute') return null;
    } else if (binding instanceof SetPropertyInstruction || binding instanceof PropertyBindingInstruction) {
      if (binding.targetProperty !== 'attribute') continue;
      // from-view observes the option; it doesn't set the router's output key.
      if (binding instanceof PropertyBindingInstruction && binding.bindingMode === TemplateBindingMode.FromView) continue;
      if (key != null) return null;
      if (binding instanceof SetPropertyInstruction) {
        key = binding.value;
      } else {
        if (binding.bindingMode === TemplateBindingMode.Open || binding.expressionProductHandle == null) return null;
        const expression = bindingExpressionAstForProduct(store, binding.expressionProductHandle);
        if (expression?.$kind !== 'PrimitiveLiteral' || typeof expression.value !== 'string') return null;
        key = expression.value;
      }
    }
  }
  return key ?? 'href';
}

interface HookUse {
  readonly name: string;
  readonly source: AddressHandle | null;
  readonly role: 'route' | 'fallback';
  readonly uncertain: boolean;
}

/** Route definitions alone include unrouted components. Only an installed
 * router's child placements and fallback edges can create a ComponentAgent.
 * The application root can supply configuration but isn't its own viewport. */
function routerHookUses(
  emission: AureliaAppWorldProjectEmission, oldName: string, newName: string | null,
): ReadonlyMap<ProductHandle, HookUse> {
  const uses = new Map<ProductHandle, HookUse>();
  const hooks = [oldName, newName].filter((key): key is string => key != null && routerViewModelHookKindForName(key) != null);
  if (!hooks.length) return uses;
  const configurationHook = hooks.find(key => routerViewModelHookKindForName(key) === RouterViewModelHookKind.Configuration);
  const configs = routeConfigIndex(emission.routeContexts);
  const open = new Map<ProductHandle, HookUse>();
  for (const context of emission.routeContexts.readRouteConfigContexts()) {
    const root = context.appRoot?.productHandle;
    const config = context.config.identityHandle == null ? null : configs.get(context.config.identityHandle);
    if (!root || !config) continue;
    for (const role of ['route', 'fallback'] as const) {
      const reference = role === 'route' ? config.component : config.fallback;
      if (!reference) continue;
      const hook = role === 'route' && context.depth === 0 ? configurationHook : hooks[0];
      if (!hook) continue;
      const definition = emission.resourceIndex.lookupByProduct(reference.resolvedProductHandle)
        ?? emission.resourceIndex.lookupByTargetIdentity(reference.resolvedIdentityHandle);
      const source = reference.sourceAddressHandle ?? config.sourceAddressHandle;
      if (definition?.productHandle == null) {
        open.set(root, { name: hook, source, role, uncertain: true });
      } else {
        uses.set(definition.productHandle, { name: hook, source, role, uncertain: false });
      }
    }
  }
  // An opaque factory or strategy cannot certify that an admitted component
  // is embedded only. Don't transfer that uncertainty to a sibling app root.
  if (open.size) {
    for (const { definition, cohorts } of emission.templates.cohortPlan.ownerPlans) {
      const handle = definition.productHandle;
      if (handle == null || uses.has(handle)) continue;
      for (const cohort of cohorts) {
        const root = cohort.parentCompilerWorld.world.appRoot?.productHandle;
        const possible = root && open.get(root);
        if (possible) uses.set(handle, possible);
      }
    }
  }
  return uses;
}

/** Controller hooks and router load writes both target the actual view-model
 * member, including inherited members and related declarations. */
export function controllerRenameConflict(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  oldName: string,
  newName: string | null,
  target: SemanticSourceReference | null,
  family?: TypeSystemRelatedMemberFamily | null,
): { message: string; uncertain: boolean } | null {
  if (newName === oldName) return null;
  const hooks = routerHookUses(emission, oldName, newName);
  const oldHook = componentLifecycleHookName(oldName);
  const newHook = newName == null ? null : componentLifecycleHookName(newName);
  const elementHook = oldHook ?? newHook;
  const controller = oldName === '$controller' || newName === '$controller';
  // Only custom elements have the pre/post node-creation hydration phases.
  const attributeHook = [oldHook, newHook].find(name => name != null
    && name !== ComponentLifecycleHookName.Hydrating && name !== ComponentLifecycleHookName.Hydrated);
  // Disabling the click listener on an external link doesn't remove the URL write.
  type Writer = { key: string | null; load: HydrateAttributeInstruction };
  const writers = new Map<ProductHandle, Writer>();
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const instructions = resourceLocalTemplateInstructions(resource);
    const receivers = createLoadReceiverReader(instructions);
    for (const load of instructions) {
      if (!(load instanceof HydrateAttributeInstruction)) continue;
      const kind = selectedRouterAttribute(store, load.resource);
      if (kind !== RouterResourceInstructionKind.Load) continue;
      const key = outputProperty(store, load);
      if (key != null && key !== oldName && key !== newName) continue;
      for (const { definitionProductHandle: host } of receivers(load, kind)) {
        // Prefer a definite conflict to an unresolved key on another instance.
        if (host != null && writers.get(host)?.key == null) writers.set(host, { key, load });
      }
    }
  }
  const span = (file: string, start: number, end: number) => `${canonicalTypeSystemPath(file)}@${start}..${end}`;
  const sourceKey = (source: SemanticSourceReference | null) => {
    const exact = semanticExactSourceReference(source);
    const file = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, exact);
    return file == null || exact?.start == null || exact.end == null ? null : span(file, exact.start, exact.end);
  };
  const declarations = new Set([sourceKey(target)]);
  for (const site of family?.references ?? []) {
    if (site.isDeclaration && site.text === oldName) declarations.add(span(site.fileName, site.start, site.end));
  }
  // A single metadata key can install inputs on unrelated declarations.
  // Exact TS references to one child do not authorize a change to the key
  // that also drives its sibling, even if only one child has a template use.
  const bindings = new Map<string, boolean>();
  const shared = new Map<string, string>();
  const definitions = emission.resources.readDefinitions();
  for (const definition of definitions) {
    if (!('bindables' in definition)) continue;
    for (const binding of definition.bindables) {
      if (binding.name !== oldName) continue;
      const key = sourceKey(describeAddress(store, binding.nameSourceAddressHandle));
      if (!key) continue;
      const property = sourceKey(describeAddress(store, binding.propertyTarget?.addressHandle ?? null));
      const included = declarations.has(property ?? key);
      if (definition.contributions.some(row => row.bindables.some(entry =>
        entry.contributionKind === BindableContributionKind.SharedMetadata
        && entry.nameSourceAddressHandle === binding.nameSourceAddressHandle))) {
        shared.set(key, definition.name);
      }
      if (!property) continue;
      if (bindings.has(key) && bindings.get(key) !== included) {
        return { uncertain: true, message: `The bindable key '${oldName}' is shared by independent declarations. Review each receiving property before renaming.` };
      }
      bindings.set(key, included);
    }
  }
  // The key may be a literal in define(), not the declaration being moved.
  // A sibling without a declared property can still receive a runtime write.
  for (const [key, owner] of shared) {
    if (bindings.get(key) || declarations.has(key)) return {
      uncertain: true, message: `'${oldName}' on '${owner}' comes from a sibling's shared bindable metadata. Declare the input on its intended owner before renaming.`,
    };
  }
  if (!writers.size && !hooks.size && !elementHook && !controller) return null;
  const access = new CheckerTypeShapeAccess(store, emission.templates.expressionWorld.projector);
  let uncertain: string | null = null;
  for (const definition of definitions) {
    if (!(definition instanceof CustomElementDefinition || definition instanceof CustomAttributeDefinition)
      || definition.productHandle == null || definition.target.targetType == null) continue;
    const componentHook = definition instanceof CustomElementDefinition ? elementHook : attributeHook;
    const writer = writers.get(definition.productHandle);
    const hook = hooks.get(definition.productHandle);
    if (!writer && !hook && !componentHook && !controller) continue;
    const owner = access.resolveReference(definition.target.targetType);
    if (!owner) continue;
    const member = access.memberValueAccess(owner, oldName, `router-rename:${owner.productHandle}:${oldName}`);
    const key = sourceKey(describeAddress(store, member.memberSourceAddressHandle));
    if (key == null || !declarations.has(key)) continue;
    if (controller) return {
      uncertain: false,
      message: `Aurelia writes '$controller' on '${definition.name}' during hydration. Choose a different data property.`,
    };
    if (componentHook) {
      const kind = definition instanceof CustomElementDefinition ? 'element' : 'attribute';
      const action = componentHook === oldHook
        ? 'Keep an intended hook and delegate to a helper, or manually rename conflicting data and verify the component.'
        : `Renaming '${oldName}' to '${componentHook}' would capture this hook, even for a non-function property. Choose a different name.`;
      return {
        uncertain: false,
        message: `Aurelia looks up the '${componentHook}' lifecycle hook on custom ${kind} '${definition.name}' by name. ${action}`,
      };
    }
    if (hook) {
      const site = describeAddress(store, hook.source)?.label;
      const selection = `The ${hook.role}${site ? ` at ${site}` : ''}`;
      if (!hook.uncertain) {
        const message = `${selection} selects '${definition.name}'. `;
        const effect = hook.name === oldName
          ? `The router looks up '${oldName}' by name. Keep an intended hook and delegate to a helper, or manually rename conflicting data and verify route entry.`
          : `Renaming '${oldName}' to '${hook.name}' would capture a router hook. Choose a different name.`;
        const lookup = hook.name !== oldName && routerViewModelHookKindForName(hook.name) === RouterViewModelHookKind.Lifecycle
          ? ' Even a non-function property can be called.' : '';
        return { uncertain: false, message: message + effect + lookup };
      }
      uncertain ??= `${selection} has an unresolved component. `
        + `Cannot rule out '${hook.name}' as a router hook on '${definition.name}'.`;
    }
    if (!writer) continue;
    const site = describeAddress(store, writer.load.sourceAddressHandle)?.label;
    const location = site ? ` at ${site}` : '';
    const output = writer.key == null ? 'a dynamic property' : `'${writer.key}'`;
    const risk = writer.key == null ? 'The receiving member cannot be verified.'
      : writer.key === oldName ? 'Renaming this member would not retarget the write.'
        : 'The renamed member would capture this write.';
    const message = `Router load${location} writes its URL to ${output} on '${definition.name}'. `
      + `${risk} Review the load attribute and the receiving property together.`;
    if (writer.key != null) return { message, uncertain: false };
    uncertain ??= message;
  }
  return uncertain == null ? null : { message: uncertain, uncertain: true };
}
