import { KernelPublicationPlan, KernelStoreBatch, publishProductDetail } from '../kernel/publication.js';
import { SemanticRuntimeProjectInputRead, SemanticRuntimeProjectInputReadKind } from '../kernel/project-input.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import { renewTemplateDefinitions } from '../resources/template-renewal.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { BindingSession } from '../observation/binding-source-evaluation-frame.js';
import { LetBindingInstruction } from '../template/instruction-ir.js';
import { completeSpelling, frameworkInputKey, resourceMetadataForSource, selectAppFramework, withRouterRegistrations, type AppFrameworkContexts } from '../framework/app-framework.js';
import type { SemanticRuntimeInputReadScope } from '../kernel/project-input.js';
import { FrameworkPackageGraph, sameFrameworkImporters } from '../framework/installed-packages.js';
import { conventionRules } from '../framework/release-rules.js';
import type { SemanticFrameworkProfile, SemanticFrameworkSelection } from '../framework/versions.js';
import { collectI18nObservations } from '../i18n/translation-observations.js';
import { collectKeyMappingObservations } from '../template/key-mapping-observations.js';
import { collectParserObservations } from '../template/parser-observations.js';
import { collectEventModifierObservations } from '../template/event-modifier-observations.js';
import { collectNativeTextObservations } from '../template/native-text-observations.js';
import { collectLocalBindableObservations } from '../template/local-bindable-observations.js';
import { collectCompilerApiSites } from '../observation/compiler-api-sites.js';
import { collectDeclarationConsumerSites } from '../observation/declaration-consumer-sites.js';
import { collectLetObservations } from '../template/let-observations.js';
import { collectReactivityObservations } from '../observation/framework-reactivity.js';
import { collectHydrationSites, collectLifecycleSites, collectPortalCallbackTypeSites } from '../observation/lifecycle-sites.js';
import { collectKeyedMethodSites } from '../observation/keyed-method-sites.js';
import { collectCollectionSites } from '../observation/collection-count-sites.js';
import { observeCompositionRules } from '../observation/rc-compose.js';
import { collectElementDefineTypeSites } from '../observation/rc-compose-types.js';
import { collectDecoratorTypeSites } from '../observation/rc-decorator-types.js';
import { collectRcObservationSites, collectRcShowSites } from '../observation/rc-observation-sites.js';
import { collectPreprocessHostSites } from '../resources/resource-convention-host.js';
import { configuresHybridValidation, collectPluginSites, collectValidationTriggerSites, collectVirtualRepeatSites } from '../observation/rc-plugins.js';
import { collectDiObservations } from '../di/framework-observations.js';
import { collectScopedResolverObservations } from '../di/scoped-resolver-observations.js';
import { collectObservableSites } from '../observation/freeze-observable.js';
import { collectLinkedElseObservations } from '../template/linked-else-observations.js';
import { collectOptionalAncestorObservations } from '../template/optional-ancestor-observations.js';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import { readPropertyName } from '../evaluation/ts-syntax.js';
import { readCheckerTypeShape } from '../type-system/checker-type-shape-access.js';
import type { FullResourceDefinition } from '../resources/resource-definition.js';
import type {
  SemanticRuntimeSupport,
} from '../framework/framework-support-authority.js';

import type { ProjectBootFrame } from '../boot/frames.js';
import type {
  StaticProjectEvaluationAccess,
  StaticProjectEvaluationAcquisitionProfile,
  StaticProjectEvaluationGeneration,
  StaticProjectEvaluationResult,
} from '../evaluation/project-evaluation.js';
import {
  ModuleLoaderIssueMaterializer,
} from '../evaluation/module-loader-issues.js';
import {
  FrameworkApiIssueMaterializer,
} from '../evaluation/framework-api-issues.js';
import {
  mergeEvaluationIssueProjectResults,
  type EvaluationIssueProjectResult,
} from '../evaluation/evaluation-source-issues.js';
import type { GenerationAuthority } from '../kernel/generation-authority.js';
import type {
  ComputationLocus,
  ComputationRead,
  ComputationRun,
} from '../kernel/computation-lifecycle.js';
import type { KernelStore, KernelTelemetryReadView } from '../kernel/store.js';
import {
  ResourceDefinitionIndex,
} from '../resources/resource-definition-index.js';
import type {
  ConventionRuleSelector,
  NormalizedResourceConventionTransformAdmission,
  ResourceConventionToolingEvaluationContext,
} from '../resources/resource-convention-transform-admission.js';
import {
  ResourceDefinitionApiIssueMaterializer,
} from '../resources/resource-definition-api-issues.js';
import {
  ScopeApiIssueMaterializer,
} from './scope-api-issues.js';
import {
  ResourceRecognitionProjectPass,
  type ResourceRecognitionProjectResult,
} from '../resources/resource-recognition-project-pass.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { CheckerTypeProjector } from '../type-system/checker-projector.js';
import { CheckerExpressionTypeWorld } from '../type-system/expression-type-world.js';
import type { DiContainerChainFacts } from '../di/container-chain.js';
import type { Container } from '../di/container.js';
import type { DiWorldConstructionEmission } from '../di/world-construction.js';
import { DiClassDependencyProjectView } from '../di/class-dependency-plan.js';
import type { ConfigurationKernelEmission } from './configuration-kernel-emitter.js';
import type {
  TypeSystemProjectAcquisitionProfile,
  TypeSystemProjectGeneration,
} from '../type-system/project-computation.js';
import {
  AureliaAppWorldComposer,
  type AureliaAppWorldEmission,
} from './app-world-composer.js';
import {
  DEFAULT_SEMANTIC_APP_ANALYSIS_DEPTH,
  DEFAULT_SEMANTIC_TEMPLATE_ANALYSIS_BREADTH,
  normalizeSemanticAppAnalysisDepth,
  normalizeSemanticTemplateAnalysisBreadth,
  type SemanticAppAnalysisDepth,
  type SemanticApplicationEntrypointPolicy,
  SemanticTemplateAnalysisBreadth,
} from './app-analysis.js';
import type { NormalizedSemanticAppNominatedEntry } from './nominated-app-entry.js';
import {
  DEFAULT_SEMANTIC_RUNTIME_INQUIRY_PROFILE,
  type SemanticRuntimeInquiryProfile,
} from '../telemetry/inquiry-profile.js';
import {
  normalizeSemanticRuntimeTelemetryOptions,
  type NormalizedSemanticRuntimeTelemetryOptions,
  type SemanticRuntimeTelemetryOptions,
} from '../telemetry/options.js';
import {
  measureSemanticRuntimePhase,
  observeSemanticRuntimePhase,
  type SemanticRuntimePhaseKernelProfile,
  type SemanticRuntimePhaseMemoryProfile,
} from '../telemetry/phase.js';
import {
  TemplateCompilationProjectPass,
  TemplateCompilerEvidenceView,
  mountedCompilerCatalog,
  templateCompilerReadRebaserForFrontDoor,
  type TemplateCompilationFrontDoorEmission,
  type TemplateCompilationProjectPlan,
  type TemplateCompilationProjectEmission,
  type TemplateCompilationProjectOptions,
  type TemplateResourceCompilationEmission,
} from '../template/template-compilation-project-pass.js';
import { RuntimeBindingSourceValueEvaluator } from '../observation/binding-source-value-evaluator.js';
import {
  DiProviderActivationView,
} from '../di/provider-activation.js';
import { runtimeBoundControllerValueTableForTemplateResources } from '../observation/runtime-bound-controller-value.js';
import {
  ConfigurationRecognitionProjectPass,
  type ConfigurationRecognitionProjectResult,
} from './configuration-recognition-project-pass.js';
import {
  ConfigurationOptionShapeIssueMaterializer,
} from './configuration-option-shape-issues.js';
import {
  RouteConfigRecognitionProjectPass,
  type RouteConfigRecognitionProjectResult,
} from '../router/route-config-recognition.js';
import {
  RouteConfigConvergenceProjectPass,
  type RouteConfigConvergenceProjectResult,
} from '../router/route-config-convergence.js';
import {
  RouterOptionsMaterializationProjectPass,
  type RouterOptionsMaterializationProjectResult,
} from '../router/router-options-materialization.js';
import {
  RouteConfigContextMaterializationProjectPass,
  type RouteConfigContextMaterializationProjectResult,
} from '../router/route-context-materialization.js';
import {
  RouteRecognizerMaterializationProjectPass,
  type RouteRecognizerMaterializationProjectResult,
} from '../router/route-recognizer-materialization.js';
import {
  RouteContextParameterReadMaterializer,
  type RouteContextParameterReadProjectResult,
} from '../router/route-context-parameter-read-materialization.js';
import {
  RouteRuntimeTopologyProjectPass,
  type RouteRuntimeTopologyProjectResult,
} from '../router/route-runtime-topology.js';
import {
  RouteInstructionMaterializationProjectPass,
  type RouteInstructionMaterializationProjectResult,
} from '../router/route-instruction-materialization.js';
import {
  RouteRecognitionMaterializationProjectPass,
  type RouteRecognitionMaterializationProjectResult,
} from '../router/route-recognition-materialization.js';
import {
  RouteTreeMaterializationProjectPass,
  type RouteTreeMaterializationProjectResult,
} from '../router/route-tree-materialization.js';
import {
  RouteComponentAgentMaterializationProjectPass,
  type RouteComponentAgentMaterializationProjectResult,
} from '../router/route-component-agent-materialization.js';
import {
  I18nTranslationCatalogMaterializationProjectPass,
  type I18nTranslationCatalogProjectResult,
} from '../i18n/translation-catalog-materialization.js';
import {
  StateProjectResult,
  StateStoreConfigurationMaterializationProjectPass,
} from '../state/state-store-materialization.js';
import {
  StateGetterBindingMaterializationProjectPass,
} from '../state/state-getter-binding-materialization.js';
import {
  FromStateDecoratorIssueMaterializer,
} from '../state/from-state-decorator-issues.js';
import {
  mergeStateSourceIssueProjectResults,
  type StateSourceIssueProjectResult,
} from '../state/state-source-issues.js';
import {
  WithStoreAfterRegistrationIssueMaterializer,
} from '../state/with-store-registration-order-issues.js';
import {
  StateStoreLookupIssueMaterializer,
} from '../state/store-lookup-issues.js';
import {
  ValidationSourceIssueMaterializer,
} from '../validation/validation-source-issue-materializer.js';
import type {
  ValidationSourceIssueProjectResult,
} from '../validation/validation-source-issues.js';
import {
  FetchClientSourceIssueMaterializer,
} from '../fetch-client/fetch-client-source-issue-materializer.js';
import type {
  FetchClientSourceIssueProjectResult,
} from '../fetch-client/fetch-client-source-issues.js';
import {
  DialogSourceIssueMaterializer,
} from '../dialog/dialog-source-issue-materializer.js';
import type {
  DialogSourceIssueProjectResult,
} from '../dialog/dialog-source-issues.js';
import {
  AstTrackDecoratorIssueMaterializer,
} from '../observation/ast-track-decorator-issues.js';
import {
  ComputedDecoratorIssueMaterializer,
} from '../observation/computed-decorator-issues.js';
import {
  ComputedObservationMaterializer,
} from '../observation/computed-observation-materializer.js';
import type {
  ComputedObservationProjectResult,
} from '../observation/computed-observation.js';
import {
  ComputedObserverSourceMaterializer,
} from '../observation/computed-observer-source-materializer.js';
import { observationImportVeto } from '../observation/trackable-method-dependency-recognition.js';
import {
  type ComputedObserverSourceProjectResult,
  type ComputedObserverLookup,
} from '../observation/computed-observer-source.js';
import {
  ProxyObservableEscapeMaterializer,
} from '../observation/proxy-observable-escape-materializer.js';
import type {
  ProxyObservableEscapeProjectResult,
} from '../observation/proxy-observable-escape.js';
import {
  RuntimeEffectMaterializer,
} from '../observation/runtime-effect-materializer.js';
import type {
  RuntimeEffectProjectResult,
} from '../observation/runtime-effect.js';
import {
  ObservableDecoratorIssueMaterializer,
} from '../observation/observable-decorator-issues.js';
import {
  NonTrackableTemplateMethodCallIssueMaterializer,
} from '../observation/non-trackable-template-method-call-issues.js';
import {
  mergeObservationSourceIssueProjectResults,
  type ObservationSourceIssueProjectResult,
} from '../observation/observation-source-issues.js';
import {
  FrameworkCapabilityDemandMaterializer,
} from '../framework/capability-demand-materializer.js';
import {
  FrameworkServiceRootMaterializer,
  type FrameworkServiceRootMaterializationResult,
} from '../framework/service-root-materializer.js';
import {
  FrameworkServiceRootEnrichmentMaterializer,
  type FrameworkServiceRootEnrichmentProjectResult,
} from '../framework/service-root-enrichment-materializer.js';
import type {
  FrameworkCapabilityDemandProjectResult,
} from '../framework/capability-demand.js';
import {
  AureliaSourceApiRootFacts,
} from '../framework/source-api-root-recognition.js';
import {
  readAppTaskCallbackRoots,
} from './app-task-source-api-roots.js';

