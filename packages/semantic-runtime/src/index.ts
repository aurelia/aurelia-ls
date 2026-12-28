/** Package identity for the internal Aurelia semantic runtime substrate. */
export const SEMANTIC_RUNTIME_PACKAGE_NAME = "@aurelia-ls/semantic-runtime" as const;

export * from './application/index.js';
export * from './app-builder/index.js';
export * from './api/index.js';
export * from './diagnostic-action/index.js';
export * from './fixture-verification/index.js';
export {
  CANDIDATE_PROFILE,
  FREEZE_PROFILE,
  isFullPreview,
  type FullPreview,
  isRouterEditTarget,
  type SemanticRouterEditTarget,
  isRouterMigrationTarget,
  SEMANTIC_FRAMEWORK_ACTIVE_PROFILES,
  SEMANTIC_FRAMEWORK_TARGETS,
  LATEST_ROUTER_MIGRATION_TARGET,
  SEMANTIC_ROUTER_MIGRATION_TARGETS,
  isRouterRedesignProfile,
  type SemanticRouterMigrationTarget,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkObservation,
  type SemanticFrameworkPlacement,
  type SemanticFrameworkBuild,
  type SemanticFrameworkPackage,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
  type SemanticFrameworkTarget,
} from './framework/versions.js';
export { maybeImperativeNavigationTarget } from './router/imperative-selection.js';
export * from './source-plan/index.js';
export * from './support-state.js';
export { mayHaveTemplateFolds } from './template/folding-eligibility.js';
export * from './telemetry/index.js';
