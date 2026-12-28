/** Detached build-consumer contract; ordinary semantic-runtime imports do not load the HTML parser. */
export type { RuntimeExpressionAstValue } from '../expression/runtime-ast-value.js';
export type { TemplateCompilerCompiledHandoffScopeRead } from './compiled-binding-scope-read.js';
export type { RuntimeNodeObserverDemand, RuntimeNodeObserverTarget } from './runtime-registration-requirement-model.js';

/** Explicit browser oracle helpers retained for standards-parity assurance. */
export { browserTemplateStructure } from './browser-template-draft.js';
export { parseBrowserTemplateFragmentDraft } from './browser-template-parser.js';

export {
  TemplateCompilerFrameworkInstructionType,
  TemplateCompilerRuntimeElementDataKind,
} from './template-instruction-runtime-value.js';

export {
  TEMPLATE_COMPILER_COMPILED_HANDOFF_VERSION,
  type TemplateCompilerCompiledHandoffAddress,
  type TemplateCompilerCompiledHandoffAttribute,
  type TemplateCompilerCompiledHandoffBindable,
  type TemplateCompilerCompiledHandoffDependencyReference,
  type TemplateCompilerCompiledHandoffDefinition,
  type TemplateCompilerCompiledHandoffDefinitionOwner,
  type TemplateCompilerCompiledHandoffElement,
  type TemplateCompilerCompiledHandoffInstructionValue,
  type TemplateCompilerCompiledHandoffSpreadCase,
  type TemplateCompilerCompiledHandoffSpreadClosure,
  type TemplateCompilerCompiledHandoffSpreadClosureReason,
  type TemplateCompilerRuntimeExpressionEntry,
  type TemplateCompilerRuntimeExpressionEntry as TemplateCompilerCompiledHandoffSpreadExpressionEntry,
  type TemplateCompilerCompiledHandoffSpreadPlan,
  type TemplateCompilerCompiledHandoffSpreadTarget,
  type TemplateCompilerCompiledHandoffSourceCompiledTemplate,
  type TemplateCompilerCompiledHandoffTree,
  type TemplateCompilerCompiledHandoffValue,
} from './template-compiler-compiled-handoff-value.js';

export {
  materializeSemanticAppTemplateCompilerHandoffs,
  materializePrivateBuildHandoffs,
  TemplateCompilerCompiledHandoffState,
  type SemanticAppTemplateCompilerHandoffResource,
} from './semantic-app-template-compiler-handoff.js';

export {
  SEMANTIC_APP_RUNTIME_REGISTRATION_REQUIREMENTS_VERSION,
  RuntimeRegistrationRequirementGroupKind,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
  type RuntimeRegistrationRequirementGroupReference,
  type RuntimeRegistrationRequirementLeaf,
  type RuntimeRegistrationRequirementReason,
  type RuntimeRegistrationRequirementSelection,
  type SemanticAppRuntimeRegistrationRequirements,
} from './runtime-registration-requirements.js';

export {
  materializeSemanticAppStandardConfigurationSourceAttachments,
  StandardConfigurationBrowserFacadeDefaultSourceCarrier,
  StandardConfigurationSourceNonReplaceableReason,
  StandardConfigurationSourceCarrierKind,
  StandardConfigurationSourceNonReplaceableReasonKind,
  type StandardConfigurationAuthoredSourceSlice,
  type StandardConfigurationExplicitSourceCarrier,
  type StandardConfigurationSourceCarrier,
  type StandardConfigurationSourceAttachment,
  type StandardConfigurationUnavailableSourceCarrier,
} from '../configuration/standard-configuration-source-attachment.js';

export { collectRetainedCompilerRegistrationPressure } from './runtime-registration-closure-pressure.js';
export { semanticAppNeedsRuntimeCompositionAnalysis } from './runtime-composition-compiler-demand.js';

export { CustomElementTemplateModuleRole } from '../resources/custom-element-definition.js';
export { ResourceCarrierKind } from '../resources/resource-kind.js';
