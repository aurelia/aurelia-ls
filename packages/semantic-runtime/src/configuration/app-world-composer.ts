import type { KernelStore } from '../kernel/store.js';
import type { ComputationRun } from '../kernel/computation-lifecycle.js';
import { compilerTargetForRules, type AppFrameworkContexts } from '../framework/app-framework.js';
import { isFullPreview, frameworkRuleEnabled } from '../framework/versions.js';
import { RuntimeKeyMappingConfiguration } from '../template/runtime-event-modifier.js';
import { hasListenerOverride } from '../template/listener-services.js';
import type { FrameworkSupportCatalogs } from '../framework/framework-support-authority.js';
import type { ProjectBootFrame } from '../boot/frames.js';
import type {
  ProductHandle,
} from '../kernel/handles.js';
import { DiWorldConstructor } from '../di/world-constructor.js';
import {
  DiWorldConstructionEmission,
  registrationOperationsVisibleToContainer,
} from '../di/world-construction.js';
import type { ContainerRegistrationOperation } from '../di/container-registration.js';
import {
  DiResolveCallIssueMaterializer,
  type DiResolveCallIssueMaterialization,
} from '../di/resolve-call-issues.js';
import {
  DiInjectDecoratorIssueMaterializer,
  type DiInjectDecoratorIssueMaterialization,
} from '../di/inject-decorator-issues.js';
import {
  DiContainerApiIssueMaterializer,
  type DiContainerApiIssueMaterialization,
} from '../di/container-api-issues.js';
import {
  DiDependencyCycleIssueMaterializer,
  type DiDependencyCycleIssueMaterialization,
} from '../di/dependency-cycle-issues.js';
import type { Container } from '../di/container.js';
import { ContainerLookupKey, ContainerLookupKeyKind } from '../di/container-key.js';
import { activateDirectKeyAllResources } from '../di/provider-membership.js';
import {
  type BuiltInAttributePatternEmission,
  type BuiltInBindingCommandEmission,
  ConfiguredBuiltInSyntaxCatalogMaterializer,
  type ConfiguredBuiltInSyntaxCatalogEmission,
} from '../template/built-in-syntax-catalog-materializer.js';
import {
  ConfiguredBuiltInRuntimeRendererCatalogMaterializer,
  type BuiltInRuntimeRendererEmission,
  type ConfiguredBuiltInRuntimeRendererCatalogEmission,
} from '../template/runtime-renderer-catalog-materializer.js';
import {
  ConfiguredBuiltInResourceCatalogMaterializer,
  type ConfiguredBuiltInResourceCatalogEmission,
} from '../resources/built-in-resource-catalog-materializer.js';
import type { ResourceDefinitionIndex } from '../resources/resource-definition-index.js';
import {
  TemplateCompilerWorldKind,
} from '../template/compiler-world.js';
import { TemplateResourceVisibilityKind } from '../template/compiler-world-reference.js';
import {
  TemplateCompilerWorldConstructionRequest,
  TemplateCompilerWorldMaterializer,
  type TemplateCompilerWorldEmission,
} from '../template/compiler-world-materializer.js';
import {
  OpenRegistrationAdmission,
  ParameterizedRegistryAdmission,
  RegistrationAdmissionKind,
  RegistryRegistrationAdmission,
  ResolverRegistrationAdmission,
  RegistrationStrategy,
  ResourceRegistrationAdmission,
} from '../registration/registration-admission.js';
import {
  RegistryBodyInterpretationState,
  RegistryBodyKind,
} from '../registration/registration-reference.js';
import { RegistryValue } from '../di/registry.js';
import type { AppRoot } from './app-root.js';
import type { ConfigurationKernelEmission } from './configuration-kernel-emitter.js';
import type { ConfigurationRecognitionProjectResult } from './configuration-recognition-project-pass.js';
import { catalogProductHandlesForOperations } from './configured-catalog-selection.js';
import {
  FrameworkServiceCustomizationRecognitionPass,
  type FrameworkServiceCustomizationProjectResult,
} from './framework-service-customization.js';
import type { TypeSystemProject } from '../type-system/project.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import {
  AppWorldResourceVisibilityComposer,
} from './app-world-resource-visibility.js';
import { RegisteredSyntaxResourceMaterializer } from '../template/registered-syntax-resource-materializer.js';
import { readDiContainerChainFacts, type DiContainerChainFacts } from '../di/container-chain.js';
import {
  FrameworkIntrinsicDiKey,
  frameworkIntrinsicDiKeyLocal,
} from '../di/framework-intrinsic-di-key.js';
import type { IdentityHandle } from '../kernel/handles.js';
import type { CurrentnessAuthority } from '../kernel/generation-authority.js';
import {
  mergeStaticCallableExecutionBindings,
  type StaticCallableExecutionBindings,
} from '../evaluation/function-execution.js';
import { projectTemplateCompilerHooksFromDi } from '../template/compiler-hook-world-projector.js';
import {
  TemplateCompilerHookLane,
  TemplateCompilerHookOpenReason,
  TemplateCompilerHookOpenReasonKind,
  TemplateCompilerHookSetCandidate,
} from '../template/compiler-hook-world.js';
import {
  templateCompilerHookDecoratorOwner,
  templateCompilerHookDefineTarget,
} from '../resources/compiler-hook-registry.js';

