export * from './app-builder.js';
export * from './app-builder-continuations.js';
export * from './app-query-catalog.js';
export * from './app-query-continuations.js';
export {
  semanticAppQueryBatchMaterializationPolicy,
  semanticAppQueryMaterializationPolicy,
} from './app-query-policy.js';
export * from './app-overview.js';
export * from './build-profile.js';
export type { SemanticFrameworkChange, SemanticFrameworkReport, SemanticFrameworkReportRequest } from './framework-report.js';
export * from './migration-assessment.js';
export { frameworkInstallation, type SemanticFrameworkInstallation } from '../framework/installation.js';
export { bindSemanticRuntimePageInput, pageRows as pageSemanticRuntimeRows } from './answer-helpers.js';
export { isSemanticBuildConfigurationFile } from '../resources/resource-convention-transform-admission.js';
export { isExactRuntimeTemplatePath } from '../resources/runtime-template-path.js';
export * from './app-topology.js';
export * from './contracts.js';
export * from './diagnostic-presentation.js';
export { diagnosticOmissionNotice, diagnosticTemplateScopeText } from './app-diagnostics.js';
export * from '../findings/analysis-limitation-policy.js';
export * from './i18n-projections.js';
export * from './managed-workspace-session.js';
export * from './runtime.js';
export * from './workspace-descriptor.js';
export * from './router-overview.js';
export * from './router-migration.js';
export type * from './navigation-context.js';
export { navigationLookupOpen } from './navigation-context.js';
export type * from './navigation-parameters.js';
export * from './source-reference.js';
export { semanticSourceCursorAtOffset } from './source-cursor.js';
export * from './state-projections.js';
export * from './typescript-environment.js';
export * from './typescript-diagnostics.js';
export * from '../inquiry/continuation-intent.js';
export {
  InquiryContinuationKind,
} from '../inquiry/answer.js';
export {
  TypeSystemTypeScriptVersionRelation,
} from '../type-system/typescript-environment.js';
export type {
  InquiryContinuationKindValue,
} from '../inquiry/answer.js';
export {
  SEMANTIC_APP_ANALYSIS_DEPTHS,
  SEMANTIC_APPLICATION_ENTRYPOINT_POLICIES,
  SEMANTIC_TEMPLATE_ANALYSIS_BREADTHS,
  SemanticAppAnalysisDepth,
  SemanticApplicationEntrypointPolicy,
  SemanticTemplateAnalysisBreadth,
} from '../configuration/app-analysis.js';
export {
  SEMANTIC_APP_ENTRY_ACTIVATION_ERROR_CODE,
  SemanticAppEntryActivationError,
} from '../configuration/nominated-app-entry.js';
export type {
  SemanticAppEntryArgument,
  SemanticAppEntryCallableSelector,
  SemanticAppNominatedEntry,
} from '../configuration/nominated-app-entry.js';
export type {
  ConventionTransformSourcePattern,
  ResourceConventionTransformAdmissionInput,
} from '../resources/resource-convention-transform-admission.js';
export {
  SEMANTIC_RUNTIME_APP_ENTRYPOINT_SELECTION_REQUIRED_ERROR_CODE,
  SemanticApplicationEntrypointSelectionRequiredError,
  isSemanticApplicationEntrypointSelectionRequiredError,
} from '../configuration/application-entrypoint-preflight.js';
export type {
  SemanticApplicationEntrypointEvidenceKind,
  SemanticApplicationEntrypointSelectionReason,
} from '../configuration/application-entrypoint-preflight.js';
export {
  BUILT_IN_RESOURCE_PACKAGES,
} from '../resources/built-in-resources.js';
export {
  isAureliaExpressionIdentifierName,
} from '../expression/expression-scanner.js';
export {
  CHECKER_MEMBER_DEPRECATION_REASON_MAX_CODE_POINTS,
  CHECKER_MEMBER_DEPRECATION_REASON_MAX_LINES,
  CHECKER_MEMBER_DOCUMENTATION_MAX_CODE_POINTS,
  CHECKER_MEMBER_DOCUMENTATION_MAX_LINES,
  CHECKER_MEMBER_TEXT_MAX_SOURCES,
} from '../type-system/checker-member-surface.js';
export {
  CHECKER_CALL_OPEN_REASON_MAX_CODE_POINTS,
  CHECKER_CALL_SIGNATURE_MAX_CODE_POINTS,
  isCheckerCallTextSafe,
} from './template-call-signature.js';
export {
  FRAMEWORK_REGISTRATION_CAPABILITIES,
  FrameworkRegistrationCapability,
  frameworkRegistrationCapabilityFromString,
  isFrameworkRegistrationCapability,
} from '../registration/framework-registration-manifest.js';
export {
  FrameworkCapabilityRegistrationEffect,
  FrameworkConfigurationRegistrationEffect,
  FrameworkDiEffectCoverageState,
  FrameworkOrderedResolverEffect,
  FrameworkRegistrationEffectKind,
  StandardConfigurationRegistrationEffects,
  standardConfigurationRegistrationEffectsForAppWorld,
  type FrameworkOrderedRegistrationEffect,
} from '../di/framework-registration-effects.js';
export {
  ConfiguredBooleanDecision,
  FrameworkCapabilityConfigurationState,
  StandardConfigurationCoercionConfiguration,
} from '../configuration/framework-capability-configuration.js';
export {
  NodeSemanticRuntimeProjectInputHost,
  matchesSemanticProjectInput,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputCurrentnessMode,
  SemanticRuntimeProjectInputGeneration,
  SemanticRuntimeInputReadScope,
  SemanticRuntimeProjectInputReadKind,
  SemanticRuntimeWorkspaceInputGeneration,
} from '../kernel/project-input.js';
export {
  SEMANTIC_RUNTIME_ANALYSIS_CURRENTNESS_ERROR_CODE,
  SemanticRuntimeAnalysisCurrentnessError,
  isSemanticRuntimeAnalysisCurrentnessError,
  semanticRuntimeAnalysisCurrentnessFailure,
} from '../kernel/analysis-currentness.js';
export type {
  SemanticRuntimeAnalysisCurrentnessFailure,
  SemanticRuntimeAnalysisCurrentnessReason,
} from '../kernel/analysis-currentness.js';
export {
  SOURCE_FILE_ROLE_VALUES,
  SOURCE_LANGUAGE_VALUES,
  SourceFileRole,
  SourceLanguage,
} from '../kernel/address.js';
export {
  HtmlNamespaceKind,
} from '../template/html-ir.js';
export {
  runtimeAsElementResourceName,
  runtimeAttributeName,
  runtimeElementLookupName,
  runtimeElementResourceName,
  runtimeLocalName,
  runtimeNodeName,
} from '../template/runtime-dom-name.js';
export {
  inferSourceFileRole,
  inferSourceLanguage,
} from '../kernel/source-classification.js';
export {
  canonicalTypeSystemPath,
  normalizeTypeSystemPath,
} from '../type-system/source-file-path.js';
export {
  OpenSeamBoundaryKind,
  OpenSeamReasonKind,
  openSeamBoundaryKindForReason,
} from '../kernel/open-seam.js';
export {
  RouterNavigationTargetKind,
} from '../router/model.js';
export type {
  OpenSeamReasonSource,
} from '../kernel/open-seam.js';
export type {
  SemanticRuntimeProjectInputCurrentnessPolicy,
  SemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputReadCurrentness,
  SemanticRuntimeProjectInputReadDescriptor,
  SemanticRuntimeProjectInputScope,
  SemanticRuntimeSourceTextOverlay,
  SemanticRuntimeWorkspaceInputScope,
} from '../kernel/project-input.js';
export {
  RESOURCE_DEFINITION_KINDS,
  registrationResourceKindFor,
} from '../resources/resource-kind.js';
export {
  SemanticProjectAnalysisKind,
  SemanticProjectAureliaDependencyScope,
  SemanticProjectAureliaSourceSignalKind,
  SemanticProjectShapeKind,
} from '../boot/project-shape.js';
export {
  AuthoredSourceBoundary,
} from '../boot/source-boundary.js';
export {
  ProjectRootAdmissionOriginKind,
} from '../boot/project-root-admission.js';
export type {
  ProjectRootAdmissionOrigin,
  ProjectRootMarkerAdmissionOrigin,
  ProjectRootPolicyAdmissionOrigin,
} from '../boot/project-root-admission.js';
export {
  AURELIA_PROJECT_CONFIGURATION_CATALOG,
  AURELIA_PROJECT_CONFIGURATION_FILE_NAME,
  AURELIA_PROJECT_CONFIGURATION_SUPPORTED_VERSIONS,
  AURELIA_PROJECT_CONFIGURATION_VERSION,
  SemanticProjectConfigurationApplicationState,
  SemanticProjectConfigurationDiagnosticKind,
} from '../boot/project-configuration.js';
export type {
  AureliaProjectConfigurationVersion,
  SemanticExistingProjectConfigurationApplicationState,
  SemanticProjectConfigurationDiagnostic,
  SemanticProjectConfigurationSourcePosition,
  SemanticProjectConfigurationSourceSpan,
} from '../boot/project-configuration.js';
export {
  SEMANTIC_SOURCE_WORLD_SCHEMA_VERSION,
  ResolvedSemanticSourceWorld,
  SemanticSourceWorldCurrentnessKind,
  SemanticSourceWorldInputReceipt,
  resolveSemanticSourceWorld,
} from '../boot/source-world.js';
export type {
  CurrentSemanticSourceWorldResult,
  EquivalentSemanticSourceWorldResult,
  FreshBootRequiredSemanticSourceWorldResult,
  ResolvedSemanticSourceWorldFile,
  ResolvedSemanticSourceWorldProject,
  SemanticSourceWorldCurrentnessResult,
  SemanticSourceWorldReceiptValidation,
  SemanticSourceWorldResolutionInput,
} from '../boot/source-world.js';
