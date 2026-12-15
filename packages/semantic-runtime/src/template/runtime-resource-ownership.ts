import {
  sourceSpanContains,
} from '../kernel/address.js';
import type {
  AddressHandle,
  ProductHandle,
} from '../kernel/handles.js';
import type { ProductDetailReadView } from '../kernel/product-details.js';
import {
  sourceSpanAddressForAddress,
} from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import type {
  RuntimeBindingDataFlow,
  RuntimeBindingObservedDependency,
  RuntimeBindingValueChannel,
} from '../observation/runtime-binding-observation.js';
import type {
  RuntimeExpressionAccessUse,
} from '../runtime-expression/runtime-expression-access-use.js';
import type {
  RuntimeBindingExpressionAccessResolution,
} from '../runtime-expression/runtime-binding-expression-access-resolution.js';
import type {
  RuntimeBinding,
  RuntimeBindingReference,
  RuntimeBindingSourceOperation,
  RuntimeBindingTargetAccess,
  RuntimeBindingTargetOperation,
} from './runtime-binding.js';
import type { AttributeSyntax } from './attribute-syntax.js';
import type { TemplateCompilerIssue } from './compiler-issue.js';
import {
  htmlElementAttributeOwnersByAttributeProduct,
  type HtmlAttribute,
  type HtmlIrNode,
} from './html-ir.js';
import type { TemplateInstruction } from './instruction-ir.js';
import { TemplateProductDetails } from './product-details.js';
import type { RuntimeBindingBehaviorApplication } from './runtime-binding-behavior.js';
import type { RuntimeSpreadCompilation } from './runtime-spread-compilation.js';
import type { RuntimeValueConverterApplication } from './runtime-value-converter.js';
import type { TemplateResourceRuntimeAnalysisEmission } from './template-compilation-project-pass.js';
import type { TemplateExpressionParse, TemplateValueSite } from './value-site.js';

/** Authored element/text products reached by compiler DOM traversal for this resource. */
export function resourceLocalCompilerReachableHtmlNodeProductHandles(
  resource: TemplateResourceRuntimeAnalysisEmission,
): ReadonlySet<ProductHandle> {
  return new Set(
    resource.compilation.compiledTemplate.compiledTemplates.flatMap((template) =>
      template.compilerReachableNodeProductHandles
    ),
  );
}

/** Authored attributes whose owner elements were reached by compiler DOM traversal. */
export function resourceLocalCompilerReachableHtmlAttributeProductHandles(
  resource: TemplateResourceRuntimeAnalysisEmission,
): ReadonlySet<ProductHandle> {
  const reachableNodes = resourceLocalCompilerReachableHtmlNodeProductHandles(resource);
  const owners = htmlElementAttributeOwnersByAttributeProduct(
    resource.compilation.html.nodes,
    resource.compilation.html.attributes,
  );
  return new Set(
    [...owners]
      .filter(([, owner]) => reachableNodes.has(owner.element.productHandle))
      .map(([attributeProductHandle]) => attributeProductHandle),
  );
}

export function compilerReachesHtmlNode(
  resource: TemplateResourceRuntimeAnalysisEmission,
  node: Pick<HtmlIrNode, 'productHandle'> | null,
): boolean {
  return node == null
    || resource.compilation.compiledTemplate.compiledTemplates.some((template) =>
      template.compilerReachableNodeProductHandles.includes(node.productHandle)
    );
}

export function compilerReachesHtmlAttribute(
  resource: TemplateResourceRuntimeAnalysisEmission,
  attribute: Pick<HtmlAttribute, 'productHandle'> | null,
): boolean {
  return attribute == null
    || resourceLocalCompilerReachableHtmlAttributeProductHandles(resource).has(attribute.productHandle);
}

