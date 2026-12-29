import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { bindableAttributeNameForProperty } from '../resources/bindable-attribute.js';
import { CustomAttributeDefinition } from '../resources/custom-attribute-definition.js';
import { CustomElementTemplateModuleRole } from '../resources/custom-element-definition.js';
import { htmlElementAttributeOwnersByAttributeProduct } from '../template/html-ir.js';
import { HydrateElementInstruction } from '../template/instruction-ir.js';
import { TemplateProductDetails } from '../template/product-details.js';
import { resourceLocalTemplateInstructions } from '../template/runtime-resource-ownership.js';
import { blockedStartupRegistration } from './blocked-startup-registration.js';
import { attributeRenameDispatchConflict } from './attribute-rename-dispatch.js';
import { describeAddress, type SemanticSourceReference } from './source-reference.js';

/** Check the converged owner, not a document-wide search for an attribute spelling.
 * The compiler gives a CE bindable priority over ordinary attributes and custom attributes. */
export function bindableAttributeConflict(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  oldName: string,
  newName: string,
  surface: 'attribute' | 'member',
  isChanged: (source: SemanticSourceReference | null) => boolean,
): string | null {
  const destination = surface === 'attribute' ? newName : bindableAttributeNameForProperty(newName);
  const owners = new Map<ProductHandle, { name: string; previous: string }>();
  // Generated local types have no script registration. Check their public
  // surface too, using the exact definition rather than the scoped tag name.
  const resources = [...emission.templates.resources, ...emission.templates.authoringResources];
  const definitions = new Set(emission.resources.readDefinitions());
  for (const { compilation } of resources) {
    if (compilation.definition.template?.moduleRole === CustomElementTemplateModuleRole.LocalTemplate) {
      definitions.add(compilation.definition);
    }
  }
  for (const definition of definitions) {
    if (!('bindables' in definition)) continue;
    for (const bindable of definition.bindables) {
      if (surface === 'attribute') {
        if (bindable.attribute !== oldName || !isChanged(describeAddress(store, bindable.attributeSourceAddressHandle))) continue;
      } else {
        if (bindable.name !== oldName) continue;
        const target = bindable.propertyTarget?.addressHandle ?? bindable.nameSourceAddressHandle ?? bindable.sourceAddressHandle;
        if (!isChanged(describeAddress(store, target))) continue;
        if (definition instanceof CustomAttributeDefinition) {
          const primaryMoves = definition.defaultProperty === oldName
            && isChanged(describeAddress(store, definition.defaultPropertySourceAddressHandle));
          if (definition.defaultPropertyOpen || definition.defaultProperty === newName
            || (definition.defaultProperty === oldName && !primaryMoves)) {
            return `'${definition.name}' uses '${definition.defaultProperty}' as its primary property. Renaming '${oldName}' to '${newName}' would change that binding.`;
          }
        }
        if (bindable.attributeOrigin !== 'default') continue;
      }
      const collision = definition.bindables.find(other => other !== bindable
        && (other.attribute === bindable.attribute || other.attribute === destination));
      if (collision != null) {
        return `'${collision.attribute}' on '${definition.name}' also maps to '${collision.name}'. Rename cannot preserve both public bindings.`;
      }
      if (definition instanceof CustomAttributeDefinition) {
        if (definition.defaultProperty === destination && !definition.bindables.some(b => b.name === definition.defaultProperty)) {
          return `'${destination}' is the implicit primary binding of '${definition.name}'.`;
        }
      }
      if (definition.productHandle != null && bindable.attribute !== destination) {
        owners.set(definition.productHandle, { name: definition.name, previous: bindable.attribute });
      }
    }
  }
  if (owners.size === 0) return null;
  // With no mounted cohort, authoring lookup can select the first same-name
  // component even when a registration spread will choose one at runtime.
  const mounted = emission.templates.runtimeScope?.ownershipDefinitions ?? emission.templates.resources;
  const blocked = mounted.length === 0 && blockedStartupRegistration(emission);

  // An untouched occurrence on a *different* instance can be captured by
  // the new name. Use actual hydrate targets (including aliases/as-element).
  for (const resource of resources) {
    for (const segment of resource.compilation.bindingCommandLowering.multiBindingSegments) {
      const handle = segment.bindable?.reference.ownerDefinitionProductHandle;
      if (handle == null) continue;
      const owner = owners.get(handle);
      if (owner == null || owner.previous !== segment.bindable?.reference.attribute) continue;
      if (segment.command != null && segment.rawValue === '') {
        return implicitSourceConflict(owner.name, owner.previous);
      }
      const syntax = resource.compilation.authoredAttributeSyntaxes.find(candidate =>
        candidate.productHandle === segment.syntaxProductHandle);
      if (!syntax) return `Cannot verify the multi-binding '${segment.rawName}' on '${owner.name}'.`;
      const conflict = attributeRenameDispatchConflict(
        store, resource.compilation.compilerWorld, 'multi-binding', syntax, destination,
      );
      if (conflict) return conflict;
    }
    const hosts = new Map<ProductHandle, HydrateElementInstruction>();
    for (const instruction of resourceLocalTemplateInstructions(resource)) {
      if (!(instruction instanceof HydrateElementInstruction)
        || instruction.definitionProductHandle == null || instruction.node.productHandle == null) continue;
      if (owners.has(instruction.definitionProductHandle)) hosts.set(instruction.node.productHandle, instruction);
    }
    if (hosts.size === 0) continue;
    const { html, attributeSyntax, attributeClassification } = resource.compilation;
    const attributes = htmlElementAttributeOwnersByAttributeProduct(html.nodes, html.attributes);
    for (const syntax of attributeSyntax.syntaxes) {
      if (syntax.attribute.productHandle == null) continue;
      const host = attributes.get(syntax.attribute.productHandle);
      if (host == null) continue;
      const hydration = hosts.get(host.element.productHandle);
      const definition = hydration?.definitionProductHandle;
      const owner = definition == null ? null : owners.get(definition);
      if (owner == null || (syntax.target !== destination && syntax.target !== owner.previous)) continue;
      const command = attributeClassification.classifications
        .find(row => row.syntaxProductHandle === syntax.productHandle)?.bindingCommand?.productHandle;
      if (command != null && store.readProductDetail(TemplateProductDetails.BindingCommandExecutable, command)?.ignoreAttr === true) continue;
      if (syntax.target === owner.previous) {
        if (blocked && hydration && definition != null
          && emission.resourceIndex.hasCompetingCustomElement(hydration.resourceLookupName, definition)) {
          const key = hydration.resourceLookupName;
          const local = emission.resourceIndex.lookupCustomElementByResourceNameInDependencies(
            key, resource.compilation.definition.dependencies,
          );
          if (local?.productHandle !== definition) {
            return `Cannot verify which <${key}> receives '${owner.previous}'. Resolve the registration spread in ${blocked.path} before renaming.`;
          }
        }
        if (syntax.command != null && syntax.rawValue === '') return implicitSourceConflict(owner.name, owner.previous);
        const conflict = attributeRenameDispatchConflict(
          store, resource.compilation.compilerWorld, host, syntax, destination,
        );
        if (conflict) return conflict;
        continue;
      }
      const source = describeAddress(store, syntax.targetSourceAddressHandle);
      return `Renaming to '${destination}' would capture an existing attribute on '${owner.name}' at ${source?.label ?? syntax.rawName}.`;
    }
  }
  return null;
}

function implicitSourceConflict(owner: string, attribute: string): string {
  return `Renaming '${attribute}' on '${owner}' could change the shorthand's source. Write the binding expression explicitly before renaming.`;
}
