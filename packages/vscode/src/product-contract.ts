/** Client-owned contribution identifiers mirrored by package.json and guarded by a manifest contract test. */
export const AureliaCommand = {
  CreateSupportReport: "aurelia.createSupportReport",
  ExplainAttributeInterpretation: "aurelia.explainAttributeInterpretation",
  ExplainBindingUncertainty: "aurelia.explainBindingUncertainty",
  ExplainFrameworkCapability: "aurelia.explainFrameworkCapability",
  ExplainResourceAvailability: "aurelia.explainResourceAvailability",
  GoToResource: "aurelia.goToResource",
  GoToAvailableResource: "aurelia.goToAvailableResource",
  OpenResource: "aurelia.openResource",
  OpenResourceDeclaration: "aurelia.openResourceDeclaration",
  OpenResourceImplementation: "aurelia.openResourceImplementation",
  OpenResourceToSide: "aurelia.openResourceToSide",
  OpenAureliaOutput: "aurelia.openAureliaOutput",
  OpenRelatedFile: "aurelia.openRelatedFile",
  ReviewAnalysisLimitations: "aurelia.reviewAnalysisLimitations",
  CheckActiveFile: "aurelia.checkActiveFile",
  InspectRoutingContext: "aurelia.inspectRoutingContext",
  InspectBinding: "aurelia.inspectBinding",
  ReviewBuildProfile: "aurelia.reviewBuildProfile",
  ReviewFramework: "aurelia.reviewFramework",
  PreviewRename: "aurelia.previewRename",
  ReviewFrozenRouterMigration: "aurelia.reviewFrozenRouterMigration",
  ReviewRouterMigration: "aurelia.reviewRouterMigration",
  RefreshResourceExplorer: "aurelia.refreshResourceExplorer",
  RetryResourceProject: "aurelia.retryResourceProject",
} as const;

export const AureliaContext = {
  ResourceExplorerHasAnalysisReview: "aurelia.resourceExplorerHasAnalysisReview",
  ResourceExplorerHasIssues: "aurelia.resourceExplorerHasIssues",
} as const;

export const AureliaView = {
  ResourceExplorer: "aureliaResourceExplorer",
} as const;