/**
 * Current app-world composition envelope.
 *
 * This is deliberately not a kernel product. It is the orchestration answer for the current composition pass: spend
 * recognized configuration registrations into DI, materialize framework-owned syntax/resource catalogs from known
 * framework registration effects, then create compiler worlds only for app roots whose container is already modeled.
 */
export class AureliaAppWorldEmission {
  constructor(
    /** Configuration products and registration admissions that feed this app-world pass. */
    readonly configuration: ConfigurationKernelEmission,
    /** Abstract DI container state produced from configuration-owned registration admissions. */
    readonly diWorld: DiWorldConstructionEmission,
    /** Container ancestry, provider, and source-locus facts projected from this exact DI world. */
    readonly containerChainFacts: DiContainerChainFacts,
    /** Framework-owned syntax catalogs admitted by recognized framework registrations. */
    readonly configuredSyntax: ConfiguredBuiltInSyntaxCatalogEmission,
    /** Framework-owned resource header catalogs admitted by recognized framework registrations. */
    readonly configuredResources: ConfiguredBuiltInResourceCatalogEmission,
    /** Framework-owned runtime renderer catalogs admitted by recognized framework registrations. */
    readonly configuredRenderers: ConfiguredBuiltInRuntimeRendererCatalogEmission,
    /** App-authored mutations of framework compiler/observer services recognized from AppTasks. */
    readonly frameworkServiceCustomizations: FrameworkServiceCustomizationProjectResult,
    /** Project-resource predicate closures retained under the current evaluation generation. */
    readonly resourceCallableBindings: StaticCallableExecutionBindings,
    /** Compiler worlds created for app roots with modeled containers. */
    readonly compilerWorlds: readonly TemplateCompilerWorldEmission[],
    readonly framework?: AppFrameworkContexts,
  ) {}

  withCompilerEvidence(framework: AppFrameworkContexts, worlds: readonly TemplateCompilerWorldEmission[]): AureliaAppWorldEmission {
    return new AureliaAppWorldEmission(
      this.configuration, this.diWorld, this.containerChainFacts, this.configuredSyntax,
      this.configuredResources, this.configuredRenderers, this.frameworkServiceCustomizations,
      this.resourceCallableBindings, worlds, framework,
    );
  }
}

/** Composes the current configuration, DI, and compiler-world materializers without adding a new semantic layer. */
export class AureliaAppWorldComposer {
  private readonly diWorldConstructor: DiWorldConstructor;
  private readonly configuredSyntaxMaterializer: ConfiguredBuiltInSyntaxCatalogMaterializer;
  private readonly configuredResourceMaterializer: ConfiguredBuiltInResourceCatalogMaterializer;
  private readonly configuredRendererMaterializer: ConfiguredBuiltInRuntimeRendererCatalogMaterializer;
  private readonly compilerWorldMaterializer: TemplateCompilerWorldMaterializer;
  private readonly resourceVisibilityComposer: AppWorldResourceVisibilityComposer;

