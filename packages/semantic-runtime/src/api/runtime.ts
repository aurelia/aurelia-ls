import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BootProjectInput, ProjectBootFrame, WorkspaceBootFrame } from '../boot/frames.js';
import { bootWorkspace, bootWorkspaceFromSourceWorld } from '../boot/boot-workspace.js';
import type { ResolvedSemanticSourceWorld } from '../boot/source-world.js';
import {
  readSemanticProjectShape,
  SemanticProjectAnalysisKind,
  SemanticProjectShapeKind,
  type SemanticProjectShape,
} from '../boot/project-shape.js';
import { safeIsDirectory } from '../boot/host-files.js';
import { ManagedSemanticWorkspaceOperationScope, prepareEditorCursor } from './managed-operation-scope.js';
import type { CursorPresentation } from './editor-cursor.js';
import { mountedHoverSelection, readMountedHover, type MountedSelection } from './mounted-hover.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputRead,
  type SemanticRuntimeProjectInputGeneration,
  type SemanticRuntimeProjectInputReadScope,
} from '../kernel/project-input.js';
import { SourceFileRole, SourceLanguage } from '../kernel/address.js';
import { templateForScriptDiagnostic } from '../template/template-runtime-scope.js';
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
import type { KernelStore, KernelStoreDisposalSummary, KernelStoreLifetimeMarker } from '../kernel/store.js';
import {
  computationCommitCurrentnessError,
  ComputationCommitState,
  ComputationLifecycleRegistry,
  ComputationReadValidationScope,
  type ComputationGenerationReference,
} from '../kernel/computation-lifecycle.js';
import { frameworkBuildReview, frameworkEntryInspector } from '../framework/build-identity.js';
import { FrameworkSupportAuthority } from '../framework/framework-support-authority.js';
import {
  isFullPreview, SEMANTIC_FRAMEWORK_TARGETS,
  type SemanticFrameworkProfile, type SemanticRouterMigrationTarget,
  type SemanticFrameworkSelection,
} from '../framework/versions.js';
import {
  frameworkSelectionIsOpen, projectFrameworkReport, readFrameworkReport, storeFrameworkReport,
  type SemanticFrameworkReport, type SemanticFrameworkReportRequest,
} from './framework-report.js';
import { routerFrameworkObservations, type RouterEntryReview } from './router-comparison.js';
import { RouterMigrationSiteIndex } from './router-migration-sites.js';
import { collectRouterMigrationRows, type MigrationWorld, type RouterMigrationSiteEvidence } from '../router/migration.js';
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
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import {
  AureliaAppWorldProjectComputationService,
  type AureliaAppWorldProjectComputationResult,
  type AureliaAppWorldProjectGeneration,
  type AureliaTemplateOwnershipGeneration,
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
  readComponentTemplateOwnership,
  readCompiledTemplateFeatures,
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
  semanticProjectCandidatesKey,
  semanticRuntimePreAppWorldQueryBatchKey,
  semanticRuntimeStaticAppQueryKey,
  semanticRuntimeWorkspaceEpochKey,
  semanticRuntimeWorkspaceLocusKey,
} from './app-query-identity.js';
import {
  appQueryBatchAuthoringTemplateSourceFiles,
  appQueryBatchNeedsAuthoringTemplates,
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
  type QueryClaimAnswerDisposalSummary,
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
import { observeSemanticRuntimePhase } from '../telemetry/phase.js';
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
  readBindingSummaryRollup,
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
  appDiagnosticTotals,
  diagnosticComparisonScopeRevision,
  diagnosticOmissionNotice,
  diagnosticScope,
  diagnosticTemplateScopeText,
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
  configurationExcludesAnalysisLimitations,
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
  type SemanticDiagnosticOmission,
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
  SemanticObservedDependencyLocusKind,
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
  type SemanticProjectCandidateSummary,
  type SemanticProjectSelection,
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
  type SemanticTemplateHoverDeclaration,
  type SemanticTemplateDiagnosticsQuery,
  type SemanticTemplateDiagnosticsResult,
  type SemanticTemplateResourceAvailabilityResult,
  type SemanticTypeScriptDiagnosticsResult,
  type SemanticTypeScriptDiagnosticSummaryResult,
} from './contracts.js';
import {
  SemanticRuntimeAnalysisLifetimeAuthority,
  type SemanticRuntimeAnalysisReceipt,
  SemanticRuntimeAnalysisReceiptBuilder,
  rejectedInputProof,
  semanticRuntimeAnswerLoanFor,
  semanticRuntimeAnalysisReceiptFor,
} from './analysis-receipt.js';
import { SemanticAnswerTransaction } from './analysis-answer-transaction.js';
import { hasDocumentScan } from './template-completion.js';
import { answerAnalysisClaim, failureWithEvidence, type AnalysisClaimInputs } from './analysis-claim.js';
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
import { peerRenameLimit, type PeerRenameLimit } from './template-rename-workspace.js';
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
  /** Editor occupancy to prove, separate from the query's selected authoring and project scope. */
  readonly documentDemand?: {
    readonly subject: string;
    readonly files: readonly string[];
    readonly supplementalSource?: string;
    readonly previousDiagnostics?: readonly string[];
  };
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
  readonly usingWiderGraph: boolean;
  /** Presence selects the standalone compact compiler product, even on a miss. */
  readonly ownership?: AureliaTemplateOwnershipGeneration | null;
}

interface RoutedAppPreflight extends SemanticAppCachePreflight {
  readonly canonicalRequest: SemanticRuntimeAppQueryRequest;
}

interface DocumentProposal extends RoutedAppPreflight {
  readonly cachedApp: SemanticApp;
  readonly cacheKey: string;
}

interface MountedCursorProposal {
  readonly compiler: AureliaTemplateOwnershipGeneration;
  readonly input: SemanticRuntimeProjectInputGeneration;
  readonly canonicalRequest: SemanticRuntimeAppQueryRequest;
  readonly selection: MountedSelection;
}

/** Mutually exclusive document paths: propose against an incumbent, or
 * do ordinary acquisition with a hint about the first input to recheck. */
type DocumentPreflight = { readonly incumbent: ProjectBootFrame } | { readonly recheck: readonly string[] };

type CacheProjection = 'companion-diagnostics' | 'editor-symbols' | 'compact-ownership' | 'editor-ownership'
  | 'project-references' | 'editor-limitations' | 'editor-inventory' | 'task-availability';

interface SemanticRuntimeQueryClaimInput extends AnalysisClaimInputs {
  readonly inquiryProfile: SemanticRuntimeInquiryProfile;
  /** This query borrows temporary app generations, not an epoch owned by the live runtime. */
  readonly isolatedAppEpoch?: boolean;
  readonly queryKind: string;
  readonly queryKey: string;
  readonly responsePolicyKey: string;
  readonly locusKey?: string;
  readonly epochKeys?: readonly string[];
  readonly materializationPolicy: SemanticQueryMaterializationPolicy;
  readonly kernelBoundary?: 'dispose-answer-local' | 'observe-only';
}

/** Shared work for the current request, never proof that every row consumed it. */
interface ProjectQueryEvaluation {
  access?: StaticProjectEvaluationAccess<null>;
  result?: StaticProjectEvaluationResult;
}

interface SemanticProjectShapeCacheEntry {
  readonly projectKey: string;
  readonly shape: SemanticProjectShape;
  readonly readScope: SemanticRuntimeProjectInputReadScope;
  readonly reads: readonly SemanticRuntimeProjectInputRead[];
}

