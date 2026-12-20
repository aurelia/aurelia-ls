import type { ComputationRun } from '../kernel/computation-lifecycle.js';
import type { AddressHandle, IdentityHandle, ProductHandle } from '../kernel/handles.js';
import {
  configuredSyntaxForOperations,
  resourceRegistrationAdmissionsForOperations,
  type AureliaAppWorldEmission,
} from '../configuration/app-world-composer.js';
import { AppWorldResourceVisibilityComposer } from '../configuration/app-world-resource-visibility.js';
import type { Container } from '../di/container.js';
import { ContainerLookupKey, ContainerLookupKeyKind } from '../di/container-key.js';
import { frameworkRegistrationKindForOperation } from '../di/container-registration.js';
import { DiKeyIdentityEmitter } from '../di/di-key-identity-emitter.js';
import { registrationHidingOpenPressureAtContainerLoci, registrationOpenSeamCanHideDirectKey } from '../di/registration-open-pressure.js';
import { FrameworkRegistrationKind } from '../registration/registration-reference.js';
import { implementationContradicted } from '../framework/service-provider.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { registrationOperationsVisibleToContainer } from '../di/world-construction.js';
import { MaterializedProduct } from '../kernel/materialization.js';
import type { ProductDetailSlot } from '../kernel/product-details.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import type { ResourceDefinitionIndex } from '../resources/resource-definition-index.js';
import {
  TemplateCompilerWorldConstructionRequest,
  TemplateCompilerWorldMaterializer,
  type TemplateCompilerWorldEmission,
} from './compiler-world-materializer.js';
import { TemplateCompilerWorldKind, type TemplateResourceScopeLookup } from './compiler-world.js';
import { TemplateResourceVisibilityKind } from './compiler-world-reference.js';
import { withAuthoringRootDefaults } from './template-authoring-world.js';
import { RegisteredSyntaxResourceMaterializer } from './registered-syntax-resource-materializer.js';
import type { TemplateResourceCompilationEmission } from './template-compilation-project-pass.js';
import { TemplateProductDetails } from './product-details.js';
import type {
  CompiledTemplate,
} from './compiled-template.js';
import type {
  TemplateInstruction,
  TemplateInstructionSequence,
} from './instruction-ir.js';

/** Project-level compiled-template index visible while runtime/checker analysis runs. */
export class TemplateRuntimeAnalysisProjectContext {
  private readonly resourcesByDefinition = new Map<ProductHandle, TemplateRuntimeAnalysisResource>();
  private readonly resourcesBySequence = new Map<ProductHandle, TemplateRuntimeAnalysisResource>();
  private readonly resourcesByInstruction = new Map<ProductHandle, TemplateRuntimeAnalysisResource>();
  private readonly resourcesByCompiledTemplate = new Map<ProductHandle, TemplateRuntimeAnalysisResource>();
  private readonly requiredResourcesByLocalKey = new Map<string, TemplateRuntimeAnalysisResource>();
  private authoringDefaults?: readonly TemplateResourceScopeLookup[];

  constructor(
    private readonly publication: ComputationRun,
    /** Compiled-template entries admitted before runtime analysis begins. */
    readonly resources: readonly TemplateRuntimeAnalysisResource[],
    private readonly appWorld: AureliaAppWorldEmission,
    private readonly resourceDefinitions: ResourceDefinitionIndex | null,
    /** Only the standalone cohort owns a synthetic root with no DI registration pass. */
    private readonly authoringRoot: TemplateCompilerWorldEmission | null = null,
  ) {
    for (const resource of resources) {
      const definitionProductHandle = resource.definitionProductHandle;
      if (definitionProductHandle != null) {
        if (this.resourcesByDefinition.has(definitionProductHandle)) {
          throw new Error(
            `Template runtime-analysis context '${resource.analysisContextProductHandle}' contains more than one compilation for definition '${definitionProductHandle}'.`,
          );
        }
        this.resourcesByDefinition.set(definitionProductHandle, resource);
      }
      for (const sequence of resource.compilation.compiledTemplate.instructionSequences) {
        this.resourcesBySequence.set(sequence.productHandle, resource);
      }
      for (const compiledTemplate of resource.compilation.compiledTemplate.compiledTemplates) {
        this.resourcesByCompiledTemplate.set(compiledTemplate.productHandle, resource);
      }
      for (const instruction of resource.compilation.compiledTemplate.instructions) {
        this.resourcesByInstruction.set(instruction.productHandle, resource);
      }
    }
  }