  constructor(
    /** Hot analysis store shared by the composed materializers. */
    readonly store: KernelStore,
    /** Publication owner for app-specific catalogs and compiler worlds. */
    readonly publication: ComputationRun,
    /** Stable framework catalogs borrowed by this app composition. */
    readonly support: FrameworkSupportCatalogs,
    private readonly framework?: AppFrameworkContexts,
  ) {
    this.diWorldConstructor = new DiWorldConstructor(store, publication, framework?.project);
    this.configuredSyntaxMaterializer = new ConfiguredBuiltInSyntaxCatalogMaterializer(store, publication, support);
    this.configuredResourceMaterializer = new ConfiguredBuiltInResourceCatalogMaterializer(store, publication, support);
    this.configuredRendererMaterializer = new ConfiguredBuiltInRuntimeRendererCatalogMaterializer(store, publication, support);
    this.compilerWorldMaterializer = new TemplateCompilerWorldMaterializer(
      publication,
    );
    this.resourceVisibilityComposer = new AppWorldResourceVisibilityComposer();
  }

  construct(
    configuration: ConfigurationRecognitionProjectResult,
    resources: ResourceDefinitionIndex,
    resourceCallableBindings: StaticCallableExecutionBindings,
    evaluationAuthority: CurrentnessAuthority,
    typeSystem: TypeSystemProject,
    project: ProjectBootFrame,
  ): AureliaAppWorldEmission {
    const kernelConfiguration = configuration.readConfiguration();
    // Earlier virtualization registrations provide the controller, but use
    // the ordinary "for" command and iterator renderer (a property binding).
    const virtualIterator = frameworkRuleEnabled(this.framework?.project.rules, 'virtual-repeat-observation', true);
    const configuredSyntax = this.configuredSyntaxMaterializer.materialize(kernelConfiguration, project.projectKey, virtualIterator);
    const configuredResources = this.configuredResourceMaterializer.materialize(
      kernelConfiguration, typeSystem, isFullPreview(this.framework?.project.profile) ? 'path' : 'route',
    );
    const configuredRenderers = this.configuredRendererMaterializer.materialize(kernelConfiguration, virtualIterator);
    const diWorld = this.constructDiWorld(
      kernelConfiguration,
      configuredResources,
      resources,
      project,
      typeSystem,
      configuration.evaluation,
    );
    const containerChainFacts = readDiContainerChainFacts(this.publication, diWorld);
    const containersByProduct = new Map(kernelConfiguration.containers.map((container) => [
      container.productHandle,
      container,
    ]));
    const appRootContainers = kernelConfiguration.appRoots.flatMap((appRoot) => {
      const container = containerForAppRoot(appRoot, containersByProduct);
      return container == null ? [] : [container];
    });
    const frameworkServiceCustomizations = new FrameworkServiceCustomizationRecognitionPass(
      this.store,
      this.publication,
    ).recognize(configuration, diWorld, appRootContainers, typeSystem, container => {
      const owner = kernelConfiguration.appRoots.find(root => root.container.productHandle === container.productHandle);
      if (hasListenerOverride(this.store.handles, container, FrameworkIntrinsicDiKey.IKeyMapping)) {
        return new RuntimeKeyMappingConfiguration([], [], false, false);
      }
      return RuntimeKeyMappingConfiguration.forRules(owner == null ? undefined : this.framework?.roots.get(owner));
    });
    const currentResourceCallableBindings = mergeStaticCallableExecutionBindings(
      [resourceCallableBindings],
      () => evaluationAuthority.requireCurrent(),
    );
    const compilerWorlds = this.constructCompilerWorlds(
      kernelConfiguration,
      diWorld,
      containerChainFacts,
      configuredSyntax,
      configuredResources,
      configuredRenderers,
      frameworkServiceCustomizations,
      // Each compiler world binds its merged set to this same authority. Merge
      // the original candidate slots, not the guarded copy for later callers:
      // copying that copy would pull the entire evaluator afresh per app root.
      resourceCallableBindings,
      evaluationAuthority,
      resources,
      typeSystem,
    );

    return new AureliaAppWorldEmission(
      kernelConfiguration,
      diWorld,
      containerChainFacts,
      configuredSyntax,
      configuredResources,
      configuredRenderers,
      frameworkServiceCustomizations,
      currentResourceCallableBindings,
      compilerWorlds,
      this.framework,
    );
  }