function answerSemanticAppQuerySelectorProblem(
  query: SemanticAppQuery,
): SemanticRuntimeAnswer<unknown> | null {
  const catalogRow = semanticAppQueryCatalogRow(query.kind as SemanticAppQueryKind);
  const unsupportedFields = unsupportedSemanticAppQuerySelectorFields(query);
  if (unsupportedFields.length === 0) {
    // A missing selector is not the same as a valid cursor at which no target was selected.
    if (query.cursor == null && (query.kind === SemanticAppQueryKind.NavigationContext || query.originDocumentOnly || appQueryNeedsReferenceFamily(query))) {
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
        includeIncoming: [SemanticAppQueryKind.NavigationContext],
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
  // Input ordinals and computation runs can repeat after reopening the exact
  // same descriptor. Live row cursors need an issuer, unlike portable bases.
  private readonly pageIncarnation = randomUUID();
  private readonly migrationCache = new RouterMigrationCache<RouterMigrationInventory | RouterMigrationSiteIndex>();
  private readonly migrationEditCache = new RouterMigrationCache<{
    projectKey: string; bytes: number; value: SemanticRouterMigrationEditResult;
  }>();
  private readonly appsByCacheKey = new Map<string, SemanticApp>();
  private readonly lastDocumentByGeneration = new WeakMap<ComputationGenerationReference, string>();
  private readonly diagnosticPlans = new WeakMap<SemanticApp, SemanticAppOpenPlan>();
  // One previous full cursor can precede Problems. Do not displace a diagnosed sibling.
  private readonly cursorPlans = new WeakMap<SemanticApp, SemanticAppOpenPlan>();
  // Only previously answered diagnostics, not the set of open editors.
  // Neither the old inputs nor any document or app is kept alive here.
  private readonly diagnosticDemand = new Map<string, {
    readonly input: WeakRef<SemanticRuntimeProjectInputGeneration>;
    readonly files: Map<string, WeakRef<object>>;
    pending?: ReadonlyMap<string, WeakRef<object>>;
  }>();
  private readonly lastProjectUse = new WeakMap<SemanticApp | AureliaTemplateOwnershipGeneration, number>();
  private projectUseOrdinal = 0;
  private readonly projectShapesByGenerationKey = new Map<string, SemanticProjectShapeCacheEntry>();
  private readonly queryClaimsByProfile = new Map<SemanticRuntimeInquiryProfile, QueryClaimGraph>();
  private readonly analysisLifetime = new SemanticRuntimeAnalysisLifetimeAuthority();
  // A transaction may own many nested claims. The transaction owns their stack of builders;
  // the runtime needs just one registration per token for planning reads and re-entrant calls.
  private readonly activeAnalysisTransactions = new Map<object, SemanticAnswerTransaction>();
  private readonly activePlanningReadCollectors: Map<string, SemanticRuntimeProjectInputRead>[] = [];
  private nextAnalysisReadScopeOrdinal = 1;
  private workspaceFrame: WorkspaceBootFrame;
  readonly computationLifecycle: ComputationLifecycleRegistry;
  readonly frameworkSupport: FrameworkSupportAuthority;
  readonly projectEvaluations: StaticProjectEvaluationComputationService;
  readonly typeSystemProjects: TypeSystemProjectComputationService;
  /** @internal Publication authority, not a way to acquire an app. Its current
   * generation may cover only templates.runtimeScope. Use openApp for full access. */
  readonly appAnalysisComputations: AureliaAppWorldProjectComputationService;

  private constructor(
    workspace: WorkspaceBootFrame,
    private readonly activeTemplateIdentity?: (absolutePath: string) => object | null,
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
    activeTemplateIdentity?: (absolutePath: string) => object | null,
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
    return new SemanticRuntime(bootWorkspaceFromSourceWorld(sourceWorld, storeKey), activeTemplateIdentity);
  }

  /** Refresh boot-static frames after an equivalent source-world observation without replacing the warm store. */
  rebindEquivalentSourceWorld(sourceWorld: ResolvedSemanticSourceWorld): void {
    const workspace = this.workspaceFrame.forEquivalentSourceWorld(sourceWorld);
    this.rebindProjectShapeCache(workspace);
    this.workspaceFrame = workspace;
  }

  /** @internal Permanently revoke executable answer receipts before this runtime incarnation is retired. */
  retireWorkspaceIncarnation(): void {
    this.diagnosticDemand.clear();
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

  /** Select project shapes without constructing an all-project summary or opening any app.
   * Capture lazily inside the answer transaction: readProjectShape records every visited
   * project's evidence, including preceding non-matches, even on a shape-cache hit. */
  projectCandidates(
    selection: SemanticProjectSelection,
    inquiryProfile?: SemanticRuntimeSummaryRequest['inquiryProfile'],
  ): SemanticRuntimeAnswer<readonly SemanticProjectCandidateSummary[]> {
    const keys = typeof selection === 'string' ? null : new Set(selection.projectKeys);
    return this.answerRuntimeQuery(
      {
        inquiryProfile: normalizeSemanticRuntimeInquiryProfile(inquiryProfile),
        queryKind: 'project-candidates',
        queryKey: semanticProjectCandidatesKey(selection),
        locusKey: semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(null),
        epochKeys: [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
        materializationPolicy: 'projection-only',
      },
      () => {
        const projects: SemanticProjectCandidateSummary[] = [];
        const validationScope = new ComputationReadValidationScope();
        for (const boot of this.workspace.projects) {
          if (keys && !keys.has(boot.projectKey)) continue;
          const project = this.captureProject(boot, validationScope);
          this.observePlanningReads(project.projectConfiguration.readRegisteredInputs());
          const { shapeKind, analysisKind } = this.readProjectShape(project);
          if (selection === 'default-app' && shapeKind !== SemanticProjectShapeKind.AureliaApp) continue;
          if (selection === 'first-aurelia' && shapeKind === SemanticProjectShapeKind.NonAurelia) continue;
          projects.push({
            projectKey: project.projectKey, rootDir: project.rootDir, sourceFiles: project.sourceFiles.length,
            shapeKind, analysisKind,
          });
          if (!keys) break;
        }
        return answer(SemanticRuntimeAnswerResult.Answered,
          `Selected ${projects.length} project(s) for ${typeof selection === 'string' ? selection : 'the requested keys'}.`,
          projects, COMPLETE_COLLECTION_ANSWER_OPTIONS);
      },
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
      applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs,
      analysisDepth: SemanticAppAnalysisDepth.BindingObservation,
      templateAnalysisBreadth: SemanticTemplateAnalysisBreadth.AppAggregate,
      includeAuthoringTemplates: true,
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
      const entries: RouterEntryReview | undefined = compareTo == null ? undefined : { capture: new Map() };
      const active = this.readFrameworkSelection(plan, receipt, signal, entries);
      signal?.throwIfAborted();
      const proposed = compareTo == null ? null : compareTo === active.profile ? active
        : this.readFrameworkSelection({ ...plan, frameworkProfile: compareTo }, receipt, signal,
          entries && { previous: entries.capture });
      const files = project.inputGeneration.createReadScope('framework-report:variants', 'operation');
      const inspect = frameworkBuildReview(files, signal);
      const current = inspect(active);
      const target = proposed == null ? null : proposed === active ? current : inspect(proposed, false);
      receipt.observeProjectInputReads(files.readRegisteredInputs());
      const report = projectFrameworkReport(projectKey, project.rootDir, current, target);
      const open = frameworkSelectionIsOpen(current) || (target != null && frameworkSelectionIsOpen(target));
      return answer(SemanticRuntimeAnswerResult.Answered, report.summary, storeFrameworkReport(report), {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS,
        coverage: project.sourceDiscovery?.truncated ? SemanticRuntimeAnswerCoverage.Truncated
          : open ? SemanticRuntimeAnswerCoverage.Open : SemanticRuntimeAnswerCoverage.Complete,
      });
    });
    // Neither a live selection nor a retained orientation answer may be mutated through a consumer's DTO.
    return { ...result, value: readFrameworkReport(result.value) };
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
      const scan = project.inputGeneration.withReadScope(scope, () => this.withMigrationWorlds(
        plan, receipt, signal, request.target, ({ store, app }, candidate) => ({
          profile: app.preTemplate.framework.profile,
          sources: migrationSourceCoverage(store, app, signal),
          rows: collectRouterMigrationRows(store, app, signal, request.target, evidence, candidate),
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
      // Conditional entry reads belong to this proof and its receipt only,
      // not every future capture of the ordinary editor generation.
      const scope = project.inputGeneration.createReadScope(`router-edit:${this.nextAnalysisReadScopeOrdinal++}`, 'operation');
      const inspectEntry = frameworkEntryInspector(scope, signal);
      const rows = review.value.rows;
      const inspect = (edit?: SemanticRouterMigrationEdit, text?: string) => this.withMigrationWorlds(
        plan, receipt, signal, target,
        ({ store, app }, candidate) => inspectMigrationSite(store, app, rows, inspectEntry, target, signal, edit, candidate),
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
        const decision = verifyMigrationChange(rows, original, trial, target);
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
    entries?: RouterEntryReview,
  ): SemanticFrameworkSelection {
    return this.withInspectionApp(plan, receipt, signal, 'allow-exact', (app, emission) => {
      const framework = emission.framework;
      const observations = routerFrameworkObservations(app.runtime.workspace.store, emission, signal, entries);
      return { ...framework, observations: [...framework.observations, ...observations] };
    });
  }

  /** Both apps are isolated from the editor, share the exact capture and
   * see the same trial text. Only the historical router-only overlays use
   * the active compiler's bindables to represent both sides. */
  private withMigrationWorlds<T>(
    plan: SemanticAppOpenPlan, receipt: SemanticRuntimeAnalysisReceiptBuilder, signal: AbortSignal | undefined,
    target: SemanticRouterMigrationTarget, read: (active: MigrationWorld, candidate?: MigrationWorld) => T,
    trial?: { edit: SemanticRouterMigrationEdit; text: string },
  ): T {
    return this.withInspectionApp(plan, receipt, signal, 'isolated', (active, app) => {
      const current = { store: active.runtime.workspace.store, app };
      if (!isFullPreview(target) || app.preTemplate.framework.profile === target) return read(current);
      return this.withInspectionApp({ ...plan, frameworkProfile: target }, receipt, signal, 'isolated',
        (next, proposal) => read(current, { store: next.runtime.workspace.store, app: proposal }), trial);
    }, trial);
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
      .map((project) => {
        // A saved edit can retire the boot generation even when its replacement
        // already serves this project. A named lookup can borrow that frame,
        // never the app's validity or the retired generation's read scope.
        let frame = project;
        const admitted = request.projectKey == null ? null : this.workspace.projectInputAuthority.admittedProject(project);
        if (admitted && admitted !== project.inputGeneration) {
          for (const { project: active } of this.appsByCacheKey.values()) {
            if (active.inputGeneration === admitted && active.sourceFiles === project.sourceFiles
              && active.projectKey === project.projectKey) {
              frame = active;
              break;
            }
          }
        }
        // Confirm every setting (including absence and exclusion probes) and
        // the frame's witness after host callbacks. The answer still seals them.
        const reads = frame.projectConfiguration.readRegisteredInputs();
        return reads.length > 0 && reads.every(read => read.validate().isCurrent)
          && frame.inputGeneration.isCurrent()
          ? frame
          : this.captureProject(project);
      });
    const projectKey = request.projectKey ?? null;
    const queryKey = semanticNativeProjectConfigurationsKey(
      projectKey,
      requestedSourceFilePaths,
      request.page,
    );
    const pageScopeKey = semanticNativeProjectConfigurationsKey(projectKey, requestedSourceFilePaths, null);
    const epochKey = projectConfigurationPageEpochKey(this.pageIncarnation, projects);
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
            unappliedSourceScope: project.projectConfiguration.unappliedSourceScope,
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
    const epochKey = projectConfigurationPageEpochKey(this.pageIncarnation, projects);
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
          epochKey: `${this.pageIncarnation}|${summaryEpoch}`,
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
      compactOwnershipCount: this.appAnalysisComputations.ownershipGenerations().length,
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

  /** @internal Only the idle managed host may retire apps independently of caller-owned lifetimes. */
  trimIdleAppEpochs(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1 || this.activeAnalysisTransactions.size > 0) {
      throw new Error('Trimming app epochs requires a positive limit and an idle runtime.');
    }
    // Both halves of the project lifecycle share the idle budget. An admitted
    // compiler owns checker inputs even when there is no complete app to list.
    const epochs = [...this.appsByCacheKey.values(), ...this.appAnalysisComputations.ownershipGenerations()];
    if (epochs.length <= limit) return;
    epochs.sort((a, b) => (this.lastProjectUse.get(a) ?? 0) - (this.lastProjectUse.get(b) ?? 0));
    for (const oldest of epochs.slice(0, -limit)) {
      const key = oldest instanceof SemanticApp ? oldest.project.projectKey : oldest.projectKey;
      if (oldest instanceof SemanticApp) {
        this.disposeCachedAppEpochs(QueryClaimDisposalReason.RetentionBudgetExceeded, undefined, oldest);
      } else {
        this.appAnalysisComputations.retire(oldest);
        this.typeSystemProjects.retire(key);
      }
      if (!this.hasCachedAppForProject(key)) {
        this.projectEvaluations.retireProject(key);
        this.disposeRuntimeQueryClaimsByPolicy(queryClaimDisposalPolicy(QueryClaimDisposalReason.RetentionBudgetExceeded, {
          epochKeys: [semanticAppProjectEpochKey(key)],
        }), null);
      }
    }
  }

  /** Clear cache state owned by this runtime/session without touching the process-owned dependency cache. */
  sessionAnalysisCacheClear(
    request: SemanticRuntimeSessionAnalysisCacheClearRequest = {},
  ): SemanticRuntimeAnswer<SemanticRuntimeSessionAnalysisCacheClearResult> {
    void request;
    // Detached receipt capabilities may carry process-local handles into app/query/type-system state reclaimed below.
    // Advance before the first mutation; a partial clear must not leave a pre-clear capability looking usable.
    this.analysisLifetime.advance();
    this.diagnosticDemand.clear();
    this.migrationCache.clear();
    this.migrationEditCache.clear();
    const kernelBefore = this.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    for (const generation of this.appAnalysisComputations.ownershipGenerations()) {
      this.appAnalysisComputations.retire(generation);
    }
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
      () => {
        // Generated plans carry target references, and follow-ups can reuse
        // whole request fragments. Own the input once on a miss, not the
        // much larger answer (or each subsequent hit).
        const submitted = structuredClone(request);
        return withSemanticRuntimeAppBuilderQueryContinuations(
          submitted,
          answerSemanticRuntimeAppBuilderQuery(submitted),
        );
      },
    );
    return filterSemanticRuntimeAppBuilderQueryContinuations(request, result);
  }

  async answerAppQuery(request: SemanticRuntimeAppQueryRequest): Promise<SemanticRuntimeAnswer<unknown>> {
    return this.routeAppQuery(request, false);
  }

  /** @internal Only the hover presenter can consume a declaration in place
   * of the full cursor. All other consumers request the latter directly. */
  templateHover(
    request: SemanticRuntimeAppQueryRequest,
  ): Promise<SemanticRuntimeAnswer<SemanticTemplateHoverDeclaration | SemanticTemplateCursorInfoResult>> {
    // Admission belongs to this synchronous facade call; defer neither the
    // read nor its proof, but report a rejected request like answerAppQuery.
    return new Promise(resolve => {
      resolve(this.routeAppQuery(request, true) as SemanticRuntimeAnswer<SemanticTemplateHoverDeclaration | SemanticTemplateCursorInfoResult>);
    });
  }

  private routeAppQuery(request: SemanticRuntimeAppQueryRequest, hover: boolean): SemanticRuntimeAnswer<unknown> {
    const first = ManagedSemanticWorkspaceOperationScope.forStore(this.workspace.store)?.takeFirstDocumentRead(request);
    if (first) request = first;
    if (hover && request.kind !== SemanticAppQueryKind.TemplateCursorInfo) throw new Error('Hover requires a template cursor.');
    const catalogRow = semanticAppQueryCatalogRow(request.kind);
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(
      request.inquiryProfile ?? defaultInquiryProfileForRoutedAppQuery(request),
    );
    const refusal = answerSemanticAppQuerySelectorProblem(request);
    if (refusal || catalogRow.runtimeBoundary === 'runtime-static') {
      const query = refusal ? request : bindRuntimeStaticQueryPage(this.workspace.workspaceKey, request, request.pagePolicy);
      const result = this.answerWorkspaceQuery(query, refusal, inquiryProfile, request.pagePolicy ?? null, null);
      return refusal ? result : projectSemanticAppQueryContinuations(query, result);
    }
    if (!isAppWorldFreeAppQuery(request)) return this.answerAppWorldQuery(request, catalogRow, inquiryProfile, first != null, hover);

    const plan = this.planOpenApp({
      projectKey: request.projectKey,
      sourceFilePath: appQuerySourceFilePath(request),
      analysisDepth: request.analysisDepth ?? catalogRow.minimumAnalysisDepth,
      telemetry: { ...request.telemetry, inquiryProfile },
    }, undefined, appQuerySourceFilePaths(request));
    const query = bindProjectQueryPage(
      this.pageIncarnation, plan.project, canonicalizeRuntimeAppQueryRequest(plan.project, request), request.pagePolicy,
    );
    const evaluation: ProjectQueryEvaluation = {};
    const result = this.answerProjectQuery(plan, query, inquiryProfile, request.pagePolicy ?? null, null, evaluation);
    return projectSemanticAppQueryContinuations(request, withAppWorldFreeEvaluationProfile(
      result, appWorldFreeEvaluationProfileSummary(evaluation, request.telemetry),
    ));
  }

  /** Refusals know the requested shape but have no project, regardless of their siblings. */
  private answerWorkspaceQuery(
    input: SemanticAppQuery,
    refusal: SemanticRuntimeAnswer<unknown> | null,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction | null,
  ): SemanticRuntimeAnswer<unknown> {
    const query = semanticAppQueryCatalogShape(input);
    const row = semanticAppQueryCatalogRow(query.kind);
    return this.answerRuntimeQuery({
      inquiryProfile,
      queryKind: query.kind,
      queryKey: refusal
        ? `selector-preflight|${semanticAppQueryRequestKey(input)}`
        : semanticRuntimeStaticAppQueryKey(query),
      responsePolicyKey: semanticRuntimePagePolicyReuseKey(!refusal && row.supportsPaging ? pagePolicy : null),
      materializationPolicy: semanticAppQueryMaterializationPolicy(query, row.materializationPolicy),
      kernelBoundary: 'observe-only',
    }, () => refusal ?? withSemanticAppQueryContinuations(query, answerRuntimeStaticAppQuery(query), row), transaction);
  }

  /** Standalone requests and batch children use the same issuer, including for follow-up pages. */
  private answerProjectQuery(
    plan: SemanticAppOpenPlan,
    input: SemanticAppQuery,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction | null,
    evaluation: ProjectQueryEvaluation,
  ): SemanticRuntimeAnswer<unknown> {
    const query = semanticAppQueryCatalogShape(input);
    const row = semanticAppQueryCatalogRow(query.kind);
    const project = plan.project;
    // The acquired evaluation may be shared. Evidence belongs only to a child that asked for it.
    let generation: ComputationGenerationReference | undefined;
    const readEvaluation = () => {
      const access = evaluation.access ??= this.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
      generation = access.generation.computationAuthority;
      evaluation.result = access.readBaseline();
      return evaluation.result;
    };
    return this.answerRuntimeQuery({
      inquiryProfile,
      queryKind: query.kind,
      queryKey: semanticRuntimeAppWorldFreeQueryKey(project.projectKey, query),
      responsePolicyKey: semanticRuntimePagePolicyReuseKey(row.supportsPaging ? pagePolicy : null),
      locusKey: semanticAppQueryLocusKey(project.projectKey, query),
      epochKeys: semanticRuntimeRoutedAppQueryEpochKeys(
        this.workspace.workspaceKey, project.projectKey, project.inputGeneration.revision, query,
      ),
      materializationPolicy: semanticAppQueryMaterializationPolicy(query, row.materializationPolicy),
      planningReads: plan.planningReads,
      projectInputGenerations: [project.inputGeneration],
      readComputationGenerations: () => generation ? [generation] : [],
      kernelBoundary: 'observe-only',
    }, () => withSemanticAppQueryContinuations(
      query, answerAppWorldFreeQuery(project, query, readEvaluation), row,
    ), transaction);
  }

  private planRoutedApp(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    validation?: ComputationReadValidationScope,
    probe?: DocumentPreflight,
  ): SemanticAppOpenPlan {
    return this.planOpenApp({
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
    }, validation, appQuerySourceFilePaths(request), appQueryNeedsReferenceFamily(request), probe);
  }

  private routedAppPreflight(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    recheck?: readonly string[],
  ): SemanticAppCachePreflight & { readonly canonicalRequest: SemanticRuntimeAppQueryRequest } {
    // Planning capture and compatible-app lookup are one synchronous routed preflight. Share only this exact proof;
    // retained-query validation and every publication/managed-operation boundary still create fresh scopes.
    const cachePreflightValidationScope = new ComputationReadValidationScope();
    const selected = this.planRoutedApp(
      request, catalogRow, inquiryProfile, cachePreflightValidationScope, recheck && { recheck },
    );
    const canonicalRequest = bindProjectQueryPage(
      this.pageIncarnation,
      selected.project,
      canonicalizeRuntimeAppQueryRequest(selected.project, request),
      request.pagePolicy,
    ) as SemanticRuntimeAppQueryRequest;
    const plan = this.documentRuntimePlan(selected, canonicalRequest, cachePreflightValidationScope);
    const compact = request.kind === SemanticAppQueryKind.TemplateDocumentOwnership
      && (request.detail == null || request.detail === SemanticRuntimeDetail.Compact);
    const features = inquiryProfile === 'mcp-orientation' && request.projectKey === plan.project.projectKey
      && request.kind === SemanticAppQueryKind.TemplateDocumentOwnership && request.detail === SemanticRuntimeDetail.Handles
      && request.sourceFile == null && request.sourceFilePath == null;
    const compilerTopology = (inquiryProfile === 'lsp-cursor' || features) && request.appRetention === 'retain-app'
      && plan.analysisDepth === SemanticAppAnalysisDepth.RuntimeTopology
      && plan.applicationEntrypointPolicy === SemanticApplicationEntrypointPolicy.RequireSingleGraph
      && plan.templateAnalysisBreadth === SemanticTemplateAnalysisBreadth.ResourceLocal
      && !plan.includeAuthoringTemplates && !plan.includeCompilerOccurrencePrecedents
      && plan.nominatedEntry == null && plan.conventionTransformAdmissions.length === 0;
    const explorer = compilerTopology && request.projectKey === plan.project.projectKey
      && request.sourceFile == null && request.sourceFilePath == null;
    const projectReview = explorer && request.kind === SemanticAppQueryKind.AnalysisLimitations && request.page?.cursor == null;
    const inventory = explorer && (features
      || request.kind === SemanticAppQueryKind.ResourceInventory && request.includeTypeSurfaces === false);
    const contract = inquiryProfile === 'mcp-orientation' && request.projectKey === plan.project.projectKey
      && request.kind === SemanticAppQueryKind.TemplateResourceAvailability && request.appRetention === 'retain-app'
      && request.includeTypeSurfaces === true && request.templateResourceScopeIdentityKey == null
      && request.authoringTemplateSourceFiles == null && request.authoringTemplateLimit == null
      && plan.includeAuthoringTemplates && plan.authoringTemplateSourceFiles.length === 1
      && plan.authoringTemplateSourceFiles[0] === canonicalRequest.cursor?.filePath;
    // An open script's Outline asks for the project's converged definitions,
    // including the actual checker-backed bindable detail. It doesn't need
    // expression work in every other component's template.
    const symbols = request.kind === SemanticAppQueryKind.ResourceDefinitions
      && request.sourceFilePath != null && request.sourceFile == null
      && inquiryProfile === 'lsp-cursor' && request.appRetention === 'retain-app'
      && plan.analysisDepth === SemanticAppAnalysisDepth.RuntimeTopology
      && plan.applicationEntrypointPolicy === SemanticApplicationEntrypointPolicy.RequireSingleGraph
      && plan.templateAnalysisBreadth === SemanticTemplateAnalysisBreadth.ResourceLocal
      && plan.includeAuthoringTemplates && !plan.includeCompilerOccurrencePrecedents
      && plan.nominatedEntry == null && plan.conventionTransformAdmissions.length === 0
      && request.authoringTemplateSourceFiles == null && request.authoringTemplateLimit == null
      && (request.detail == null || request.detail === SemanticRuntimeDetail.Compact);
    const projectReferences = request.kind === SemanticAppQueryKind.TemplateReferences && !request.originDocumentOnly
      && inquiryProfile === 'lsp-cursor' && request.appRetention === 'retain-app'
      && plan.applicationEntrypointPolicy === SemanticApplicationEntrypointPolicy.RequireSingleGraph
      && plan.templateAnalysisBreadth === SemanticTemplateAnalysisBreadth.ResourceLocal
      && request.authoringTemplateSourceFiles == null && request.authoringTemplateLimit == null
      && (request.detail == null || request.detail === SemanticRuntimeDetail.Compact);
    const app = this.readAppCachePreflight(plan, cachePreflightValidationScope,
      contract ? 'task-availability' : compact && compilerTopology ? 'editor-ownership' : compact ? 'compact-ownership'
        : projectReview ? 'editor-limitations'
        : inventory ? 'editor-inventory'
        : symbols ? 'editor-symbols'
        : plan.documentDemand && request.kind === SemanticAppQueryKind.AppDiagnostics
          && (request.inquiryProfile === 'lsp-diagnostics'
            || request.savedDocument === true && request.inquiryProfile === 'mcp-orientation')
          && !isTemplateDemand(plan) ? 'companion-diagnostics'
        : projectReferences ? 'project-references' : undefined);
    // A hover or automatic action may already have published a narrow
    // runtime for this input. Widen that runtime and serve outstanding
    // diagnostics together, but don't replace a graph on a cache hit.
    const demand = plan.documentDemand;
    if (!app.cachedApp && demand && request.kind === SemanticAppQueryKind.AppDiagnostics
      && inquiryProfile === 'lsp-diagnostics' && canonicalRequest.page?.cursor == null) {
      const previousDiagnostics = this.diagnosticsForRefresh(plan.project, demand.subject);
      if (previousDiagnostics?.length) {
        return { ...app, canonicalRequest, plan: { ...plan, documentDemand: { ...demand, previousDiagnostics } } };
      }
    }
    // A cold inventory needs the complete mounted compiler, not a rendered
    // application. A review can consume an already admitted catalog only
    // when the configuration excludes every candidate, even suppressed ones.
    if ((!compact && !inventory && !projectReview) || !compilerTopology || app.cachedApp
      // Leave valid but incompatible shapes to normal app replacement.
      // A revoked incumbent after editing is *not* such an app.
      || [...this.appsByCacheKey.values()].some(candidate =>
        candidate.project.projectKey === plan.project.projectKey && candidate.isCurrent(cachePreflightValidationScope))) {
      return { ...app, canonicalRequest };
    }
    const previous = this.appAnalysisComputations.authorityFor(plan.project.projectKey).ownership();
    const ownership = previous?.readCommittedEmission().matchesProject(plan.project)
      && previous.isCurrent(cachePreflightValidationScope) ? previous : null;
    if (inventory || projectReview) {
      const current = ownership?.readCommittedEmission();
      if (current && !current.mountedCatalog) {
        // Exact sources alone prove neither membership nor order. Expand
        // the compiler under a new inventory generation, not a full app.
        if (inventory && !current.frontDoor) return { ...app, canonicalRequest, ownership: null };
        return { ...app, canonicalRequest };
      }
      if (projectReview && (!current || !configurationExcludesAnalysisLimitations(
        current.preTemplate.configuration.readConfiguration(), this.workspace.store,
      ))) return { ...app, canonicalRequest };
    }
    if (ownership) this.lastProjectUse.set(ownership, ++this.projectUseOrdinal);
    return { ...app, canonicalRequest, ownership };
  }

  private documentRuntimePlan(
    plan: SemanticAppOpenPlan,
    query: SemanticRuntimeAppQueryRequest,
    validation: ComputationReadValidationScope,
    actionMenu = false,
  ): SemanticAppOpenPlan {
    const file = editorTemplateSubject(plan, query, actionMenu);
    if (file == null) return plan;

    // Keep active siblings warm only across the same verified project inputs.
    // These are demands to prove again, never previous analyzer rows.
    const previous = this.appAnalysisComputations.authorityFor(plan.project.projectKey).committed();
    const incumbent = previous?.readCommittedEmission();
    const scope = incumbent?.templates.runtimeScope;
    if (previous && incumbent && scope && (!scope.files.includes(file)
      || !semanticAppAnalysisDepthSatisfies(incumbent.analysisDepth, plan.analysisDepth))
      && incumbent.project.inputGeneration === plan.project.inputGeneration
      && previous.isCurrent(validation)) {
      // Unlike app families, standalone files supplement the compiler itself.
      // Pair the new subject with at most one recent standalone, not the
      // entire editing history. Never use a writer as an authorized subject.
      const { authoringFiles } = scope;
      // Keep a saved file and its first peer local. If prior contributions cannot
      // carry, repeatedly widening across new callers would rebuild each prefix.
      // Give a third distinct subject the ordinary full application instead.
      if (query.savedDocument && !authoringFiles.length && scope.files.length >= 2
        && !incumbent.templates.reusableContributions && !scope.files.includes(file)) return plan;
      const last = authoringFiles.length === 1 ? authoringFiles[0]
        : this.lastDocumentByGeneration.get(previous.computationAuthority);
      const keep = last && last !== file && authoringFiles.includes(last)
        ? plan.project.sourceOwnership.resolveWorkspacePath(last) : null;
      const files = new Set(scope.files.filter(prior => !authoringFiles.includes(prior)));
      files.add(file);
      if (keep?.kind === 'resolved') files.add(keep.source.hostPath);
      return {
        ...plan,
        // Opening an embedded sibling can ask for tokens before diagnostics.
        // Do not tear down the current binding depth just to upgrade it again.
        analysisDepth: semanticAppAnalysisDepthSatisfies(incumbent.analysisDepth, plan.analysisDepth)
          ? incumbent.analysisDepth : plan.analysisDepth,
        documentDemand: {
          subject: file,
          files: [...files].sort(),
          supplementalSource: keep?.kind === 'resolved' ? keep.source.workspacePath : undefined,
        },
      };
    }
    return { ...plan, documentDemand: { subject: file, files: [file] } };
  }

  /** Repeated template pulls following an owner change may share one new
   * publication. Never require prior files to exist or admit standalone work
   * for them. The current compiler schedule has the last word. */
  private diagnosticsForRefresh(project: ProjectBootFrame, subject: string): readonly string[] | undefined {
    const observed = this.diagnosticDemand.get(project.projectKey);
    const prior = observed?.input.deref() === project.inputGeneration ? observed.pending : observed?.files;
    if (!prior || prior.size < 2) return;
    const current = (file: string) => {
      const token = prior.get(file)?.deref();
      return token != null && this.templatePresentation(file) === token;
    };
    if (!current(subject)) return;
    return [...prior.keys()].filter(file => file !== subject && current(file));
  }

  private templatePresentation(file: string): object | null {
    try {
      return this.activeTemplateIdentity?.(file) ?? null;
    } catch {
      // An unavailable host observation cannot authorize batching, nor
      // veto the actual diagnostic the caller is still asking for.
      return null;
    }
  }

  private rememberDiagnostic(project: ProjectBootFrame, subject: string, app: SemanticApp, cacheHit: boolean): void {
    const token = this.templatePresentation(subject);
    if (token == null) return;
    let demands = this.diagnosticDemand.get(project.projectKey);
    if (cacheHit && demands?.input.deref() === project.inputGeneration && demands.files.get(subject)?.deref() === token) return;
    const generation = this.appAnalysisComputations.authorityFor(project.projectKey).committed();
    if (generation?.computationAuthority !== app.analysisGenerationReference) return;
    const emission = generation.readCommittedEmission();
    const scope = emission.templates.runtimeScope;
    if (scope ? scope.authoringFiles.includes(subject) : !authoredTemplateSourceFileRequestSatisfiedByCompilations(
      this.workspace.store, emission.templates.frontDoor.appCompilations,
      emission.resourceIndex.entries.map(entry => entry.definition),
      [workspaceSourcePathForHostPath(project.workspaceRootDir, subject)],
    )) return;
    if (demands?.input.deref() !== project.inputGeneration) {
      // The first pull can hit a single site prepared by another feature.
      // Keep just the immediately preceding wave until a build can use it.
      // Only actual pulls in this input can seed the following refresh.
      demands = {
        input: new WeakRef(project.inputGeneration), files: new Map(),
        pending: cacheHit && scope ? demands?.files : undefined,
      };
      this.diagnosticDemand.set(project.projectKey, demands);
    } else if (!cacheHit || !scope) {
      demands.pending = undefined;
    }
    demands.files.set(subject, new WeakRef(token));
  }

  /** Repeat the ordinary named selection against a live app, without acquiring inputs.
   * Reuse only a covered task document or an ordinary compatible application. */
  private taskDocumentProposal(request: SemanticRuntimeAppQueryRequest): DocumentProposal | null {
    const file = request.kind === SemanticAppQueryKind.TemplateCursorInfo
      ? request.cursor?.filePath : request.sourceFile?.filePath;
    if (typeof request.projectKey !== 'string' || typeof file !== 'string' || !path.isAbsolute(file)
      || file.trim() !== file || !file.endsWith('.html')) return null;
    const project = selectProject(this.workspace.projects, request.projectKey);
    const input = this.workspace.projectInputAuthority.admittedProject(project);
    if (!input || !this.hasCachedAppForProject(project.projectKey)) return null;
    const admitted = this.appAnalysisComputations.authorityFor(project.projectKey).committed();
    if (!admitted?.currentnessWitness.isCurrent()) return null;
    const frame = admitted.readCommittedEmission().project;
    if (frame.inputGeneration !== input || frame.sourceFiles !== project.sourceFiles
      || frame.projectKey !== request.projectKey) return null;
    // Both raw and normalized paths must resolve from boot. Do not start a
    // speculative external-file lookup, even for an ultimately absent source.
    const source = frame.sourceOwnership.resolvePath(file);
    const normalized = normalizeSourceFilePathOption(file);
    if (!normalized || source.kind !== 'resolved' || source.source.admission.role !== SourceFileRole.Template) return null;
    const planned = frame.sourceOwnership.resolvePath(normalized);
    if (planned.kind !== 'resolved' || planned.source !== source.source) return null;
    const plan = this.planRoutedApp(
      request, semanticAppQueryCatalogRow(request.kind), 'mcp-orientation', undefined, { incumbent: frame },
    );
    if (plan.planningReads.length) return null;
    // Name just this subject. A miss goes through ordinary acquisition and the
    // complete incoming writer closure; a contributing writer is not a subject.
    const canonicalRequest = bindProjectQueryPage(
      this.pageIncarnation, frame, canonicalizeRuntimeAppQueryRequest(frame, request), request.pagePolicy,
    ) as SemanticRuntimeAppQueryRequest;
    const subject = editorTemplateSubject(plan, canonicalRequest);
    const proposed = subject ? { ...plan, documentDemand: { subject, files: [subject] } } : plan;
    const expected = appCacheKey(plan);
    for (const [cacheKey, app] of this.appsByCacheKey) {
      if (app.analysisGenerationReference !== admitted.computationAuthority) continue;
      if (cacheKey !== expected && !app.canProposeDocument(proposed)) return null;
      return { cachedApp: app, cacheKey, plan: proposed, usingWiderGraph: cacheKey !== expected, canonicalRequest };
    }
    return null;
  }

  /** The selected document may be the only typed runtime, but the committed
   * front door can already own a sibling's exact hydration. Borrow only a
   * declaration for immediate presentation, never a cursor for navigation. */
  private siblingTag(
    project: ProjectBootFrame,
    cursor: SemanticRuntimeSourceCursorInput,
    text: string,
    builder: SemanticRuntimeAnalysisReceiptBuilder,
  ) {
    if (!cursor.filePath.endsWith('.html') || this.activeAnalysisTransactions.size
      || this.activePlanningReadCollectors.length || this.frameworkSupport.buildCompilerTarget != null) return;
    const input = this.workspace.projectInputAuthority.admittedProject(project);
    const current = this.appAnalysisComputations.authorityFor(project.projectKey).committed();
    if (!input || !current?.currentnessWitness.isCurrent()) return;
    const emission = current.readCommittedEmission();
    if (emission.project.inputGeneration !== input || emission.project.sourceFiles !== project.sourceFiles
      || emission.preTemplate.nominatedEntry || emission.preTemplate.conventionTransformAdmissions.length) return;
    const { templates, preTemplate, resourceIndex } = emission;
    const scope = templates.runtimeScope;
    const source = emission.project.sourceOwnership.resolvePath(cursor.filePath);
    if (!scope || scope.authoringFiles.length || source.kind !== 'resolved'
      || source.source.admission.role !== SourceFileRole.Template
      || scope.files.includes(source.source.hostPath)) return;
    const store = this.workspace.store;
    const compiler = templates.frontDoor;
    const compilation = compiler.mountedCompilationForFile(store, emission.project, resourceIndex, source.source.hostPath);
    if (!compilation || compilation.unit.templateSource.markup !== text
      || !scope.compilerOrder.includes(compilation)) return;
    const selected = mountedHoverSelection(store, preTemplate, compilation,
      { ...cursor, filePath: source.source.workspacePath });
    if (!selected) return;

    let receipt: SemanticRuntimeAnalysisReceipt | undefined;
    try {
      const trial = input.tryReadExisting(probe => {
        const { result, selection, value } = readMountedHover(store, selected);
        builder.observeCommittedGeneration(this.computationLifecycle, current);
        builder.observeProjectInputReads(appAnswerInputs(emission.project, preTemplate));
        receipt = builder.seal();
        probe.requireCoveredBy(receipt.projectInputReads);
        const presentation: CursorPresentation = { kind: 'hover', answer: { result, selection, value } };
        return {
          receipt, cursor: presentation,
          accept: () => current.currentnessWitness.isCurrent()
            && this.appAnalysisComputations.authorityFor(project.projectKey).committed() === current,
        };
      });
      if (trial?.value) receipt = undefined;
      return trial?.value;
    } finally { receipt?.dispose(); }
  }

  /**
   * @internal For the managed editor presenter only. Build a disposable
   * cursor from a complete, already selected document. This never approves
   * a result: the caller must validate the sealed receipt after projection.
   */
  [prepareEditorCursor](
    kind: CursorPresentation['kind'],
    file: string,
    locate: (text: string) => SemanticRuntimeSourceCursorInput,
    builder: SemanticRuntimeAnalysisReceiptBuilder,
    includeRelated = false,
  ) {
    if (!ManagedSemanticWorkspaceOperationScope.forStore(this.workspace.store)
      || !file || !path.isAbsolute(file)) return;
    const pathKey = canonicalTypeSystemPath(file);
    const owners = this.workspace.projects.filter(p => p.sourceOwnership.admissionForCanonicalHostPath(pathKey));
    if (owners.length !== 1 || !this.hasCachedAppForProject(owners[0]!.projectKey)) return;
    const text = builder.readSourceText(file);
    if (text == null) return;
    const cursor = locate(text);
    if (cursor.filePath !== file) return;
    const request: SemanticRuntimeAppQueryRequest = {
      cursor, sourceFilePath: file, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
      ...(kind === 'hover' ? {
        kind: SemanticAppQueryKind.TemplateCursorInfo, diagnosticProjection: 'type-projection',
        analysisDepth: SemanticAppAnalysisDepth.BindingObservation, includeAuthoringTemplates: true,
      } : {
        kind: SemanticAppQueryKind.TemplateCompletions, page: { cursor: null }, pagePolicy: { templateCompletions: 'all' },
      }),
    };
    const candidate = this.documentProposal(request, kind === 'hover');
    if (!candidate && kind === 'hover') return this.siblingTag(owners[0]!, cursor, text, builder);
    if (!candidate || 'compiler' in candidate || !candidate.cachedApp || candidate.plan.planningReads.length) return;
    const { plan, cachedApp: app, canonicalRequest: query, cacheKey } = candidate;
    const subject = plan.documentDemand?.subject;
    if (!subject || !query.cursor || !app.hasCursorScan(query.cursor.filePath)) return;
    const input = plan.project.inputGeneration;
    let receipt: SemanticRuntimeAnalysisReceipt | undefined;
    try {
      const trial = input.tryReadExisting(probe => {
        const tx = new SemanticAnswerTransaction();
        try {
          const answer = this.materializeAnalysisAnswer(tx, builder, [input], () =>
            app.answerRoutedQuery(query, request.pagePolicy ?? null, tx));
          try {
            if (answer.result !== SemanticRuntimeAnswerResult.Answered) return;
            // Only the ordinary operation can drain pages or report open
            // completion coverage. Don't issue a prefix as a complete menu.
            const { result, selection, value } = answer;
            let presentation: CursorPresentation;
            if (kind === 'completion') {
              const menu = value as SemanticTemplateCompletionResult;
              // templateCompletionRows returns null for this exact unbounded request.
              if (answer.page != null || answer.coverage !== SemanticRuntimeAnswerCoverage.Complete
                || menu.missingInputs.length) return;
              presentation = { kind, answer: { result, value: menu } };
            } else {
              presentation = { kind, answer: { result, selection, value: value as SemanticTemplateCursorInfoResult } };
            }
            // The first pull may have already paid for this exact application's
            // converged pairs. Never capture another project, classify a new
            // project shape or ask the host another question for a shortcut.
            if (includeRelated && presentation.kind === 'hover'
              && plan.project.sourceOwnership.admissionForCanonicalHostPath(pathKey)?.role === SourceFileRole.Template) {
              const related = this.retainedRelatedSources(plan.project, app, builder);
              if (related) presentation = { ...presentation, related };
            }
            receipt = builder.seal();
            probe.requireCoveredBy(receipt.projectInputReads);
            // No executable lease or navigable answer is lent to the presenter.
            return {
              receipt, cursor: presentation,
              accept: () => {
                if (this.appsByCacheKey.get(cacheKey) !== app) return false;
                this.lastDocumentByGeneration.set(app.analysisGenerationReference, subject);
                this.cachedAppHit(cacheKey, app);
                return true;
              },
            };
          } finally {
            semanticRuntimeAnswerLoanFor(answer)?.revoke();
          }
        } finally {
          tx.rollback();
        }
      });
      if (trial?.value) receipt = undefined; // transferred to managed egress
      return trial?.value;
    } finally {
      // The input barrier can decline by returning null after a rejected
      // coverage check. It need not throw to its caller.
      receipt?.dispose();
    }
  }

  private retainedRelatedSources(
    project: ProjectBootFrame, app: SemanticApp, builder: SemanticRuntimeAnalysisReceiptBuilder,
  ) {
    const shape = this.projectShapesByGenerationKey.get(projectShapeGenerationKey(project));
    if (!shape || (shape.shape.analysisKind !== SemanticProjectAnalysisKind.AppWorld
      && shape.shape.analysisKind !== SemanticProjectAnalysisKind.ResourceLibraryAuthoring)) return;
    builder.observeProjectInputReads(shape.reads);
    builder.observeProjectInputReads(project.projectConfiguration.readRegisteredInputs());
    const ownership = app[retainedOwnership]();
    if (ownership.projectKey !== project.projectKey) return;
    const uniqueSources = new Set<string>();
    for (const row of ownership.components) {
      for (const source of [row.templateSource, row.targetDeclarationSource, row.registrationSource]) {
        const path = semanticSourceReferenceHostPath(this.workspace.rootDir, source);
        if (!path) continue;
        const key = canonicalTypeSystemPath(path);
        if (project.sourceOwnership.admissionForCanonicalHostPath(key) && !this.workspace.projects.some(other =>
          other.projectKey !== project.projectKey && other.sourceOwnership.admissionForCanonicalHostPath(key))) uniqueSources.add(key);
      }
    }
    return { ownership, uniqueSources };
  }

  /** Reuse a previous document selection, never an answer or a previous
   * validation. No new project, app or template may be acquired on this path. */
  private documentProposal(
    request: SemanticRuntimeAppQueryRequest,
    hover: boolean,
  ): DocumentProposal | MountedCursorProposal | null {
    if (request.appRetention !== 'retain-app' || this.activeAnalysisTransactions.size || this.activePlanningReadCollectors.length) return null;
    if (!hover && request.inquiryProfile === 'mcp-orientation') return this.taskDocumentProposal(request);
    const menu = request.kind === SemanticAppQueryKind.TemplateCompletions;
    if (!menu && request.kind !== SemanticAppQueryKind.TemplateCursorInfo) return null;
    // takeFirstDocumentRead admits only the editor's complete list with default analysis depth.
    if (request.inquiryProfile !== 'lsp-cursor' || request.projectKey != null
      || (!menu && (request.includeAuthoringTemplates !== true || request.analysisDepth !== SemanticAppAnalysisDepth.BindingObservation))
      || request.templateAnalysisBreadth != null && request.templateAnalysisBreadth !== SemanticTemplateAnalysisBreadth.ResourceLocal
      || request.applicationEntrypointPolicy != null && request.applicationEntrypointPolicy !== SemanticApplicationEntrypointPolicy.RequireSingleGraph
      || request.telemetry != null || request.routerComparison != null || request.sourceFilePath == null
      || request.sourceFilePath !== request.cursor?.filePath || !request.sourceFilePath.endsWith('.html')) return null;

    const source = normalizeSourceFilePathOption(request.sourceFilePath);
    if (!source) return null;
    const project = this.selectProjectForSourceFile(source);
    const input = this.workspace.projectInputAuthority.admittedProject(project);
    if (!input) return null;
    // Only borrow a whole mounted compiler left by an earlier demand. A
    // declaration is never a reason to publish a second, partial generation.
    if (hover && request.diagnosticProjection === 'type-projection'
      && (request.detail == null || request.detail === SemanticRuntimeDetail.Compact)
      && !this.hasCachedAppForProject(project.projectKey)) {
      const compiler = this.appAnalysisComputations.authorityFor(project.projectKey).ownership();
      if (!compiler?.currentnessWitness.isCurrent()) return null;
      const issuer = compiler.readCommittedEmission();
      if (!issuer.mountedCatalog || issuer.project.inputGeneration !== input
        || issuer.project.sourceFiles !== project.sourceFiles) return null;
      const canonicalRequest = canonicalizeRuntimeAppQueryRequest(issuer.project, request);
      const resolution = issuer.project.sourceOwnership.resolveWorkspacePath(canonicalRequest.cursor!.filePath);
      if (resolution.kind !== 'resolved' || resolution.source.admission.role !== SourceFileRole.Template) return null;
      const compilation = issuer.mountedCompilationForFile(this.workspace.store, resolution.source.hostPath);
      const selection = compilation && mountedHoverSelection(
        this.workspace.store, issuer.preTemplate, compilation, canonicalRequest.cursor,
      );
      return selection && { compiler, input, canonicalRequest, selection };
    }
    for (const [cacheKey, app] of this.appsByCacheKey) {
      for (const plan of [this.diagnosticPlans.get(app), this.cursorPlans.get(app)]) {
        if (!plan?.documentDemand || plan.project.inputGeneration !== input
          || plan.project.sourceFiles !== project.sourceFiles) continue;
        const admitted = this.appAnalysisComputations.authorityFor(project.projectKey).committed();
        if (!admitted?.currentnessWitness.isCurrent()
          || admitted.computationAuthority !== app.analysisGenerationReference) return null;
        const canonical = canonicalizeRuntimeAppQueryRequest(plan.project, request);
        const canonicalRequest = menu
          ? bindProjectQueryPage(this.pageIncarnation, plan.project, canonical, request.pagePolicy) as SemanticRuntimeAppQueryRequest
          : canonical;
        if (editorTemplateSubject(plan, canonicalRequest) !== plan.documentDemand.subject) continue;
        return { cachedApp: app, cacheKey, plan, canonicalRequest, usingWiderGraph: cacheKey !== appCacheKey(plan) };
      }
    }
    return null;
  }

  private answerAppWorldQuery(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    managedEntry = false,
    hover = false,
  ): SemanticRuntimeAnswer<unknown> {
    assertCompatibleRoutedAppRetention(request);
    const routedAnswerStartedAt = request.telemetry == null ? null : performance.now();
    const typeSystemDependencyCacheClearPolicy = normalizeTypeSystemDependencyCacheClearPolicy(
      typeSystemDependencyCacheClearPolicyForRoutedQuery(request, inquiryProfile),
    );
    const acquire = (recheck?: readonly string[]) =>
      this.routedAppPreflight(request, catalogRow, inquiryProfile, recheck);
    const preflight = observeSemanticRuntimePhase('app-preflight', () => {
      const proposal = managedEntry ? this.documentProposal(request, hover) : null;
      return proposal ? { proposal } : { ordinary: acquire() };
    });
    const answer = (plan: RoutedAppPreflight, coverage?: AnalysisClaimInputs['requireInputCoverage']) =>
      this.answerRoutedPreflight(request, catalogRow, inquiryProfile, routedAnswerStartedAt,
        typeSystemDependencyCacheClearPolicy, plan, managedEntry, coverage);
    if (!preflight.proposal) return answer(preflight.ordinary);

    const candidate = preflight.proposal;
    const generation = 'compiler' in candidate ? candidate.input : candidate.plan.project.inputGeneration;
    let checking: SemanticRuntimeAnalysisReceipt | undefined;
    let recheck: readonly string[] | undefined;
    try {
      const trial = generation.tryReadExisting(probe => {
        const cover = (receipt: SemanticRuntimeAnalysisReceipt) => {
          probe.requireCoveredBy(receipt.projectInputReads);
          checking = receipt;
        };
        return 'compiler' in candidate ? this.answerMountedHover(candidate, cover) : answer(candidate, cover);
      });
      if (trial?.value != null) {
        if ('compiler' in candidate) {
          this.lastProjectUse.set(candidate.compiler, ++this.projectUseOrdinal);
        } else if (this.appsByCacheKey.get(candidate.cacheKey) === candidate.cachedApp) {
          this.cachedAppHit(candidate.cacheKey, candidate.cachedApp);
        }
        return trial.value;
      }
    } catch (error) {
      if (!checking || !generation.isCurrent() || !rejectedInputProof(checking, error)) throw error;
      recheck = error.changedReadKeys;
    }
    // Nothing reached the caller. A changed input can require a different
    // workspace, not just another app. Never reacquire across that boundary
    // or repeat a completion observer, mapper or consumer callback.
    ManagedSemanticWorkspaceOperationScope.forStore(this.workspace.store)!.requireCurrentForReacquisition();
    return answer(acquire(recheck));
  }

  /** No eligible carrier means no claim and no input handoff. The ordinary
   * cursor still owns all such requests, including commands and expressions. */
  private answerMountedHover(
    { compiler, canonicalRequest: query, selection }: MountedCursorProposal,
    requireInputCoverage: NonNullable<AnalysisClaimInputs['requireInputCoverage']>,
  ): SemanticRuntimeAnswer<SemanticTemplateHoverDeclaration> | null {
    if (!compiler.currentnessWitness.isCurrent()) return null;
    const { project, preTemplate } = compiler.readCommittedEmission();
    return this.answerRuntimeQuery({
      inquiryProfile: 'lsp-cursor',
      queryKind: query.kind,
      queryKey: semanticAppQueryKey(query),
      responsePolicyKey: 'mounted-hover',
      locusKey: semanticAppQueryLocusKey(project.projectKey, query),
      epochKeys: semanticRuntimeRoutedAppQueryEpochKeys(
        this.workspace.workspaceKey, project.projectKey, project.inputGeneration.revision, query,
      ),
      materializationPolicy: 'projection-only',
      requireInputCoverage,
      projectInputGenerations: [project.inputGeneration],
      readComputationGenerations: () => [compiler],
      additionalReads: () => appAnswerInputs(project, preTemplate),
      kernelBoundary: 'observe-only',
    }, () => observeSemanticRuntimePhase('compact-ownership', () => readMountedHover(this.workspace.store, selection)));
  }

  private answerRoutedPreflight(
    request: SemanticRuntimeAppQueryRequest,
    catalogRow: SemanticAppQueryCatalogRow,
    inquiryProfile: SemanticRuntimeInquiryProfile,
    routedAnswerStartedAt: number | null,
    typeSystemDependencyCacheClearPolicy: SemanticTypeSystemDependencyCacheClearPolicy,
    cachePreflight: RoutedAppPreflight,
    managedEntry: boolean,
    requireInputCoverage?: AnalysisClaimInputs['requireInputCoverage'],
  ): SemanticRuntimeAnswer<unknown> {
    const plan = cachePreflight.plan;
    const cachedBefore = cachePreflight.cachedApp;
    const disposeApp = shouldDisposeAppAfterRoutedQuery(request, inquiryProfile)
      && (cachedBefore == null || request.appRetention === 'dispose-app');
    const { canonicalRequest } = cachePreflight;
    const classifyOwnership = canonicalRequest.kind === SemanticAppQueryKind.TemplateDocumentOwnership
      && request.includeOwnershipAnalysisKind === true;
    const policyKey = routedAnswerReuseKey(
      catalogRow.supportsPaging ? request.pagePolicy : null, cachePreflight, [canonicalRequest],
    );
    // The classification has its own planning evidence. Observe it inside
    // this claim, on the very project generation selected for ownership.
    // Calling projectCandidates after the answer would capture it again.
    const projectOwnership = (answer: SemanticRuntimeAnswer<unknown>): SemanticRuntimeAnswer<unknown> => {
      if (!classifyOwnership || answer.result !== SemanticRuntimeAnswerResult.Answered) return answer;
      this.observePlanningReads(plan.project.projectConfiguration.readRegisteredInputs());
      const value: SemanticTemplateDocumentOwnershipResult = {
        ...answer.value as SemanticTemplateDocumentOwnershipResult,
        projectAnalysisKind: this.readProjectShape(plan.project).analysisKind,
      };
      return { ...answer, value };
    };
    const routedPreflightCompletedAt = routedAnswerStartedAt == null ? null : performance.now();
    let openedApp: SemanticApp | null = null;
    let compiler = cachePreflight.ownership;
    const result = this.answerRuntimeQuery(
      {
        inquiryProfile,
        queryKind: canonicalRequest.kind,
        queryKey: semanticRuntimeRoutedAppQueryKey(canonicalRequest, plan),
        responsePolicyKey: classifyOwnership ? JSON.stringify(['ownership-analysis', policyKey]) : policyKey,
        requireInputCoverage,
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
        readComputationGenerations: () => compiler != null ? [compiler]
          : openedApp == null ? [] : [openedApp.analysisGenerationReference],
        additionalReads: () => compiler == null ? []
          : appAnswerInputs(plan.project, compiler.readCommittedEmission().preTemplate),
        kernelBoundary: 'observe-only',
        shouldReuseRetainedAnswer: () =>
          shouldDisposeAppAfterRoutedQuery(request, inquiryProfile) || cachedBefore != null || compiler != null,
        disposeAnswerSideEffects: (transaction) => {
          return this.disposeRoutedAppAnswerSideEffects(
            disposeApp ? openedApp ?? cachedBefore : null,
            typeSystemDependencyCacheClearPolicy,
            transaction.token,
          );
        },
      },
      (transaction) => {
        if (compiler !== undefined) {
          const compact = observeSemanticRuntimePhase('compact-ownership', () => {
            if (compiler == null) {
              const published = this.replaceProject(plan, transaction.token,
                () => this.appAnalysisComputations.publishCompilerProjection(plan.project, plan,
                  canonicalRequest.kind === SemanticAppQueryKind.TemplateDocumentOwnership
                    && canonicalRequest.detail === SemanticRuntimeDetail.Handles
                    ? { acceptsInventory: () => true }
                    : canonicalRequest.kind !== SemanticAppQueryKind.ResourceInventory ? 'ownership' : {
                    // A possible project finding needs ordinary project evidence,
                    // even if its display policy would suppress the last row.
                    acceptsInventory: configuration =>
                      configurationExcludesAnalysisLimitations(configuration, this.workspace.store),
                  }));
              if ('commit' in published) {
                openedApp = this.acceptApp(plan, published);
                return null;
              }
              compiler = published;
              this.retireStaleCachedApps(plan.project.projectKey, QueryClaimDisposalReason.AppEpochDisposed);
              this.lastProjectUse.set(compiler, ++this.projectUseOrdinal);
            }
            const issuer = compiler.readCommittedEmission();
            const query = semanticAppQueryCatalogShape(canonicalRequest);
            const page = catalogRow.supportsPaging ? bindSemanticRuntimePageInput(
              query.page,
              semanticAppQueryPageScope(plan.project.projectKey, `${this.pageIncarnation}|${compiler.key}`, query),
              request.pagePolicy ?? null,
            ) : undefined;
            let response: SemanticRuntimeAnswer<unknown>;
            switch (query.kind) {
              case SemanticAppQueryKind.ResourceInventory:
                response = readSemanticResourceInventory(issuer, this.workspace.store, page, false, true);
                break;
              case SemanticAppQueryKind.AnalysisLimitations:
                // Admitted by routedAppPreflight only after ruling out every candidate.
                response = analysisLimitationsAnswer(plan.project, projectSemanticAnalysisLimitations(
                  [], plan.project.projectConfiguration.findingPolicy, () => null,
                ), page);
                break;
              case SemanticAppQueryKind.TemplateDocumentOwnership:
                if (query.detail === SemanticRuntimeDetail.Handles) {
                  if (!issuer.mountedCatalog) throw new Error('Feature projection requires the complete mounted catalog.');
                  response = ownershipAnswer(readCompiledTemplateFeatures(
                    this.workspace.store, issuer.preTemplate, issuer.mountedCatalog.compilations,
                  ));
                } else {
                  response = ownershipAnswer(readComponentTemplateOwnership(
                    this.workspace.store, issuer.preTemplate, issuer.compiledDefinitions,
                  ));
                }
                break;
              default:
                throw new Error(`Unsupported compiler-only query '${query.kind}'.`);
            }
            return withAnswerAppAnalysisShape(
              withSemanticAppQueryContinuations(query, response, catalogRow),
              plan.analysisDepth, plan.applicationEntrypointPolicy, plan.templateAnalysisBreadth,
            );
          });
          if (compact) return projectOwnership(compact);
        }
        const app = openedApp ?? this.openPlannedApp(plan, transaction, cachePreflight);
        openedApp = app;
        return projectOwnership(app.answerRoutedQuery({
          ...canonicalRequest,
          inquiryProfile,
        }, request.pagePolicy ?? null, transaction));
      },
    );
    const app = openedApp ?? cachedBefore;
    // A script pull does not spend an editor HTML gesture or rebind the last template plan.
    if (plan.documentDemand?.subject.endsWith('.html') && app && result.result === SemanticRuntimeAnswerResult.Answered
      && (result.selection === SemanticRuntimeAnswerSelection.Exact
        || result.selection === SemanticRuntimeAnswerSelection.NotApplicable)) {
      this.lastDocumentByGeneration.set(app.analysisGenerationReference, plan.documentDemand.subject);
      if (canonicalRequest.kind === SemanticAppQueryKind.AppDiagnostics && inquiryProfile === 'lsp-diagnostics') {
        if (plan.planningReads.length === 0 && plan.analysisDepth === SemanticAppAnalysisDepth.BindingObservation) {
          this.diagnosticPlans.set(app, { ...plan, telemetry: null });
        }
        this.rememberDiagnostic(plan.project, plan.documentDemand.subject, app, cachedBefore != null);
      } else if (managedEntry && !requireInputCoverage
        // A first menu can seed a fresh app, not displace a sibling's last cursor.
        && (canonicalRequest.kind === SemanticAppQueryKind.TemplateCursorInfo
          || canonicalRequest.kind === SemanticAppQueryKind.TemplateCompletions && !this.cursorPlans.has(app))
        && plan.planningReads.length === 0 && plan.analysisDepth === SemanticAppAnalysisDepth.BindingObservation) {
        this.cursorPlans.set(app, { ...plan, telemetry: null });
      }
    }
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
    // Capture the order once, before project selection can call back into the host. A refusal
    // must stay with its own request even if the caller reuses the original array.
    const requested = [...request.queries];
    const refusals = requested.map(answerSemanticAppQuerySelectorProblem);
    // Only admitted rows can choose a project, widen the app, demand handles or change retention.
    const accepted = requested.filter((_, index) => !refusals[index]);
    const inquiryProfile = normalizeSemanticRuntimeInquiryProfile(
      request.inquiryProfile ?? defaultInquiryProfileForRoutedAppQueryBatch(accepted),
    );
    const demand = {
      queries: accepted,
      sourceFilePath: request.sourceFilePath,
      analysisDepth: request.analysisDepth,
      templateAnalysisBreadth: request.templateAnalysisBreadth,
      appRetention: request.appRetention,
      typeSystemDependencyCacheClearPolicy: request.typeSystemDependencyCacheClearPolicy,
    };
    const started = request.telemetry == null ? null : performance.now();
    const validation = new ComputationReadValidationScope();
    const paths = appQueryBatchSourceFilePaths(demand);
    let plan = accepted.every(isRuntimeStaticAppQuery) ? null : this.planOpenApp({
      projectKey: request.projectKey,
      sourceFilePath: paths[0] ?? null,
      analysisDepth: routedAppQueryBatchAnalysisDepth(demand),
      applicationEntrypointPolicy: request.applicationEntrypointPolicy,
      templateAnalysisBreadth: routedAppQueryBatchTemplateAnalysisBreadth(demand),
      includeAuthoringTemplates: request.includeAuthoringTemplates ?? appQueryBatchNeedsAuthoringTemplates(accepted),
      authoringTemplateSourceFiles: request.authoringTemplateSourceFiles ?? appQueryBatchAuthoringTemplateSourceFiles(accepted),
      authoringTemplateLimit: request.authoringTemplateLimit,
      telemetry: { ...request.telemetry, inquiryProfile },
    }, validation, paths, accepted.some(appQueryNeedsReferenceFamily));

    const pagePolicy = request.pagePolicy ?? null;
    const queries = requested.map((query, index) => {
      if (refusals[index]) return query;
      if (!plan || isRuntimeStaticAppQuery(query)) {
        return bindRuntimeStaticQueryPage(this.workspace.workspaceKey, query, pagePolicy);
      }
      return bindProjectQueryPage(
        this.pageIncarnation, plan.project, canonicalizeAppQueryForProject(plan.project, query), pagePolicy,
      );
    });
    const admitted = queries.filter((_, index) => !refusals[index]);
    // The automatic menu needs the complete diagnostic scan in this file,
    // not every rendered template. An explicit menu also needs the two
    // cursor explanations. Do not silently include unrelated batch rows.
    const first = admitted[0];
    if (plan && request.documentActionMenu && first?.kind === SemanticAppQueryKind.TemplateCodeActions
      && (admitted.length === 1 || (admitted.length === 3
        && admitted[1]?.kind === SemanticAppQueryKind.BindingUncertaintyExplanation
        && admitted[2]?.kind === SemanticAppQueryKind.AttributeInterpretationExplanation))
      && paths.length === 1 && admitted.length === requested.length
      && admitted.every(q => q.cursor?.filePath === first.cursor?.filePath && q.detail == null)
      && !request.includeAppProfile && !request.includeAppQueryClaimProfiles) {
      plan = this.documentRuntimePlan(plan, {
        ...first, inquiryProfile, appRetention: request.appRetention,
        authoringTemplateSourceFiles: request.authoringTemplateSourceFiles,
        authoringTemplateLimit: request.authoringTemplateLimit,
      }, validation, true);
    }
    const evaluation: ProjectQueryEvaluation = {};
    const rows = (transaction: SemanticAnswerTransaction, app?: SemanticApp) => queries.map((query, index) => {
      const child = { ...query, inquiryProfile: query.inquiryProfile ?? inquiryProfile };
      const row = semanticAppQueryCatalogRow(child.kind);
      const profile = normalizeSemanticRuntimeInquiryProfile(child.inquiryProfile);
      const refusal = refusals[index] ?? null;
      let result: SemanticRuntimeAnswer<unknown>;
      if (refusal || !plan || row.runtimeBoundary === 'runtime-static') {
        result = this.answerWorkspaceQuery(child, refusal, profile, pagePolicy, transaction);
      } else if (row.runtimeBoundary !== 'app-world') {
        result = this.answerProjectQuery(plan, child, profile, pagePolicy, transaction, evaluation);
      } else {
        if (!app) throw new Error(`Missing app for admitted query '${child.kind}'.`);
        result = app.answerRoutedQuery(child, pagePolicy, transaction);
      }
      return {
        index, queryKind: child.kind,
        materializationPolicy: semanticAppQueryMaterializationPolicy(child, row.materializationPolicy),
        answer: result,
      };
    });

    const batch = {
      inquiryProfile,
      queryKind: 'app-query-batch',
      responsePolicyKey: semanticRuntimePagePolicyReuseKey(pagePolicy),
      materializationPolicy: semanticAppQueryBatchMaterializationPolicy(admitted),
      kernelBoundary: 'observe-only' as const,
    };
    if (!plan) {
      const answer = this.answerRuntimeQuery({
        ...batch, queryKey: semanticRuntimePreAppWorldQueryBatchKey(queries),
      }, transaction => appQueryBatchAnswer(rows(transaction)));
      return projectSemanticAppQueryBatchContinuations(queries, answer);
    }

    const projectBatch = {
      ...batch,
      locusKey: semanticRuntimeRoutedAppQueryBatchLocusKey(plan.project.projectKey, admitted),
      epochKeys: semanticRuntimeRoutedAppQueryBatchEpochKeys(
        this.workspace.workspaceKey, plan.project.projectKey, plan.project.inputGeneration.revision, admitted,
      ),
      planningReads: plan.planningReads,
      projectInputGenerations: [plan.project.inputGeneration],
    };
    if (admitted.every(isAppWorldFreeAppQuery)) {
      // Child leases compose their actual generations into the root, including retained children.
      const answer = this.answerRuntimeQuery({
        ...projectBatch,
        queryKey: semanticRuntimeAppWorldFreeQueryBatchKey(plan.project.projectKey, plan.analysisDepth, queries),
      }, transaction => appQueryBatchAnswer(rows(transaction), plan));
      return projectSemanticAppQueryBatchContinuations(queries, withAppWorldFreeEvaluationProfile(
        answer, appWorldFreeEvaluationProfileSummary(evaluation, request.telemetry),
      ));
    }

    assertCompatibleRoutedAppRetention(demand);
    const preflight = this.readAppCachePreflight(plan, validation);
    const planned = started == null ? null : performance.now();
    const disposable = shouldDisposeAppAfterRoutedQuery(demand, inquiryProfile);
    const disposeApp = disposable && (preflight.cachedApp == null || request.appRetention === 'dispose-app');
    const clearPolicy = normalizeTypeSystemDependencyCacheClearPolicy(
      typeSystemDependencyCacheClearPolicyForRoutedQuery(demand, inquiryProfile),
    );
    const { includeAppProfile, includeAppQueryClaimProfiles } = request;
    const profilesRequested = includeAppProfile === true || includeAppQueryClaimProfiles === true;
    let opened: SemanticApp | undefined;
    const result = this.answerRuntimeQuery({
      ...projectBatch,
      queryKey: semanticRuntimeRoutedAppQueryBatchKey({ queries, includeAppProfile, includeAppQueryClaimProfiles }, plan),
      responsePolicyKey: routedAnswerReuseKey(pagePolicy, preflight, admitted),
      readComputationGenerations: () => opened ? [opened.analysisGenerationReference] : [],
      shouldReuseRetainedAnswer: () => !profilesRequested && (disposable || preflight.cachedApp != null),
      disposeAnswerSideEffects: transaction => this.disposeRoutedAppAnswerSideEffects(
        disposeApp ? opened ?? preflight.cachedApp : null, clearPolicy, transaction.token,
      ),
    }, transaction => {
      opened = this.openPlannedApp(plan, transaction, preflight);
      const answers = rows(transaction, opened);
      const summary = profilesRequested ? opened.cacheSummary(8, false, transaction.token) : null;
      return appQueryBatchAnswer(answers, plan, {
        shape: opened.analysisShape(),
        profilesRequested,
        appProfile: includeAppProfile ? summary?.profile ?? null : null,
        appQueryClaimProfiles: includeAppQueryClaimProfiles ? summary?.queryClaimProfiles ?? [] : [],
      });
    });
    const profiled = started == null || planned == null ? result : withRoutedAnswerProfile(result, started, planned);
    return projectSemanticAppQueryBatchContinuations(queries, profiled, disposeApp);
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
    // App-epoch profiles retain unbounded claim metadata until the owner retires. A comparison's
    // private epoch retires inside this transaction, so its graph must not outlive the operation.
    // Session profiles keep the usual bounded retention and exact retained-answer validation.
    const queryClaims = input.isolatedAppEpoch
      && queryClaimRetentionPolicyForProfile(input.inquiryProfile).retentionKind === QueryClaimRetentionKind.RetainForAppEpoch
      ? new QueryClaimGraph(input.inquiryProfile)
      : this.runtimeQueryClaimsForProfile(input.inquiryProfile);
    return answerAnalysisClaim(this, {
      ...input,
      graph: queryClaims,
      parent: enclosingTransaction,
      kernel: input.kernelBoundary ?? 'dispose-answer-local',
      request: {
        queryKind: input.queryKind,
        queryKey: input.queryKey,
        responsePolicyKey: input.responsePolicyKey,
        locusKey: input.locusKey ?? semanticRuntimeWorkspaceLocusKey(this.workspace.workspaceKey),
        epochKeys: input.epochKeys ?? [semanticRuntimeWorkspaceEpochKey(this.workspace.workspaceKey)],
        materializationPolicy: input.materializationPolicy,
      },
    }, materialize);
  }

  /** @internal Create one exact answer-basis builder rooted in this runtime's resolved source world. */
  createAnalysisReceiptBuilder(): SemanticRuntimeAnalysisReceiptBuilder {
    return new SemanticRuntimeAnalysisReceiptBuilder(this.workspace.sourceWorld, this.analysisLifetime);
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
    const observeReads = () => {
      for (const { scope } of scopes) {
        builder.observeProjectInputReads(scope.readRegisteredInputs());
      }
    };
    const run = (index: number): TValue => {
      const entry = scopes[index];
      return entry == null
        ? materialize()
        : entry.generation.withReadScope(entry.scope, () => run(index + 1));
    };
    transaction.enterBuilder(builder);
    const outermost = !this.activeAnalysisTransactions.has(transaction.token);
    if (outermost) this.activeAnalysisTransactions.set(transaction.token, transaction);
    try {
      let result: TValue;
      try {
        result = run(0);
      } catch (error) {
        try {
          observeReads();
        } catch (readError) {
          throw failureWithEvidence(error, readError, 'Failed to capture lazy reads from a failed semantic answer.');
        }
        throw error;
      }
      observeReads();
      return result;
    } finally {
      // Late reads can themselves fail (two revisions of one input). Never leave that
      // answer on the active path of a subsequent unrelated request.
      if (outermost) this.activeAnalysisTransactions.delete(transaction.token);
      transaction.leaveBuilder(builder);
    }
  }

  /** @internal Whether an opaque graph token belongs to a currently materializing answer in this runtime. */
  isAnalysisTransactionTokenActive(token: object): boolean {
    return this.activeAnalysisTransactions.has(token);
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

  /** @internal Compose a retained historical proof with this invocation's reads without mutating the live owner. */
  composeRetainedAnalysisReceipt(
    owner: SemanticRuntimeAnalysisReceiptBuilder,
    lease: SemanticRuntimeAnalysisReceipt,
  ): SemanticRuntimeAnalysisReceipt {
    const aggregate = this.createAnalysisReceiptBuilder();
    aggregate.observeBuilder(owner);
    aggregate.observeReceipt(lease);
    return aggregate.seal();
  }

  private runtimeQueryClaimsForProfile(
    profile: string | null | undefined,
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
    const sourceFilePath = normalizeSourceFilePathOption(request.sourceFile?.filePath ?? request.sourceFilePath);
    if (request.projectKey != null) {
      const project = selectProject(this.workspace.projects, request.projectKey);
      // Source invalidation also prunes the containing project epoch. Match
      // routed admission before permitting a readable external-file fallback.
      if (sourceFilePath != null) this.assertSourcePathCompatibleWithProject(project, sourceFilePath);
      return project;
    }
    return sourceFilePath == null ? null : this.selectProjectForSourceFile(sourceFilePath);
  }

  private planOpenApp(
    options: OpenSemanticAppOptions,
    validationScope?: ComputationReadValidationScope,
    sourceFilePaths: readonly string[] = [],
    projectWideAuthoring = false,
    // Only a speculative named document can plan against an already selected frame.
    // It may read the exact installed app, never acquire or publish from this plan.
    probe?: DocumentPreflight,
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
      // A rejected claim suggests which pull to issue first; only the selected
      // generation can recheck it. A match still requires ordinary validation.
      const recheck = probe && 'recheck' in probe ? probe.recheck : undefined;
      const project = options.projectKey != null
        ? probe && 'incumbent' in probe
          ? probe.incumbent
          : this.captureProject(selectProject(this.workspace.projects, options.projectKey), validationScope, recheck)
        : projectSelectionSourceFilePath == null
          ? this.selectDefaultProject(validationScope)
          : this.captureProject(this.selectProjectForSourceFile(projectSelectionSourceFilePath), validationScope, recheck);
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
    const { project } = plan;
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
    const result = this.replaceProject(plan, transactionToken, replacementProof => {
      const demand = plan.documentDemand;
      const attempt = this.appAnalysisComputations.prepare(project, demand ? {
        ...plan,
        documentProjection: isTemplateDemand(plan),
        runtimeTemplateFiles: demand.files,
        previousTemplateDiagnostics: demand.previousDiagnostics,
        authoringTemplateSourceFiles: demand.supplementalSource
          ? [...plan.authoringTemplateSourceFiles, demand.supplementalSource].sort() : plan.authoringTemplateSourceFiles,
      } : plan, replacementProof);
      if (demand?.supplementalSource && !attempt.candidateEmission.templates.runtimeScope) {
        // A standalone sibling can introduce a writer absent from the requested
        // graph. Never publish its broadened selection without a scope proof.
        attempt.discard();
        return this.appAnalysisComputations.prepare(project, plan).commit();
      }
      return attempt.commit();
    });
    return this.acceptApp(plan, result);
  }

  private acceptApp(plan: SemanticAppOpenPlan, result: AureliaAppWorldProjectComputationResult): SemanticApp {
    const {
      project, analysisDepth, applicationEntrypointPolicy, templateAnalysisBreadth, includeAuthoringTemplates,
      includeCompilerOccurrencePrecedents, authoringTemplateLimit,
      nominatedEntry, conventionTransformAdmissionsIdentityKey,
    } = plan;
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
        pageEpoch: `${this.pageIncarnation}|${result.committedGeneration.key}`,
        frameworkProfile: plan.frameworkProfile ?? project.projectConfiguration.frameworkProfile,
        analysisDepth,
        applicationEntrypointPolicy,
        templateAnalysisBreadth,
        includeAuthoringTemplates,
        includeCompilerOccurrencePrecedents,
        authoringTemplateSourceFileCount: committedEmission.templates.authoringTemplateSourceFiles.length,
        authoringTemplateLimit,
        nominatedEntryIdentityKey: nominatedEntry?.identityKey ?? null,
        conventionTransformAdmissionsIdentityKey,
        kernelMarker,
      },
      this.inspectRenamePeer,
    );
    this.appsByCacheKey.set(appCacheKey(plan, committedEmission.documentProjection || committedEmission.templates.runtimeScope != null), app);
    this.lastProjectUse.set(app, ++this.projectUseOrdinal);
    return app;
  }

  /** Only a positive sharing edge can require this second, isolated look.
   * Import the peer's exact proof, never its app, handles or query claims. */
  private readonly inspectRenamePeer: InspectRenamePeer = (projectKey, receipt, read) => {
    const plan = this.planOpenApp({
      projectKey, includeAuthoringTemplates: true, analysisDepth: SemanticAppAnalysisDepth.BindingObservation,
      templateAnalysisBreadth: SemanticTemplateAnalysisBreadth.ResourceLocal,
      applicationEntrypointPolicy: SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs,
    });
    receipt.observeProjectInputReads(plan.planningReads);
    return this.withInspectionApp(plan, receipt, undefined, 'allow-exact', read);
  };

  private replaceProject<T>(
    plan: SemanticAppOpenPlan,
    transactionToken: object | undefined,
    acquire: (replacementProof?: object) => T,
  ): T {
    const { project, applicationEntrypointPolicy } = plan;
    try {
      // Acquisition always proves the entrypoint policy. Only pay for an
      // additional, earlier proof when we have something to release *before*
      // acquisition. A live app widening its demand needs no such mutation.
      const revoked = (app: SemanticApp) =>
        app.project.projectKey === project.projectKey && !app.project.inputGeneration.isCurrent();
      let replacementProof: object | undefined;
      if ([...this.appsByCacheKey.values()].some(revoked)) {
        replacementProof = this.appAnalysisComputations.requireSupportedApplicationEntrypoints(project, applicationEntrypointPolicy);
        // A replacement may still be cancelled in acquisition, preparation or
        // commit. A shape mismatch alone cannot retire a live app's query
        // targets. Release only irrevocably revoked owners before rebuilding
        // checker data; the committed replacement reclaims the rest below.
        for (const app of this.appsByCacheKey.values()) {
          if (revoked(app)) {
            app.disposeAnswerState(QueryClaimDisposalReason.AppEpochDisposed, transactionToken);
          }
        }
      }
      return acquire(replacementProof);
    } catch (error) {
      if (isSemanticApplicationEntrypointSelectionRequiredError(error)) {
        const disposed = this.disposeStaleProjectAppEpochsAfterRefusal(
          project.projectKey, QueryClaimDisposalReason.AppEpochDisposed,
        );
        const ownership = this.appAnalysisComputations.authorityFor(project.projectKey).ownership();
        if (ownership && !ownership.isCurrent()) this.appAnalysisComputations.retire(ownership);
        if (disposed || (ownership && !ownership.isAdmitted())) {
          this.typeSystemProjects.retire(project.projectKey);
          this.projectEvaluations.retireProject(project.projectKey);
          this.typeSystemProjects.compactProgramSources();
        }
      }
      throw error;
    }
  }

  private readAppCachePreflight(
    plan: SemanticAppOpenPlan,
    validationScope?: ComputationReadValidationScope,
    projection?: CacheProjection,
  ): SemanticAppCachePreflight {
    const cachedApp = this.readCachedApp(plan, validationScope, projection);
    return Object.freeze({
      plan, cachedApp,
      usingWiderGraph: cachedApp != null && this.appsByCacheKey.get(appCacheKey(plan)) !== cachedApp,
    });
  }

  private readCachedApp(
    plan: SemanticAppOpenPlan,
    validationScope?: ComputationReadValidationScope,
    projection?: CacheProjection,
  ): SemanticApp | null {
    const exactCacheKey = appCacheKey(plan);
    const exact = this.appsByCacheKey.get(exactCacheKey);
    if (exact?.isCurrent(validationScope) === true) {
      return this.cachedAppHit(exactCacheKey, exact);
    }
    for (const [key, app] of this.appsByCacheKey) {
      if (
        app !== exact
        && app.isCurrentForCacheRequest(plan, validationScope, projection)
      ) {
        return this.cachedAppHit(key, app);
      }
    }
    return null;
  }

  private cachedAppHit(key: string, app: SemanticApp): SemanticApp {
    this.lastProjectUse.set(app, ++this.projectUseOrdinal);
    // One callback can visit several projects before the very first idle trim.
    if (this.appsByCacheKey.size > 1) {
      this.appsByCacheKey.delete(key);
      this.appsByCacheKey.set(key, app);
    }
    return app;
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
    for (const transaction of this.activeAnalysisTransactions.values()) {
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
    recheck?: readonly string[],
  ): ProjectBootFrame {
    return project.forInputGeneration(this.workspace.projectInputAuthority.capture(project, validationScope, recheck));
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
    lines.push('Cached apps: none; pass appRetention=retain-app when multiple queries should share one app epoch.');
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
    lines.push('Next: set typeSystemDependencyCacheClearPolicy only after the dependency-cache bucket above explains the CPU-vs-memory trade-off.');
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

// Keep parent metadata and compact guidance on one product. The three
// claim paths still own their different reads, lifetimes and profiles.
function appQueryBatchAnswer(
  rows: SemanticRuntimeAppQueryBatchResult['rows'],
  plan?: SemanticAppOpenPlan,
  opened?: Pick<SemanticRuntimeAppQueryBatchResult, 'appProfile' | 'appQueryClaimProfiles'> & {
    shape: ReturnType<SemanticApp['analysisShape']>;
    profilesRequested: boolean;
  },
): SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult> {
  const app = opened?.shape;
  const batch = {
    projectKey: plan?.project.projectKey ?? null,
    analysisDepth: app?.analysisDepth ?? plan?.analysisDepth ?? null,
    applicationEntrypointPolicy: app?.applicationEntrypointPolicy ?? null,
    templateAnalysisBreadth: app?.templateAnalysisBreadth ?? null,
    includeAuthoringTemplates: app?.includeAuthoringTemplates ?? false,
    authoringTemplateSourceFileCount: app?.authoringTemplateSourceFileCount ?? 0,
    authoringTemplateLimit: app ? app.authoringTemplateLimit : 0,
    queryCount: rows.length,
    rows,
    appWorldOpened: app != null,
    appProfile: opened?.appProfile ?? null,
    appQueryClaimProfiles: opened?.appQueryClaimProfiles ?? [],
  };
  const summary = !plan
    ? `Answered ${rows.length} pre-app-world query claim(s) without selecting a project or opening an app epoch.`
    : !app
      ? `Answered ${rows.length} app-world-free query claim(s) for '${plan.project.projectKey}' without opening an app epoch.`
      : `Answered ${rows.length} routed app query claim(s) for '${plan.project.projectKey}' at analysisDepth='${app.analysisDepth}'.`;
  const result = answer(
    SemanticRuntimeAnswerResult.Answered,
    summary,
    { ...batch, displayText: appQueryBatchDisplayText(batch, opened?.profilesRequested === true) },
    COMPLETE_COLLECTION_ANSWER_OPTIONS,
  );
  return app ? withAnswerAppAnalysisShape(
    result, app.analysisDepth, app.applicationEntrypointPolicy, app.templateAnalysisBreadth,
  ) : result;
}

const APP_QUERY_BATCH_DISPLAY_ROW_LIMIT = 8;

function appQueryBatchDisplayText(
  input: Omit<SemanticRuntimeAppQueryBatchResult, 'displayText'>, profilesRequested: boolean,
): string {
  const lines = [
    input.projectKey == null
      ? `Batch: ${input.queryCount} pre-app-world query claim(s); no app epoch opened.`
      : `Batch: ${input.queryCount} query claim(s) for ${input.projectKey}; analysisDepth=${input.analysisDepth ?? 'none'}; `
        + `applicationEntrypoints=${input.applicationEntrypointPolicy ?? 'none'}; `
        + `templateAnalysis=${input.templateAnalysisBreadth ?? 'none'}; appWorld=${input.appWorldOpened ? 'opened' : 'not opened'}.`,
  ];
  if (input.includeAuthoringTemplates) {
    lines.push(input.authoringTemplateSourceFileCount === 0
      ? 'Authoring graph: project-wide selection.'
      : `Authoring graph: ${input.authoringTemplateSourceFileCount} selected source file(s).`);
  }
  // Sample exception labels and omission reasons independently: the only
  // affected diagnostic might follow eight invalid children. No child
  // display text is inspected, and the number of groups is bounded by the
  // issuer's reason vocabulary rather than the number of unique messages.
  let exceptions = 0;
  const samples: string[] = [];
  const omissions = new Map<SemanticDiagnosticOmission, {
    count: number; labels: string[]; depth: SemanticRuntimeAnswer<unknown>['analysisDepth'];
  }>();
  for (const { index, queryKind, answer } of input.rows) {
    if (answer.result !== SemanticRuntimeAnswerResult.Answered
      || answer.coverage !== SemanticRuntimeAnswerCoverage.Complete
      || (answer.selection !== SemanticRuntimeAnswerSelection.Exact
        && answer.selection !== SemanticRuntimeAnswerSelection.NotApplicable)) {
      exceptions++;
      if (samples.length < APP_QUERY_BATCH_DISPLAY_ROW_LIMIT) {
        samples.push(`#${index + 1} ${queryKind} result=${answer.result}, selection=${answer.selection}, coverage=${answer.coverage}`);
      }
    }
    if (answer.result !== SemanticRuntimeAnswerResult.Answered || !answer.diagnosticOmissions) continue;
    for (const reason of answer.diagnosticOmissions) {
      let group = omissions.get(reason);
      if (!group) {
        group = { count: 0, labels: [], depth: answer.analysisDepth };
        omissions.set(reason, group);
      }
      group.count++;
      if (group.labels.length < APP_QUERY_BATCH_DISPLAY_ROW_LIMIT) group.labels.push(`#${index + 1} ${queryKind}`);
    }
  }
  if (exceptions) lines.push(`Child exceptions (${exceptions}): ${samples.join('; ')}.`);
  for (const [reason, { count, labels, depth }] of omissions) {
    const more = count > labels.length ? `, +${count - labels.length} more` : '';
    lines.push(`${labels.join(', ')}${more}: ${diagnosticOmissionNotice(reason, depth)}`);
  }
  for (const row of input.rows.slice(0, APP_QUERY_BATCH_DISPLAY_ROW_LIMIT)) {
    lines.push(`${row.index + 1}. ${row.queryKind} [${row.materializationPolicy}]: ${row.answer.summary}`);
    if (row.answer.result === SemanticRuntimeAnswerResult.Answered) {
      const rollup = readBindingSummaryRollup(row.answer.value);
      if (rollup != null) lines.push(`   ${trimDisplayLine(rollup)}`);
    }
  }
  if (input.queryCount > APP_QUERY_BATCH_DISPLAY_ROW_LIMIT) {
    lines.push(`... ${input.queryCount - APP_QUERY_BATCH_DISPLAY_ROW_LIMIT} more query claim(s) omitted from text.`);
  }
  lines.push(profilesRequested
    ? 'Profiling fields were included by explicit request; keep them off for ordinary MCP app-building orientation.'
    : 'Profiles: omitted; use includeAppProfile/includeAppQueryClaimProfiles only for telemetry work.');
  return lines.join('\n');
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

function analysisLimitationsAnswer(
  project: ProjectBootFrame,
  projection: ReturnType<typeof projectSemanticAnalysisLimitations>,
  page?: SemanticRuntimePageInput,
): SemanticRuntimeAnswer<SemanticAnalysisLimitationsResult> {
  const paged = pageRows(projection.rows, page);
  const resultWithoutRows = {
    projectKey: project.projectKey,
    policyFile: {
      filePath: project.projectConfiguration.filePath,
      exists: project.projectConfiguration.exists,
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

type DiagnosticDisplayEvidence = Pick<SemanticAppDiagnosticsResult, 'templateScope' | 'typeScript' | 'diagnosticTotals'>;

function appDiagnosticsDisplayText(
  rows: readonly SemanticAppDiagnosticRow[],
  total: number,
  evidence: DiagnosticDisplayEvidence,
  notice: string | null,
): string {
  const lines = [
    `Diagnostics: returned ${rows.length} of ${total} row(s).`,
    ...appDiagnosticTotalsText(total, evidence, notice),
  ];
  if (rows.length > 0) {
    const frameworkCodes = runtimeUniqueValues(rows, (row) => row.frameworkErrorCode, RUNTIME_DISPLAY_LIST_LIMIT);
    if (frameworkCodes.length > 0) {
      lines.push(`Framework codes on this page: ${frameworkCodes.join(', ')}.`);
    }
    const kinds = runtimeUniqueValues(rows, row => `${row.diagnosticDomain}/${row.diagnosticKind}`, RUNTIME_DISPLAY_LIST_LIMIT);
    lines.push(`Sample kinds on this page: ${kinds.join(', ')}.`);
  }
  return lines.join('\n');
}

// Count the selected diagnostics, not the returned clusters: a cluster can
// represent several rows and a size-zero page deliberately contains none.
function appDiagnosticTotalsText(
  total: number,
  { diagnosticTotals, typeScript, templateScope }: DiagnosticDisplayEvidence,
  notice: string | null,
): string[] {
  const scope = typeScript == null
    ? 'Scope: available products only; excludes TypeScript diagnostics and query-time type projections.'
    : semanticTypeScriptEnvironmentDisplayText(typeScript);
  const lines = [diagnosticTemplateScopeText(templateScope), scope];
  if (notice != null) lines.push(notice);
  if (total === 0) {
    if (notice == null) lines.push('Pressure: no app diagnostics in this projection.');
  } else {
    lines.push(
      `Severity (all diagnostic rows): ${runtimeCountEntriesDisplay(Object.entries(diagnosticTotals.severity))}.`,
      `Domains (all diagnostic rows): ${runtimeCountEntriesDisplay(Object.entries(diagnosticTotals.domain))}.`,
    );
  }
  return lines;
}

function includeTypeScriptDiagnostics(query: Pick<SemanticAppQuery, 'diagnosticProjection'>): boolean {
  return query.diagnosticProjection !== 'available-products';
}

function appDiagnosticSummaryDisplayText(
  rows: readonly SemanticAppDiagnosticSummaryRow[],
  total: number,
  evidence: DiagnosticDisplayEvidence,
  notice: string | null,
): string {
  const covered = rows.reduce((count, row) => count + row.count, 0);
  const lines = [
    `Diagnostic clusters: ${rows.length} on this page, covering ${covered} of ${total} diagnostic row(s).`,
    ...appDiagnosticTotalsText(total, evidence, notice),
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
  return runtimeCountEntriesDisplay([...counts.entries()]);
}

function runtimeCountEntriesDisplay(entries: [string, number][]): string {
  if (entries.length === 0) {
    return 'none';
  }
  return entries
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
  { access, result }: ProjectQueryEvaluation,
  telemetry: OpenSemanticAppOptions['telemetry'],
): SemanticRuntimeAppWorldFreeProfileSummary | null {
  return access == null || result == null || telemetry == null
    ? null
    : semanticRuntimeAppWorldFreeProfileSummary(access, result, normalizeCacheOverviewRowLimit(null));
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

/** Only the verdict escapes a peer inspection. Its portable input and
 * semantic reads are added to the requesting answer before the peer retires. */
type InspectRenamePeer = (
  projectKey: string, receipt: SemanticRuntimeAnalysisReceiptBuilder, read: (app: SemanticApp) => PeerRenameLimit | null,
) => PeerRenameLimit | null;

/** One dynamic scope per app materialization. Nested answers join the same
 * transaction but collect evidence in their own receipt builder. */
interface ActiveAppQuery {
  readonly receipt: SemanticRuntimeAnalysisReceiptBuilder;
  readonly inquiryProfile: SemanticRuntimeInquiryProfile;
  readonly pagePolicy: SemanticRuntimePagePolicy | null;
  readonly transaction: SemanticAnswerTransaction;
}

// Only an editor proposal validating this exact app can borrow committed pairs.
const retainedOwnership = Symbol('retained-ownership');

/** Open app facade. It owns one project-level semantic app-world emission and compact query entrypoints. */
export class SemanticApp {
  private readonly answerLocalKernelOwner: object;
  private readonly routeQueries: SemanticAppRouteQueries;
  private readonly defaultQueryClaims: QueryClaimGraph;
  private readonly queryClaimsByProfile = new Map<SemanticRuntimeInquiryProfile, QueryClaimGraph>();
  private activeQuery: ActiveAppQuery | null = null;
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
    inspectRenamePeer: InspectRenamePeer,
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
      runtime.workspace.projects.length < 2 ? undefined : (sources, member) => {
        if (!this.activeQuery) throw new Error('Workspace rename evidence requires an active query.');
        const { receipt } = this.activeQuery;
        return peerRenameLimit(runtime.workspace, appEmission, sources, receipt,
          member && (key => inspectRenamePeer(key, receipt, peer => peer.templateQueries.peerMemberUse(member))));
      },
    );
    this.answerLocalKernelOwner = appGeneration.computationAuthority.claimAnswerLifetime();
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
    return this.activeQuery == null
      ? this.readCurrentEmission()
      : this.appGeneration.readCommittedEmission();
  }

  /** @internal Detached build consumers need the full proof even on re-entry
   * from a query whose own optimistic reads have not yet been validated. */
  readCurrentEmission(): AureliaAppWorldProjectEmission {
    return this.appGeneration.emission;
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
    if (this.activeQuery != null) {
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

  /** @internal Only a projection under the enclosing app-generation proof. */
  [retainedOwnership](): SemanticTemplateDocumentOwnershipResult {
    const emission = this.committedEmission;
    const scope = emission.templates.runtimeScope;
    return scope ? readComponentTemplateOwnership(this.runtime.workspace.store, emission, scope.ownershipDefinitions)
      : readSemanticTemplateDocumentOwnership(this.runtime.workspace.store, emission);
  }

  /** @internal Selection only; a matching scan is not permission to publish its results. */
  hasCursorScan(filePath: string): boolean {
    return hasDocumentScan(this.runtime.workspace.store, this.runtime.workspace.rootDir, this.committedEmission, filePath);
  }

  /** @internal Cheap cache-shape rejection followed by one exact currentness proof for a compatible variant. */
  isCurrentForCacheRequest(
    plan: SemanticAppOpenPlan,
    validationScope?: ComputationReadValidationScope,
    projection?: CacheProjection,
  ): boolean {
    return this.matchesCacheRequest(plan, () => this.isCurrent(validationScope), projection);
  }

  /** @internal Selection only. A task may try the current issuer, not serve
   * an answer without the input barrier, claim validation and managed delivery. */
  canProposeDocument(plan: SemanticAppOpenPlan): boolean {
    return this.matchesCacheRequest(plan, () => this.appGeneration.currentnessWitness.isCurrent());
  }

  private matchesCacheRequest(
    plan: SemanticAppOpenPlan,
    checkIssuer: () => boolean,
    projection?: CacheProjection,
  ): boolean {
    const { includeAuthoringTemplates, authoringTemplateSourceFiles, authoringTemplateLimit } = plan;
    const scope = this.committedEmission.templates.runtimeScope;
    const partial = this.committedEmission.documentProjection || scope != null;
    // The input contract consumes both a selected runtime cursor and all mounted
    // compiler worlds. A catalog, a writer or a script alone does not prove both.
    if (partial && projection === 'task-availability') {
      const file = authoringTemplateSourceFiles[0];
      const selected = file && plan.project.sourceOwnership.resolveWorkspacePath(file);
      if (!scope || !selected || selected.kind !== 'resolved'
        || selected.source.admission.role !== SourceFileRole.Template
        || !scope.files.includes(selected.source.hostPath) || !this.committedEmission.templates.mountedCatalog) return false;
    }
    const projected = projection === 'editor-symbols' || projection === 'editor-ownership'
      || projection === 'editor-limitations' || projection === 'editor-inventory' || projection === 'task-availability';
    // The script's issue rows (including observation errors) were produced
    // independently of the project-wide getter inventory. Borrow them only
    // for the exact companion pull. This is NOT a compiler-only projection:
    // the owner and runtime coverage test below must still accept the script.
    if (this.committedEmission.documentProjection && !projected && !isTemplateDemand(plan)
      && !(scope && projection === 'companion-diagnostics')) return false;
    if (scope && !projected
      && !plan.documentDemand?.files.every(file => {
        if (scope.files.includes(file)) return true;
        if (file.endsWith('.html')) return false;
        const template = templateForScriptDiagnostic(this.runtime.workspace.store, this.project,
          this.committedEmission.templates.frontDoor, this.committedEmission.typeSystem, file,
          this.committedEmission.resourceIndex);
        return template != null && scope.files.includes(template);
      })) return false;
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
      || !checkIssuer()
    ) {
      return false;
    }
    const emission = this.appGeneration.readCommittedEmission();
    const { templates } = emission;
    const budgetOmitted = templates.cohortPlan.budgetOmittedTemplateSources.length > 0;
    // Resource declarations, their issues and source spans are project
    // products built before template selection. Omission of an unrelated
    // authoring compilation doesn't remove that component's declaration.
    // Keep ordinary admission, depth and generation checks and paging.
    if (projection === 'editor-symbols') return !budgetOmitted
      && this.cacheRequest.includeAuthoringTemplates && this.cacheRequest.authoringTemplateLimit == null;
    if (partial && projection === 'editor-inventory') return templates.mountedCatalog != null;
    // A project review may keep the active document generation only when
    // the complete pre-template evidence rules out every candidate. A single
    // possible finding (even if suppressed) needs the ordinary full graph.
    if (projection === 'editor-limitations' && (partial || templates.frontDoor.authoringCompilations.length > 0)) {
      return !budgetOmitted
        && configurationExcludesAnalysisLimitations(emission.configuration.readConfiguration(), this.runtime.workspace.store);
    }
    if (!includeAuthoringTemplates) {
      // Compact ownership reads only converged definitions and app compilations.
      // A standalone owner can stay warm across that read, but not across an
      // arbitrary opt-out: even inventory observes authoring compiler worlds.
      return !budgetOmitted
        && (templates.frontDoor.authoringCompilations.length === 0
          || projection === 'compact-ownership' || projection === 'editor-ownership');
    }
    if (plan.exactAuthoringScope || budgetOmitted) {
      // The cap is spent on ordered owners, not files. A narrower selection can free a slot for a
      // different owner, even of the same HTML. Replan rather than reuse a competing cohort's omissions.
      return includeAuthoringTemplates === this.cacheRequest.includeAuthoringTemplates
        && authoringTemplateSourceFiles.length === templates.authoringTemplateSourceFiles.length
        && authoringTemplateSourceFiles.every((file, i) => file === templates.authoringTemplateSourceFiles[i])
        && authoringTemplateLimitSatisfied(templates.authoringTemplateLimit, authoringTemplateLimit);
    }
    // A prior file diagnostic may have run the complete compiler and runtime.
    // A narrower authoring selector is immaterial only when *nothing* was
    // omitted. Never apply this to partial scopes, edits or public app opens.
    if (projection === 'project-references' && authoringTemplateSourceFiles.length === 0
      && this.cacheRequest.includeAuthoringTemplates && this.cacheRequest.authoringTemplateLimit == null
      && templates.cohortPlan.omittedAuthoringDefinitions === 0) return true;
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

  /** @internal A retained graph can exceed the batch minimum. Report the
   * issuing graph without collecting optional profiling data. */
  analysisShape() {
    const {
      analysisDepth, applicationEntrypointPolicy, templateAnalysisBreadth,
      includeAuthoringTemplates, authoringTemplateSourceFileCount, authoringTemplateLimit,
    } = this.cacheRequest;
    return {
      analysisDepth, applicationEntrypointPolicy, templateAnalysisBreadth,
      includeAuthoringTemplates, authoringTemplateSourceFileCount, authoringTemplateLimit,
    };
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
      ...this.analysisShape(),
      ...(emission.templates.runtimeScope == null ? {} : {
        runtimeTemplateFileCount: emission.templates.runtimeScope.files.length,
      }),
      includeCompilerOccurrencePrecedents: this.cacheRequest.includeCompilerOccurrencePrecedents,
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
    pagePolicy: SemanticRuntimePagePolicy | null = this.activeQuery?.pagePolicy ?? null,
  ): SemanticRuntimeAnswer<unknown> {
    // An already-open app consumes the workspace-domain source spellings it returns. Unknown project-relative aliases
    // remain available only as a fallback; the runtime facade is the ambiguity-preserving entry for unbound aliases.
    const refusal = answerSemanticAppQuerySelectorProblem(query);
    if (refusal) {
      // Keep the open app's lifetime checks, but don't resolve a selector we can't consume.
      return this.answerRoutedQueryWithSourcePathReads(query, pagePolicy, this.activeQuery?.transaction ?? null, [], refusal);
    }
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
        this.activeQuery?.transaction ?? null,
        sourcePathReadScope.readRegisteredInputs(),
        null,
      ),
    );
  }

  /**
   * Answer an app query with neutral continuations so an enclosing reusable runtime or batch claim
   * can apply response-envelope policy only after reading its own claim.
   */
  answerRoutedQuery(
    query: SemanticAppQuery,
    pagePolicy: SemanticRuntimePagePolicy | null = this.activeQuery?.pagePolicy ?? null,
    transaction: SemanticAnswerTransaction | null = this.activeQuery?.transaction ?? null,
  ): SemanticRuntimeAnswer<unknown> {
    return this.answerRoutedQueryWithSourcePathReads(query, pagePolicy, transaction, []);
  }

  private answerRoutedQueryWithSourcePathReads(
    query: SemanticAppQuery,
    pagePolicy: SemanticRuntimePagePolicy | null,
    transaction: SemanticAnswerTransaction | null,
    sourcePathReads: readonly SemanticRuntimeProjectInputRead[],
    unsupportedFilterAnswer = answerSemanticAppQuerySelectorProblem(query),
  ): SemanticRuntimeAnswer<unknown> {
    this.appGeneration.readCommittedEmission();
    this.project.inputGeneration.requireCurrent();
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
            this.cacheRequest.pageEpoch,
            query,
          ),
          pagePolicy,
        ),
      };
    }
    // Own the claim and response envelope here, never in the individual dispatch cases.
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
    return answerCurrentQuery(() => this.answerCatalogQuery(query));
  }

  private answerCatalogQuery(query: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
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
        return this.answerOverviewSourceDiagnosticQuery(query);
      case 'observation':
      case 'state':
      case 'i18n':
        return this.answerObservationStateQuery(query);
      case 'resources':
      case 'template':
      case 'rendering':
        return this.answerResourceTemplateRenderingQuery(query);
      case 'binding':
      case 'controls':
        return this.answerBindingControlQuery(query);
      default:
        return this.answerUnsupportedCatalogQuery(query);
    }
  }

  private answerOverviewSourceDiagnosticQuery(query: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.Summary:
        return this.summary();
      case SemanticAppQueryKind.AppOverview:
        return this.overview({
          diagnosticPageSize: query.diagnosticPageSize,
          analysisLimitationPageSize: query.analysisLimitationPageSize,
          openSeamPageSize: query.openSeamPageSize,
        });
      case SemanticAppQueryKind.SourceFiles:
        return this.sourceFiles(query.page, query.detail);
      case SemanticAppQueryKind.UnresolvedModules:
        return this.unresolvedModules(query.page);
      case SemanticAppQueryKind.OpenSeams:
        return this.openSeams(query.page, query.detail, query);
      case SemanticAppQueryKind.OpenSeamSummary:
        return this.openSeamSummary(query.page, query);
      case SemanticAppQueryKind.OpenSeamSites:
        return this.openSeamSites(query.page, query);
      case SemanticAppQueryKind.AnalysisLimitations:
        return this.analysisLimitations(query.page, query.sourceFile);
      case SemanticAppQueryKind.AppDiagnostics:
        return this.appDiagnostics(query);
      case SemanticAppQueryKind.AppDiagnosticSummary:
        return this.appDiagnosticSummary(query);
      case SemanticAppQueryKind.TypeScriptDiagnostics:
        return this.typeScriptDiagnostics(query.page, query.sourceFile);
      case SemanticAppQueryKind.TypeScriptDiagnosticSummary:
        return this.typeScriptDiagnosticSummary(query.page, query.sourceFile);
      case SemanticAppQueryKind.EvaluationIssues:
        return this.evaluationIssues(query.page, query.detail);
      case SemanticAppQueryKind.ConfigurationIssues:
        return this.configurationIssues(query.page, query.detail);
      case SemanticAppQueryKind.DiIssues:
        return this.diIssues(query.page, query.detail);
      case SemanticAppQueryKind.AppTopology:
        return this.appTopology(query.detail, query.includeTypeSurfaces);
      case SemanticAppQueryKind.ValidationIssues:
        return this.validationIssues(query.page, query.detail);
      case SemanticAppQueryKind.FetchClientIssues:
        return this.fetchClientIssues(query.page, query.detail);
      case SemanticAppQueryKind.DialogIssues:
        return this.dialogIssues(query.page, query.detail);
      case SemanticAppQueryKind.FrameworkCapabilityDemands:
        return this.frameworkCapabilityDemands(query.page, query.detail, query.sourceFile);
      case SemanticAppQueryKind.FrameworkCapabilityExplanation:
        return this.frameworkCapabilityExplanation(query);
      case SemanticAppQueryKind.NavigationContext:
        return this.templateQueries.navigationContext(query);
      case SemanticAppQueryKind.RouterOverview:
        return this.routerOverview({
          rowPageSize: query.rowPageSize ?? query.page?.size,
          detail: query.detail,
        });
      default:
        return this.answerUnsupportedCatalogQuery(query);
    }
  }

  private answerObservationStateQuery(query: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.ObservationIssues:
        return this.observationIssues(query.page, query.detail);
      case SemanticAppQueryKind.ComputedObservationDefinitions:
        return this.computedObservationDefinitions(query.page, query.detail);
      case SemanticAppQueryKind.ComputedObserverSources:
        return this.computedObserverSources(query.page, query.detail);
      case SemanticAppQueryKind.ComputedObserverObservedDependencies:
        return this.computedObserverObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        );
      case SemanticAppQueryKind.RuntimeEffects:
        return this.runtimeEffects(query.page, query.detail);
      case SemanticAppQueryKind.RuntimeEffectObservedDependencies:
        return this.runtimeEffectObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        );
      case SemanticAppQueryKind.ProxyObservableEscapes:
        return this.proxyObservableEscapes(query.page, query.detail);
      case SemanticAppQueryKind.RuntimeExpressionAccessUses:
        return this.runtimeExpressionAccessUses(query.page, query.detail);
      case SemanticAppQueryKind.StateStores:
        return this.stateStores(query.page, query.detail);
      case SemanticAppQueryKind.StateGetterBindings:
        return this.stateGetterBindings(query.page, query.detail);
      case SemanticAppQueryKind.StateIssues:
        return this.stateIssues(query.page, query.detail);
      case SemanticAppQueryKind.I18nTranslationKeys:
        return this.i18nTranslationKeys(query.page, query.detail);
      case SemanticAppQueryKind.I18nTranslationBindings:
        return this.i18nTranslationBindings(query.page, query.detail);
      default:
        return this.answerUnsupportedCatalogQuery(query);
    }
  }

  private answerResourceTemplateRenderingQuery(query: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.ResourceInventory:
        return this.resourceInventory(query.page, query.includeTypeSurfaces);
      case SemanticAppQueryKind.ResourceDefinitions:
        return this.resourceDefinitions(query.page, query.detail);
      case SemanticAppQueryKind.ResourceIssues:
        return this.resourceIssues(query.page, query.detail);
      case SemanticAppQueryKind.ResourceVisibility:
        return this.resourceVisibility(query.page, query.detail);
      case SemanticAppQueryKind.TemplateResourceAvailability:
        return this.templateResourceAvailability(query);
      case SemanticAppQueryKind.ResourceAvailabilityExplanation:
        return this.resourceAvailabilityExplanation(query);
      case SemanticAppQueryKind.TemplateCompilations:
        return this.templateQueries.templateCompilations(query.page, query.detail);
      case SemanticAppQueryKind.TemplateDocumentOwnership:
        return this.templateDocumentOwnership(query.detail);
      case SemanticAppQueryKind.AttributeInterpretationExplanation:
        return this.attributeInterpretationExplanation(query);
      case SemanticAppQueryKind.TemplateCompletions:
        return this.templateQueries.templateCompletions(query);
      case SemanticAppQueryKind.TemplateCursorInfo:
        return this.templateQueries.templateCursorInfo(query);
      case SemanticAppQueryKind.TemplateReferences:
        return this.templateQueries.templateReferences(query);
      case SemanticAppQueryKind.TemplateRename:
        return this.templateQueries.templateRename(query);
      case SemanticAppQueryKind.TemplateRenameFromTypeScript:
        return this.templateQueries.templateRenameFromTypeScript(query);
      case SemanticAppQueryKind.TemplateCodeActions:
        return this.templateQueries.templateCodeActions(query);
      case SemanticAppQueryKind.TemplateSemanticTokens:
        return this.templateQueries.templateSemanticTokens(query);
      case SemanticAppQueryKind.TemplateFoldingRanges:
        return this.templateQueries.templateFoldingRanges(query);
      case SemanticAppQueryKind.TemplateInlayHints:
        return this.templateQueries.templateInlayHints(query);
      case SemanticAppQueryKind.TemplateDiagnostics:
        return this.templateQueries.templateDiagnostics(query);
      case SemanticAppQueryKind.RuntimeControllers:
        return this.runtimeControllers(query.page, query.detail);
      case SemanticAppQueryKind.RuntimeWatchers:
        return this.runtimeWatchers(query.page, query.detail);
      case SemanticAppQueryKind.RuntimeWatcherObservedDependencies:
        return this.runtimeWatcherObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        );
      case SemanticAppQueryKind.RuntimeCompositions:
        return this.runtimeCompositions(query.page, query.detail);
      case SemanticAppQueryKind.TemplateContentProjections:
        return this.templateContentProjections(query.page, query.detail);
      default:
        return this.answerUnsupportedCatalogQuery(query);
    }
  }

  private answerBindingControlQuery(query: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
    switch (query.kind) {
      case SemanticAppQueryKind.BindingTargetAccesses:
        return this.bindingTargetAccesses(query.page, query.detail);
      case SemanticAppQueryKind.TargetOperations:
      case SemanticAppQueryKind.BindingTargetOperations:
        return this.targetOperations(query.page, query.detail);
      case SemanticAppQueryKind.BindingSourceOperations:
        return this.bindingSourceOperations(query.page, query.detail);
      case SemanticAppQueryKind.BindingBehaviorApplications:
        return this.bindingBehaviorApplications(query.page, query.detail);
      case SemanticAppQueryKind.ValueConverterApplications:
        return this.valueConverterApplications(query.page, query.detail);
      case SemanticAppQueryKind.BindingValueChannels:
        return this.bindingValueChannels(query.page, query.detail);
      case SemanticAppQueryKind.BindingValueChannelSummary:
        return this.bindingValueChannelSummary(query.page);
      case SemanticAppQueryKind.BindingDataFlows:
        return this.bindingDataFlows(query.page, query.detail);
      case SemanticAppQueryKind.BindingUncertaintyExplanation:
        return this.bindingUncertaintyExplanation(query);
      case SemanticAppQueryKind.BindingDataFlowSummary:
        return this.bindingDataFlowSummary(query.page);
      case SemanticAppQueryKind.ControlUseInventory:
        return this.controlUseInventory(query.page, query.detail);
      case SemanticAppQueryKind.BindingObservedDependencySummary:
        return this.bindingObservedDependencySummary(
          query.page,
          query.observedDependencyLocus,
        );
      case SemanticAppQueryKind.BindingObservedDependencies:
        return this.bindingObservedDependencies(
          query.page,
          query.detail,
          query.observedDependencyLocus,
        );
      default:
        return this.answerUnsupportedCatalogQuery(query);
    }
  }

  private answerUnsupportedCatalogQuery(query: SemanticAppQuery): SemanticRuntimeAnswer<unknown> {
    return answer(
      SemanticRuntimeAnswerResult.Unsupported,
      `Semantic app query '${query.kind}' is not supported by the operational API surface.`,
      { query },
      NON_APPLICABLE_ANSWER_OPTIONS,
    );
  }

  private answerQuery<TValue>(
    query: SemanticAppQuery,
    queryKey: string,
    materialize: () => SemanticRuntimeAnswer<TValue>,
    pagePolicy: SemanticRuntimePagePolicy | null = null,
    enclosingTransaction: SemanticAnswerTransaction | null = null,
    sourcePathReads: readonly SemanticRuntimeProjectInputRead[] = [],
  ): SemanticRuntimeAnswer<TValue> {
    const catalogRow = semanticAppQueryCatalogRow(query.kind);
    const inquiryProfile = this.inquiryProfileForQuery(query);
    return answerAnalysisClaim(this.runtime, {
      graph: this.queryClaimsForProfile(inquiryProfile),
      parent: enclosingTransaction,
      request: {
        queryKind: query.kind,
        queryKey,
        responsePolicyKey: semanticRuntimePagePolicyReuseKey(catalogRow.supportsPaging ? pagePolicy : null),
        locusKey: semanticAppQueryLocusKey(this.project.projectKey, query),
        epochKeys: semanticAppQueryEpochKeys(this.project.projectKey, this.project.inputGeneration.revision, query),
        materializationPolicy: semanticAppQueryMaterializationPolicy(query, catalogRow.materializationPolicy),
      },
      planningReads: sourcePathReads,
      projectInputGenerations: [this.project.inputGeneration],
      readComputationGenerations: () => [this.appGeneration],
      additionalReads: () => appAnswerInputs(this.project, this.committedEmission),
      kernel: {
        appOwner: this.answerLocalKernelOwner,
        retainNavigableHandles: query.detail === SemanticRuntimeDetail.Handles,
      },
    }, (transaction, receipt) => {
      const parent = this.activeQuery;
      this.activeQuery = { transaction, receipt, inquiryProfile, pagePolicy };
      try {
        return materialize();
      } finally {
        this.activeQuery = parent;
      }
    }, answer => withAnswerAppAnalysisShape(
      answer,
      this.cacheRequest.analysisDepth,
      this.cacheRequest.applicationEntrypointPolicy,
      this.cacheRequest.templateAnalysisBreadth,
    ));
  }

  private answerPublicQueryIfNeeded<TValue>(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<TValue> | null {
    if (this.activeQuery != null) {
      return null;
    }
    return this.ask(query) as SemanticRuntimeAnswer<TValue>;
  }

  private inquiryProfileForQuery(query: SemanticAppQuery): SemanticRuntimeInquiryProfile {
    return normalizeSemanticRuntimeInquiryProfile(
      query.inquiryProfile
        ?? this.activeQuery?.inquiryProfile
        ?? this.committedEmission.profile.inquiryProfile,
    );
  }

  private queryClaimsForProfile(
    profile: string | null | undefined,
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
    return analysisLimitationsAnswer(this.project, projection, page);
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
    const { rows, evidence, coverage, diagnosticOmissions, notice } = this.appDiagnosticProjection(appQuery, detail);
    const paged = pageRows(rows, appQuery.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} app diagnostic row(s).`,
      {
        displayText: paged.page.cursorProblem?.message ?? appDiagnosticsDisplayText(paged.rows, rows.length, evidence, notice),
        ...evidence,
        rows: paged.rows,
        presentation: appDiagnosticPresentation(paged.rows, paged.rows.length === rows.length),
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage, diagnosticOmissions, page: paged.page },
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
    const { rows: diagnosticRows, evidence, coverage, diagnosticOmissions, notice } = this.appDiagnosticProjection(appQuery, detail);
    const rows = appDiagnosticSummaryRows(diagnosticRows);
    const paged = pageRows(rows, appQuery.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} app diagnostic cluster(s); ${diagnosticRows.length} diagnostic row(s) in total.`,
      {
        totalDiagnosticRows: diagnosticRows.length,
        displayText: paged.page.cursorProblem?.message ?? appDiagnosticSummaryDisplayText(paged.rows, diagnosticRows.length, evidence, notice),
        ...evidence,
        rows: paged.rows,
      },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, coverage, diagnosticOmissions, page: paged.page },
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

  private appDiagnosticProjection(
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
    const { rows: templateRows, omission, templateScope } = this.templateQueries.templateDiagnosticProjection(query);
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
    const rows = appDiagnosticRows(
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
    // Available-products explicitly asks only for the current tier. Ordinary diagnostics
    // also promise binding observations, even if a caller forced a shallower app.
    const depth = query.diagnosticProjection === 'available-products' ? undefined : this.emission.analysisDepth;
    const evidence = {
      templateScope,
      comparisonScopeRevision: diagnosticComparisonScopeRevision(
        this.project, this.emission.preTemplate.framework, query.diagnosticProjection,
      ),
      diagnosticTotals: appDiagnosticTotals(rows),
      typeScript: includeTypeScriptDiagnostics(query) ? semanticTypeScriptEnvironmentSummary(this.emission.typeSystem) : null,
    };
    return { rows, evidence, ...diagnosticScope(omission, depth) };
  }

  /**
   * Named product tables and catalog dispatch share one page contract. Summaries,
   * observation issues and diagnostics have different totals or completeness rules.
   */
  private answerRowTable<TRow>(
    query: Pick<SemanticAppQuery, 'kind' | 'page' | 'detail' | 'observedDependencyLocus'>,
    label: string,
    readRows: (
      emission: AureliaAppWorldProjectEmission,
      store: KernelStore,
      handles: boolean,
      locus?: SemanticObservedDependencyLocus | null,
    ) => readonly TRow[],
    requiredFor: string = label + ' rows',
  ): SemanticRuntimeAnswer<{ readonly rows: readonly TRow[] }> {
    const claimed = this.answerPublicQueryIfNeeded<{ readonly rows: readonly TRow[] }>(query);
    if (claimed != null) return claimed;
    const unsupported = this.requireQueryDepth(query.kind, requiredFor, () => ({ rows: [] }));
    if (unsupported != null) return unsupported;
    const rows = readRows(
      this.emission,
      this.runtime.workspace.store,
      includeHandles(query.detail ?? SemanticRuntimeDetail.Compact),
      query.observedDependencyLocus,
    );
    const paged = pageRows(rows, query.page);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} ${label} row(s).`,
      { rows: paged.rows },
      { ...COMPLETE_COLLECTION_ANSWER_OPTIONS, page: paged.page },
    );
  }

  evaluationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticEvaluationIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.EvaluationIssues, page, detail },
      'evaluation issue', readEvaluationIssueRows,
    );
  }

  configurationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticConfigurationIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ConfigurationIssues, page, detail },
      'configuration issue', readConfigurationIssueRows,
    );
  }

  diIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticDiIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.DiIssues, page, detail },
      'DI issue', readDiIssueRows,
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
    const { coverage, diagnosticOmissions, notice } = diagnosticScope(null, this.emission.analysisDepth);
    return answer(
      SemanticRuntimeAnswerResult.Answered,
      `Returned ${paged.rows.length} of ${rows.length} observation issue row(s).` + (notice == null ? '' : ' ' + notice),
      { rows: paged.rows },
      {
        ...COMPLETE_COLLECTION_ANSWER_OPTIONS,
        coverage, diagnosticOmissions,
        page: paged.page,
      },
    );
  }

  computedObservationDefinitions(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticComputedObservationDefinitionsResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ComputedObservationDefinitions, page, detail },
      'computed observation definition', readComputedObservationDefinitionRows,
    );
  }

  computedObserverSources(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticComputedObserverSourcesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ComputedObserverSources, page, detail },
      'computed observer source', readComputedObserverSourceRows,
    );
  }

  computedObserverObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticComputedObserverObservedDependenciesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ComputedObserverObservedDependencies, page, detail, observedDependencyLocus: locus },
      'computed observer observed dependency', readComputedObserverObservedDependencyRows,
    );
  }

  runtimeEffects(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeEffectResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeEffects, page, detail },
      'source-level runtime effect', readRuntimeEffectRows,
    );
  }

  runtimeEffectObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticRuntimeEffectObservedDependenciesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeEffectObservedDependencies, page, detail, observedDependencyLocus: locus },
      'source-level runtime effect observed-dependency', readRuntimeEffectObservedDependencyRows,
    );
  }

  proxyObservableEscapes(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticProxyObservableEscapesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ProxyObservableEscapes, page, detail },
      'source-level ProxyObservable escape', readProxyObservableEscapeRows,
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

  templateDocumentOwnership(
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticTemplateDocumentOwnershipResult>({
      kind: SemanticAppQueryKind.TemplateDocumentOwnership, detail,
    });
    if (claimed != null) {
      return claimed;
    }
    const scope = this.emission.templates.runtimeScope;
    if (scope && includeHandles(detail)) {
      const catalog = this.emission.templates.mountedCatalog;
      if (!catalog) throw new Error('Template handles require the complete mounted catalog.');
      return ownershipAnswer(readCompiledTemplateFeatures(
        this.runtime.workspace.store, this.emission.preTemplate, catalog.compilations,
      ));
    }
    const value = scope == null
      ? readSemanticTemplateDocumentOwnership(this.runtime.workspace.store, this.emission, includeHandles(detail))
      : readComponentTemplateOwnership(this.runtime.workspace.store, this.emission, scope.ownershipDefinitions);
    return ownershipAnswer(value);
  }

  stateStores(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticStateStoresResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.StateStores, page, detail },
      '@aurelia/state store configuration', readStateStoreRows,
    );
  }

  stateGetterBindings(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticStateGetterBindingsResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.StateGetterBindings, page, detail },
      'source-level @fromState binding definition', readStateGetterBindingRows,
    );
  }

  stateIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticStateIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.StateIssues, page, detail },
      '@aurelia/state issue', readStateIssueRows,
    );
  }

  i18nTranslationKeys(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticI18nTranslationKeysResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.I18nTranslationKeys, page, detail },
      'static i18n translation key', readI18nTranslationKeyRows,
    );
  }

  i18nTranslationBindings(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticI18nTranslationBindingsResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.I18nTranslationBindings, page, detail },
      'rendered i18n translation binding', readI18nTranslationBindingRows,
      'i18n translation binding parameter dependencies',
    );
  }

  validationIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticValidationIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ValidationIssues, page, detail },
      '@aurelia/validation issue', readValidationIssueRows,
    );
  }

  fetchClientIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticFetchClientIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.FetchClientIssues, page, detail },
      '@aurelia/fetch-client issue', readFetchClientIssueRows,
    );
  }

  dialogIssues(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticDialogIssuesResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.DialogIssues, page, detail },
      '@aurelia/dialog issue', readDialogIssueRows,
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
      this.activeQuery?.inquiryProfile === 'lsp-cursor' && includeTypeSurfaces === false,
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
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ResourceIssues, page, detail },
      'resource metadata issue', readResourceIssueRows,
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
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeControllers, page, detail },
      'runtime controller hydration', readRuntimeControllerRows,
    );
  }

  runtimeWatchers(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeWatcherResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeWatchers, page, detail },
      'runtime watcher', readRuntimeWatcherRows,
    );
  }

  runtimeWatcherObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticRuntimeWatcherObservedDependencyResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeWatcherObservedDependencies, page, detail, observedDependencyLocus: locus },
      'runtime watcher observed-dependency', readRuntimeWatcherObservedDependencyRows,
    );
  }

  runtimeCompositions(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticRuntimeCompositionResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeCompositions, page, detail },
      'runtime composition', readRuntimeCompositionRows,
    );
  }

  templateContentProjections(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticTemplateContentProjectionResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.TemplateContentProjections, page, detail },
      'template content-projection', readTemplateContentProjectionRows,
    );
  }

  bindingTargetAccesses(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingTargetAccessResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.BindingTargetAccesses, page, detail },
      'runtime binding target-access', readBindingTargetAccessRows,
    );
  }

  targetOperations(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticTargetOperationResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.TargetOperations, page, detail },
      'runtime target-operation', readTargetOperationRows,
      'combined runtime target-operation rows',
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
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.BindingSourceOperations, page, detail },
      'runtime binding source-operation', readBindingSourceOperationRows,
    );
  }

  bindingBehaviorApplications(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingBehaviorApplicationResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.BindingBehaviorApplications, page, detail },
      'runtime binding-behavior application', readBindingBehaviorApplicationRows,
    );
  }

  valueConverterApplications(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticValueConverterApplicationResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ValueConverterApplications, page, detail },
      'runtime value-converter application', readValueConverterApplicationRows,
    );
  }

  bindingValueChannels(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
  ): SemanticRuntimeAnswer<SemanticBindingValueChannelResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.BindingValueChannels, page, detail },
      'runtime binding value-channel', readBindingValueChannelRows,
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
    const unsupported = this.requireQueryDepth(
      SemanticAppQueryKind.BindingValueChannelSummary,
      'runtime binding value-channel summary rows',
      depth => ({
        displayText: `Binding value-channel summary requires analysisDepth='${depth}'.`,
        totalRows: 0,
        summaryRows: 0,
        observerCouplingRows: 0,
        channelsWithoutObserverCouplings: 0,
        rows: [],
        observerCouplings: [],
      } satisfies SemanticBindingValueChannelSummaryResult),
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
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.BindingDataFlows, page, detail },
      'runtime binding data-flow', readBindingDataFlowRows,
    );
  }

  bindingUncertaintyExplanation(
    query: SemanticAppQuery,
  ): SemanticRuntimeAnswer<SemanticBindingUncertaintyExplanationResult> {
    const claimed = this.answerPublicQueryIfNeeded<SemanticBindingUncertaintyExplanationResult>(query);
    if (claimed != null) {
      return claimed;
    }
    const unsupported = this.requireQueryDepth(
      SemanticAppQueryKind.BindingUncertaintyExplanation,
      'binding uncertainty explanation',
      depth => ({
        displayText: `Binding uncertainty explanation requires analysisDepth='${depth}'.`,
        projectKey: this.emission.project.projectKey,
        explanation: null,
        contenders: [],
      } satisfies SemanticBindingUncertaintyExplanationResult),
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
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.RuntimeExpressionAccessUses, page, detail },
      'runtime expression access-use', readRuntimeExpressionAccessUseRows,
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
    const unsupported = this.requireQueryDepth(
      SemanticAppQueryKind.BindingDataFlowSummary,
      'runtime binding data-flow summary rows',
      depth => ({
        displayText: `Binding data-flow summary requires analysisDepth='${depth}'.`,
        totalRows: 0,
        summaryRows: 0,
        issueRows: [],
        rows: [],
      } satisfies SemanticBindingDataFlowSummaryResult),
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
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.ControlUseInventory, page, detail },
      'authored control-use inventory', readControlUseInventoryRows,
    );
  }

  bindingObservedDependencies(
    page?: SemanticRuntimePageInput,
    detail: SemanticRuntimeDetail | `${SemanticRuntimeDetail}` = SemanticRuntimeDetail.Compact,
    locus?: SemanticObservedDependencyLocus | null,
  ): SemanticRuntimeAnswer<SemanticBindingObservedDependencyResult> {
    return this.answerRowTable(
      { kind: SemanticAppQueryKind.BindingObservedDependencies, page, detail, observedDependencyLocus: locus },
      'runtime binding observed-dependency', readBindingObservedDependencyRows,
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
    const unsupported = this.requireQueryDepth(
      SemanticAppQueryKind.BindingObservedDependencySummary,
      'runtime binding observed-dependency summary rows',
      depth => ({
        displayText: `Binding observed-dependency summary requires analysisDepth='${depth}'.`,
        totalRows: 0,
        summaryRows: 0,
        memberSourceStateRows: [],
        rows: [],
      } satisfies SemanticBindingObservedDependencySummaryResult),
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

  private requireQueryDepth<TValue>(
    kind: SemanticAppQuery['kind'],
    label: string,
    unavailable: (depth: SemanticAppQueryCatalogRow['minimumAnalysisDepth']) => TValue,
  ): SemanticRuntimeAnswer<TValue> | null {
    const { minimumAnalysisDepth: requiredDepth } = semanticAppQueryCatalogRow(kind);
    if (semanticAppAnalysisDepthSatisfies(this.emission.analysisDepth, requiredDepth)) {
      return null;
    }
    return answer(
      SemanticRuntimeAnswerResult.Unsupported,
      `${label} require analysisDepth='${requiredDepth}', but this app was opened with analysisDepth='${this.emission.analysisDepth}'.`,
      unavailable(requiredDepth),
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
  emission: Pick<AureliaAppWorldProjectEmission, 'typeSystem'>,
): readonly SemanticRuntimeProjectInputRead[] {
  return [
    ...project.readRegisteredInputs().filter(
      (read): read is SemanticRuntimeProjectInputRead => read instanceof SemanticRuntimeProjectInputRead,
    ),
    ...emission.typeSystem.readRegisteredInputs(),
  ];
}

function ownershipAnswer(value: SemanticTemplateDocumentOwnershipResult): SemanticRuntimeAnswer<SemanticTemplateDocumentOwnershipResult> {
  return answer(
    SemanticRuntimeAnswerResult.Answered,
    `Recovered ${value.sources.length} exact component-template source(s).`,
    value,
    COMPLETE_COLLECTION_ANSWER_OPTIONS,
  );
}

interface SemanticAppCacheRequest {
  readonly pageEpoch: string;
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

/** A selector, not a routing hint, determines which file's answer is demanded.
 * The compiler must still prove the complete ownership and incoming writer closure. */
function editorTemplateSubject(
  plan: SemanticAppOpenPlan,
  request: SemanticRuntimeAppQueryRequest,
  actionMenu = false,
): string | null {
  if (request.appRetention !== 'retain-app' || !plan.includeAuthoringTemplates
    || request.authoringTemplateSourceFiles != null || request.authoringTemplateLimit != null
    || plan.applicationEntrypointPolicy !== SemanticApplicationEntrypointPolicy.RequireSingleGraph
    || plan.templateAnalysisBreadth !== SemanticTemplateAnalysisBreadth.ResourceLocal
    || plan.nominatedEntry != null || plan.conventionTransformAdmissions.length > 0
    || plan.includeCompilerOccurrencePrecedents || request.includeTypeSurfaces
    || request.detail != null && request.detail !== SemanticRuntimeDetail.Compact
    || request.routerComparison != null) return null;

  const { kind } = request;
  // Completion asks for the same selected binding context, without requesting diagnostics.
  const completion = kind === SemanticAppQueryKind.TemplateCompletions;
  const cursor = actionMenu || completion || kind === SemanticAppQueryKind.TemplateCursorInfo
    || (kind === SemanticAppQueryKind.TemplateReferences && request.originDocumentOnly);
  const diagnostic = kind === SemanticAppQueryKind.AppDiagnostics || kind === SemanticAppQueryKind.TemplateDiagnostics;
  const decoration = kind === SemanticAppQueryKind.TemplateSemanticTokens
    || kind === SemanticAppQueryKind.TemplateFoldingRanges || kind === SemanticAppQueryKind.TemplateInlayHints;
  if (!cursor && !diagnostic && !decoration) return null;
  const saved = request.savedDocument === true && request.inquiryProfile === 'mcp-orientation'
    && request.projectKey === plan.project.projectKey && request.diagnosticProjection == null
    && (kind === SemanticAppQueryKind.TemplateCursorInfo || kind === SemanticAppQueryKind.AppDiagnostics);
  if (!saved && request.inquiryProfile !== 'lsp-cursor'
    && !(diagnostic && request.inquiryProfile === 'lsp-diagnostics')) return null;
  if (!decoration && ((!completion && !saved && request.diagnosticProjection !== 'type-projection')
    || plan.analysisDepth !== SemanticAppAnalysisDepth.BindingObservation)) return null;

  const subject = cursor ? request.cursor?.filePath : request.sourceFile?.filePath;
  if (subject == null
    || plan.authoringTemplateSourceFiles.length !== 1 || plan.authoringTemplateSourceFiles[0] !== subject
    || appQuerySourceFilePaths(request).some(file => file !== subject)) return null;
  const selected = plan.project.sourceOwnership.resolveWorkspacePath(subject);
  if (selected.kind !== 'resolved') return null;
  const { admission, hostPath } = selected.source;
  // A named saved task has a sourceFile and no second selection path. Keep
  // the actual script demand: only the compiler can prove its companion.
  if (kind === SemanticAppQueryKind.AppDiagnostics
    && (request.inquiryProfile === 'lsp-diagnostics' && request.sourceFilePath === subject
      || saved && request.sourceFilePath == null)
    && admission.role === SourceFileRole.AppSource
    && (admission.language === SourceLanguage.TypeScript || admission.language === SourceLanguage.JavaScript)) {
    return hostPath;
  }
  return subject.endsWith('.html') && admission.role === SourceFileRole.Template ? hostPath : null;
}

// A script may consume some of the same compiled templates. It is not
// authorization to omit the application observer inventory for that request.
function isTemplateDemand(plan: SemanticAppOpenPlan): boolean {
  const subject = plan.documentDemand?.subject;
  return !!subject && subject.endsWith('.html')
    && plan.project.sourceOwnership.admissionForHostPath(subject)?.role === SourceFileRole.Template;
}

function appCacheKey(plan: SemanticAppOpenPlan, scoped = false): string {
  return JSON.stringify([
    // Direct lookups (including public openApp and framework comparison)
    // can never select a partial emission. Selection goes through the scope predicate.
    scoped,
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
// proof. Direct or nested cursors and handles belong to one run. A wider
// graph can also expose facts beyond the requested depth or selection:
// never replay those against the nominal graph (or vice versa).
function routedAnswerReuseKey(
  policy: SemanticRuntimePagePolicy | null | undefined,
  preflight: SemanticAppCachePreflight,
  queries: readonly SemanticAppQuery[],
): string {
  const key = semanticRuntimePagePolicyReuseKey(policy);
  if (preflight.plan.documentDemand != null) {
    const owner = preflight.cachedApp?.analysisGenerationReference;
    return JSON.stringify([key, 'document', owner?.computationId, owner?.runSequence]);
  }
  if (!preflight.usingWiderGraph && !queries.some(query => query.detail === SemanticRuntimeDetail.Handles
    || query.kind === SemanticAppQueryKind.AppOverview
    || semanticAppQueryCatalogRow(query.kind).supportsPaging)) {
    return key;
  }
  const owner = preflight.cachedApp?.analysisGenerationReference ?? preflight.ownership;
  return JSON.stringify([key, owner?.computationId, owner?.runSequence]);
}

function bindProjectQueryPage(
  pageIncarnation: string,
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
        `${pageIncarnation}|${semanticAppProjectInputEpochKey(project.projectKey, project.inputGeneration.revision)}`,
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
    ...(query.observedDependencyLocus?.kind !== SemanticObservedDependencyLocusKind.SourceFile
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
    ...(query.observedDependencyLocus?.kind !== SemanticObservedDependencyLocusKind.SourceFile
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