  get compilerReadProjection() {
    return this.publication.domainReadProjection;
  }

  /** The built-in converter resolves the exported token, not another
   * DI.createInterface with the same description. Do not spend a merged
   * declaration identity across conflicting runtime implementations. */
  sanitizerService(requestor: Container, types: TypeSystemProject | null): 'registered' | 'default' | 'open' {
    if (!types || this.authoringRoot) return 'open';
    const providers = this.appWorld.framework?.project.packages.filter(edge =>
      edge.kind !== 'type' && edge.name === '@aurelia/runtime-html') ?? [];
    if (providers.some(edge => implementationContradicted(edge) || edge.viteAliasRisk)
      || new Set(providers.map(edge => canonicalTypeSystemPath(edge.runtimeFile ?? edge.manifest ?? ''))).size > 1) {
      return 'open';
    }
    const token = new DiKeyIdentityEmitter(this.publication).emitExportedKeyIdentity(
      [], this.publication, types, ['@aurelia/runtime-html', 'aurelia'], 'ISanitizer',
      this.publication.handles.identity('sanitize:unresolved-interface'), null,
    );
    if (token.lookupKeyKind !== ContainerLookupKeyKind.Interface) return 'open';
    const key = new ContainerLookupKey(token.identityHandle, token.lookupKeyKind, 'ISanitizer');
    if (requestor.has(key, true)) return 'registered';
    const consulted = new Set<IdentityHandle>();
    for (let current: Container | null = requestor; current; current = current.parent) {
      consulted.add(current.identityHandle);
    }
    const hidden = registrationHidingOpenPressureAtContainerLoci(
      this.appWorld.diWorld, this.appWorld.configuration.openSeamScopes, consulted,
      operation => operation === null || (
        frameworkRegistrationKindForOperation(operation) !== FrameworkRegistrationKind.StandardConfiguration
        && registrationOpenSeamCanHideDirectKey(operation, key)
      ),
    );
    return hidden.length ? 'open' : 'default';
  }

  /** Reuse compiler service authority while selecting resources from the exact runtime consulting container. */
  compilerWorldForRuntimeContainer(
    container: Container,
    inheritedServices: TemplateCompilerWorldEmission,
    localKey: string,
    sourceAddressHandle: AddressHandle | null,
  ): TemplateCompilerWorldEmission {
    const leaf = new AppWorldResourceVisibilityComposer().construct(
      container,
      this.appWorld.diWorld,
      this.appWorld.configuredResources,
      this.resourceDefinitions,
      null,
    );
    const runtimeChain: Container[] = [];
    for (let current: Container | null = container; current != null; current = current.parent) {
      runtimeChain.push(current);
    }
    const chainFacts = this.appWorld.containerChainFacts.withContainers(this.publication, runtimeChain);
    const operations = registrationOperationsVisibleToContainer(container, this.appWorld.diWorld, chainFacts);
    // RuntimeHtml defaults are supplied directly by the authoring root, not
    // by an app registration. Never inherit a component's own local syntax.
    const authoring = this.authoringRoot?.container === container.root ? this.authoringRoot : null;
    const syntax = authoring ?? configuredSyntaxForOperations(operations, this.appWorld.configuredSyntax);
    const scope = authoring == null ? leaf : withAuthoringRootDefaults(leaf, this.readAuthoringDefaults(authoring));
    const registeredSyntax = new RegisteredSyntaxResourceMaterializer(this.publication).materialize({
      localKey,
      admissions: resourceRegistrationAdmissionsForOperations(operations),
      visibleResources: scope.resources,
      resourceDefinitions: this.resourceDefinitions,
    });
    return new TemplateCompilerWorldMaterializer(this.publication).construct(new TemplateCompilerWorldConstructionRequest(
      localKey,
      TemplateCompilerWorldKind.Component,
      container,
      inheritedServices.world.appRoot,
      scope.resources,
      [...syntax.attributePatterns, ...registeredSyntax.attributePatterns],
      [...syntax.bindingCommands, ...registeredSyntax.bindingCommands],
      inheritedServices.runtimeRenderers,
      TemplateResourceVisibilityKind.Configured,
      sourceAddressHandle,
      inheritedServices.callableBindings,
      inheritedServices.attributeMapper.configuration,
      inheritedServices.world.observerLocatorConfiguration,
      inheritedServices.world.runtimeKeyMappingConfiguration,
      scope.exclusions,
      null,
      scope.lookups,
      scope.blockedLookups,
      inheritedServices.compilerHooks.toCandidate(),
      inheritedServices.cssClassMapping.toCandidate(),
      inheritedServices.compilerTarget,
      inheritedServices.frameworkRules,
    ), inheritedServices.rendering);
  }

