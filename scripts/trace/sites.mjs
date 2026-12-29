// An explicit manifest, keyed by emitted owner, not inferred from a stack
// string. A rename or extra match must be reconciled, never counted as zero.
export const sites = new Map(Object.entries({
  'api/analysis-answer-transaction': `
    SemanticAnswerTransaction.commit`,
  'api/analysis-receipt': `
    SemanticRuntimeAnalysisReceipt.assertCurrent SemanticRuntimeAnalysisReceipt.seal
    SemanticRuntimeAnalysisReceipt.validate SemanticRuntimeAnalysisReceiptBuilder.seal
    SemanticRuntimeAnalysisReceiptBuilder.tryObserveReceipt`,
  'api/managed-workspace-session': `
    ManagedSemanticWorkspaceSession.acquireIncarnation
    ManagedSemanticWorkspaceSession.isCurrentForDelivery
    ManagedSemanticWorkspaceSession.observeIncarnationCurrentness
    ManagedSemanticWorkspaceSession.reconcileSourceWorld
    ManagedSemanticWorkspaceSession.resolveSourceWorld
    ManagedSemanticWorkspaceSession.runManagedOperation
    ManagedSemanticWorkspaceSession.validateOperationEgress`,
  'api/runtime': `
    SemanticApp.answerRoutedQuery SemanticApp.appDiagnosticProjection SemanticApp.appDiagnostics
    SemanticRuntime.answerAppWorldQuery SemanticRuntime.answerRoutedPreflight
    SemanticRuntime.answerRuntimeQuery SemanticRuntime.captureProject SemanticRuntime.openPlannedApp
    SemanticRuntime.planOpenApp SemanticRuntime.readAppCachePreflight SemanticRuntime.routeAppQuery
    SemanticRuntime.routedAppPreflight SemanticRuntime.selectProjectForSourceFile`,
  'api/template-completion': `
    template-completion.buildTemplateOverlayChecker template-completion.collectTemplateDiagnostics
    template-completion.readTemplateDiagnosticProjection template-completion.scanTemplateDiagnostics
    template-completion.templateOverlayChecker`,
  'boot/project-shape': `
    project-shape.readSemanticProjectAppSourceSyntax project-shape.readSemanticProjectDirectActivations`,
  'boot/source-world': `
    SemanticSourceWorldInputReceipt.validate source-world.resolveSemanticSourceWorld`,
  'configuration/app-analysis-computation': `
    AureliaAppWorldProjectComputationService.readSourceEntrypointPreflight
    AureliaAppWorldProjectComputationService.readEntrypointPreflight
    AureliaAppWorldProjectComputationAttempt.commit
    AureliaAppWorldProjectComputationService.acquireSupportedAppEvaluation
    AureliaAppWorldProjectComputationService.build AureliaAppWorldProjectComputationService.prepare
    AureliaAppWorldProjectComputationService.publishCompilerProjection
    AureliaAppWorldProjectComputationService.requireSupportedApplicationEntrypoints`,
  'configuration/app-world-project-pass': `
    AureliaAppWorldProjectPass.capturePackages AureliaAppWorldProjectPass.publishResources
    AureliaAppWorldProjectPass.tryRenewResources
    AureliaAppWorldProjectPass.constructAndEmit AureliaAppWorldProjectPass.constructPostTemplate
    AureliaAppWorldProjectPass.constructPreTemplate AureliaAppWorldProjectPass.executePostTemplate
    AureliaAppWorldProjectPass.executeTemplateRuntime AureliaAppWorldProjectPass.finishApplication
    AureliaAppWorldProjectPass.prepareAuthoring AureliaAppWorldProjectPass.prepareCompiler
    AureliaAppWorldProjectPass.expandObservation`,
  'configuration/application-entrypoint-preflight': `
    application-entrypoint-preflight.readSemanticApplicationEntrypointPreflight
    application-entrypoint-preflight.readSemanticApplicationEntrypointSourcePreflight`,
  'di/world-constructor': `
    DiWorldConstructor.construct`,
  'evaluation/data-snapshot': `
    StaticDataSnapshotDomain.isPristine`,
  'evaluation/evaluation-session': `
    StaticEvaluationSessionFork.adoptExternal`,
  'evaluation/evaluator': `
    StaticEvaluator.evaluatePropertyValue StaticEvaluator.evaluateExpressionInEnvironment
    StaticEvaluator.snapshotInvocationPreparation StaticEvaluator.snapshotInvocationCompletion`,
  'evaluation/expression-reader': `
    StaticEvaluationExpressionReader.readObjectProperty StaticEvaluationExpressionReader.evaluateExpression`,
  'evaluation/module-graph': `
    EvaluationModuleGraph.visitEntryOrigins module-graph.readEvaluationModuleRecord`,
  'framework/installed-packages': `
    installed-packages.sameFrameworkImporters`,
  'evaluation/module-host': `
    FileSystemEvaluationModuleSourceHost.readSourceFile FileSystemEvaluationModuleSourceHost.resolveModuleSpecifier
    FileSystemEvaluationModuleSourceHost.readLinkedHtml`,
  'evaluation/project-evaluation': `
    project-evaluation.certifyRenewal StaticProjectEvaluationGeneration.readHtmlRenewal
    StaticProjectEvaluationFrame.buildGraph StaticProjectEvaluationFrame.renewGraph
    StaticProjectEvaluationGeneration.readBaseline StaticProjectEvaluationAccess.forkSession
    project-evaluation.measureStaticProjectEvaluationPhase
    StaticProjectEvaluationComputationService.acquire
    StaticProjectEvaluationComputationService.acquireAmbientGlobals
    StaticProjectEvaluationComputationService.acquireReplacement
    StaticProjectEvaluationComputationService.computeReplacement
    StaticProjectEvaluationComputationService.probeCurrent StaticProjectEvaluationPass.evaluateAndEmit
    StaticProjectEvaluationResult.forkSessionGraph`,
  'handlers/diagnostics': `
    diagnostics.mapAppFile`,
  'handlers/request-guard': `
    request-guard.runSemanticRuntimeDiagnosticRequest request-guard.runSemanticRuntimeDocumentRequest
    request-guard.runSemanticRuntimeRequest`,
  'inquiry/query-claim-graph': `
    query-claim-graph.finalizeFreshOrProvisionalQueryClaimAnswerLease
    query-claim-graph.validateCommittedQueryClaimAnswerLease QueryAnswerClaim.readAnswer
    QueryClaimGraph.materializeNode`,
  'kernel/computation-lifecycle': `
    ComputationLifecycleRegistry.commitProducerReplacement ComputationLifecycleRegistry.commitRun
    ComputationLifecycleRegistry.previewRunPublicationDecisions
    ComputationLifecycleRegistry.replaceReadIndex
    ComputationLifecycleRegistry.validateProducerReplacement ComputationRun.prepareChildCommit
    ComputationRun.registerPublicationStructuralDependencies ComputationRun.tryReuseChild
    ComputationRun.tryReissueChild`,
  'kernel/project-input': `
    CapturedSemanticRuntimeProjectInputHost.validatePullValidatedInScope
    SemanticRuntimeInputGeneration.validateRegisteredInputValues
    SemanticRuntimeProjectInputAuthority.capture SemanticRuntimeProjectInputRead.validateOrdered`,
  'kernel/publication': `
    StagedKernelPublicationContext.prepareReissue
    StagedKernelPublicationContext.finishCandidateBindings StagedKernelPublicationContext.seal
    StagedKernelPublicationContext.toDecisionPreviewCandidate`,
  'kernel/store': `
    KernelStore.analyzePublicationDependencies KernelStore.prepareHotDetailPublication
    KernelStore.prepareProductDetailPublication KernelStore.preparePublicationDecisions
    KernelStore.preparePublicationDetailBindings KernelStore.replacePublicationForOwner
    KernelStore.validatePublicationDetailReferenceClosures KernelStore.validateSurvivingReferences`,
  'mapping/lsp-types': `
    lsp-types.mapSemanticRuntimeTemplateHover`,
  'observation/binding-source-value-evaluator': `
    RuntimeBindingSourceValueEvaluator.create RuntimeBindingSourceValueEvaluator.evaluateInitialBoundControllerPropertyValue`,
  'resources/bindable-convergence': `
    bindable-convergence.readBindables bindable-convergence.bindableMemberTarget
    bindable-convergence.readDecoratorBindables bindable-convergence.declaredInputs`,
  'resources/resource-metadata-annotations': `
    resource-metadata-annotations.readCustomElementMetadataAnnotations`,
  'resources/template-renewal': `
    template-renewal.renewTemplateDefinitions`,
  'resources/resource-convergence-support': `
    resource-convergence-support.readObjectProperty resource-convergence-support.readStaticClassPropertyValue`,
  'resources/resource-definition-converger': `
    ResourceDefinitionConverger.recordsForDefinition
    ResourceDefinitionConverger.recordsForConvergenceSource ResourceDefinitionConverger.convergenceProductForDefinition
    ResourceDefinitionConverger.convergeCustomElement ResourceDefinitionConverger.convergeCustomAttribute
    ResourceDefinitionConverger.convergeThinNamedResource ResourceDefinitionConverger.convergeAttributePattern
    CustomElementConvergenceFrame.read CustomElementConvergenceFrame.readBindables
    CustomElementConvergenceFrame.readDependencies CustomElementConvergenceFrame.readTemplate
    CustomElementConvergenceFrame.readProcessContent CustomElementConvergenceFrame.readDecoratorIssues
    CustomElementConvergenceFrame.readWatches
    resource-definition-converger.materializeResourceAliases resource-definition-converger.readCustomElementCapture
    resource-definition-converger.findTemplateAdmissionForAbsolutePath
    resource-definition-converger.readAdmittedHtmlTemplate
    resource-definition-converger.resolveTemplateImportModuleKey`,
  'resources/resource-convention': `
    resource-convention.conventionTemplatePair`,
  'resources/resource-recognition-kernel-emitter': `
    resource-recognition-kernel-emitter.measureResourceRecognitionEmissionPhase`,
  'resources/resource-recognition-pass': `
    resource-recognition-pass.measureResourceRecognitionPhase`,
  'resources/resource-recognition-project-pass': `
    resource-recognition-project-pass.measureResourceRecognitionProjectPhase
    resource-recognition-project-pass.verifyActiveConsumers
    ResourceRecognitionProjectPass.recognizeAndEmit ResourceRecognitionProjectPass.recognizeSource`,
  'router/route-instruction-materialization': `
    route-instruction-materialization.evaluateRouterSourceExpression`,
  'runtime/semantic-runtime-session': `
    SemanticRuntimeLspSession.appDiagnostics SemanticRuntimeLspSession.runDiagnosticRequest
    SemanticRuntimeLspSession.runRequest SemanticRuntimeLspSession.tryPresentCursor SemanticRuntimeLspSession.templateCompletions
    SemanticRuntimeLspSession.templateCursorInfo`,
  'template/template-compilation-project-pass': `
    TemplateCompilationProjectPass.activatePlannedFamilies
    TemplateCompilationProjectPass.analyzeCompiledResources
    TemplateCompilationProjectPass.analyzeFrontDoors TemplateCompilationProjectPass.compileFrontDoors`,
  'type-system/checker-projector': `
    CheckerTypeProjector.membersForType`,
  'type-system/diagnostics': `
    diagnostics.readTypeSystemOverlayDiagnostics`,
  'type-system/project': `
    project.previousTemplateProgram project.templateImportFiles
    project.measureTypeSystemProjectPhase TypeSystemProjectBuilder.build`,
  'type-system/project-computation': `
    TypeSystemProjectComputationService.acquire
    TypeSystemProjectComputationService.acquireForAppCandidate`,
}).map(([file, names]) => [file, names.trim().split(/\s+/)]));