  private constructDiWorld(
    kernelConfiguration: ConfigurationKernelEmission,
    configuredResources: ConfiguredBuiltInResourceCatalogEmission,
    resources: ResourceDefinitionIndex,
    project: ProjectBootFrame,
    typeSystem: TypeSystemProject,
    evaluation: StaticProjectEvaluationResult,
  ): DiWorldConstructionEmission {
    const diWorld = this.diWorldConstructor.construct(
      kernelConfiguration,
      configuredResources,
      evaluation,
      typeSystem,
      resources,
      project.projectKey,
    );
    const activation = diWorld.providerActivation;
    const sourceIssues = [
      new DiResolveCallIssueMaterializer(this.store, this.publication).materialize(project, typeSystem),
      new DiInjectDecoratorIssueMaterializer(this.store, this.publication).materialize(project, typeSystem),
      new DiContainerApiIssueMaterializer(this.store, this.publication).materialize(
        project,
        typeSystem,
        activation,
        this.framework,
      ),
      new DiDependencyCycleIssueMaterializer(this.store, this.publication).materialize(
        project,
        typeSystem,
        activation,
      ),
    ];
    return appendDiSourceIssues(diWorld, sourceIssues);
  }

  private constructCompilerWorlds(
    configuration: ConfigurationKernelEmission,
    diWorld: DiWorldConstructionEmission,
    containerChainFacts: DiContainerChainFacts,
    configuredSyntax: ConfiguredBuiltInSyntaxCatalogEmission,
    configuredResources: ConfiguredBuiltInResourceCatalogEmission,
    configuredRenderers: ConfiguredBuiltInRuntimeRendererCatalogEmission,
    frameworkServiceCustomizations: FrameworkServiceCustomizationProjectResult,
    resourceCallableBindings: StaticCallableExecutionBindings,
    evaluationAuthority: CurrentnessAuthority,
    resourceDefinitions: ResourceDefinitionIndex | null,
    typeSystem: TypeSystemProject,
  ): readonly TemplateCompilerWorldEmission[] {
    return new AppRootCompilerWorldFrame(
      this.publication,
      this.support.compilerTarget,
      this.framework,
      this.compilerWorldMaterializer,
      this.resourceVisibilityComposer,
      configuration,
      diWorld,
      containerChainFacts,
      configuredSyntax,
      configuredResources,
      configuredRenderers,
      frameworkServiceCustomizations,
      resourceCallableBindings,
      evaluationAuthority,
      resourceDefinitions,
      typeSystem,
    ).construct();
  }
}

function appendDiSourceIssues(
  diWorld: DiWorldConstructionEmission,
  sourceIssues: readonly DiSourceIssueMaterialization[],
): DiWorldConstructionEmission {
  const issues = sourceIssues.flatMap((materialization) => materialization.issues);
  const records = sourceIssues.flatMap((materialization) => materialization.records);
  if (issues.length === 0) {
    return diWorld;
  }
  return new DiWorldConstructionEmission(
    diWorld.containers,
    diWorld.registrationOperations,
    diWorld.resolvers,
    diWorld.registries,
    diWorld.parameterizedRegistries,
    diWorld.resolverSlots,
    diWorld.factorySlots,
    diWorld.selfResolverSlots,
    diWorld.resourceSlots,
    diWorld.resourceSlotExclusions,
    diWorld.registeredAppTasks,
    diWorld.openSeams,
    diWorld.registrationOpenSeamScopes,
    [...diWorld.issues, ...issues],
    diWorld.resourceIssues,
    [...diWorld.records, ...records],
    diWorld.providerActivation,
  );
}