export type AureliaAppWorldProjectPhaseName =
  | 'module-loader-issues'
  | 'framework-api-issues'
  | 'observation-source-issues'
  | 'binding-observation-issues'
  | 'computed-observation-definitions'
  | 'computed-observer-sources'
  | 'runtime-effects'
  | 'proxy-observable-escapes'
  | 'resource-recognition'
  | 'resource-index'
  | 'resource-definition-api-issues'
  | 'scope-api-issues'
  | 'route-config-recognition'
  | 'route-config-convergence'
  | 'configuration-recognition'
  | 'configuration-option-shape-issues'
  | 'router-options-materialization'
  | 'route-context-materialization'
  | 'route-recognizer-materialization'
  | 'route-context-parameter-reads'
  | 'i18n-translation-catalog'
  | 'state-store-materialization'
  | 'state-getter-binding-materialization'
  | 'state-source-issues'
  | 'source-api-root-recognition'
  | 'framework-service-roots'
  | 'framework-service-root-enrichment'
  | 'validation-source-issues'
  | 'fetch-client-source-issues'
  | 'dialog-source-issues'
  | 'state-store-lookup-issues'
  | 'app-world-composition'
  | 'template-compilation'
  | 'framework-capability-demands'
  | 'route-runtime-topology'
  | 'route-instruction-materialization'
  | 'route-recognition-materialization'
  | 'route-tree-materialization'
  | 'route-component-agent-materialization';

export interface AureliaAppWorldProjectPhaseTiming {
  readonly name: AureliaAppWorldProjectPhaseName;
  readonly milliseconds: number;
  readonly memory?: SemanticRuntimePhaseMemoryProfile;
  readonly kernel?: SemanticRuntimePhaseKernelProfile;
}

export interface AureliaAppWorldProjectProfile {
  readonly inquiryProfile: SemanticRuntimeInquiryProfile;
  readonly totalMilliseconds: number;
  readonly phases: readonly AureliaAppWorldProjectPhaseTiming[];
  readonly evaluationAcquisitions: readonly StaticProjectEvaluationAcquisitionProfile[];
  readonly typeSystemAcquisition: TypeSystemProjectAcquisitionProfile;
}

export interface AureliaAppWorldProjectOptions {
  /** Internal document product; never infer this from a request's filename. */
  readonly documentProjection?: boolean;
  /** Exact, canonically selected document demand; never a source hint or a substitute for project admission. */
  readonly runtimeTemplateFiles?: readonly string[];
  /** Non-authoritative, active-only template pulls from the last diagnostic wave. */
  readonly previousTemplateDiagnostics?: readonly string[];
  /** Private comparison runtime only; ordinary editing uses the exact project configuration. */
  readonly frameworkProfile?: SemanticFrameworkProfile;
  readonly analysisDepth?: SemanticAppAnalysisDepth | `${SemanticAppAnalysisDepth}`;
  readonly applicationEntrypointPolicy?:
    | SemanticApplicationEntrypointPolicy
    | `${SemanticApplicationEntrypointPolicy}`;
  readonly templateAnalysisBreadth?: SemanticTemplateAnalysisBreadth | `${SemanticTemplateAnalysisBreadth}`;
  readonly includeAuthoringTemplates?: boolean;
  readonly includeCompilerOccurrencePrecedents?: boolean;
  readonly authoringTemplateSourceFiles?: readonly string[];
  readonly authoringTemplateLimit?: number | null;
  readonly telemetry?: SemanticRuntimeTelemetryOptions | null;
  /** Explicit synchronous app entry already normalized to the selected project's source identity. */
  readonly nominatedEntry?: NormalizedSemanticAppNominatedEntry | null;
  /** Invocation-scoped convention-transform reach declared by active build providers. */
  readonly conventionTransformAdmissions?: readonly NormalizedResourceConventionTransformAdmission[];
}

/** Explicit project-analysis phases that own the work surrounding authored template families. */
export const enum AureliaAppAnalysisPhase {
  /** Project evaluation, TypeScript, resources, configuration, DI, and compiler-world planning. */
  PreTemplate = 'pre-template',
  Resource = 'declarations',
  SourceObservation = 'source-observation',
  /** Request-specific standalone compiler world, never part of the app-only carry. */
  AuthoringCompiler = 'authoring-compiler',
  /** Shared runtime/checker analysis over the complete recursive template-family front doors. */
  TemplateRuntime = 'template-runtime',
  /** Observation, state, capability, and router fan-in over the complete template runtime result. */
  PostTemplate = 'post-template',
}

/** Stable child locus for one project-analysis phase inside the still-atomic app transaction. */
export class AureliaAppAnalysisPhaseLocus implements ComputationLocus {
  readonly kind = 'aurelia-app-analysis-phase';
  readonly reconciliationKey: string;
  readonly summary: string;

  constructor(
    readonly projectKey: string,
    readonly phase: AureliaAppAnalysisPhase,
  ) {
    this.reconciliationKey = JSON.stringify([projectKey, phase]);
    this.summary = `${phase} app-analysis phase for ${projectKey}.`;
  }
}

interface PackageCapture {
  readonly graph: FrameworkPackageGraph;
  readonly inputs: readonly SemanticRuntimeProjectInputRead[];
  readonly factories: readonly ts.Node[];
  readonly webpack: ts.SourceFile | undefined;
  readonly deferSpelling: boolean;
}

/** Immutable pre-template values retained for family compilation, runtime analysis, fan-in, and later child carry. */
export class AureliaAppWorldPreTemplateEmission {
  constructor(
    readonly analysisDepth: SemanticAppAnalysisDepth,
    readonly templateAnalysisBreadth: SemanticTemplateAnalysisBreadth,
    readonly nominatedEntry: NormalizedSemanticAppNominatedEntry | null,
    readonly conventionTransformAdmissions: readonly NormalizedResourceConventionTransformAdmission[],
    readonly project: ProjectBootFrame,
    readonly evaluationGeneration: StaticProjectEvaluationGeneration<null>,
    readonly conventionToolingEvaluationGeneration: StaticProjectEvaluationGeneration<ResourceConventionToolingEvaluationContext>,
    readonly typeSystemGeneration: TypeSystemProjectGeneration,
    readonly evaluation: StaticProjectEvaluationResult,
    readonly typeSystem: TypeSystemProject,
    readonly evaluationIssues: EvaluationIssueProjectResult,
    readonly sourceObservation: ObservationSourceIssueProjectResult,
    readonly computedObservation: ComputedObservationProjectResult,
    readonly computedObserverSources: ComputedObserverSourceProjectResult | null,
    readonly runtimeEffects: RuntimeEffectProjectResult,
    readonly proxyObservableEscapes: ProxyObservableEscapeProjectResult,
    readonly resources: ResourceRecognitionProjectResult,
    readonly resourceIndex: ResourceDefinitionIndex,
    readonly routeConfigContributions: RouteConfigRecognitionProjectResult,
    readonly routes: RouteConfigConvergenceProjectResult,
    readonly routerOptions: RouterOptionsMaterializationProjectResult,
    readonly routeContexts: RouteConfigContextMaterializationProjectResult,
    readonly routeRecognizer: RouteRecognizerMaterializationProjectResult,
    readonly routeContextParameterReads: RouteContextParameterReadProjectResult,
    readonly configuration: ConfigurationRecognitionProjectResult,
    readonly i18n: I18nTranslationCatalogProjectResult,
    readonly stateBase: StateProjectResult,
    readonly validation: ValidationSourceIssueProjectResult,
    readonly fetchClient: FetchClientSourceIssueProjectResult,
    readonly dialog: DialogSourceIssueProjectResult,
    readonly appWorld: AureliaAppWorldEmission,
    readonly serviceRoots: FrameworkServiceRootMaterializationResult,
    readonly serviceRootEnrichment: FrameworkServiceRootEnrichmentProjectResult,
    readonly templatePlan: TemplateCompilationProjectPlan,
    readonly framework: SemanticFrameworkSelection,
    readonly frameworkKey: string,
    readonly packageCapture: PackageCapture,
    readonly appTemplatePlan: TemplateCompilationProjectPlan = templatePlan,
    /** Separate from the compiler child. Seal again when a checked plan survives document widening. */
    readonly spellingInputs: readonly ComputationRead[] = [],
  ) {}
}

/** Narrow exception for family carry alone. Full runtime and post-template
 * carry continue to require the exact credential key. */
function compatibleCompilerBody(before: AureliaAppWorldPreTemplateEmission, after: AureliaAppWorldPreTemplateEmission): boolean {
  if (before.frameworkKey === after.frameworkKey) return true;
  const left = before.appWorld.framework;
  const right = after.appWorld.framework;
  return !!left && !!right && !!(left.pendingSpelling?.size || right.pendingSpelling?.size)
    && frameworkInputKey(left, true) === frameworkInputKey(right, true);
}

/** Immutable post-template values derived from one complete template-runtime result. */
export class AureliaAppWorldPostTemplateEmission {
  constructor(
    readonly templates: TemplateCompilationProjectEmission,
    readonly containerChainFacts: DiContainerChainFacts,
    readonly observation: ObservationSourceIssueProjectResult,
    readonly state: StateProjectResult,
    readonly capabilityDemands: FrameworkCapabilityDemandProjectResult,
    readonly routeRuntimeTopology: RouteRuntimeTopologyProjectResult,
    readonly routeInstructions: RouteInstructionMaterializationProjectResult,
    readonly routeRecognition: RouteRecognitionMaterializationProjectResult,
    readonly routeTree: RouteTreeMaterializationProjectResult,
    readonly routeComponentAgents: RouteComponentAgentMaterializationProjectResult,
  ) {}

  forCommittedGeneration(authority: GenerationAuthority): AureliaAppWorldPostTemplateEmission {
    return new AureliaAppWorldPostTemplateEmission(
      this.templates.forCommittedGeneration(authority),
      this.containerChainFacts,
      this.observation,
      this.state,
      this.capabilityDemands,
      this.routeRuntimeTopology,
      this.routeInstructions,
      this.routeRecognition,
      this.routeTree,
      this.routeComponentAgents,
    );
  }
}

/**
 * Current project-level composition result.
 *
 * This is an orchestration envelope, not a kernel product. It preserves the order in which the current clean-room
 * stack becomes available to callers: booted source evaluation, resource definition convergence, configuration
 * recognition, DI spending, and compiler-world construction.
 */