  private readAuthoringDefaults(root: TemplateCompilerWorldEmission): readonly TemplateResourceScopeLookup[] {
    if (this.authoringDefaults == null) {
      this.requireInput(TemplateProductDetails.BindingCommandResolver, root.bindingCommandResolver.productHandle);
      this.requireInput(TemplateProductDetails.AttributeParserService, root.attributeParser.productHandle);
      const scope = this.requireInput(TemplateProductDetails.ResourceScope, root.resourceScope.productHandle);
      this.authoringDefaults = scope.lookups.filter(row => row.winner.visibilityKind === TemplateResourceVisibilityKind.Configured);
    }
    return this.authoringDefaults;
  }

  /** Spend every exact compiler product required before analyzing one resource. */
  requireCompilation(
    compilation: TemplateResourceCompilationEmission,
  ): TemplateResourceCompilationEmission {
    const resource = compilation.definition.productHandle == null
      ? new TemplateRuntimeAnalysisResource(compilation)
      : this.resourcesByDefinition.get(compilation.definition.productHandle) ?? null;
    if (resource == null) {
      throw new Error(`Template runtime-analysis context has no resource for '${compilation.localKey}'.`);
    }
    return this.requireResource(resource).compilation;
  }

  readResourceForDefinition(
    /** Custom element definition product handle. */
    definitionProductHandle: ProductHandle | null,
  ): TemplateRuntimeAnalysisResource | null {
    const resource = definitionProductHandle == null
      ? null
      : this.resourcesByDefinition.get(definitionProductHandle) ?? null;
    return resource == null ? null : this.requireResource(resource);
  }

  readInstructionSequence(productHandle: ProductHandle | null): TemplateInstructionSequence | null {
    const resource = productHandle == null ? null : this.resourcesBySequence.get(productHandle) ?? null;
    return resource == null
      ? null
      : this.requireResource(resource).compilation.compiledTemplate.instructionSequences
        .find((sequence) => sequence.productHandle === productHandle) ?? null;
  }

  readCompiledTemplate(productHandle: ProductHandle | null): CompiledTemplate | null {
    const resource = productHandle == null ? null : this.resourcesByCompiledTemplate.get(productHandle) ?? null;
    return resource == null
      ? null
      : this.requireResource(resource).compilation.compiledTemplate.readCompiledTemplate(productHandle);
  }

  readResourceForCompiledTemplate(productHandle: ProductHandle | null): TemplateRuntimeAnalysisResource | null {
    const resource = productHandle == null ? null : this.resourcesByCompiledTemplate.get(productHandle) ?? null;
    return resource == null ? null : this.requireResource(resource);
  }

  readInstruction(productHandle: ProductHandle | null): TemplateInstruction | null {
    const resource = productHandle == null ? null : this.resourcesByInstruction.get(productHandle) ?? null;
    return resource == null
      ? null
      : this.requireResource(resource).compilation.compiledTemplate.instructions
        .find((instruction) => instruction.productHandle === productHandle) ?? null;
  }

  readResourceForInstruction(
    /** Instruction product whose owning compiler world is required. */
    productHandle: ProductHandle | null,
  ): TemplateRuntimeAnalysisResource | null {
    const resource = productHandle == null ? null : this.resourcesByInstruction.get(productHandle) ?? null;
    return resource == null ? null : this.requireResource(resource);
  }