// Only fixed operational labels can enter the recording. Descriptors and
// query values are never used as labels.
export const phaseNames = `
  admission-index app-commit app-construction app-preflight app-world-composition
  attribute-classification attribute-syntax authoring-compiler-world batch-publication
  binding-behavior binding-command-lowering binding-data-flow binding-observation-issues
  binding-value-channel checker child-preparation compact-ownership compilation-unit compiled-template
  compiler-hook-world compiler-host component-compiler-world computed-observation-definitions
  computed-observer-sources configuration-option-shape-issues configuration-recognition
  controller-bind definition-convergence definition-header-details definition-product-records
  dialog-source-issues evaluated-source-index evaluation-session-fork expression-resource-plan
  fetch-client-source-issues framework-api-issues framework-capability-demands
  framework-service-root-enrichment framework-service-roots html-parse i18n-translation-binding
  i18n-translation-catalog kernel-emission local-template-definitions module-evaluation module-graph
  module-loader-issues named-recognition observation-records observation-source-issues
  open-seam-records operation-validation overlay-build overlay-diagnostics overlay-source-index
  program project-options proxy-observable-escapes resource-definition-api-issues
  resource-identity-records resource-index resource-recognition result-publication
  route-component-agent-materialization route-config-convergence route-config-recognition
  route-context-materialization route-context-parameter-reads route-instruction-materialization
  route-recognition-materialization route-recognizer-materialization route-runtime-topology
  route-tree-materialization router-options-materialization runtime-analysis runtime-composition
  runtime-effects runtime-expression-access-use runtime-rendering scope-api-issues scope-construction
  source-api-root-recognition source-file-selection source-records
  state-getter-binding-materialization state-source-issues state-store-lookup-issues
  state-store-materialization static-evaluation syntax-recognition target-type-projection
  template-compilation type-system validation-source-issues value-converter value-sites
  workspace-discovery ownership-sources compact-ownership
  kernel-emission:observation-records kernel-emission:source-records kernel-emission:target-type-projection
  kernel-emission:resource-identity-records kernel-emission:open-seam-records
  kernel-emission:definition-product-records kernel-emission:definition-header-details kernel-emission:batch-publication
`.trim().split(/\s+/);