export class AureliaAppWorldProjectEmission {
  /** Observations read only committed products. Normal editing and AOT need not enumerate sites. */
  get framework(): SemanticFrameworkSelection {
    const dir = this.project.workspaceRootDir;
    const runtimeSites = collectRcObservationSites(this.project, this.typeSystem, this.preTemplate.framework,
      this.runtimeEffects, this.store, this.evaluation);
    const hybridDefault = configuresHybridValidation(this.configuration, this.typeSystem);
    return {
      ...this.preTemplate.framework,
      observations: [
        ...this.resources.frameworkObservations,
        ...collectDiObservations(this.store, this.typeSystem, this.preTemplate.framework, this.appWorld.diWorld.issues),
        ...collectScopedResolverObservations(this.store, this.typeSystem, this.preTemplate.framework, this.templates.resources,
          this.preTemplate.serviceRoots.sourceApiRoots.resolveCallSites),
        ...collectObservableSites(this.typeSystem, this.preTemplate.framework),
        ...collectElementDefineTypeSites(this.typeSystem, this.preTemplate.framework),
        ...collectCompilerApiSites(this.typeSystem, this.preTemplate.framework),
        ...collectDeclarationConsumerSites(this.typeSystem, this.preTemplate.framework, this.appWorld.framework?.divergentDeclarations),
        ...collectDecoratorTypeSites(this.typeSystem, this.preTemplate.framework),
        ...runtimeSites.rows,
        ...collectPreprocessHostSites(this.typeSystem, this.preTemplate.framework, this.preTemplate.conventionToolingEvaluationGeneration),
        ...collectPortalCallbackTypeSites(this.typeSystem, this.preTemplate.framework),
        ...collectHydrationSites(this.project, this.typeSystem, this.preTemplate.framework),
        ...collectPluginSites(this.configuration, this.typeSystem, this.preTemplate.framework),
        ...this.templates.resources.flatMap(resource => [
          ...observeCompositionRules(this.store, resource, dir),
          ...collectRcShowSites(this.store, resource, dir),
          ...collectVirtualRepeatSites(this.store, resource, dir),
          ...collectValidationTriggerSites(this.store, resource, dir, hybridDefault),
          ...collectI18nObservations(this.store, resource, dir, this.i18n),
          ...collectKeyMappingObservations(this.store, resource, dir),
          ...collectParserObservations(this.store, resource, dir),
          ...collectEventModifierObservations(this.store, resource, dir),
          ...collectNativeTextObservations(this.store, resource, dir),
          ...collectLocalBindableObservations(this.store, resource, dir),
          ...collectLetObservations(this.store, resource, dir),
          ...collectReactivityObservations(this.store, resource, dir),
          ...collectLifecycleSites(this.store, resource, dir),
          ...collectKeyedMethodSites(this.store, resource, dir),
          ...collectCollectionSites(this.store, resource, dir, this.computedObserverSources, runtimeSites.nestedBatchWrites,
            this.typeSystem, this.preTemplate.framework),
          ...collectLinkedElseObservations(this.store, resource, dir),
          ...collectOptionalAncestorObservations(this.store, resource, dir),
        ]),
      ],
    };
  }

  get analysisDepth(): SemanticAppAnalysisDepth { return this.preTemplate.analysisDepth; }
  get templateAnalysisBreadth(): SemanticTemplateAnalysisBreadth {
    return this.preTemplate.templateAnalysisBreadth;
  }
  get project(): ProjectBootFrame { return this.preTemplate.project; }

  get evaluation(): StaticProjectEvaluationResult { return this.preTemplate.evaluation; }
  get typeSystem(): TypeSystemProject { return this.preTemplate.typeSystem; }
  get evaluationIssues(): EvaluationIssueProjectResult { return this.preTemplate.evaluationIssues; }
  get observation(): ObservationSourceIssueProjectResult { return this.postTemplate.observation; }
  get documentProjection(): boolean { return !this.preTemplate.computedObserverSources && !this.observerSupplement; }
  get computedObservation(): ComputedObservationProjectResult { return this.preTemplate.computedObservation; }
  get computedObserverSources(): ComputedObserverSourceProjectResult {
    const sources = this.preTemplate.computedObserverSources ?? this.observerSupplement;
    if (sources == null) throw new Error('Computed observer inventory requires the full application.');
    return sources;
  }
  get runtimeEffects(): RuntimeEffectProjectResult { return this.preTemplate.runtimeEffects; }
  get proxyObservableEscapes(): ProxyObservableEscapeProjectResult { return this.preTemplate.proxyObservableEscapes; }
  get resources(): ResourceRecognitionProjectResult { return this.preTemplate.resources; }
  get resourceIndex(): ResourceDefinitionIndex { return this.preTemplate.resourceIndex; }
  get routeConfigContributions(): RouteConfigRecognitionProjectResult { return this.preTemplate.routeConfigContributions; }
  get routes(): RouteConfigConvergenceProjectResult { return this.preTemplate.routes; }
  get routerOptions(): RouterOptionsMaterializationProjectResult { return this.preTemplate.routerOptions; }
  get routeContexts(): RouteConfigContextMaterializationProjectResult { return this.preTemplate.routeContexts; }
  get routeRecognizer(): RouteRecognizerMaterializationProjectResult { return this.preTemplate.routeRecognizer; }
  get routeContextParameterReads(): RouteContextParameterReadProjectResult { return this.preTemplate.routeContextParameterReads; }
  get configuration(): ConfigurationRecognitionProjectResult { return this.preTemplate.configuration; }
  get i18n(): I18nTranslationCatalogProjectResult { return this.preTemplate.i18n; }
  get state(): StateProjectResult { return this.postTemplate.state; }
  get validation(): ValidationSourceIssueProjectResult { return this.preTemplate.validation; }
  get fetchClient(): FetchClientSourceIssueProjectResult { return this.preTemplate.fetchClient; }
  get dialog(): DialogSourceIssueProjectResult { return this.preTemplate.dialog; }
  get appWorld(): AureliaAppWorldEmission { return this.preTemplate.appWorld; }
  get templates(): TemplateCompilationProjectEmission { return this.postTemplate.templates; }
  get containerChainFacts(): DiContainerChainFacts { return this.postTemplate.containerChainFacts; }
  get capabilityDemands(): FrameworkCapabilityDemandProjectResult { return this.postTemplate.capabilityDemands; }
  get routeRuntimeTopology(): RouteRuntimeTopologyProjectResult { return this.postTemplate.routeRuntimeTopology; }
  get routeInstructions(): RouteInstructionMaterializationProjectResult { return this.postTemplate.routeInstructions; }
  get routeRecognition(): RouteRecognitionMaterializationProjectResult { return this.postTemplate.routeRecognition; }
  get routeTree(): RouteTreeMaterializationProjectResult { return this.postTemplate.routeTree; }
  get routeComponentAgents(): RouteComponentAgentMaterializationProjectResult { return this.postTemplate.routeComponentAgents; }

  constructor(
    readonly preTemplate: AureliaAppWorldPreTemplateEmission,
    readonly postTemplate: AureliaAppWorldPostTemplateEmission,
    /** Aggregate timing profile for x-raying this orchestration pass during app-pressure runs. */
    readonly profile: AureliaAppWorldProjectProfile,
    private readonly store: KernelStore,
    readonly observerSupplement: ComputedObserverSourceProjectResult | null = null,
  ) {}

  /** Bind run-local checker/template state to the app generation admitted after the outer transaction commits. */
  forCommittedGeneration(
    authority: GenerationAuthority,
  ): AureliaAppWorldProjectEmission {
    return new AureliaAppWorldProjectEmission(
      this.preTemplate,
      this.postTemplate.forCommittedGeneration(authority),
      this.profile,
      this.store,
      this.observerSupplement,
    );
  }
}

/** Only an untyped mounted inventory can use a compiler catalog. Its
 * consumer decides whether configuration also requires ordinary app work. */
export type CompilerProjection = 'ownership' | {
  readonly acceptsInventory: (configuration: ConfigurationKernelEmission) => boolean;
};

/** Compiler-only incumbent. No expression world, runtime analysis or post-template
 * product exists, so this cannot fulfill an app request. */
export class AureliaTemplateOwnershipEmission {
  readonly compiledDefinitions;

  constructor(
    readonly preTemplate: AureliaAppWorldPreTemplateEmission,
    readonly frontDoor: TemplateCompilationFrontDoorEmission | null,
    order: ReturnType<TemplateCompilationProjectPass['ownershipOrder']>,
    readonly mountedCatalog: ReturnType<typeof mountedCompilerCatalog> = null,
  ) {
    this.compiledDefinitions = Object.freeze(order.map(row => row.definition));
  }

  get project(): ProjectBootFrame { return this.preTemplate.project; }

  mountedCompilationForFile(store: KernelStore, file: string): TemplateResourceCompilationEmission | null {
    if (!this.frontDoor || !this.mountedCatalog) return null;
    return this.frontDoor.mountedCompilationForFile(store, this.project, this.preTemplate.resourceIndex, file);
  }

  /** After an edit, forInputGeneration can rebind the same boot admissions
   * into a different frame object on every request. Neither the boot
   * revision nor the input generation by itself is sufficient. */
  matchesProject(project: ProjectBootFrame): boolean {
    return this.project.inputGeneration === project.inputGeneration
      && this.project.observedRevision === project.observedRevision;
  }
}

/** Compose the current project-level Aurelia semantic passes over one booted project frame. */
export class AureliaAppWorldProjectPass {
  private readonly started = performance.now();
  private readonly documentProjection: boolean;
  private readonly runtimeTemplateFiles: readonly string[];
  private readonly previousTemplateDiagnostics?: readonly string[];
  private readonly analysisDepth: SemanticAppAnalysisDepth;
  private readonly templateAnalysisBreadth: SemanticTemplateAnalysisBreadth;
  private readonly includeAuthoringTemplates: boolean;
  private readonly includeCompilerOccurrencePrecedents: boolean;
  private readonly authoringTemplateSourceFiles: readonly string[];
  private readonly authoringTemplateLimit: number | null;
  private readonly telemetry: NormalizedSemanticRuntimeTelemetryOptions;
  private readonly nominatedEntry: NormalizedSemanticAppNominatedEntry | null;
  private readonly conventionTransformAdmissions: readonly NormalizedResourceConventionTransformAdmission[];
  private readonly phases: AureliaAppWorldProjectPhaseTiming[] = [];
  private readonly frameworkProfile: SemanticFrameworkProfile;

  constructor(
    readonly store: KernelStore,
    readonly publication: ComputationRun,
    readonly project: ProjectBootFrame,
    private readonly support: SemanticRuntimeSupport,
    private readonly evaluationGeneration: StaticProjectEvaluationGeneration<null>,
    private readonly createEvaluation: () => StaticProjectEvaluationResult,
    private readonly typeSystemProject: TypeSystemProjectGeneration,
    private readonly typeSystem: TypeSystemProject,
    private readonly conventionToolingEvaluation: StaticProjectEvaluationAccess<ResourceConventionToolingEvaluationContext>,
    private readonly evaluationAcquisitions: readonly StaticProjectEvaluationAcquisitionProfile[],
    private readonly typeSystemAcquisition: TypeSystemProjectAcquisitionProfile,
    private readonly upstreamReads: readonly ComputationRead[],
    options: AureliaAppWorldProjectOptions,
    private readonly incumbent: AureliaAppWorldProjectEmission | null,
    private readonly ownership: AureliaTemplateOwnershipEmission | null,
  ) {
    this.analysisDepth = normalizeSemanticAppAnalysisDepth(
      options.analysisDepth ?? DEFAULT_SEMANTIC_APP_ANALYSIS_DEPTH,
    );
    this.templateAnalysisBreadth = normalizeSemanticTemplateAnalysisBreadth(
      options.templateAnalysisBreadth ?? DEFAULT_SEMANTIC_TEMPLATE_ANALYSIS_BREADTH,
    );
    this.includeAuthoringTemplates = options.includeAuthoringTemplates === true;
    this.runtimeTemplateFiles = Object.freeze([...(options.runtimeTemplateFiles ?? [])]);
    this.documentProjection = !!options.documentProjection && this.runtimeTemplateFiles.length > 0;
    this.previousTemplateDiagnostics = options.previousTemplateDiagnostics;
    this.includeCompilerOccurrencePrecedents = options.includeCompilerOccurrencePrecedents === true;
    this.authoringTemplateSourceFiles = options.authoringTemplateSourceFiles ?? [];
    this.authoringTemplateLimit = options.authoringTemplateLimit ?? null;
    this.telemetry = normalizeSemanticRuntimeTelemetryOptions(
      options.telemetry,
      DEFAULT_SEMANTIC_RUNTIME_INQUIRY_PROFILE,
    );
    this.frameworkProfile = support.buildCompilerTarget === 'post-rc2-preview' ? 'master-af62886741'
      : support.buildCompilerTarget === 'rc2' ? '2.0.0-rc.2'
      : options.frameworkProfile ?? project.projectConfiguration.frameworkProfile;
    this.nominatedEntry = options.nominatedEntry ?? null;
    this.conventionTransformAdmissions = options.conventionTransformAdmissions ?? [];
  }