/** Expression parses authored by this resource, whether or not compiler assembly retained their source subtree. */
export function resourceLocalAuthoredTemplateExpressionParses(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly TemplateExpressionParse[] {
  return [
    ...[...resource.runtimeAnalysis.runtimeRendering.dynamicExpressionParses,
      ...resource.runtimeAnalysis.runtimeComposition.spreads.expressionParses].filter((parse) =>
      dynamicExpressionParseBelongsToResource(store, resource, parse)
    ),
    ...resource.compilation.bindingCommandLowering.expressionParses,
    ...resource.compilation.valueSites.parses,
  ];
}

/** Value sites authored by this resource, whether or not compiler assembly retained their source subtree. */
export function resourceLocalAuthoredTemplateValueSites(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly TemplateValueSite[] {
  return [
    ...[...resource.runtimeAnalysis.runtimeRendering.dynamicValueSites,
      ...resource.runtimeAnalysis.runtimeComposition.spreads.valueSites].filter((site) =>
      dynamicValueSiteBelongsToResource(store, resource, site)
    ),
    ...resource.compilation.bindingCommandLowering.valueSites,
    ...resource.compilation.valueSites.sites,
  ];
}

/** Runtime-compiled instructions authored by this resource, excluding descendant aggregate-render rows. */
export function resourceLocalDynamicTemplateInstructions(
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly TemplateInstruction[] {
  return [...resource.runtimeAnalysis.runtimeRendering.dynamicInstructions,
    ...resource.runtimeAnalysis.runtimeComposition.spreads.instructions].filter((instruction) =>
    dynamicInstructionBelongsToResource(resource, instruction)
  );
}

/** Runtime spread invocations whose captured-attribute parent instruction is authored by this resource. */
export function resourceLocalRuntimeSpreadCompilations(
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeSpreadCompilation[] {
  const authoredInstructionProductHandles = new Set(
    resource.compilation.compiledTemplate.instructions.map((instruction) => instruction.productHandle),
  );
  return [...resource.runtimeAnalysis.runtimeRendering.spreadCompilations,
    ...resource.runtimeAnalysis.runtimeComposition.spreads.compilations].filter((compilation) =>
    compilation.capturedAttributeContextInstructionProductHandle != null
    && authoredInstructionProductHandles.has(compilation.capturedAttributeContextInstructionProductHandle)
  );
}

/** Runtime compiler refusals belong to the original capture source, not the generated receiving host. */
export function resourceLocalRuntimeCompilerIssues(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly TemplateCompilerIssue[] {
  return [
    ...resource.runtimeAnalysis.runtimeRendering.compilerIssues,
    ...resource.runtimeAnalysis.runtimeComposition.spreads.compilerIssues,
  ].filter(issue => sourceAddressBelongsToResourceTemplate(store, resource, issue.sourceAddressHandle));
}

/** Exact captured AttrSyntax provenance published for one runtime-compiled spread instruction. */
export function capturedAttributeSyntaxForDynamicInstruction(
  resource: TemplateResourceRuntimeAnalysisEmission,
  instruction: TemplateInstruction,
): AttributeSyntax | null {
  const syntaxProductHandle = resource.runtimeAnalysis.runtimeRendering
    .readDynamicInstructionOriginSyntaxProductHandle(instruction.productHandle)
    ?? resource.runtimeAnalysis.runtimeComposition.spreads.origins.get(instruction.productHandle) ?? null;
  return syntaxProductHandle == null
    ? null
    : resource.compilation.authoredAttributeSyntaxes.find((syntax) =>
      syntax.productHandle === syntaxProductHandle
    ) ?? null;
}

/** Instructions authored by this resource, excluding descendant rows from recursive aggregate rendering. */
export function resourceLocalTemplateInstructions(
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly TemplateInstruction[] {
  return [
    ...resource.compilation.compiledTemplate.instructions,
    ...resourceLocalDynamicTemplateInstructions(resource),
  ];
}

/** One projection's instruction membership. The rendering already owns the binding index.
 * Never cache the selection across analyses: a captured instruction can change authoring owner.
 */
export class ResourceLocalBindings {
  private readonly instructions: ReadonlySet<ProductHandle>;
  private readonly analysis: TemplateResourceRuntimeAnalysisEmission['runtimeAnalysis'];

  constructor(
    private readonly store: KernelStoreReadView,
    private readonly resource: TemplateResourceRuntimeAnalysisEmission,
  ) {
    this.instructions = new Set(resourceLocalTemplateInstructions(resource).map(row => row.productHandle));
    this.analysis = resource.runtimeAnalysis;
  }

  private owns(binding: RuntimeBindingReference): boolean {
    if (binding.productHandle == null) {
      return sourceAddressBelongsToResourceTemplate(this.store, this.resource, binding.addressHandle);
    }
    const owner = this.analysis.runtimeRendering.readBinding(binding.productHandle);
    return owner != null && this.instructions.has(owner.instructionProductHandle);
  }

  private local<TRow extends { readonly binding: RuntimeBindingReference }>(rows: readonly TRow[]): readonly TRow[] {
    return rows.filter(row => this.owns(row.binding));
  }

  bindings(): readonly RuntimeBinding[] {
    return this.analysis.runtimeRendering.bindings.filter(row => this.instructions.has(row.instructionProductHandle));
  }

  targetAccesses(): readonly RuntimeBindingTargetAccess[] {
    return this.local(this.analysis.controllerBind.targetAccesses);
  }

  sourceOperations(): readonly RuntimeBindingSourceOperation[] {
    return this.local(this.analysis.controllerBind.sourceOperations);
  }

  behaviorApplications(): readonly RuntimeBindingBehaviorApplication[] {
    return this.local(this.analysis.bindingBehavior.applications);
  }

  valueConverterApplications(): readonly RuntimeValueConverterApplication[] {
    return this.local(this.analysis.valueConverter.applications);
  }

  targetOperations(): readonly RuntimeBindingTargetOperation[] {
    const { runtimeRendering, controllerBind } = this.analysis;
    return [...runtimeRendering.targetOperations, ...controllerBind.targetOperations].filter(operation => {
      if (operation.binding != null) return this.owns(operation.binding);
      return operation.instructionProductHandle == null
        ? sourceAddressBelongsToResourceTemplate(this.store, this.resource, operation.sourceAddressHandle)
        : this.instructions.has(operation.instructionProductHandle);
    });
  }

  valueChannels(): readonly RuntimeBindingValueChannel[] {
    return this.local(this.analysis.bindingValueChannel.valueChannels);
  }

  dataFlows(): readonly RuntimeBindingDataFlow[] {
    return this.local(this.analysis.bindingDataFlow.dataFlows);
  }

  observedDependencies(): readonly RuntimeBindingObservedDependency[] {
    return this.local(this.analysis.bindingDataFlow.observedDependencies);
  }

  accessUses(): readonly RuntimeExpressionAccessUse[] {
    return this.analysis.expressionAccesses.accessUses.filter(use => {
      // A method body can live in TypeScript. The binding's instruction, not the method's
      // source address, determines which component owns a binding operation.
      const owner = this.analysis.runtimeRendering.readBinding(use.ownerProductHandle);
      return owner == null
        ? sourceAddressBelongsToResourceTemplate(this.store, this.resource, use.sourceAddressHandle)
        : this.instructions.has(owner.instructionProductHandle);
    });
  }

  accessResolutions(): readonly RuntimeBindingExpressionAccessResolution[] {
    return this.analysis.expressionAccesses.accessResolutions.filter(resolution => {
      const owner = this.analysis.runtimeRendering.readBinding(resolution.bindingProductHandle);
      return owner != null && this.instructions.has(owner.instructionProductHandle);
    });
  }
}

export function resourceLocalRuntimeBindings(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeBinding[] {
  return new ResourceLocalBindings(store, resource).bindings();
}

export function resourceLocalBindingTargetAccesses(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeBindingTargetAccess[] {
  return new ResourceLocalBindings(store, resource).targetAccesses();
}

export function resourceLocalBindingSourceOperations(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeBindingSourceOperation[] {
  return new ResourceLocalBindings(store, resource).sourceOperations();
}

export function resourceLocalBindingDataFlows(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeBindingDataFlow[] {
  return new ResourceLocalBindings(store, resource).dataFlows();
}

export function resourceLocalBindingObservedDependencies(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeBindingObservedDependency[] {
  return new ResourceLocalBindings(store, resource).observedDependencies();
}

export function resourceLocalRuntimeExpressionAccessUses(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeExpressionAccessUse[] {
  return new ResourceLocalBindings(store, resource).accessUses();
}

export function resourceLocalRuntimeBindingExpressionAccessResolutions(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
): readonly RuntimeBindingExpressionAccessResolution[] {
  return new ResourceLocalBindings(store, resource).accessResolutions();
}

function sourceAddressBelongsToResourceTemplate(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  addressHandle: AddressHandle | null,
): boolean {
  return sourceAddressResourceOwnership(store, resource, addressHandle) === true;
}

function dynamicExpressionParseBelongsToResource(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  parse: TemplateExpressionParse,
): boolean {
  const site = store.readProductDetail(TemplateProductDetails.ValueSite, parse.site.productHandle);
  return site == null
    ? sourceAddressBelongsToResourceTemplate(store, resource, parse.sourceAddressHandle)
    : dynamicValueSiteBelongsToResource(store, resource, site);
}

function dynamicValueSiteBelongsToResource(
  store: KernelStoreReadView & ProductDetailReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  site: TemplateValueSite,
): boolean {
  if (site.syntax == null) {
    return sourceAddressBelongsToResourceTemplate(store, resource, site.sourceAddressHandle);
  }
  const syntaxProductHandle = site.syntax.productHandle;
  return resource.compilation.authoredAttributeSyntaxes.some((syntax) =>
    syntax.productHandle === syntaxProductHandle
  );
}

function dynamicInstructionBelongsToResource(
  resource: TemplateResourceRuntimeAnalysisEmission,
  instruction: TemplateInstruction,
): boolean {
  return capturedAttributeSyntaxForDynamicInstruction(resource, instruction) != null;
}

function sourceAddressResourceOwnership(
  store: KernelStoreReadView,
  resource: TemplateResourceRuntimeAnalysisEmission,
  addressHandle: AddressHandle | null,
): boolean | null {
  const resourceSpan = sourceSpanAddressForAddress(
    store,
    resource.compilation.unit.templateSource.sourceAddressHandle,
  );
  const sourceSpan = sourceSpanAddressForAddress(store, addressHandle);
  return resourceSpan == null || sourceSpan == null
    ? null
    : sourceSpanContains(resourceSpan, sourceSpan);
}