type DiSourceIssueMaterialization =
  | DiResolveCallIssueMaterialization
  | DiInjectDecoratorIssueMaterialization
  | DiContainerApiIssueMaterialization
  | DiDependencyCycleIssueMaterialization;

class AppRootCompilerWorldFrame {
  private readonly containersByProduct: ReadonlyMap<Container['productHandle'], Container>;
  private readonly registeredSyntaxResourceMaterializer: RegisteredSyntaxResourceMaterializer;
  private readonly templateCompilerKeyIdentityHandle: IdentityHandle;
  private readonly templateCompilerHooksKeyIdentityHandle: IdentityHandle;

  constructor(
    publication: ComputationRun,
    private readonly compilerTarget: FrameworkSupportCatalogs['compilerTarget'],
    private readonly framework: AppFrameworkContexts | undefined,
    private readonly compilerWorldMaterializer: TemplateCompilerWorldMaterializer,
    private readonly resourceVisibilityComposer: AppWorldResourceVisibilityComposer,
    private readonly configuration: ConfigurationKernelEmission,
    private readonly diWorld: DiWorldConstructionEmission,
    private readonly containerChainFacts: DiContainerChainFacts,
    private readonly configuredSyntax: ConfiguredBuiltInSyntaxCatalogEmission,
    private readonly configuredResources: ConfiguredBuiltInResourceCatalogEmission,
    private readonly configuredRenderers: ConfiguredBuiltInRuntimeRendererCatalogEmission,
    private readonly frameworkServiceCustomizations: FrameworkServiceCustomizationProjectResult,
    private readonly resourceCallableBindings: StaticCallableExecutionBindings,
    private readonly evaluationAuthority: CurrentnessAuthority,
    private readonly resourceDefinitions: ResourceDefinitionIndex | null,
    private readonly typeSystem: TypeSystemProject,
  ) {
    this.containersByProduct = new Map(configuration.containers.map((container) => [container.productHandle, container]));
    this.registeredSyntaxResourceMaterializer = new RegisteredSyntaxResourceMaterializer(publication);
    this.templateCompilerKeyIdentityHandle = publication.handles.identity(
      frameworkIntrinsicDiKeyLocal(FrameworkIntrinsicDiKey.ITemplateCompiler),
    );
    this.templateCompilerHooksKeyIdentityHandle = publication.handles.identity(
      frameworkIntrinsicDiKeyLocal(FrameworkIntrinsicDiKey.ITemplateCompilerHooks),
    );
  }

  construct(): readonly TemplateCompilerWorldEmission[] {
    return this.configuration.appRoots.flatMap((appRoot) => {
      const compilerWorld = this.constructForAppRoot(appRoot);
      return compilerWorld == null ? [] : [compilerWorld];
    });
  }