  constructCompilerProjection(projection: CompilerProjection): AureliaTemplateOwnershipEmission | AureliaAppWorldProjectEmission {
    const pass = new TemplateCompilationProjectPass(this.store, this.publication, this.support);
    const { preTemplate } = this.prepareCompiler(pass, true);
    const { templatePlan, resourceIndex } = preTemplate;
    // Sources alone cannot prove recursive local definitions or compiler
    // visibility. Conversely, plain ownership doesn't have to compile them.
    if (projection === 'ownership') {
      const inputs = this.project.inputGeneration.createReadScope('template-ownership');
      const exact = observeSemanticRuntimePhase('ownership-sources', () =>
        this.project.inputGeneration.withReadScope(inputs, () =>
          pass.verifyOwnershipSources(this.project, templatePlan, resourceIndex)));
      for (const read of inputs.readRegisteredInputs()) this.publication.observe(read);
      if (exact) return new AureliaTemplateOwnershipEmission(preTemplate, null, []);
    }
    const frontDoor = pass.compileFrontDoors(templatePlan, this.project);
    const order = pass.ownershipOrder(frontDoor, resourceIndex);
    if (projection === 'ownership') return new AureliaTemplateOwnershipEmission(preTemplate, frontDoor, order);
    const catalog = mountedCompilerCatalog(frontDoor, order);
    if (catalog && order.length && projection.acceptsInventory(preTemplate.configuration.readConfiguration())) {
      return new AureliaTemplateOwnershipEmission(preTemplate, frontDoor, order, catalog);
    }
    // Nothing to elide, an incomplete schedule, or an incompatible
    // configuration. Finish the same run without publishing a prefix.
    return observeSemanticRuntimePhase('app-construction', () => this.finishApplication(pass, preTemplate, frontDoor));
  }

  private prepareCompiler(templatePass: TemplateCompilationProjectPass, catalog = false): {
    readonly preTemplate: AureliaAppWorldPreTemplateEmission;
    readonly installed: boolean;
  } {
    const preTemplateLocus = new AureliaAppAnalysisPhaseLocus(
      this.project.projectKey,
      AureliaAppAnalysisPhase.PreTemplate,
    );
    const previous = this.ownership?.preTemplate
      ?? (this.incumbent?.templates.runtimeScope != null ? this.incumbent.preTemplate : null);
    if (previous != null
      && (!previous.appWorld.framework?.pendingSpelling?.size
        || (!this.includeCompilerOccurrencePrecedents && this.support.buildCompilerTarget == null))
      && previous.project.inputGeneration === this.project.inputGeneration
      && previous.project.observedRevision === this.project.observedRevision
      && previous.nominatedEntry == null && this.nominatedEntry == null
      && previous.evaluationGeneration === this.evaluationGeneration
      && previous.conventionToolingEvaluationGeneration === this.conventionToolingEvaluation.generation
      && previous.typeSystemGeneration === this.typeSystemProject) {
      const plan = templatePass.reuseAppPlan(
        previous.appTemplatePlan,
        this.templateCompilationOptions(previous.evaluation, previous.stateBase, previous.computedObserverSources),
      );
      if (plan) {
        // The freshly acquired evaluation and checker generations *are* the
        // candidate's upstream reads. Register them before carrying, so the
        // child consumes those exact references instead of re-pulling each
        // complete dependency graph twice. Commit still validates all reads.
        for (const read of this.upstreamReads) this.publication.observe(read);
        // Rebase through this exact generation's input table like a template
        // family. The kernel validates the result here and again at commit;
        // the default read's tryRebaseCurrent would pull once more here.
        const checked = new Set<SemanticRuntimeProjectInputRead>();
        const rebaseDeclaration = (read: ComputationRead) => {
          const current = this.project.inputGeneration.rebaseComputationRead(read);
          if (current) checked.add(current);
          return current;
        };
        // Only a document demand can keep the incumbent's app-only compiler
        // installed. This proves neither a standalone selection nor a runtime
        // scope. Both are derived again below, even for an unchanged subject.
        const declarations = this.declarationsLocus();
        let staged = this.publication.tryInstallChild(declarations, rebaseDeclaration) != null;
        if (!staged) {
          checked.clear();
          staged = this.publication.tryCarryChild(declarations, rebaseDeclaration) != null;
        }
        if (staged) {
          // Ask for the new grant even on a hit. Only the exact input already
          // validated and registered by this successful declaration child
          // can delegate to the run's equivalent. Commit validates afresh.
          const rebaseInput = (read: ComputationRead) => {
            const current = this.project.inputGeneration.rebaseComputationRead(read);
            return current && checked.has(current) && current.readKey === read.readKey
              && current.observedRevision === read.observedRevision ? undefined : current;
          };
          const installed = this.runtimeTemplateFiles.length > 0
            && this.templateAnalysisBreadth === SemanticTemplateAnalysisBreadth.ResourceLocal
            && this.frameworkProfile === previous.framework.profile
            && !this.includeCompilerOccurrencePrecedents && !previous.appTemplatePlan.includeCompilerOccurrencePrecedents
            && !this.conventionTransformAdmissions.length && !previous.conventionTransformAdmissions.length
            && this.publication.tryInstallChild(preTemplateLocus, rebaseInput) != null;
          if (installed || this.publication.tryCarryChild(preTemplateLocus) != null) {
            // A checked plan acquired its conditional witnesses after this child
            // was produced. Import them before *any* projection can publish it.
            for (const read of previous.spellingInputs) this.publication.observe(read);
            return {
              installed,
              preTemplate: {
                ...previous,
                project: this.project,
                analysisDepth: this.analysisDepth,
                templateAnalysisBreadth: this.templateAnalysisBreadth,
                templatePlan: plan,
                appTemplatePlan: plan,
              },
            };
          }
          // An installed predecessor cannot be overwritten inside the same candidate.
          throw new NeedsFreshDeclarationPass();
        }
      }
    }
    const preTemplateInputs = this.project.inputGeneration.createReadScope('aurelia-app-analysis:pre-template');
    const preTemplate = this.publication.withChild(preTemplateLocus, () => {
      const emission = this.project.inputGeneration.withReadScope(
        preTemplateInputs,
        () => this.constructPreTemplate(templatePass, preTemplateInputs,
          (catalog || this.runtimeTemplateFiles.length > 0) && this.canDeferSpelling,
          catalog || this.documentProjection),
      );
      for (const read of this.upstreamReads) {
        this.publication.observe(read);
      }
      for (const read of this.project.readRegisteredInputs()) {
        this.publication.observe(read);
      }
      for (const read of preTemplateInputs.readRegisteredInputs()) {
        this.publication.observe(read);
      }
      return emission;
    });
    return { preTemplate, installed: false };
  }

  /** A full request can use the document's compiler but must supply
   * project source observations before starting the complete runtime. */
  private expandObservation(previous: AureliaAppWorldPreTemplateEmission, owner: AureliaAppAnalysisPhaseLocus) {
    const locus = new AureliaAppAnalysisPhaseLocus(this.project.projectKey, AureliaAppAnalysisPhase.SourceObservation);
    const generation = this.project.inputGeneration;
    const inputs = generation.createReadScope('aurelia-app-analysis:source-observation');
    return this.publication.withChild(locus, () => {
      this.publication.observeChildResult(owner);
      const result = generation.withReadScope(inputs, () => {
        const types = previous.typeSystem;
        const world = new CheckerExpressionTypeWorld(this.store, new CheckerTypeProjector(this.store, this.publication));
        const framework = previous.appWorld.framework!.project;
        return this.materializeComputedObserverSources(types, world, framework);
      });
      for (const read of this.upstreamReads) this.publication.observe(read);
      for (const read of inputs.readRegisteredInputs()) this.publication.observe(read);
      return result;
    });
  }

  constructAndEmit(): AureliaAppWorldProjectEmission {
    return observeSemanticRuntimePhase('app-construction', () => this.constructApplication());
  }

  private prepareAuthoring(
    pass: TemplateCompilationProjectPass,
    app: AureliaAppWorldPreTemplateEmission,
  ): AureliaAppWorldPreTemplateEmission {
    if (!this.includeAuthoringTemplates || !app.appTemplatePlan.cohortPlan.omittedAuthoringDefinitions) return app;
    const locus = new AureliaAppAnalysisPhaseLocus(this.project.projectKey, AureliaAppAnalysisPhase.AuthoringCompiler);
    const generation = this.project.inputGeneration;
    const inputs = generation.createReadScope('aurelia-app-analysis:authoring-compiler');
    const templatePlan = this.publication.withChild(locus, () => {
      this.publication.observeChildResult(new AureliaAppAnalysisPhaseLocus(
        this.project.projectKey, AureliaAppAnalysisPhase.PreTemplate,
      ));
      const plan = generation.withReadScope(inputs, () => pass.supplementAuthoring(
        app.appTemplatePlan, app.typeSystem, app.resourceIndex, app.routeContexts,
      ));
      for (const read of this.upstreamReads) this.publication.observe(read);
      for (const read of inputs.readRegisteredInputs()) this.publication.observe(read);
      return plan;
    });
    return { ...app, templatePlan };
  }

  private constructApplication(): AureliaAppWorldProjectEmission {
    const templatePass = new TemplateCompilationProjectPass(this.store, this.publication, this.support);
    const prepared = this.prepareCompiler(templatePass);
    const preTemplate = this.prepareAuthoring(templatePass, prepared.preTemplate);
    const frontDoor = templatePass.compileFrontDoors(
      preTemplate.templatePlan,
      this.project,
      this.incumbent && compatibleCompilerBody(this.incumbent.preTemplate, preTemplate) ? this.incumbent.templates.frontDoor
        : this.ownership && compatibleCompilerBody(this.ownership.preTemplate, preTemplate) ? this.ownership.frontDoor : null,
      prepared.installed ? preTemplate.appTemplatePlan.cohortPlan : null,
    );
    return this.finishApplication(templatePass, preTemplate, frontDoor, prepared.installed);
  }

  private finishApplication(
    templatePass: TemplateCompilationProjectPass,
    preTemplate: AureliaAppWorldPreTemplateEmission,
    frontDoor: TemplateCompilationFrontDoorEmission,
    installed = false,
  ): AureliaAppWorldProjectEmission {
    const templateRuntimeLocus = new AureliaAppAnalysisPhaseLocus(
      this.project.projectKey,
      AureliaAppAnalysisPhase.TemplateRuntime,
    );
    const postTemplateLocus = new AureliaAppAnalysisPhaseLocus(
      this.project.projectKey,
      AureliaAppAnalysisPhase.PostTemplate,
    );
    const carriedTemplateRuntime = this.prepareCarriedTemplateRuntime(templatePass, preTemplate, frontDoor);
    let templates = carriedTemplateRuntime != null
      && this.publication.tryCarryChild(
        templateRuntimeLocus,
        templateCompilerReadRebaserForFrontDoor(frontDoor, this.project),
      ) != null
        ? carriedTemplateRuntime
        : this.executeTemplateRuntime(templateRuntimeLocus, templatePass, preTemplate, frontDoor, installed);
    const framework = preTemplate.appWorld.framework;
    if (framework?.pendingSpelling?.size && this.requiresSpelling(templates)) {
      const inputs = this.project.inputGeneration.createReadScope('compiler-conditional-entries');
      const checked = completeSpelling(framework, inputs, this.project.projectConfiguration.frameworkProfile,
        preTemplate.resources.conventionRules);
      const view = new TemplateCompilerEvidenceView(preTemplate.appWorld, checked);
      preTemplate = {
        ...preTemplate,
        appWorld: view.appWorld,
        templatePlan: view.plan(preTemplate.templatePlan),
        appTemplatePlan: view.plan(preTemplate.appTemplatePlan),
        framework: withRouterRegistrations(checked, preTemplate.routerOptions.readRouterOptions()),
        frameworkKey: frameworkInputKey(checked),
        spellingInputs: inputs.readRegisteredInputs(),
      };
      templates = templates.withSpelling(view);
      for (const read of preTemplate.spellingInputs) this.publication.observe(read);
    }
    const carriedPostTemplate = this.prepareCarriedPostTemplate(preTemplate, templates);
    const postTemplate = carriedPostTemplate != null
      && this.publication.tryCarryChild(
        postTemplateLocus,
        templateCompilerReadRebaserForFrontDoor(frontDoor, this.project),
      ) != null
        ? carriedPostTemplate
        : this.executePostTemplate(postTemplateLocus, templateRuntimeLocus, preTemplate, templates);

    return new AureliaAppWorldProjectEmission(
      preTemplate,
      postTemplate,
      this.profile(),
      this.store,
      this.observerSupplement,
    );
  }

