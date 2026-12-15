import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BootProjectInput, ProjectBootFrame, WorkspaceBootFrame } from '../boot/frames.js';
import { bootWorkspace, bootWorkspaceFromSourceWorld } from '../boot/boot-workspace.js';
import type { ResolvedSemanticSourceWorld } from '../boot/source-world.js';
import {
  readSemanticProjectShape,
  SemanticProjectShapeKind,
  type SemanticProjectShape,
} from '../boot/project-shape.js';
import { safeIsDirectory } from '../boot/host-files.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputRead,
  type SemanticRuntimeProjectInputGeneration,
  type SemanticRuntimeProjectInputReadScope,
} from '../kernel/project-input.js';
import { SourceFileRole } from '../kernel/address.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import { externalizeSourceFileRole } from '../kernel/source-classification.js';
import {
  projectOwnsTemplateEditSourceFile,
  readableUnownedProjectSourceIdentities,
  semanticSourceReferenceHostPath,
  workspaceSourcePathForHostPath,
  type ProjectReadableSourceIdentity,
  type ProjectSourceIdentity,
  type ProjectSourcePathResolution,
} from '../boot/source-ownership.js';
import {
  canonicalTypeSystemPath,
  sameTypeSystemSourcePath,
} from '../type-system/source-file-path.js';
import { normalizeSemanticRuntimeOptions } from './workspace-descriptor.js';
import {
  KernelStore,
  type KernelStoreDisposalSummary,
  type KernelStoreLifetimeMarker,
} from '../kernel/store.js';
import {
  computationCommitCurrentnessError,
  ComputationCommitState,
  ComputationLifecycleRegistry,
  ComputationReadValidationScope,
  type ComputationGenerationReference,
} from '../kernel/computation-lifecycle.js';
import { isSemanticRuntimeAnalysisCurrentnessError } from '../kernel/analysis-currentness.js';
import { FrameworkSupportAuthority } from '../framework/framework-support-authority.js';
import {
  SEMANTIC_FRAMEWORK_TARGETS,
  type SemanticFrameworkProfile,
  type SemanticFrameworkSelection,
} from '../framework/versions.js';
import {
  frameworkSelectionIsOpen, projectFrameworkReport,
  type SemanticFrameworkReport, type SemanticFrameworkReportRequest,
} from './framework-report.js';
import { routerFrameworkObservations } from './router-comparison.js';
import { RouterMigrationSiteIndex } from './router-migration-sites.js';
import { collectRouterMigrationRows, type RouterMigrationSiteEvidence } from '../router/migration.js';
import { inspectMigrationSite, verifyMigrationChange } from '../router/migration-edit.js';
import { migrationEditProblem, migrationEditResult, migrationTrialProject } from './router-migration-edit.js';
import type {
  SemanticRouterMigrationEdit, SemanticRouterMigrationEditRequest, SemanticRouterMigrationEditResult,
  SemanticRouterMigrationRequest, SemanticRouterMigrationResult, SemanticRouterMigrationRow,
  SemanticRouterMigrationSitesRequest, SemanticRouterMigrationSitesResult,
} from './router-migration.js';
import {
  captureMigrationRequest, migrationSelectorKey, migrationSourceCoverage, RouterMigrationCache, RouterMigrationInventory,
} from './router-migration-inventory.js';
import {
  normalizeResourceConventionTransformAdmissions,
  resourceConventionToolingEvaluationProfile,
  resourceConventionTransformAdmissionsIdentityKey,
  type NormalizedResourceConventionTransformAdmission,
} from '../resources/resource-convention-transform-admission.js';
import { projectViteBuildProfile } from '../resources/vite-build-profile.js';
import type { SemanticBuildProfile, SemanticBuildProfileRequest } from './build-profile.js';
import { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  AureliaAppWorldProjectComputationService,
  type AureliaAppWorldProjectGeneration,
} from '../configuration/app-analysis-computation.js';
import {
  aureliaAppProjectEvaluationProfile,
} from '../configuration/aurelia-project-evaluation.js';
import {
  SemanticAppAnalysisDepth,
  SemanticApplicationEntrypointPolicy,
  SemanticTemplateAnalysisBreadth,
  normalizeSemanticAppAnalysisDepth,
  normalizeSemanticApplicationEntrypointPolicy,
  normalizeSemanticTemplateAnalysisBreadth,
  semanticAppAnalysisDepthSatisfies,
} from '../configuration/app-analysis.js';
import { isSemanticApplicationEntrypointSelectionRequiredError } from '../configuration/application-entrypoint-preflight.js';
import {
  normalizeSemanticAppNominatedEntry,
  SemanticAppEntryActivationError,
  type NormalizedSemanticAppNominatedEntry,
} from '../configuration/nominated-app-entry.js';
import {
  StaticProjectEvaluationComputationService,
  type StaticProjectEvaluationAccess,
  type StaticProjectEvaluationResult,
} from '../evaluation/project-evaluation.js';
import {
  clearTypeSystemCompilerHostSourceFileCache,
  readTypeSystemCompilerHostSourceFileCacheOverview,
  type TypeSystemCompilerHostSourceFileCacheClearSummary,
} from '../type-system/project.js';
import { TypeSystemProjectComputationService } from '../type-system/project-computation.js';
import type { TemplateResourceCompilationEmission } from '../template/template-compilation-project-pass.js';
import { CustomElementDefinition } from '../resources/custom-element-definition.js';
import type { FullResourceDefinition } from '../resources/resource-definition.js';
import {
  templateCompilerCompileState,
  TemplateCompilerCompileState,
} from '../template/compiler-world.js';
import type {
  CheckerExpressionTypeEvaluationCacheStats,
} from '../type-system/expression-type-evaluation.js';
import {
  readSemanticApplicationTopology,
  readSemanticApplicationTopologySummary,
  readSemanticTemplateDocumentOwnership,
  type SemanticApplicationTopologyResult,
  type SemanticTemplateDocumentOwnershipResult,
} from './app-topology.js';
import {
  readSemanticAppSummary,
  sourceRoleCounts,
} from './app-summary.js';
import {
  readSemanticSourceFiles,
} from './source-files.js';
import {
  readSemanticUnresolvedModules,
} from './unresolved-modules.js';
import {
  answerAppWorldFreeQuery,
  answerRuntimeStaticAppQuery,
} from './app-world-free-queries.js';
import {
  readSemanticAppOverview,
} from './app-overview.js';
import {
  readSemanticAppQueryCatalogRows,
  readSemanticAppQueryCatalog,
  semanticAppQueryCatalogShape,
  semanticAppQueryCatalogRow,
  unsupportedSemanticAppQuerySelectorFields,
} from './app-query-catalog.js';
import {
  answerSemanticRuntimeAppBuilderQuery,
  answerSemanticRuntimeAppBuilderQueryCatalog,
  semanticRuntimeAppBuilderQueryCatalogKey,
  semanticRuntimeAppBuilderQueryKey,
  SemanticRuntimeAppBuilderQueryKind,
  type SemanticRuntimeAppBuilderQueryCatalogRequest,
  type SemanticRuntimeAppBuilderQueryCatalogResult,
  type SemanticRuntimeAppBuilderQueryRequest,
  type SemanticRuntimeAppBuilderQueryResult,
} from './app-builder.js';
import {
  projectSemanticAppQueryBatchContinuations,
  projectSemanticAppQueryContinuations,
  withSemanticAppQueryContinuations,
} from './app-query-continuations.js';
import {
  filterSemanticRuntimeAppBuilderQueryContinuations,
  withSemanticRuntimeAppBuilderQueryContinuations,
} from './app-builder-continuations.js';
import {
  semanticAppQueryEpochKeys,
  semanticAppQueryKey,
  semanticAppQueryLocusKey,
  semanticAppQueryPageScope,
  semanticAppQueryRequestKey,
  semanticAppProjectEpochKey,
  semanticAppProjectInputEpochKey,
  semanticAppSourceEpochKey,
  semanticAuthoredSourceOwnershipKey,
  semanticNativeProjectConfigurationsKey,
  semanticProjectConfigurationEpochKey,
  semanticProjectConfigurationDiagnosticsKey,
  semanticRuntimeAppWorldFreeQueryBatchKey,
  semanticRuntimeAppWorldFreeQueryKey,
  semanticRuntimeAppQueryCatalogKey,
  semanticRuntimeRoutedAppQueryBatchEpochKeys,
  semanticRuntimeRoutedAppQueryBatchKey,
  semanticRuntimeRoutedAppQueryBatchLocusKey,
  semanticRuntimeRoutedAppQueryEpochKeys,
  semanticRuntimeRoutedAppQueryKey,
  semanticRuntimeSummaryKey,
  semanticRuntimePreAppWorldQueryBatchKey,
  semanticRuntimeStaticAppQueryKey,
  semanticRuntimeWorkspaceEpochKey,
  semanticRuntimeWorkspaceLocusKey,
} from './app-query-identity.js';
import {
  appQueryBatchAuthoringTemplateSourceFiles,
  appQueryBatchNeedsAuthoringTemplates,
  appQueryBatchSourceFilePath,
  appQueryBatchSourceFilePaths,
  appQueryNeedsAuthoringTemplates,
  appQueryNeedsReferenceFamily,
  appQuerySourceFilePath,
  appQuerySourceFilePaths,
  defaultInquiryProfileForRoutedAppQuery,
  defaultInquiryProfileForRoutedAppQueryBatch,
  isAppWorldFreeAppQuery,
  isRuntimeStaticAppQuery,
  routedAppQueryBatchAnalysisDepth,
  routedAppQueryBatchTemplateAnalysisBreadth,
  routedAppQueryAnalysisDepth,
  routedAppQueryTemplateAnalysisBreadth,
  semanticAppQueryBatchMaterializationPolicy,
  semanticAppQueryMaterializationPolicy,
  semanticRuntimeQueryClaimDisposalStrategy,
  assertCompatibleRoutedAppRetention,
  shouldDisposeAppAfterRoutedQuery,
  typeSystemDependencyCacheClearPolicyForRoutedQuery,
} from './app-query-policy.js';
import {
  QueryClaimGraph,
  type QueryClaimAnswerDisposalCollector,
  type QueryClaimAnswerDisposalSummary,
  type QueryClaimAnswerLease,
  type QueryClaimProvisionalAnswerHandle,
} from '../inquiry/query-claim-graph.js';
import {
  InquiryContinuationKind,
} from '../inquiry/answer.js';
import {
  InquiryContinuationCost,
  InquiryContinuationEpochDependency,
  InquiryContinuationIntent,
  InquirySourceRequirement,
} from '../inquiry/continuation-intent.js';
import {
  queryClaimDisposalPolicy,
  queryClaimRetentionPolicyForProfile,
  QueryClaimDisposalReason,
  QueryClaimRetentionKind,
  type QueryClaimDisposalPolicy,
  type SemanticQueryMaterializationPolicy,
} from '../inquiry/query-claim-policy.js';
import {
  DEFAULT_SEMANTIC_RUNTIME_INQUIRY_PROFILE,
  normalizeSemanticRuntimeInquiryProfile,
  type SemanticRuntimeInquiryProfile,
} from '../telemetry/inquiry-profile.js';
import {
  formatSemanticRuntimeBytes,
  readSemanticRuntimeMemorySample,
  type SemanticRuntimeMemoryDelta,
} from '../telemetry/memory.js';
import {
  AuthoredSourceTextCache,
  authoredSourcePositionForOffset,
} from '../kernel/authored-source-text.js';
import {
  readBindingDataFlowRows,
  readBindingDataFlowSummary,
  readBindingObservedDependencySummary,
  readBindingObservedDependencyRows,
  readBindingBehaviorApplicationRows,
  readBindingSourceOperationRows,
  readBindingTargetAccessRows,
  readValueConverterApplicationRows,
  readBindingValueChannelSummary,
  readBindingValueChannelRows,
  readRuntimeExpressionAccessUseRows,
  readTargetOperationRows,
} from './binding-projections.js';
import {
  readControlUseInventoryRows,
} from './control-use-projections.js';
import {
  readRuntimeControllerRows,
  readRuntimeWatcherObservedDependencyRows,
  readRuntimeWatcherRows,
} from './controller-projections.js';
import {
  readRuntimeCompositionRows,
} from './composition-projections.js';
import {
  readTemplateContentProjectionRows,
} from './content-projection-rows.js';
import {
  appDiagnosticRows,
  appDiagnosticSummaryRows,
  diagnosticCoverageNotice,
} from './app-diagnostics.js';
import {
  appDiagnosticPresentation,
} from './diagnostic-presentation.js';
import {
  readSemanticTypeScriptDiagnosticRows,
  readSemanticTypeScriptDiagnostics,
  readSemanticTypeScriptDiagnosticSummary,
} from './typescript-diagnostics.js';
import {
  semanticTypeScriptEnvironmentDisplayText,
  semanticTypeScriptEnvironmentFromProfile,
  semanticTypeScriptEnvironmentSummary,
} from './typescript-environment.js';
import {
  readConfigurationIssueRows,
} from './configuration-projections.js';
import {
  readDiIssueRows,
} from './di-projections.js';
import {
  readEvaluationIssueRows,
} from './evaluation-projections.js';
import {
  readComputedObservationDefinitionRows,
  readComputedObserverObservedDependencyRows,
  readComputedObserverSourceRows,
  readObservationIssueRows,
  readProxyObservableEscapeRows,
  readRuntimeEffectObservedDependencyRows,
  readRuntimeEffectRows,
} from './observation-projections.js';
import {
  openSeamClusterKey,
  openSeamProjectionFacts,
  openSeamRows,
  openSeamSiteRows,
  openSeamSummaryRows,
  type OpenSeamProjectionFact,
} from './open-seam-projections.js';
import {
  projectSemanticAnalysisLimitations,
} from '../findings/analysis-limitation-projection.js';
import {
  readResourceDefinitionPage,
  readResourceIssueRows,
} from './resource-projections.js';
import {
  readSemanticResourceInventory,
  readSemanticTemplateResourceAvailability,
} from './resource-discovery.js';
import { readSemanticResourceAvailabilityExplanation } from './resource-availability-explanation.js';
import { readAttributeInterpretationExplanation } from './attribute-interpretation-explanation.js';
import {
  readStateGetterBindingRows,
  readStateIssueRows,
  readStateStoreRows,
} from './state-projections.js';
import {
  readI18nTranslationBindingRows,
  readI18nTranslationKeyRows,
} from './i18n-projections.js';
import {
  readValidationIssueRows,
} from './validation-projections.js';
import {
  readFetchClientIssueRows,
} from './fetch-client-projections.js';
import {
  readDialogIssueRows,
} from './dialog-projections.js';
import {
  frameworkCapabilityDemandsDisplayText,
  readFrameworkCapabilityExplanation,
  readFrameworkCapabilityDemandRows,
  readFrameworkCapabilityDemandDiagnosticRows,
} from './framework-projections.js';
import {
  readBindingUncertaintyExplanation,
} from './binding-uncertainty-explanation.js';
import {
  compilerWorldLabel,
  describeAddress,
  describeSourceAnchorHandle,
  semanticExactSourceReference,
  semanticSourceReferenceMatchesFilePath,
  type SemanticSourceReference,
} from './source-reference.js';
import {
  SemanticAppQueryKind,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
  SemanticRuntimeDetail,
  SEMANTIC_TYPE_SYSTEM_DEPENDENCY_CACHE_CLEAR_POLICIES,
  type OpenSemanticAppOptions,
  type SemanticAppDiagnosticsResult,
  type SemanticAppDiagnosticRow,
  type SemanticAppDiagnosticSummaryResult,
  type SemanticAppDiagnosticSummaryRow,
  type SemanticAppOverviewRequest,
  type SemanticAppOverviewCollectionSummary,
  type SemanticAppOverviewResult,
  type SemanticAppQuery,
  type SemanticAppQueryCatalogResult,
  type SemanticAppQueryCatalogRow,
  type SemanticAppQueryCatalogRequest,
  type SemanticRuntimeAppQueryBatchRequest,
  type SemanticRuntimeAppQueryBatchResult,
  type SemanticRuntimeAppQueryRequest,
  type SemanticAppSummary,
  type SemanticRuntimeAnalysisCacheOverviewRequest,
  type SemanticRuntimeAnalysisCacheClearRequest,
  type SemanticRuntimeAnalysisCacheClearResult,
  type SemanticRuntimeAnalysisCacheOverviewResult,
  type SemanticRuntimeProcessTypeSystemCacheClearResult,
  type SemanticRuntimeProcessTypeSystemCacheClearRequest,
  type SemanticRuntimeProcessTypeSystemCacheOverviewRequest,
  type SemanticRuntimeSessionAnalysisCacheClearResult,
  type SemanticRuntimeSessionAnalysisCacheClearRequest,
  type SemanticRuntimeSessionAnalysisCacheOverviewResult,
  type SemanticRuntimeSessionAnalysisCacheOverviewRequest,
  type SemanticRuntimeQueryClaimDisposeRequest,
  type SemanticRuntimeQueryClaimDisposeResult,
  type SemanticRuntimeQueryClaimDisposeProfileSummary,
  type SemanticRuntimeAnswerProfile,
  type SemanticRuntimeAppWorldFreeProfileSummary,
  type SemanticRuntimeRoutedAnswerProfile,
  type SemanticRuntimeCachedAppSummary,
  type SemanticRuntimeCachedAppQueryClaimProfileSummary,
  type SemanticRuntimePhaseTimingSummary,
  type SemanticRuntimeTypeSystemDependencyCacheSummary,
  type SemanticRuntimeTypeSystemProgramSourceFileGroupStats,
  type SemanticTypeSystemDependencyCacheSourceBucket,
  type SemanticTypeSystemDependencyCacheClearPolicy,
  type SemanticBindingDataFlowResult,
  type SemanticBindingDataFlowSummaryResult,
  type SemanticBindingUncertaintyExplanationResult,
  type SemanticAttributeInterpretationExplanationResult,
  type SemanticBindingObservedDependencyResult,
  type SemanticBindingObservedDependencySummaryResult,
  type SemanticBindingBehaviorApplicationResult,
  type SemanticBindingSourceOperationResult,
  type SemanticBindingTargetAccessResult,
  type SemanticBindingTargetOperationResult,
  type SemanticBindingValueChannelResult,
  type SemanticBindingValueChannelSummaryResult,
  type SemanticValueConverterApplicationResult,
  type SemanticControlUseInventoryResult,
  type SemanticAnalysisLimitationsResult,
  type SemanticConfigurationIssuesResult,
  type SemanticDiIssuesResult,
  type SemanticDialogIssuesResult,
  type SemanticEvaluationIssuesResult,
  type SemanticFetchClientIssuesResult,
  type SemanticFrameworkCapabilityDemandsResult,
  type SemanticFrameworkCapabilityExplanationResult,
  type SemanticI18nTranslationBindingsResult,
  type SemanticI18nTranslationKeysResult,
  type SemanticOpenSeamRow,
  type SemanticOpenSeamSiteRow,
  type SemanticOpenSeamSitesResult,
  type SemanticOpenSeamSummaryRow,
  type SemanticOpenSeamSummaryResult,
  type SemanticOpenSeamsResult,
  type SemanticSourceRange,
  type SemanticComputedObservationDefinitionsResult,
  type SemanticComputedObserverObservedDependenciesResult,
  type SemanticComputedObserverSourcesResult,
  type SemanticObservationIssuesResult,
  type SemanticObservedDependencyLocus,
  type SemanticProxyObservableEscapesResult,
  type SemanticRuntimeEffectObservedDependenciesResult,
  type SemanticRuntimeEffectResult,
  type SemanticRuntimeExpressionAccessUseResult,
  type SemanticResourceDefinitionsResult,
  type SemanticResourceInventoryResult,
  type SemanticResourceAvailabilityExplanationResult,
  type SemanticResourceIssuesResult,
  type SemanticResourceVisibilityResult,
  type SemanticResourceVisibilityRow,
  type SemanticRouterOverviewRequest,
  type SemanticRouterOverviewResult,
  type SemanticRuntimeAnswer,
  type SemanticRuntimeContinuationRow,
  type SemanticRuntimeCompositionResult,
  type SemanticTemplateContentProjectionResult,
  type SemanticRuntimeControllerResult,
  type SemanticRuntimeWatcherObservedDependencyResult,
  type SemanticRuntimeWatcherResult,
  type SemanticRuntimeOptions,
  type SemanticRuntimePageInput,
  type SemanticRuntimePagePolicy,
  type SemanticRuntimeSourceCursorInput,
  type SemanticRuntimeSourceFileInput,
  type SemanticRuntimeSummary,
  type SemanticRuntimeSummaryRequest,
  type SemanticAuthoredSourceOwnershipRequest,
  type SemanticAuthoredSourceOwnershipResult,
  type SemanticNativeProjectConfigurationsRequest,
  type SemanticNativeProjectConfigurationsResult,
  type SemanticProjectConfigurationDiagnosticsRequest,
  type SemanticProjectConfigurationDiagnosticsResult,
  type SemanticSourceFilesResult,
  type SemanticStateIssuesResult,
  type SemanticStateGetterBindingsResult,
  type SemanticStateStoresResult,
  type SemanticValidationIssuesResult,
  type SemanticTemplateCursorQuery,
  type SemanticUnresolvedModulesResult,
  type SemanticTargetOperationResult,
  type SemanticTemplateCompletionResult,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateDiagnosticsQuery,
  type SemanticTemplateDiagnosticsResult,
  type SemanticTemplateResourceAvailabilityResult,
  type SemanticTypeScriptDiagnosticsResult,
  type SemanticTypeScriptDiagnosticSummaryResult,
} from './contracts.js';
import {
  SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND,
  SemanticRuntimeAnalysisLifetimeAuthority,
  SemanticRuntimeAnalysisReceipt,
  SemanticRuntimeAnalysisReceiptBuilder,
  semanticRuntimeAnalysisReceiptFor,
  withSemanticRuntimeAnalysisReceipt,
} from './analysis-receipt.js';
import { SemanticAnswerTransaction } from './analysis-answer-transaction.js';
import type {
  ApplicationFileRole,
} from '../application/topology.js';
import type {
  SemanticRuntimeDetailDensityRow,
  SemanticRuntimeCountRow,
  SemanticRuntimeKernelCountSnapshot,
  SemanticRuntimeKernelDensitySnapshot,
} from '../telemetry/kernel-density.js';
import {
  diffSemanticRuntimeCountRows,
  diffSemanticRuntimeDetailDensityRows,
} from '../telemetry/kernel-density.js';
import {
  answer,
  bindSemanticRuntimePageInput,
  COMPLETE_COLLECTION_ANSWER_OPTIONS,
  includeHandles,
  NON_APPLICABLE_ANSWER_OPTIONS,
  pageRows,
  semanticRuntimePagePolicyReuseKey,
} from './answer-helpers.js';
import { SemanticAppRouteQueries } from './app-route-queries.js';
import { SemanticAppTemplateQueries } from './app-template-queries.js';
import {
  readSemanticRouterOverview,
} from './router-overview.js';
import {
  semanticRouteQueryDescriptorFor,
} from './route-query-registry.js';

/** Create the in-process semantic-runtime API surface. */
export async function createSemanticRuntime(
  options: SemanticRuntimeOptions,
): Promise<SemanticRuntime> {
  return SemanticRuntime.open(options);
}

interface SemanticAppOpenPlan {
  readonly project: ProjectBootFrame;
  /** Private to an isolated interpretation. Public opens always follow the project's active profile. */
  readonly frameworkProfile?: SemanticFrameworkProfile;
  /** Exact shape/selection reads consumed before the reusable query-claim boundary opens. */
  readonly planningReads: readonly SemanticRuntimeProjectInputRead[];
  readonly analysisDepth: SemanticAppAnalysisDepth;
  readonly applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy;
  readonly templateAnalysisBreadth: SemanticTemplateAnalysisBreadth;
  readonly includeAuthoringTemplates: boolean;
  /** Explicitly restricted reference/edit requests must not inherit wider authorization from an earlier read. */
  readonly exactAuthoringScope: boolean;
  readonly includeCompilerOccurrencePrecedents: boolean;
  readonly authoringTemplateSourceFiles: readonly string[];
  readonly authoringTemplateLimit: number | null;
  readonly telemetry: OpenSemanticAppOptions['telemetry'];
  readonly nominatedEntry: NormalizedSemanticAppNominatedEntry | null;
  readonly conventionTransformAdmissions: readonly NormalizedResourceConventionTransformAdmission[];
  readonly conventionTransformAdmissionsIdentityKey: string;
}

/** One completed cache lookup handed only into the synchronous routed-answer transaction that performed it. */
interface SemanticAppCachePreflight {
  readonly plan: SemanticAppOpenPlan;
  readonly cachedApp: SemanticApp | null;
}

interface SemanticRuntimeQueryClaimInput {
  readonly inquiryProfile: SemanticRuntimeInquiryProfile;
  readonly signal?: AbortSignal;
  /** This query borrows temporary app generations, not an epoch owned by the live runtime. */
  readonly isolatedAppEpoch?: boolean;
  readonly queryKind: string;
  readonly queryKey: string;
  readonly responsePolicyKey: string;
  readonly locusKey?: string;
  readonly epochKeys?: readonly string[];
  readonly materializationPolicy: SemanticQueryMaterializationPolicy;
  readonly projectInputGenerations?: readonly SemanticRuntimeProjectInputGeneration[];
  readonly planningReads?: readonly SemanticRuntimeProjectInputRead[];
  readonly readComputationGenerations?: () => readonly ComputationGenerationReference[];
  readonly kernelBoundary?: 'dispose-answer-local' | 'observe-only';
  readonly shouldReuseRetainedAnswer?: () => boolean;
  readonly disposeAnswerSideEffects?: (transaction: SemanticAnswerTransaction) => QueryClaimAnswerDisposalSummary | null;
}

interface SemanticRuntimeStaticCatalogRequest {
  readonly inquiryProfile?: SemanticRuntimeInquiryProfile | `${SemanticRuntimeInquiryProfile}` | null;
}

interface SemanticProjectShapeCacheEntry {
  readonly projectKey: string;
  readonly shape: SemanticProjectShape;
  readonly readScope: SemanticRuntimeProjectInputReadScope;
  readonly reads: readonly SemanticRuntimeProjectInputRead[];
}

/** Wrap a public app-query materializer in the active query-claim and continuation envelope. */
type SemanticAppCurrentQueryAnswerer = <TValue>(
  materialize: () => SemanticRuntimeAnswer<TValue>,
) => SemanticRuntimeAnswer<TValue>;

function answerSemanticAppQuerySelectorProblem(
  query: SemanticAppQuery,
): SemanticRuntimeAnswer<unknown> | null {
  const catalogRow = semanticAppQueryCatalogRow(query.kind as SemanticAppQueryKind);
  const unsupportedFields = unsupportedSemanticAppQuerySelectorFields(query);
  if (unsupportedFields.length === 0) {
    // Reference/edit queries have no file-only interpretation. A missing selector is not
    // the same as a valid cursor at which no symbol happens to be selected.
    if (query.cursor == null && appQueryNeedsReferenceFamily(query)) {
      return answer(
        SemanticRuntimeAnswerResult.Invalid,
        `Semantic app query '${query.kind}' requires a source cursor.`,
        { missingInputs: ['cursor'], catalogRow },
        NON_APPLICABLE_ANSWER_OPTIONS,
      );
    }
    return null;
  }
  const catalogRows = readSemanticAppQueryCatalogRows();
  return answer(
    SemanticRuntimeAnswerResult.Unsupported,
    `Semantic app query '${query.kind}' does not support ${unsupportedFields.join(', ')}; the runtime will not silently drop query selectors.`,
    {
      unsupportedFields,
      catalogRow,
      acceptedQueryKinds: {
        routerComparison: [SemanticAppQueryKind.TemplateCursorInfo],
        sourceFile: catalogRows.filter((row) => row.supportsSourceFile).map((row) => row.queryKind),
        paging: catalogRows.filter((row) => row.supportsPaging).map((row) => row.queryKind),
        detail: catalogRows.filter((row) => row.supportsDetail).map((row) => row.queryKind),
        openSeamFilters: catalogRows.filter((row) => row.supportsOpenSeamFilters).map((row) => row.queryKind),
        observedDependencyLocus: catalogRows
          .filter((row) => row.observedDependencyLocusKinds.length > 0)
          .map((row) => ({
            queryKind: row.queryKind,
            locusKinds: row.observedDependencyLocusKinds,
          })),
        diagnosticProjection: catalogRows.filter((row) => row.supportsDiagnosticProjection).map((row) => row.queryKind),
      },
    },
    NON_APPLICABLE_ANSWER_OPTIONS,
  );
}

/** Booted workspace facade. It owns source admission and app-world opening. */
export class SemanticRuntime {
  private readonly migrationCache = new RouterMigrationCache<RouterMigrationInventory | RouterMigrationSiteIndex>();
  private readonly migrationEditCache = new RouterMigrationCache<{
    projectKey: string; bytes: number; value: SemanticRouterMigrationEditResult;
  }>();
  private readonly appsByCacheKey = new Map<string, SemanticApp>();
  private readonly projectShapesByGenerationKey = new Map<string, SemanticProjectShapeCacheEntry>();
  private readonly queryClaimsByProfile = new Map<SemanticRuntimeInquiryProfile, QueryClaimGraph>();
  private readonly analysisLifetime = new SemanticRuntimeAnalysisLifetimeAuthority();
  private readonly analysisTransactionsByBuilder = new WeakMap<
    SemanticRuntimeAnalysisReceiptBuilder,
    SemanticAnswerTransaction
  >();
  private readonly activeAnalysisTransactions: SemanticAnswerTransaction[] = [];
  private readonly activePlanningReadCollectors: Map<string, SemanticRuntimeProjectInputRead>[] = [];
  private nextAnalysisReadScopeOrdinal = 1;
  private workspaceFrame: WorkspaceBootFrame;
  readonly computationLifecycle: ComputationLifecycleRegistry;
  readonly frameworkSupport: FrameworkSupportAuthority;
  readonly projectEvaluations: StaticProjectEvaluationComputationService;
  readonly typeSystemProjects: TypeSystemProjectComputationService;
  readonly appAnalysisComputations: AureliaAppWorldProjectComputationService;

  private constructor(
    workspace: WorkspaceBootFrame,
  ) {
    this.workspaceFrame = workspace;
    this.computationLifecycle = new ComputationLifecycleRegistry(workspace.store);
    this.frameworkSupport = new FrameworkSupportAuthority(
      workspace.store,
      this.computationLifecycle,
      workspace.semanticWorkspaceKey,
      workspace.rootDir,
    );
    this.frameworkSupport.initializeKnownSupport();
    this.projectEvaluations = new StaticProjectEvaluationComputationService(
      workspace.store,
      this.computationLifecycle,
    );
    this.typeSystemProjects = new TypeSystemProjectComputationService(
      workspace.store,
      this.computationLifecycle,
      this.frameworkSupport,
    );
    this.appAnalysisComputations = new AureliaAppWorldProjectComputationService(
      workspace.store,
      this.computationLifecycle,
      this.frameworkSupport,
      this.projectEvaluations,
      this.typeSystemProjects,
    );
  }

  get workspace(): WorkspaceBootFrame {
    return this.workspaceFrame;
  }

  static async open(options: SemanticRuntimeOptions): Promise<SemanticRuntime> {
    const normalizedOptions = normalizeSemanticRuntimeOptions(options);
    const workspaceRoot = normalizedOptions.workspaceRoot;
    const projectInputAuthority = normalizedOptions.projectInputAuthority ?? new SemanticRuntimeProjectInputAuthority();
    if (!safeIsDirectory(projectInputAuthority.host, workspaceRoot)) {
      throw new Error(`Cannot open semantic-runtime workspace: workspaceRoot '${workspaceRoot}' does not exist or is not a directory.`);
    }
    const projects = normalizedOptions.projects?.map((project): BootProjectInput => ({
      ...project,
      rootDir: path.resolve(workspaceRoot, project.rootDir),
    }));
    for (const project of projects ?? []) {
      if (!safeIsDirectory(projectInputAuthority.host, project.rootDir)) {
        throw new Error(
          `Cannot open semantic-runtime workspace: project rootDir '${project.rootDir}' does not exist or is not a directory.`,
        );
      }
    }
    const workspace = bootWorkspace({
      rootDir: workspaceRoot,
      storeKey: normalizedOptions.storeKey,
      projects,
      projectDiscovery: normalizedOptions.projectDiscovery,
      projectRootHints: normalizedOptions.projectRootHints,
      excludedWorkspaceRoots: normalizedOptions.excludedWorkspaceRoots,
      projectInputAuthority,
    });
    return new SemanticRuntime(workspace);
  }

  /** Open one already-resolved source world without repeating discovery or configuration reads. */
  static async openResolvedSourceWorld(
    sourceWorld: ResolvedSemanticSourceWorld,
    storeKey?: string,
  ): Promise<SemanticRuntime> {
    const { descriptor, projectInputAuthority } = sourceWorld;
    if (!safeIsDirectory(projectInputAuthority.host, descriptor.workspaceRoot)) {
      throw new Error(
        `Cannot open semantic-runtime workspace: workspaceRoot '${descriptor.workspaceRoot}' does not exist or is not a directory.`,
      );
    }
    for (const project of sourceWorld.projects) {
      if (!safeIsDirectory(projectInputAuthority.host, project.rootDir)) {
        throw new Error(
          `Cannot open semantic-runtime workspace: project rootDir '${project.rootDir}' does not exist or is not a directory.`,
        );
      }
    }
    return new SemanticRuntime(bootWorkspaceFromSourceWorld(sourceWorld, storeKey));
  }

  /** Refresh boot-static frames after an equivalent source-world observation without replacing the warm store. */
  rebindEquivalentSourceWorld(sourceWorld: ResolvedSemanticSourceWorld): void {
    const workspace = this.workspaceFrame.forEquivalentSourceWorld(sourceWorld);
    this.rebindProjectShapeCache(workspace);
    this.workspaceFrame = workspace;
  }

  /** @internal Permanently revoke executable answer receipts before this runtime incarnation is retired. */
  retireWorkspaceIncarnation(): void {
    this.migrationCache.clear();
    this.migrationEditCache.clear();
    this.analysisLifetime.close();
  }

  private rebindProjectShapeCache(workspace: WorkspaceBootFrame): void {
    const rebound = new Map<string, SemanticProjectShapeCacheEntry>();
    for (const project of workspace.projects) {
      const candidates = [...this.projectShapesByGenerationKey.values()]
        .filter((entry) => entry.projectKey === project.projectKey)
        .reverse();
      for (const candidate of candidates) {
        const entry = this.tryRebindProjectShapeCacheEntry(candidate, project);
        if (entry == null) {
          continue;
        }
        rebound.set(projectShapeGenerationKey(project), entry);
        break;
      }
    }
    this.projectShapesByGenerationKey.clear();
    for (const [key, entry] of rebound) {
      this.projectShapesByGenerationKey.set(key, entry);
    }
  }

  summary(request: SemanticRuntimeSummaryRequest = {}): SemanticRuntimeAnswer<SemanticRuntimeSummary> {
    const projects = this.workspace.projects.map((project) => this.captureProject(project));
    return this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: 'runtime-summary',
        queryKey: semanticRuntimeSummaryKey(request),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(request.pagePolicy),
        locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: [
          semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey),
          ...projects.flatMap((project) => [
            semanticAppProjectEpochKey(project.projectKey),
            semanticAppProjectInputEpochKey(project.projectKey, project.inputGeneration.revision),
          ]),
        ],
        materializationPolicy: 'projection-only',
        projectInputGenerations: projects.map((project) => project.inputGeneration),
        // Boot has already read these inputs. The answer's lazy read scope won't observe them again.
        planningReads: projects.flatMap(project => project.projectConfiguration.readRegisteredInputs()),
      },
      () => this.readSummary(request, projects),
    );
  }

  authoredSourceOwnership(
    request: SemanticAuthoredSourceOwnershipRequest,
  ): SemanticRuntimeAnswer<SemanticAuthoredSourceOwnershipResult> {
    const sourceFilePath = path.isAbsolute(request.sourceFilePath)
      ? path.resolve(request.sourceFilePath)
      : path.resolve(this.workspace.rootDir, request.sourceFilePath);
    const canonicalSourceFilePath = canonicalTypeSystemPath(sourceFilePath);
    return this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: 'authored-source-ownership',
        queryKey: semanticAuthoredSourceOwnershipKey(canonicalSourceFilePath),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
        locusKey: `${semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey)}:source:${canonicalSourceFilePath}`,
        epochKeys: [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
        materializationPolicy: 'projection-only',
      },
      () => {
        const owners = this.workspace.projects
          .flatMap((project) => {
            const admission = project.sourceOwnership.admissionForCanonicalHostPath(canonicalSourceFilePath);
            return admission == null
              ? []
              : [{
                  projectKey: project.projectKey,
                  projectRootDir: project.rootDir,
                  projectPath: admission.path,
                  role: admission.role,
                }];
          })
          .sort((left, right) =>
            left.projectKey.localeCompare(right.projectKey)
            || left.projectRootDir.localeCompare(right.projectRootDir)
            || left.projectPath.localeCompare(right.projectPath)
          );
        const templateOwned = this.workspace.projects.some((project) =>
          projectOwnsTemplateEditSourceFile(project, sourceFilePath)
        );
        return answer(
          SemanticRuntimeAnswerResult.Answered,
          owners.length === 0
            ? `Source '${sourceFilePath}' is not boot-authored by any semantic project.`
            : `Source '${sourceFilePath}' is boot-authored by ${owners.length} semantic project(s).`,
          { sourceFilePath, templateOwned, owners },
          COMPLETE_COLLECTION_ANSWER_OPTIONS,
        );
      },
    );
  }

  /** Inspect only the selected project's tooling generation. No app, checker, or Vite process is opened. */
  buildProfile(request: SemanticBuildProfileRequest): SemanticRuntimeAnswer<SemanticBuildProfile> {
    const project = this.captureProject(selectProject(this.workspace.projects, request.projectKey));
    const command = request.command ?? 'build';
    const queryKey = JSON.stringify(['build-profile', project.projectKey, command]);
    let tooling: ComputationGenerationReference | undefined;
    return this.answerRuntimeQuery({
      inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
      queryKind: 'build-profile',
      queryKey,
      responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
      locusKey: queryKey,
      epochKeys: [
        semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey),
        semanticAppProjectEpochKey(project.projectKey),
        semanticAppProjectInputEpochKey(project.projectKey, project.inputGeneration.revision),
      ],
      materializationPolicy: 'projection-only',
      projectInputGenerations: [project.inputGeneration],
      readComputationGenerations: () => tooling == null ? [] : [tooling],
      kernelBoundary: 'observe-only',
    }, () => {
      const { generation } = this.projectEvaluations.acquire(project, resourceConventionToolingEvaluationProfile);
      tooling = generation.computationAuthority;
      const profile = projectViteBuildProfile(generation, command);
      return answer(SemanticRuntimeAnswerResult.Answered, profile.summary, profile, COMPLETE_COLLECTION_ANSWER_OPTIONS);
    });
  }

  /**
   * Inspect actual lowering, not just package versions. The live app may already own the only committed
   * generation at this project locus. Neither a deeper active read nor a proposal may replace that generation.
   */
  frameworkReport(request: SemanticFrameworkReportRequest): SemanticRuntimeAnswer<SemanticFrameworkReport> {
    const { projectKey, compareTo = null, signal } = request;
    signal?.throwIfAborted();
    if (!projectKey) throw new Error('Framework inspection requires an explicit projectKey.');
    if (compareTo != null && compareTo !== 'installed' && !SEMANTIC_FRAMEWORK_TARGETS.includes(compareTo)) {
      throw new Error(`Unsupported framework comparison profile '${String(compareTo)}'.`);
    }
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile);
    const plan = this.planOpenApp({
      projectKey,
      analysisDepth: SemanticAppAnalysisDepth.BindingObservation,
      templateAnalysisBreadth: SemanticTemplateAnalysisBreadth.AppAggregate,
      telemetry: { inquiryProfile },
    });
    const { project } = plan;
    const queryKey = JSON.stringify([
      'framework-report', projectKey, project.projectConfiguration.frameworkProfile, this.frameworkSupport.buildCompilerTarget, compareTo,
    ]);
    const result = this.answerRuntimeQuery({
      inquiryProfile, signal,
      isolatedAppEpoch: true,
      queryKind: 'framework-report',
      queryKey, locusKey: queryKey,
      responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
      epochKeys: [
        semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey),
        semanticAppProjectEpochKey(projectKey),
        semanticAppProjectInputEpochKey(projectKey, project.inputGeneration.revision),
      ],
      materializationPolicy: 'projection-only',
      projectInputGenerations: [project.inputGeneration],
      planningReads: [...plan.planningReads, ...project.projectConfiguration.readRegisteredInputs()],
      kernelBoundary: 'observe-only',
    }, (_transaction, receipt) => {
      signal?.throwIfAborted();
      const active = this.readFrameworkSelection(plan, receipt, signal);
      signal?.throwIfAborted();
      const proposed = compareTo == null ? null : compareTo === active.profile ? active
        : this.readFrameworkSelection({ ...plan, frameworkProfile: compareTo }, receipt, signal);
      const report = projectFrameworkReport(projectKey, project.rootDir, active, proposed);
      const open = frameworkSelectionIsOpen(active) || (proposed != null && frameworkSelectionIsOpen(proposed));
      return answer(SemanticRuntimeAnswerResult.Answered, report.summary, report, {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS,
        coverage: open ? SemanticRuntimeAnswerCoverage.Open : SemanticRuntimeAnswerCoverage.Complete,
      });
    });
    // Neither a live selection nor a retained orientation answer may be mutated through a consumer's DTO.
    return { ...result, value: structuredClone(result.value) };
  }

  /** One active project, assessed under the pinned router rules. A review never changes ordinary diagnostics. */
  routerMigration(input: SemanticRouterMigrationRequest): SemanticRuntimeAnswer<SemanticRouterMigrationResult> {
    return this.readMigrationInventory(captureMigrationRequest(input), 'router-migration',
      (inventory, request, selector, authored) => inventory.page(request, selector, authored));
  }

  /** Page by source operation without interpreting a page of placements as complete sites. */
  routerMigrationSites(input: SemanticRouterMigrationSitesRequest): SemanticRuntimeAnswer<SemanticRouterMigrationSitesResult> {
    const request = captureMigrationRequest(input);
    if (request.rowId != null) throw new TypeError('Select a complete router site, not a placement row.');
    return this.readMigrationInventory(request, 'router-migration-sites',
      (inventory, selection, selector, authored) => inventory.sitePage(selection, selector, authored),
      (index, selection, selector) => index.sitePage(selection, selector));
  }

  private readMigrationInventory<T>(
    request: SemanticRouterMigrationRequest,
    queryKind: 'router-migration' | 'router-migration-sites',
    projectPage: (inventory: RouterMigrationInventory, selection: SemanticRouterMigrationRequest,
      selector: string, authored: boolean) => SemanticRuntimeAnswer<T>,
    sitePage?: (index: RouterMigrationSiteIndex, selection: SemanticRouterMigrationRequest,
      selector: string) => SemanticRuntimeAnswer<T>,
  ): SemanticRuntimeAnswer<T> {
    const { projectKey, signal, page, pagePolicy } = request;
    signal?.throwIfAborted();
    const filter = migrationSelectorKey(request, this.workspace.semanticWorkspaceKey);
    const selector = queryKind === 'router-migration' ? filter : 'sites:' + filter;
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile);
    const plan = this.planOpenApp({
      projectKey,
      applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs,
      analysisDepth: SemanticAppAnalysisDepth.BindingObservation,
      templateAnalysisBreadth: SemanticTemplateAnalysisBreadth.AppAggregate,
      includeAuthoringTemplates: true,
      telemetry: { inquiryProfile },
    });
    const { project } = plan;
    const authoredSource = request.source == null || project.sourceOwnership.resolvePath(request.source.filePath).kind === 'resolved';
    const key = JSON.stringify([projectKey, request.target, project.projectConfiguration.frameworkProfile, this.frameworkSupport.buildCompilerTarget]);
    const retain = queryClaimRetentionPolicyForProfile(inquiryProfile).retentionKind === QueryClaimRetentionKind.RetainForSession;
    const scopedKey = JSON.stringify([key, selector]);
    const prepared: { view?: RouterMigrationInventory | RouterMigrationSiteIndex } = {};
    const result = this.answerRuntimeQuery({
      inquiryProfile, signal, isolatedAppEpoch: true,
      queryKind,
      queryKey: JSON.stringify([key, selector, page?.cursor, page?.size]),
      locusKey: selector,
      responsePolicyKey: semanticRuntimePagePolicyReuseKey(pagePolicy),
      epochKeys: [
        semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey),
        semanticAppProjectEpochKey(projectKey),
        semanticAppProjectInputEpochKey(projectKey, project.inputGeneration.revision),
      ],
      materializationPolicy: 'projection-only',
      planningReads: [...plan.planningReads, ...project.projectConfiguration.readRegisteredInputs()],
      kernelBoundary: 'observe-only',
    }, (_transaction, receipt) => {
      signal?.throwIfAborted();
      const cached = retain ? this.migrationCache.read(key, receipt) : null;
      if (cached instanceof RouterMigrationInventory) return projectPage(cached, request, selector, authoredSource);
      if (retain && sitePage) {
        const index = this.migrationCache.read(scopedKey, receipt);
        if (index instanceof RouterMigrationSiteIndex) return sitePage(index, request, selector);
      }

      // Capture late source/target reads before deriving any identifier. A normal answer scope would
      // register these only after the materializer returned, too late to scope its own page cursors.
      const scope = project.inputGeneration.createReadScope(`router-migration:${this.nextAnalysisReadScopeOrdinal++}`);
      const evidence = new Map<SemanticRouterMigrationRow, RouterMigrationSiteEvidence>();
      const scan = project.inputGeneration.withReadScope(scope, () => this.withInspectionApp(
        plan, receipt, signal, 'isolated', (app, emission) => ({
          profile: emission.preTemplate.framework.profile,
          sources: migrationSourceCoverage(app.runtime.workspace.store, emission, signal),
          rows: collectRouterMigrationRows(app.runtime.workspace.store, emission, signal, request.target, evidence),
        }),
      ));
      receipt.observeProjectInputReads(scope.readRegisteredInputs());
      const proof = receipt.seal();
      try {
        const inventory = new RouterMigrationInventory(
          projectKey, project.rootDir, scan.profile, request.target, proof.basis.revision, scan.rows, signal, scan.sources, evidence,
        );
        const response = projectPage(inventory, request, selector, authoredSource);
        prepared.view = inventory.retainedView();
        return response;
      } finally {
        proof.dispose();
      }
    });
    // Nothing escapes a failed, stale, or cancelled transaction. The managed facade will revoke
    // the answer's borrowed proof; the bounded inventory needs an independent validated lease.
    if (retain && prepared.view != null && result.result === SemanticRuntimeAnswerResult.Answered) {
      const viewKey = prepared.view instanceof RouterMigrationSiteIndex ? scopedKey : key;
      this.migrationCache.publish(viewKey, prepared.view, semanticRuntimeAnalysisReceiptFor(result)!);
    }
    return { ...result, value: structuredClone(result.value), page: structuredClone(result.page) };
  }

  /** Propose or refuse one inventory site. No caller-supplied path, range or free-form replacement. */
  routerMigrationEdit(input: SemanticRouterMigrationEditRequest): SemanticRuntimeAnswer<SemanticRouterMigrationEditResult> {
    const { projectKey, target, siteId, revision, signal, inquiryProfile: requestedProfile } = input;
    if (typeof siteId !== 'string' || !siteId || typeof revision !== 'string' || !revision || revision.length > 128) {
      throw new TypeError('Router edit review requires a current siteId and inventory revision.');
    }
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(requestedProfile);
    const review = this.routerMigration({ projectKey, target, siteId, signal, inquiryProfile, page: { size: 50 } });
    const plan = this.planOpenApp({
      projectKey, applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs,
      analysisDepth: SemanticAppAnalysisDepth.BindingObservation,
      templateAnalysisBreadth: SemanticTemplateAnalysisBreadth.AppAggregate,
      includeAuthoringTemplates: true, telemetry: { inquiryProfile },
    });
    const { project } = plan;
    const early = migrationEditProblem(review, revision, project, this.workspace.projects);
    if (early != null) {
      return { ...review, summary: early, page: null, value: migrationEditResult(review, siteId, revision, early) };
    }
    const key = JSON.stringify([projectKey, target, revision, siteId]);
    const retain = queryClaimRetentionPolicyForProfile(inquiryProfile).retentionKind === QueryClaimRetentionKind.RetainForSession;
    let prepared = false;
    const result = this.answerRuntimeQuery({
      inquiryProfile, signal, isolatedAppEpoch: true, kernelBoundary: 'observe-only',
      queryKind: 'router-migration-edit', queryKey: key,
      responsePolicyKey: 'one-site', locusKey: siteId,
      epochKeys: [
        semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey),
        semanticAppProjectEpochKey(projectKey),
        semanticAppProjectInputEpochKey(projectKey, project.inputGeneration.revision),
      ],
      materializationPolicy: 'projection-only', planningReads: plan.planningReads,
    }, (_transaction, receipt) => {
      receipt.observeReceipt(semanticRuntimeAnalysisReceiptFor(review)!);
      const cached = retain ? this.migrationEditCache.read(key, receipt) : null;
      if (cached != null) return answer(SemanticRuntimeAnswerResult.Answered, cached.value.reason, cached.value, {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage: review.coverage,
      });
      const scope = project.inputGeneration.createReadScope(`router-edit:${this.nextAnalysisReadScopeOrdinal++}`);
      const rows = review.value.rows;
      const inspect = (edit?: SemanticRouterMigrationEdit, text?: string) => this.withInspectionApp(
        plan, receipt, signal, 'isolated',
        (app, emission) => inspectMigrationSite(app.runtime.workspace.store, emission, rows, signal, edit),
        edit && text != null ? { edit, text } : undefined,
      );
      const refuse = (reason: string) => migrationEditResult(review, siteId, revision, reason);
      const value = project.inputGeneration.withReadScope(scope, () => {
        const original = inspect();
        if (typeof original === 'string') return refuse(original);
        if ('reason' in original) return migrationEditResult(review, siteId, revision, original.reason, original);
        const { edit } = original;
        const { filePath, start, end } = edit.source;
        const text = project.inputGeneration.host.readFile(filePath);
        if (!text || text.slice(start, end) !== edit.oldText) return refuse('The source no longer matches the original navigation.');
        const trial = inspect(edit, text);
        if (typeof trial === 'string') return migrationEditResult(review, siteId, revision, trial, original);
        if ('reason' in trial) return migrationEditResult(review, siteId, revision, trial.reason, original);
        const decision = verifyMigrationChange(rows, original, trial);
        return typeof decision === 'string' ? migrationEditResult(review, siteId, revision, decision, original)
          : migrationEditResult(review, siteId, revision, decision.reason, original, decision);
      });
      receipt.observeProjectInputReads(scope.readRegisteredInputs());
      prepared = true;
      return answer(SemanticRuntimeAnswerResult.Answered, value.reason, value, {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage: review.coverage,
      });
    });
    if (prepared && retain && result.result === SemanticRuntimeAnswerResult.Answered) {
      this.migrationEditCache.publish(key, {
        projectKey, bytes: Buffer.byteLength(JSON.stringify(result.value)), value: result.value,
      }, semanticRuntimeAnalysisReceiptFor(result)!);
    }
    return { ...result, value: structuredClone(result.value) };
  }

  private readFrameworkSelection(
    plan: SemanticAppOpenPlan,
    receipt: SemanticRuntimeAnalysisReceiptBuilder,
    signal?: AbortSignal,
  ): SemanticFrameworkSelection {
    return this.withInspectionApp(plan, receipt, signal, 'allow-exact', (app, emission) => {
      const framework = emission.framework;
      const observations = routerFrameworkObservations(app.runtime.workspace.store, emission);
      return { ...framework, observations: [...framework.observations, ...observations] };
    });
  }

  private withInspectionApp<T>(
    plan: SemanticAppOpenPlan,
    receipt: SemanticRuntimeAnalysisReceiptBuilder,
    signal: AbortSignal | undefined,
    reuse: 'allow-exact' | 'isolated',
    projectFacts: (app: SemanticApp, emission: AureliaAppWorldProjectEmission) => T,
    trial?: { edit: SemanticRouterMigrationEdit; text: string },
  ): T {
    const project = plan.project;
    const read = (app: SemanticApp): T => {
      signal?.throwIfAborted();
      const emission = app.emission;
      const facts = projectFacts(app, emission);
      // The variant's source is deliberately not a live input. Its dependencies
      // are observed by the parent generation's exact read scope instead.
      if (trial) return facts;
      // Import only the portable reads while this world still owns its committed generation. A foreign
      // answer lease or generation handle would stop working as soon as the comparison is retired.
      receipt.observeCommittedGeneration(app.runtime.computationLifecycle, app.analysisGenerationReference);
      receipt.observeProjectInputReads(appAnswerInputs(app.project, emission));
      return facts;
    };
    // Inventories issue revision-bound cursors. A live app's lazy checker reads can grow after
    // unrelated queries, so an inventory miss must establish its own repeatable proof.
    if (reuse === 'allow-exact' && plan.frameworkProfile == null) {
      const active = this.appsByCacheKey.get(appCacheKey(plan));
      if (active?.isCurrent()) return read(active);
    }
    const sibling = new SemanticRuntime(bootWorkspaceFromSourceWorld(
      this.workspace.sourceWorld, `${this.workspace.workspaceKey}:framework-report:${plan.frameworkProfile ?? 'active'}`,
    ));
    try {
      if (plan.frameworkProfile == null && this.frameworkSupport.buildCompilerTarget != null) {
        sibling.frameworkSupport.selectBuildCompilerTarget(this.frameworkSupport.buildCompilerTarget);
      }
      // Rebind boot addresses to the private store, never recapture input or substitute a fresh disk host.
      const frame = selectProject(sibling.workspace.projects, project.projectKey).forInputGeneration(project.inputGeneration);
      signal?.throwIfAborted();
      const selected = trial ? migrationTrialProject(frame, trial.edit, trial.text) : frame;
      return read(sibling.openPlannedApp({ ...plan, project: selected }));
    } finally {
      sibling.retireWorkspaceIncarnation();
      sibling.sessionAnalysisCacheClear();
    }
  }

  nativeProjectConfigurations(
    request: SemanticNativeProjectConfigurationsRequest = {},
  ): SemanticRuntimeAnswer<SemanticNativeProjectConfigurationsResult> {
    const requestedSourceFilePaths = normalizeExactWorkspacePaths(this.workspace.rootDir, request.sourceFilePaths);
    const projects = this.workspace.projects
      .filter((project) => request.projectKey == null || project.projectKey === request.projectKey)
      .filter((project) => requestedSourceFilePaths == null
        || requestedSourceFilePaths.includes(canonicalTypeSystemPath(project.projectConfiguration.filePath)))
      .map((project) => this.captureProject(project));
    const projectKey = request.projectKey ?? null;
    const queryKey = semanticNativeProjectConfigurationsKey(
      projectKey,
      requestedSourceFilePaths,
      request.page,
    );
    const pageScopeKey = semanticNativeProjectConfigurationsKey(projectKey, requestedSourceFilePaths, null);
    const epochKey = projectConfigurationPageEpochKey(this.workspace.workspaceKey, projects);
    return this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: 'native-project-configurations',
        queryKey,
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(request.pagePolicy),
        locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: projectConfigurationClaimEpochKeys(this.workspace.workspaceKey, projects),
        materializationPolicy: 'projection-only',
        projectInputGenerations: projects.map((project) => project.inputGeneration),
        planningReads: projects.flatMap(project => project.projectConfiguration.readRegisteredInputs()),
      },
      () => {
        const rows = projects
          .filter((project) => project.projectConfiguration.exists)
          .map((project) => ({
            projectKey: project.projectKey,
            projectRootDir: project.rootDir,
            filePath: project.projectConfiguration.filePath,
            acceptedVersion: project.projectConfiguration.acceptedVersion,
            frameworkProfile: project.projectConfiguration.frameworkProfile,
            applicationState: project.projectConfiguration.requireExistingApplicationState(),
            appliedExcludedSourceRootDirs: project.projectConfiguration.excludedSourceRootDirs,
            effectiveFindingPolicies: project.projectConfiguration.effectiveFindingPolicies,
            diagnosticCount: project.projectConfiguration.diagnostics.length,
          }))
          .sort((left, right) =>
            canonicalTypeSystemPath(left.filePath).localeCompare(canonicalTypeSystemPath(right.filePath))
            || left.projectKey.localeCompare(right.projectKey)
          );
        const paged = pageRows(
          rows,
          bindSemanticRuntimePageInput(
            request.page ?? undefined,
            {
              queryKey: pageScopeKey,
              epochKey,
              orderingKey: 'native-project-configurations:file-path-project-key',
            },
            request.pagePolicy,
          ),
        );
        return answer(
          SemanticRuntimeAnswerResult.Answered,
          `Returned ${paged.page.returnedRows} of ${rows.length} existing native project configuration(s).`,
          {
            displayText: `${rows.length} existing native project configuration(s); ${rows.reduce((count, row) => count + row.diagnosticCount, 0)} diagnostic(s).`,
            rows: paged.rows,
          },
          { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
        );
      },
    );
  }

  projectConfigurationDiagnostics(
    request: SemanticProjectConfigurationDiagnosticsRequest = {},
  ): SemanticRuntimeAnswer<SemanticProjectConfigurationDiagnosticsResult> {
    const requestedSourceFilePaths = normalizeExactWorkspacePaths(this.workspace.rootDir, request.sourceFilePaths);
    const projects = this.workspace.projects
      .filter((project) => request.projectKey == null || project.projectKey === request.projectKey)
      .map((project) => this.captureProject(project))
      .filter((project) => requestedSourceFilePaths == null
        || requestedSourceFilePaths.includes(canonicalTypeSystemPath(project.projectConfiguration.filePath)));
    const projectKey = request.projectKey ?? null;
    const queryKey = semanticProjectConfigurationDiagnosticsKey(projectKey, requestedSourceFilePaths, request.page);
    const pageScopeKey = semanticProjectConfigurationDiagnosticsKey(projectKey, requestedSourceFilePaths, null);
    const epochKey = projectConfigurationPageEpochKey(this.workspace.workspaceKey, projects);
    return this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: 'project-configuration-diagnostics',
        queryKey,
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(request.pagePolicy),
        locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: projectConfigurationClaimEpochKeys(this.workspace.workspaceKey, projects),
        materializationPolicy: 'projection-only',
        projectInputGenerations: projects.map((project) => project.inputGeneration),
        planningReads: projects.flatMap(project => project.projectConfiguration.readRegisteredInputs()),
      },
      () => {
        const rows = projects
          .flatMap((project) => project.projectConfiguration.diagnostics)
          .sort((left, right) =>
            canonicalTypeSystemPath(left.source.filePath).localeCompare(canonicalTypeSystemPath(right.source.filePath))
            || left.source.start - right.source.start
            || left.diagnosticKind.localeCompare(right.diagnosticKind)
            || left.projectKey.localeCompare(right.projectKey)
          );
        const paged = pageRows(
          rows,
          bindSemanticRuntimePageInput(
            request.page ?? undefined,
            {
              queryKey: pageScopeKey,
              epochKey,
              orderingKey: 'project-configuration-diagnostics:file-path-start-kind-project-key',
            },
            request.pagePolicy,
          ),
        );
        return answer(
          SemanticRuntimeAnswerResult.Answered,
          `Returned ${paged.page.returnedRows} of ${rows.length} native project-configuration diagnostic row(s) from ${projects.length} project(s).`,
          { rows: paged.rows },
          { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
        );
      },
    );
  }

  private readSummary(
    request: SemanticRuntimeSummaryRequest,
    capturedProjects: readonly ProjectBootFrame[],
  ): SemanticRuntimeAnswer<SemanticRuntimeSummary> {
    const projects = capturedProjects.map((project) => {
      const shape = this.readProjectShape(project);
      return {
        projectKey: project.projectKey,
        rootDir: project.rootDir,
        admissionOrigins: project.admissionOrigins,
        sourceFiles: project.sourceFiles.length,
        sourceRoles: sourceRoleCounts(project),
        nativeProjectConfiguration: project.projectConfiguration.exists
          ? {
              filePath: project.projectConfiguration.filePath,
              diagnosticCount: project.projectConfiguration.diagnostics.length,
            }
          : null,
        hasAureliaAppEntrypointSignal: shape.shapeKind === SemanticProjectShapeKind.AureliaApp,
        shapeKind: shape.shapeKind,
        analysisKind: shape.analysisKind,
        aureliaDependencyScopes: shape.aureliaDependencyScopes,
        aureliaSourceSignals: shape.aureliaSourceSignals,
        shapeReasons: shape.shapeReasons,
      };
    });
    const appCandidates = projects
      .filter((project) => project.shapeKind === SemanticProjectShapeKind.AureliaApp)
      .map((project) => ({
        projectKey: project.projectKey,
        rootDir: project.rootDir,
        sourceFiles: project.sourceFiles,
        shapeKind: project.shapeKind,
        analysisKind: project.analysisKind,
      }));
    const configuredProjects = capturedProjects.filter((project) => project.projectConfiguration.exists);
    const nativeProjectConfigurationCount = configuredProjects.length;
    const nativeProjectConfigurationDiagnosticCount = configuredProjects.reduce(
      (count, project) => count + project.projectConfiguration.diagnostics.length,
      0,
    );
    const summaryPage = summaryProjectPage(request.projectPage ?? undefined);
    const summaryEpoch = capturedProjects
      .map((project) => `${project.projectKey}:${project.inputGeneration.revision}`)
      .sort()
      .join('|');
    const pagedProjects = pageRows(
      projects,
      bindSemanticRuntimePageInput(
        summaryPage,
        {
          queryKey: semanticRuntimeSummaryKey({ projectPage: { size: undefined, cursor: null } }),
          epochKey: `${this.workspace.workspaceKey}|${summaryEpoch}`,
          orderingKey: 'runtime-summary-projects',
        },
        request.pagePolicy,
      ),
    );
    const projectShapeCounts = countProjectShapes(projects);
    const projectAnalysisCounts = countProjectAnalysisKinds(projects);
    const defaultAppProjectKey = appCandidates[0]?.projectKey ?? null;
    const value: SemanticRuntimeSummary = {
      workspaceRoot: this.workspace.rootDir,
      workspaceKey: this.workspace.semanticWorkspaceKey,
      displayText: semanticRuntimeSummaryDisplayText({
        workspaceRoot: this.workspace.rootDir,
        projectCount: projects.length,
        returnedProjectCount: pagedProjects.page.returnedRows,
        hasMoreProjectRows: pagedProjects.page.nextCursor != null,
        projectShapeCounts,
        projectAnalysisCounts,
        nativeProjectConfigurationCount,
        nativeProjectConfigurationDiagnosticCount,
        defaultAppProjectKey,
        appCandidates,
      }),
      nativeProjectConfigurationCount,
      nativeProjectConfigurationDiagnosticCount,
      projectShapeCounts,
      projectAnalysisCounts,
      defaultAppProjectKey,
      appCandidates,
      projects: pagedProjects.rows,
    };
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Booted ${projects.length} semantic-runtime project frame(s) with ${value.appCandidates.length} app candidate(s); returned ${pagedProjects.page.returnedRows} project row(s).`,
      value,
      {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS,
        page: pagedProjects.page,
        continuations: semanticRuntimeSummaryContinuations(value),
      },
    );
  }

  analysisCacheOverview(
    request: SemanticRuntimeAnalysisCacheOverviewRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeAnalysisCacheOverviewResult> {
    const {
      displayText: _sessionDisplayText,
      ...session
    } = this.sessionAnalysisCacheOverview(request).value;
    const valueWithoutDisplayText: Omit<SemanticRuntimeAnalysisCacheOverviewResult, 'displayText'> = {
      ...session,
      typeSystemDependencyCache: semanticRuntimeProcessTypeSystemCacheOverview(request),
      processMemory: readSemanticRuntimeMemorySample(),
    };
    const value: SemanticRuntimeAnalysisCacheOverviewResult = {
      ...valueWithoutDisplayText,
      displayText: semanticRuntimeAnalysisCacheOverviewDisplayText(valueWithoutDisplayText),
    };
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      value.summary,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  /** Inspect retention owned by this runtime/session without rescanning process-owned caches or process memory. */
  sessionAnalysisCacheOverview(
    request: SemanticRuntimeSessionAnalysisCacheOverviewRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheOverviewResult> {
    const rowLimit = normalizeCacheOverviewRowLimit(request.rowLimit);
    const cachedAppLimit = normalizeCacheOverviewCachedAppLimit(request.cachedAppLimit);
    const workspaceKernel = trimKernelDensitySnapshot(
      this.workspace.store.readTelemetrySnapshot({
        includeBreakdowns: request.includeKernelBreakdowns === true,
        includeDetailDensity: request.includeDetailDensity === true,
      }),
      rowLimit,
    );
    const cachedAppCount = this.appsByCacheKey.size;
    const cachedApps: SemanticRuntimeCachedAppSummary[] = [];
    for (const app of this.appsByCacheKey.values()) {
      if (cachedApps.length >= cachedAppLimit) break;
      const summary = app.tryCurrentCacheSummary(rowLimit, request.includeQueryClaimRows === true);
      if (summary != null) cachedApps.push(summary);
    }
    cachedApps.sort((left, right) =>
        left.projectKey.localeCompare(right.projectKey)
        || String(left.analysisDepth).localeCompare(String(right.analysisDepth))
        || String(left.applicationEntrypointPolicy).localeCompare(String(right.applicationEntrypointPolicy))
        || Number(left.includeAuthoringTemplates) - Number(right.includeAuthoringTemplates)
        || Number(left.includeCompilerOccurrencePrecedents) - Number(right.includeCompilerOccurrencePrecedents)
        || left.authoringTemplateSourceFileCount - right.authoringTemplateSourceFileCount
      );
    const runtimeQueryClaimProfiles = this.runtimeQueryClaimProfileSummaries(rowLimit, request.includeQueryClaimRows === true);
    const valueWithoutDisplayText: Omit<SemanticRuntimeSessionAnalysisCacheOverviewResult, 'displayText'> = {
      cachedAppCount,
      typeSystemProjectCount: this.typeSystemProjects.readEntryCount(),
      cachedApps,
      runtimeQueryClaimProfiles,
      workspaceKernel,
      retention: {
        runtimeCacheScope: 'semantic-runtime-session',
        workspaceKernelScope: 'semantic-runtime-session',
        appEpochScope: 'cached-app',
        queryClaimScope: 'runtime-and-app-session-policy',
        reclaimAction: 'clear-analysis-cache',
        notes: [
          'Cached app objects can be reused by compatible analysis-depth and authoring-template requests.',
          'Independent project app generations coexist in one workspace store; a replacement retires only the prior generation at the same project locus.',
          'clearAnalysisCache() reclaims unowned answer-local products, retires each cached app generation exactly, and keeps boot/source discovery alive.',
          'Analysis-depth and authoring-template variants share one project locus, so opening a non-compatible variant replaces that project generation without disturbing other projects.',
          'Project compiler options are read through the captured project-input generation; evaluation and TypeSystem construction share that immutable generation instead of a process-global path cache.',
          'The TypeScript dependency declaration/source-file cache is process-local and survives ordinary app-cache clearing; recompute-friendly routed answers clear it when they dispose the app epoch, and warm sessions can pass typeSystemDependencyCacheClearPolicy=preserve.',
          'Runtime-level static answers and opened-app answers use separate query-claim graphs so static catalog reuse does not force app-world construction.',
          'Routed app answers also record a lightweight runtime-level query claim before optional app-epoch disposal, so one-off MCP-style calls can explain their cost without retaining the opened app.',
          'Pass includeQueryClaimRows with a small rowLimit when you need the recent retained query outcomes behind the aggregate graph counters.',
          'Query claims retain answer-shape telemetry according to the app inquiry profile and can be disposed independently from durable kernel products.',
          'Detail-density rows are opt-in because they scan hot sidecar objects; use them when memory pressure needs product-detail shape evidence.',
        ],
      },
      summary: `Semantic-runtime session retains ${cachedAppCount} cached app epoch(s) and ${workspaceKernel.totalRecords} kernel record(s).`,
    };
    const value: SemanticRuntimeSessionAnalysisCacheOverviewResult = {
      ...valueWithoutDisplayText,
      displayText: semanticRuntimeSessionAnalysisCacheOverviewDisplayText(valueWithoutDisplayText),
    };
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      value.summary,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  clearAnalysisCache(
    request: SemanticRuntimeAnalysisCacheClearRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeAnalysisCacheClearResult> {
    const typeSystemDependencyCacheClearPolicy = normalizeTypeSystemDependencyCacheClearPolicy(
      request.typeSystemDependencyCacheClearPolicy,
    );
    const {
      displayText: _sessionDisplayText,
      summary: _sessionSummary,
      ...session
    } = this.sessionAnalysisCacheClear().value;
    const clearedTypeSystemDependencyCache = clearSemanticRuntimeProcessTypeSystemCache({
      typeSystemDependencyCacheClearPolicy,
    });
    const value = withAnalysisCacheClearDisplayText({
      ...session,
      typeSystemDependencyCacheClearPolicy,
      ...typeSystemDependencyCacheClearFields(clearedTypeSystemDependencyCache),
      summary:
        `Cleared ${session.disposedCachedApps} cached app epoch(s), ${session.disposedTypeSystemProjects} TypeScript project generation(s), ` +
        `${session.disposedStaticProjectEvaluations} static project evaluation(s), ` +
        `${session.disposedQueryClaimRecords} query-claim record(s), ` +
        `${describeKernelDisposal({
          records: session.disposedKernelRecords,
          productDetails: session.disposedProductDetails,
          hotDetails: session.disposedHotDetails,
          handleCharacters: session.disposedKernelHandleCharacters,
        })}, and ${clearedTypeSystemDependencyCache.clearedTypeSystemDependencySourceFiles} ` +
        `TypeScript dependency source-file cache file(s) using policy '${typeSystemDependencyCacheClearPolicy}'; ` +
        `workspace kernel now retains ${session.workspaceKernel.totalRecords} record(s).`,
    });
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      value.summary,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  /** Clear cache state owned by this runtime/session without touching the process-owned dependency cache. */
  sessionAnalysisCacheClear(
    request: SemanticRuntimeSessionAnalysisCacheClearRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheClearResult> {
    void request;
    // Detached receipt capabilities may carry process-local handles into app/query/type-system state reclaimed below.
    // Advance before the first mutation; a partial clear must not leave a pre-clear capability looking usable.
    this.analysisLifetime.advance();
    this.migrationCache.clear();
    this.migrationEditCache.clear();
    const kernelBefore = this.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    const disposed = this.disposeCachedAppEpochs(QueryClaimDisposalReason.AppEpochDisposed);
    const disposedTypeSystemProjects = disposed.typeSystemProjects + this.typeSystemProjects.retireAll();
    const disposedStaticProjectEvaluations = this.projectEvaluations.retireAll();
    const disposedRuntimeQueryClaimRecords = this.disposeRuntimeQueryClaims(QueryClaimDisposalReason.SessionEnded);
    const workspaceKernel = this.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    const kernel = kernelDisposalBetween(kernelBefore, workspaceKernel);
    const value = withSessionAnalysisCacheClearDisplayText({
      disposedCachedApps: disposed.apps,
      disposedStaticProjectEvaluations,
      disposedTypeSystemProjects,
      disposedQueryClaimRecords: disposed.queryClaimRecords + disposedRuntimeQueryClaimRecords,
      disposedKernelRecords: kernel.records,
      disposedProductDetails: kernel.productDetails,
      disposedHotDetails: kernel.hotDetails,
      disposedKernelHandleCharacters: kernel.handleCharacters,
      remainingCachedApps: this.appsByCacheKey.size,
      remainingStaticProjectEvaluations: this.projectEvaluations.readEntryCount(),
      remainingTypeSystemProjects: this.typeSystemProjects.readEntryCount(),
      workspaceKernel,
      summary:
        `Cleared ${disposed.apps} cached app epoch(s), ${disposedTypeSystemProjects} TypeScript project generation(s), ` +
        `${disposedStaticProjectEvaluations} static project evaluation(s), ` +
        `${disposed.queryClaimRecords + disposedRuntimeQueryClaimRecords} query-claim record(s), ` +
        `${describeKernelDisposal(kernel)}; workspace kernel now retains ${workspaceKernel.totalRecords} record(s).`,
    });
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      value.summary,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  disposeQueryClaims(
    request: SemanticRuntimeQueryClaimDisposeRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeQueryClaimDisposeResult> {
    const inquiryProfile = request.inquiryProfile == null
      ? null
      : normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile);
    const project = this.projectForQueryClaimDisposal(request);
    const sourceFilePath = queryClaimDisposalSourceFilePath(project, request);
    const strategy = semanticRuntimeQueryClaimDisposalStrategy({
      scope: request.scope,
      projectKey: project?.projectKey ?? null,
      sourceFilePath,
      inquiryProfile,
      queryKinds: request.queryKinds,
      materializationPolicies: request.materializationPolicies,
    });
    const runtimeDisposals = strategy.scope === 'cached-apps'
      ? []
      : this.disposeRuntimeQueryClaimProfilesByPolicy(strategy.policy, strategy.inquiryProfile);
    const appDisposals = strategy.scope === 'runtime'
      ? []
      : this.disposeCachedAppQueryClaimProfilesByPolicy(strategy.policy, strategy.inquiryProfile, strategy.projectKey);
    const profileDisposals = [...runtimeDisposals, ...appDisposals];
    const disposedRuntimeQueryClaimRecords = sumProfileDisposalRecords(runtimeDisposals);
    const disposedAppQueryClaimRecords = sumProfileDisposalRecords(appDisposals);
    const value: SemanticRuntimeQueryClaimDisposeResult = {
      scope: strategy.scope,
      invalidationKind: strategy.invalidationKind,
      projectKey: strategy.projectKey,
      sourceFilePath: strategy.sourceFilePath,
      inquiryProfile: strategy.inquiryProfile,
      queryKinds: strategy.policy.queryKinds ?? [],
      materializationPolicies: strategy.policy.materializationPolicies ?? [],
      epochKeys: strategy.epochKeys,
      disposedRuntimeQueryClaimRecords,
      disposedAppQueryClaimRecords,
      disposedQueryClaimRecords: disposedRuntimeQueryClaimRecords + disposedAppQueryClaimRecords,
      profileDisposals,
      cachedAppCount: this.appsByCacheKey.size,
      summary:
        `Disposed ${disposedRuntimeQueryClaimRecords + disposedAppQueryClaimRecords} query-claim record(s) ` +
        `from scope '${strategy.scope}' using '${strategy.invalidationKind}' invalidation` +
        (strategy.projectKey == null ? '' : ` for project '${strategy.projectKey}'`) +
        (strategy.sourceFilePath == null ? '' : ` and source '${strategy.sourceFilePath}'`) +
        (strategy.inquiryProfile == null ? '.' : ` in inquiry profile '${strategy.inquiryProfile}'.`),
    };
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      value.summary,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  appQueryCatalog(request: SemanticAppQueryCatalogRequest = {}): SemanticRuntimeAnswer<SemanticAppQueryCatalogResult> {
    return this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: 'app-query-catalog',
        queryKey: semanticRuntimeAppQueryCatalogKey(request),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
        materializationPolicy: 'static-catalog',
      },
      () => readSemanticAppQueryCatalog(request),
    );
  }

  appBuilderQueryCatalog(
    request: SemanticRuntimeAppBuilderQueryCatalogRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeAppBuilderQueryCatalogResult> {
    const query: SemanticRuntimeAppBuilderQueryRequest = {
      kind: SemanticRuntimeAppBuilderQueryKind.Catalog,
      inquiryProfile: request.inquiryProfile,
      continuationIntents: request.continuationIntents,
    };
    const result = this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: 'app-builder-catalog',
        queryKey: semanticRuntimeAppBuilderQueryCatalogKey(request),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
        materializationPolicy: 'static-catalog',
        kernelBoundary: 'observe-only',
      },
      () => withSemanticRuntimeAppBuilderQueryContinuations(
        query,
        answerSemanticRuntimeAppBuilderQueryCatalog(request),
      ),
    );
    return filterSemanticRuntimeAppBuilderQueryContinuations(query, result);
  }

  answerAppBuilderQuery(
    request: SemanticRuntimeAppBuilderQueryRequest,
  ): SemanticRuntimeAnswer<SemanticRuntimeAppBuilderQueryResult> {
    if (request.kind === SemanticRuntimeAppBuilderQueryKind.Catalog) {
      return this.appBuilderQueryCatalog(request);
    }
    const result = this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(request.inquiryProfile),
        queryKind: `app-builder:${request.kind}`,
        queryKey: semanticRuntimeAppBuilderQueryKey(request),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
        materializationPolicy: semanticRuntimeAppBuilderMaterializationPolicy(request),
        kernelBoundary: 'observe-only',
      },
      () => withSemanticRuntimeAppBuilderQueryContinuations(
        request,
        answerSemanticRuntimeAppBuilderQuery(request),
      ),
    );
    return filterSemanticRuntimeAppBuilderQueryContinuations(request, result);
  }

  async answerAppQuery(request: SemanticRuntimeAppQueryRequest): Promise<SemanticRuntimeAnswer<unknown>> {
    const catalogRow = semanticAppQueryCatalogRow(request.kind as SemanticAppQueryKind);
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(
      request.inquiryProfile ?? defaultInquiryProfileForRoutedAppQuery(request),
    );
    const unsupportedSelectorAnswer = answerSemanticAppQuerySelectorProblem(request);
    if (unsupportedSelectorAnswer != null) {
      return this.answerRuntimeQuery(
        {
          inquiryProfile,
          queryKind: request.kind,
          queryKey: `selector-preflight|${semanticAppQueryRequestKey(request)}`,
          responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
          locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
          epochKeys: [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
          materializationPolicy: semanticAppQueryMaterializationPolicy(request, catalogRow.materializationPolicy),
          kernelBoundary: 'observe-only',
        },
        () => unsupportedSelectorAnswer,
      );
    }
    if (catalogRow.runtimeBoundary === 'runtime-static') {
      const scopedRequest = bindRuntimeStaticQueryPage(
        this.workspace.workspaceKey,
        request,
        request.pagePolicy,
      ) as SemanticRuntimeAppQueryRequest;
      return projectSemanticAppQueryContinuations(
        scopedRequest,
        this.answerRuntimeStaticAppQuery(scopedRequest, catalogRow, inquiryProfile),
      );
    }
    if (isAppWorldFreeAppQuery(request)) {
      return projectSemanticAppQueryContinuations(
        request,
        this.answerAppWorldFreeQuery(request, catalogRow, inquiryProfile),
      );
    }
    return this.answerAppWorldQuery(request, catalogRow, inquiryProfile);
  }

  private answerRuntimeStaticAppQuery(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
  ): SemanticRuntimeAnswer<unknown> {
    const query = semanticAppQueryCatalogShape(request);
    return this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: query.kind,
        queryKey: semanticRuntimeStaticAppQueryKey(query),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(
          catalogRow.supportsPaging ? request.pagePolicy : null,
        ),
        locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
        materializationPolicy: semanticAppQueryMaterializationPolicy(query, catalogRow.materializationPolicy),
        kernelBoundary: 'observe-only',
      },
      () => withSemanticAppQueryContinuations(
        query,
        answerRuntimeStaticAppQuery(query),
        catalogRow,
      ),
    );
  }

  private answerAppWorldFreeQuery(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
  ): SemanticRuntimeAnswer<unknown> {
    const plan = this.planOpenApp({
      projectKey: request.projectKey,
      sourceFilePath: appQuerySourceFilePath(request),
      analysisDepth: request.analysisDepth ?? catalogRow.minimumAnalysisDepth,
      telemetry: {
        ...(request.telemetry ?? {}),
        inquiryProfile,
      },
    }, undefined, appQuerySourceFilePaths(request));
    const canonicalRequest = bindProjectQueryPage(
      plan.project,
      canonicalizeRuntimeAppQueryRequest(plan.project, request),
      request.pagePolicy,
    ) as SemanticRuntimeAppQueryRequest;
    const query = semanticAppQueryCatalogShape(canonicalRequest);
    let evaluationAccess: StaticProjectEvaluationAccess<null> | null = null;
    let evaluationResult: StaticProjectEvaluationResult | null = null;
    let evaluationProfile: SemanticRuntimeAppWorldFreeProfileSummary | null = null;
    const readEvaluation = (): StaticProjectEvaluationResult => {
      evaluationAccess ??= this.projectEvaluations.acquire(plan.project, aureliaAppProjectEvaluationProfile);
      evaluationResult = evaluationAccess.readBaseline();
      return evaluationResult;
    };
    const result = this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: query.kind,
        queryKey: semanticRuntimeAppWorldFreeQueryKey(plan.project.projectKey, query),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(
          catalogRow.supportsPaging ? request.pagePolicy : null,
        ),
        locusKey: semanticAppQueryLocusKey(plan.project.projectKey, query),
        epochKeys: semanticRuntimeRoutedAppQueryEpochKeys(
          this.workspace.workspaceKey,
          plan.project.projectKey,
          plan.project.inputGeneration.revision,
          query,
        ),
        materializationPolicy: semanticAppQueryMaterializationPolicy(query, catalogRow.materializationPolicy),
        planningReads: plan.planningReads,
        projectInputGenerations: [plan.project.inputGeneration],
        readComputationGenerations: () => evaluationAccess == null
          ? []
          : [evaluationAccess.generation.computationAuthority],
        kernelBoundary: 'observe-only',
      },
      () => {
        const queryAnswer = withSemanticAppQueryContinuations(
          query,
          answerAppWorldFreeQuery(
            plan.project,
            query,
            readEvaluation,
          ),
          catalogRow,
        );
        evaluationProfile = appWorldFreeEvaluationProfileSummary(
          evaluationAccess,
          evaluationResult,
          request.telemetry,
        );
        return queryAnswer;
      },
    );
    return withAppWorldFreeEvaluationProfile(result, evaluationProfile);
  }

  private answerAppWorldQuery(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
  ): SemanticRuntimeAnswer<unknown> {
    assertCompatibleRoutedAppRetention(request);
    const routedAnswerStartedAt = request.telemetry == null ? null : performance.now();
    const typeSystemDependencyCacheClearPolicy = normalizeTypeSystemDependencyCacheClearPolicy(
      typeSystemDependencyCacheClearPolicyForRoutedQuery(request, inquiryProfile),
    );
    // Planning capture and compatible-app lookup are one synchronous routed preflight. Share only this exact proof;
    // retained-query validation and every publication/managed-operation boundary still create fresh scopes.
    const cachePreflightValidationScope = new ComputationReadValidationScope();
    const plan = this.planOpenApp({
      projectKey: request.projectKey,
      sourceFilePath: appQuerySourceFilePath(request),
      analysisDepth: request.analysisDepth ?? routedAppQueryAnalysisDepth(request, catalogRow.minimumAnalysisDepth),
      applicationEntrypointPolicy: request.applicationEntrypointPolicy,
      templateAnalysisBreadth: routedAppQueryTemplateAnalysisBreadth(
        request,
        catalogRow.minimumTemplateAnalysisBreadth,
      ),
      includeAuthoringTemplates: request.includeAuthoringTemplates ?? appQueryNeedsAuthoringTemplates(request),
      authoringTemplateSourceFiles: request.authoringTemplateSourceFiles,
      authoringTemplateLimit: request.authoringTemplateLimit,
      telemetry: {
        ...(request.telemetry ?? {}),
        inquiryProfile,
      },
    }, cachePreflightValidationScope, appQuerySourceFilePaths(request), appQueryNeedsReferenceFamily(request));
    const cachePreflight = this.readAppCachePreflight(plan, cachePreflightValidationScope);
    const cachedBefore = cachePreflight.cachedApp;
    const disposeApp = shouldDisposeAppAfterRoutedQuery(request, inquiryProfile)
      && (cachedBefore == null || request.appRetention === 'dispose-app');
    const canonicalRequest = bindProjectQueryPage(
      plan.project,
      canonicalizeRuntimeAppQueryRequest(plan.project, request),
      request.pagePolicy,
    ) as SemanticRuntimeAppQueryRequest;
    const routedPreflightCompletedAt = routedAnswerStartedAt == null ? null : performance.now();
    let openedApp: SemanticApp | null = null;
    const result = this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: canonicalRequest.kind,
        queryKey: semanticRuntimeRoutedAppQueryKey(canonicalRequest, plan),
        responsePolicyKey: routedPagePolicyReuseKey(
          catalogRow.supportsPaging ? request.pagePolicy : null,
          cachedBefore,
          [canonicalRequest],
        ),
        locusKey: semanticAppQueryLocusKey(plan.project.projectKey, canonicalRequest),
        epochKeys: semanticRuntimeRoutedAppQueryEpochKeys(
          this.workspace.workspaceKey,
          plan.project.projectKey,
          plan.project.inputGeneration.revision,
          canonicalRequest,
        ),
        materializationPolicy: semanticAppQueryMaterializationPolicy(canonicalRequest, catalogRow.materializationPolicy),
        planningReads: plan.planningReads,
        projectInputGenerations: [plan.project.inputGeneration],
        readComputationGenerations: () => openedApp == null
          ? []
          : [openedApp.analysisGenerationReference],
        kernelBoundary: 'observe-only',
        shouldReuseRetainedAnswer: () =>
          shouldDisposeAppAfterRoutedQuery(request, inquiryProfile) || cachedBefore != null,
        disposeAnswerSideEffects: (transaction) => {
          return this.disposeRoutedAppAnswerSideEffects(
            disposeApp ? openedApp ?? cachedBefore : null,
            typeSystemDependencyCacheClearPolicy,
            transaction.token,
          );
        },
      },
      (transaction) => {
        const app = this.openPlannedApp(plan, transaction, cachePreflight);
        openedApp = app;
        return app.answerRoutedQuery({
          ...canonicalRequest,
          inquiryProfile,
        }, request.pagePolicy ?? null, transaction);
      },
    );
    const profiled = routedAnswerStartedAt == null || routedPreflightCompletedAt == null
      ? result
      : withRoutedAnswerProfile(
          result,
          routedAnswerStartedAt,
          routedPreflightCompletedAt,
        );
    return projectSemanticAppQueryContinuations(request, profiled, disposeApp);
  }

  async answerAppQueries(
    request: SemanticRuntimeAppQueryBatchRequest,
  ): Promise<SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult>> {
    let queries = [...request.queries];
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(
      request.inquiryProfile ?? defaultInquiryProfileForRoutedAppQueryBatch(queries),
    );
    const allRuntimeStatic = queries.every(isRuntimeStaticAppQuery);
    const allUnsupported = queries.every((query) =>
      answerSemanticAppQuerySelectorProblem(query) != null
    );
    if (allRuntimeStatic || allUnsupported) {
      if (allRuntimeStatic) {
        queries = queries.map((query) =>
          bindRuntimeStaticQueryPage(this.workspace.workspaceKey, query, request.pagePolicy)
        );
      }
      return projectSemanticAppQueryBatchContinuations(
        queries,
        this.answerPreAppWorldQueryBatch(queries, inquiryProfile, request.pagePolicy ?? null),
      );
    }
    const routedAnswerStartedAt = request.telemetry == null ? null : performance.now();
    const typeSystemDependencyCacheClearPolicy = normalizeTypeSystemDependencyCacheClearPolicy(
      typeSystemDependencyCacheClearPolicyForRoutedQuery(request, inquiryProfile),
    );
    // Planning capture and compatible-app lookup are one synchronous routed preflight. Share only this exact proof;
    // retained-query validation and every publication/managed-operation boundary still create fresh scopes.
    const cachePreflightValidationScope = new ComputationReadValidationScope();
    const plan = this.planOpenApp({
      projectKey: request.projectKey,
      sourceFilePath: appQueryBatchSourceFilePath(request),
      analysisDepth: routedAppQueryBatchAnalysisDepth(request),
      applicationEntrypointPolicy: request.applicationEntrypointPolicy,
      templateAnalysisBreadth: routedAppQueryBatchTemplateAnalysisBreadth(request),
      includeAuthoringTemplates: request.includeAuthoringTemplates ?? appQueryBatchNeedsAuthoringTemplates(queries),
      authoringTemplateSourceFiles: request.authoringTemplateSourceFiles ?? appQueryBatchAuthoringTemplateSourceFiles(queries),
      authoringTemplateLimit: request.authoringTemplateLimit,
      telemetry: {
        ...(request.telemetry ?? {}),
        inquiryProfile,
      },
    }, cachePreflightValidationScope, appQueryBatchSourceFilePaths(request), queries.some(appQueryNeedsReferenceFamily));
    const canonicalQueries = queries.map((query) =>
      bindProjectQueryPage(
        plan.project,
        canonicalizeAppQueryForProject(plan.project, query),
        request.pagePolicy,
      )
    );
    if (canonicalQueries.every(isAppWorldFreeAppQuery)) {
      return projectSemanticAppQueryBatchContinuations(
        canonicalQueries,
        this.answerAppWorldFreeQueryBatch(
          plan,
          canonicalQueries,
          inquiryProfile,
          request.pagePolicy ?? null,
          request.telemetry,
        ),
      );
    }
    const cachePreflight = this.readAppCachePreflight(plan, cachePreflightValidationScope);
    const routedPreflightCompletedAt = routedAnswerStartedAt == null ? null : performance.now();
    const disposeApp = shouldDisposeAppAfterRoutedQuery(request, inquiryProfile)
      && (cachePreflight.cachedApp == null || request.appRetention === 'dispose-app');
    const result = this.answerAppWorldQueryBatch(
      request,
      plan,
      canonicalQueries,
      inquiryProfile,
      cachePreflight,
      typeSystemDependencyCacheClearPolicy,
      disposeApp,
    );
    const profiledResult = routedAnswerStartedAt == null || routedPreflightCompletedAt == null
      ? result
      : withRoutedAnswerProfile(
          result,
          routedAnswerStartedAt,
          routedPreflightCompletedAt,
        );
    return projectSemanticAppQueryBatchContinuations(canonicalQueries, profiledResult, disposeApp);
  }

  private answerPreAppWorldQueryBatch(
    queries: readonly SemanticAppQuery[],
    inquiryProfile: SemanticRuntimeInquiryProfile,
    pagePolicy: SemanticRuntimePagePolicy | null,
  ): SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult> {
    return this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: 'app-query-batch',
        queryKey: semanticRuntimePreAppWorldQueryBatchKey(queries),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(pagePolicy),
        locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
        materializationPolicy: semanticAppQueryBatchMaterializationPolicy(queries),
        kernelBoundary: 'observe-only',
      },
      (transaction) => {
        const rows = queries.map((query, index) =>
          this.preAppWorldBatchRow(query, index, inquiryProfile, pagePolicy, transaction)
        );
        const value: SemanticRuntimeAppQueryBatchResult = {
          projectKey: null,
          analysisDepth: null,
          applicationEntrypointPolicy: null,
          templateAnalysisBreadth: null,
          displayText: appQueryBatchDisplayText({
            projectKey: null,
            analysisDepth: null,
            applicationEntrypointPolicy: null,
            templateAnalysisBreadth: null,
            rows,
            appWorldOpened: false,
            includeAuthoringTemplates: false,
            authoringTemplateSourceFileCount: 0,
            includeAppProfile: false,
            includeAppQueryClaimProfiles: false,
          }),
          includeAuthoringTemplates: false,
          authoringTemplateSourceFileCount: 0,
          authoringTemplateLimit: 0,
          queryCount: rows.length,
          rows,
          appWorldOpened: false,
          appProfile: null,
          appQueryClaimProfiles: [],
        };
        return answer(
          SemanticRuntimeAnswerResult.Answered,
          `Answered ${rows.length} pre-app-world query claim(s) without selecting a project or opening an app epoch.`,
          value,
          COMPLETE_COLLECTION_ANSWER_OPTIONS,
        );
      },
    );
  }

  private preAppWorldBatchRow(
    query: SemanticAppQuery,
    index: number,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction,
  ): SemanticRuntimeAppQueryBatchResult['rows'][number] {
    const childQuery = {
      ...query,
      inquiryProfile: query.inquiryProfile ?? inquiryProfile,
    };
    const unsupportedSelectorAnswer = answerSemanticAppQuerySelectorProblem(childQuery);
    const shapedChildQuery = semanticAppQueryCatalogShape(childQuery);
    const childInquiryProfile = normalizeSemanticRuntimeInquiryProfile(childQuery.inquiryProfile);
    const catalogRow = semanticAppQueryCatalogRow(shapedChildQuery.kind as SemanticAppQueryKind);
    const materializationPolicy = semanticAppQueryMaterializationPolicy(shapedChildQuery, catalogRow.materializationPolicy);
    return {
      index,
      queryKind: shapedChildQuery.kind,
      materializationPolicy,
      answer: this.answerRuntimeQuery(
        {
          inquiryProfile: childInquiryProfile,
          queryKind: shapedChildQuery.kind,
          queryKey: unsupportedSelectorAnswer == null
            ? semanticRuntimeStaticAppQueryKey(shapedChildQuery)
            : `selector-preflight|${semanticAppQueryRequestKey(childQuery)}`,
          responsePolicyKey: semanticRuntimePagePolicyReuseKey(
            unsupportedSelectorAnswer == null && catalogRow.supportsPaging ? pagePolicy : null,
          ),
          locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
          epochKeys: [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
          materializationPolicy,
          kernelBoundary: 'observe-only',
        },
        () => unsupportedSelectorAnswer ?? withSemanticAppQueryContinuations(
          shapedChildQuery,
          answerRuntimeStaticAppQuery(shapedChildQuery),
          catalogRow,
        ),
        transaction,
      ),
    };
  }

  private answerAppWorldFreeQueryBatch(
    plan: SemanticAppOpenPlan,
    canonicalQueries: readonly SemanticAppQuery[],
    inquiryProfile: SemanticRuntimeInquiryProfile,
    pagePolicy: SemanticRuntimePagePolicy | null,
    telemetry: OpenSemanticAppOptions['telemetry'],
  ): SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult> {
    let evaluationAccess: StaticProjectEvaluationAccess<null> | null = null;
    let evaluationResult: StaticProjectEvaluationResult | null = null;
    let evaluationProfile: SemanticRuntimeAppWorldFreeProfileSummary | null = null;
    const result = this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: 'app-query-batch',
        queryKey: semanticRuntimeAppWorldFreeQueryBatchKey(plan.project.projectKey, plan.analysisDepth, canonicalQueries),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(pagePolicy),
        locusKey: semanticRuntimeRoutedAppQueryBatchLocusKey(plan.project.projectKey, canonicalQueries),
        epochKeys: semanticRuntimeRoutedAppQueryBatchEpochKeys(
          this.workspace.workspaceKey,
          plan.project.projectKey,
          plan.project.inputGeneration.revision,
          canonicalQueries,
        ),
        materializationPolicy: semanticAppQueryBatchMaterializationPolicy(canonicalQueries),
        planningReads: plan.planningReads,
        projectInputGenerations: [plan.project.inputGeneration],
        readComputationGenerations: () => evaluationAccess == null
          ? []
          : [evaluationAccess.generation.computationAuthority],
        kernelBoundary: 'observe-only',
      },
      (transaction) => {
        const readEvaluation = (): StaticProjectEvaluationResult => {
          evaluationAccess ??= this.projectEvaluations.acquire(plan.project, aureliaAppProjectEvaluationProfile);
          evaluationResult = evaluationAccess.readBaseline();
          return evaluationResult;
        };
        const rows = canonicalQueries.map((query, index) =>
          this.appWorldFreeBatchRow(
            plan,
            query,
            index,
            inquiryProfile,
            readEvaluation,
            () => evaluationAccess == null ? [] : [evaluationAccess.generation.computationAuthority],
            pagePolicy,
            transaction,
          )
        );
        const value: SemanticRuntimeAppQueryBatchResult = {
          projectKey: plan.project.projectKey,
          analysisDepth: plan.analysisDepth,
          applicationEntrypointPolicy: null,
          templateAnalysisBreadth: null,
          displayText: appQueryBatchDisplayText({
            projectKey: plan.project.projectKey,
            analysisDepth: plan.analysisDepth,
            applicationEntrypointPolicy: null,
            templateAnalysisBreadth: null,
            rows,
            appWorldOpened: false,
            includeAuthoringTemplates: false,
            authoringTemplateSourceFileCount: 0,
            includeAppProfile: false,
            includeAppQueryClaimProfiles: false,
          }),
          includeAuthoringTemplates: false,
          authoringTemplateSourceFileCount: 0,
          authoringTemplateLimit: 0,
          queryCount: rows.length,
          rows,
          appWorldOpened: false,
          appProfile: null,
          appQueryClaimProfiles: [],
        };
        const batchAnswer = answer(
          SemanticRuntimeAnswerResult.Answered,
          `Answered ${rows.length} app-world-free query claim(s) for '${plan.project.projectKey}' without opening an app epoch.`,
          value,
          COMPLETE_COLLECTION_ANSWER_OPTIONS,
        );
        evaluationProfile = appWorldFreeEvaluationProfileSummary(
          evaluationAccess,
          evaluationResult,
          telemetry,
        );
        return batchAnswer;
      },
    );
    return withAppWorldFreeEvaluationProfile(result, evaluationProfile);
  }

  private appWorldFreeBatchRow(
    plan: SemanticAppOpenPlan,
    query: SemanticAppQuery,
    index: number,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    readEvaluation: () => StaticProjectEvaluationResult,
    readEvaluationGenerations: () => readonly ComputationGenerationReference[],
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction,
  ): SemanticRuntimeAppQueryBatchResult['rows'][number] {
    const childQuery = {
      ...query,
      inquiryProfile: query.inquiryProfile ?? inquiryProfile,
    };
    const unsupportedSelectorAnswer = answerSemanticAppQuerySelectorProblem(childQuery);
    const shapedChildQuery = semanticAppQueryCatalogShape(childQuery);
    const childInquiryProfile = normalizeSemanticRuntimeInquiryProfile(childQuery.inquiryProfile);
    const catalogRow = semanticAppQueryCatalogRow(shapedChildQuery.kind as SemanticAppQueryKind);
    const materializationPolicy = semanticAppQueryMaterializationPolicy(shapedChildQuery, catalogRow.materializationPolicy);
    return {
      index,
      queryKind: shapedChildQuery.kind,
      materializationPolicy,
      answer: this.answerRuntimeQuery(
        {
          inquiryProfile: childInquiryProfile,
          queryKind: shapedChildQuery.kind,
          queryKey: unsupportedSelectorAnswer == null
            ? semanticRuntimeAppWorldFreeQueryKey(plan.project.projectKey, shapedChildQuery)
            : `selector-preflight|${semanticAppQueryRequestKey(childQuery)}`,
          responsePolicyKey: semanticRuntimePagePolicyReuseKey(
            unsupportedSelectorAnswer == null && catalogRow.supportsPaging ? pagePolicy : null,
          ),
          locusKey: semanticAppQueryLocusKey(plan.project.projectKey, shapedChildQuery),
          epochKeys: semanticRuntimeRoutedAppQueryEpochKeys(
            this.workspace.workspaceKey,
            plan.project.projectKey,
            plan.project.inputGeneration.revision,
            shapedChildQuery,
          ),
          materializationPolicy,
          planningReads: plan.planningReads,
          projectInputGenerations: [plan.project.inputGeneration],
          readComputationGenerations: readEvaluationGenerations,
          kernelBoundary: 'observe-only',
        },
        () => unsupportedSelectorAnswer ?? withSemanticAppQueryContinuations(
          shapedChildQuery,
          answerAppWorldFreeQuery(plan.project, shapedChildQuery, readEvaluation),
          catalogRow,
        ),
        transaction,
      ),
    };
  }

  private answerAppWorldQueryBatch(
    request: SemanticRuntimeAppQueryBatchRequest,
    plan: SemanticAppOpenPlan,
    canonicalQueries: readonly SemanticAppQuery[],
    inquiryProfile: SemanticRuntimeInquiryProfile,
    cachePreflight: SemanticAppCachePreflight,
    typeSystemDependencyCacheClearPolicy: SemanticTypeSystemDependencyCacheClearPolicy,
    disposeApp: boolean,
  ): SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult> {
    assertCompatibleRoutedAppRetention({ ...request, queries: canonicalQueries });
    const cachedBefore = cachePreflight.cachedApp;
    let openedApp: SemanticApp | null = null;
    return this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: 'app-query-batch',
        queryKey: semanticRuntimeRoutedAppQueryBatchKey({ ...request, queries: canonicalQueries }, plan),
        responsePolicyKey: routedPagePolicyReuseKey(request.pagePolicy, cachedBefore, canonicalQueries),
        locusKey: semanticRuntimeRoutedAppQueryBatchLocusKey(plan.project.projectKey, canonicalQueries),
        epochKeys: semanticRuntimeRoutedAppQueryBatchEpochKeys(
          this.workspace.workspaceKey,
          plan.project.projectKey,
          plan.project.inputGeneration.revision,
          canonicalQueries,
        ),
        materializationPolicy: semanticAppQueryBatchMaterializationPolicy(canonicalQueries),
        planningReads: plan.planningReads,
        projectInputGenerations: [plan.project.inputGeneration],
        readComputationGenerations: () => openedApp == null
          ? []
          : [openedApp.analysisGenerationReference],
        kernelBoundary: 'observe-only',
        shouldReuseRetainedAnswer: () =>
          request.includeAppProfile !== true
          && request.includeAppQueryClaimProfiles !== true
          && (shouldDisposeAppAfterRoutedQuery(request, inquiryProfile) || cachedBefore != null),
        disposeAnswerSideEffects: (transaction) => {
          return this.disposeRoutedAppAnswerSideEffects(
            disposeApp ? openedApp ?? cachedBefore : null,
            typeSystemDependencyCacheClearPolicy,
            transaction.token,
          );
        },
      },
      (transaction) => {
        const app = this.openPlannedApp(plan, transaction, cachePreflight);
        openedApp = app;
        const rows = canonicalQueries.map((query, index) =>
          this.appWorldBatchRow(plan, app, query, index, inquiryProfile, request.pagePolicy ?? null, transaction)
        );
        const includeAppProfile = request.includeAppProfile === true;
        const includeAppQueryClaimProfiles = request.includeAppQueryClaimProfiles === true;
        const appSummary = includeAppProfile || includeAppQueryClaimProfiles
          ? app.cacheSummary(8, false, transaction.token)
          : null;
        const value: SemanticRuntimeAppQueryBatchResult = {
          projectKey: plan.project.projectKey,
          analysisDepth: plan.analysisDepth,
          applicationEntrypointPolicy: plan.applicationEntrypointPolicy,
          templateAnalysisBreadth: plan.templateAnalysisBreadth,
          displayText: appQueryBatchDisplayText({
            projectKey: plan.project.projectKey,
            analysisDepth: plan.analysisDepth,
            applicationEntrypointPolicy: plan.applicationEntrypointPolicy,
            templateAnalysisBreadth: plan.templateAnalysisBreadth,
            rows,
            appWorldOpened: true,
            includeAuthoringTemplates: plan.includeAuthoringTemplates,
            authoringTemplateSourceFileCount: plan.authoringTemplateSourceFiles.length,
            includeAppProfile,
            includeAppQueryClaimProfiles,
          }),
          includeAuthoringTemplates: plan.includeAuthoringTemplates,
          authoringTemplateSourceFileCount: plan.authoringTemplateSourceFiles.length,
          authoringTemplateLimit: plan.authoringTemplateLimit,
          queryCount: rows.length,
          rows,
          appWorldOpened: true,
          appProfile: includeAppProfile ? appSummary?.profile ?? null : null,
          appQueryClaimProfiles: includeAppQueryClaimProfiles ? appSummary?.queryClaimProfiles ?? [] : [],
        };
        return withAnswerAppAnalysisShape(
          answer(
            SemanticRuntimeAnswerResult.Answered,
            `Answered ${rows.length} routed app query claim(s) for '${plan.project.projectKey}' at analysisDepth='${plan.analysisDepth}'.`,
            value,
            COMPLETE_COLLECTION_ANSWER_OPTIONS,
          ),
          plan.analysisDepth,
          plan.applicationEntrypointPolicy,
          plan.templateAnalysisBreadth,
        );
      },
    );
  }

  private appWorldBatchRow(
    plan: SemanticAppOpenPlan,
    app: SemanticApp,
    query: SemanticAppQuery,
    index: number,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction,
  ): SemanticRuntimeAppQueryBatchResult['rows'][number] {
    // A project-frame page in a mixed batch is still a project-frame page. Reuse
    // the same producer and exact input proof as the standalone request instead
    // of minting an app-generation cursor that its advertised target cannot read.
    if (isAppWorldFreeAppQuery(query)) {
      let evaluation: StaticProjectEvaluationAccess<null> | null = null;
      return this.appWorldFreeBatchRow(
        plan, query, index, inquiryProfile,
        () => {
          evaluation ??= this.projectEvaluations.acquire(plan.project, aureliaAppProjectEvaluationProfile);
          return evaluation.readBaseline();
        },
        () => evaluation == null ? [] : [evaluation.generation.computationAuthority],
        pagePolicy, transaction,
      );
    }
    const childQuery = {
      ...query,
      inquiryProfile: query.inquiryProfile ?? inquiryProfile,
    };
    const catalogRow = semanticAppQueryCatalogRow(childQuery.kind as SemanticAppQueryKind);
    return {
      index,
      queryKind: childQuery.kind,
      materializationPolicy: semanticAppQueryMaterializationPolicy(childQuery, catalogRow.materializationPolicy),
      answer: app.answerRoutedQuery(childQuery, pagePolicy, transaction),
    };
  }

  async openApp(options: OpenSemanticAppOptions = {}): Promise<SemanticApp> {
    return this.openPlannedApp(this.planOpenApp(options));
  }

  private answerRuntimeQuery<TValue>(
    input: SemanticRuntimeQueryClaimInput,
    materialize: (
      transaction: SemanticAnswerTransaction,
      receipt: SemanticRuntimeAnalysisReceiptBuilder,
    ) => SemanticRuntimeAnswer<TValue>,
    enclosingTransaction: SemanticAnswerTransaction | null = null,
  ): SemanticRuntimeAnswer<TValue> {
    const transaction = enclosingTransaction ?? new SemanticAnswerTransaction();
    const ownsTransaction = enclosingTransaction == null;
    const savepoint = transaction.savepoint();
    // App-epoch profiles retain unbounded claim metadata until the owner retires. A comparison's
    // private epoch retires inside this transaction, so its graph must not outlive the operation.
    // Session profiles keep the usual bounded retention and exact retained-answer validation.
    const queryClaims = input.isolatedAppEpoch
      && queryClaimRetentionPolicyForProfile(input.inquiryProfile).retentionKind === QueryClaimRetentionKind.RetainForAppEpoch
      ? new QueryClaimGraph(input.inquiryProfile)
      : this.runtimeQueryClaimsForProfile(input.inquiryProfile);
    const receiptBuilder = this.createAnalysisReceiptBuilder(transaction);
    receiptBuilder.observeProjectInputReads(input.planningReads ?? []);
    let observedReceipt: SemanticRuntimeAnalysisReceipt | null = null;
    const kernelBoundary = input.kernelBoundary ?? 'dispose-answer-local';
    const answerTransaction = transaction.boundaryFor(receiptBuilder);
    const disposeAnswerSideEffects = input.disposeAnswerSideEffects == null
      ? undefined
      : () => input.disposeAnswerSideEffects?.(transaction) ?? null;
    const boundary = kernelBoundary === 'observe-only'
      ? {
        shouldReuseRetainedAnswer: input.shouldReuseRetainedAnswer,
        requiredAnswerLeaseKind: SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND,
        answerTransaction,
        composeRetainedAnswerLease: (lease: QueryClaimAnswerLease) =>
          this.composeRetainedAnalysisReceipt(receiptBuilder, lease),
        sealAnswerLease: () => this.sealAnalysisReceipt(
          receiptBuilder,
          input.readComputationGenerations?.() ?? [],
        ),
        observeAnswerLease: (lease: QueryClaimAnswerLease) => {
          observedReceipt = this.observeAnalysisReceipt(receiptBuilder, lease);
        },
        readKernelSnapshot: () => this.workspace.store.readTelemetrySnapshot(),
        disposeAnswerSideEffects,
      }
      : {
        shouldReuseRetainedAnswer: input.shouldReuseRetainedAnswer,
        requiredAnswerLeaseKind: SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND,
        answerTransaction,
        composeRetainedAnswerLease: (lease: QueryClaimAnswerLease) =>
          this.composeRetainedAnalysisReceipt(receiptBuilder, lease),
        sealAnswerLease: () => this.sealAnalysisReceipt(
          receiptBuilder,
          input.readComputationGenerations?.() ?? [],
        ),
        observeAnswerLease: (lease: QueryClaimAnswerLease) => {
          observedReceipt = this.observeAnalysisReceipt(receiptBuilder, lease);
        },
        readKernelMarker: () => this.workspace.store.markLifetime(),
        readKernelSnapshot: () => this.workspace.store.readTelemetrySnapshot(),
        disposeKernelSince: (marker: KernelStoreLifetimeMarker) => this.workspace.store.disposeSince(marker),
        disposeAnswerSideEffects,
      };
    try {
      const claimed = queryClaims.answer({
        queryKind: input.queryKind,
        queryKey: input.queryKey,
        responsePolicyKey: input.responsePolicyKey,
        locusKey: input.locusKey ?? semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: input.epochKeys ?? [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
        materializationPolicy: input.materializationPolicy,
      }, () => this.materializeAnalysisAnswer(
        transaction,
        receiptBuilder,
        input.projectInputGenerations ?? [],
        () => materialize(transaction, receiptBuilder),
      ), boundary);
      if (observedReceipt == null) {
        throw new Error(`Semantic runtime query '${input.queryKind}' returned without an exact analysis receipt.`);
      }
      // Includes cancellation during the final host validation of a retained answer.
      input.signal?.throwIfAborted();
      const projected = withSemanticRuntimeAnalysisReceipt(claimed, observedReceipt);
      if (ownsTransaction) {
        transaction.commit();
      }
      return projected;
    } catch (error) {
      let failure: unknown = error;
      try {
        const failureReceipt = this.sealAnalysisReceipt(
          receiptBuilder,
          input.readComputationGenerations?.() ?? [],
        );
        failureReceipt.dispose();
        transaction.tryObserveFailedBuilder(receiptBuilder);
      } catch (receiptError) {
        if (!isSemanticRuntimeAnalysisCurrentnessError(error)) {
          failure = new AggregateError(
            [error, receiptError],
            `Semantic runtime query '${input.queryKind}' failed and its exact failure-path proof could not be composed.`,
          );
        }
      }
      transaction.rollbackTo(savepoint);
      if (ownsTransaction) {
        transaction.rollback();
      }
      throw failure;
    } finally {
      (observedReceipt as SemanticRuntimeAnalysisReceipt | null)?.dispose();
      this.releaseAnalysisReceiptBuilder(receiptBuilder);
    }
  }

  /** @internal Create one exact answer-basis builder rooted in this runtime's resolved source world. */
  createAnalysisReceiptBuilder(
    transaction: SemanticAnswerTransaction | null = null,
  ): SemanticRuntimeAnalysisReceiptBuilder {
    const builder = new SemanticRuntimeAnalysisReceiptBuilder(this.workspace.sourceWorld, this.analysisLifetime);
    if (transaction != null) {
      this.analysisTransactionsByBuilder.set(builder, transaction);
    }
    return builder;
  }

  /** @internal Release the explicit owner association after one answer frame closes. */
  releaseAnalysisReceiptBuilder(builder: SemanticRuntimeAnalysisReceiptBuilder): void {
    this.analysisTransactionsByBuilder.delete(builder);
  }

  /** @internal Capture synchronous lazy host reads while one answer is materialized. */
  materializeAnalysisAnswer<TValue>(
    transaction: SemanticAnswerTransaction,
    builder: SemanticRuntimeAnalysisReceiptBuilder,
    generations: readonly SemanticRuntimeProjectInputGeneration[],
    materialize: () => TValue,
  ): TValue {
    const uniqueGenerations = [...new Set(generations)];
    const scopes = uniqueGenerations.map((generation) => ({
      generation,
      scope: generation.createReadScope(
        `semantic-answer:${this.nextAnalysisReadScopeOrdinal++}`,
      ),
    }));
    transaction.enterBuilder(builder);
    this.activeAnalysisTransactions.push(transaction);
    try {
      const run = (index: number): TValue => {
        const entry = scopes[index];
        return entry == null
          ? materialize()
          : entry.generation.withReadScope(entry.scope, () => run(index + 1));
      };
      return run(0);
    } finally {
      for (const { scope } of scopes) {
        builder.observeProjectInputReads(scope.readRegisteredInputs());
      }
      const activeTransaction = this.activeAnalysisTransactions.pop();
      if (activeTransaction !== transaction) {
        throw new Error('Semantic runtime answer transactions closed out of order.');
      }
      transaction.leaveBuilder(builder);
    }
  }

  /** @internal Whether an opaque graph token belongs to a currently materializing answer in this runtime. */
  isAnalysisTransactionTokenActive(token: object): boolean {
    return this.activeAnalysisTransactions.some((transaction) => transaction.token === token);
  }

  /** @internal Seal committed computation leaves only while their owning answer is still admitted. */
  sealAnalysisReceipt(
    builder: SemanticRuntimeAnalysisReceiptBuilder,
    generations: readonly ComputationGenerationReference[],
    additionalReads: readonly SemanticRuntimeProjectInputRead[] = [],
  ): SemanticRuntimeAnalysisReceipt {
    builder.observeProjectInputReads(additionalReads);
    for (const generation of generations) {
      builder.observeCommittedGeneration(this.computationLifecycle, generation);
    }
    return builder.seal();
  }

  /** @internal Fork a graph-owned lease and compose it into every enclosing runtime answer. */
  observeAnalysisReceipt(
    owner: SemanticRuntimeAnalysisReceiptBuilder,
    lease: QueryClaimAnswerLease,
  ): SemanticRuntimeAnalysisReceipt {
    if (!(lease instanceof SemanticRuntimeAnalysisReceipt)) {
      throw new Error(
        `Semantic answer lease '${lease.kind}' is not a semantic-runtime analysis receipt.`,
      );
    }
    const transaction = this.analysisTransactionsByBuilder.get(owner);
    if (transaction == null) {
      throw new Error('Semantic analysis receipt owner is not registered with an answer transaction.');
    }
    return transaction.observeReceipt(owner, lease);
  }

  /** @internal Compose a retained historical proof with this invocation's reads without mutating the live owner. */
  composeRetainedAnalysisReceipt(
    owner: SemanticRuntimeAnalysisReceiptBuilder,
    lease: QueryClaimAnswerLease,
  ): SemanticRuntimeAnalysisReceipt {
    if (!(lease instanceof SemanticRuntimeAnalysisReceipt)) {
      throw new Error(
        `Semantic answer lease '${lease.kind}' is not a semantic-runtime analysis receipt.`,
      );
    }
    const aggregate = this.createAnalysisReceiptBuilder();
    aggregate.observeBuilder(owner);
    aggregate.observeReceipt(lease);
    return aggregate.seal();
  }

  private runtimeQueryClaimsForProfile(
    profile: SemanticRuntimeInquiryProfile | string | null | undefined,
  ): QueryClaimGraph {
    const normalized = normalizeSemanticRuntimeInquiryProfile(profile ?? DEFAULT_SEMANTIC_RUNTIME_INQUIRY_PROFILE);
    const existing = this.queryClaimsByProfile.get(normalized);
    if (existing != null) {
      return existing;
    }
    const graph = new QueryClaimGraph(normalized);
    this.queryClaimsByProfile.set(normalized, graph);
    return graph;
  }

  private runtimeQueryClaimProfileSummaries(
    rowLimit: number,
    includeRows: boolean,
  ): readonly SemanticRuntimeCachedAppQueryClaimProfileSummary[] {
    return [...this.queryClaimsByProfile.entries()]
      .map(([inquiryProfile, queryClaims]) =>
        queryClaimProfileSummaryForCacheOverview(inquiryProfile, queryClaims, rowLimit, includeRows)
      )
      .sort((left, right) => left.inquiryProfile.localeCompare(right.inquiryProfile));
  }

  private disposeRuntimeQueryClaims(reason: QueryClaimDisposalReason): number {
    let disposed = 0;
    const policy = queryClaimDisposalPolicy(reason);
    for (const graph of this.queryClaimsByProfile.values()) {
      disposed += graph.dispose(policy);
    }
    return disposed;
  }

  private disposeRoutedAppAnswerSideEffects(
    appToDispose: SemanticApp | null,
    typeSystemDependencyCacheClearPolicy: SemanticTypeSystemDependencyCacheClearPolicy,
    transactionToken?: object,
  ): QueryClaimAnswerDisposalSummary | null {
    let disposal: QueryClaimAnswerDisposalSummary | null = null;
    if (appToDispose != null) {
      const disposed = this.disposeCachedAppEpochs(QueryClaimDisposalReason.AppEpochDisposed, transactionToken, appToDispose);
      disposal = {
        queryClaims: disposed.queryClaimRecords,
        kernel: disposed.kernel,
      };
    }

    if (typeSystemDependencyCacheClearPolicy !== 'preserve') {
      const cleared = clearTypeSystemCompilerHostSourceFileCache(typeSystemDependencyCacheClearPolicy);
      disposal = {
        ...(disposal ?? {}),
        typeSystemDependencyCache: {
          policy: cleared.policy,
          sourceFiles: cleared.entries,
          sourceTextCharacters: cleared.sourceTextCharacters,
          nodeModuleSourceFiles: cleared.nodeModuleEntries,
          nodeModuleSourceTextCharacters: cleared.nodeModuleSourceTextCharacters,
          declarationSourceFiles: cleared.declarationEntries,
          declarationSourceTextCharacters: cleared.declarationSourceTextCharacters,
          defaultLibrarySourceFiles: cleared.defaultLibraryEntries,
          defaultLibrarySourceTextCharacters: cleared.defaultLibrarySourceTextCharacters,
          externalDeclarationSourceFiles: cleared.externalDeclarationEntries,
          externalDeclarationSourceTextCharacters: cleared.externalDeclarationSourceTextCharacters,
          remainingSourceFiles: cleared.remainingEntries,
        },
      };
    }
    return disposal;
  }

  private disposeRuntimeQueryClaimsByPolicy(
    policy: QueryClaimDisposalPolicy,
    inquiryProfile: SemanticRuntimeInquiryProfile | null,
  ): number {
    let disposed = 0;
    for (const [profile, graph] of this.queryClaimsByProfile.entries()) {
      if (inquiryProfile != null && profile !== inquiryProfile) {
        continue;
      }
      disposed += graph.dispose(policy);
    }
    return disposed;
  }

  private disposeRuntimeQueryClaimProfilesByPolicy(
    policy: QueryClaimDisposalPolicy,
    inquiryProfile: SemanticRuntimeInquiryProfile | null,
  ): readonly SemanticRuntimeQueryClaimDisposeProfileSummary[] {
    const summaries: SemanticRuntimeQueryClaimDisposeProfileSummary[] = [];
    for (const [profile, graph] of this.queryClaimsByProfile.entries()) {
      if (inquiryProfile != null && profile !== inquiryProfile) {
        continue;
      }
      const disposal = graph.disposeWithSummary(policy);
      if (disposal.disposedRecords === 0) {
        continue;
      }
      summaries.push({
        scope: 'runtime',
        projectKey: null,
        inquiryProfile: profile,
        disposal,
      });
    }
    return summaries;
  }

  private disposeCachedAppQueryClaimsByPolicy(
    policy: QueryClaimDisposalPolicy,
    inquiryProfile: SemanticRuntimeInquiryProfile | null,
    projectKey: string | null,
  ): number {
    let disposed = 0;
    for (const app of this.appsByCacheKey.values()) {
      if (projectKey != null && app.project.projectKey !== projectKey) {
        continue;
      }
      disposed += app.disposeQueryClaimsByPolicy(policy, inquiryProfile);
    }
    return disposed;
  }

  private disposeCachedAppQueryClaimProfilesByPolicy(
    policy: QueryClaimDisposalPolicy,
    inquiryProfile: SemanticRuntimeInquiryProfile | null,
    projectKey: string | null,
  ): readonly SemanticRuntimeQueryClaimDisposeProfileSummary[] {
    const summaries: SemanticRuntimeQueryClaimDisposeProfileSummary[] = [];
    for (const app of this.appsByCacheKey.values()) {
      if (projectKey != null && app.project.projectKey !== projectKey) {
        continue;
      }
      summaries.push(...app.disposeQueryClaimProfilesByPolicy(policy, inquiryProfile));
    }
    return summaries;
  }

  private projectForQueryClaimDisposal(
    request: SemanticRuntimeQueryClaimDisposeRequest,
  ): ProjectBootFrame | null {
    if (request.projectKey != null) {
      return selectProject(this.workspace.projects, request.projectKey);
    }
    const sourceFilePath = normalizeSourceFilePathOption(request.sourceFile?.filePath ?? request.sourceFilePath);
    return sourceFilePath == null ? null : this.selectProjectForSourceFile(sourceFilePath);
  }

  private planOpenApp(
    options: OpenSemanticAppOptions,
    validationScope?: ComputationReadValidationScope,
    sourceFilePaths: readonly string[] = [],
    projectWideAuthoring = false,
  ): SemanticAppOpenPlan {
    const planningReads = new Map<string, SemanticRuntimeProjectInputRead>();
    this.activePlanningReadCollectors.push(planningReads);
    try {
      const analysisDepth = normalizeSemanticAppAnalysisDepth(options.analysisDepth);
      const applicationEntrypointPolicy = normalizeSemanticApplicationEntrypointPolicy(
        options.applicationEntrypointPolicy,
      );
      const templateAnalysisBreadth = normalizeSemanticTemplateAnalysisBreadth(options.templateAnalysisBreadth);
      const includeAuthoringTemplates = options.includeAuthoringTemplates === true;
      const includeCompilerOccurrencePrecedents = options.includeCompilerOccurrencePrecedents === true;
      const sourceFilePath = normalizeSourceFilePathOption(options.sourceFilePath);
      const nominatedEntrySourceFilePath = normalizeSourceFilePathOption(options.nominatedEntry?.sourceFilePath);
      if (options.nominatedEntry != null && nominatedEntrySourceFilePath == null) {
        throw new SemanticAppEntryActivationError('the nominated source path is empty.');
      }
      const projectSelectionSourceFilePath = sourceFilePath ?? nominatedEntrySourceFilePath;
      const requestedAuthoringSourceFiles = normalizeAuthoringTemplateSourceFiles(options.authoringTemplateSourceFiles);
      const project = options.projectKey != null
        ? this.captureProject(selectProject(this.workspace.projects, options.projectKey), validationScope)
        : projectSelectionSourceFilePath == null
          ? this.selectDefaultProject(validationScope)
          : this.captureProject(this.selectProjectForSourceFile(projectSelectionSourceFilePath), validationScope);
      const sourcePathReadScope = project.inputGeneration.createReadScope(
        `semantic-app-open-source-path:${this.nextAnalysisReadScopeOrdinal++}`,
      );
      let projectSourceFilePath: string | null;
      let projectNominatedEntrySourceFilePath: string | null;
      let projectAuthoringSourceFiles: readonly string[];
      try {
        ({ projectSourceFilePath, projectNominatedEntrySourceFilePath, projectAuthoringSourceFiles } = project.inputGeneration.withReadScope(
          sourcePathReadScope,
          () => {
            for (const requestedSourcePath of new Set([
              ...(sourceFilePath == null ? [] : [sourceFilePath]),
              ...(nominatedEntrySourceFilePath == null ? [] : [nominatedEntrySourceFilePath]),
              ...requestedAuthoringSourceFiles,
              ...sourceFilePaths,
            ])) {
              this.assertSourcePathCompatibleWithProject(project, requestedSourcePath);
            }
            return {
              projectSourceFilePath: sourceFilePath == null
                ? null
                : canonicalProjectSourceFilePath(project, sourceFilePath),
              projectNominatedEntrySourceFilePath: nominatedEntrySourceFilePath == null
                ? null
                : canonicalProjectSourceFilePath(project, nominatedEntrySourceFilePath),
              projectAuthoringSourceFiles: canonicalProjectSourceFilePaths(project, requestedAuthoringSourceFiles),
            };
          },
        ));
      } finally {
        // Public path fallback is host-dependent even when a candidate is absent. Preserve every positive and negative
        // probe in the answer plan so retained claims and managed egress prove the exact interpretation they expose.
        this.observePlanningReads(sourcePathReadScope.readRegisteredInputs());
      }
      const authoringTemplateSourceFiles = includeAuthoringTemplates
        ? authoringTemplateSourceFilesForOpen(projectWideAuthoring ? null : projectSourceFilePath, projectAuthoringSourceFiles)
        : [];
      const authoringTemplateLimit = includeAuthoringTemplates
        ? normalizeAuthoringTemplateLimit(options.authoringTemplateLimit)
        : 0;
      const nominatedEntry = options.nominatedEntry == null
        ? null
        : normalizeSemanticAppNominatedEntry(
            projectNominatedEntrySourceFilePath as string,
            options.nominatedEntry,
          );
      const conventionTransformAdmissions = normalizeResourceConventionTransformAdmissions(
        options.conventionTransformAdmissions,
      );
      return {
        project,
        planningReads: Object.freeze(
          [...planningReads.values()].sort((left, right) => left.readKey.localeCompare(right.readKey)),
        ),
        analysisDepth,
        applicationEntrypointPolicy,
        templateAnalysisBreadth,
        includeAuthoringTemplates,
        exactAuthoringScope: projectWideAuthoring
          && (!includeAuthoringTemplates || authoringTemplateSourceFiles.length > 0 || authoringTemplateLimit != null),
        includeCompilerOccurrencePrecedents,
        authoringTemplateSourceFiles,
        authoringTemplateLimit,
        telemetry: options.telemetry ?? null,
        nominatedEntry,
        conventionTransformAdmissions,
        conventionTransformAdmissionsIdentityKey: resourceConventionTransformAdmissionsIdentityKey(
          conventionTransformAdmissions,
        ),
      };
    } finally {
      const active = this.activePlanningReadCollectors.pop();
      if (active !== planningReads) {
        throw new Error('Semantic app-open planning read collectors closed out of order.');
      }
    }
  }

  async templateCompletions(
    query: SemanticTemplateCursorQuery,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateCompletionResult>> {
    return this.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateCompletions,
      projectKey: query.projectKey,
      analysisDepth: query.analysisDepth ?? SemanticAppAnalysisDepth.BindingObservation,
      applicationEntrypointPolicy: query.applicationEntrypointPolicy,
      templateAnalysisBreadth: query.templateAnalysisBreadth,
      includeAuthoringTemplates: query.includeAuthoringTemplates ?? true,
      authoringTemplateSourceFiles: query.authoringTemplateSourceFiles,
      authoringTemplateLimit: query.authoringTemplateLimit,
      inquiryProfile: 'lsp-cursor',
      appRetention: 'retain-app',
      cursor: query.cursor,
      page: query.page,
      detail: query.detail,
    }) as Promise<SemanticRuntimeAnswer<SemanticTemplateCompletionResult>>;
  }

  async templateCursorInfo(
    query: SemanticTemplateCursorQuery,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>> {
    return this.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateCursorInfo,
      projectKey: query.projectKey,
      analysisDepth: query.analysisDepth ?? SemanticAppAnalysisDepth.BindingObservation,
      applicationEntrypointPolicy: query.applicationEntrypointPolicy,
      templateAnalysisBreadth: query.templateAnalysisBreadth,
      includeAuthoringTemplates: query.includeAuthoringTemplates ?? true,
      authoringTemplateSourceFiles: query.authoringTemplateSourceFiles,
      authoringTemplateLimit: query.authoringTemplateLimit,
      inquiryProfile: 'lsp-cursor',
      appRetention: 'retain-app',
      cursor: query.cursor,
      detail: query.detail,
      diagnosticProjection: query.diagnosticProjection,
      routerComparison: query.routerComparison,
    }) as Promise<SemanticRuntimeAnswer<SemanticTemplateCursorInfoResult>>;
  }

  async templateDiagnostics(
    query: SemanticTemplateDiagnosticsQuery = {},
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateDiagnosticsResult>> {
    return this.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateDiagnostics,
      projectKey: query.projectKey,
      analysisDepth: query.analysisDepth ?? SemanticAppAnalysisDepth.BindingObservation,
      applicationEntrypointPolicy: query.applicationEntrypointPolicy,
      templateAnalysisBreadth: query.templateAnalysisBreadth,
      includeAuthoringTemplates: query.includeAuthoringTemplates ?? query.sourceFile != null,
      authoringTemplateSourceFiles: query.authoringTemplateSourceFiles,
      authoringTemplateLimit: query.authoringTemplateLimit,
      inquiryProfile: 'lsp-diagnostics',
      appRetention: 'retain-app',
      sourceFile: query.sourceFile,
      page: query.page,
      detail: query.detail,
      diagnosticProjection: query.diagnosticProjection,
    }) as Promise<SemanticRuntimeAnswer<SemanticTemplateDiagnosticsResult>>;
  }

  private openPlannedApp(
    plan: SemanticAppOpenPlan,
    transaction: SemanticAnswerTransaction | null = null,
    cachePreflight: SemanticAppCachePreflight | null = null,
  ): SemanticApp {
    if (cachePreflight != null && cachePreflight.plan !== plan) {
      throw new Error('A cache preflight may only be reused for the exact app-open plan that produced it.');
    }
    const transactionToken = transaction?.token;
    const {
      project, analysisDepth, applicationEntrypointPolicy, templateAnalysisBreadth, includeAuthoringTemplates,
      includeCompilerOccurrencePrecedents, authoringTemplateSourceFiles, authoringTemplateLimit, telemetry,
      nominatedEntry, conventionTransformAdmissions, conventionTransformAdmissionsIdentityKey,
    } = plan;
    if (
      cachePreflight != null
      && (transactionToken == null || !this.isAnalysisTransactionTokenActive(transactionToken))
    ) {
      throw new Error('A cache preflight may only be reused by its active synchronous answer transaction.');
    }
    // Routed queries perform this lookup before entering the same synchronous answer transaction. A hit is optimistic:
    // the transaction's aggregate receipt remains the exact egress proof. A miss is also authoritative only for this
    // invocation; neither result may turn into cross-operation currentness reuse.
    const existing = cachePreflight == null
      ? this.readCachedApp(plan)
      : cachePreflight.cachedApp;
    if (existing != null) {
      return existing;
    }
    const result = (() => {
      try {
        if (this.hasCachedAppForProject(project.projectKey)) {
          // A policy-mismatched request may be refused before construction. Prove that boundary before reclaiming any
          // valid incumbent answer state so an accidental default request cannot disturb an explicit aggregate cache.
          this.appAnalysisComputations.requireSupportedApplicationEntrypoints(
            project,
            applicationEntrypointPolicy,
          );
          this.disposeCachedProjectAppAnswerState(
            project.projectKey,
            QueryClaimDisposalReason.AppEpochDisposed,
            transactionToken,
          );
        }
        return this.appAnalysisComputations.prepare(project, {
          frameworkProfile: plan.frameworkProfile,
          analysisDepth,
          applicationEntrypointPolicy,
          templateAnalysisBreadth,
          includeAuthoringTemplates,
          includeCompilerOccurrencePrecedents,
          authoringTemplateSourceFiles,
          authoringTemplateLimit,
          telemetry,
          nominatedEntry,
          conventionTransformAdmissions,
        }).commit();
      } catch (error) {
        if (isSemanticApplicationEntrypointSelectionRequiredError(error)) {
          // Supported replacements need the committed family graph for incremental reconciliation. A refused
          // entrypoint has no replacement to publish, so reclaim only its stale incumbent after that decision.
          const disposedStaleApps = this.disposeStaleProjectAppEpochsAfterRefusal(
            project.projectKey,
            QueryClaimDisposalReason.AppEpochDisposed,
          );
          this.retireStaleProjectUpstreamsAfterRefusal(project.projectKey, disposedStaleApps);
        }
        throw error;
      }
    })();
    if (result.commit.state !== ComputationCommitState.Committed || result.committedGeneration == null) {
      throw computationCommitCurrentnessError(
        result.commit,
        `App analysis for ${project.projectKey} did not commit: ${result.commit.state}.`,
      );
    }
    this.retireStaleCachedApps(project.projectKey, QueryClaimDisposalReason.AppEpochDisposed);
    const kernelMarker = this.workspace.store.markLifetime();
    const committedEmission = result.committedGeneration.readCommittedEmission();
    if (committedEmission.templateAnalysisBreadth !== templateAnalysisBreadth) {
      throw new Error(
        `Committed app template analysis breadth '${committedEmission.templateAnalysisBreadth}' does not match request '${templateAnalysisBreadth}'.`,
      );
    }
    const app = new SemanticApp(
      this,
      project,
      result.committedGeneration,
      committedEmission,
      {
        frameworkProfile: plan.frameworkProfile ?? project.projectConfiguration.frameworkProfile,
        analysisDepth,
        applicationEntrypointPolicy,
        templateAnalysisBreadth,
        includeAuthoringTemplates,
        includeCompilerOccurrencePrecedents,
        authoringTemplateSourceFileCount: authoringTemplateSourceFiles.length,
        authoringTemplateLimit,
        nominatedEntryIdentityKey: nominatedEntry?.identityKey ?? null,
        conventionTransformAdmissionsIdentityKey,
        kernelMarker,
      },
    );
    this.appsByCacheKey.set(appCacheKey(plan), app);
    return app;
  }

  private readAppCachePreflight(
    plan: SemanticAppOpenPlan,
    validationScope?: ComputationReadValidationScope,
  ): SemanticAppCachePreflight {
    return Object.freeze({
      plan,
      cachedApp: this.readCachedApp(plan, validationScope),
    });
  }

  private readCachedApp(
    plan: SemanticAppOpenPlan,
    validationScope?: ComputationReadValidationScope,
  ): SemanticApp | null {
    const exactCacheKey = appCacheKey(plan);
    const exact = this.appsByCacheKey.get(exactCacheKey);
    if (exact?.isCurrent(validationScope) === true) {
      return exact;
    }
    for (const app of this.appsByCacheKey.values()) {
      if (
        app !== exact
        && app.isCurrentForCacheRequest(plan, validationScope)
      ) {
        return app;
      }
    }
    return null;
  }

  private hasCachedAppForProject(projectKey: string): boolean {
    return [...this.appsByCacheKey.values()].some((app) => app.project.projectKey === projectKey);
  }

  private retireStaleCachedApps(projectKey: string, reason: QueryClaimDisposalReason): number {
    const staleApps = new Set<SemanticApp>();
    for (const [cacheKey, app] of this.appsByCacheKey) {
      // Only this project was replaced. Reclaim revoked siblings, but never poll
      // their independent pull inputs on this path. Their own reads still validate.
      if (app.project.projectKey === projectKey ? app.isCurrent() : app.project.inputGeneration.isCurrent()) {
        continue;
      }
      this.appsByCacheKey.delete(cacheKey);
      staleApps.add(app);
    }
    let queryClaimRecords = 0;
    for (const app of staleApps) {
      queryClaimRecords += app.disposeAnswerState(reason).queryClaimRecords;
      app.retireGeneration();
      app.disposeAnswerState(reason);
    }
    return queryClaimRecords;
  }

  private retireStaleProjectUpstreamsAfterRefusal(
    projectKey: string,
    disposedStaleApps: number,
  ): void {
    if (disposedStaleApps === 0) {
      return;
    }
    this.typeSystemProjects.retire(projectKey);
    this.projectEvaluations.retireProject(projectKey);
    this.typeSystemProjects.compactProgramSources();
  }

  /** Retire stale variants after entrypoint refusal leaves them without a replacement. */
  private disposeStaleProjectAppEpochsAfterRefusal(
    projectKey: string,
    reason: QueryClaimDisposalReason,
  ): number {
    const staleApps = new Set<SemanticApp>();
    for (const [cacheKey, app] of this.appsByCacheKey) {
      if (app.project.projectKey !== projectKey || app.isCurrent()) {
        continue;
      }
      this.appsByCacheKey.delete(cacheKey);
      staleApps.add(app);
    }
    if (staleApps.size === 0) {
      return 0;
    }
    const earliestMarker = earliestKernelMarker([...staleApps].map((app) => app.kernelMarker));
    for (const app of staleApps) {
      app.disposeAnswerState(reason);
    }
    this.workspace.store.disposeUnownedSince(earliestMarker);
    for (const app of staleApps) {
      app.retireGeneration();
      app.disposeAnswerState(reason);
    }
    return staleApps.size;
  }

  /** Reclaim one project's answer-local publications while preserving every incumbent semantic generation. */
  private disposeCachedProjectAppAnswerState(
    projectKey: string,
    reason: QueryClaimDisposalReason,
    transactionToken?: object,
  ): { readonly queryClaimRecords: number; readonly kernel: KernelStoreDisposalSummary } {
    const apps = [...new Set(
      [...this.appsByCacheKey.values()].filter((app) => app.project.projectKey === projectKey),
    )];
    let queryClaimRecords = 0;
    let kernel = emptyKernelStoreDisposalSummary();
    for (const app of apps) {
      const disposed = app.disposeAnswerState(reason, transactionToken);
      queryClaimRecords += disposed.queryClaimRecords;
      kernel = sumKernelStoreDisposalSummaries(kernel, disposed.kernel);
    }
    return { queryClaimRecords, kernel };
  }

  private disposeCachedAppEpochs(
    reason: QueryClaimDisposalReason,
    transactionToken?: object,
    selectedApp?: SemanticApp,
  ): {
    readonly apps: number;
    readonly typeSystemProjects: number;
    readonly queryClaimRecords: number;
    readonly kernel: KernelStoreDisposalSummary;
  } {
    const entries = [...this.appsByCacheKey].filter(([, app]) => selectedApp == null || selectedApp === app);
    const apps = [...new Set(entries.map(([, app]) => app))];
    if (apps.length === 0) {
      return {
        apps: 0,
        typeSystemProjects: 0,
        queryClaimRecords: 0,
        kernel: {
          records: 0,
          productDetails: 0,
          hotDetails: 0,
          handleCharacters: 0,
        },
      };
    }
    const kernelBefore = this.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    const earliestMarker = earliestKernelMarker(apps.map((app) => app.kernelMarker));
    let queryClaimRecords = 0;
    for (const app of apps) {
      queryClaimRecords += app.disposeAnswerState(reason, transactionToken).queryClaimRecords;
    }
    // A chronological sweep can include direct publications from another retained app.
    // Each selected app already released its exactly owned answer state above.
    if (entries.length === this.appsByCacheKey.size) this.workspace.store.disposeUnownedSince(earliestMarker);
    for (const app of apps) {
      app.retireGeneration();
    }
    for (const app of apps) {
      app.disposeAnswerState(reason, transactionToken);
    }
    for (const [key] of entries) this.appsByCacheKey.delete(key);
    const typeSystemProjects = [...new Set(apps.map((app) => app.project.projectKey))]
      .filter((projectKey) => !this.hasCachedAppForProject(projectKey))
      .reduce((count, projectKey) => count + Number(this.typeSystemProjects.retire(projectKey)), 0);
    const kernel = kernelDisposalBetween(
      kernelBefore,
      this.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false }),
    );
    return {
      apps: apps.length,
      typeSystemProjects,
      queryClaimRecords,
      kernel,
    };
  }

  private readProjectShape(project: ProjectBootFrame): SemanticProjectShape {
    const generationKey = projectShapeGenerationKey(project);
    let existing = this.projectShapesByGenerationKey.get(generationKey);
    if (existing == null) {
      const candidates = [...this.projectShapesByGenerationKey.values()]
        .filter((entry) => entry.projectKey === project.projectKey)
        .reverse();
      for (const candidate of candidates) {
        existing = this.tryRebindProjectShapeCacheEntry(candidate, project) ?? undefined;
        if (existing != null) {
          this.replaceProjectShapeCacheEntry(generationKey, existing);
          break;
        }
      }
    }
    if (existing != null) {
      this.observePlanningReads(existing.reads);
      return existing.shape;
    }
    const scope = project.inputGeneration.createReadScope(
      `semantic-project-shape:${this.nextAnalysisReadScopeOrdinal++}`,
    );
    const shape = project.inputGeneration.withReadScope(
      scope,
      () => readSemanticProjectShape(project),
    );
    const entry: SemanticProjectShapeCacheEntry = Object.freeze({
      projectKey: project.projectKey,
      shape,
      readScope: scope,
      reads: Object.freeze([...scope.readRegisteredInputs()]),
    });
    this.replaceProjectShapeCacheEntry(generationKey, entry);
    this.observePlanningReads(entry.reads);
    return shape;
  }

  private tryRebindProjectShapeCacheEntry(
    entry: SemanticProjectShapeCacheEntry,
    project: ProjectBootFrame,
  ): SemanticProjectShapeCacheEntry | null {
    const readScope = project.inputGeneration.createReadScope(entry.readScope.key);
    for (const read of entry.reads) {
      const reboundRead = project.inputGeneration.tryRebaseRead(read);
      if (reboundRead == null) {
        return null;
      }
      readScope.observe(reboundRead);
    }
    return Object.freeze({
      ...entry,
      readScope,
      reads: Object.freeze([...readScope.readRegisteredInputs()]),
    });
  }

  private replaceProjectShapeCacheEntry(
    generationKey: string,
    entry: SemanticProjectShapeCacheEntry,
  ): void {
    for (const [key, candidate] of this.projectShapesByGenerationKey) {
      if (candidate.projectKey === entry.projectKey) {
        this.projectShapesByGenerationKey.delete(key);
      }
    }
    this.projectShapesByGenerationKey.set(generationKey, entry);
  }

  private observePlanningReads(reads: readonly SemanticRuntimeProjectInputRead[]): void {
    for (const collector of this.activePlanningReadCollectors) {
      for (const read of reads) {
        const existing = collector.get(read.readKey);
        if (existing != null && existing.observedRevision !== read.observedRevision) {
          throw new Error(
            `Semantic app-open planning observed conflicting revisions for '${read.readKey}'.`,
          );
        }
        collector.set(read.readKey, read);
      }
    }
    for (const transaction of new Set(this.activeAnalysisTransactions)) {
      transaction.observeProjectInputReads(reads);
    }
  }

  private selectDefaultProject(validationScope?: ComputationReadValidationScope): ProjectBootFrame {
    if (this.workspace.projects.length === 0) {
      throw new Error('Cannot open semantic app: workspace did not boot any projects.');
    }
    const counts = new Map<string, number>();
    for (const bootProject of this.workspace.projects) {
      const project = this.captureProject(bootProject, validationScope);
      const shapeKind = this.readProjectShape(project).shapeKind;
      if (shapeKind === SemanticProjectShapeKind.AureliaApp) {
        return project;
      }
      counts.set(shapeKind, (counts.get(shapeKind) ?? 0) + 1);
    }
    const projectShapeSummary = [...counts.entries()]
      .sort((left, right) => left[0].localeCompare(right[0]))
      .map(([shapeKind, count]) => `${shapeKind}=${count}`)
      .join(', ');
    throw new Error(
      `Cannot open semantic app without projectKey or sourceFilePath: no aurelia-app project was found; project shapes: ${projectShapeSummary}.`,
    );
  }

  private selectProjectForSourceFile(sourceFilePath: string): ProjectBootFrame {
    const matches: { readonly project: ProjectBootFrame; readonly source: ProjectSourceIdentity }[] = [];
    for (const project of this.workspace.projects) {
      const resolution = project.sourceOwnership.resolvePath(sourceFilePath);
      if (resolution.kind === 'ambiguous') {
        throw ambiguousProjectSourcePathError(project, sourceFilePath, resolution);
      }
      if (resolution.kind === 'resolved') {
        matches.push({ project, source: resolution.source });
      }
    }
    if (matches.length === 1) {
      return matches[0]!.project;
    }
    if (matches.length > 1) {
      throw new Error(
        `Cannot open semantic app: source file '${sourceFilePath}' is admitted by multiple projects: `
        + matches.map(({ project, source }) => `${project.projectKey}:${source.workspacePath}`).join(', ')
        + '. Pass projectKey or a unique workspace-relative path.',
      );
    }
    throw new Error(`Cannot open semantic app: source file '${sourceFilePath}' was not admitted into any project.`);
  }

  /** Refuse a selected-project request that would reinterpret another project's admitted source as an external file. */
  private assertSourcePathCompatibleWithProject(
    project: ProjectBootFrame,
    sourceFilePath: string,
  ): void {
    // Boot admission is the semantic owner. Host fallbacks only establish ownership for a path absent from that index;
    // probing them for an admitted alias would make its answer depend on unrelated files that cannot change its identity.
    if (project.sourceOwnership.resolvePath(sourceFilePath).kind !== 'absent') {
      return;
    }
    const readable = readableUnownedProjectSourceIdentities(
      project,
      sourceFilePath,
      project.inputGeneration.host,
    );
    if (readable.some((source) => project.authoredSources.contains(source.hostPath))) {
      return;
    }
    const foreignOwners = this.workspace.projects.flatMap((candidate) => {
      if (candidate.projectKey === project.projectKey) {
        return [];
      }
      return projectClaimsSourcePath(candidate, sourceFilePath, readable)
        ? [`${candidate.projectKey}:${sourceFilePath}`]
        : [];
    });
    if (foreignOwners.length > 0) {
      throw new Error(
        `Source file '${sourceFilePath}' is not owned by selected project '${project.projectKey}' but is admitted by `
        + `${[...new Set(foreignOwners)].sort().join(', ')}. Split the batch or select the owning project.`,
      );
    }
  }

  private captureProject(
    project: ProjectBootFrame,
    validationScope?: ComputationReadValidationScope,
  ): ProjectBootFrame {
    return project.forInputGeneration(this.workspace.projectInputAuthority.capture(project, validationScope));
  }
}

function projectShapeGenerationKey(project: ProjectBootFrame): string {
  return `${project.projectKey}\0${project.inputGeneration.revision}`;
}

/** Static project claim used only to prevent one selected project from reinterpreting another project's source. */
function projectClaimsSourcePath(
  project: ProjectBootFrame,
  sourceFilePath: string,
  readable: readonly ProjectReadableSourceIdentity[],
): boolean {
  if (project.sourceOwnership.resolvePath(sourceFilePath).kind !== 'absent') {
    return true;
  }
  return readable.some((source) => project.authoredSources.contains(source.hostPath));
}

function normalizeExactWorkspacePaths(
  workspaceRoot: string,
  sourceFilePaths: readonly string[] | null | undefined,
): readonly string[] | null {
  if (sourceFilePaths == null) {
    return null;
  }
  return [...new Set(sourceFilePaths.map((sourceFilePath) =>
    canonicalTypeSystemPath(path.isAbsolute(sourceFilePath)
      ? path.resolve(sourceFilePath)
      : path.resolve(workspaceRoot, sourceFilePath))
  ))].sort();
}

function projectConfigurationClaimEpochKeys(
  workspaceKey: string,
  projects: readonly ProjectBootFrame[],
): readonly string[] {
  return [
    semanticRuntimeWorkspaceEpochKey(workspaceKey),
    ...projects.map((project) =>
      semanticProjectConfigurationEpochKey(project.projectKey, project.projectConfiguration.revision)
    ),
  ].sort();
}

function projectConfigurationPageEpochKey(
  workspaceKey: string,
  projects: readonly ProjectBootFrame[],
): string {
  return JSON.stringify(projectConfigurationClaimEpochKeys(workspaceKey, projects));
}

function countProjectShapes(
  projects: SemanticRuntimeSummary['projects'],
): SemanticRuntimeSummary['projectShapeCounts'] {
  type ShapeKind = SemanticRuntimeSummary['projects'][number]['shapeKind'];
  const counts = new Map<ShapeKind, number>();
  for (const project of projects) {
    counts.set(project.shapeKind, (counts.get(project.shapeKind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([shapeKind, count]) => ({ shapeKind, count }));
}

function countProjectAnalysisKinds(
  projects: SemanticRuntimeSummary['projects'],
): SemanticRuntimeSummary['projectAnalysisCounts'] {
  type AnalysisKind = SemanticRuntimeSummary['projects'][number]['analysisKind'];
  const counts = new Map<AnalysisKind, number>();
  for (const project of projects) {
    counts.set(project.analysisKind, (counts.get(project.analysisKind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([analysisKind, count]) => ({ analysisKind, count }));
}

function summaryProjectPage(
  projectPage: SemanticRuntimePageInput | undefined,
): SemanticRuntimePageInput {
  return {
    size: projectPage?.size ?? 0,
    cursor: projectPage?.cursor ?? null,
  };
}

interface SemanticRuntimeSummaryDisplayInput {
  readonly workspaceRoot: string;
  readonly projectCount: number;
  readonly returnedProjectCount: number;
  readonly hasMoreProjectRows: boolean;
  readonly projectShapeCounts: SemanticRuntimeSummary['projectShapeCounts'];
  readonly projectAnalysisCounts: SemanticRuntimeSummary['projectAnalysisCounts'];
  readonly nativeProjectConfigurationCount: number;
  readonly nativeProjectConfigurationDiagnosticCount: number;
  readonly defaultAppProjectKey: string | null;
  readonly appCandidates: SemanticRuntimeSummary['appCandidates'];
}

function semanticRuntimeAppBuilderMaterializationPolicy(
  request: SemanticRuntimeAppBuilderQueryRequest,
): SemanticQueryMaterializationPolicy {
  return request.kind === SemanticRuntimeAppBuilderQueryKind.PartMenu
    || request.kind === SemanticRuntimeAppBuilderQueryKind.OntologyCatalog
    || request.kind === SemanticRuntimeAppBuilderQueryKind.InputReadiness
    || request.kind === SemanticRuntimeAppBuilderQueryKind.InputContractDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.ArchitectureOptions
    || request.kind === SemanticRuntimeAppBuilderQueryKind.AffordanceDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.ApplicationPatternDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.CollectionConceptDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.ControlPatternDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.EffectContractDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.PolicyDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.StyleDetail
    || request.kind === SemanticRuntimeAppBuilderQueryKind.TargetCatalog
    ? 'static-catalog'
    : 'projection-only';
}

function semanticRuntimeSummaryDisplayText(input: SemanticRuntimeSummaryDisplayInput): string {
  const lines = [
    `Workspace: ${input.workspaceRoot}`,
    `Projects: ${input.projectCount}; shapes ${countRowsDisplay(input.projectShapeCounts, 'shapeKind')}; analysis ${countRowsDisplay(input.projectAnalysisCounts, 'analysisKind')}.`,
    `Native project configurations: ${input.nativeProjectConfigurationCount}; diagnostics ${input.nativeProjectConfigurationDiagnosticCount}.`,
    input.defaultAppProjectKey == null
      ? 'Default app: none discovered; inspect project admission/configuration, or select a projectKey for intentional resource-library authoring.'
      : `Default app: ${input.defaultAppProjectKey}.`,
  ];
  if (input.appCandidates.length > 0) {
    lines.push(`App candidates: ${input.appCandidates.slice(0, 5).map((candidate) =>
      `${candidate.projectKey} (${candidate.sourceFiles} source file(s), ${candidate.analysisKind})`
    ).join('; ')}${input.appCandidates.length > 5 ? `; +${input.appCandidates.length - 5} more` : ''}.`);
  }
  if (input.returnedProjectCount === 0 && input.projectCount > 0) {
    lines.push('Project rows: omitted by default; pass projectPage.size when package-level rows are needed.');
  } else {
    lines.push(`Project rows: returned ${input.returnedProjectCount}${input.hasMoreProjectRows ? ' with more rows available' : ''}.`);
  }
  lines.push('Next: open the default app with aurelia_app_overview, or pass projectKey for a selected app candidate.');
  return lines.join('\n');
}

function semanticRuntimeSummaryContinuations(
  value: SemanticRuntimeSummary,
): readonly SemanticRuntimeContinuationRow[] {
  const noAppBlockers = value.defaultAppProjectKey == null
    ? ['No default Aurelia app candidate was discovered; select an admitted projectKey for intentional resource-library authoring, or correct the shared project topology/configuration.']
    : [];
  return [
    semanticRuntimeSummaryAppContinuation(
      'Open the composed app overview for the default or selected app candidate.',
      SemanticAppQueryKind.AppOverview,
      [InquiryContinuationIntent.Orient, InquiryContinuationIntent.Inspect],
      noAppBlockers,
    ),
    semanticRuntimeSummaryAppContinuation(
      'Cluster diagnostics after the workspace/app candidate map.',
      SemanticAppQueryKind.AppDiagnosticSummary,
      [InquiryContinuationIntent.Diagnose],
      noAppBlockers,
    ),
    semanticRuntimeSummaryAppContinuation(
      'Review configured authored analysis limitations after the workspace/app candidate map.',
      SemanticAppQueryKind.AnalysisLimitations,
      [InquiryContinuationIntent.Inspect, InquiryContinuationIntent.Diagnose],
      noAppBlockers,
    ),
    semanticRuntimeSummaryAppContinuation(
      'Inspect router, viewport, route-tree, and navigation shape when routing is relevant.',
      SemanticAppQueryKind.RouterOverview,
      [InquiryContinuationIntent.Inspect],
      noAppBlockers,
    ),
  ];
}

function semanticRuntimeSummaryAppContinuation(
  rationale: string,
  targetQueryKind: SemanticAppQueryKind,
  intents: readonly InquiryContinuationIntent[],
  blockers: readonly string[],
): SemanticRuntimeContinuationRow {
  return {
    kind: InquiryContinuationKind.FollowQuery,
    rationale,
    targetQueryKind,
    targetQuery: {
      kind: targetQueryKind,
      ...(targetQueryKind === SemanticAppQueryKind.AppDiagnosticSummary
        || targetQueryKind === SemanticAppQueryKind.AnalysisLimitations
        ? { page: { size: 0 } }
        : {}),
    },
    intents,
    cost: InquiryContinuationCost.AppWorld,
    evidence: {
      sourceRequirement: InquirySourceRequirement.NotRequired,
      sourceFacts: [],
      epochDependencies: [
        InquiryContinuationEpochDependency.ProjectInput,
        InquiryContinuationEpochDependency.AppWorld,
      ],
    },
    blockers,
  };
}

function countRowsDisplay<TRow extends { readonly count: number }>(
  rows: readonly TRow[],
  key: keyof TRow,
): string {
  if (rows.length === 0) {
    return 'none';
  }
  return rows.map((row) => `${String(row[key])}=${row.count}`).join(', ');
}

function semanticRuntimeAnalysisCacheOverviewDisplayText(
  value: Omit<SemanticRuntimeAnalysisCacheOverviewResult, 'displayText'>,
): string {
  const workspaceKernel = value.workspaceKernel;
  const lines = [
    `Analysis cache: ${value.cachedAppCount} cached app epoch(s); workspace kernel ${workspaceKernel.totalRecords} record(s), ${workspaceKernel.productDetails} product detail(s), ${workspaceKernel.hotDetails} hot detail(s), ${workspaceKernel.handleCharacters} handle character(s).`,
    `Process memory: rss=${formatSemanticRuntimeBytes(value.processMemory.rssBytes)}, heapUsed=${formatSemanticRuntimeBytes(value.processMemory.heapUsedBytes)}, heapTotal=${formatSemanticRuntimeBytes(value.processMemory.heapTotalBytes)}, rssOther=${formatSemanticRuntimeBytes(value.processMemory.rssOtherBytes)}.`,
    `TypeScript dependency cache: ${value.typeSystemDependencyCache.entries} file(s), ${value.typeSystemDependencyCache.sourceTextCharacters} source-text character(s), suggestedClearPolicy=${value.typeSystemDependencyCache.suggestedClearPolicy} (${value.typeSystemDependencyCache.dominantSourceTextBucket}).`,
  ];
  if (value.runtimeQueryClaimProfiles.length > 0) {
    lines.push(`Runtime query claims: ${value.runtimeQueryClaimProfiles.map((profile) =>
      `${profile.inquiryProfile} retained=${profile.queryClaims.retainedRecords}/${profile.queryClaims.createdRecords}`
    ).join('; ')}.`);
  }
  if (value.cachedApps.length === 0) {
    lines.push('Cached apps: none; pass appRetention=retain-app on an app tool when multiple MCP calls should share one app epoch.');
  } else {
    lines.push(`Cached apps: ${value.cachedApps.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((app) =>
      `${app.projectKey} depth=${app.analysisDepth} retainedClaims=${app.queryClaims.retainedRecords} appTime=${app.profile.totalMilliseconds.toFixed(1)}ms`
    ).join(' | ')}${value.cachedApps.length > RUNTIME_DISPLAY_SAMPLE_LIMIT ? ` | +${value.cachedApps.length - RUNTIME_DISPLAY_SAMPLE_LIMIT} more` : ''}.`);
  }
  if ('recordKinds' in workspaceKernel) {
    lines.push(`Kernel top records: ${countRowsKeyDisplay(workspaceKernel.recordKinds)}.`);
    lines.push(`Kernel top products: ${countRowsKeyDisplay(workspaceKernel.productKinds)}.`);
  } else {
    lines.push('Breakdowns: omitted; pass includeKernelBreakdowns when the question is what retained records are made of.');
  }
  if (value.typeSystemDependencyCache.entries > 0) {
    lines.push('Next: clear app epochs with aurelia_clear_analysis_cache; set typeSystemDependencyCacheClearPolicy only after the dependency-cache bucket above explains the CPU-vs-memory trade-off.');
  } else {
    lines.push('Next: inspect retained sessions after appRetention=retain-app, or use dispose-app for one-off compact calls.');
  }
  return lines.join('\n');
}

function semanticRuntimeSessionAnalysisCacheOverviewDisplayText(
  value: Omit<SemanticRuntimeSessionAnalysisCacheOverviewResult, 'displayText'>,
): string {
  const workspaceKernel = value.workspaceKernel;
  const lines = [
    `Session analysis cache: ${value.cachedAppCount} cached app epoch(s); workspace kernel ${workspaceKernel.totalRecords} record(s), ${workspaceKernel.productDetails} product detail(s), ${workspaceKernel.hotDetails} hot detail(s), ${workspaceKernel.handleCharacters} handle character(s).`,
  ];
  if (value.runtimeQueryClaimProfiles.length > 0) {
    lines.push(`Runtime query claims: ${value.runtimeQueryClaimProfiles.map((profile) =>
      `${profile.inquiryProfile} retained=${profile.queryClaims.retainedRecords}/${profile.queryClaims.createdRecords}`
    ).join('; ')}.`);
  }
  if (value.cachedApps.length === 0) {
    lines.push('Cached apps: none.');
  } else {
    lines.push(`Cached apps: ${value.cachedApps.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((app) =>
      `${app.projectKey} depth=${app.analysisDepth} retainedClaims=${app.queryClaims.retainedRecords} appTime=${app.profile.totalMilliseconds.toFixed(1)}ms`
    ).join(' | ')}${value.cachedApps.length > RUNTIME_DISPLAY_SAMPLE_LIMIT ? ` | +${value.cachedApps.length - RUNTIME_DISPLAY_SAMPLE_LIMIT} more` : ''}.`);
  }
  if ('recordKinds' in workspaceKernel) {
    lines.push(`Kernel top records: ${countRowsKeyDisplay(workspaceKernel.recordKinds)}.`);
    lines.push(`Kernel top products: ${countRowsKeyDisplay(workspaceKernel.productKinds)}.`);
  } else {
    lines.push('Breakdowns: omitted; pass includeKernelBreakdowns when the question is what retained records are made of.');
  }
  return lines.join('\n');
}

function withSessionAnalysisCacheClearDisplayText(
  value: Omit<SemanticRuntimeSessionAnalysisCacheClearResult, 'displayText'>,
): SemanticRuntimeSessionAnalysisCacheClearResult {
  return {
    ...value,
    displayText: semanticRuntimeSessionAnalysisCacheClearDisplayText(value),
  };
}

function semanticRuntimeSessionAnalysisCacheClearDisplayText(
  value: Omit<SemanticRuntimeSessionAnalysisCacheClearResult, 'displayText'>,
): string {
  return [
    `Session analysis cache clear: disposed ${value.disposedCachedApps} cached app epoch(s), ${value.disposedTypeSystemProjects} TypeScript project generation(s), ${value.disposedStaticProjectEvaluations} static project evaluation(s), ${value.disposedQueryClaimRecords} query-claim record(s), and ${value.disposedKernelRecords} analysis-owned kernel record(s).`,
    `Kernel disposal: ${value.disposedProductDetails} product detail(s), ${value.disposedHotDetails} hot detail(s), ${value.disposedKernelHandleCharacters} handle character(s); remaining app epochs=${value.remainingCachedApps}, TypeScript projects=${value.remainingTypeSystemProjects}, static evaluations=${value.remainingStaticProjectEvaluations}, workspace kernel records=${value.workspaceKernel.totalRecords}.`,
  ].join('\n');
}

function withAnalysisCacheClearDisplayText(
  value: Omit<SemanticRuntimeAnalysisCacheClearResult, 'displayText'>,
): SemanticRuntimeAnalysisCacheClearResult {
  return {
    ...value,
    displayText: semanticRuntimeAnalysisCacheClearDisplayText(value),
  };
}

function semanticRuntimeAnalysisCacheClearDisplayText(
  value: Omit<SemanticRuntimeAnalysisCacheClearResult, 'displayText'>,
): string {
  const lines = [
    `Analysis cache clear: disposed ${value.disposedCachedApps} cached app epoch(s), ${value.disposedTypeSystemProjects} TypeScript project generation(s), ${value.disposedStaticProjectEvaluations} static project evaluation(s), ${value.disposedQueryClaimRecords} query-claim record(s), and ${value.disposedKernelRecords} analysis-owned kernel record(s); workspace kernel retains ${value.workspaceKernel.totalRecords} boot/source-discovery record(s); dependencyPolicy=${value.typeSystemDependencyCacheClearPolicy}.`,
    `Kernel disposal: ${value.disposedProductDetails} product detail(s), ${value.disposedHotDetails} hot detail(s), ${value.disposedKernelHandleCharacters} handle character(s); remaining app epochs=${value.remainingCachedApps}, TypeScript projects=${value.remainingTypeSystemProjects}, static evaluations=${value.remainingStaticProjectEvaluations}, workspace kernel records=${value.workspaceKernel.totalRecords}.`,
    `TypeScript dependency cache cleared: ${value.clearedTypeSystemDependencySourceFiles} file(s), ${value.clearedTypeSystemDependencySourceTextCharacters} source-text character(s), nodeModules=${value.clearedTypeSystemDependencyNodeModuleSourceFiles}, defaultLibraries=${value.clearedTypeSystemDependencyDefaultLibrarySourceFiles}, externalDeclarations=${value.clearedTypeSystemDependencyExternalDeclarationSourceFiles}.`,
  ];
  if (value.remainingCachedApps > 0) {
    lines.push('Next: run analysis-cache overview with kernel breakdowns if retained epochs remain unexpectedly.');
  } else {
    lines.push('Next: reopen app tools as needed; use appRetention=retain-app when follow-ups need the same app generation.');
  }
  return lines.join('\n');
}

function countRowsKeyDisplay(rows: readonly { readonly key: string; readonly count: number }[]): string {
  return rows.length === 0 ? 'none' : rows.map((row) => `${row.key}=${row.count}`).join(', ');
}

interface AppQueryBatchDisplayInput {
  readonly projectKey: string | null;
  readonly analysisDepth: SemanticRuntimeAppQueryBatchResult['analysisDepth'];
  readonly applicationEntrypointPolicy: SemanticRuntimeAppQueryBatchResult['applicationEntrypointPolicy'];
  readonly templateAnalysisBreadth: SemanticRuntimeAppQueryBatchResult['templateAnalysisBreadth'];
  readonly rows: SemanticRuntimeAppQueryBatchResult['rows'];
  readonly appWorldOpened: boolean;
  readonly includeAuthoringTemplates: boolean;
  readonly authoringTemplateSourceFileCount: number;
  readonly includeAppProfile: boolean;
  readonly includeAppQueryClaimProfiles: boolean;
}

function appQueryBatchDisplayText(input: AppQueryBatchDisplayInput): string {
  const lines = [
    input.projectKey == null
      ? `Batch: ${input.rows.length} runtime-static query claim(s); no app epoch opened.`
      : `Batch: ${input.rows.length} query claim(s) for ${input.projectKey}; analysisDepth=${input.analysisDepth}; `
        + `applicationEntrypoints=${input.applicationEntrypointPolicy ?? 'none'}; `
        + `templateAnalysis=${input.templateAnalysisBreadth ?? 'none'}; appWorld=${input.appWorldOpened ? 'opened' : 'not opened'}.`,
  ];
  if (input.includeAuthoringTemplates) {
    lines.push(`Authoring templates: included ${input.authoringTemplateSourceFileCount} selected source file(s).`);
  }
  const exceptions = input.rows.filter(({ answer }) => answer.result !== SemanticRuntimeAnswerResult.Answered
    || answer.coverage !== SemanticRuntimeAnswerCoverage.Complete
    || (answer.selection !== SemanticRuntimeAnswerSelection.Exact
      && answer.selection !== SemanticRuntimeAnswerSelection.NotApplicable));
  if (exceptions.length > 0) {
    const samples = exceptions.slice(0, APP_QUERY_BATCH_DISPLAY_ROW_LIMIT).map(({ index, queryKind, answer }) =>
      `#${index + 1} ${queryKind} result=${answer.result}, selection=${answer.selection}, coverage=${answer.coverage}`
    );
    lines.push(`Child exceptions (${exceptions.length}): ${samples.join('; ')}.`);
  }
  for (const row of input.rows.slice(0, APP_QUERY_BATCH_DISPLAY_ROW_LIMIT)) {
    lines.push(`${row.index + 1}. ${row.queryKind} [${row.materializationPolicy}]: ${row.answer.summary}`);
    const childDisplay = firstSemanticDisplayTextLine(row.answer);
    if (childDisplay != null) {
      lines.push(`   ${childDisplay}`);
    }
  }
  if (input.rows.length > APP_QUERY_BATCH_DISPLAY_ROW_LIMIT) {
    lines.push(`... ${input.rows.length - APP_QUERY_BATCH_DISPLAY_ROW_LIMIT} more query claim(s) omitted from text.`);
  }
  if (input.includeAppProfile || input.includeAppQueryClaimProfiles) {
    lines.push('Profiling fields were included by explicit request; keep them off for ordinary MCP app-building orientation.');
  } else {
    lines.push('Profiles: omitted; use includeAppProfile/includeAppQueryClaimProfiles only for telemetry work.');
  }
  return lines.join('\n');
}

const APP_QUERY_BATCH_DISPLAY_ROW_LIMIT = 8;

function firstSemanticDisplayTextLine(answer: SemanticRuntimeAnswer<unknown>): string | null {
  const value = answer.value;
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const displayText = (value as { readonly displayText?: unknown }).displayText;
  if (typeof displayText !== 'string') {
    return null;
  }
  const line = displayText.split(/\r?\n/u).map((part) => part.trim()).find((part) => part.length > 0) ?? null;
  return line == null ? null : trimDisplayLine(line);
}

function trimDisplayLine(line: string): string {
  return line.length <= 180
    ? line
    : `${line.slice(0, 177)}...`;
}

function openSeamsDisplayText(
  rows: readonly SemanticOpenSeamRow[],
  allRows: readonly SemanticOpenSeamRow[],
  filter: SemanticOpenSeamQueryFilter = {},
): string {
  const totalRows = allRows.length;
  const filterText = semanticOpenSeamFilterDisplayText(filter);
  const lines = [`Open seams: returned ${rows.length} of ${totalRows} row(s)${filterText}.`];
  if (totalRows === 0) {
    lines.push('Pressure: no open semantic seams in this app emission.');
  } else {
    lines.push(`Seam kinds: ${runtimeCountMapDisplay(runtimeCountValues(allRows, (row) => row.seamKindKey))}.`);
    lines.push(`Boundary kinds: ${runtimeCountMapDisplay(runtimeCountValuesFromMany(allRows, (row) => row.boundaryKinds))}.`);
    lines.push(`Pressure kinds: ${runtimeCountMapDisplay(runtimeCountValues(allRows, (row) => row.pressureKind))}.`);
    lines.push(`Product impact: ${allRows.reduce((sum, row) => sum + row.affectedMaterializationCount, 0)} materialization reference(s), ${allRows.reduce((sum, row) => sum + row.affectedProductCount, 0)} product reference(s).`);
    lines.push(`Source roles: ${runtimeCountMapDisplay(runtimeCountValues(allRows, (row) => row.sourceRole ?? 'unknown'))}.`);
    lines.push(`Reason kinds: ${runtimeListDisplay(runtimeUniqueValuesFromMany(allRows, (row) => row.reasonKinds, RUNTIME_DISPLAY_LIST_LIMIT))}.`);
    lines.push(rows.length === 0
      ? 'Samples: no rows returned on this page.'
      : `Samples: ${semanticOpenSeamRowSampleDisplays(rows).join(' | ')}.`);
    lines.push('Next: add sourceFile, sourceRole, openSeamKindKey, openSeamReasonKind, or detail=handles when an exact runtime boundary needs follow-up.');
  }
  return lines.join('\n');
}

function semanticOpenSeamRowSampleDisplays(
  rows: readonly SemanticOpenSeamRow[],
): readonly string[] {
  const samples: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const display = `${row.seamKindKey} (${runtimeListDisplay(row.boundaryKinds)}; ${row.pressureKind}; materializations=${row.affectedMaterializationCount}, products=${row.affectedProductCount}) at ${semanticOpenSeamRowSourceDisplay(row)}: ${trimDisplayLine(row.summary)}`;
    const key = `${row.seamKindKey}\0${semanticOpenSeamRowSourceDisplay(row)}\0${row.summary}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    samples.push(display);
    if (samples.length >= RUNTIME_DISPLAY_SAMPLE_LIMIT) {
      break;
    }
  }
  return samples;
}

function openSeamSummaryDisplayText(
  rows: readonly SemanticOpenSeamSummaryRow[],
  allRows: readonly SemanticOpenSeamSummaryRow[],
  totalOpenSeamRows: number,
  totalOpenSeamSites: number,
  filter: SemanticOpenSeamQueryFilter = {},
): string {
  const filterText = semanticOpenSeamFilterDisplayText(filter);
  const lines = [`Open seam clusters: returned ${rows.length} cluster(s) covering ${totalOpenSeamRows} raw open seam row(s) across ${totalOpenSeamSites} unique authored site(s)${filterText}.`];
  if (totalOpenSeamRows === 0) {
    lines.push('Pressure: no open semantic seams in this app emission.');
  } else {
    lines.push(`Boundary kinds: ${runtimeCountMapDisplay(runtimeCountKeyRows(allRows.flatMap((row) => row.boundaryCounts)))}.`);
    lines.push(`Pressure kinds: ${runtimeCountMapDisplay(runtimeCountKeyRows(allRows.flatMap((row) => row.pressureCounts)))}.`);
    lines.push(`Source roles: ${runtimeCountMapDisplay(runtimeCountSemanticRoleRows(allRows.flatMap((row) => row.sourceRoles)))}.`);
    lines.push(rows.length === 0
      ? 'Clusters: no rows returned on this page.'
      : `Clusters: ${rows.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((row) =>
        `${row.seamKindKey} raw=${row.count} sites=${row.uniqueSiteCount} materializations=${row.affectedMaterializationCount} products=${row.affectedProductCount} (${runtimeListDisplay(row.boundaryKinds)}; ${runtimeListDisplay(row.pressureKinds)}; ${runtimeListDisplay(row.reasonKinds)}) at ${runtimeListDisplay(row.sampleSourceSites.map(semanticOpenSeamSummarySampleSourceDisplay))}: ${trimDisplayLine(row.sampleSummary)}`
      ).join(' | ')}.`);
    lines.push(`Source-file coverage: ${allRows.reduce((sum, row) => sum + row.sourceFileCount, 0)} cluster source-file reference(s).`);
    lines.push('Next: page raw open-seams with the selected sourceFile/sourceRole/openSeamKindKey/openSeamReasonKind filter to inspect exact occurrences.');
  }
  return lines.join('\n');
}

function openSeamSitesDisplayText(
  rows: readonly SemanticOpenSeamSiteRow[],
  allRows: readonly SemanticOpenSeamSiteRow[],
  totalOpenSeamRows: number,
  totalOpenSeamSites: number,
  filter: SemanticOpenSeamQueryFilter = {},
): string {
  const filterText = semanticOpenSeamFilterDisplayText(filter);
  const lines = [`Open seam sites: returned ${rows.length} of ${totalOpenSeamSites} unique authored site(s) covering ${totalOpenSeamRows} raw open seam row(s)${filterText}.`];
  if (totalOpenSeamRows === 0) {
    lines.push('Pressure: no open semantic seams in this app emission.');
  } else {
    lines.push(`Seam kinds: ${runtimeCountMapDisplay(runtimeCountValuesFromMany(allRows, (row) => row.seamKindKeys))}.`);
    lines.push(`Boundary kinds: ${runtimeCountMapDisplay(runtimeCountKeyRows(allRows.flatMap((row) => row.boundaryCounts)))}.`);
    lines.push(`Pressure kinds: ${runtimeCountMapDisplay(runtimeCountKeyRows(allRows.flatMap((row) => row.pressureCounts)))}.`);
    lines.push(`Source roles: ${runtimeCountMapDisplay(runtimeCountValues(allRows, (row) => row.sourceRole ?? 'unknown'))}.`);
    lines.push(`Application roles: ${runtimeCountMapDisplay(runtimeCountValuesFromMany(allRows, (row) => row.applicationFileRoles))}.`);
    lines.push(`Static evaluation origins: ${runtimeCountMapDisplay(runtimeCountValuesFromMany(allRows, openSeamStaticEvaluationOriginKinds))}.`);
    lines.push(`Reason kinds: ${runtimeCountMapDisplay(runtimeCountKeyRows(allRows.flatMap((row) => row.reasonCounts)))}.`);
    lines.push(rows.length === 0
      ? 'Sites: no rows returned on this page.'
      : `Sites: ${rows.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((row) =>
        `${runtimeListDisplay(row.seamKindKeys)} raw=${row.rawRowCount} variants=${row.variantCount} materializations=${row.affectedMaterializationCount} products=${row.affectedProductCount} (${runtimeListDisplay(row.boundaryKinds)}; ${runtimeListDisplay(row.pressureKinds)}; ${runtimeListDisplay(row.reasonKinds)}; sourceRole=${row.sourceRole ?? 'unknown'}; appRoles=${runtimeListDisplay(row.applicationFileRoles)}; evalOrigins=${runtimeListDisplay(openSeamStaticEvaluationOriginKinds(row))}) at ${semanticOpenSeamSiteSourceDisplay(row)}: ${trimDisplayLine(row.sampleSummary)}`
      ).join(' | ')}.`);
    lines.push('Next: page raw open-seams with the selected sourceFile/sourceRole/openSeamKindKey/openSeamReasonKind when one site needs derivation-level inspection.');
  }
  return lines.join('\n');
}

function openSeamStaticEvaluationOriginKinds(
  row: SemanticOpenSeamSiteRow,
): readonly string[] {
  return [...new Set(row.staticEvaluationOrigins.map((origin) => origin.kind))].sort();
}

function analysisLimitationsDisplayText(
  result: Omit<SemanticAnalysisLimitationsResult, 'displayText' | 'rows'>,
  rows: SemanticAnalysisLimitationsResult['rows'],
  totalActiveRows: number,
): string {
  const lines = [
    `Analysis limitations: returned ${rows.length} of ${totalActiveRows} configured finding(s); ${result.candidateCount} unique authored candidate(s), ${result.suppressedCandidateCount} suppressed by effective policy.`,
    `Policy: ${result.effectivePolicies.map((policy) =>
      `${policy.ruleId}=${policy.disposition} (${policy.authority})`
    ).join(', ') || 'no admitted rules'}.`,
  ];
  if (rows.length === 0) {
    lines.push(totalActiveRows === 0
      ? 'Findings: none under the current project policy.'
      : 'Findings: no rows returned on this page.');
  } else {
    lines.push(`Findings: ${rows.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((row) => {
      const productKinds = uniqueRuntimeStrings(row.evidence.products.map((product) => product.productKindKey));
      return `${row.ruleId} (${row.effectivePolicy.disposition}; coverage=${row.currentCoverage}; affects=${runtimeListDisplay(productKinds)}) at ${semanticSourceReferenceRangeDisplay(row.source, row.sourceRange)}: ${trimDisplayLine(row.reason.summary)}`;
    }).join(' | ')}.`);
    lines.push('Next: use each finding evidence site/key for explicit open-seam audit when derivation-level detail is needed.');
  }
  return lines.join('\n');
}

function uniqueRuntimeStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort();
}

interface SemanticOpenSeamQueryFilter {
  readonly sourceFile?: SemanticRuntimeSourceFileInput | null;
  readonly openSeamKindKey?: string | null;
  readonly openSeamReasonKind?: string | null;
  readonly sourceRole?: string | null;
  readonly openSeamClusterKey?: string | null;
  readonly openSeamSiteKey?: string | null;
}

function semanticOpenSeamRowMatchesFilter(
  row: OpenSeamProjectionFact,
  filter: SemanticOpenSeamQueryFilter,
): boolean {
  return (filter.openSeamKindKey == null || row.seamKindKey === filter.openSeamKindKey)
    && (filter.openSeamReasonKind == null || row.reasonKinds.some((reason) => reason === filter.openSeamReasonKind))
    && (filter.sourceRole == null || row.sourceRole === filter.sourceRole)
    && (filter.openSeamClusterKey == null || openSeamClusterKey(row) === filter.openSeamClusterKey)
    && (filter.openSeamSiteKey == null || row.siteKey === filter.openSeamSiteKey)
    && (filter.sourceFile?.filePath == null || semanticOpenSeamRowMatchesSourceFile(row, filter.sourceFile.filePath));
}

function semanticOpenSeamRowMatchesSourceFile(
  row: OpenSeamProjectionFact,
  filePath: string,
): boolean {
  return semanticSourceReferenceMatchesFilePath(row.source, filePath);
}

function sourceRoleForAppSourceReference(
  project: ProjectBootFrame,
  source: SemanticSourceReference | null,
): SemanticOpenSeamRow['sourceRole'] {
  if (source == null) {
    return null;
  }
  if (source.sourceWorkspaceKey != null && source.sourceWorkspaceKey !== project.projectKey) {
    return externalizeSourceFileRole(source.sourceFileRole ?? SourceFileRole.Unknown);
  }
  if (
    source.sourceFileRole === SourceFileRole.ExternalSource
    || source.sourceFileRole === SourceFileRole.Generated
  ) {
    return source.sourceFileRole;
  }
  const hostPath = semanticSourceReferenceHostPath(project.workspaceRootDir, source);
  if (hostPath != null) {
    const admission = project.sourceOwnership.admissionForHostPath(hostPath);
    if (admission != null) return admission.role;
  }
  if (source.sourceFileRole != null) {
    return source.sourceFileRole;
  }
  return sourceRoleForAppSourceReference(project, source.anchor ?? null);
}

function staticEvaluationSourceLookupPaths(
  project: ProjectBootFrame,
  source: StaticProjectEvaluationResult['sources'][number],
): readonly string[] {
  const resolution = source.sourceFile?.fileName == null
    ? project.sourceOwnership.resolveProjectPath(source.admission.path)
    : project.sourceOwnership.resolvePath(source.sourceFile.fileName);
  if (resolution.kind === 'resolved') {
    return [resolution.source.workspacePath];
  }
  const hostPath = source.sourceFile?.fileName == null
    ? path.resolve(project.rootDir, source.admission.path)
    : path.isAbsolute(source.sourceFile.fileName)
      ? path.resolve(source.sourceFile.fileName)
      : path.resolve(project.rootDir, source.sourceFile.fileName);
  return [workspaceSourcePathForHostPath(project.workspaceRootDir, hostPath)];
}

function runtimeCountSemanticRoleRows(
  rows: readonly { readonly role: string; readonly count: number }[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.role, (counts.get(row.role) ?? 0) + row.count);
  }
  return counts;
}

function runtimeCountKeyRows(
  rows: readonly { readonly key: string; readonly count: number }[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.key, (counts.get(row.key) ?? 0) + row.count);
  }
  return counts;
}

function semanticOpenSeamFilterDisplayText(
  filter: SemanticOpenSeamQueryFilter,
): string {
  const parts = [
    filter.openSeamKindKey == null ? null : `kind=${filter.openSeamKindKey}`,
    filter.openSeamReasonKind == null ? null : `reason=${filter.openSeamReasonKind}`,
    filter.sourceRole == null ? null : `sourceRole=${filter.sourceRole}`,
    filter.openSeamClusterKey == null ? null : `cluster=${filter.openSeamClusterKey}`,
    filter.openSeamSiteKey == null ? null : `site=${filter.openSeamSiteKey}`,
    filter.sourceFile?.filePath == null ? null : `sourceFile=${filter.sourceFile.filePath}`,
  ].filter((part): part is string => part != null);
  return parts.length === 0 ? '' : ` for ${parts.join(', ')}`;
}

function semanticSourceReferenceDisplay(
  source: SemanticSourceReference | null,
): string {
  if (source == null) {
    return '(no source)';
  }
  const anchor = source.path == null && source.anchor != null
    ? semanticSourceReferenceDisplay(source.anchor)
    : null;
  const label = source.path == null
    ? source.label
    : source.start == null
      ? source.path
      : `${source.path}@${source.start}`;
  return anchor == null ? label : `${label} -> ${anchor}`;
}

function semanticOpenSeamSiteSourceDisplay(
  row: SemanticOpenSeamSiteRow,
): string {
  return semanticSourceReferenceRangeDisplay(row.source, row.sourceRange);
}

function semanticOpenSeamSummarySampleSourceDisplay(
  row: SemanticOpenSeamSummaryRow['sampleSourceSites'][number],
): string {
  return semanticSourceReferenceRangeDisplay(row.source, row.sourceRange);
}

function semanticOpenSeamRowSourceDisplay(
  row: SemanticOpenSeamRow,
): string {
  return semanticSourceReferenceRangeDisplay(row.source, row.sourceRange);
}

function semanticSourceReferenceRangeDisplay(
  source: SemanticSourceReference | null,
  sourceRange: SemanticSourceRange | null,
): string {
  const exact = semanticExactSourceReference(source);
  if (exact?.path != null && sourceRange != null) {
    return `${exact.path}:${sourceRange.start.line + 1}:${sourceRange.start.character + 1}`;
  }
  const base = semanticSourceReferenceDisplay(source);
  return sourceRange == null
    ? base
    : `${base}:${sourceRange.start.line + 1}:${sourceRange.start.character + 1}`;
}

function appDiagnosticsDisplayText(
  rows: readonly SemanticAppDiagnosticRow[],
  allRows: readonly SemanticAppDiagnosticRow[],
  typeScript: SemanticAppDiagnosticsResult['typeScript'],
  notice: string | null,
): string {
  const lines = [
    `Diagnostics: returned ${rows.length} of ${allRows.length} row(s).`,
    ...appDiagnosticTotalsText(allRows, typeScript, notice),
  ];
  if (rows.length > 0) {
    const frameworkCodes = runtimeUniqueValues(rows, (row) => row.frameworkErrorCode, RUNTIME_DISPLAY_LIST_LIMIT);
    if (frameworkCodes.length > 0) {
      lines.push(`Framework codes on this page: ${frameworkCodes.join(', ')}.`);
    }
    lines.push(`Samples: ${rows.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((row) =>
      `${row.diagnosticDomain}/${row.diagnosticKind}: ${trimDisplayLine(row.summary)}`
    ).join(' | ')}.`);
    lines.push('Next: use diagnostic-overview for clusters or page the related query kind for exact product-family rows.');
  }
  return lines.join('\n');
}

// Count the selected diagnostics, not the returned clusters: a cluster can
// represent several rows and a size-zero page deliberately contains none.
function appDiagnosticTotalsText(
  rows: readonly SemanticAppDiagnosticRow[],
  typeScript: SemanticAppDiagnosticsResult['typeScript'],
  notice: string | null,
): string[] {
  const scope = typeScript == null
    ? 'Scope: available products only; excludes TypeScript diagnostics and query-time type projections.'
    : semanticTypeScriptEnvironmentDisplayText(typeScript);
  return rows.length === 0
    ? [scope, notice ?? 'Pressure: no app diagnostics in this projection.']
    : [
        scope,
        ...(notice == null ? [] : [notice]),
        `Severity (all diagnostic rows): ${runtimeCountMapDisplay(runtimeCountValues(rows, (row) => row.severity))}.`,
        `Domains (all diagnostic rows): ${runtimeCountMapDisplay(runtimeCountValues(rows, (row) => row.diagnosticDomain))}.`,
      ];
}

function includeTypeScriptDiagnostics(query: Pick<SemanticAppQuery, 'diagnosticProjection'>): boolean {
  return query.diagnosticProjection !== 'available-products';
}

function appDiagnosticSummaryDisplayText(
  rows: readonly SemanticAppDiagnosticSummaryRow[],
  diagnostics: readonly SemanticAppDiagnosticRow[],
  typeScript: SemanticAppDiagnosticSummaryResult['typeScript'],
  notice: string | null,
): string {
  const covered = rows.reduce((count, row) => count + row.count, 0);
  const lines = [
    `Diagnostic clusters: ${rows.length} on this page, covering ${covered} of ${diagnostics.length} diagnostic row(s).`,
    ...appDiagnosticTotalsText(diagnostics, typeScript, notice),
  ];
  if (rows.length > 0) {
    lines.push(`Clusters: ${rows.slice(0, RUNTIME_DISPLAY_SAMPLE_LIMIT).map((row) =>
      `${row.diagnosticDomain}/${row.diagnosticKind} ${row.severity} x${row.count} -> ${row.relatedQueryKind}`
    ).join(' | ')}.`);
    lines.push('Next: page the related query kind or app diagnostics after selecting the highest-value cluster.');
  }
  return lines.join('\n');
}

const RUNTIME_DISPLAY_LIST_LIMIT = 6;
const RUNTIME_DISPLAY_SAMPLE_LIMIT = 4;

function runtimeCountValues<TRow>(
  rows: readonly TRow[],
  read: (row: TRow) => string | null,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = read(row);
    if (value != null) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
}

function runtimeCountValuesFromMany<TRow>(
  rows: readonly TRow[],
  read: (row: TRow) => readonly string[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const value of read(row)) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
}

function runtimeUniqueValues<TRow>(
  rows: readonly TRow[],
  read: (row: TRow) => string | null,
  limit: number,
): readonly string[] {
  return [...new Set(rows.map(read).filter((value): value is string => value != null))]
    .sort((left, right) => left.localeCompare(right))
    .slice(0, limit);
}

function runtimeUniqueValuesFromMany<TRow>(
  rows: readonly TRow[],
  read: (row: TRow) => readonly string[],
  limit: number,
): readonly string[] {
  return [...new Set(rows.flatMap(read))]
    .sort((left, right) => left.localeCompare(right))
    .slice(0, limit);
}

function runtimeCountMapDisplay(counts: ReadonlyMap<string, number>): string {
  if (counts.size === 0) {
    return 'none';
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, count]) => `${key}=${count}`)
    .join(', ');
}

function runtimeListDisplay(values: readonly unknown[]): string {
  return values.length === 0 ? 'none' : values.map(String).join(', ');
}

function withAppWorldFreeEvaluationProfile<TValue>(
  result: SemanticRuntimeAnswer<TValue>,
  appWorldFreeProfile: SemanticRuntimeAppWorldFreeProfileSummary | null,
): SemanticRuntimeAnswer<TValue> {
  if (appWorldFreeProfile == null) {
    return result;
  }
  const profile: SemanticRuntimeAnswerProfile = {
    ...(result.profile ?? {}),
    appWorldFreeProfile,
  };
  return {
    ...result,
    profile,
  };
}

function withRoutedAnswerProfile<TValue>(
  result: SemanticRuntimeAnswer<TValue>,
  startedAtMilliseconds: number,
  preflightCompletedAtMilliseconds: number,
): SemanticRuntimeAnswer<TValue> {
  const answerTransactionCompletedAtMilliseconds = performance.now();
  const preflightMilliseconds = roundMilliseconds(
    Math.max(0, preflightCompletedAtMilliseconds - startedAtMilliseconds),
  );
  const answerTransactionMilliseconds = roundMilliseconds(
    Math.max(0, answerTransactionCompletedAtMilliseconds - preflightCompletedAtMilliseconds),
  );
  const totalMilliseconds = roundMilliseconds(
    Math.max(0, answerTransactionCompletedAtMilliseconds - startedAtMilliseconds),
  );
  const routedAnswer: SemanticRuntimeRoutedAnswerProfile = {
    checkpoints: Object.freeze([
      Object.freeze({ name: 'entry' as const, elapsedMilliseconds: 0 }),
      Object.freeze({
        name: 'preflight-complete' as const,
        elapsedMilliseconds: preflightMilliseconds,
      }),
      Object.freeze({
        name: 'answer-transaction-complete' as const,
        elapsedMilliseconds: totalMilliseconds,
      }),
    ]),
    preflightMilliseconds,
    answerTransactionMilliseconds,
    totalMilliseconds,
    longestUninterruptedMilliseconds: Math.max(
      preflightMilliseconds,
      answerTransactionMilliseconds,
    ),
  };
  const profile: SemanticRuntimeAnswerProfile = {
    ...(result.profile ?? {}),
    routedAnswer: Object.freeze(routedAnswer),
  };
  return {
    ...result,
    profile,
  };
}

function appWorldFreeEvaluationProfileSummary(
  access: StaticProjectEvaluationAccess<null> | null,
  evaluation: StaticProjectEvaluationResult | null,
  telemetry: OpenSemanticAppOptions['telemetry'],
): SemanticRuntimeAppWorldFreeProfileSummary | null {
  return access == null || evaluation == null || telemetry == null
    ? null
    : semanticRuntimeAppWorldFreeProfileSummary(access, evaluation, normalizeCacheOverviewRowLimit(null));
}

function semanticRuntimeAppWorldFreeProfileSummary(
  access: StaticProjectEvaluationAccess<null>,
  evaluation: StaticProjectEvaluationResult,
  rowLimit: number,
): SemanticRuntimeAppWorldFreeProfileSummary {
  return {
    acquisitionKind: access.kind,
    acquisitionMilliseconds: roundMilliseconds(access.milliseconds),
    totalMilliseconds: roundMilliseconds(evaluation.profile.totalMilliseconds),
    staticEvaluationPhases: semanticRuntimeAggregatedPhaseTimingSummaries(evaluation.profile.phases, rowLimit),
    staticEvaluationHost: evaluation.profile.sourceHost,
    staticEvaluationSources: evaluation.profile.sourceFiles,
  };
}

type SemanticAppKernelAnswerFrameState = 'staged' | 'published' | 'settled' | 'rolled-back';

/** Provisional exact kernel ownership enlisted beside query claims in the same answer transaction. */
class SemanticAppKernelAnswerFrame implements QueryClaimProvisionalAnswerHandle {
  readonly commitGroup = this;
  readonly owner = {};
  private state: SemanticAppKernelAnswerFrameState = 'staged';

  constructor(
    private readonly store: KernelStore,
    private readonly appOwner: object,
  ) {}

  publish(): void {
    if (this.state === 'staged') {
      this.state = 'published';
    }
  }

  rollback(deferDisposal?: QueryClaimAnswerDisposalCollector): void {
    if (this.state === 'rolled-back' || this.state === 'settled') {
      return;
    }
    this.state = 'rolled-back';
    const dispose = (): void => {
      this.store.disposeAnswerLocalOwner(this.owner);
    };
    if (deferDisposal == null) {
      dispose();
    } else {
      deferDisposal(dispose);
    }
  }

  settleCommit(): void {
    if (this.state !== 'published') {
      return;
    }
    this.store.transferAnswerLocalOwner(this.owner, this.appOwner);
    this.state = 'settled';
  }
}

/** Open app facade. It owns one project-level semantic app-world emission and compact query entrypoints. */
export class SemanticApp {
  private readonly answerLocalKernelOwner = {};
  private readonly routeQueries: SemanticAppRouteQueries;
  private readonly defaultQueryClaims: QueryClaimGraph;
  private readonly queryClaimsByProfile = new Map<SemanticRuntimeInquiryProfile, QueryClaimGraph>();
  private readonly activeInquiryProfileStack: SemanticRuntimeInquiryProfile[] = [];
  private readonly activePagePolicyStack: (SemanticRuntimePagePolicy | null)[] = [];
  private readonly activeAnswerTransactionStack: SemanticAnswerTransaction[] = [];
  private nextSourcePathReadScopeOrdinal = 1;
  private applicationFileRolesByPathCache: ReadonlyMap<string, readonly ApplicationFileRole[]> | null = null;
  private staticEvaluationOriginsByPathCache: ReadonlyMap<string, SemanticOpenSeamSiteRow['staticEvaluationOrigins']> | null = null;
  private readonly currentTemplateQueries: SemanticAppTemplateQueries;
  private readonly committedEmission: AureliaAppWorldProjectEmission;

  constructor(
    readonly runtime: SemanticRuntime,
    readonly project: ProjectBootFrame,
    private readonly appGeneration: AureliaAppWorldProjectGeneration,
    appEmission: AureliaAppWorldProjectEmission,
    private readonly cacheRequest: SemanticAppCacheRequest,
  ) {
    this.committedEmission = appEmission;
    this.defaultQueryClaims = this.queryClaimsForProfile(appEmission.profile.inquiryProfile);
    this.routeQueries = new SemanticAppRouteQueries(appEmission, runtime.workspace.store);
    this.currentTemplateQueries = new SemanticAppTemplateQueries(
      appEmission,
      () => this.requireTemplateQueryGenerationCurrent(),
      runtime.workspace.store,
      runtime.workspace.rootDir,
      project.rootDir,
    );
  }

  get kernelMarker(): KernelStoreLifetimeMarker {
    return this.cacheRequest.kernelMarker;
  }

  /** Exact committed app computation used to seal detached answer provenance before app-epoch disposal. */
  get analysisGenerationReference(): ComputationGenerationReference {
    return this.appGeneration.computationAuthority;
  }

  /** Complete app fan-in guarded by the exact app-analysis generation that produced it. */
  get emission(): AureliaAppWorldProjectEmission {
    return this.activeAnswerTransactionStack.length === 0
      ? this.appGeneration.emission
      : this.appGeneration.readCommittedEmission();
  }

  /** Default retained-answer graph guarded by the app generation whose answers it contains. */
  get queryClaims(): QueryClaimGraph {
    this.appGeneration.emission;
    return this.defaultQueryClaims;
  }

  /** Internal template projection surface; public callers enter through `ask()` so query lifetime policy applies. */
  private get templateQueries(): SemanticAppTemplateQueries {
    return this.currentTemplateQueries;
  }

  /**
   * Query bodies may inspect the immutable committed app snapshot optimistically. The enclosing answer transaction
   * seals and validates its exact generation proof before any answer or claim becomes externally visible.
   */
  private requireTemplateQueryGenerationCurrent(): void {
    if (this.activeAnswerTransactionStack.length > 0) {
      this.appGeneration.readCommittedEmission();
      return;
    }
    this.appGeneration.requireCurrent();
  }

  isCurrent(validationScope?: ComputationReadValidationScope): boolean {
    return this.project.inputGeneration.isCurrent()
      && this.appGeneration.isCurrent(validationScope);
  }

  /** Require the complete committed app generation rather than only sampling its currentness. */
  requireCurrent(): void {
    this.appGeneration.requireCurrent();
  }

  /** Exact front-door ownership used by run-local compiler capabilities. */
  ownsTemplateCompilerFrontDoor(frontDoor: AureliaAppWorldProjectEmission['templates']['frontDoor']): boolean {
    return this.isCurrent() && this.committedEmission.templates.frontDoor === frontDoor;
  }

  retireGeneration(): boolean {
    return this.runtime.appAnalysisComputations.retire(this.appGeneration);
  }

  /** @internal Cheap cache-shape rejection followed by one exact currentness proof for a compatible variant. */
  isCurrentForCacheRequest(
    plan: SemanticAppOpenPlan,
    validationScope?: ComputationReadValidationScope,
  ): boolean {
    const { includeAuthoringTemplates, authoringTemplateSourceFiles, authoringTemplateLimit } = plan;
    if (plan.exactAuthoringScope && (this.cacheRequest.includeAuthoringTemplates !== includeAuthoringTemplates
      || this.cacheRequest.authoringTemplateLimit !== authoringTemplateLimit
      || this.cacheRequest.authoringTemplateSourceFileCount !== authoringTemplateSourceFiles.length)) return false;
    if (
      this.project.projectKey !== plan.project.projectKey
      || this.project.inputGeneration.revision !== plan.project.inputGeneration.revision
      || this.cacheRequest.frameworkProfile !== (plan.frameworkProfile ?? plan.project.projectConfiguration.frameworkProfile)
      || !semanticAppAnalysisDepthSatisfies(this.cacheRequest.analysisDepth, plan.analysisDepth)
      || this.cacheRequest.applicationEntrypointPolicy !== plan.applicationEntrypointPolicy
      || this.cacheRequest.templateAnalysisBreadth !== plan.templateAnalysisBreadth
      || (plan.includeCompilerOccurrencePrecedents && !this.cacheRequest.includeCompilerOccurrencePrecedents)
      || this.cacheRequest.nominatedEntryIdentityKey !== (plan.nominatedEntry?.identityKey ?? null)
      || this.cacheRequest.conventionTransformAdmissionsIdentityKey !== plan.conventionTransformAdmissionsIdentityKey
      || !this.isCurrent(validationScope)
    ) {
      return false;
    }
    if (!includeAuthoringTemplates) {
      return true;
    }
    const emission = this.appGeneration.readCommittedEmission();
    if (plan.exactAuthoringScope) {
      return authoringTemplateSourceFiles.every((file, i) => file === emission.templates.authoringTemplateSourceFiles[i]);
    }
    const appCompilationsSatisfyRequest = authoredTemplateSourceFileRequestSatisfiedByCompilations(
      this.runtime.workspace.store,
      emission.templates.frontDoor.appCompilations,
      emission.resourceIndex.entries.map((entry) => entry.definition),
      authoringTemplateSourceFiles,
    );
    if (appCompilationsSatisfyRequest) {
      return true;
    }
    if (!this.cacheRequest.includeAuthoringTemplates) {
      return false;
    }
    return authoringTemplateSourceFileRequestSatisfied(
      emission.templates.authoringTemplateSourceFiles,
      authoringTemplateSourceFiles,
      emission.templates.authoringTemplateLimit,
    ) && authoringTemplateLimitSatisfied(emission.templates.authoringTemplateLimit, authoringTemplateLimit);
  }

  cacheSummary(
    rowLimit: number,
    includeQueryClaimRows: boolean,
    transactionToken?: object,
  ): SemanticRuntimeCachedAppSummary {
    const emission = transactionToken != null
      && this.runtime.isAnalysisTransactionTokenActive(transactionToken)
      ? this.appGeneration.readCommittedEmission()
      : this.emission;
    return this.cacheSummaryFromEmission(emission, rowLimit, includeQueryClaimRows, transactionToken);
  }

  /** @internal Validate one cached generation once, then project its callback-free control-plane summary. */
  tryCurrentCacheSummary(
    rowLimit: number,
    includeQueryClaimRows: boolean,
  ): SemanticRuntimeCachedAppSummary | null {
    if (!this.isCurrent()) {
      return null;
    }
    return this.cacheSummaryFromEmission(
      this.appGeneration.readCommittedEmission(),
      rowLimit,
      includeQueryClaimRows,
    );
  }

  private cacheSummaryFromEmission(
    emission: AureliaAppWorldProjectEmission,
    rowLimit: number,
    includeQueryClaimRows: boolean,
    transactionToken?: object,
  ): SemanticRuntimeCachedAppSummary {
    const queryClaimProfiles = this.queryClaimProfileSummaries(
      rowLimit,
      includeQueryClaimRows,
      transactionToken,
    );
    const defaultQueryClaimProfile = queryClaimProfiles.find(
      ({ inquiryProfile }) => inquiryProfile === this.defaultQueryClaims.profile,
    );
    if (defaultQueryClaimProfile == null) {
      throw new Error(`Default query-claim profile '${this.defaultQueryClaims.profile}' is not registered.`);
    }
    return {
      projectKey: this.project.projectKey,
      analysisDepth: this.cacheRequest.analysisDepth,
      applicationEntrypointPolicy: this.cacheRequest.applicationEntrypointPolicy,
      templateAnalysisBreadth: this.cacheRequest.templateAnalysisBreadth,
      includeAuthoringTemplates: this.cacheRequest.includeAuthoringTemplates,
      includeCompilerOccurrencePrecedents: this.cacheRequest.includeCompilerOccurrencePrecedents,
      authoringTemplateSourceFileCount: this.cacheRequest.authoringTemplateSourceFileCount,
      authoringTemplateLimit: this.cacheRequest.authoringTemplateLimit,
      profile: {
        inquiryProfile: emission.profile.inquiryProfile,
        totalMilliseconds: roundMilliseconds(emission.profile.totalMilliseconds),
        phaseCount: emission.profile.phases.length,
        topPhases: semanticRuntimePhaseTimingSummaries(emission.profile.phases, rowLimit),
        staticEvaluationAcquisitions: emission.profile.evaluationAcquisitions.map((acquisition) => ({
          profileKey: acquisition.profileKey,
          acquisitionKind: acquisition.kind,
          acquisitionMilliseconds: roundMilliseconds(acquisition.milliseconds),
          constructionMilliseconds: roundMilliseconds(acquisition.constructionMilliseconds),
        })),
        typeSystemAcquisition: {
          acquisitionKind: emission.profile.typeSystemAcquisition.kind,
          acquisitionMilliseconds: roundMilliseconds(emission.profile.typeSystemAcquisition.milliseconds),
          constructionMilliseconds: roundMilliseconds(
            emission.profile.typeSystemAcquisition.constructionMilliseconds,
          ),
        },
        staticEvaluationPhases: semanticRuntimeAggregatedPhaseTimingSummaries(emission.evaluation.profile.phases, rowLimit),
        staticEvaluationHost: emission.evaluation.profile.sourceHost,
        staticEvaluationSources: emission.evaluation.profile.sourceFiles,
        typeSystemPhases: semanticRuntimeAggregatedPhaseTimingSummaries(emission.typeSystem.profile.phases, rowLimit),
        resourceRecognitionPhases: semanticRuntimeAggregatedPhaseTimingSummaries(emission.resources.profile.phases, rowLimit),
        templatePhases: semanticRuntimeAggregatedPhaseTimingSummaries(emission.templates.profile.phases, rowLimit),
        templateRuntimePhases: semanticRuntimeTemplateRuntimePhaseTimingSummaries(emission, rowLimit),
        templateExpressionTypeCache: semanticRuntimeTemplateExpressionTypeCacheSummary(emission),
        typeScript: semanticTypeScriptEnvironmentFromProfile(emission.typeSystem.profile.typeScript),
        compilerOptions: emission.typeSystem.profile.compilerOptions,
        hostSourceFileCache: emission.typeSystem.profile.hostSourceFileCache,
        programRootFiles: emission.typeSystem.profile.programRootFiles,
        programSourceFiles: emission.typeSystem.profile.programSourceFiles,
        programRootFileGroups: trimTypeSystemProgramSourceFileGroups(
          emission.typeSystem.profile.programRootFileGroups,
          rowLimit,
        ),
        programSourceFileGroups: trimTypeSystemProgramSourceFileGroups(
          emission.typeSystem.profile.programSourceFileGroups,
          rowLimit,
        ),
        programNodeRemaps: emission.typeSystem.readProgramNodeRemapStats(),
      },
      queryClaims: { ...defaultQueryClaimProfile.queryClaims },
      queryClaimProfiles,
    };
  }

  ask(
    query: SemanticAppQuery,
    pagePolicy: SemanticRuntimePagePolicy | null = this.activePagePolicyStack[this.activePagePolicyStack.length - 1] ?? null,
  ): SemanticRuntimeAnswer<unknown> {
    // An already-open app consumes the workspace-domain source spellings it returns. Unknown project-relative aliases
    // remain available only as a fallback; the runtime facade is the ambiguity-preserving entry for unbound aliases.
    const sourcePathReadScope = this.project.inputGeneration.createReadScope(
      `semantic-open-app-query-source-path:${this.nextSourcePathReadScopeOrdinal++}`,
    );
    const canonicalQuery = this.project.inputGeneration.withReadScope(
      sourcePathReadScope,
      () => canonicalizeOpenAppQueryForProject(this.project, query),
    );
    return projectSemanticAppQueryContinuations(
      canonicalQuery,
      this.answerRoutedQueryWithSourcePathReads(
        canonicalQuery,
        pagePolicy,
        this.activeAnswerTransactionStack[this.activeAnswerTransactionStack.length - 1] ?? null,
        sourcePathReadScope.readRegisteredInputs(),
      ),
    );
  }

  /**
   * Answer an app query with neutral continuations so an enclosing reusable runtime or batch claim
   * can apply response-envelope policy only after reading its own claim.
   */
  answerRoutedQuery(
    query: SemanticAppQuery,
    pagePolicy: SemanticRuntimePagePolicy | null = this.activePagePolicyStack[this.activePagePolicyStack.length - 1] ?? null,
    transaction: SemanticAnswerTransaction | null =
      this.activeAnswerTransactionStack[this.activeAnswerTransactionStack.length - 1] ?? null,
  ): SemanticRuntimeAnswer<unknown> {
    return this.answerRoutedQueryWithSourcePathReads(query, pagePolicy, transaction, []);
  }

  private answerRoutedQueryWithSourcePathReads(
    query: SemanticAppQuery,
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction | null,
    sourcePathReads: readonly SemanticRuntimeProjectInputRead[],
  ): SemanticRuntimeAnswer<unknown> {
    this.appGeneration.readCommittedEmission();
    this.project.inputGeneration.requireCurrent();
    const unsupportedFilterAnswer = answerSemanticAppQuerySelectorProblem(query);
    if (unsupportedFilterAnswer != null) {
      const requestKey = semanticAppQueryRequestKey(query);
      return this.answerQuery(
        semanticAppQueryCatalogShape(query),
        `selector-preflight|${requestKey}`,
        () => unsupportedFilterAnswer,
        pagePolicy,
        transaction,
        sourcePathReads,
      );
    }
    query = semanticAppQueryCatalogShape(query);
    if (semanticAppQueryCatalogRow(query.kind).supportsPaging) {
      query = {
        ...query,
        page: bindSemanticRuntimePageInput(
          query.page,
          semanticAppQueryPageScope(
            this.project.projectKey,
            this.appGeneration.key,
            query,
          ),
          pagePolicy,
        ),
      };
    }
    const answerCurrentQuery = <TValue>(
      materialize: () => SemanticRuntimeAnswer<TValue>,
    ): SemanticRuntimeAnswer<TValue> => this.answerQuery(
      query,
      semanticAppQueryKey(query),
      () => withSemanticAppQueryContinuations(
        query,
        materialize(),
        semanticAppQueryCatalogRow(query.kind),
      ),
      pagePolicy,
      transaction,
      sourcePathReads,
    );
    if (semanticRouteQueryDescriptorFor(query.kind) != null) {
      return answerCurrentQuery(() => {
        const routeAnswer = this.routeQueries.answer(query.kind, query.page, query.detail);
        if (routeAnswer == null) {
          throw new Error(`Route query '${query.kind}' was admitted but produced no answer.`);
        }
        return routeAnswer;
      });
    }
    return this.answerCatalogQuery(query, answerCurrentQuery);
  }

  private answerCatalogQuery(
    query: SemanticAppQuery,
    answerCurrentQuery: SemanticAppCurrentQueryAnswerer,
  ): SemanticRuntimeAnswer<unknown> {
    const catalogRow = semanticAppQueryCatalogRow(query.kind as SemanticAppQueryKind);
    switch (catalogRow.group) {
      case 'overview':
      case 'source':
      case 'diagnostics':
      case 'evaluation':
      case 'configuration':
      case 'di':
      case 'validation':
      case 'fetch-client':
      case 'dialog':
      case 'framework':
      case 'router':
        return this.answerOverviewSourceDiagnosticQuery(query, answerCurrentQuery);
      case 'observation':
      case 'state':
      case 'i18n':
        return this.answerObservationStateQuery(query, answerCurrentQuery);
      case 'resources':
      case 'template':
      case 'rendering':
        return this.answerResourceTemplateRenderingQuery(query, answerCurrentQuery);
      case 'binding':
      case 'controls':
        return this.answerBindingControlQuery(query, answerCurrentQuery);
      default:
        return this.answerUnsupportedCatalogQuery(query, answerCurrentQuery);
    }
  }

  private answerOverviewSourceDiagnosticQuery(
    query: SemanticAppQuery,
    answerCurrentQuery: SemanticAppCurrentQueryAnswerer,
  ): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.Summary:
        return answerCurrentQuery(() => this.summary());
      case SemanticAppQueryKind.AppOverview:
        return answerCurrentQuery(() => this.overview({
          diagnosticPageSize: query.diagnosticPageSize,
          analysisLimitationPageSize: query.analysisLimitationPageSize,
          openSeamPageSize: query.openSeamPageSize,
        }));
      case SemanticAppQueryKind.SourceFiles:
        return answerCurrentQuery(() => this.sourceFiles(query.page, query.detail));
      case SemanticAppQueryKind.UnresolvedModules:
        return answerCurrentQuery(() => this.unresolvedModules(query.page));
      case SemanticAppQueryKind.OpenSeams:
        return answerCurrentQuery(() => this.openSeams(query.page, query.detail, query));
      case SemanticAppQueryKind.OpenSeamSummary:
        return answerCurrentQuery(() => this.openSeamSummary(query.page, query));
      case SemanticAppQueryKind.OpenSeamSites:
        return answerCurrentQuery(() => this.openSeamSites(query.page, query));
      case SemanticAppQueryKind.AnalysisLimitations:
        return answerCurrentQuery(() => this.analysisLimitations(query.page, query.sourceFile));
      case SemanticAppQueryKind.AppDiagnostics:
        return answerCurrentQuery(() => this.appDiagnostics(query));
      case SemanticAppQueryKind.AppDiagnosticSummary:
        return answerCurrentQuery(() => this.appDiagnosticSummary(query));
      case SemanticAppQueryKind.TypeScriptDiagnostics:
        return answerCurrentQuery(() => this.typeScriptDiagnostics(query.page, query.sourceFile));
      case SemanticAppQueryKind.TypeScriptDiagnosticSummary:
        return answerCurrentQuery(() => this.typeScriptDiagnosticSummary(query.page, query.sourceFile));
      case SemanticAppQueryKind.EvaluationIssues:
        return answerCurrentQuery(() => this.evaluationIssues(query.page, query.detail));
      case SemanticAppQueryKind.ConfigurationIssues:
        return answerCurrentQuery(() => this.configurationIssues(query.page, query.detail));
      case SemanticAppQueryKind.DiIssues:
        return answerCurrentQuery(() => this.diIssues(query.page, query.detail));
      case SemanticAppQueryKind.AppTopology:
        return answerCurrentQuery(() => this.appTopology(query.detail, query.includeTypeSurfaces));
      case SemanticAppQueryKind.ValidationIssues:
        return answerCurrentQuery(() => this.validationIssues(query.page, query.detail));
      case SemanticAppQueryKind.FetchClientIssues:
        return answerCurrentQuery(() => this.fetchClientIssues(query.page, query.detail));
      case SemanticAppQueryKind.DialogIssues:
        return answerCurrentQuery(() => this.dialogIssues(query.page, query.detail));
      case SemanticAppQueryKind.FrameworkCapabilityDemands:
        return answerCurrentQuery(() => this.frameworkCapabilityDemands(query.page, query.detail, query.sourceFile));
      case SemanticAppQueryKind.FrameworkCapabilityExplanation:
        return answerCurrentQuery(() => this.frameworkCapabilityExplanation(query));
      case SemanticAppQueryKind.RouterOverview:
        return answerCurrentQuery(() => this.routerOverview({
          rowPageSize: query.rowPageSize ?? query.page?.size,
          detail: query.detail,
        }));
      default:
        return this.answerUnsupportedCatalogQuery(query, answerCurrentQuery);
    }
  }

  private answerObservationStateQuery(
    query: SemanticAppQuery,
    answerCurrentQuery: SemanticAppCurrentQueryAnswerer,
  ): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.ObservationIssues:
        return answerCurrentQuery(() => this.observationIssues(query.page, query.detail));
      case SemanticAppQueryKind.ComputedObservationDefinitions:
        return answerCurrentQuery(() => this.computedObservationDefinitions(query.page, query.detail));
      case SemanticAppQueryKind.ComputedObserverSources:
        return answerCurrentQuery(() => this.computedObserverSources(query.page, query.detail));
      case SemanticAppQueryKind.ComputedObserverObservedDependencies:
        return answerCurrentQuery(() => this.computedObserverObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        ));
      case SemanticAppQueryKind.RuntimeEffects:
        return answerCurrentQuery(() => this.runtimeEffects(query.page, query.detail));
      case SemanticAppQueryKind.RuntimeEffectObservedDependencies:
        return answerCurrentQuery(() => this.runtimeEffectObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        ));
      case SemanticAppQueryKind.ProxyObservableEscapes:
        return answerCurrentQuery(() => this.proxyObservableEscapes(query.page, query.detail));
      case SemanticAppQueryKind.RuntimeExpressionAccessUses:
        return answerCurrentQuery(() => this.runtimeExpressionAccessUses(query.page, query.detail));
      case SemanticAppQueryKind.StateStores:
        return answerCurrentQuery(() => this.stateStores(query.page, query.detail));
      case SemanticAppQueryKind.StateGetterBindings:
        return answerCurrentQuery(() => this.stateGetterBindings(query.page, query.detail));
      case SemanticAppQueryKind.StateIssues:
        return answerCurrentQuery(() => this.stateIssues(query.page, query.detail));
      case SemanticAppQueryKind.I18nTranslationKeys:
        return answerCurrentQuery(() => this.i18nTranslationKeys(query.page, query.detail));
      case SemanticAppQueryKind.I18nTranslationBindings:
        return answerCurrentQuery(() => this.i18nTranslationBindings(query.page, query.detail));
      default:
        return this.answerUnsupportedCatalogQuery(query, answerCurrentQuery);
    }
  }

  private answerResourceTemplateRenderingQuery(
    query: SemanticAppQuery,
    answerCurrentQuery: SemanticAppCurrentQueryAnswerer,
  ): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.ResourceInventory:
        return answerCurrentQuery(() => this.resourceInventory(query.page, query.includeTypeSurfaces));
      case SemanticAppQueryKind.ResourceDefinitions:
        return answerCurrentQuery(() => this.resourceDefinitions(query.page, query.detail));
      case SemanticAppQueryKind.ResourceIssues:
        return answerCurrentQuery(() => this.resourceIssues(query.page, query.detail));
      case SemanticAppQueryKind.ResourceVisibility:
        return answerCurrentQuery(() => this.resourceVisibility(query.page, query.detail));
      case SemanticAppQueryKind.TemplateResourceAvailability:
        return answerCurrentQuery(() => this.templateResourceAvailability(query));
      case SemanticAppQueryKind.ResourceAvailabilityExplanation:
        return answerCurrentQuery(() => this.resourceAvailabilityExplanation(query));
      case SemanticAppQueryKind.TemplateCompilations:
        return answerCurrentQuery(() => this.templateQueries.templateCompilations(query.page, query.detail));
      case SemanticAppQueryKind.TemplateDocumentOwnership:
        return answerCurrentQuery(() => this.templateDocumentOwnership());
      case SemanticAppQueryKind.AttributeInterpretationExplanation:
        return answerCurrentQuery(() => this.attributeInterpretationExplanation(query));
      case SemanticAppQueryKind.TemplateCompletions:
        return answerCurrentQuery(() => this.templateQueries.templateCompletions(query));
      case SemanticAppQueryKind.TemplateCursorInfo:
        return answerCurrentQuery(() => this.templateQueries.templateCursorInfo(query));
      case SemanticAppQueryKind.TemplateReferences:
        return answerCurrentQuery(() => this.templateQueries.templateReferences(query));
      case SemanticAppQueryKind.TemplateRename:
        return answerCurrentQuery(() => this.templateQueries.templateRename(query));
      case SemanticAppQueryKind.TemplateRenameFromTypeScript:
        return answerCurrentQuery(() => this.templateQueries.templateRenameFromTypeScript(query));
      case SemanticAppQueryKind.TemplateCodeActions:
        return answerCurrentQuery(() => this.templateQueries.templateCodeActions(query));
      case SemanticAppQueryKind.TemplateSemanticTokens:
        return answerCurrentQuery(() => this.templateQueries.templateSemanticTokens(query));
      case SemanticAppQueryKind.TemplateFoldingRanges:
        return answerCurrentQuery(() => this.templateQueries.templateFoldingRanges(query));
      case SemanticAppQueryKind.TemplateInlayHints:
        return answerCurrentQuery(() => this.templateQueries.templateInlayHints(query));
      case SemanticAppQueryKind.TemplateDiagnostics:
        return answerCurrentQuery(() => this.templateQueries.templateDiagnostics(query));
      case SemanticAppQueryKind.RuntimeControllers:
        return answerCurrentQuery(() => this.runtimeControllers(query.page, query.detail));
      case SemanticAppQueryKind.RuntimeWatchers:
        return answerCurrentQuery(() => this.runtimeWatchers(query.page, query.detail));
      case SemanticAppQueryKind.RuntimeWatcherObservedDependencies:
        return answerCurrentQuery(() => this.runtimeWatcherObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        ));
      case SemanticAppQueryKind.RuntimeCompositions:
        return answerCurrentQuery(() => this.runtimeCompositions(query.page, query.detail));
      case SemanticAppQueryKind.TemplateContentProjections:
        return answerCurrentQuery(() => this.templateContentProjections(query.page, query.detail));
      default:
        return this.answerUnsupportedCatalogQuery(query, answerCurrentQuery);
    }
  }

  private answerBindingControlQuery(
    query: SemanticAppQuery,
    answerCurrentQuery: SemanticAppCurrentQueryAnswerer,
  ): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.BindingTargetAccesses:
        return answerCurrentQuery(() => this.bindingTargetAccesses(query.page, query.detail));
      case SemanticAppQueryKind.TargetOperations:
        return answerCurrentQuery(() => this.targetOperations(query.page, query.detail));
      case SemanticAppQueryKind.BindingTargetOperations:
        return answerCurrentQuery(() => this.targetOperations(query.page, query.detail));
      case SemanticAppQueryKind.BindingSourceOperations:
        return answerCurrentQuery(() => this.bindingSourceOperations(query.page, query.detail));
      case SemanticAppQueryKind.BindingBehaviorApplications:
        return answerCurrentQuery(() => this.bindingBehaviorApplications(query.page, query.detail));
      case SemanticAppQueryKind.ValueConverterApplications:
        return answerCurrentQuery(() => this.valueConverterApplications(query.page, query.detail));
      case SemanticAppQueryKind.BindingValueChannels:
        return answerCurrentQuery(() => this.bindingValueChannels(query.page, query.detail));
      case SemanticAppQueryKind.BindingValueChannelSummary:
        return answerCurrentQuery(() => this.bindingValueChannelSummary(query.page));
      case SemanticAppQueryKind.BindingDataFlows:
        return answerCurrentQuery(() => this.bindingDataFlows(query.page, query.detail));
      case SemanticAppQueryKind.BindingUncertaintyExplanation:
        return answerCurrentQuery(() => this.bindingUncertaintyExplanation(query));
      case SemanticAppQueryKind.BindingDataFlowSummary:
        return answerCurrentQuery(() => this.bindingDataFlowSummary(query.page));
      case SemanticAppQueryKind.ControlUseInventory:
        return answerCurrentQuery(() => this.controlUseInventory(query.page, query.detail));
      case SemanticAppQueryKind.BindingObservedDependencySummary:
        return answerCurrentQuery(() => this.bindingObservedDependencySummary(
          query.page,
          query.observedDependencyLocus,
        ));
      case SemanticAppQueryKind.BindingObservedDependencies:
        return answerCurrentQuery(() => this.bindingObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        ));
      default:
        return this.answerUnsupportedCatalogQuery(query, answerCurrentQuery);
    }
  }

  private answerUnsupportedCatalogQuery(
    query: SemanticAppQuery,
    answerCurrentQuery: SemanticAppCurrentQueryAnswerer,
  ): SemanticRuntimeAnswer<unknown> {
    return answerCurrentQuery(() => answer(
      SemanticRuntimeAnswerResult.Unsupported,
      `Semantic app query '${query.kind}' is not supported by the operational API surface.`,
      { query },
      NON_APPLICABLE_ANSWER_OPTIONS,
    ));
  }

  private answerQuery<TValue>(
    query: SemanticAppQuery,
    queryKey: string,
    materialize: () => SemanticRuntimeAnswer<TValue>,
    pagePolicy: SemanticRuntimePagePolicy | null = null,
    enclosingTransaction: SemanticAnswerTransaction | null = null,
    sourcePathReads: readonly SemanticRuntimeProjectInputRead[] = [],
  ): SemanticRuntimeAnswer<TValue> {
    const transaction = enclosingTransaction ?? new SemanticAnswerTransaction();
    const ownsTransaction = enclosingTransaction == null;
    const savepoint = transaction.savepoint();
    const catalogRow = semanticAppQueryCatalogRow(query.kind as SemanticAppQueryKind);
    const inquiryProfile = this.inquiryProfileForQuery(query);
    const queryClaims = this.queryClaimsForProfile(inquiryProfile);
    const retainNavigableHandles = query.detail === SemanticRuntimeDetail.Handles;
    const receiptBuilder = this.runtime.createAnalysisReceiptBuilder(transaction);
    receiptBuilder.observeProjectInputReads(sourcePathReads);
    const answerTransaction = transaction.boundaryFor(receiptBuilder);
    const kernelAnswerFrame = new SemanticAppKernelAnswerFrame(
      this.runtime.workspace.store,
      this.answerLocalKernelOwner,
    );
    let observedReceipt: SemanticRuntimeAnalysisReceipt | null = null;
    const additionalReads = () => appAnswerInputs(this.project, this.committedEmission);
    try {
      answerTransaction.enlistProvisionalAnswer(kernelAnswerFrame);
      const claimed = this.runtime.workspace.store.withAnswerLocalOwner(
        kernelAnswerFrame.owner,
        () => queryClaims.answer({
        queryKind: query.kind,
        queryKey,
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(
          catalogRow.supportsPaging ? pagePolicy : null,
        ),
        locusKey: semanticAppQueryLocusKey(this.project.projectKey, query),
        epochKeys: semanticAppQueryEpochKeys(
          this.project.projectKey,
          this.project.inputGeneration.revision,
          query,
        ),
        materializationPolicy: semanticAppQueryMaterializationPolicy(query, catalogRow.materializationPolicy),
      }, () => this.runtime.materializeAnalysisAnswer(
        transaction,
        receiptBuilder,
        [this.project.inputGeneration],
        () => {
          this.activeAnswerTransactionStack.push(transaction);
          this.activeInquiryProfileStack.push(inquiryProfile);
          this.activePagePolicyStack.push(pagePolicy);
          try {
            return materialize();
          } finally {
            this.activePagePolicyStack.pop();
            this.activeInquiryProfileStack.pop();
            const activeTransaction = this.activeAnswerTransactionStack.pop();
            if (activeTransaction !== transaction) {
              throw new Error('Semantic app answer transactions closed out of order.');
            }
          }
        },
      ), {
        requiredAnswerLeaseKind: SEMANTIC_RUNTIME_ANALYSIS_RECEIPT_KIND,
        answerTransaction,
        composeRetainedAnswerLease: (lease) =>
          this.runtime.composeRetainedAnalysisReceipt(receiptBuilder, lease),
        sealAnswerLease: () => this.runtime.sealAnalysisReceipt(
          receiptBuilder,
          [this.appGeneration],
          additionalReads(),
        ),
        observeAnswerLease: (lease) => {
          observedReceipt = this.runtime.observeAnalysisReceipt(receiptBuilder, lease);
        },
        readKernelMarker: () => this.runtime.workspace.store.markLifetime(),
        readKernelSnapshot: () => this.runtime.workspace.store.readTelemetrySnapshot(),
        // Handle-detail answers promise exact in-process follow-up navigation, so any lazily projected targets must
        // survive with the app epoch instead of becoming dead handles before the caller receives the answer.
        disposeKernelSince: retainNavigableHandles
          ? undefined
          : () => this.runtime.workspace.store.disposeAnswerLocalOwner(kernelAnswerFrame.owner),
        }),
      );
      if (observedReceipt == null) {
        throw new Error(`Semantic app query '${query.kind}' returned without an exact analysis receipt.`);
      }
      const projected = withAnswerAppAnalysisShape(
        withSemanticRuntimeAnalysisReceipt(claimed, observedReceipt),
        this.cacheRequest.analysisDepth,
        this.cacheRequest.applicationEntrypointPolicy,
        this.cacheRequest.templateAnalysisBreadth,
      );
      if (ownsTransaction) {
        transaction.commit();
      }
      return projected;
    } catch (error) {
      let failure: unknown = error;
      try {
        const failureReceipt = this.runtime.sealAnalysisReceipt(
          receiptBuilder,
          [this.appGeneration],
          additionalReads(),
        );
        failureReceipt.dispose();
        transaction.tryObserveFailedBuilder(receiptBuilder);
      } catch (receiptError) {
        if (!isSemanticRuntimeAnalysisCurrentnessError(error)) {
          failure = new AggregateError(
            [error, receiptError],
            `Semantic app query '${query.kind}' failed and its exact failure-path proof could not be composed.`,
          );
        }
      }
      transaction.rollbackTo(savepoint);
      if (ownsTransaction) {
        transaction.rollback();
      }
      throw failure;
    } finally {
      (observedReceipt as SemanticRuntimeAnalysisReceipt | null)?.dispose();
      this.runtime.releaseAnalysisReceiptBuilder(receiptBuilder);
    }
  }

  private answerPublicQueryIfNeeded<TValue>(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<TValue> | null {
    if (this.activeInquiryProfileStack.length > 0) {
      return null;
    }
    return this.ask(query) as SemanticRuntimeAnswer<TValue>;
  }

  private inquiryProfileForQuery(query: SemanticAppQuery): SemanticRuntimeInquiryProfile {
    return normalizeSemanticRuntimeInquiryProfile(
      query.inquiryProfile
        ?? this.activeInquiryProfileStack[this.activeInquiryProfileStack.length - 1]
        ?? this.committedEmission.profile.inquiryProfile,
    );
  }

  private queryClaimsForProfile(
    profile: SemanticRuntimeInquiryProfile | string | null | undefined,
  ): QueryClaimGraph {
    const normalized = normalizeSemanticRuntimeInquiryProfile(profile ?? DEFAULT_SEMANTIC_RUNTIME_INQUIRY_PROFILE);
    const existing = this.queryClaimsByProfile.get(normalized);
    if (existing != null) {
      return existing;
    }
    const graph = new QueryClaimGraph(normalized);
    this.queryClaimsByProfile.set(normalized, graph);
    return graph;
  }

  private queryClaimProfileSummaries(
    rowLimit: number,
    includeRows: boolean,
    transactionToken?: object,
  ): readonly SemanticRuntimeCachedAppQueryClaimProfileSummary[] {
    return [...this.queryClaimsByProfile.entries()]
      .map(([inquiryProfile, queryClaims]) =>
        queryClaimProfileSummaryForCacheOverview(
          inquiryProfile,
          queryClaims,
          rowLimit,
          includeRows,
          transactionToken,
        )
      )
      .sort((left, right) => left.inquiryProfile.localeCompare(right.inquiryProfile));
  }

  disposeQueryClaims(
    reason: QueryClaimDisposalReason,
    transactionToken?: object,
  ): number {
    let disposed = 0;
    const policy = queryClaimDisposalPolicy(reason);
    for (const graph of this.queryClaimsByProfile.values()) {
      disposed += graph.dispose(policy, transactionToken);
    }
    return disposed;
  }

  /** Dispose this app's retained claims and exact direct kernel publications as one answer-state lifetime. */
  disposeAnswerState(
    reason: QueryClaimDisposalReason,
    transactionToken?: object,
  ): { readonly queryClaimRecords: number; readonly kernel: KernelStoreDisposalSummary } {
    const queryClaimRecords = this.disposeQueryClaims(reason, transactionToken);
    const kernel = this.runtime.workspace.store.disposeAnswerLocalOwner(this.answerLocalKernelOwner);
    return { queryClaimRecords, kernel };
  }

  disposeQueryClaimsByPolicy(
    policy: QueryClaimDisposalPolicy,
    inquiryProfile: SemanticRuntimeInquiryProfile | null = null,
  ): number {
    let disposed = 0;
    for (const [profile, graph] of this.queryClaimsByProfile.entries()) {
      if (inquiryProfile != null && profile !== inquiryProfile) {
        continue;
      }
      disposed += graph.dispose(policy);
    }
    return disposed;
  }

  disposeQueryClaimProfilesByPolicy(
    policy: QueryClaimDisposalPolicy,
    inquiryProfile: SemanticRuntimeInquiryProfile | null = null,
  ): readonly SemanticRuntimeQueryClaimDisposeProfileSummary[] {
    const summaries: SemanticRuntimeQueryClaimDisposeProfileSummary[] = [];
    for (const [profile, graph] of this.queryClaimsByProfile.entries()) {
      if (inquiryProfile != null && profile !== inquiryProfile) {
        continue;
      }
      const disposal = graph.disposeWithSummary(policy);
      if (disposal.disposedRecords === 0) {
        continue;
      }
      summaries.push({
        scope: 'cached-app',
        projectKey: this.project.projectKey,
        inquiryProfile: profile,
        disposal,
      });
    }
    return summaries;
  }

  disposeQueryClaimsForSourceEpoch(
    sourceFilePath: string | null = null,
  ): number {
    const epochKeys = sourceFilePath == null
      ? undefined
      : [
        semanticAppProjectEpochKey(this.project.projectKey),
        semanticAppSourceEpochKey(this.project.projectKey, sourceFilePath),
      ];
    let disposed = 0;
    for (const graph of this.queryClaimsByProfile.values()) {
      disposed += graph.disposeForSourceEpoch(epochKeys);
    }
    return disposed;
  }

  summary(): SemanticRuntimeAnswer<SemanticAppSummary> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticAppSummary>({
      kind: SemanticAppQueryKind.Summary,
    });
    if (claimed != null) {
      return claimed;
    }
    const value = readSemanticAppSummary(this.project, this.emission, this.runtime.workspace.store);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Opened semantic app '${value.projectKey}' with ${value.appRoots} app root(s), ${value.evaluationIssues} evaluation issue(s), ${value.stateStores} state store(s), ${value.routeConfigs} route config(s), ${value.routePatterns} route pattern(s), ${value.routeEndpoints} route endpoint(s), ${value.routeRecognizerIssues} route recognizer issue(s), ${value.compilerWorlds} compiler world(s), and ${value.compiledResources} compiled resource template(s).`,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  overview(request: SemanticAppOverviewRequest = {}): SemanticRuntimeAnswer<SemanticAppOverviewResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticAppOverviewResult>({
      kind: SemanticAppQueryKind.AppOverview,
      diagnosticPageSize: request.diagnosticPageSize,
      analysisLimitationPageSize: request.analysisLimitationPageSize,
      openSeamPageSize: request.openSeamPageSize,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticAppOverview(
      (query) => this.ask(query),
      projectViteBuildProfile(this.emission.preTemplate.conventionToolingEvaluationGeneration, 'build'),
      request,
      () => this.appTopologySummary(),
      () => semanticTypeScriptEnvironmentSummary(this.emission.typeSystem),
      this.project.sourceDiscovery?.truncated === true,
    );
  }

  private appTopologySummary(): SemanticRuntimeAnswer<SemanticAppOverviewCollectionSummary> {
    const value = readSemanticApplicationTopologySummary(this.runtime.workspace.store, this.emission);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Read compact app topology summary for '${value.scalars.projectKey}' with ${value.counts.components ?? 0} component(s), ${value.counts.routes ?? 0} route(s), and ${value.counts.services ?? 0} service/model source(s).`,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  routerOverview(request: SemanticRouterOverviewRequest = {}): SemanticRuntimeAnswer<SemanticRouterOverviewResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRouterOverviewResult>({
      kind: SemanticAppQueryKind.RouterOverview,
      rowPageSize: request.rowPageSize,
      detail: request.detail ?? undefined,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticRouterOverview((query) => this.ask(query), request);
  }

  sourceFiles(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticSourceFilesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticSourceFilesResult>({
      kind: SemanticAppQueryKind.SourceFiles,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticSourceFiles(this.project, page, detail);
  }

  unresolvedModules(
    page?: SemanticRuntimePageInput,
  ): SemanticRuntimeAnswer<SemanticUnresolvedModulesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticUnresolvedModulesResult>({
      kind: SemanticAppQueryKind.UnresolvedModules,
      page,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticUnresolvedModules(this.emission.evaluation, page);
  }

  openSeams(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    filter: SemanticOpenSeamQueryFilter = {},
  ): SemanticRuntimeAnswer<SemanticOpenSeamsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticOpenSeamsResult>({
      kind: SemanticAppQueryKind.OpenSeams,
      page,
      detail,
      sourceFile: filter.sourceFile,
      openSeamKindKey: filter.openSeamKindKey,
      openSeamReasonKind: filter.openSeamReasonKind,
      sourceRole: filter.sourceRole,
      openSeamClusterKey: filter.openSeamClusterKey,
      openSeamSiteKey: filter.openSeamSiteKey,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = this.openSeamRows(detail, filter);
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} open semantic seam(s).`,
      {
        displayText: openSeamsDisplayText(paged.rows, rows, filter),
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  openSeamSummary(
    page?: SemanticRuntimePageInput,
    filter: SemanticOpenSeamQueryFilter = {},
  ): SemanticRuntimeAnswer<SemanticOpenSeamSummaryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticOpenSeamSummaryResult>({
      kind: SemanticAppQueryKind.OpenSeamSummary,
      page,
      sourceFile: filter.sourceFile,
      openSeamKindKey: filter.openSeamKindKey,
      openSeamReasonKind: filter.openSeamReasonKind,
      sourceRole: filter.sourceRole,
      openSeamClusterKey: filter.openSeamClusterKey,
      openSeamSiteKey: filter.openSeamSiteKey,
    });
    if (claimed != null) {
      return claimed;
    }
    const seamFacts = this.openSeamFacts(filter);
    const sourceTextCache = new AuthoredSourceTextCache('', this.project.inputGeneration.host);
    const rows = openSeamSummaryRows(
      seamFacts,
      (source) => this.sourceRangeForSourceReference(source, sourceTextCache),
    );
    const siteRows = openSeamSiteRows(
      seamFacts,
      (source) => this.sourceRangeForSourceReference(source, sourceTextCache),
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} open seam cluster(s) covering ${seamFacts.length} raw open seam row(s) across ${siteRows.length} unique authored site(s).`,
      {
        totalOpenSeamRows: seamFacts.length,
        totalOpenSeamSites: siteRows.length,
        displayText: openSeamSummaryDisplayText(paged.rows, rows, seamFacts.length, siteRows.length, filter),
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  openSeamSites(
    page?: SemanticRuntimePageInput,
    filter: SemanticOpenSeamQueryFilter = {},
  ): SemanticRuntimeAnswer<SemanticOpenSeamSitesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticOpenSeamSitesResult>({
      kind: SemanticAppQueryKind.OpenSeamSites,
      page,
      sourceFile: filter.sourceFile,
      openSeamKindKey: filter.openSeamKindKey,
      openSeamReasonKind: filter.openSeamReasonKind,
      sourceRole: filter.sourceRole,
      openSeamClusterKey: filter.openSeamClusterKey,
      openSeamSiteKey: filter.openSeamSiteKey,
    });
    if (claimed != null) {
      return claimed;
    }
    const seamFacts = this.openSeamFacts(filter);
    const sourceTextCache = new AuthoredSourceTextCache('', this.project.inputGeneration.host);
    const rows = openSeamSiteRows(
      seamFacts,
      (source) => this.sourceRangeForSourceReference(source, sourceTextCache),
      (source) => this.applicationFileRolesForSourceReference(source),
      (source) => this.staticEvaluationOriginsForSourceReference(source),
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} open seam site(s) covering ${seamFacts.length} raw open semantic seam row(s).`,
      {
        totalOpenSeamRows: seamFacts.length,
        totalOpenSeamSites: rows.length,
        displayText: openSeamSitesDisplayText(paged.rows, rows, seamFacts.length, rows.length, filter),
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  analysisLimitations(
    page?: SemanticRuntimePageInput,
    sourceFile?: SemanticRuntimeSourceFileInput | null,
  ): SemanticRuntimeAnswer<SemanticAnalysisLimitationsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticAnalysisLimitationsResult>({
      kind: SemanticAppQueryKind.AnalysisLimitations,
      page,
      sourceFile,
    });
    if (claimed != null) {
      return claimed;
    }
    const projection = this.projectAnalysisLimitations(sourceFile);
    const paged = pageRows(projection.rows, page);
    const resultWithoutRows = {
      projectKey: this.project.projectKey,
      policyFile: {
        filePath: this.project.projectConfiguration.filePath,
        exists: this.project.projectConfiguration.exists,
      },
      effectivePolicies: projection.effectivePolicies,
      candidateCount: projection.candidateCount,
      suppressedCandidateCount: projection.suppressedCandidateCount,
    };
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${projection.rows.length} configured analysis limitation finding(s) from ${projection.candidateCount} unique authored candidate(s).`,
      {
        ...resultWithoutRows,
        displayText: analysisLimitationsDisplayText(resultWithoutRows, paged.rows, projection.rows.length),
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  private projectAnalysisLimitations(
    sourceFile?: SemanticRuntimeSourceFileInput | null,
  ) {
    const sourceTextCache = new AuthoredSourceTextCache('', this.project.inputGeneration.host);
    return projectSemanticAnalysisLimitations(
      this.openSeamFacts({ sourceFile }),
      this.project.projectConfiguration.findingPolicy,
      (source) => this.sourceRangeForSourceReference(source, sourceTextCache),
    );
  }

  private openSeamRows(
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}`,
    filter: SemanticOpenSeamQueryFilter = {},
  ): readonly SemanticOpenSeamRow[] {
    const handles = includeHandles(detail);
    const sourceTextCache = new AuthoredSourceTextCache('', this.project.inputGeneration.host);
    return openSeamRows(
      this.openSeamFacts(filter),
      handles,
      (source) => this.sourceRangeForSourceReference(source, sourceTextCache),
    );
  }

  private openSeamFacts(
    filter: SemanticOpenSeamQueryFilter = {},
  ): readonly OpenSeamProjectionFact[] {
    return openSeamProjectionFacts(
      this.emission,
      this.runtime.workspace.store,
      (source) => this.openSeamSourceRole(source),
    ).filter((row) => semanticOpenSeamRowMatchesFilter(row, filter));
  }

  private openSeamSourceRole(source: SemanticSourceReference | null): SemanticOpenSeamRow['sourceRole'] {
    return sourceRoleForAppSourceReference(this.project, source);
  }

  private applicationFileRolesForSourceReference(
    source: SemanticSourceReference | null,
  ): readonly ApplicationFileRole[] {
    const exact = semanticExactSourceReference(source);
    if (exact?.path == null) {
      return [];
    }
    const rolesByPath = this.applicationFileRolesByPath();
    for (const [path, roles] of rolesByPath) {
      if (sameTypeSystemSourcePath(path, exact.path)) {
        return roles;
      }
    }
    return [];
  }

  private applicationFileRolesByPath(): ReadonlyMap<string, readonly ApplicationFileRole[]> {
    if (this.applicationFileRolesByPathCache != null) {
      return this.applicationFileRolesByPathCache;
    }
    const topology = readSemanticApplicationTopology(this.runtime.workspace.store, this.emission, false);
    this.applicationFileRolesByPathCache = new Map(topology.files.map((file) => {
      const resolution = this.project.sourceOwnership.resolveProjectPath(file.path);
      return [resolution.kind === 'resolved' ? resolution.source.workspacePath : file.path, file.roles] as const;
    }));
    return this.applicationFileRolesByPathCache;
  }

  private staticEvaluationOriginsForSourceReference(
    source: SemanticSourceReference | null,
  ): SemanticOpenSeamSiteRow['staticEvaluationOrigins'] {
    const exact = semanticExactSourceReference(source);
    if (exact?.path == null) {
      return [];
    }
    const originsByPath = this.staticEvaluationOriginsByPath();
    for (const [path, origins] of originsByPath) {
      if (sameTypeSystemSourcePath(path, exact.path)) {
        return origins;
      }
    }
    return [];
  }

  private staticEvaluationOriginsByPath(): ReadonlyMap<string, SemanticOpenSeamSiteRow['staticEvaluationOrigins']> {
    if (this.staticEvaluationOriginsByPathCache != null) {
      return this.staticEvaluationOriginsByPathCache;
    }
    const originsByPath = new Map<string, SemanticOpenSeamSiteRow['staticEvaluationOrigins']>();
    for (const source of this.emission.evaluation.sources) {
      const origins = source.origins.map((origin) => ({
        kind: origin.kind,
        entryModuleKey: origin.entryModuleKey,
        entrySourcePath: origin.entrySourcePath,
      }));
      for (const path of staticEvaluationSourceLookupPaths(this.project, source)) {
        originsByPath.set(path, origins);
      }
    }
    this.staticEvaluationOriginsByPathCache = originsByPath;
    return this.staticEvaluationOriginsByPathCache;
  }

  private sourceRangeForSourceReference(
    source: SemanticSourceReference | null,
    sourceTextCache: AuthoredSourceTextCache,
  ): SemanticSourceRange | null {
    const exact = semanticExactSourceReference(source);
    if (exact?.path == null || exact.start == null || exact.end == null) {
      return null;
    }
    const hostPath = semanticSourceReferenceHostPath(this.runtime.workspace.rootDir, exact);
    const authoredSource = hostPath == null ? null : sourceTextCache.read(hostPath);
    if (authoredSource == null) {
      return null;
    }
    return {
      start: authoredSourcePositionForOffset(authoredSource, exact.start),
      end: authoredSourcePositionForOffset(authoredSource, exact.end),
    };
  }

  appDiagnostics(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticAppDiagnosticsResult> {
    const appQuery = {
      ...query,
      kind: SemanticAppQueryKind.AppDiagnostics,
    };
    const claimed = this.answerPublicQueryIfNeeded<SemanticAppDiagnosticsResult>(appQuery);
    if (claimed != null) {
      return claimed;
    }
    const detail = appQuery.detail ?? SemanticRuntimeDetail.Compact;
    const rows = this.appDiagnosticRowsForQuery(appQuery, detail);
    const paged = pageRows(rows, appQuery.page);
    const { coverage, notice } = this.appDiagnosticScope(appQuery);
    const typeScript = includeTypeScriptDiagnostics(appQuery)
      ? semanticTypeScriptEnvironmentSummary(this.emission.typeSystem)
      : null;
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} app diagnostic row(s).`,
      {
        displayText: appDiagnosticsDisplayText(paged.rows, rows, typeScript, notice),
        typeScript,
        rows: paged.rows,
        presentation: appDiagnosticPresentation(paged.rows, paged.rows.length === rows.length),
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage, page: paged.page },
    );
  }

  appDiagnosticSummary(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticAppDiagnosticSummaryResult> {
    const appQuery = {
      ...query,
      kind: SemanticAppQueryKind.AppDiagnosticSummary,
    };
    const claimed = this.answerPublicQueryIfNeeded<SemanticAppDiagnosticSummaryResult>(appQuery);
    if (claimed != null) {
      return claimed;
    }
    const detail = appQuery.detail ?? SemanticRuntimeDetail.Compact;
    const diagnosticRows = this.appDiagnosticRowsForQuery(appQuery, detail);
    const rows = appDiagnosticSummaryRows(diagnosticRows);
    const paged = pageRows(rows, appQuery.page);
    const { coverage, notice } = this.appDiagnosticScope(appQuery);
    const typeScript = includeTypeScriptDiagnostics(appQuery)
      ? semanticTypeScriptEnvironmentSummary(this.emission.typeSystem)
      : null;
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} app diagnostic cluster(s); ${diagnosticRows.length} diagnostic row(s) in total.`,
      {
        totalDiagnosticRows: diagnosticRows.length,
        displayText: appDiagnosticSummaryDisplayText(paged.rows, diagnosticRows, typeScript, notice),
        typeScript,
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage, page: paged.page },
    );
  }

  typeScriptDiagnostics(
    page?: SemanticRuntimePageInput,
    sourceFile?: SemanticRuntimeSourceFileInput | null,
  ): SemanticRuntimeAnswer<SemanticTypeScriptDiagnosticsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTypeScriptDiagnosticsResult>({
      kind: SemanticAppQueryKind.TypeScriptDiagnostics,
      page,
      sourceFile,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticTypeScriptDiagnostics(
      this.emission.typeSystem,
      this.project.projectKey,
      sourceFile,
      page,
    );
  }

  typeScriptDiagnosticSummary(
    page?: SemanticRuntimePageInput,
    sourceFile?: SemanticRuntimeSourceFileInput | null,
  ): SemanticRuntimeAnswer<SemanticTypeScriptDiagnosticSummaryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTypeScriptDiagnosticSummaryResult>({
      kind: SemanticAppQueryKind.TypeScriptDiagnosticSummary,
      page,
      sourceFile,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticTypeScriptDiagnosticSummary(
      this.emission.typeSystem,
      this.project.projectKey,
      sourceFile,
      page,
    );
  }

  private appDiagnosticRowsForQuery(
    query: SemanticAppQuery,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}`,
  ) {
    const typeScriptRows = includeTypeScriptDiagnostics(query)
      ? readSemanticTypeScriptDiagnosticRows(this.emission.typeSystem, this.project.projectKey, query.sourceFile)
      : [];
    const evaluationRows = readEvaluationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const configurationRows = readConfigurationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const diRows = readDiIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const observationRows = readObservationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const templateRows = this.templateQueries.templateDiagnosticRows({
      ...query,
      detail,
      sourceFile: sourceFileIsProjectTemplate(this.project, query.sourceFile)
        ? query.sourceFile
        : null,
    });
    const frameworkRows = readFrameworkCapabilityDemandDiagnosticRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
    );
    const resourceRows = readResourceIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const stateRows = readStateIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const validationRows = readValidationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const fetchClientRows = readFetchClientIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const dialogRows = readDialogIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const routerRows = this.routeQueries.routerIssueRows(detail);
    const routeRows = this.routeQueries.routeRecognizerIssueRows(detail);
    const analysisLimitationRows = this.projectAnalysisLimitations(query.sourceFile).rows;
    return appDiagnosticRows(
      this.project,
      query,
      typeScriptRows,
      evaluationRows,
      configurationRows,
      diRows,
      observationRows,
      templateRows,
      frameworkRows,
      resourceRows,
      stateRows,
      validationRows,
      fetchClientRows,
      dialogRows,
      routerRows,
      routeRows,
      analysisLimitationRows,
    );
  }

  private appDiagnosticScope(query: SemanticAppQuery) {
    const coverage = this.templateQueries.templateDiagnosticCoverage(query.sourceFile);
    const notice = diagnosticCoverageNotice(coverage, this.project.sourceDiscovery?.truncated === true);
    // Available-products explicitly asks only for the current tier. Ordinary diagnostics
    // also promise binding observations, even if a caller forced a shallower app.
    const omitted = query.diagnosticProjection === 'available-products' ? null : this.observationDepthNotice();
    if (omitted == null) return { coverage, notice };
    return {
      coverage: coverage === SemanticRuntimeAnswerCoverage.Complete ? SemanticRuntimeAnswerCoverage.Open : coverage,
      notice: notice == null ? omitted : `${notice} ${omitted}`,
    };
  }

  private observationDepthNotice(): string | null {
    const depth = this.emission.analysisDepth;
    return semanticAppAnalysisDepthSatisfies(depth, SemanticAppAnalysisDepth.BindingObservation)
      ? null
      : `Binding observation was not checked at analysisDepth='${depth}'. Use analysisDepth='binding-observation' to include it.`;
  }

  evaluationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticEvaluationIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticEvaluationIssuesResult>({
      kind: SemanticAppQueryKind.EvaluationIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readEvaluationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} evaluation issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  configurationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticConfigurationIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticConfigurationIssuesResult>({
      kind: SemanticAppQueryKind.ConfigurationIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readConfigurationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} configuration issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  diIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticDiIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticDiIssuesResult>({
      kind: SemanticAppQueryKind.DiIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readDiIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} DI issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  observationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticObservationIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticObservationIssuesResult>({
      kind: SemanticAppQueryKind.ObservationIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readObservationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    const notice = this.observationDepthNotice();
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} observation issue row(s).` + (notice == null ? '' : ' ' + notice),
      { rows: paged.rows },
      {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS,
        coverage: notice == null ? SemanticRuntimeAnswerCoverage.Complete : SemanticRuntimeAnswerCoverage.Open,
        page: paged.page,
      },
    );
  }

  computedObservationDefinitions(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticComputedObservationDefinitionsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticComputedObservationDefinitionsResult>({
      kind: SemanticAppQueryKind.ComputedObservationDefinitions,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readComputedObservationDefinitionRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} computed observation definition row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  computedObserverSources(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticComputedObserverSourcesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticComputedObserverSourcesResult>({
      kind: SemanticAppQueryKind.ComputedObserverSources,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readComputedObserverSourceRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} computed observer source row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  computedObserverObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticComputedObserverObservedDependenciesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticComputedObserverObservedDependenciesResult>({
      kind: SemanticAppQueryKind.ComputedObserverObservedDependencies,
      page,
      detail,
      observedDependencyLocus: locus,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readComputedObserverObservedDependencyRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
      locus,
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} computed observer observed dependency row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  runtimeEffects(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeEffectResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeEffectResult>({
      kind: SemanticAppQueryKind.RuntimeEffects,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readRuntimeEffectRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} source-level runtime effect row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  runtimeEffectObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticRuntimeEffectObservedDependenciesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeEffectObservedDependenciesResult>({
      kind: SemanticAppQueryKind.RuntimeEffectObservedDependencies,
      page,
      detail,
      observedDependencyLocus: locus,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readRuntimeEffectObservedDependencyRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
      locus,
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} source-level runtime effect observed-dependency row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  proxyObservableEscapes(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticProxyObservableEscapesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticProxyObservableEscapesResult>({
      kind: SemanticAppQueryKind.ProxyObservableEscapes,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readProxyObservableEscapeRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} source-level ProxyObservable escape row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  appTopology(
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    includeTypeSurfaces: boolean | null | undefined = false,
  ): SemanticRuntimeAnswer<SemanticApplicationTopologyResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticApplicationTopologyResult>({
      kind: SemanticAppQueryKind.AppTopology,
      detail,
      includeTypeSurfaces,
    });
    if (claimed != null) {
      return claimed;
    }
    const handles = includeHandles(detail);
    const value = readSemanticApplicationTopology(this.runtime.workspace.store, this.emission, handles, {
      includeTypeSurfaces: includeTypeSurfaces === true,
    });
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Recovered ${value.appRoots.length} app root(s), ${value.components.length} component(s), ${value.routes.length} route config(s), and ${value.files.length} roleful app file(s).`,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  templateDocumentOwnership(): SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTemplateDocumentOwnershipResult>({
      kind: SemanticAppQueryKind.TemplateDocumentOwnership,
    });
    if (claimed != null) {
      return claimed;
    }
    const value = readSemanticTemplateDocumentOwnership(this.runtime.workspace.store, this.emission);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Recovered ${value.sources.length} exact component-template source(s).`,
      value,
      COMPLETE_COLLECTION_ANSWER_OPTIONS,
    );
  }

  stateStores(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticStateStoresResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticStateStoresResult>({
      kind: SemanticAppQueryKind.StateStores,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readStateStoreRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} @aurelia/state store configuration row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  stateGetterBindings(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticStateGetterBindingsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticStateGetterBindingsResult>({
      kind: SemanticAppQueryKind.StateGetterBindings,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readStateGetterBindingRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} source-level @fromState binding definition row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  stateIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticStateIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticStateIssuesResult>({
      kind: SemanticAppQueryKind.StateIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readStateIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} @aurelia/state issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  i18nTranslationKeys(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticI18nTranslationKeysResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticI18nTranslationKeysResult>({
      kind: SemanticAppQueryKind.I18nTranslationKeys,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readI18nTranslationKeyRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} static i18n translation key row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  i18nTranslationBindings(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticI18nTranslationBindingsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticI18nTranslationBindingsResult>({
      kind: SemanticAppQueryKind.I18nTranslationBindings,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'i18n translation binding parameter dependencies',
      { rows: [] } satisfies SemanticI18nTranslationBindingsResult,
    );
    if (unsupported != null) return unsupported;
    const rows = readI18nTranslationBindingRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} rendered i18n translation binding row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  validationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticValidationIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticValidationIssuesResult>({
      kind: SemanticAppQueryKind.ValidationIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readValidationIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} @aurelia/validation issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  fetchClientIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticFetchClientIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticFetchClientIssuesResult>({
      kind: SemanticAppQueryKind.FetchClientIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readFetchClientIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} @aurelia/fetch-client issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  dialogIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticDialogIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticDialogIssuesResult>({
      kind: SemanticAppQueryKind.DialogIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readDialogIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} @aurelia/dialog issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  frameworkCapabilityDemands(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    sourceFile?: SemanticRuntimeSourceFileInput | null,
  ): SemanticRuntimeAnswer<SemanticFrameworkCapabilityDemandsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticFrameworkCapabilityDemandsResult>({
      kind: SemanticAppQueryKind.FrameworkCapabilityDemands,
      page,
      detail,
      sourceFile,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readFrameworkCapabilityDemandRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
      sourceFile,
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} framework capability demand row(s).`,
      {
        displayText: frameworkCapabilityDemandsDisplayText(paged.rows, rows.length),
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  frameworkCapabilityExplanation(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticFrameworkCapabilityExplanationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticFrameworkCapabilityExplanationResult>(query);
    if (claimed != null) {
      return claimed;
    }
    return readFrameworkCapabilityExplanation(
      this.runtime.workspace.rootDir,
      this.emission,
      this.runtime.workspace.store,
      query.cursor,
      query.frameworkCapability,
    );
  }

  resourceDefinitions(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticResourceDefinitionsResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticResourceDefinitionsResult>({
      kind: SemanticAppQueryKind.ResourceDefinitions,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const paged = readResourceDefinitionPage(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
      page,
    );
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${paged.page.totalRows} recognized resource definition row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  resourceInventory(
    page?: SemanticRuntimePageInput,
    includeTypeSurfaces: boolean | null | undefined = false,
  ): SemanticRuntimeAnswer<SemanticResourceInventoryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticResourceInventoryResult>({
      kind: SemanticAppQueryKind.ResourceInventory,
      page,
      includeTypeSurfaces,
    });
    if (claimed != null) {
      return claimed;
    }
    return readSemanticResourceInventory(
      this.emission,
      this.runtime.workspace.store,
      page,
      includeTypeSurfaces === true,
    );
  }

  templateResourceAvailability(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTemplateResourceAvailabilityResult>(query);
    if (claimed != null) {
      return claimed;
    }
    return readSemanticTemplateResourceAvailability(
      this.runtime.workspace.rootDir,
      this.emission,
      this.runtime.workspace.store,
      query.cursor,
      query.templateResourceScopeIdentityKey,
      query.includeTypeSurfaces === true,
    );
  }

  resourceAvailabilityExplanation(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticResourceAvailabilityExplanationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticResourceAvailabilityExplanationResult>(query);
    if (claimed != null) {
      return claimed;
    }
    return readSemanticResourceAvailabilityExplanation(
      this.runtime.workspace.rootDir,
      this.emission,
      this.runtime.workspace.store,
      query.cursor,
      query.resourceIdentityKey,
      query.templateResourceScopeIdentityKey,
    );
  }

  attributeInterpretationExplanation(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticAttributeInterpretationExplanationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticAttributeInterpretationExplanationResult>(query);
    if (claimed != null) {
      return claimed;
    }
    return readAttributeInterpretationExplanation(
      this.runtime.workspace.rootDir,
      this.emission,
      this.runtime.workspace.store,
      query.cursor,
    );
  }

  resourceIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticResourceIssuesResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticResourceIssuesResult>({
      kind: SemanticAppQueryKind.ResourceIssues,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readResourceIssueRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} resource metadata issue row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  resourceVisibility(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticResourceVisibilityResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticResourceVisibilityResult>({
      kind: SemanticAppQueryKind.ResourceVisibility,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const handles = includeHandles(detail);
    const rows = this.emission.templates.compilerWorlds
      .flatMap((compilerWorld): readonly SemanticResourceVisibilityRow[] =>
        [
          ...compilerWorld.resourceScope.resources,
          ...compilerWorld.resourceScope.syntaxResources,
        ].map((resource) => ({
          compilerWorld: compilerWorldLabel(this.runtime.workspace.store, compilerWorld),
          resourceKind: resource.resourceKind,
          name: resource.name,
          aliases: resource.aliases,
          visibilityKind: resource.visibilityKind,
          source: describeAddress(this.runtime.workspace.store, resource.sourceAddressHandle),
          ...(handles ? {
            handles: {
              compilerWorldProductHandle: compilerWorld.world.productHandle,
              resourceProductHandle: resource.resourceProductHandle,
              resourceIdentityHandle: resource.resourceIdentityHandle,
              definitionProductHandle: resource.definitionProductHandle,
              sourceAddressHandle: resource.sourceAddressHandle,
            },
          } : {}),
        }))
      )
      .sort((left, right) =>
        `${left.resourceKind}:${left.name}:${left.compilerWorld}`
          .localeCompare(`${right.resourceKind}:${right.name}:${right.compilerWorld}`)
      );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} compiler-visible resource row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  runtimeControllers(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeControllerResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeControllerResult>({
      kind: SemanticAppQueryKind.RuntimeControllers,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readRuntimeControllerRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime controller hydration row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  runtimeWatchers(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeWatcherResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeWatcherResult>({
      kind: SemanticAppQueryKind.RuntimeWatchers,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readRuntimeWatcherRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime watcher row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  runtimeWatcherObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticRuntimeWatcherObservedDependencyResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeWatcherObservedDependencyResult>({
      kind: SemanticAppQueryKind.RuntimeWatcherObservedDependencies,
      page,
      detail,
      observedDependencyLocus: locus,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readRuntimeWatcherObservedDependencyRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
      locus,
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime watcher observed-dependency row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  runtimeCompositions(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeCompositionResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeCompositionResult>({
      kind: SemanticAppQueryKind.RuntimeCompositions,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime composition rows',
      { rows: [] } satisfies SemanticRuntimeCompositionResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readRuntimeCompositionRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime composition row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  templateContentProjections(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticTemplateContentProjectionResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTemplateContentProjectionResult>({
      kind: SemanticAppQueryKind.TemplateContentProjections,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const rows = readTemplateContentProjectionRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} template content-projection row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingTargetAccesses(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingTargetAccessResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingTargetAccessResult>({
      kind: SemanticAppQueryKind.BindingTargetAccesses,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingTargets,
      'runtime binding target-access rows',
      { rows: [] } satisfies SemanticBindingTargetAccessResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readBindingTargetAccessRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime binding target-access row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  targetOperations(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticTargetOperationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTargetOperationResult>({
      kind: SemanticAppQueryKind.TargetOperations,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingTargets,
      'combined runtime target-operation rows',
      { rows: [] } satisfies SemanticTargetOperationResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readTargetOperationRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime target-operation row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingTargetOperations(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingTargetOperationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingTargetOperationResult>({
      kind: SemanticAppQueryKind.BindingTargetOperations,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    return this.targetOperations(page, detail);
  }

  bindingSourceOperations(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingSourceOperationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingSourceOperationResult>({
      kind: SemanticAppQueryKind.BindingSourceOperations,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingTargets,
      'runtime binding source-operation rows',
      { rows: [] } satisfies SemanticBindingSourceOperationResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readBindingSourceOperationRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime binding source-operation row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingBehaviorApplications(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingBehaviorApplicationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingBehaviorApplicationResult>({
      kind: SemanticAppQueryKind.BindingBehaviorApplications,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingTargets,
      'runtime binding-behavior application rows',
      { rows: [] } satisfies SemanticBindingBehaviorApplicationResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readBindingBehaviorApplicationRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime binding-behavior application row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  valueConverterApplications(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticValueConverterApplicationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticValueConverterApplicationResult>({
      kind: SemanticAppQueryKind.ValueConverterApplications,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime value-converter application rows',
      { rows: [] } satisfies SemanticValueConverterApplicationResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readValueConverterApplicationRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime value-converter application row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingValueChannels(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingValueChannelResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingValueChannelResult>({
      kind: SemanticAppQueryKind.BindingValueChannels,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime binding value-channel rows',
      { rows: [] } satisfies SemanticBindingValueChannelResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readBindingValueChannelRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime binding value-channel row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingValueChannelSummary(
    page?: SemanticRuntimePageInput,
  ): SemanticRuntimeAnswer<SemanticBindingValueChannelSummaryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingValueChannelSummaryResult>({
      kind: SemanticAppQueryKind.BindingValueChannelSummary,
      page,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime binding value-channel summary rows',
      {
        displayText: 'Binding value-channel summary requires analysisDepth=\'binding-observation\'.',
        totalRows: 0,
        summaryRows: 0,
        observerCouplingRows: 0,
        channelsWithoutObserverCouplings: 0,
        rows: [],
        observerCouplings: [],
      } satisfies SemanticBindingValueChannelSummaryResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const summary = readBindingValueChannelSummary(this.emission, this.runtime.workspace.store);
    const paged = pageRows(summary.rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${summary.summaryRows} runtime binding value-channel summary row(s) over ${summary.totalRows} value-channel row(s).`,
      { ...summary, rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingDataFlows(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingDataFlowResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingDataFlowResult>({
      kind: SemanticAppQueryKind.BindingDataFlows,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime binding data-flow rows',
      { rows: [] } satisfies SemanticBindingDataFlowResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readBindingDataFlowRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime binding data-flow row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingUncertaintyExplanation(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingUncertaintyExplanationResult>(query);
    if (claimed != null) {
      return claimed;
    }
    const unavailableValue: SemanticBindingUncertaintyExplanationResult = {
      displayText: 'Binding uncertainty explanation requires analysisDepth=\'binding-observation\'.',
      projectKey: this.emission.project.projectKey,
      explanation: null,
      contenders: [],
    };
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'binding uncertainty explanation',
      unavailableValue,
    );
    if (unsupported != null) {
      return unsupported;
    }
    return readBindingUncertaintyExplanation(
      this.runtime.workspace.rootDir,
      this.emission,
      this.runtime.workspace.store,
      query.cursor,
    );
  }

  runtimeExpressionAccessUses(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeExpressionAccessUseResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticRuntimeExpressionAccessUseResult>({
      kind: SemanticAppQueryKind.RuntimeExpressionAccessUses,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime expression access-use rows',
      { rows: [] } satisfies SemanticRuntimeExpressionAccessUseResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readRuntimeExpressionAccessUseRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime expression access-use row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingDataFlowSummary(
    page?: SemanticRuntimePageInput,
  ): SemanticRuntimeAnswer<SemanticBindingDataFlowSummaryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingDataFlowSummaryResult>({
      kind: SemanticAppQueryKind.BindingDataFlowSummary,
      page,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime binding data-flow summary rows',
      {
        displayText: 'Binding data-flow summary requires analysisDepth=\'binding-observation\'.',
        totalRows: 0,
        summaryRows: 0,
        issueRows: [],
        rows: [],
      } satisfies SemanticBindingDataFlowSummaryResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const summary = readBindingDataFlowSummary(this.emission, this.runtime.workspace.store);
    const paged = pageRows(summary.rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${summary.summaryRows} runtime binding data-flow summary row(s) over ${summary.totalRows} data-flow row(s), with ${summary.issueRows.length} issue summary row(s).`,
      { ...summary, rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  controlUseInventory(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticControlUseInventoryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticControlUseInventoryResult>({
      kind: SemanticAppQueryKind.ControlUseInventory,
      page,
      detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'authored control-use inventory rows',
      { rows: [] } satisfies SemanticControlUseInventoryResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readControlUseInventoryRows(this.emission, this.runtime.workspace.store, includeHandles(detail));
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} authored control-use inventory row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticBindingObservedDependencyResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingObservedDependencyResult>({
      kind: SemanticAppQueryKind.BindingObservedDependencies,
      page,
      detail,
      observedDependencyLocus: locus,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime binding observed-dependency rows',
      { rows: [] } satisfies SemanticBindingObservedDependencyResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const rows = readBindingObservedDependencyRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(detail),
      locus,
    );
    const paged = pageRows(rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} runtime binding observed-dependency row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  bindingObservedDependencySummary(
    page?: SemanticRuntimePageInput,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticBindingObservedDependencySummaryResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingObservedDependencySummaryResult>({
      kind: SemanticAppQueryKind.BindingObservedDependencySummary,
      page,
      observedDependencyLocus: locus,
    });
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireAnalysisDepth(
      SemanticAppAnalysisDepth.BindingObservation,
      'runtime binding observed-dependency summary rows',
      {
        displayText: 'Binding observed-dependency summary requires analysisDepth=\'binding-observation\'.',
        totalRows: 0,
        summaryRows: 0,
        memberSourceStateRows: [],
        rows: [],
      } satisfies SemanticBindingObservedDependencySummaryResult,
    );
    if (unsupported != null) {
      return unsupported;
    }
    const summary = readBindingObservedDependencySummary(
      this.emission,
      this.runtime.workspace.store,
      locus,
    );
    const paged = pageRows(summary.rows, page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${summary.summaryRows} runtime binding observed-dependency summary row(s) over ${summary.totalRows} observed-dependency row(s), with ${summary.memberSourceStateRows.length} member-source-state summary row(s).`,
      { ...summary, rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  private requireAnalysisDepth<TValue>(
    requiredDepth: SemanticAppAnalysisDepth,
    label: string,
    value: TValue,
  ): SemanticRuntimeAnswer<TValue> | null {
    if (semanticAppAnalysisDepthSatisfies(this.emission.analysisDepth, requiredDepth)) {
      return null;
    }
    return answer(
      SemanticRuntimeAnswerResult.Unsupported,
      `${label} require analysisDepth='${requiredDepth}', but this app was opened with analysisDepth='${this.emission.analysisDepth}'.`,
      value,
      NON_APPLICABLE_ANSWER_OPTIONS,
    );
  }
}

/**
 * Boot and checker reads can precede the current app computation. In particular a warm resolver
 * need not repeat unsuccessful package probes when a shallow app is reopened at greater depth.
 */
function appAnswerInputs(
  project: ProjectBootFrame,
  emission: AureliaAppWorldProjectEmission,
): readonly SemanticRuntimeProjectInputRead[] {
  return [
    ...project.readRegisteredInputs().filter(
      (read): read is SemanticRuntimeProjectInputRead => read instanceof SemanticRuntimeProjectInputRead,
    ),
    ...emission.typeSystem.readRegisteredInputs(),
  ];
}

interface SemanticAppCacheRequest {
  readonly frameworkProfile: SemanticFrameworkProfile;
  readonly analysisDepth: SemanticAppAnalysisDepth;
  readonly applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy;
  readonly templateAnalysisBreadth: SemanticTemplateAnalysisBreadth;
  readonly includeAuthoringTemplates: boolean;
  readonly includeCompilerOccurrencePrecedents: boolean;
  readonly authoringTemplateSourceFileCount: number;
  readonly authoringTemplateLimit: number | null;
  readonly nominatedEntryIdentityKey: string | null;
  readonly conventionTransformAdmissionsIdentityKey: string;
  readonly kernelMarker: KernelStoreLifetimeMarker;
}

function earliestKernelMarker(
  markers: readonly KernelStoreLifetimeMarker[],
): KernelStoreLifetimeMarker {
  if (markers.length === 0) {
    throw new Error('Cannot select earliest kernel marker from an empty marker list.');
  }
  return markers.reduce((earliest, marker) =>
    marker.nextLifetimeOrdinal < earliest.nextLifetimeOrdinal
      ? marker
      : earliest
  );
}

function emptyKernelStoreDisposalSummary(): KernelStoreDisposalSummary {
  return {
    records: 0,
    productDetails: 0,
    hotDetails: 0,
    handleCharacters: 0,
  };
}

function sumKernelStoreDisposalSummaries(
  left: KernelStoreDisposalSummary,
  right: KernelStoreDisposalSummary,
): KernelStoreDisposalSummary {
  return {
    records: left.records + right.records,
    productDetails: left.productDetails + right.productDetails,
    hotDetails: left.hotDetails + right.hotDetails,
    handleCharacters: left.handleCharacters + right.handleCharacters,
  };
}

function kernelDisposalBetween(
  before: SemanticRuntimeKernelCountSnapshot,
  after: SemanticRuntimeKernelCountSnapshot,
): KernelStoreDisposalSummary {
  return {
    records: Math.max(0, before.totalRecords - after.totalRecords),
    productDetails: Math.max(0, before.productDetails - after.productDetails),
    hotDetails: Math.max(0, before.hotDetails - after.hotDetails),
    handleCharacters: Math.max(0, before.handleCharacters - after.handleCharacters),
  };
}

function describeKernelDisposal(
  disposal: KernelStoreDisposalSummary,
): string {
  return `${disposal.records} kernel record(s), ${disposal.productDetails} product detail(s), ` +
    `${disposal.hotDetails} hot detail(s), and ${disposal.handleCharacters} handle character(s)`;
}

/** Inspect the process-owned TypeScript dependency SourceFile cache without opening a workspace runtime. */
export function semanticRuntimeProcessTypeSystemCacheOverview(
  request: SemanticRuntimeProcessTypeSystemCacheOverviewRequest = {},
): SemanticRuntimeTypeSystemDependencyCacheSummary {
  const rowLimit = normalizeCacheOverviewRowLimit(request.rowLimit);
  return typeSystemDependencyCacheSummary(
    rowLimit,
    request.includeTypeSystemDependencyEntries === true,
  );
}

/** Clear the process-owned TypeScript dependency SourceFile cache exactly once, even when no workspace session exists. */
export function clearSemanticRuntimeProcessTypeSystemCache(
  request: SemanticRuntimeProcessTypeSystemCacheClearRequest = {},
): SemanticRuntimeProcessTypeSystemCacheClearResult {
  const typeSystemDependencyCacheClearPolicy = normalizeTypeSystemDependencyCacheClearPolicy(
    request.typeSystemDependencyCacheClearPolicy,
  );
  const cleared = clearTypeSystemCompilerHostSourceFileCache(typeSystemDependencyCacheClearPolicy);
  const fields = typeSystemDependencyCacheClearResultFields(cleared);
  const summary =
    `Cleared ${fields.clearedTypeSystemDependencySourceFiles} process-local TypeScript dependency SourceFile(s) `
    + `(${fields.clearedTypeSystemDependencySourceTextCharacters} source-text character(s)) using policy `
    + `'${typeSystemDependencyCacheClearPolicy}'; ${cleared.remainingEntries} source file(s) remain.`;
  return Object.freeze({
    displayText: summary,
    typeSystemDependencyCacheClearPolicy,
    ...fields,
    remainingTypeSystemDependencySourceFiles: cleared.remainingEntries,
    summary,
  });
}

function typeSystemDependencyCacheSummary(
  rowLimit = 0,
  includeLargestEntries = false,
): SemanticRuntimeTypeSystemDependencyCacheSummary {
  const cache = readTypeSystemCompilerHostSourceFileCacheOverview(includeLargestEntries ? rowLimit : 0);
  const clearSuggestion = typeSystemDependencyCacheClearSuggestion(cache);
  return {
    entries: cache.entries,
    entryLimit: cache.entryLimit,
    sourceTextCharacterLimit: cache.sourceTextCharacterLimit,
    distinctCanonicalPaths: cache.distinctCanonicalPaths,
    duplicateCanonicalPathEntries: cache.duplicateCanonicalPathEntries,
    sourceTextCharacters: cache.sourceTextCharacters,
    nodeModuleEntries: cache.nodeModuleEntries,
    nodeModuleSourceTextCharacters: cache.nodeModuleSourceTextCharacters,
    declarationEntries: cache.declarationEntries,
    declarationSourceTextCharacters: cache.declarationSourceTextCharacters,
    defaultLibraryEntries: cache.defaultLibraryEntries,
    defaultLibrarySourceTextCharacters: cache.defaultLibrarySourceTextCharacters,
    externalDeclarationEntries: cache.externalDeclarationEntries,
    externalDeclarationSourceTextCharacters: cache.externalDeclarationSourceTextCharacters,
    parseOptions: cache.parseOptions,
    duplicateParseOptionSets: cache.duplicateParseOptionSets,
    hits: cache.hits,
    hitSourceTextCharacters: cache.hitSourceTextCharacters,
    misses: cache.misses,
    writes: cache.writes,
    writeSourceTextCharacters: cache.writeSourceTextCharacters,
    supersededRevisionEvictions: cache.supersededRevisionEvictions,
    supersededRevisionEvictedSourceTextCharacters: cache.supersededRevisionEvictedSourceTextCharacters,
    capacityEvictions: cache.capacityEvictions,
    capacityEvictedSourceTextCharacters: cache.capacityEvictedSourceTextCharacters,
    bypasses: cache.bypasses,
    cacheableNodeModuleReads: cache.cacheableNodeModuleReads,
    cacheableExternalDeclarationReads: cache.cacheableExternalDeclarationReads,
    bypassFreshSourceFileReads: cache.bypassFreshSourceFileReads,
    bypassProjectSourceReads: cache.bypassProjectSourceReads,
    bypassExternalSourceReads: cache.bypassExternalSourceReads,
    clearOperations: cache.clearOperations,
    clearedEntries: cache.clearedEntries,
    clearedSourceTextCharacters: cache.clearedSourceTextCharacters,
    clearedNodeModuleEntries: cache.clearedNodeModuleEntries,
    clearedNodeModuleSourceTextCharacters: cache.clearedNodeModuleSourceTextCharacters,
    clearedDeclarationEntries: cache.clearedDeclarationEntries,
    clearedDeclarationSourceTextCharacters: cache.clearedDeclarationSourceTextCharacters,
    clearedDefaultLibraryEntries: cache.clearedDefaultLibraryEntries,
    clearedDefaultLibrarySourceTextCharacters: cache.clearedDefaultLibrarySourceTextCharacters,
    clearedExternalDeclarationEntries: cache.clearedExternalDeclarationEntries,
    clearedExternalDeclarationSourceTextCharacters: cache.clearedExternalDeclarationSourceTextCharacters,
    lastClearPolicy: cache.lastClearPolicy,
    cacheScope: 'process',
    counterScope: 'process-lifetime',
    cachedSourcePolicy: 'dependency-and-library-files',
    clearPolicies: SEMANTIC_TYPE_SYSTEM_DEPENDENCY_CACHE_CLEAR_POLICIES,
    dominantSourceTextBucket: clearSuggestion.bucket,
    suggestedClearPolicy: clearSuggestion.policy,
    suggestedClearSourceTextCharacters: clearSuggestion.sourceTextCharacters,
    largestEntries: cache.largestEntries,
    clearAction: 'clear-analysis-cache-type-system-dependency-cache-clear-policy',
    summary:
      `TypeSystemProject dependency source-file cache retains ${cache.entries} process-local source file(s) ` +
      `across ${cache.distinctCanonicalPaths} canonical path(s) with ${cache.sourceTextCharacters} source-text character(s) ` +
      `(limits: ${cache.entryLimit} entries, ${cache.sourceTextCharacterLimit} source-text characters); ` +
      `lifetime counters are ${cache.hits} hit(s), ${cache.misses} miss(es), ${cache.writes} write(s), ` +
      `${cache.hitSourceTextCharacters} hit source-text character(s), ${cache.writeSourceTextCharacters} write source-text character(s), ` +
      `${cache.supersededRevisionEvictions} superseded-revision eviction(s), ${cache.capacityEvictions} capacity eviction(s), ` +
      `${cache.bypasses} bypass(es), ${cache.clearOperations} clear operation(s), ` +
      `${cache.clearedEntries} cleared source file(s), and ${cache.duplicateCanonicalPathEntries} duplicate parse-option entry(s). ` +
      `Suggested clear policy is '${clearSuggestion.policy}' from bucket '${clearSuggestion.bucket}'.`,
  };
}

function typeSystemDependencyCacheClearResultFields(
  cleared: TypeSystemCompilerHostSourceFileCacheClearSummary,
): Pick<
  SemanticRuntimeAnalysisCacheClearResult,
  | 'clearedTypeSystemDependencySourceFiles'
  | 'clearedTypeSystemDependencySourceTextCharacters'
  | 'clearedTypeSystemDependencyNodeModuleSourceFiles'
  | 'clearedTypeSystemDependencyNodeModuleSourceTextCharacters'
  | 'clearedTypeSystemDependencyDeclarationSourceFiles'
  | 'clearedTypeSystemDependencyDeclarationSourceTextCharacters'
  | 'clearedTypeSystemDependencyDefaultLibrarySourceFiles'
  | 'clearedTypeSystemDependencyDefaultLibrarySourceTextCharacters'
  | 'clearedTypeSystemDependencyExternalDeclarationSourceFiles'
  | 'clearedTypeSystemDependencyExternalDeclarationSourceTextCharacters'
> {
  return {
    clearedTypeSystemDependencySourceFiles: cleared.entries,
    clearedTypeSystemDependencySourceTextCharacters: cleared.sourceTextCharacters,
    clearedTypeSystemDependencyNodeModuleSourceFiles: cleared.nodeModuleEntries,
    clearedTypeSystemDependencyNodeModuleSourceTextCharacters: cleared.nodeModuleSourceTextCharacters,
    clearedTypeSystemDependencyDeclarationSourceFiles: cleared.declarationEntries,
    clearedTypeSystemDependencyDeclarationSourceTextCharacters: cleared.declarationSourceTextCharacters,
    clearedTypeSystemDependencyDefaultLibrarySourceFiles: cleared.defaultLibraryEntries,
    clearedTypeSystemDependencyDefaultLibrarySourceTextCharacters: cleared.defaultLibrarySourceTextCharacters,
    clearedTypeSystemDependencyExternalDeclarationSourceFiles: cleared.externalDeclarationEntries,
    clearedTypeSystemDependencyExternalDeclarationSourceTextCharacters: cleared.externalDeclarationSourceTextCharacters,
  };
}

function typeSystemDependencyCacheClearFields(
  cleared: SemanticRuntimeProcessTypeSystemCacheClearResult,
): Pick<
  SemanticRuntimeAnalysisCacheClearResult,
  | 'clearedTypeSystemDependencySourceFiles'
  | 'clearedTypeSystemDependencySourceTextCharacters'
  | 'clearedTypeSystemDependencyNodeModuleSourceFiles'
  | 'clearedTypeSystemDependencyNodeModuleSourceTextCharacters'
  | 'clearedTypeSystemDependencyDeclarationSourceFiles'
  | 'clearedTypeSystemDependencyDeclarationSourceTextCharacters'
  | 'clearedTypeSystemDependencyDefaultLibrarySourceFiles'
  | 'clearedTypeSystemDependencyDefaultLibrarySourceTextCharacters'
  | 'clearedTypeSystemDependencyExternalDeclarationSourceFiles'
  | 'clearedTypeSystemDependencyExternalDeclarationSourceTextCharacters'
> {
  return {
    clearedTypeSystemDependencySourceFiles: cleared.clearedTypeSystemDependencySourceFiles,
    clearedTypeSystemDependencySourceTextCharacters: cleared.clearedTypeSystemDependencySourceTextCharacters,
    clearedTypeSystemDependencyNodeModuleSourceFiles: cleared.clearedTypeSystemDependencyNodeModuleSourceFiles,
    clearedTypeSystemDependencyNodeModuleSourceTextCharacters:
      cleared.clearedTypeSystemDependencyNodeModuleSourceTextCharacters,
    clearedTypeSystemDependencyDeclarationSourceFiles: cleared.clearedTypeSystemDependencyDeclarationSourceFiles,
    clearedTypeSystemDependencyDeclarationSourceTextCharacters:
      cleared.clearedTypeSystemDependencyDeclarationSourceTextCharacters,
    clearedTypeSystemDependencyDefaultLibrarySourceFiles:
      cleared.clearedTypeSystemDependencyDefaultLibrarySourceFiles,
    clearedTypeSystemDependencyDefaultLibrarySourceTextCharacters:
      cleared.clearedTypeSystemDependencyDefaultLibrarySourceTextCharacters,
    clearedTypeSystemDependencyExternalDeclarationSourceFiles:
      cleared.clearedTypeSystemDependencyExternalDeclarationSourceFiles,
    clearedTypeSystemDependencyExternalDeclarationSourceTextCharacters:
      cleared.clearedTypeSystemDependencyExternalDeclarationSourceTextCharacters,
  };
}

function typeSystemDependencyCacheClearSuggestion(cache: {
  readonly entries: number;
  readonly nodeModuleSourceTextCharacters: number;
  readonly defaultLibrarySourceTextCharacters: number;
  readonly externalDeclarationSourceTextCharacters: number;
}): {
  readonly bucket: SemanticTypeSystemDependencyCacheSourceBucket;
  readonly policy: SemanticTypeSystemDependencyCacheClearPolicy;
  readonly sourceTextCharacters: number;
} {
  if (cache.entries === 0) {
    return {
      bucket: 'none',
      policy: 'preserve',
      sourceTextCharacters: 0,
    };
  }
  const nonDefaultNodeModuleCharacters = Math.max(
    0,
    cache.nodeModuleSourceTextCharacters - cache.defaultLibrarySourceTextCharacters,
  );
  const buckets: readonly {
    readonly bucket: SemanticTypeSystemDependencyCacheSourceBucket;
    readonly policy: SemanticTypeSystemDependencyCacheClearPolicy;
    readonly sourceTextCharacters: number;
  }[] = [
    {
      bucket: 'default-libraries',
      policy: 'default-libraries',
      sourceTextCharacters: cache.defaultLibrarySourceTextCharacters,
    },
    {
      bucket: 'external-declarations',
      policy: 'external-declarations',
      sourceTextCharacters: cache.externalDeclarationSourceTextCharacters,
    },
    {
      bucket: 'node-modules',
      policy: 'node-modules',
      sourceTextCharacters: nonDefaultNodeModuleCharacters,
    },
  ];
  const largest = buckets.reduce((selected, candidate) =>
    candidate.sourceTextCharacters > selected.sourceTextCharacters ? candidate : selected
  );
  return largest.sourceTextCharacters === 0
    ? {
      bucket: 'none',
      policy: 'preserve',
      sourceTextCharacters: 0,
    }
    : largest;
}

function normalizeTypeSystemDependencyCacheClearPolicy(
  value: SemanticTypeSystemDependencyCacheClearPolicy | string | null | undefined,
): SemanticTypeSystemDependencyCacheClearPolicy {
  return SEMANTIC_TYPE_SYSTEM_DEPENDENCY_CACHE_CLEAR_POLICIES.includes(value as SemanticTypeSystemDependencyCacheClearPolicy)
    ? value as SemanticTypeSystemDependencyCacheClearPolicy
    : 'preserve';
}

function normalizeCacheOverviewRowLimit(value: number | null | undefined): number {
  if (value == null) {
    return 8;
  }
  if (!Number.isFinite(value)) {
    return 8;
  }
  return Math.max(0, Math.floor(value));
}

function normalizeCacheOverviewCachedAppLimit(value: number | null | undefined): number {
  if (value == null || !Number.isFinite(value)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.max(0, Math.floor(value));
}

function trimTypeSystemProgramSourceFileGroups(
  rows: readonly SemanticRuntimeTypeSystemProgramSourceFileGroupStats[],
  rowLimit: number,
): readonly SemanticRuntimeTypeSystemProgramSourceFileGroupStats[] {
  return rowLimit <= 0 ? [] : rows.slice(0, rowLimit);
}

function trimKernelDensitySnapshot(
  snapshot: SemanticRuntimeKernelCountSnapshot | SemanticRuntimeKernelDensitySnapshot,
  rowLimit: number,
): SemanticRuntimeKernelCountSnapshot | SemanticRuntimeKernelDensitySnapshot {
  if (!('recordKinds' in snapshot)) {
    return snapshot;
  }
  return {
    ...snapshot,
    recordKinds: trimCountRows(snapshot.recordKinds, rowLimit),
    addressKinds: trimCountRows(snapshot.addressKinds, rowLimit),
    sourceSpanRoles: trimCountRows(snapshot.sourceSpanRoles, rowLimit),
    sourceFileRoles: trimCountRows(snapshot.sourceFileRoles, rowLimit),
    identityKinds: trimCountRows(snapshot.identityKinds, rowLimit),
    productKinds: trimCountRows(snapshot.productKinds, rowLimit),
    productDetailKinds: trimCountRows(snapshot.productDetailKinds, rowLimit),
    hotDetailKinds: trimCountRows(snapshot.hotDetailKinds, rowLimit),
    claimPredicates: trimCountRows(snapshot.claimPredicates, rowLimit),
    openSeamKinds: trimCountRows(snapshot.openSeamKinds, rowLimit),
    recordKindHandleCharacters: trimCountRows(snapshot.recordKindHandleCharacters, rowLimit),
    productKindHandleCharacters: trimCountRows(snapshot.productKindHandleCharacters, rowLimit),
    sourceSpanRoleHandleCharacters: trimCountRows(snapshot.sourceSpanRoleHandleCharacters, rowLimit),
    sidecarIndexes: rowLimit === 0 ? [] : snapshot.sidecarIndexes.slice(0, rowLimit),
    ...(snapshot.productDetailDensity == null
      ? {}
      : { productDetailDensity: trimDetailDensityRows(snapshot.productDetailDensity, rowLimit) }),
    ...(snapshot.hotDetailDensity == null
      ? {}
      : { hotDetailDensity: trimDetailDensityRows(snapshot.hotDetailDensity, rowLimit) }),
  };
}

function trimCountRows(
  rows: readonly SemanticRuntimeCountRow[],
  rowLimit: number,
): readonly SemanticRuntimeCountRow[] {
  return rowLimit === 0 ? [] : rows.slice(0, rowLimit);
}

function trimDetailDensityRows(
  rows: readonly SemanticRuntimeDetailDensityRow[],
  rowLimit: number,
): readonly SemanticRuntimeDetailDensityRow[] {
  if (rowLimit === 0) {
    return [];
  }
  return rows.slice(0, rowLimit).map((row) => ({
    ...row,
    objectKinds: trimCountRows(row.objectKinds, rowLimit),
    constructors: trimCountRows(row.constructors, rowLimit),
    directArrayFields: trimCountRows(row.directArrayFields, rowLimit),
    directStringFields: trimCountRows(row.directStringFields, rowLimit),
    directNonHandleStringFields: trimCountRows(row.directNonHandleStringFields, rowLimit),
    directKernelHandleFields: trimCountRows(row.directKernelHandleFields, rowLimit),
    directKernelHandleKinds: trimCountRows(row.directKernelHandleKinds, rowLimit),
    directKernelHandleKindCharacters: trimCountRows(row.directKernelHandleKindCharacters, rowLimit),
    directNonEnvelopeKernelHandleFields: trimCountRows(row.directNonEnvelopeKernelHandleFields, rowLimit),
    directNonEnvelopeKernelHandleKinds: trimCountRows(row.directNonEnvelopeKernelHandleKinds, rowLimit),
    directNonEnvelopeKernelHandleKindCharacters: trimCountRows(row.directNonEnvelopeKernelHandleKindCharacters, rowLimit),
    directEnvelopeHandleEchoFields: trimCountRows(row.directEnvelopeHandleEchoFields, rowLimit),
    directEnvelopeHandleEchoKinds: trimCountRows(row.directEnvelopeHandleEchoKinds, rowLimit),
    directEnvelopeHandleEchoKindCharacters: trimCountRows(row.directEnvelopeHandleEchoKindCharacters, rowLimit),
    directLocalKeyFields: trimCountRows(row.directLocalKeyFields, rowLimit),
  }));
}

function queryClaimProfileSummaryForCacheOverview(
  inquiryProfile: SemanticRuntimeInquiryProfile,
  queryClaims: QueryClaimGraph,
  rowLimit: number,
  includeRows: boolean,
  transactionToken?: object,
): SemanticRuntimeCachedAppQueryClaimProfileSummary {
  const inspection = queryClaims.inspect(includeRows ? rowLimit : null, transactionToken);
  return {
    inquiryProfile,
    queryClaims: inspection.snapshot,
    ...(inspection.recentRecords == null ? {} : { queryClaimRows: inspection.recentRecords }),
  };
}

interface SemanticRuntimePhaseTimingLike {
  readonly name: string;
  readonly milliseconds: number;
  readonly itemCount?: number;
  readonly memory?: {
    readonly delta: SemanticRuntimeMemoryDelta;
  };
  readonly kernel?: SemanticRuntimePhaseKernelLike;
}

type SemanticRuntimePhaseKernelLike =
  | {
    readonly before: SemanticRuntimeKernelCountSnapshot | SemanticRuntimeKernelDensitySnapshot;
    readonly after: SemanticRuntimeKernelCountSnapshot | SemanticRuntimeKernelDensitySnapshot;
    readonly delta: SemanticRuntimeKernelCountSnapshot;
    readonly recordKinds?: readonly SemanticRuntimeCountRow[];
    readonly sourceSpanRoles?: readonly SemanticRuntimeCountRow[];
    readonly productKinds?: readonly SemanticRuntimeCountRow[];
    readonly productDetailKinds?: readonly SemanticRuntimeCountRow[];
    readonly hotDetailKinds?: readonly SemanticRuntimeCountRow[];
    readonly productDetailDensityDelta?: readonly SemanticRuntimeDetailDensityRow[];
    readonly hotDetailDensityDelta?: readonly SemanticRuntimeDetailDensityRow[];
  }
  | SemanticRuntimeAggregatedPhaseKernel;

function semanticRuntimePhaseTimingSummaries(
  phases: readonly SemanticRuntimePhaseTimingLike[],
  rowLimit: number,
): readonly SemanticRuntimePhaseTimingSummary[] {
  return phases
    .map((phase): SemanticRuntimePhaseTimingSummary => ({
      name: phase.name,
      milliseconds: roundMilliseconds(phase.milliseconds),
      ...(phase.itemCount == null ? {} : { itemCount: phase.itemCount }),
      ...(phase.memory?.delta == null ? {} : { memory: phase.memory.delta }),
      ...(phase.kernel?.delta == null ? {} : { kernel: semanticRuntimePhaseKernelSummary(phase, rowLimit) }),
    }))
    .sort((left, right) => right.milliseconds - left.milliseconds || left.name.localeCompare(right.name))
    .slice(0, rowLimit);
}

function semanticRuntimeAggregatedPhaseTimingSummaries(
  phases: readonly SemanticRuntimePhaseTimingLike[],
  rowLimit: number,
): readonly SemanticRuntimePhaseTimingSummary[] {
  const totals = new Map<string, {
    name: string;
    milliseconds: number;
    itemCount: number;
    memory?: { delta: SemanticRuntimeMemoryDelta };
    kernel?: SemanticRuntimeAggregatedPhaseKernel;
  }>();
  for (const phase of phases) {
    const total = totals.get(phase.name) ?? {
      name: phase.name,
      milliseconds: 0,
      itemCount: 0,
    };
    total.milliseconds += phase.milliseconds;
    total.itemCount += phase.itemCount ?? 1;
    if (phase.memory?.delta != null) {
      total.memory = { delta: sumSemanticRuntimeMemoryDeltas(total.memory?.delta ?? null, phase.memory.delta) };
    }
    if (phase.kernel?.delta != null) {
      total.kernel = addSemanticRuntimeAggregatedPhaseKernel(total.kernel ?? null, phase, rowLimit);
    }
    totals.set(phase.name, total);
  }
  return semanticRuntimePhaseTimingSummaries([...totals.values()], rowLimit);
}

function semanticRuntimeTemplateRuntimePhaseTimingSummaries(
  emission: AureliaAppWorldProjectEmission,
  rowLimit: number,
): readonly SemanticRuntimePhaseTimingSummary[] {
  const totals = new Map<string, {
    name: string;
    milliseconds: number;
    itemCount: number;
    memory?: { delta: SemanticRuntimeMemoryDelta };
    kernel?: SemanticRuntimeAggregatedPhaseKernel;
  }>();
  for (const resource of [
    ...emission.templates.resources,
    ...emission.templates.authoringResources,
  ]) {
    for (const phase of resource.runtimeAnalysis.profile.phases) {
      const total = totals.get(phase.name) ?? {
        name: phase.name,
        milliseconds: 0,
        itemCount: 0,
      };
      total.milliseconds += phase.milliseconds;
      total.itemCount += 1;
      if (phase.memory?.delta != null) {
        total.memory = { delta: sumSemanticRuntimeMemoryDeltas(total.memory?.delta ?? null, phase.memory.delta) };
      }
      if (phase.kernel?.delta != null) {
        total.kernel = addSemanticRuntimeAggregatedPhaseKernel(total.kernel ?? null, phase, rowLimit);
      }
      totals.set(phase.name, total);
    }
  }
  return semanticRuntimePhaseTimingSummaries([...totals.values()], rowLimit);
}

interface SemanticRuntimeAggregatedPhaseKernel {
  delta: SemanticRuntimeKernelCountSnapshot;
  readonly recordKinds: Map<string, number>;
  readonly productKinds: Map<string, number>;
  readonly productDetailKinds: Map<string, number>;
  readonly hotDetailKinds: Map<string, number>;
  readonly sourceSpanRoles: Map<string, number>;
  readonly productDetailDensity: Map<string, SemanticRuntimeDetailDensityRow>;
  readonly hotDetailDensity: Map<string, SemanticRuntimeDetailDensityRow>;
}

function addSemanticRuntimeAggregatedPhaseKernel(
  current: SemanticRuntimeAggregatedPhaseKernel | null,
  phase: SemanticRuntimePhaseTimingLike,
  rowLimit: number,
): SemanticRuntimeAggregatedPhaseKernel {
  const kernel = phase.kernel;
  if (kernel == null) {
    throw new Error('Cannot aggregate phase kernel without kernel profile.');
  }
  const aggregate = current ?? {
    delta: emptySemanticRuntimeKernelCountSnapshot(),
    recordKinds: new Map<string, number>(),
    productKinds: new Map<string, number>(),
    productDetailKinds: new Map<string, number>(),
    hotDetailKinds: new Map<string, number>(),
    sourceSpanRoles: new Map<string, number>(),
    productDetailDensity: new Map<string, SemanticRuntimeDetailDensityRow>(),
    hotDetailDensity: new Map<string, SemanticRuntimeDetailDensityRow>(),
  };
  aggregate.delta = sumSemanticRuntimeKernelCountSnapshots(aggregate.delta, kernel.delta);
  if (rowLimit > 0) {
    addSemanticRuntimeCountRows(aggregate.recordKinds, phaseKernelDiffRows(phase, 'recordKinds'));
    addSemanticRuntimeCountRows(aggregate.productKinds, phaseKernelDiffRows(phase, 'productKinds'));
    addSemanticRuntimeCountRows(aggregate.productDetailKinds, phaseKernelDiffRows(phase, 'productDetailKinds'));
    addSemanticRuntimeCountRows(aggregate.hotDetailKinds, phaseKernelDiffRows(phase, 'hotDetailKinds'));
    addSemanticRuntimeCountRows(aggregate.sourceSpanRoles, phaseKernelDiffRows(phase, 'sourceSpanRoles'));
    addSemanticRuntimeDetailDensityRows(aggregate.productDetailDensity, phaseKernelDetailDensityRows(phase, 'productDetailDensity'));
    addSemanticRuntimeDetailDensityRows(aggregate.hotDetailDensity, phaseKernelDetailDensityRows(phase, 'hotDetailDensity'));
  }
  return aggregate;
}

function semanticRuntimePhaseKernelSummary(
  phase: SemanticRuntimePhaseTimingLike,
  rowLimit: number,
): NonNullable<SemanticRuntimePhaseTimingSummary['kernel']> {
  const kernel = phase.kernel;
  if (kernel == null) {
    throw new Error('Cannot summarize phase kernel without kernel profile.');
  }
  if (isSemanticRuntimeAggregatedPhaseKernel(kernel)) {
    return {
      ...kernel.delta,
      ...countRowSummary('recordKinds', kernel.recordKinds, rowLimit),
      ...countRowSummary('productKinds', kernel.productKinds, rowLimit),
      ...countRowSummary('productDetailKinds', kernel.productDetailKinds, rowLimit),
      ...countRowSummary('hotDetailKinds', kernel.hotDetailKinds, rowLimit),
      ...countRowSummary('sourceSpanRoles', kernel.sourceSpanRoles, rowLimit),
      ...detailDensitySummary('productDetailDensity', kernel.productDetailDensity, rowLimit),
      ...detailDensitySummary('hotDetailDensity', kernel.hotDetailDensity, rowLimit),
    };
  }
  return {
    ...kernel.delta,
    ...countRowsWhenPresent('recordKinds', phaseKernelDiffRows(phase, 'recordKinds'), rowLimit),
    ...countRowsWhenPresent('productKinds', phaseKernelDiffRows(phase, 'productKinds'), rowLimit),
    ...countRowsWhenPresent('productDetailKinds', phaseKernelDiffRows(phase, 'productDetailKinds'), rowLimit),
    ...countRowsWhenPresent('hotDetailKinds', phaseKernelDiffRows(phase, 'hotDetailKinds'), rowLimit),
    ...countRowsWhenPresent('sourceSpanRoles', phaseKernelDiffRows(phase, 'sourceSpanRoles'), rowLimit),
    ...detailDensityRowsWhenPresent('productDetailDensity', phaseKernelDetailDensityRows(phase, 'productDetailDensity'), rowLimit),
    ...detailDensityRowsWhenPresent('hotDetailDensity', phaseKernelDetailDensityRows(phase, 'hotDetailDensity'), rowLimit),
  };
}

function isSemanticRuntimeAggregatedPhaseKernel(
  kernel: SemanticRuntimePhaseKernelLike | null | undefined,
): kernel is SemanticRuntimeAggregatedPhaseKernel {
  return kernel != null && 'recordKinds' in kernel && kernel.recordKinds instanceof Map;
}

function phaseKernelDiffRows(
  phase: SemanticRuntimePhaseTimingLike,
  field: 'recordKinds' | 'productKinds' | 'productDetailKinds' | 'hotDetailKinds' | 'sourceSpanRoles',
): readonly SemanticRuntimeCountRow[] {
  const kernel = phase.kernel;
  if (kernel != null && !isSemanticRuntimeAggregatedPhaseKernel(kernel) && Array.isArray(kernel[field])) {
    return kernel[field];
  }
  if (
    kernel == null
    || isSemanticRuntimeAggregatedPhaseKernel(kernel)
    || !isSemanticRuntimeKernelDensitySnapshot(kernel.before)
    || !isSemanticRuntimeKernelDensitySnapshot(kernel.after)
  ) {
    return [];
  }
  return diffSemanticRuntimeCountRows(kernel.after[field], kernel.before[field]);
}

function phaseKernelDetailDensityRows(
  phase: SemanticRuntimePhaseTimingLike,
  field: 'productDetailDensity' | 'hotDetailDensity',
): readonly SemanticRuntimeDetailDensityRow[] {
  const kernel = phase.kernel;
  if (
    kernel == null
    || isSemanticRuntimeAggregatedPhaseKernel(kernel)
    || !isSemanticRuntimeKernelDensitySnapshot(kernel.before)
    || !isSemanticRuntimeKernelDensitySnapshot(kernel.after)
  ) {
    if (
      kernel != null
      && !isSemanticRuntimeAggregatedPhaseKernel(kernel)
    ) {
      return field === 'productDetailDensity'
        ? kernel.productDetailDensityDelta ?? []
        : kernel.hotDetailDensityDelta ?? [];
    }
    return [];
  }
  const deltaRows = field === 'productDetailDensity'
    ? kernel.productDetailDensityDelta
    : kernel.hotDetailDensityDelta;
  return deltaRows ?? diffSemanticRuntimeDetailDensityRows(kernel.after[field], kernel.before[field]);
}

function isSemanticRuntimeKernelDensitySnapshot(
  snapshot: SemanticRuntimeKernelCountSnapshot | SemanticRuntimeKernelDensitySnapshot,
): snapshot is SemanticRuntimeKernelDensitySnapshot {
  return 'recordKinds' in snapshot;
}

function countRowsWhenPresent<TKey extends 'recordKinds' | 'productKinds' | 'productDetailKinds' | 'hotDetailKinds' | 'sourceSpanRoles'>(
  key: TKey,
  rows: readonly SemanticRuntimeCountRow[],
  rowLimit: number,
): Pick<NonNullable<SemanticRuntimePhaseTimingSummary['kernel']>, TKey> | {} {
  const trimmed = trimCountRows(rows, rowLimit);
  return trimmed.length === 0 ? {} : { [key]: trimmed } as Pick<NonNullable<SemanticRuntimePhaseTimingSummary['kernel']>, TKey>;
}

function countRowSummary<TKey extends 'recordKinds' | 'productKinds' | 'productDetailKinds' | 'hotDetailKinds' | 'sourceSpanRoles'>(
  key: TKey,
  rows: ReadonlyMap<string, number>,
  rowLimit: number,
): Pick<NonNullable<SemanticRuntimePhaseTimingSummary['kernel']>, TKey> | {} {
  return countRowsWhenPresent(key, sortedSemanticRuntimeCountRows(rows), rowLimit);
}

function detailDensityRowsWhenPresent<TKey extends 'productDetailDensity' | 'hotDetailDensity'>(
  key: TKey,
  rows: readonly SemanticRuntimeDetailDensityRow[],
  rowLimit: number,
): Pick<NonNullable<SemanticRuntimePhaseTimingSummary['kernel']>, TKey> | {} {
  const trimmed = trimDetailDensityRows(rows, rowLimit);
  return trimmed.length === 0 ? {} : { [key]: trimmed } as Pick<NonNullable<SemanticRuntimePhaseTimingSummary['kernel']>, TKey>;
}

function detailDensitySummary<TKey extends 'productDetailDensity' | 'hotDetailDensity'>(
  key: TKey,
  rows: ReadonlyMap<string, SemanticRuntimeDetailDensityRow>,
  rowLimit: number,
): Pick<NonNullable<SemanticRuntimePhaseTimingSummary['kernel']>, TKey> | {} {
  return detailDensityRowsWhenPresent(key, [...rows.values()], rowLimit);
}

function addSemanticRuntimeCountRows(
  target: Map<string, number>,
  rows: readonly SemanticRuntimeCountRow[],
): void {
  for (const row of rows) {
    target.set(row.key, (target.get(row.key) ?? 0) + row.count);
  }
}

function addSemanticRuntimeDetailDensityRows(
  target: Map<string, SemanticRuntimeDetailDensityRow>,
  rows: readonly SemanticRuntimeDetailDensityRow[],
): void {
  for (const row of diffSemanticRuntimeDetailDensityRows([...target.values(), ...rows], [])) {
    target.set(row.detailKind, row);
  }
}

function sortedSemanticRuntimeCountRows(
  rows: ReadonlyMap<string, number>,
): readonly SemanticRuntimeCountRow[] {
  return [...rows.entries()]
    .filter(([, count]) => count !== 0)
    .map(([key, count]) => ({ key, count }))
    .sort((left, right) => Math.abs(right.count) - Math.abs(left.count) || left.key.localeCompare(right.key));
}

function emptySemanticRuntimeKernelCountSnapshot(): SemanticRuntimeKernelCountSnapshot {
  return {
    totalRecords: 0,
    addresses: 0,
    identities: 0,
    evidence: 0,
    provenance: 0,
    claims: 0,
    openSeams: 0,
    products: 0,
    materializations: 0,
    productDetails: 0,
    hotDetails: 0,
    handleCharacters: 0,
  };
}

function sumSemanticRuntimeKernelCountSnapshots(
  left: SemanticRuntimeKernelCountSnapshot,
  right: SemanticRuntimeKernelCountSnapshot,
): SemanticRuntimeKernelCountSnapshot {
  return {
    totalRecords: left.totalRecords + right.totalRecords,
    addresses: left.addresses + right.addresses,
    identities: left.identities + right.identities,
    evidence: left.evidence + right.evidence,
    provenance: left.provenance + right.provenance,
    claims: left.claims + right.claims,
    openSeams: left.openSeams + right.openSeams,
    products: left.products + right.products,
    materializations: left.materializations + right.materializations,
    productDetails: left.productDetails + right.productDetails,
    hotDetails: left.hotDetails + right.hotDetails,
    handleCharacters: left.handleCharacters + right.handleCharacters,
  };
}

function semanticRuntimeTemplateExpressionTypeCacheSummary(
  emission: AureliaAppWorldProjectEmission,
): CheckerExpressionTypeEvaluationCacheStats | null {
  const caches = [
    ...emission.templates.resources,
    ...emission.templates.authoringResources,
  ].map((resource) => resource.runtimeAnalysis.profile.expressionTypeCache);
  if (caches.length === 0) {
    return null;
  }
  const aggregate = {
    entries: 0,
    hits: 0,
    misses: 0,
    stale: 0,
    writes: 0,
    entriesByBucket: new Map<string, number>(),
    hitsByBucket: new Map<string, number>(),
    missesByBucket: new Map<string, number>(),
    staleByBucket: new Map<string, number>(),
    writesByBucket: new Map<string, number>(),
  };
  for (const cache of caches) {
    aggregate.entries += cache.entries;
    aggregate.hits += cache.hits;
    aggregate.misses += cache.misses;
    aggregate.stale += cache.stale;
    aggregate.writes += cache.writes;
    addCountRecordToMap(aggregate.entriesByBucket, cache.entriesByBucket);
    addCountRecordToMap(aggregate.hitsByBucket, cache.hitsByBucket);
    addCountRecordToMap(aggregate.missesByBucket, cache.missesByBucket);
    addCountRecordToMap(aggregate.staleByBucket, cache.staleByBucket);
    addCountRecordToMap(aggregate.writesByBucket, cache.writesByBucket);
  }
  return {
    entries: aggregate.entries,
    hits: aggregate.hits,
    misses: aggregate.misses,
    stale: aggregate.stale,
    writes: aggregate.writes,
    entriesByBucket: countMapToRecord(aggregate.entriesByBucket),
    hitsByBucket: countMapToRecord(aggregate.hitsByBucket),
    missesByBucket: countMapToRecord(aggregate.missesByBucket),
    staleByBucket: countMapToRecord(aggregate.staleByBucket),
    writesByBucket: countMapToRecord(aggregate.writesByBucket),
  };
}

function addCountRecordToMap(target: Map<string, number>, source: Readonly<Record<string, number>>): void {
  for (const [key, value] of Object.entries(source)) {
    target.set(key, (target.get(key) ?? 0) + value);
  }
}

function countMapToRecord(source: Map<string, number>): Readonly<Record<string, number>> {
  return Object.fromEntries([...source.entries()].sort(([left], [right]) => left.localeCompare(right)));
}

function withAnswerAppAnalysisShape<TValue>(
  result: SemanticRuntimeAnswer<TValue>,
  analysisDepth: SemanticAppAnalysisDepth,
  applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy,
  templateAnalysisBreadth: SemanticTemplateAnalysisBreadth,
): SemanticRuntimeAnswer<TValue> {
  return {
    ...result,
    analysisDepth,
    applicationEntrypointPolicy,
    templateAnalysisBreadth,
  };
}

function sumSemanticRuntimeMemoryDeltas(
  left: SemanticRuntimeMemoryDelta | null,
  right: SemanticRuntimeMemoryDelta,
): SemanticRuntimeMemoryDelta {
  return {
    rssBytes: (left?.rssBytes ?? 0) + right.rssBytes,
    heapTotalBytes: (left?.heapTotalBytes ?? 0) + right.heapTotalBytes,
    heapUsedBytes: (left?.heapUsedBytes ?? 0) + right.heapUsedBytes,
    externalBytes: (left?.externalBytes ?? 0) + right.externalBytes,
    arrayBuffersBytes: (left?.arrayBuffersBytes ?? 0) + right.arrayBuffersBytes,
    rssOtherBytes: (left?.rssOtherBytes ?? 0) + right.rssOtherBytes,
    v8HeapPhysicalBytes: (left?.v8HeapPhysicalBytes ?? 0) + right.v8HeapPhysicalBytes,
    v8HeapAvailableBytes: (left?.v8HeapAvailableBytes ?? 0) + right.v8HeapAvailableBytes,
    v8MallocedMemoryBytes: (left?.v8MallocedMemoryBytes ?? 0) + right.v8MallocedMemoryBytes,
    v8PeakMallocedMemoryBytes: (left?.v8PeakMallocedMemoryBytes ?? 0) + right.v8PeakMallocedMemoryBytes,
    v8ExternalMemoryBytes: (left?.v8ExternalMemoryBytes ?? 0) + right.v8ExternalMemoryBytes,
    v8NativeContextCount: (left?.v8NativeContextCount ?? 0) + right.v8NativeContextCount,
    v8DetachedContextCount: (left?.v8DetachedContextCount ?? 0) + right.v8DetachedContextCount,
  };
}

function roundMilliseconds(value: number): number {
  return Math.round(value * 10) / 10;
}

function appCacheKey(plan: SemanticAppOpenPlan): string {
  return JSON.stringify([
    plan.project.projectKey,
    plan.project.inputGeneration.revision,
    plan.frameworkProfile ?? plan.project.projectConfiguration.frameworkProfile,
    plan.analysisDepth,
    plan.applicationEntrypointPolicy,
    plan.templateAnalysisBreadth,
    plan.includeAuthoringTemplates,
    plan.includeCompilerOccurrencePrecedents,
    plan.authoringTemplateSourceFiles,
    plan.authoringTemplateLimit,
    plan.nominatedEntry?.identityKey ?? null,
    plan.conventionTransformAdmissionsIdentityKey,
  ]);
}

function normalizeAuthoringTemplateLimit(value: number | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  return Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function normalizeAuthoringTemplateSourceFiles(value: readonly string[] | null | undefined): readonly string[] {
  if (value == null) {
    return [];
  }
  return [...new Set(value
    .map((fileName) => fileName.trim().replace(/\\/g, '/'))
    .filter((fileName) => fileName.length > 0))]
    .sort();
}

function normalizeSourceFilePathOption(value: string | null | undefined): string | null {
  const [path] = normalizeAuthoringTemplateSourceFiles(value == null ? [] : [value]);
  return path ?? null;
}

function queryClaimDisposalSourceFilePath(
  project: ProjectBootFrame | null,
  request: SemanticRuntimeQueryClaimDisposeRequest,
): string | null {
  if (project == null) {
    return null;
  }
  const requested = normalizeSourceFilePathOption(request.sourceFile?.filePath ?? request.sourceFilePath);
  return requested == null ? null : canonicalProjectSourceFilePath(project, requested);
}

function canonicalizeRuntimeAppQueryRequest(
  project: ProjectBootFrame,
  request: SemanticRuntimeAppQueryRequest,
): SemanticRuntimeAppQueryRequest {
  return {
    ...request,
    ...canonicalizeAppQuerySourceFields(project, request),
    ...(request.sourceFilePath == null
      ? {}
      : { sourceFilePath: canonicalProjectSourceFilePath(project, request.sourceFilePath) }),
  };
}

// A detached runtime claim can outlive its app even with an unchanged source
// proof. Its direct or nested cursors, unlike its facts, belong to one run.
function routedPagePolicyReuseKey(
  policy: SemanticRuntimePagePolicy | null | undefined,
  cached: SemanticApp | null,
  queries: readonly SemanticAppQuery[],
): string {
  const key = semanticRuntimePagePolicyReuseKey(policy);
  if (!queries.some(query => query.kind === SemanticAppQueryKind.AppOverview
    || semanticAppQueryCatalogRow(query.kind).supportsPaging)) {
    return key;
  }
  const owner = cached?.analysisGenerationReference;
  return JSON.stringify([key, owner?.computationId, owner?.runSequence]);
}

function bindProjectQueryPage(
  project: ProjectBootFrame,
  query: SemanticAppQuery,
  policy?: SemanticRuntimePagePolicy | null,
): SemanticAppQuery {
  if (!semanticAppQueryCatalogRow(query.kind).supportsPaging) {
    return query;
  }
  return {
    ...query,
    page: bindSemanticRuntimePageInput(
      query.page,
      semanticAppQueryPageScope(
        project.projectKey,
        semanticAppProjectInputEpochKey(project.projectKey, project.inputGeneration.revision),
        query,
      ),
      policy,
    ),
  };
}

function bindRuntimeStaticQueryPage(
  workspaceKey: string,
  query: SemanticAppQuery,
  policy?: SemanticRuntimePagePolicy | null,
): SemanticAppQuery {
  if (!semanticAppQueryCatalogRow(query.kind).supportsPaging) {
    return query;
  }
  const shaped = semanticAppQueryCatalogShape(query);
  return {
    ...query,
    page: bindSemanticRuntimePageInput(
      query.page,
      {
        queryKey: `runtime-static|${semanticAppQueryKey({ ...shaped, page: undefined })}`,
        epochKey: semanticRuntimeWorkspaceEpochKey(workspaceKey),
        orderingKey: String(shaped.kind),
      },
      policy,
    ),
  };
}

function canonicalizeAppQueryForProject(
  project: ProjectBootFrame,
  query: SemanticAppQuery,
): SemanticAppQuery {
  return {
    ...query,
    ...canonicalizeAppQuerySourceFields(project, query),
  };
}

function canonicalizeOpenAppQueryForProject(
  project: ProjectBootFrame,
  query: SemanticAppQuery,
): SemanticAppQuery {
  const canonicalize = (value: string): string => canonicalOpenAppSourceFilePath(project, value);
  return {
    ...query,
    ...(query.cursor == null
      ? {}
      : { cursor: { ...query.cursor, filePath: canonicalize(query.cursor.filePath) } }),
    ...(query.sourceFile == null
      ? {}
      : { sourceFile: { ...query.sourceFile, filePath: canonicalize(query.sourceFile.filePath) } }),
    ...(query.observedDependencyLocus?.kind !== 'source-file'
      ? {}
      : {
          observedDependencyLocus: {
            ...query.observedDependencyLocus,
            sourceFile: {
              ...query.observedDependencyLocus.sourceFile,
              filePath: canonicalize(query.observedDependencyLocus.sourceFile.filePath),
            },
          },
        }),
  };
}

function canonicalOpenAppSourceFilePath(
  project: ProjectBootFrame,
  value: string,
): string {
  if (path.isAbsolute(value)) {
    return canonicalProjectSourceFilePath(project, value);
  }
  const workspaceAdmission = project.sourceOwnership.resolveWorkspacePath(value);
  if (workspaceAdmission.kind === 'resolved') {
    return workspaceAdmission.source.workspacePath;
  }
  const workspaceHostPath = path.resolve(project.workspaceRootDir, value);
  if (project.inputGeneration.host.readFile(workspaceHostPath) != null) {
    return workspaceSourcePathForHostPath(project.workspaceRootDir, workspaceHostPath);
  }
  const projectAdmission = project.sourceOwnership.resolveProjectPath(value);
  if (projectAdmission.kind === 'resolved') {
    return projectAdmission.source.workspacePath;
  }
  const projectHostPath = path.resolve(project.rootDir, value);
  if (project.inputGeneration.host.readFile(projectHostPath) != null) {
    return workspaceSourcePathForHostPath(project.workspaceRootDir, projectHostPath);
  }
  throw new Error(
    `Source file '${value}' is neither an exact workspace source nor an exact project source for open app '${project.projectKey}'.`,
  );
}

function canonicalizeAppQuerySourceFields(
  project: ProjectBootFrame,
  query: Pick<SemanticAppQuery, 'cursor' | 'sourceFile' | 'observedDependencyLocus'>,
): Pick<SemanticAppQuery, 'cursor' | 'sourceFile' | 'observedDependencyLocus'> {
  return {
    ...(query.cursor == null ? {} : { cursor: canonicalizeSourceCursorInput(project, query.cursor) }),
    ...(query.sourceFile == null ? {} : { sourceFile: canonicalizeSourceFileInput(project, query.sourceFile) }),
    ...(query.observedDependencyLocus?.kind !== 'source-file'
      ? {}
      : {
          observedDependencyLocus: {
            ...query.observedDependencyLocus,
            sourceFile: canonicalizeSourceFileInput(project, query.observedDependencyLocus.sourceFile),
          },
        }),
  };
}

function canonicalizeSourceCursorInput(
  project: ProjectBootFrame,
  cursor: SemanticRuntimeSourceCursorInput,
): SemanticRuntimeSourceCursorInput {
  return {
    ...cursor,
    filePath: canonicalProjectSourceFilePath(project, cursor.filePath),
  };
}

function canonicalizeSourceFileInput(
  project: ProjectBootFrame,
  sourceFile: SemanticRuntimeSourceFileInput,
): SemanticRuntimeSourceFileInput {
  return {
    ...sourceFile,
    filePath: canonicalProjectSourceFilePath(project, sourceFile.filePath),
  };
}

function sourceFileIsProjectTemplate(
  project: ProjectBootFrame,
  sourceFile: SemanticRuntimeSourceFileInput | null | undefined,
): boolean {
  const filePath = sourceFile?.filePath;
  if (filePath == null) return false;
  const resolution = project.sourceOwnership.resolveWorkspacePath(filePath);
  return resolution.kind === 'resolved' && resolution.source.admission.role === SourceFileRole.Template;
}

function canonicalProjectSourceFilePaths(
  project: ProjectBootFrame,
  values: readonly string[],
): readonly string[] {
  return [...new Set(values.map((value) => canonicalProjectSourceFilePath(project, value)))]
    .sort();
}

function sumProfileDisposalRecords(
  summaries: readonly SemanticRuntimeQueryClaimDisposeProfileSummary[],
): number {
  return summaries.reduce((total, summary) => total + summary.disposal.disposedRecords, 0);
}

function canonicalProjectSourceFilePath(
  project: ProjectBootFrame,
  value: string,
): string {
  const resolution = project.sourceOwnership.resolvePath(value);
  if (resolution.kind === 'resolved') {
    return resolution.source.workspacePath;
  }
  if (resolution.kind === 'ambiguous') {
    throw ambiguousProjectSourcePathError(project, value, resolution);
  }
  // Boot admissions remain the sole edit authority, but evaluator-linked templates and checker-only sources are
  // still valid read/query loci. Relative public paths have one domain here (workspace-relative); an absent
  // project-relative interpretation is intentionally not guessed. Requiring an exact readable host path keeps this
  // fallback navigable without silently promoting it into project ownership.
  const readable = readableUnownedProjectSourceIdentities(project, value, project.inputGeneration.host);
  if (readable.length === 1) {
    return readable[0]!.workspacePath;
  }
  if (readable.length > 1) {
    throw new Error(
      `Source file '${value}' has multiple exact readable interpretations in project '${project.projectKey}': `
      + readable.map((candidate) => `${candidate.workspacePath} (${candidate.bases.join('+')})`).join(', ')
      + '. Pass an absolute path.',
    );
  }
  throw new Error(
    `Source file '${value}' is neither an exact project admission nor an exact readable workspace source for project '${project.projectKey}'.`,
  );
}

function ambiguousProjectSourcePathError(
  project: ProjectBootFrame,
  value: string,
  resolution: Extract<ProjectSourcePathResolution, { readonly kind: 'ambiguous' }>,
): Error {
  return new Error(
    `Source file '${value}' is ambiguous in project '${project.projectKey}': `
    + resolution.candidates.map((candidate) =>
      `${candidate.workspacePath} (project path ${candidate.projectPath})`
    ).join(', ')
    + '. Pass an absolute path or a unique workspace-relative path.',
  );
}

function authoringTemplateSourceFilesForOpen(
  sourceFilePath: string | null,
  requestedAuthoringSourceFiles: readonly string[],
): readonly string[] {
  if (requestedAuthoringSourceFiles.length > 0) {
    return requestedAuthoringSourceFiles;
  }
  return sourceFilePath == null ? [] : [sourceFilePath];
}

function authoringTemplateSourceFileRequestSatisfied(
  existingSourceFiles: readonly string[],
  requestedSourceFiles: readonly string[],
  existingTemplateLimit: number | null,
): boolean {
  if (requestedSourceFiles.length === 0) {
    return existingSourceFiles.length === 0;
  }
  if (existingSourceFiles.length === 0) {
    return existingTemplateLimit == null;
  }
  const existing = new Set(existingSourceFiles);
  return requestedSourceFiles.every((fileName) => existing.has(fileName));
}

function authoredTemplateSourceFileRequestSatisfiedByCompilations(
  store: KernelStore,
  compilations: readonly TemplateResourceCompilationEmission[],
  definitions: readonly FullResourceDefinition[],
  requestedSourceFiles: readonly string[],
): boolean {
  if (requestedSourceFiles.length === 0) {
    return false;
  }
  const appOwnerHandles = new Set(compilations.map((compilation) => compilation.familyOwnerHandle));
  return requestedSourceFiles.every((requested) => {
    const requestedOwnerHandles = definitions.flatMap((definition) => {
      if (
        !(definition instanceof CustomElementDefinition)
        || templateCompilerCompileState(definition) !== TemplateCompilerCompileState.Compiled
        || !customElementDefinitionBelongsToSourceFile(store, definition, requested)
      ) {
        return [];
      }
      const ownerHandle = definition.identityHandle ?? definition.productHandle;
      return ownerHandle == null ? [] : [ownerHandle];
    });
    return requestedOwnerHandles.length > 0
      && requestedOwnerHandles.every((ownerHandle) => appOwnerHandles.has(ownerHandle));
  });
}

function customElementDefinitionBelongsToSourceFile(
  store: KernelStore,
  definition: CustomElementDefinition,
  requestedSourceFile: string,
): boolean {
  return [
    definition.template?.addressHandle ?? null,
    definition.sourceAddressHandle,
    definition.target.addressHandle,
  ].some((handle) => {
    const sourceFile = sourceFileAddressForAddress(store, handle);
    return sourceFile != null && sameTypeSystemSourcePath(sourceFile.path, requestedSourceFile);
  });
}

function authoringTemplateLimitSatisfied(
  existingTemplateLimit: number | null,
  requestedTemplateLimit: number | null,
): boolean {
  if (existingTemplateLimit == null) {
    return true;
  }
  if (requestedTemplateLimit == null) {
    return false;
  }
  return existingTemplateLimit >= requestedTemplateLimit;
}

function selectProject(
  projects: readonly ProjectBootFrame[],
  projectKey: string,
): ProjectBootFrame {
  const project = projects.find((candidate) => candidate.projectKey === projectKey);
  if (project == null) {
    const validProjectKeys = projects.map((candidate) => candidate.projectKey).sort((left, right) => left.localeCompare(right));
    throw new Error(
      `Cannot open semantic app: project '${projectKey}' was not booted. Valid projectKey values: ${validProjectKeys.length === 0 ? '(none)' : validProjectKeys.join(', ')}.`,
    );
  }
  return project;
}