  private constructForAppRoot(appRoot: AppRoot): TemplateCompilerWorldEmission | null {
    const container = containerForAppRoot(appRoot, this.containersByProduct);
    if (container == null) {
      return null;
    }
    const operations = registrationOperationsVisibleToContainer(
      container,
      this.diWorld,
      this.containerChainFacts,
    );
    if (!this.containerChainFacts.providerIsOnConsultingChain(
      this.templateCompilerKeyIdentityHandle,
      container.identityHandle,
    )) {
      return null;
    }
    const syntax = configuredSyntaxForOperations(operations, this.configuredSyntax);
    // Rendering resolves IRenderer from the DI root, not from the template compiler's consulting container.
    const renderingOperations = registrationOperationsVisibleToContainer(
      container.root,
      this.diWorld,
      this.containerChainFacts,
    );
    const runtimeRenderers = runtimeRenderersForOperations(renderingOperations, this.configuredRenderers);
    const resourceResolution = this.resourceVisibilityComposer.construct(
      container,
      this.diWorld,
      this.configuredResources,
      this.resourceDefinitions,
      appRoot,
    );
    const registeredSyntax = this.registeredSyntaxResourceMaterializer.materialize({
      localKey: `app-root:${appRoot.productHandle}`,
      admissions: resourceRegistrationAdmissionsForOperations(operations),
      visibleResources: resourceResolution.resources,
      resourceDefinitions: this.resourceDefinitions,
    });
    const frameworkServiceCustomization = this.frameworkServiceCustomizations.forContainer(container);
    const hookWorldLocalKey = `app-root:${appRoot.productHandle}`;
    const compilerHookProjection = projectTemplateCompilerHooksFromDi(activateDirectKeyAllResources(
      this.diWorld,
      this.configuration.openSeamScopes,
      container,
      new ContainerLookupKey(
        this.templateCompilerHooksKeyIdentityHandle,
        ContainerLookupKeyKind.Interface,
        FrameworkIntrinsicDiKey.ITemplateCompilerHooks,
      ),
    ), hookWorldLocalKey);
    const projectedCompilerHooks = compilerHookProjection.candidate;
    const registryHookReasons = this.rootCompilerHookRegistryOpenReasons(container, operations);
    const compilerHooks = registryHookReasons.length === 0
      ? projectedCompilerHooks
      : TemplateCompilerHookSetCandidate.open(
          projectedCompilerHooks.entries,
          [...projectedCompilerHooks.openReasons, ...registryHookReasons],
        );
    const evaluationAuthority = this.evaluationAuthority;
    const callableBindings = mergeStaticCallableExecutionBindings(
      [
        this.resourceCallableBindings,
        frameworkServiceCustomization.callableBindings,
        compilerHookProjection.callableBindings,
      ],
      () => evaluationAuthority.requireCurrent(),
    );
    const rules = this.framework?.roots.get(appRoot);
    const request = new TemplateCompilerWorldConstructionRequest(
      hookWorldLocalKey,
      TemplateCompilerWorldKind.AppRoot,
      container,
      appRoot.toReference(),
      resourceResolution.resources,
      [...syntax.attributePatterns, ...registeredSyntax.attributePatterns],
      [...syntax.bindingCommands, ...registeredSyntax.bindingCommands],
      runtimeRenderers,
      TemplateResourceVisibilityKind.Configured,
      appRoot.sourceAddressHandle,
      callableBindings,
      frameworkServiceCustomization.attributeMapper,
      frameworkServiceCustomization.observerLocator,
      frameworkServiceCustomization.runtimeKeyMapping,
      resourceResolution.exclusions,
      null,
      resourceResolution.lookups,
      resourceResolution.blockedLookups,
      compilerHooks,
      undefined,
      compilerTargetForRules(rules, this.compilerTarget),
      rules,
    );
    return this.compilerWorldMaterializer.construct(request);
  }

