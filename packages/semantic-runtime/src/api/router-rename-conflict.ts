import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { RouterResourceInstructionKind, selectedRouterAttribute } from '../router/resource-selection.js';
import { bindingExpressionAstForProduct } from '../template/expression-parse-product.js';
import {
  HydrateAttributeInstruction, HydrateElementInstruction, InterpolationInstruction, MultiAttrInstruction,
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

/** The router writes the URL to the host custom element's view model,
 * not a DOM attribute. This is a runtime write even for an external link:
 * disabling the click listener does not remove the property assignment. */
export function routerRenameConflict(
  store: KernelStore,
  emission: AureliaAppWorldProjectEmission,
  oldName: string,
  newName: string | null,
  target: SemanticSourceReference | null,
  family?: TypeSystemRelatedMemberFamily | null,
): { message: string; uncertain: boolean } | null {
  if (newName === oldName) return null;
  type Writer = { key: string | null; load: HydrateAttributeInstruction };
  const writers = new Map<ProductHandle, Writer>();
  for (const resource of [...emission.templates.resources, ...emission.templates.authoringResources]) {
    const instructions = resourceLocalTemplateInstructions(resource);
    // Attribute hydration may precede the element's hydration. Join on the
    // compiler node, then use the resolved definition (also for as-element).
    // Prefer a definite conflict to an unresolved key on another instance.
    const nodes = new Map<ProductHandle, Writer>();
    for (const load of instructions) {
      if (!(load instanceof HydrateAttributeInstruction) || load.node.productHandle == null
        || selectedRouterAttribute(store, load.resource) !== RouterResourceInstructionKind.Load) continue;
      const key = outputProperty(store, load);
      if (key != null && key !== oldName && key !== newName) continue;
      if (nodes.get(load.node.productHandle)?.key == null) nodes.set(load.node.productHandle, { key, load });
    }
    if (!nodes.size) continue;
    for (const host of instructions) {
      if (!(host instanceof HydrateElementInstruction) || host.node.productHandle == null || host.definitionProductHandle == null) continue;
      const writer = nodes.get(host.node.productHandle);
      if (writer && writers.get(host.definitionProductHandle)?.key == null) writers.set(host.definitionProductHandle, writer);
    }
  }
  if (!writers.size) return null;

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
  const access = new CheckerTypeShapeAccess(store, emission.templates.expressionWorld.projector);
  let uncertain: string | null = null;
  for (const definition of emission.resources.readDefinitions()) {
    if (!(definition instanceof CustomElementDefinition) || definition.productHandle == null
      || definition.target.targetType == null) continue;
    const writer = writers.get(definition.productHandle);
    if (!writer) continue;
    const owner = access.resolveReference(definition.target.targetType);
    if (!owner) continue;
    const member = access.memberValueAccess(owner, oldName, `router-rename:${owner.productHandle}:${oldName}`);
    const key = sourceKey(describeAddress(store, member.memberSourceAddressHandle));
    if (key == null || !declarations.has(key)) continue;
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