  private get canDeferSpelling(): boolean {
    // A saved feature page may continue after a project check. Keep its ordinary
    // package witnesses even when the first subject doesn't use spelling rules.
    return this.telemetry.inquiryProfile !== 'mcp-orientation'
      && this.support.buildCompilerTarget == null && !this.includeCompilerOccurrencePrecedents
      && this.templateAnalysisBreadth === SemanticTemplateAnalysisBreadth.ResourceLocal;
  }

  private requiresSpelling(templates: TemplateCompilationProjectEmission): boolean {
    if (!templates.runtimeScope) return true;
    for (const list of [templates.resources, templates.authoringResources]) for (const resource of list) {
      const compilation = resource.compilation;
      if (compilation.compiledTemplate.instructions.some(i => i instanceof LetBindingInstruction)
        || resource.runtimeAnalysis.runtimeRendering.dynamicInstructions.some(i => i instanceof LetBindingInstruction)
        || resource.runtimeAnalysis.runtimeComposition.spreads.instructions.some(i => i instanceof LetBindingInstruction)
        || compilation.attributeOwnerProgression.readSites().some(site => site.syntax?.runtimeRawName.includes(':'))) return true;
    }
    return false;
  }

  private constructPreTemplate(
    templatePass: TemplateCompilationProjectPass,
    inputs: SemanticRuntimeInputReadScope,
    deferSpelling: boolean,
    deferObservers: boolean,
  ): AureliaAppWorldPreTemplateEmission {
    // A carried compiler did not need another executable copy. Explicit activation
    // remains eager and returns its already checked nominated overlay.
    const evaluation = this.createEvaluation();
    const typeSystem = this.typeSystem;
    const sourceExpressionWorld = new CheckerExpressionTypeWorld(
      this.store,
      new CheckerTypeProjector(this.store, this.publication),
    );
    const evaluationIssues = this.materializeEvaluationIssues(evaluation, typeSystem);
    const classDependencies = new DiClassDependencyProjectView(evaluation, typeSystem);
    const proxyObservableEscapes = this.materializeProxyObservableEscapes(typeSystem);
    // Capture once, including the actual Vite factories if admitted for every command.
    const tooling = this.conventionToolingEvaluation.readBaseline();
    let packages: PackageCapture | undefined;
    const capture = (factories: readonly ts.Node[] = [], webpack?: ts.SourceFile) =>
      (packages ??= this.capturePackages(evaluation, tooling, factories, webpack, deferSpelling)).graph;
    const locus = this.declarationsLocus();
    // Only the declaration writer is renewable. The configuration, DI,
    // route and compiler plans below require this attempt's active objects.
    const previous = this.ownership?.preTemplate ?? this.incumbent?.preTemplate;
    const renewed = previous && this.tryRenewResources(locus, previous, evaluation, tooling, deferSpelling);
    if (renewed) packages = renewed.packages;
    const resources = renewed?.resources ?? this.publishResources(locus, () =>
      this.recognizeResources(evaluation, typeSystem, this.support.buildCompilerTarget == null
        ? (factories, webpack) => {
          const owners = capture(factories, webpack);
          const base = this.project.projectConfiguration.frameworkProfile;
          return {
            vite: conventionRules(this.frameworkProfile, owners.conventions, base),
            webpack: conventionRules(this.frameworkProfile, owners.webpack, base, 'webpack'),
          };
        }
        : undefined, capture, inputs));
    this.publication.observeChildResult(locus);
    const resourceIndex = this.indexResources(resources);
    this.materializeResourceDefinitionApiIssues(typeSystem, resources);
    this.materializeScopeApiIssues(typeSystem);
    const routeConfigContributions = this.recognizeRouteConfigs(evaluation, typeSystem, resourceIndex);
    const configuration = this.recognizeConfiguration(evaluation, typeSystem, resourceIndex);
    this.materializeConfigurationOptionShapeIssues(configuration);
    const framework = selectAppFramework(
      this.publication, this.project, capture(), typeSystem, inputs, this.frameworkProfile, configuration.readConfiguration(), evaluation,
      resources.conventionRules, resources.viteRemaps,
    );
    const sourceObservation = this.materializeObservationSourceIssues(typeSystem, framework.project);
    const runtimeEffects = this.materializeRuntimeEffects(typeSystem, sourceExpressionWorld, classDependencies, framework.project);
    const computedObservation = this.materializeComputedObservationDefinitions(typeSystem, framework.project);
    // A compiler inventory has no observer reader. A declined inventory
    // takes the same expansion as a later project request.
    const computedObserverSources = deferObservers
      ? null
      : this.materializeComputedObserverSources(typeSystem, sourceExpressionWorld, framework.project);
    const appWorld = this.composeAppWorld(configuration, resources, resourceIndex, typeSystem, framework);
    const routerOptions = this.materializeRouterOptions(configuration, appWorld);
    const routes = this.convergeRouteConfigs(routeConfigContributions, resourceIndex, configuration, routerOptions);
    const routeContexts = this.materializeRouteContexts(routes, routerOptions, configuration, {
      typeSystem, evaluation, resources, appWorld,
    });
    const routeRecognizer = this.materializeRouteRecognizer(routeContexts);
    const routeContextParameterReads = this.materializeRouteContextParameterReads(
      typeSystem,
      resourceIndex,
      routes,
      routeRecognizer,
    );
    const i18n = this.materializeI18nTranslationCatalog(configuration);
    const registrationCalls = configuration.readRegistrationCalls(typeSystem);
    const stateBase = this.materializeStateBase(configuration, appWorld, typeSystem, registrationCalls);
    const recognizedSourceApiRoots = this.recognizeSourceApiRoots(typeSystem, configuration);
    const serviceRoots = this.materializeFrameworkServiceRoots(
      typeSystem,
      recognizedSourceApiRoots,
      classDependencies,
    );
    const sourceApiRoots = serviceRoots.sourceApiRoots;
    const validation = this.materializeValidationSourceIssues(typeSystem, configuration, sourceApiRoots);
    const fetchClient = this.materializeFetchClientSourceIssues(typeSystem, sourceApiRoots);
    const dialog = this.materializeDialogSourceIssues(typeSystem, sourceApiRoots, registrationCalls);
    const serviceRootEnrichment = this.enrichFrameworkServiceRoots(
      serviceRoots,
      appWorld.containerChainFacts,
    );
    const templatePlan = templatePass.plan(
      appWorld,
      typeSystem,
      resourceIndex,
      routeContexts,
      { ...this.templateCompilationOptions(evaluation, stateBase, computedObserverSources), includeAuthoringTemplates: false },
    );
    return new AureliaAppWorldPreTemplateEmission(
      this.analysisDepth,
      this.templateAnalysisBreadth,
      this.nominatedEntry,
      this.conventionTransformAdmissions,
      this.project,
      this.evaluationGeneration,
      this.conventionToolingEvaluation.generation,
      this.typeSystemProject,
      evaluation,
      typeSystem,
      evaluationIssues,
      sourceObservation,
      computedObservation,
      computedObserverSources,
      runtimeEffects,
      proxyObservableEscapes,
      resources,
      resourceIndex,
      routeConfigContributions,
      routes,
      routerOptions,
      routeContexts,
      routeRecognizer,
      routeContextParameterReads,
      configuration,
      i18n,
      stateBase,
      validation,
      fetchClient,
      dialog,
      appWorld,
      serviceRoots,
      serviceRootEnrichment,
      templatePlan,
      withRouterRegistrations(framework, routerOptions.readRouterOptions()),
      frameworkInputKey(framework),
      packages!,
    );
  }

  private prepareCarriedTemplateRuntime(
    templatePass: TemplateCompilationProjectPass,
    preTemplate: AureliaAppWorldPreTemplateEmission,
    frontDoor: TemplateCompilationFrontDoorEmission,
  ): TemplateCompilationProjectEmission | null {
    const previous = this.incumbent;
    if (
      previous == null
      || previous.preTemplate.computedObserverSources == null
      || this.runtimeTemplateFiles.length > 0
      || preTemplate.frameworkKey !== previous.preTemplate.frameworkKey
      || preTemplate.analysisDepth !== previous.analysisDepth
      || preTemplate.templateAnalysisBreadth !== previous.templateAnalysisBreadth
      || preTemplate.evaluationGeneration !== previous.preTemplate.evaluationGeneration
      || preTemplate.conventionToolingEvaluationGeneration
        !== previous.preTemplate.conventionToolingEvaluationGeneration
      || preTemplate.typeSystemGeneration !== previous.preTemplate.typeSystemGeneration
    ) {
      return null;
    }
    return templatePass.rebaseAnalyzedFrontDoors(
      frontDoor,
      previous.templates,
      this.templateCompilationOptions(
        preTemplate.evaluation,
        preTemplate.stateBase,
        preTemplate.computedObserverSources,
      ),
    );
  }

  private observerSupplement: ComputedObserverSourceProjectResult | null = null;

  /** Standalone compilations all participate in this pass. Hydration can ask
   * for an observer even without an explicit binding. Look only at positive
   * evidence already on the projected type, never at the whole app catalog.
   * A miss (including an inherited accessor) still takes the exact retry. */
  private expectsAuthoringAccessor(
    resources: ResourceDefinitionIndex,
    compilations: readonly TemplateResourceCompilationEmission[],
  ): boolean {
    if (!compilations.length) return false;
    const seen = new Set<FullResourceDefinition>();
    const accessor = (definition: FullResourceDefinition | null) => {
      if (!definition || !('bindables' in definition) || !definition.bindables.length || seen.has(definition)) return false;
      seen.add(definition);
      const shape = readCheckerTypeShape(this.publication, definition.target.targetType);
      return shape?.carrier?.declarations.some(owner => ts.isClassLike(owner) && owner.members.some(member =>
        (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isAutoAccessorPropertyDeclaration(member))
        && definition.bindables.some(bindable => bindable.name === readPropertyName(member.name)))) ?? false;
    };
    return compilations.some(({ definition, compiledTemplate }) => accessor(definition)
      || compiledTemplate.instructions.some(instruction => 'definitionProductHandle' in instruction
        && accessor(resources.lookupByProduct(instruction.definitionProductHandle))));
  }