  private rootCompilerHookRegistryOpenReasons(
    requestor: Container,
    operations: readonly ContainerRegistrationOperation[],
  ): readonly TemplateCompilerHookOpenReason[] {
    const reasons: TemplateCompilerHookOpenReason[] = [];
    for (const operation of operations) {
      if (
        operation.container.identityHandle !== requestor.identityHandle
        && operation.container.identityHandle !== requestor.root.identityHandle
      ) continue;
      const admission = operation.admission;
      const registeredValue = 'registeredValue' in admission
        ? admission.registeredValue
        : 'registryValue' in admission
          ? admission.registryValue
          : null;
      const classValue = this.diWorld.providerActivation.classValueForReference(registeredValue);
      const decoratedHook = classValue != null
        && templateCompilerHookDecoratorOwner(classValue, this.typeSystem) != null;
      const executesRegistryCarrier = admission instanceof RegistryRegistrationAdmission
        || admission instanceof ParameterizedRegistryAdmission
        || (
          admission instanceof OpenRegistrationAdmission
          && (
            admission.strategy === RegistrationStrategy.Unknown
            || admission.strategy === RegistrationStrategy.Registry
            || admission.strategy === RegistrationStrategy.RecursiveCarrier
          )
        )
        || (
          admission instanceof ResolverRegistrationAdmission
          && (
            admission.targetKey?.identityHandle != null
            && admission.targetKey.identityHandle === admission.registeredValue?.identityHandle
            || admission.admissionKind === RegistrationAdmissionKind.AureliaRegisterArgument
              && decoratedHook
          )
        );
      if (!executesRegistryCarrier) continue;
      if (
        operation.registrationValue instanceof RegistryValue
        && operation.registrationValue.registryValue?.registryBody?.bodyKind === RegistryBodyKind.TemplateCompilerHooks
        && operation.registrationValue.registryValue.registryBody.state === RegistryBodyInterpretationState.Interpreted
      ) {
        continue;
      }
      const sourceAddressHandle = registeredValue?.addressHandle ?? operation.sourceAddressHandle;
      const sourceExpression = sourceAddressHandle == null
        ? null
        : this.diWorld.providerActivation.sourceExpressionForAddress(sourceAddressHandle);
      const defineHook = sourceExpression == null
        ? null
        : templateCompilerHookDefineTarget(sourceExpression, this.typeSystem);
      if (!decoratedHook && defineHook == null) continue;
      reasons.push(new TemplateCompilerHookOpenReason(
        TemplateCompilerHookOpenReasonKind.CompilerWorld,
        operation.container.identityHandle === requestor.root.identityHandle
          ? TemplateCompilerHookLane.Root
          : TemplateCompilerHookLane.Leaf,
        decoratedHook
          ? 'A root @templateCompilerHooks registry is known, but its registry body has not been spent into the hook provider list.'
          : 'A root TemplateCompilerHooks.define(...) registry is known, but its registry body has not been spent into the hook provider list.',
        sourceAddressHandle,
      ));
    }
    return reasons;
  }
}

function runtimeRenderersForOperations(
  operations: readonly ContainerRegistrationOperation[],
  configuredRenderers: ConfiguredBuiltInRuntimeRendererCatalogEmission,
): readonly BuiltInRuntimeRendererEmission[] {
  const catalogProductHandles = catalogProductHandlesForOperations(operations, configuredRenderers.selections);
  return configuredRenderers.catalogEmission.renderers.filter((renderer) =>
    catalogProductHandles.has(renderer.catalogProductHandle)
  );
}

function containerForAppRoot(
  appRoot: AppRoot,
  containersByProduct: ReadonlyMap<Container['productHandle'], Container>,
): Container | null {
  return appRoot.container.productHandle == null
    ? null
    : containersByProduct.get(appRoot.container.productHandle) ?? null;
}

export function configuredSyntaxForOperations(
  operations: readonly ContainerRegistrationOperation[],
  configuredSyntax: ConfiguredBuiltInSyntaxCatalogEmission,
): {
  readonly attributePatterns: readonly BuiltInAttributePatternEmission[];
  readonly bindingCommands: readonly BuiltInBindingCommandEmission[];
} {
  const catalogProductHandles = catalogProductHandlesForOperations(operations, configuredSyntax.selections);
  return {
    attributePatterns: configuredSyntax.catalogEmission.attributePatterns.filter((pattern) =>
      catalogProductHandles.has(pattern.catalogProductHandle)
    ),
    bindingCommands: configuredSyntax.catalogEmission.bindingCommands.filter((command) =>
      catalogProductHandles.has(command.catalogProductHandle)
    ),
  };
}

export function resourceRegistrationAdmissionsForOperations(
  operations: readonly ContainerRegistrationOperation[],
): readonly ResourceRegistrationAdmission[] {
  const byProduct = new Map<ProductHandle, ResourceRegistrationAdmission>();
  for (const operation of operations) {
    const admission = operation.admission;
    if (admission instanceof ResourceRegistrationAdmission) {
      byProduct.set(admission.productHandle, admission);
    }
  }
  return [...byProduct.values()];
}