  private requireResource(resource: TemplateRuntimeAnalysisResource): TemplateRuntimeAnalysisResource {
    const compilation = resource.compilation;
    const cached = this.requiredResourcesByLocalKey.get(compilation.localKey) ?? null;
    if (cached != null) {
      return cached;
    }
    for (const read of compilation.registeredReads) {
      this.publication.observe(read);
    }
    const currentDefinition = compilation.definition.productHandle == null
      ? compilation.definition
      : this.requireInput(ResourceProductDetails.Definition, compilation.definition.productHandle);
    if (!(currentDefinition instanceof CustomElementDefinition)) {
      throw new Error(
        `Runtime analysis input ${String(compilation.definition.productHandle)} is not a custom-element definition.`,
      );
    }
    for (const compiledTemplate of compilation.compiledTemplate.compiledTemplates) {
      this.requireInput(TemplateProductDetails.CompiledTemplate, compiledTemplate.productHandle);
    }
    for (const target of compilation.compiledTemplate.readAllRenderTargets()) {
      this.requireInput(TemplateProductDetails.RenderTarget, target.productHandle);
    }
    for (const sequence of compilation.compiledTemplate.instructionSequences) {
      this.requireInput(TemplateProductDetails.InstructionSequence, sequence.productHandle);
    }
    for (const instruction of compilation.compiledTemplate.instructions) {
      this.requireInput(TemplateProductDetails.Instruction, instruction.productHandle);
    }
    this.requireInput(TemplateProductDetails.World, compilation.compilerWorld.world.productHandle);
    this.requireInput(TemplateProductDetails.ResourceScope, compilation.compilerWorld.resourceScope.productHandle);
    this.requireInput(TemplateProductDetails.RenderingService, compilation.compilerWorld.rendering.productHandle);
    this.requireInput(
      TemplateProductDetails.TemplateCompilerService,
      compilation.compilerWorld.templateCompiler.productHandle,
    );
    this.requireInput(
      TemplateProductDetails.ResourceResolverService,
      compilation.compilerWorld.resourceResolver.productHandle,
    );
    this.requireInput(
      TemplateProductDetails.ExpressionParserService,
      compilation.compilerWorld.expressionParser.productHandle,
    );
    this.requireInput(
      TemplateProductDetails.AttributeMapperService,
      compilation.compilerWorld.attributeMapper.productHandle,
    );
    this.requireInput(
      TemplateProductDetails.BindingCommandResolver,
      compilation.compilerWorld.bindingCommandResolver.productHandle,
    );
    for (const syntax of compilation.authoredAttributeSyntaxes) {
      this.requireInput(TemplateProductDetails.AttributeSyntax, syntax.productHandle);
    }
    const currentCompilation = currentDefinition === compilation.definition
      ? compilation
      : compilation.forGeneration(
          compilation.parentCompilerWorld,
          compilation.compilerWorld,
          currentDefinition,
          compilation.registeredReads,
        );
    const required = currentCompilation === compilation
      ? resource
      : new TemplateRuntimeAnalysisResource(currentCompilation);
    this.requiredResourcesByLocalKey.set(compilation.localKey, required);
    return required;
  }

  private requireInput<TDetail>(
    slot: ProductDetailSlot<TDetail>,
    productHandle: ProductHandle,
  ): TDetail {
    const product = this.publication.read(productHandle);
    if (!(product instanceof MaterializedProduct)) {
      throw new Error(`Runtime analysis input ${slot.detailKind} has no materialized product ${productHandle}.`);
    }
    const detail = this.publication.readProductDetail(slot, productHandle);
    if (detail == null) {
      throw new Error(`Runtime analysis input ${slot.detailKind} has no typed detail for ${productHandle}.`);
    }
    return detail;
  }
}

/** One project-level link from a custom-element definition to its compiled template products. */
export class TemplateRuntimeAnalysisResource {
  constructor(readonly compilation: TemplateResourceCompilationEmission) {}

  /** Root compiler-world product that owns this runtime-analysis cohort. */
  get analysisContextProductHandle(): ProductHandle {
    return this.compilation.analysisContextProductHandle;
  }

  /** Custom element definition product handle, when the resource has been materialized. */
  get definitionProductHandle(): ProductHandle | null {
    return this.compilation.definition.productHandle;
  }

  /** Compiled template product handle for that definition. */
  get compiledTemplateProductHandle(): ProductHandle {
    return this.compilation.compiledTemplate.compiledTemplate.productHandle;
  }

  /** Compiler-front-door emission available for recursive runtime Rendering emulation. */
  get compiledTemplateEmission() {
    return this.compilation.compiledTemplate;
  }

  /** Exact compiler world that parsed, classified, and lowered the compiled template. */
  get compilerWorld() {
    return this.compilation.compilerWorld;
  }
}