  private executeTemplateRuntime(
    locus: AureliaAppAnalysisPhaseLocus,
    templatePass: TemplateCompilationProjectPass,
    preTemplate: AureliaAppWorldPreTemplateEmission,
    frontDoor: TemplateCompilationFrontDoorEmission,
    installed: boolean,
  ): TemplateCompilationProjectEmission {
    // The pre-template phase is the reusable compiler. A project may expand
    // it without changing what is installed under that child. On later carry,
    // a separate observation supply must prove its own dependencies again.
    const phase = new AureliaAppAnalysisPhaseLocus(this.project.projectKey, AureliaAppAnalysisPhase.SourceObservation);
    if (!preTemplate.computedObserverSources) {
      const prior = this.incumbent?.preTemplate.appWorld === preTemplate.appWorld ? this.incumbent.observerSupplement : null;
      if (!this.documentProjection || prior || this.expectsAuthoringAccessor(preTemplate.resourceIndex, frontDoor.authoringCompilations)) {
        this.observerSupplement = prior
          && this.publication.tryInstallChild(phase, read => this.project.inputGeneration.rebaseComputationRead(read)) != null
          ? prior : this.expandObservation(preTemplate, new AureliaAppAnalysisPhaseLocus(
            this.project.projectKey, AureliaAppAnalysisPhase.PreTemplate,
          ));
      }
    }
    const inputs = this.project.inputGeneration.createReadScope('aurelia-app-analysis:template-runtime');
    return this.publication.withChild(locus, () => {
      const emission = this.project.inputGeneration.withReadScope(
        inputs,
        () => this.measure('template-compilation', () => templatePass.analyzeFrontDoors(
          frontDoor,
          preTemplate.typeSystem,
          preTemplate.resourceIndex,
          this.templateCompilationOptions(
            preTemplate.evaluation,
            preTemplate.stateBase,
            preTemplate.computedObserverSources ?? this.observerSupplement ?? {
              observationImportVeto: observationImportVeto(preTemplate.appWorld.framework?.project),
              readComputedObserverForMember() { throw new NeedsObserverSources(); },
            },
          ),
          this.runtimeTemplateFiles.length
            ? {
                project: this.project, files: this.runtimeTemplateFiles, routeContexts: preTemplate.routeContexts,
                previousDiagnostics: this.previousTemplateDiagnostics,
              }
            : undefined,
          installed && this.incumbent?.preTemplate.frameworkKey === preTemplate.frameworkKey
            // A carried group may depend on the result of a lookup, including a miss.
            // A document without a supplement could not have consumed one.
            && (!this.incumbent.observerSupplement || this.incumbent.observerSupplement === this.observerSupplement)
            && this.incumbent.analysisDepth === preTemplate.analysisDepth
            && this.incumbent.templateAnalysisBreadth === preTemplate.templateAnalysisBreadth
            ? this.incumbent.templates : undefined,
        )),
      );
      for (const read of this.upstreamReads) {
        this.publication.observe(read);
      }
      for (const read of inputs.readRegisteredInputs()) {
        this.publication.observe(read);
      }
      return emission;
    });
  }

  private prepareCarriedPostTemplate(
    preTemplate: AureliaAppWorldPreTemplateEmission,
    templates: TemplateCompilationProjectEmission,
  ): AureliaAppWorldPostTemplateEmission | null {
    const previous = this.incumbent?.preTemplate.frameworkKey === preTemplate.frameworkKey
      ? this.incumbent.postTemplate : null;
    if (previous == null || this.incumbent?.preTemplate.computedObserverSources == null || templates.runtimeScope || previous.templates.runtimeScope) {
      return null;
    }
    const templateContainerChainFacts = preTemplate.appWorld.containerChainFacts.withContainers(
      this.store,
      templateRuntimeChildContainers(templates),
    );
    const containerChainFacts = templateContainerChainFacts.withContainers(
      this.store,
      uniqueContainers([
        ...previous.routeRuntimeTopology.readRouteContextContainers(),
        ...previous.routeComponentAgents.readControllers().flatMap((controller) =>
          controller.containerFrame == null ? [] : [controller.containerFrame]
        ),
      ]),
    );
    return new AureliaAppWorldPostTemplateEmission(
      templates,
      containerChainFacts,
      previous.observation,
      previous.state,
      previous.capabilityDemands,
      previous.routeRuntimeTopology,
      previous.routeInstructions,
      previous.routeRecognition,
      previous.routeTree,
      previous.routeComponentAgents,
    );
  }

  private executePostTemplate(
    locus: AureliaAppAnalysisPhaseLocus,
    templateRuntimeLocus: AureliaAppAnalysisPhaseLocus,
    preTemplate: AureliaAppWorldPreTemplateEmission,
    templates: TemplateCompilationProjectEmission,
  ): AureliaAppWorldPostTemplateEmission {
    const inputs = this.project.inputGeneration.createReadScope('aurelia-app-analysis:post-template');
    return this.publication.withChild(locus, () => {
      this.publication.observeChildResult(templateRuntimeLocus);
      const emission = this.project.inputGeneration.withReadScope(
        inputs,
        () => this.constructPostTemplate(preTemplate, templates),
      );
      for (const read of this.upstreamReads) {
        this.publication.observe(read);
      }
      for (const read of inputs.readRegisteredInputs()) {
        this.publication.observe(read);
      }
      return emission;
    });
  }

  private constructPostTemplate(
    preTemplate: AureliaAppWorldPreTemplateEmission,
    templates: TemplateCompilationProjectEmission,
  ): AureliaAppWorldPostTemplateEmission {
    const {
      evaluation,
      typeSystem,
      resourceIndex,
      routeContexts,
      routeRecognizer,
      routerOptions,
      stateBase,
      appWorld,
      serviceRoots,
      serviceRootEnrichment,
      sourceObservation,
    } = preTemplate;
    const templateContainerChainFacts = appWorld.containerChainFacts.withContainers(
      this.publication,
      templateRuntimeChildContainers(templates),
    );
    const capabilityDemands = this.materializeFrameworkCapabilityDemands(
      typeSystem,
      templates,
      appWorld.configuration,
      appWorld.diWorld,
      templateContainerChainFacts,
      serviceRoots,
      serviceRootEnrichment,
    );
    const bindingObservation = this.materializeBindingObservationIssues(typeSystem, templates);
    const observation = mergeObservationSourceIssueProjectResults([sourceObservation, bindingObservation]);
    const state = this.materializeStateStoreLookupIssues(stateBase, templates, typeSystem);
    const bindingSourceValues = RuntimeBindingSourceValueEvaluator.create(
      this.publication, templates.expressionWorld.projector,
      new BindingSession(
        () => evaluation.forkSession(),
        DiProviderActivationView.prepareBindingActivation(
          this.publication, typeSystem, appWorld.configuration, appWorld.diWorld,
        ),
      ),
      runtimeBoundControllerValueTableForTemplateResources(templates.resources),
    );
    const routeRuntimeTopology = this.materializeRouteRuntimeTopology(routeContexts, templates, bindingSourceValues);
    const routeInstructions = this.materializeRouteInstructions(
      resourceIndex,
      routerOptions,
      routeContexts,
      routeRecognizer,
      routeRuntimeTopology,
      templates,
      bindingSourceValues,
    );
    const routeRecognition = this.materializeRouteRecognition(
      routeContexts,
      routeRuntimeTopology,
      routeRecognizer,
      routeInstructions,
    );
    const routeTree = this.materializeRouteTree(
      routerOptions,
      routeContexts,
      routeRuntimeTopology,
      routeRecognizer,
      routeInstructions,
      routeRecognition,
    );
    const routeComponentAgents = this.materializeRouteComponentAgents(
      routeRuntimeTopology,
      routeTree,
      templates,
      typeSystem,
    );
    const containerChainFacts = templateContainerChainFacts.withContainers(
      this.publication,
      uniqueContainers([
        ...routeRuntimeTopology.readRouteContextContainers(),
        ...routeComponentAgents.readControllers().flatMap((controller) =>
          controller.containerFrame == null ? [] : [controller.containerFrame]
        ),
      ]),
    );
    return new AureliaAppWorldPostTemplateEmission(
      templates,
      containerChainFacts,
      observation,
      state,
      capabilityDemands,
      routeRuntimeTopology,
      routeInstructions,
      routeRecognition,
      routeTree,
      routeComponentAgents,
    );
  }

  private templateCompilationOptions(
    evaluation: StaticProjectEvaluationResult,
    state: StateProjectResult,
    computedObserverSources: ComputedObserverLookup | null,
  ): TemplateCompilationProjectOptions {
    return {
      projectKey: this.project.projectKey,
      evaluation,
      deferBindingSession: true,
      stateStoreVisibility: state.readStoreVisibility(),
      runtimeAnalysisDepth: this.analysisDepth,
      runtimeAnalysisBreadth: this.templateAnalysisBreadth,
      includeAuthoringTemplates: this.includeAuthoringTemplates,
      includeCompilerOccurrencePrecedents: this.includeCompilerOccurrencePrecedents,
      authoringTemplateSourceFiles: this.authoringTemplateSourceFiles,
      authoringTemplateLimit: this.authoringTemplateLimit,
      telemetry: this.telemetry,
      computedObserverSources,
    };
  }

  private materializeEvaluationIssues(
    evaluation: StaticProjectEvaluationResult,
    typeSystem: TypeSystemProject,
  ): EvaluationIssueProjectResult {
    const moduleLoaderIssues = this.measure('module-loader-issues', () =>
      new ModuleLoaderIssueMaterializer(this.store, this.publication).materializeAndEmit(this.project, evaluation)
    );
    const frameworkApiIssues = this.measure('framework-api-issues', () =>
      new FrameworkApiIssueMaterializer(this.store, this.publication).materializeAndEmit(this.project, typeSystem)
    );
    return mergeEvaluationIssueProjectResults([moduleLoaderIssues, frameworkApiIssues]);
  }

  private materializeObservationSourceIssues(
    typeSystem: TypeSystemProject,
    framework: SemanticFrameworkSelection,
  ): ObservationSourceIssueProjectResult {
    return this.measure('observation-source-issues', () =>
      mergeObservationSourceIssueProjectResults([
        new AstTrackDecoratorIssueMaterializer(this.store, this.publication).materialize(this.project, typeSystem, framework),
        new ComputedDecoratorIssueMaterializer(this.store, this.publication).materialize(this.project, typeSystem, framework),
        new ObservableDecoratorIssueMaterializer(this.store, this.publication).materialize(this.project, typeSystem),
      ])
    );
  }

  private materializeBindingObservationIssues(
    typeSystem: TypeSystemProject,
    templates: TemplateCompilationProjectEmission,
  ): ObservationSourceIssueProjectResult {
    return this.measure('binding-observation-issues', () =>
      new NonTrackableTemplateMethodCallIssueMaterializer(this.store, this.publication)
        .materialize(this.project, typeSystem, templates)
    );
  }

  private materializeFrameworkCapabilityDemands(
    typeSystem: TypeSystemProject,
    templates: TemplateCompilationProjectEmission,
    configuration: ConfigurationKernelEmission,
    diWorld: DiWorldConstructionEmission,
    containerChainFacts: DiContainerChainFacts,
    serviceRoots: FrameworkServiceRootMaterializationResult,
    serviceRootEnrichment: FrameworkServiceRootEnrichmentProjectResult,
  ): FrameworkCapabilityDemandProjectResult {
    return this.measure('framework-capability-demands', () =>
      new FrameworkCapabilityDemandMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        templates,
        configuration,
        diWorld,
        containerChainFacts,
        serviceRoots.readRoots(),
        serviceRootEnrichment,
      )
    );
  }

  private materializeComputedObservationDefinitions(
    typeSystem: TypeSystemProject,
    framework: SemanticFrameworkSelection,
  ): ComputedObservationProjectResult {
    return this.measure('computed-observation-definitions', () =>
      new ComputedObservationMaterializer(this.store, this.publication).materialize(this.project, typeSystem, framework)
    );
  }

  private materializeComputedObserverSources(
    typeSystem: TypeSystemProject,
    expressionWorld: CheckerExpressionTypeWorld,
    framework: SemanticFrameworkSelection,
  ): ComputedObserverSourceProjectResult {
    return this.measure('computed-observer-sources', () =>
      new ComputedObserverSourceMaterializer(this.store, this.publication).materialize(
        this.project,
        typeSystem,
        expressionWorld,
        framework,
      )
    );
  }

  private materializeRuntimeEffects(
    typeSystem: TypeSystemProject,
    expressionWorld: CheckerExpressionTypeWorld,
    classDependencies: DiClassDependencyProjectView,
    framework: SemanticFrameworkSelection,
  ): RuntimeEffectProjectResult {
    return this.measure('runtime-effects', () =>
      new RuntimeEffectMaterializer(this.store, this.publication).materialize(
        this.project,
        typeSystem,
        expressionWorld,
        classDependencies,
        framework,
      )
    );
  }

  private materializeProxyObservableEscapes(
    typeSystem: TypeSystemProject,
  ): ProxyObservableEscapeProjectResult {
    return this.measure('proxy-observable-escapes', () =>
      new ProxyObservableEscapeMaterializer(this.store, this.publication).materialize(this.project, typeSystem)
    );
  }

  private declarationsLocus() {
    return new AureliaAppAnalysisPhaseLocus(this.project.projectKey, AureliaAppAnalysisPhase.Resource);
  }

  private publishResources(locus: AureliaAppAnalysisPhaseLocus, read: () => ResourceRecognitionProjectResult) {
    return this.publication.withChild(locus, () => {
      const current = this.project.inputGeneration;
      const scope = current.createReadScope('app-resource-declarations');
      const resources = current.withReadScope(scope, read);
      for (const dependency of this.upstreamReads) this.publication.observe(dependency);
      for (const input of this.project.readRegisteredInputs()) this.publication.observe(input);
      for (const input of scope.readRegisteredInputs()) this.publication.observe(input);
      return resources;
    });
  }

  /** Re-issue declarations with current source evidence, never the active
   * object graph. Paired files do not need a script grant unless module
   * input actually changed. Independent observations are still rebased. */
  private tryRenewResources(
    locus: AureliaAppAnalysisPhaseLocus,
    previous: AureliaAppWorldPreTemplateEmission,
    app: StaticProjectEvaluationResult,
    tooling: StaticProjectEvaluationResult,
    deferSpelling: boolean,
  ) {
    const current = this.project.inputGeneration;
    if (current === previous.project.inputGeneration || this.support.buildCompilerTarget != null
      || !previous.resources.canRenew
      || previous.project.observedRevision !== this.project.observedRevision
      || previous.nominatedEntry || this.nominatedEntry
      || previous.conventionTransformAdmissions.length || this.conventionTransformAdmissions.length
      || previous.conventionToolingEvaluationGeneration !== this.conventionToolingEvaluation.generation
      || previous.typeSystemGeneration !== this.typeSystemProject
      || previous.framework.profile !== this.frameworkProfile
      || previous.packageCapture.deferSpelling !== deferSpelling) return null;
    const prior = this.publication.previousChildReads(locus);
    if (!prior || !prior.includes(previous.evaluationGeneration)) return null;
    const updates: { before: ComputationRead; after: ComputationRead }[] = [];
    const imported = new Set<string>();
    const allowed = new Map<ts.SourceFile, ts.SourceFile>();
    if (previous.evaluationGeneration !== this.evaluationGeneration) {
      const grant = this.evaluationGeneration.readHtmlRenewal(previous.evaluationGeneration);
      if (!grant) return null;
      for (const { before, after } of grant) {
        allowed.set(before, after);
        imported.add(canonicalTypeSystemPath(after.fileName));
      }
      updates.push({ before: previous.evaluationGeneration, after: this.evaluationGeneration });
    }
    if (previous.evaluation.sources.length !== app.sources.length || app.sources.some((source, i) => {
      const old = previous.evaluation.sources[i]!;
      return old.moduleKey !== source.moduleKey || old.admission.addressHandle !== source.admission.addressHandle
        || old.sourceFile !== source.sourceFile && (!old.sourceFile || allowed.get(old.sourceFile) !== source.sourceFile);
    })) return null;

    const scope = current.createReadScope('app-resource-renewal');
    const changed = new Set<string>();
    const before = new Map<string, ComputationRead>();
    for (const input of prior) {
      if (!(input instanceof SemanticRuntimeProjectInputRead)) continue;
      const d = input.descriptor;
      if (d.kind !== SemanticRuntimeProjectInputReadKind.FileContent || !d.fileName.endsWith('.html')) continue;
      const text = scope.host.readFile(d.fileName);
      if (text === input.value) continue;
      if (text == null || typeof input.value !== 'string') return null;
      changed.add(canonicalTypeSystemPath(d.fileName));
      before.set(input.readKey, input);
    }
    if (!changed.size || [...imported].some(file => !changed.has(file))) return null;
    const capture = previous.packageCapture;
    const packages = this.capturePackages(app, tooling, capture.factories, capture.webpack, deferSpelling);
    if (packages.graph !== capture.graph) return null;
    // Callable rebinding can evaluate. Never fall through to a second
    // activation in a fork already touched by an unsuccessful replay.
    const reject = () => {
      if (previous.resources.activeConsumers || previous.resources.callableBindings.readBindings().length) throw new NeedsFreshDeclarationPass();
      return null;
    };
    const result = current.withReadScope(scope, () => renewTemplateDefinitions(previous.resources, this.project, changed, {
      store: this.store, publication: this.publication, evaluation: app, typeSystem: this.typeSystem,
    }));
    if (!result) return reject();
    const seen = new Map(prior.map(input => [input.readKey, input.observedRevision]));
    for (const next of scope.readRegisteredInputs()) {
      const old = before.get(next.readKey);
      if (old) updates.push({ before: old, after: next });
      else if (seen.get(next.readKey) !== next.observedRevision) return reject();
    }
    const replacements = new KernelPublicationPlan(
      new KernelStoreBatch(result.records, 'renewed-template-definitions'),
      result.definitions.map(definition => publishProductDetail(
        ResourceProductDetails.Definition, definition.productHandle!, definition,
      )),
    );
    for (const read of this.upstreamReads) this.publication.observe(read);
    if (!this.publication.tryReissueChild(locus, replacements, updates, [],
      read => current.rebaseComputationRead(read))) return reject();
    return { resources: result.resources, packages };
  }

  /** Package resolution owns different dependencies from the values
   * exported by an evaluated module. Recheck exact physical reads here;
   * consumers still select the graph from current registration evidence. */
  private capturePackages(
    app: StaticProjectEvaluationResult,
    tooling: StaticProjectEvaluationResult,
    factories: readonly ts.Node[],
    webpack: ts.SourceFile | undefined,
    deferSpelling: boolean,
  ): PackageCapture {
    const generation = this.project.inputGeneration;
    const previous = this.ownership?.preTemplate ?? this.incumbent?.preTemplate;
    const prior = previous?.packageCapture;
    if (previous && prior && previous.typeSystemGeneration === this.typeSystemProject
      && previous.conventionToolingEvaluationGeneration === this.conventionToolingEvaluation.generation
      && previous.project.observedRevision === this.project.observedRevision
      && prior.deferSpelling === deferSpelling && prior.webpack === webpack
      && prior.factories.length === factories.length
      && prior.factories.every((f, index) => f === factories[index])
      && sameFrameworkImporters(previous.evaluation, app)) {
      const current: SemanticRuntimeProjectInputRead[] = [];
      for (const read of prior.inputs) {
        const next = generation.tryRebaseRead(read);
        if (!next) break;
        current.push(next);
      }
      if (current.length === prior.inputs.length) return { ...prior, inputs: current };
    }
    const scope = generation.createReadScope('framework-package-graph');
    const graph = generation.withReadScope(scope, () => new FrameworkPackageGraph(
      this.typeSystem, app, tooling, scope, factories, webpack, deferSpelling,
    ));
    return { graph, inputs: scope.readRegisteredInputs(), factories, webpack, deferSpelling };
  }

  private recognizeResources(
    evaluation: StaticProjectEvaluationResult,
    typeSystem: TypeSystemProject,
    selectConventionRules: ConventionRuleSelector | undefined,
    packages: () => FrameworkPackageGraph,
    inputs: SemanticRuntimeInputReadScope,
  ): ResourceRecognitionProjectResult {
    return this.measure('resource-recognition', () =>
      new ResourceRecognitionProjectPass().recognizeAndEmit(
        this.store,
        this.project,
        evaluation,
        this.conventionToolingEvaluation,
        typeSystem,
        this.publication,
        this.conventionTransformAdmissions,
        selectConventionRules,
        this.support.buildCompilerTarget == null ? remaps => resourceMetadataForSource(
          packages(), typeSystem, inputs, this.frameworkProfile, this.project.projectConfiguration.frameworkProfile, remaps,
        ) : undefined,
      )
    );
  }

  private indexResources(resources: ResourceRecognitionProjectResult): ResourceDefinitionIndex {
    return this.measure('resource-index', () =>
      ResourceDefinitionIndex.fromProject(resources)
    );
  }

  private materializeResourceDefinitionApiIssues(
    typeSystem: TypeSystemProject,
    resources: ResourceRecognitionProjectResult,
  ): void {
    this.measure('resource-definition-api-issues', () =>
      new ResourceDefinitionApiIssueMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        resources.readDefinitions(),
      )
    );
  }

  private materializeScopeApiIssues(
    typeSystem: TypeSystemProject,
  ): void {
    this.measure('scope-api-issues', () =>
      new ScopeApiIssueMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
      )
    );
  }

  private recognizeRouteConfigs(
    evaluation: StaticProjectEvaluationResult,
    typeSystem: TypeSystemProject,
    resourceIndex: ResourceDefinitionIndex,
  ): RouteConfigRecognitionProjectResult {
    return this.measure('route-config-recognition', () =>
      new RouteConfigRecognitionProjectPass().recognizeAndEmit(
        this.publication,
        this.project,
        evaluation,
        resourceIndex,
        typeSystem,
      )
    );
  }

  private recognizeConfiguration(
    evaluation: StaticProjectEvaluationResult,
    typeSystem: TypeSystemProject,
    resourceIndex: ResourceDefinitionIndex,
  ): ConfigurationRecognitionProjectResult {
    return this.measure('configuration-recognition', () =>
      new ConfigurationRecognitionProjectPass().recognizeAndEmit(
        this.store,
        this.project,
        resourceIndex,
        evaluation,
        typeSystem,
        this.publication,
      )
    );
  }

  private convergeRouteConfigs(
    contributions: RouteConfigRecognitionProjectResult,
    resourceIndex: ResourceDefinitionIndex,
    configuration: ConfigurationRecognitionProjectResult,
    routerOptions: RouterOptionsMaterializationProjectResult,
  ): RouteConfigConvergenceProjectResult {
    return this.measure('route-config-convergence', () =>
      new RouteConfigConvergenceProjectPass().convergeAndEmit(
        this.publication,
        this.project,
        contributions,
        resourceIndex,
        configuration,
        routerOptions,
      )
    );
  }

  private materializeRouterOptions(
    configuration: ConfigurationRecognitionProjectResult,
    appWorld: AureliaAppWorldEmission,
  ): RouterOptionsMaterializationProjectResult {
    return this.measure('router-options-materialization', () =>
      new RouterOptionsMaterializationProjectPass().materializeAndEmit(
        this.publication,
        this.project,
        configuration,
        appWorld.diWorld,
        this.typeSystem,
        this.frameworkProfile,
        appWorld.framework?.packagesByRoot,
      )
    );
  }

  private materializeRouteContexts(
    routes: RouteConfigConvergenceProjectResult,
    routerOptions: RouterOptionsMaterializationProjectResult,
    configuration: ConfigurationRecognitionProjectResult,
    lifecycle: Pick<AureliaAppWorldPreTemplateEmission, 'typeSystem' | 'evaluation' | 'resources' | 'appWorld'>,
  ): RouteConfigContextMaterializationProjectResult {
    return this.measure('route-context-materialization', () =>
      new RouteConfigContextMaterializationProjectPass().materializeAndEmit(
        this.publication,
        this.project,
        routes,
        routerOptions,
        configuration,
        lifecycle,
      )
    );
  }

  private materializeRouteRecognizer(
    routeContexts: RouteConfigContextMaterializationProjectResult,
  ): RouteRecognizerMaterializationProjectResult {
    return this.measure('route-recognizer-materialization', () =>
      new RouteRecognizerMaterializationProjectPass().materializeAndEmit(
        this.publication,
        this.project,
        routeContexts,
      )
    );
  }

  private materializeRouteContextParameterReads(
    typeSystem: TypeSystemProject,
    resourceIndex: ResourceDefinitionIndex,
    routes: RouteConfigConvergenceProjectResult,
    routeRecognizer: RouteRecognizerMaterializationProjectResult,
  ): RouteContextParameterReadProjectResult {
    return this.measure('route-context-parameter-reads', () =>
      new RouteContextParameterReadMaterializer().materializeAndEmit(
        this.publication,
        this.project,
        typeSystem,
        resourceIndex,
        routes,
        routeRecognizer,
      )
    );
  }

  private materializeConfigurationOptionShapeIssues(
    configuration: ConfigurationRecognitionProjectResult,
  ): void {
    this.measure('configuration-option-shape-issues', () =>
      new ConfigurationOptionShapeIssueMaterializer(this.store, this.publication)
        .materializeAndEmit(configuration)
    );
  }

  private materializeI18nTranslationCatalog(
    configuration: ConfigurationRecognitionProjectResult,
  ): I18nTranslationCatalogProjectResult {
    return this.measure('i18n-translation-catalog', () =>
      new I18nTranslationCatalogMaterializationProjectPass().materializeAndEmit(
        this.store,
        configuration,
        this.publication,
      )
    );
  }

  private materializeStateBase(
    configuration: ConfigurationRecognitionProjectResult,
    appWorld: AureliaAppWorldEmission,
    typeSystem: TypeSystemProject,
    registrationCalls: ReadonlySet<ts.Node>,
  ): StateProjectResult {
    const stores = this.materializeStateStoreConfigurations(configuration, appWorld, typeSystem);
    const sourceIssues = this.materializeStateSourceIssues(typeSystem, registrationCalls);
    const getterBindings = this.materializeStateGetterBindings(stores, typeSystem);
    return new StateProjectResult(
      stores.stores,
      getterBindings.bindings,
      [
        ...stores.issues,
        ...sourceIssues.issues,
      ],
      stores.storeVisibility,
    );
  }

  private materializeStateStoreLookupIssues(
    state: StateProjectResult,
    templates: TemplateCompilationProjectEmission,
    typeSystem: TypeSystemProject,
  ): StateProjectResult {
    const lookupIssues = this.measure('state-store-lookup-issues', () =>
      new StateStoreLookupIssueMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        state.readStoreVisibility(),
        templates,
      )
    );
    return new StateProjectResult(
      state.stores,
      state.getterBindings,
      [
        ...state.issues,
        ...lookupIssues.issues,
      ],
      state.storeVisibility,
    );
  }

  private materializeStateStoreConfigurations(
    configuration: ConfigurationRecognitionProjectResult,
    appWorld: AureliaAppWorldEmission,
    typeSystem: TypeSystemProject,
  ): StateProjectResult {
    return this.measure('state-store-materialization', () =>
      new StateStoreConfigurationMaterializationProjectPass().materializeAndEmit(
        this.store,
        configuration,
        appWorld.diWorld,
        typeSystem,
        this.publication,
      )
    );
  }

  private materializeStateSourceIssues(
    typeSystem: TypeSystemProject,
    registrationCalls: ReadonlySet<ts.Node>,
  ): StateSourceIssueProjectResult {
    return this.measure('state-source-issues', () =>
      mergeStateSourceIssueProjectResults([
        new FromStateDecoratorIssueMaterializer(this.store, this.publication)
          .materializeAndEmit(this.project, typeSystem),
        new WithStoreAfterRegistrationIssueMaterializer(this.store, this.publication)
          .materializeAndEmit(this.project, typeSystem, registrationCalls),
      ])
    );
  }

  private materializeStateGetterBindings(
    state: StateProjectResult,
    typeSystem: TypeSystemProject,
  ) {
    return this.measure('state-getter-binding-materialization', () =>
      new StateGetterBindingMaterializationProjectPass().materializeAndEmit(
        this.store,
        this.project,
        typeSystem,
        state.readStoreVisibility().defaultSelection(),
        this.publication,
      )
    );
  }

  private recognizeSourceApiRoots(
    typeSystem: TypeSystemProject,
    configuration: ConfigurationRecognitionProjectResult,
  ): AureliaSourceApiRootFacts {
    return this.measure('source-api-root-recognition', () =>
      AureliaSourceApiRootFacts.read(this.project, typeSystem, {
        appTaskCallbackRoots: readAppTaskCallbackRoots(configuration, typeSystem),
      })
    );
  }

  private materializeFrameworkServiceRoots(
    typeSystem: TypeSystemProject,
    sourceApiRoots: AureliaSourceApiRootFacts,
    classDependencies: DiClassDependencyProjectView,
  ): FrameworkServiceRootMaterializationResult {
    return this.measure('framework-service-roots', () =>
      new FrameworkServiceRootMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        sourceApiRoots,
        classDependencies,
      )
    );
  }

  private enrichFrameworkServiceRoots(
    serviceRoots: FrameworkServiceRootMaterializationResult,
    containerChainFacts: DiContainerChainFacts,
  ): FrameworkServiceRootEnrichmentProjectResult {
    return this.measure('framework-service-root-enrichment', () =>
      new FrameworkServiceRootEnrichmentMaterializer(this.store, this.publication).materializeAndEmit(
        this.project.projectKey,
        serviceRoots.readRoots(),
        containerChainFacts,
      )
    );
  }

  private materializeValidationSourceIssues(
    typeSystem: TypeSystemProject,
    configuration: ConfigurationRecognitionProjectResult,
    sourceApiRoots: AureliaSourceApiRootFacts,
  ): ValidationSourceIssueProjectResult {
    return this.measure('validation-source-issues', () =>
      new ValidationSourceIssueMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        configuration,
        sourceApiRoots,
      )
    );
  }

  private materializeFetchClientSourceIssues(
    typeSystem: TypeSystemProject,
    sourceApiRoots: AureliaSourceApiRootFacts,
  ): FetchClientSourceIssueProjectResult {
    return this.measure('fetch-client-source-issues', () =>
      new FetchClientSourceIssueMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        sourceApiRoots,
      )
    );
  }

  private materializeDialogSourceIssues(
    typeSystem: TypeSystemProject,
    sourceApiRoots: AureliaSourceApiRootFacts,
    registrationCalls: ReadonlySet<ts.Node>,
  ): DialogSourceIssueProjectResult {
    return this.measure('dialog-source-issues', () =>
      new DialogSourceIssueMaterializer(this.store, this.publication).materializeAndEmit(
        this.project,
        typeSystem,
        sourceApiRoots,
        registrationCalls,
      )
    );
  }

  private composeAppWorld(
    configuration: ConfigurationRecognitionProjectResult,
    resources: ResourceRecognitionProjectResult,
    resourceIndex: ResourceDefinitionIndex,
    typeSystem: TypeSystemProject,
    framework: AppFrameworkContexts,
  ): AureliaAppWorldEmission {
    return this.measure('app-world-composition', () =>
      new AureliaAppWorldComposer(this.store, this.publication, this.support, framework)
        .construct(
          configuration,
          resourceIndex,
          resources.callableBindings,
          this.evaluationGeneration,
          typeSystem,
          this.project,
        )
    );
  }

  private materializeRouteRuntimeTopology(
    routeContexts: RouteConfigContextMaterializationProjectResult,
    templates: TemplateCompilationProjectEmission,
    bindingSourceValues: RuntimeBindingSourceValueEvaluator,
  ): RouteRuntimeTopologyProjectResult {
    return this.measure('route-runtime-topology', () =>
      new RouteRuntimeTopologyProjectPass(this.store, this.publication).materializeAndEmit(
        this.project,
        routeContexts,
        templates,
        bindingSourceValues,
      )
    );
  }

  private materializeRouteInstructions(
    resourceIndex: ResourceDefinitionIndex,
    routerOptions: RouterOptionsMaterializationProjectResult,
    routeContexts: RouteConfigContextMaterializationProjectResult,
    routeRecognizer: RouteRecognizerMaterializationProjectResult,
    routeRuntimeTopology: RouteRuntimeTopologyProjectResult,
    templates: TemplateCompilationProjectEmission,
    bindingSourceValues: RuntimeBindingSourceValueEvaluator,
  ): RouteInstructionMaterializationProjectResult {
    return this.measure('route-instruction-materialization', () =>
      new RouteInstructionMaterializationProjectPass().materializeAndEmit(
        this.publication,
        this.project,
        routeContexts,
        routeRecognizer,
        routeRuntimeTopology,
        templates,
        routerOptions,
        resourceIndex,
        bindingSourceValues,
      )
    );
  }

  private materializeRouteRecognition(
    routeContexts: RouteConfigContextMaterializationProjectResult,
    routeRuntimeTopology: RouteRuntimeTopologyProjectResult,
    routeRecognizer: RouteRecognizerMaterializationProjectResult,
    routeInstructions: RouteInstructionMaterializationProjectResult,
  ): RouteRecognitionMaterializationProjectResult {
    return this.measure('route-recognition-materialization', () =>
      new RouteRecognitionMaterializationProjectPass().materializeAndEmit(
        this.publication,
        this.project,
        routeContexts,
        routeRuntimeTopology,
        routeRecognizer,
        routeInstructions,
      )
    );
  }

  private materializeRouteTree(
    routerOptions: RouterOptionsMaterializationProjectResult,
    routeContexts: RouteConfigContextMaterializationProjectResult,
    routeRuntimeTopology: RouteRuntimeTopologyProjectResult,
    routeRecognizer: RouteRecognizerMaterializationProjectResult,
    routeInstructions: RouteInstructionMaterializationProjectResult,
    routeRecognition: RouteRecognitionMaterializationProjectResult,
  ): RouteTreeMaterializationProjectResult {
    return this.measure('route-tree-materialization', () =>
      new RouteTreeMaterializationProjectPass().materializeAndEmit(
        this.publication,
        this.project,
        routeContexts,
        routeRuntimeTopology,
        routeRecognizer,
        routeInstructions,
        routeRecognition,
        routerOptions,
      )
    );
  }

  private materializeRouteComponentAgents(
    routeRuntimeTopology: RouteRuntimeTopologyProjectResult,
    routeTree: RouteTreeMaterializationProjectResult,
    templates: TemplateCompilationProjectEmission,
    typeSystem: TypeSystemProject,
  ): RouteComponentAgentMaterializationProjectResult {
    return this.measure('route-component-agent-materialization', () =>
      new RouteComponentAgentMaterializationProjectPass(this.store, this.publication).materializeAndEmit(
        this.project,
        routeRuntimeTopology,
        routeTree,
        templates,
        typeSystem,
      )
    );
  }

  private profile(): AureliaAppWorldProjectProfile {
    return {
      inquiryProfile: this.telemetry.inquiryProfile,
      totalMilliseconds: performance.now() - this.started,
      phases: this.phases,
      evaluationAcquisitions: this.evaluationAcquisitions,
      typeSystemAcquisition: this.typeSystemAcquisition,
    };
  }

  private measure<TValue>(
    name: AureliaAppWorldProjectPhaseName,
    read: () => TValue,
  ): TValue {
    return measureAppWorldProjectPhase(this.phases, name, this.publication, this.telemetry, read);
  }
}

function templateRuntimeChildContainers(
  templates: TemplateCompilationProjectEmission,
): readonly Container[] {
  return uniqueContainers([
    ...templates.resources,
    ...templates.authoringResources,
  ].flatMap((resource) => resource.runtimeAnalysis.readRuntimeChildContainers()));
}

function uniqueContainers(containers: readonly Container[]): readonly Container[] {
  return [...new Map(containers.map((container) => [container.identityHandle, container])).values()];
}

function measureAppWorldProjectPhase<TValue>(
  phases: AureliaAppWorldProjectPhaseTiming[],
  name: AureliaAppWorldProjectPhaseName,
  kernel: KernelTelemetryReadView,
  telemetry: NormalizedSemanticRuntimeTelemetryOptions,
  read: () => TValue,
): TValue {
  return measureSemanticRuntimePhase(phases, name, kernel, telemetry, read);
}

// An actual target accessor, not a source getter read, requests a member
// through ObserverLocator. Refuse the uncommitted attempt at that point.
export class NeedsObserverSources extends Error {}

export class NeedsFreshDeclarationPass extends Error {}
