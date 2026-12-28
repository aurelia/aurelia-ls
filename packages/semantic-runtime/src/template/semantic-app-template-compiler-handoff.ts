import path from 'node:path';

import type { SemanticApp } from '../api/runtime.js';
import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { evaluationModuleHostPathKey, ResolvedEvaluationModuleSourceScope } from '../evaluation/package-origin.js';
import { EvaluationValueKind } from '../evaluation/values.js';
import { isFullPreview } from '../framework/versions.js';
import { registrationKeyPressure } from '../registration/evaluated-registration-value.js';
import {
  semanticSourceReferenceMatchesFilePath,
  type SemanticSourceReference,
} from '../api/source-reference.js';
import type { KernelStore } from '../kernel/store.js';
import type { AddressHandle, IdentityHandle, ProductHandle } from '../kernel/handles.js';
import { SourceFileRole } from '../kernel/address.js';
import { OpenSeamReasonKind } from '../kernel/open-seam.js';
import { compilerResourceOperands, type CompilerResourceImport } from './compiler-resource-operands.js';
import { ResourceProductDetails } from '../resources/product-details.js';
import { ResourceDefinitionKind } from '../resources/resource-kind.js';
import type { HtmlTemplateDefinitionDeclaration } from '../resources/html-template-metadata.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import { ComputationReadValidationScope, type ComputationRun } from '../kernel/computation-lifecycle.js';
import type { TemplateCompilerFrontDoorCurrentnessAuthority } from './template-compiler-site-invocation.js';
import {
  BrowserEffectiveTemplateMaterializer,
} from './browser-effective-template-materializer.js';
import {
  parseBrowserTemplateContextualFragmentDraft,
  parseBrowserTemplateFragmentDraft,
  serializeBrowserTemplateInnerHtml,
} from './browser-template-parser.js';
import type { TemplateCompilerDomServices } from './template-compiler-execution.js';
import type { TemplateResourceScope } from './compiler-world.js';
import { ownerRegistryLookup } from './resource-scope-builder.js';
import { queryTemplateCompilerDescendantElements } from './template-compiler-dom-selectors.js';
import { selectBrowserTemplateCompilerCarrier } from './browser-template-selection.js';
import {
  compileTemplateCompilerContextFamily,
  TemplateCompilerContextFamilyCompilationReasonRole,
  TemplateCompilerContextFamilyCompilationState,
  type TemplateCompilerContextFamilyCompilationReason,
} from './template-compiler-context-family-compilation.js';
import {
  projectTemplateCompilerCompiledDefinitionFamily,
  TemplateCompilerCompiledDefinitionFamilyState,
  type TemplateCompilerCompiledDefinitionFamilyValue,
  type TemplateCompilerCompiledDefinitionReason,
} from './template-compiler-compiled-definition-value.js';
import {
  projectTemplateCompilerCompiledHandoff,
  projectTemplateCompilerOccurrenceCompiledHandoff,
  sourceReference,
  TemplateCompilerSourceCompiledTemplateUnavailable,
  type TemplateCompilerCompiledHandoffLocalFamilyProjection,
  type TemplateCompilerCompiledHandoffSpreadClosure,
  type TemplateCompilerRuntimeExpressionEntry,
  type TemplateCompilerCompiledHandoffAddress,
  type TemplateCompilerCompiledHandoffValue,
} from './template-compiler-compiled-handoff-value.js';
import {
  projectTemplateCompilerRuntimeInstructionFamily,
  TemplateCompilerRuntimeInstructionFamilyState,
  TemplateCompilerRuntimeResourceRepresentation,
  type TemplateCompilerRuntimeInstructionFamilyValue,
  type TemplateCompilerRuntimeInstructionReason,
} from './template-instruction-runtime-value.js';
import type { TemplateCompilerContextFamilyValue } from './template-compiler-context-family-value.js';
import type {
  TemplateCompilerOccurrencePrecedentEmission,
  TemplateResourceRuntimeAnalysisEmission,
} from './template-compilation-project-pass.js';
import {
  projectSemanticAppRuntimeRegistrationRequirements,
  RuntimeRegistrationRequirementReasonKind,
  type RuntimeRegistrationRequirementCompilerInput,
  type RuntimeRegistrationRequirementReason,
  type SemanticAppRuntimeRegistrationRequirements,
} from './runtime-registration-requirements.js';
import {
  projectRuntimeSpreadCompilationHandoffs,
  type RuntimeSpreadCompilationHandoffResult,
  RuntimeSpreadCompilationHandoffState,
} from './runtime-spread-compilation-handoff.js';
import {
  compileTemplateCompilerOccurrenceFamily,
  type TemplateCompilerOccurrenceLocalDefinitionValue,
} from './template-compiler-occurrence-family-compilation.js';
import { TemplateCompilerSiteCursorFrontierKind } from './template-compiler-site-cursor-event.js';
import { HydrateTemplateControllerInstruction } from './instruction-ir.js';
import { TemplateProductDetails } from './product-details.js';
import { RuntimeControllerIssueKind } from './runtime-controller-issue.js';
import { frameworkTemplateControllerSemanticsForInstruction } from './template-controller-semantics.js';

const domServices: TemplateCompilerDomServices = {
  parse: parseBrowserTemplateContextualFragmentDraft,
  serialize: serializeBrowserTemplateInnerHtml,
  query: queryTemplateCompilerDescendantElements,
};

export const enum TemplateCompilerCompiledHandoffState {
  Exact = 'exact',
  Pending = 'pending',
  Ineligible = 'ineligible',
  Open = 'open',
  Abrupt = 'abrupt',
}

export const enum TemplateCompilerCompiledHandoffStage {
  Input = 'input',
  ContextFamily = 'context-family',
  RuntimeInstructions = 'runtime-instructions',
  CompiledDefinitions = 'compiled-definitions',
}

export interface TemplateCompilerCompiledHandoffReason {
  readonly stage: TemplateCompilerCompiledHandoffStage;
  readonly reasonKind: string;
  readonly summary: string;
  readonly stableKeys: readonly string[];
  readonly frontierCause: TemplateCompilerCompiledHandoffFrontierCause | null;
}

export interface TemplateCompilerCompiledHandoffFrontierCause {
  readonly frontierKind: string;
  readonly nodeOccurrenceKey: string | null;
  readonly attributeOccurrenceKey: string | null;
  readonly issue: TemplateCompilerCompiledHandoffIssueAuthority | null;
  readonly frameworkErrorCode: string | null;
  readonly source: SemanticSourceReference | null;
}

export interface TemplateCompilerCompiledHandoffIssueAuthority {
  readonly productHandle: ProductHandle;
  readonly identityHandle: IdentityHandle;
  readonly issueKind: string;
  readonly frameworkErrorCode: string | null;
}

export interface SemanticAppTemplateCompilerHandoffRequest {
  /** Current app generation opened with the `aot` inquiry profile so authored draft bindings are retained. */
  readonly app: SemanticApp;
  /** Exact source-file selection. Omit to materialize every app-runtime template resource. */
  readonly templateSourcePaths?: readonly string[];
  /** Include convention/authoring resources that are not members of the selected runtime app topology. */
  readonly includeAuthoringResources?: boolean;
}

export class SemanticAppTemplateCompilerHandoffBatch {
  constructor(
    readonly resources: readonly SemanticAppTemplateCompilerHandoffResource[],
    readonly unmatchedTemplateSourcePaths: readonly string[],
    readonly runtimeRegistrationRequirements: SemanticAppRuntimeRegistrationRequirements,
    /** Authored scripts supplying this cohort's effective resource and syntax lookup tables. */
    readonly compilerResourceSourcePaths: readonly string[],
    /** One effective application hook that unbounded runtime markup might invoke outside the analyzed calls. */
    readonly potentialRuntimeContentHook: {
      readonly resourceName: string;
      readonly source: SemanticSourceReference | null;
      readonly demand: string;
    } | null,
    /** Script imports required by compiler registrations. No specifier means a direct edge was not proven. */
    readonly compilerResourceImports: readonly CompilerResourceImport[],
    /** Controller.createWatchers parser calls that remain after template compilation. */
    readonly watcherExpressions: readonly TemplateCompilerRuntimeExpressionEntry[],
  ) {}
}

class SemanticAppTemplateCompilerMaterialization {
  constructor(
    readonly resource: TemplateResourceRuntimeAnalysisEmission,
    readonly handoff: SemanticAppTemplateCompilerHandoffOutcome,
    readonly requirementInputs: readonly RuntimeRegistrationRequirementCompilerInput[],
  ) {}
}

class SemanticAppTemplateCompilerLocalPreparation {
  constructor(
    readonly relation: TemplateCompilerOccurrenceLocalDefinitionValue,
    readonly resource: TemplateResourceRuntimeAnalysisEmission,
    readonly family: TemplateCompilerContextFamilyValue,
    readonly instructions: TemplateCompilerRuntimeInstructionFamilyValue,
    readonly definitions: TemplateCompilerCompiledDefinitionFamilyValue,
  ) {}
}

type SemanticAppTemplateCompilerPreparation =
  | {
      readonly state: 'unavailable';
      readonly materialization: SemanticAppTemplateCompilerMaterialization;
    }
  | {
      readonly state: 'exact';
      readonly resource: TemplateResourceRuntimeAnalysisEmission;
      readonly source: SemanticSourceReference | null;
      readonly family: TemplateCompilerContextFamilyValue;
      readonly instructions: TemplateCompilerRuntimeInstructionFamilyValue;
      readonly definitions: TemplateCompilerCompiledDefinitionFamilyValue;
      readonly markup: string;
      readonly authoredSourceRevision: string;
      readonly sourceAttachment: TemplateCompilerCompiledHandoffValue['address']['sourceAttachment'];
      readonly definitionProductHandle: ProductHandle;
      readonly localPreparations: readonly SemanticAppTemplateCompilerLocalPreparation[];
      readonly occurrenceSource: TemplateCompilerOccurrencePrecedentEmission | null;
    };

type SemanticAppTemplateCompilerHandoffOutcome =
  | {
      readonly state: TemplateCompilerCompiledHandoffState.Exact;
      readonly source: SemanticSourceReference | null;
      readonly reasons: readonly [];
      readonly value: TemplateCompilerCompiledHandoffValue;
    }
  | {
      readonly state: Exclude<
        TemplateCompilerCompiledHandoffState,
        TemplateCompilerCompiledHandoffState.Exact
      >;
      readonly source: SemanticSourceReference | null;
      readonly reasons: readonly TemplateCompilerCompiledHandoffReason[];
      readonly value: null;
    };

/** Keep the consuming definition address even when no compiled value can be detached. */
export type SemanticAppTemplateCompilerHandoffResource = SemanticAppTemplateCompilerHandoffOutcome & {
  readonly resourceName: string;
  readonly unrepresentedHtmlDeclaration: HtmlTemplateDefinitionDeclaration | null;
  readonly address: TemplateCompilerCompiledHandoffAddress | null;
  /** Runtime-compilation demand from a reached unsupported hook; this does not prove template-confined effects. */
  readonly runtimeFallback: 'process-content-unsupported' | null;
};

type UnavailableSemanticAppTemplateCompilerHandoffResource = Extract<
  SemanticAppTemplateCompilerHandoffOutcome,
  { readonly value: null }
>;

/**
 * Materialize app template compiler output and detach it before retiring the run-local browser/compiler world.
 *
 * This lives on the explicit browser-template subpath instead of `SemanticApp.ask`: build consumers opt into parse5,
 * while ordinary MCP and IDE query graphs keep the browser parser and run-local compiler allocations out of their
 * module, retention, and cache policy.
 */
export function materializeSemanticAppTemplateCompilerHandoffs(
  request: SemanticAppTemplateCompilerHandoffRequest,
): SemanticAppTemplateCompilerHandoffBatch {
  return compileHandoffs(request, false);
}

/** @internal Only for the provider's private, single-open runtime.
 * Intermediate bindings are not observable. Validate the entire app
 * independently on entry and exit, with no external selector supplied. */
export function materializePrivateBuildHandoffs(app: SemanticApp): SemanticAppTemplateCompilerHandoffBatch {
  if (app.runtime.frameworkSupport.buildCompilerTarget == null) throw new Error('Expected an explicit compiler target.');
  return compileHandoffs({ app, includeAuthoringResources: false }, true);
}

function compileHandoffs(
  request: SemanticAppTemplateCompilerHandoffRequest,
  privateBuild: boolean,
): SemanticAppTemplateCompilerHandoffBatch {
  const app = request.app;
  // Every resource in a handoff belongs to one committed app world. Revalidate that world before
  // returning the detached batch, including the registration requirements projected below.
  const emission = app.readCurrentEmission();
  const refusal = compilerInputRefusal(app, emission);
  const store = app.runtime.workspace.store;
  const requestedPaths = [...new Set(request.templateSourcePaths ?? [])];
  const candidates = request.includeAuthoringResources === true
    ? uniqueResources([
        ...emission.templates.resources,
        ...emission.templates.authoringResources,
      ])
    : emission.templates.resources;
  const selectedResources = candidates.filter((resource) =>
    requestedPaths.length === 0 || requestedPaths.some((filePath) => resourceMatchesPath(app, resource, filePath, store))
  );
  const localDefinitionIdentities = new Set(selectedResources.flatMap((resource) =>
    resource.compilation.unit.rootContext.dependencyIdentityHandles
  ));
  const resources = selectedResources.filter((resource) =>
    resource.compilation.definition.identityHandle == null
    || !localDefinitionIdentities.has(resource.compilation.definition.identityHandle)
  );
  const matchedPaths = new Set(requestedPaths.filter((filePath) =>
    selectedResources.some((resource) => resourceMatchesPath(app, resource, filePath, store))
  ));
  const inputs = compilerResourceInputs(emission, selectedResources, store);
  const unavailableInput = refusal ?? (!inputs.open ? null : {
    state: TemplateCompilerCompiledHandoffState.Open,
    kind: 'resource-input-open',
    summary: inputs.open,
  } as const);
  const run = app.runtime.computationLifecycle.begin({
    kind: 'semantic-app-template-compiler-handoff',
    reconciliationKey: `${app.project.projectKey}:template-compiler-handoff`,
    summary: 'Materialize detached browser-effective compiled template handoffs.',
  });
  try {
    // This synchronous projection cannot publish its working bindings. Keep
    // checking the lease and owning front door; share only the generation's
    // pull proof. The final app.requireCurrent() starts afresh before return.
    const scope = new ComputationReadValidationScope();
    const isCurrent = () => run.isCurrent() && app.isCurrent(scope);
    const currentness: TemplateCompilerFrontDoorCurrentnessAuthority = !privateBuild ? app : {
      isCurrent,
      requireCurrent() { run.requireCurrent(); app.requireCurrent(); },
      ownsTemplateCompilerFrontDoor: candidate => candidate === emission.templates.frontDoor && isCurrent(),
    };
    const hasRegistry = ownerRegistryLookup(emission.typeSystem.evaluation);
    const preparations = resources.map((resource, ordinal) => {
      const blocked = unavailableInput ?? (hasRegistry(resource.compilation.definition) ? {
        state: TemplateCompilerCompiledHandoffState.Open,
        kind: 'owner-registry-unverified',
        summary: 'The component provides a custom register function. Verify its compiler resources before precompiling this template.',
      } : null);
      if (!blocked) return prepareResource(currentness, emission, resource, ordinal, run, store);
      return unavailablePreparation(unavailableMaterialization(resource, unavailable(
        blocked.state,
        sourceReference(store, resource.compilation.unit.templateSource.sourceAddressHandle),
        TemplateCompilerCompiledHandoffStage.Input,
        blocked.kind,
        blocked.summary,
      )));
    });
    const requestorFamiliesByDefinitionProduct = uniquePreparedFamiliesByDefinitionProduct(preparations);
    const materialized = preparations.map((preparation) => preparation.state === 'exact'
      ? finalizeResource(preparation, requestorFamiliesByDefinitionProduct, store)
      : preparation.materialization
    );
    const cohortReasons: RuntimeRegistrationRequirementReason[] = [];
    if (selectedResources.length !== candidates.length) {
      cohortReasons.push({
        reasonKind: RuntimeRegistrationRequirementReasonKind.CompilerCohortIncomplete,
        summary: 'Selective template handoff materialization does not cover the complete app runtime cohort.',
        stableKeys: candidates
          .filter((candidate) => !selectedResources.includes(candidate))
          .map((candidate) => candidate.compilation.localKey),
      });
    }
    // With no resource to carry the refusal, compiler replacement still needs the negative evidence.
    if (resources.length === 0 && unavailableInput != null) {
      cohortReasons.push({
        reasonKind: RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable,
        summary: unavailableInput.summary,
        stableKeys: [unavailableInput.kind],
      });
    }
    const { requirements, watcherExpressions } = projectSemanticAppRuntimeRegistrationRequirements(
      emission,
      materialized.flatMap((entry) => entry.requirementInputs),
      store,
      cohortReasons,
    );
    const runtimeDemand = requirements.resources.reasons.find(reason =>
      reason.reasonKind === RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired);
    const batch = new SemanticAppTemplateCompilerHandoffBatch(
      materialized.map((entry): SemanticAppTemplateCompilerHandoffResource => ({
        ...entry.handoff,
        resourceName: entry.resource.compilation.definition.name,
        unrepresentedHtmlDeclaration: entry.resource.compilation.definition.template?.unrepresentedHtmlDeclaration ?? null,
        address: entry.handoff.value?.address ?? resourceAddress(emission, entry.resource),
        runtimeFallback: processContentRuntimeFallback(entry.handoff),
      })),
      requestedPaths.filter((filePath) => !matchedPaths.has(filePath)),
      requirements,
      inputs.sourcePaths,
      runtimeDemand && inputs.potentialRuntimeContentHook
        ? { ...inputs.potentialRuntimeContentHook, demand: runtimeDemand.summary } : null,
      inputs.packageImports,
      watcherExpressions,
    );
    app.requireCurrent();
    return batch;
  } finally {
    run.abort();
  }
}

function* reachedRegistrations(emission: AureliaAppWorldProjectEmission) {
  for (const source of emission.preTemplate.configuration.sources) {
    for (const step of source.observations.flatMap(observation => observation.steps)) {
      if (step.executionOrdinal == null) continue;
      for (const admission of step.registrationAdmissions) {
        const value = admission.registeredValue?.evaluatedValue;
        yield { source: source.admission.path, value, admission };
      }
    }
  }
}

function compilerInputRefusal(app: SemanticApp, emission: AureliaAppWorldProjectEmission) {
  const conflict = compilerPackageConflict(app, emission);
  if (conflict != null) return {
    state: TemplateCompilerCompiledHandoffState.Ineligible,
    kind: 'compiler-target-unsupported',
    summary: conflict,
  } as const;
  // An unknown global key can also turn a plain element into a resource in
  // another component. Do not rely on a positive lookup to detect this case.
  for (const { source, value, admission } of reachedRegistrations(emission)) {
    if (admission.openSeams.some(open => open.reasonKinds.includes(OpenSeamReasonKind.StaticEvaluationDynamicMutation))) {
      return {
        state: TemplateCompilerCompiledHandoffState.Open,
        kind: 'registration-key-open',
        summary: `A possible write leaves a registration in '${source}' open. Use a static registration or JIT.`,
      } as const;
    }
    if (value?.kind !== EvaluationValueKind.Class || !registrationKeyPressure(value).length) continue;
    return {
      state: TemplateCompilerCompiledHandoffState.Open,
      kind: 'registration-key-open',
      summary: `The resource key for '${value.declaration.name?.text ?? '(anonymous)'}' registered by '${source}' may change at runtime. Use a static registration or JIT.`,
    } as const;
  }
  return null;
}

// A build ABI is deliberately narrower than any editing profile. The two qualified
// graphs both report RC.2. A mismatched installed package contradicts either graph,
// but a matching version (or no resolution in a source-only inquiry) cannot prove
// the bundler will load it. Delivery still validates the actual module graph.
function compilerPackageConflict(app: SemanticApp, emission: AureliaAppWorldProjectEmission): string | null {
  const framework = emission.preTemplate.framework;
  if (app.runtime.frameworkSupport.buildCompilerTarget == null && framework.profile !== 'installed') {
    return `The '${framework.profile}' editing profile does not select a build ABI. Open a separate runtime with an explicit compiler target.`;
  }
  for (const edge of framework.packages) {
    if (edge.role !== 'compiler' || edge.kind === 'type') continue;
    // The full preview still advertises RC.2. These three implementations
    // differ from both qualified AOT graphs; other entries (including the
    // parser) can be shared with the historical preview. Never infer a
    // positive ABI match from the version label or an editing profile.
    if ((edge.name === '@aurelia/template-compiler' || edge.name === '@aurelia/runtime-html' || edge.name === '@aurelia/runtime')
      && edge.build?.state === 'conflict' && edge.build.matches.some(isFullPreview)) {
      return `Resolved ${edge.name} from ${edge.importer} matches ${edge.build.matches.join(', ')}, not a supported AOT target. `
        + 'Use the official JIT plugin or install the matching compiler and runtime packages.';
    }
    if (edge.status === 'mismatch') {
      return `Conflicting package owners for '${edge.specifier}' from ${edge.importer}. Align the compiler package resolutions or use JIT.`;
    }
    if (edge.manifest != null && (edge.version == null || edge.status === 'unknown')) {
      return `Cannot establish the installed compiler package '${edge.name ?? edge.specifier}' from ${edge.importer}. Check its version and runtime entrypoint.`;
    }
    if (edge.manifest != null && edge.version != null && edge.version !== '2.0.0-rc.2') {
      return `Resolved ${edge.name ?? edge.specifier}@${edge.version} from ${edge.importer}. The supported compiler targets require the 2.0.0-rc.2 package line. Align the installation or use JIT.`;
    }
  }
  return null;
}

/**
 * Resource lookup can change without any template or component carrier edit. Include effective winners
 * even for negative reads: a registered attribute renamed to a formerly plain HTML attribute changes lowering.
 * Don't treat every script or every declaration discovered for standalone authoring as a compiler input.
 */
function compilerResourceInputs(
  emission: AureliaAppWorldProjectEmission,
  resources: readonly TemplateResourceRuntimeAnalysisEmission[],
  store: KernelStore,
) {
  const scopes = new Set<TemplateResourceScope>();
  const definitions = new Set<ProductHandle>();
  const registrations = new Map<ProductHandle, Set<AddressHandle>>();
  const headers = new Set<ProductHandle>();
  const witnesses = new Set<AddressHandle>();
  for (const { compilation, runtimeAnalysis } of resources) {
    if (compilation.definition.productHandle != null) definitions.add(compilation.definition.productHandle);
    scopes.add(compilation.compilerWorld.resourceScope);
    for (const context of runtimeAnalysis.runtimeRendering.dynamicInstructionContexts) {
      scopes.add(context.resourceScope);
    }
    for (const { origin } of runtimeAnalysis.runtimeComposition.spreads.compilations) {
      if (origin.kind !== 'template') scopes.add(origin.resourceScope);
    }
  }
  for (const scope of scopes) {
    for (const lookup of [...scope.lookups, ...scope.blockedLookups]) {
      if (lookup.sourceAddressHandle != null) witnesses.add(lookup.sourceAddressHandle);
    }
    for (const resource of [...scope.lookups.map(lookup => lookup.winner), ...scope.syntaxResources]) {
      if (resource.definitionProductHandle != null) {
        definitions.add(resource.definitionProductHandle);
        if (resource.sourceAddressHandle != null) {
          const sites = registrations.get(resource.definitionProductHandle) ?? new Set<AddressHandle>();
          sites.add(resource.sourceAddressHandle);
          registrations.set(resource.definitionProductHandle, sites);
        }
      }
      else if (resource.resourceProductHandle != null) headers.add(resource.resourceProductHandle);
      if (resource.sourceAddressHandle != null) witnesses.add(resource.sourceAddressHandle);
    }
  }
  const paths = new Set<string>();
  for (const witness of witnesses) {
    const source = sourceFileAddressForAddress(store, witness);
    if (source?.role === SourceFileRole.AppSource) {
      paths.add(sourceFileAddressHostPath(emission.project.workspaceRootDir, source));
    }
  }
  // A registered element with no template of its own can still run processContent. Look up
  // visible application definitions, not just emitted handoffs or similarly named source methods.
  let potentialRuntimeContentHook: { resourceName: string; source: SemanticSourceReference | null } | null = null;
  const imports = new Map<string, CompilerResourceImport>();
  const addImport = (edge: CompilerResourceImport) => {
    const key = JSON.stringify([edge.importer, edge.specifier, edge.sourcePath]);
    const previous = imports.get(key);
    if (!previous || !previous.localName) imports.set(key, edge);
    else if (edge.localName && previous.localName !== edge.localName) imports.set(key + edge.localName, edge);
  };
  const operands = compilerResourceOperands(emission.preTemplate.evaluation, emission.resources, paths, addImport);
  // Associate a shipped resource with the consuming registration, not every
  // import of its module. Sibling consumers can import the same type solely
  // for annotations; that import need not survive the build.
  const requireImport = (importer: string, sourcePath: string) => {
    if (!/\.[cm]?js$/u.test(sourcePath)) return;
    const evaluation = emission.preTemplate.evaluation;
    const origin = evaluation.packageOriginForModuleKey(sourcePath);
    if (origin?.sourceScope !== ResolvedEvaluationModuleSourceScope.ExternalDependency
      || evaluation.packageOriginForModuleKey(importer)?.packageInstance.instanceKey === origin.packageInstance.instanceKey) return;
    // Even a namespace register() which publishes no resources is a compiler
    // input: a substituted module could make a previously plain tag active.
    paths.add(importer);
    paths.add(sourcePath);
    const sameModule = origin.buildLinks.filter(link =>
      evaluationModuleHostPathKey(link.physicalRuntimePath) === evaluationModuleHostPathKey(link.physicalSourcePath));
    const edges = [...origin.directImports, ...sameModule].filter(link =>
      evaluationModuleHostPathKey(link.containingFile) === evaluationModuleHostPathKey(importer));
    // A package barrel may supply a class from another module. Absence of
    // direct import evidence must not silently authorize that leaf.
    for (const specifier of edges.length ? edges.map(edge => edge.moduleSpecifier) : [null]) {
      addImport({ importer, specifier, sourcePath });
    }
  };
  for (const attachment of emission.resources.readDefinitionSourceAttachments()) {
    if (!definitions.has(attachment.definitionProductHandle) && !headers.has(attachment.headerProductHandle)) continue;
    operands.definition(attachment);
    const definition = store.readProductDetail(ResourceProductDetails.Definition, attachment.definitionProductHandle);
    if (attachment.carrier != null) {
      const owner = attachment.carrier.sourceFilePath;
      if (definition?.type === ResourceDefinitionKind.CustomElement || definition?.type === ResourceDefinitionKind.CustomAttribute) {
        for (const dependency of definition.dependencies) {
          if (dependency.moduleKey != null && dependency.htmlModule == null) {
            requireImport(owner, path.resolve(emission.project.rootDir, dependency.moduleKey));
          }
        }
      }
      for (const site of registrations.get(attachment.definitionProductHandle) ?? []) {
        const source = sourceFileAddressForAddress(store, site);
        if (source?.role === SourceFileRole.AppSource) {
          requireImport(sourceFileAddressHostPath(emission.project.workspaceRootDir, source), owner);
        }
      }
    }
    if (potentialRuntimeContentHook == null) {
      if (definition?.type === ResourceDefinitionKind.CustomElement && definition.processContent != null) {
        potentialRuntimeContentHook = {
          resourceName: definition.name,
          source: sourceReference(store, definition.processContent.addressHandle ?? definition.sourceAddressHandle),
        };
      }
    }
    for (const file of attachment.nameInputSourcePaths) paths.add(file);
    for (const span of [attachment.carrier, attachment.definitionExpression, attachment.target, attachment.targetDeclaration]) {
      if (span != null) paths.add(span.sourceFilePath);
    }
  }
  for (const { source, value, admission } of reachedRegistrations(emission)) {
    if (value != null) operands.registration(admission.sourceNode, value);
    if (value?.kind === EvaluationValueKind.ModuleNamespace) {
      requireImport(path.resolve(emission.project.rootDir, source), path.resolve(emission.project.rootDir, value.moduleKey));
    }
  }
  return { sourcePaths: [...paths].sort(), packageImports: [...imports.values()], potentialRuntimeContentHook, open: operands.open };
}

function resourceAddress(
  emission: AureliaAppWorldProjectEmission,
  resource: TemplateResourceRuntimeAnalysisEmission,
): TemplateCompilerCompiledHandoffAddress | null {
  const compilation = resource.compilation;
  if (compilation.definition.productHandle == null) return null;
  return {
    definitionProductHandle: compilation.definition.productHandle,
    definitionIdentityHandle: compilation.definition.identityHandle,
    compilerWorldProductHandle: compilation.compilerWorld.world.productHandle,
    compilerWorldIdentityHandle: compilation.compilerWorld.world.identityHandle,
    sourceAttachment: emission.resources.readDefinitionSourceAttachment(compilation.definition.productHandle),
  };
}

function processContentRuntimeFallback(
  outcome: SemanticAppTemplateCompilerHandoffOutcome,
): 'process-content-unsupported' | null {
  return outcome.state === TemplateCompilerCompiledHandoffState.Open
    && outcome.reasons.length > 0
    && outcome.reasons.every((reason) =>
      reason.frontierCause?.frontierKind === TemplateCompilerSiteCursorFrontierKind.ProcessContentUnsupported
      && reason.frontierCause.issue == null
    )
    ? 'process-content-unsupported'
    : null;
}

function uniqueResources(
  resources: readonly TemplateResourceRuntimeAnalysisEmission[],
): readonly TemplateResourceRuntimeAnalysisEmission[] {
  return [...new Map(resources.map((resource) => [resource.compilation.localKey, resource])).values()];
}

function prepareResource(
  currentness: TemplateCompilerFrontDoorCurrentnessAuthority,
  emission: AureliaAppWorldProjectEmission,
  resource: TemplateResourceRuntimeAnalysisEmission,
  ordinal: number,
  run: ComputationRun,
  store: KernelStore,
): SemanticAppTemplateCompilerPreparation {
  const compilation = resource.compilation;
  const occurrenceSource = occurrencePrecedentForResource(emission, resource);
  if (occurrenceSource != null) {
    return prepareOccurrenceResource(currentness, emission, resource, occurrenceSource, ordinal, run, store);
  }
  const templateSource = compilation.unit.templateSource;
  const source = sourceReference(store, templateSource.sourceAddressHandle);
  if (templateSource.markup == null) {
    return unavailablePreparation(unavailableMaterialization(resource, unavailable(
      TemplateCompilerCompiledHandoffState.Ineligible,
      source,
      TemplateCompilerCompiledHandoffStage.Input,
      'markup-unavailable',
      'Template compiler handoff requires authored markup.',
    )));
  }
  if (compilation.html.draft == null) {
    return unavailablePreparation(unavailableMaterialization(resource, unavailable(
      TemplateCompilerCompiledHandoffState.Pending,
      source,
      TemplateCompilerCompiledHandoffStage.Input,
      'authored-draft-unavailable',
      'Template compiler handoff requires retained authored HTML draft bindings; open the app with the aot profile.',
    )));
  }
  const localKey = `compiled-handoff:${ordinal}:${compilation.localKey}`;
  const browserDraft = parseBrowserTemplateFragmentDraft(templateSource.markup);
  const browser = new BrowserEffectiveTemplateMaterializer(run).materialize({
    localKey,
    sourceRevision: compilation.definition.template?.authoredSourceRevision ?? templateSource.productHandle,
    templateSource,
    authoredHtml: compilation.html,
    browser: browserDraft,
    carrierSelection: selectBrowserTemplateCompilerCarrier(browserDraft.fragment),
  });
  const family = compileTemplateCompilerContextFamily({
    compilationKey: localKey,
    compilation,
    browserEmission: browser,
    currentFrontDoor: emission.templates.frontDoor,
    compilerReadStore: store,
    domServices,
  });
  if (family.state !== TemplateCompilerContextFamilyCompilationState.Exact || family.value == null) {
    return unavailablePreparation(unavailableMaterialization(resource, {
      state: familyState(family.state),
      source,
      reasons: family.reasons
        .filter((reason) =>
          reason.role !== TemplateCompilerContextFamilyCompilationReasonRole.FrontierDerivative
        )
        .map((reason) => contextFamilyReason(reason, store)),
      value: null,
    }));
  }
  const instructions = projectTemplateCompilerRuntimeInstructionFamily({
    compilerTarget: compilation.compilerWorld.compilerTarget,
    family: family.value,
    productDetails: store,
    resourceRepresentation: TemplateCompilerRuntimeResourceRepresentation.Name,
  });
  if (instructions.state !== TemplateCompilerRuntimeInstructionFamilyState.Exact || instructions.value == null) {
    return unavailablePreparation(unavailableMaterialization(resource, {
      state: instructionState(instructions.state),
      source,
      reasons: instructions.reasons.map(runtimeInstructionReason),
      value: null,
    }));
  }
  const definitions = projectTemplateCompilerCompiledDefinitionFamily({
    family: family.value,
    instructions,
    readView: store,
  });
  if (definitions.state !== TemplateCompilerCompiledDefinitionFamilyState.Exact || definitions.value == null) {
    return unavailablePreparation(unavailableMaterialization(resource, {
      state: definitionState(definitions.state),
      source,
      reasons: definitions.reasons.map(compiledDefinitionReason),
      value: null,
    }));
  }
  if (!definitions.value.isCurrent()) {
    throw new Error(`Compiled handoff for '${compilation.definition.name}' changed before detachment.`);
  }
  const authoredSourceRevision = compilation.definition.template?.authoredSourceRevision
    ?? templateSource.productHandle;
  const sourceAttachment = emission.resources.readDefinitionSourceAttachment(compilation.definition.productHandle);
  const definitionProductHandle = compilation.definition.productHandle;
  if (definitionProductHandle == null) {
    return unavailablePreparation(unavailableMaterialization(resource, unavailable(
      TemplateCompilerCompiledHandoffState.Pending,
      source,
      TemplateCompilerCompiledHandoffStage.CompiledDefinitions,
      'definition-product-unavailable',
      'Template compiler handoff requires a materialized root resource definition identity.',
    )));
  }
  return {
    state: 'exact',
    resource,
    source,
    family: family.value,
    instructions: instructions.value,
    definitions: definitions.value,
    markup: templateSource.markup,
    authoredSourceRevision,
    sourceAttachment,
    definitionProductHandle,
    localPreparations: [],
    occurrenceSource: null,
  };
}

function occurrencePrecedentForResource(
  emission: AureliaAppWorldProjectEmission,
  resource: TemplateResourceRuntimeAnalysisEmission,
): TemplateCompilerOccurrencePrecedentEmission | null {
  if (resource.compilation.unit.rootContext.dependencyIdentityHandles.length === 0) return null;
  const family = emission.templates.frontDoor.familyForOwner(resource.compilation.familyOwnerHandle);
  if (family == null) return null;
  const productHandle = resource.compilation.definition.productHandle;
  const matches = [...family.appOccurrencePrecedents, ...family.authoringOccurrencePrecedents].filter((precedent) =>
    precedent.compilation.definition.productHandle === productHandle
    && precedent.compilation.analysisContextProductHandle === resource.compilation.analysisContextProductHandle
  );
  return matches.length === 1 ? matches[0]! : null;
}

function prepareOccurrenceResource(
  currentness: TemplateCompilerFrontDoorCurrentnessAuthority,
  emission: AureliaAppWorldProjectEmission,
  resource: TemplateResourceRuntimeAnalysisEmission,
  occurrenceSource: TemplateCompilerOccurrencePrecedentEmission,
  ordinal: number,
  run: ComputationRun,
  store: KernelStore,
): SemanticAppTemplateCompilerPreparation {
  const compilation = resource.compilation;
  const templateSource = occurrenceSource.compilation.unit.templateSource;
  const source = sourceReference(store, templateSource.sourceAddressHandle);
  if (templateSource.markup == null || occurrenceSource.compilation.html.draft == null) {
    return unavailablePreparation(unavailableMaterialization(resource, unavailable(
      TemplateCompilerCompiledHandoffState.Pending,
      source,
      TemplateCompilerCompiledHandoffStage.Input,
      'occurrence-source-unavailable',
      'Occurrence-first local-template handoff requires retained raw markup and authored draft bindings.',
    )));
  }
  const localKey = `compiled-handoff:${ordinal}:${compilation.localKey}:occurrence-family`;
  const browserDraft = parseBrowserTemplateFragmentDraft(templateSource.markup);
  const browser = new BrowserEffectiveTemplateMaterializer(run).materialize({
    localKey,
    sourceRevision: occurrenceSource.sourceRevision,
    templateSource,
    authoredHtml: occurrenceSource.compilation.html,
    browser: browserDraft,
    carrierSelection: selectBrowserTemplateCompilerCarrier(browserDraft.fragment),
  });
  const currentFamily = emission.templates.frontDoor.familyForOwner(compilation.familyOwnerHandle);
  if (currentFamily == null) {
    return unavailablePreparation(unavailableMaterialization(resource, unavailable(
      TemplateCompilerCompiledHandoffState.Ineligible,
      source,
      TemplateCompilerCompiledHandoffStage.Input,
      'occurrence-family-unavailable',
      'Occurrence-first local-template handoff lost its current front-door family.',
    )));
  }
  const occurrence = compileTemplateCompilerOccurrenceFamily({
    compilationKey: localKey,
    appCurrentness: currentness,
    occurrencePrecedent: occurrenceSource,
    browserEmission: browser,
    currentFrontDoor: emission.templates.frontDoor,
    currentFamily,
    appRootDefinitionProductHandle: compilation.appRootDefinitionProductHandle,
    publication: run,
    domServices,
  });
  if (occurrence.state !== TemplateCompilerContextFamilyCompilationState.Exact || occurrence.value == null) {
    return unavailablePreparation(unavailableMaterialization(resource, {
      state: familyState(occurrence.state),
      source,
      reasons: occurrence.reasons
        .filter((reason) => reason.role !== TemplateCompilerContextFamilyCompilationReasonRole.FrontierDerivative)
        .map((reason) => contextFamilyReason(reason, store)),
      value: null,
    }));
  }

  const projected = [occurrence.value.rootFamily, ...occurrence.value.locals.map((local) => local.family)].map((family) => {
    const instructions = projectTemplateCompilerRuntimeInstructionFamily({
      compilerTarget: compilation.compilerWorld.compilerTarget,
      family,
      productDetails: run.domainReadProjection,
      resourceRepresentation: TemplateCompilerRuntimeResourceRepresentation.Name,
    });
    if (instructions.state !== TemplateCompilerRuntimeInstructionFamilyState.Exact || instructions.value == null) {
      return { state: 'unavailable' as const, instructions };
    }
    const definitions = projectTemplateCompilerCompiledDefinitionFamily({
      family,
      instructions,
      readView: run.domainReadProjection,
    });
    if (definitions.state !== TemplateCompilerCompiledDefinitionFamilyState.Exact || definitions.value == null) {
      return { state: 'unavailable' as const, instructions, definitions };
    }
    return { state: 'exact' as const, family, instructions: instructions.value, definitions: definitions.value };
  });
  const unavailableProjection = projected.find((entry) => entry.state === 'unavailable') ?? null;
  if (unavailableProjection != null) {
    const definitionFailure = 'definitions' in unavailableProjection
      ? unavailableProjection.definitions ?? null
      : null;
    const reasons = definitionFailure != null
      ? definitionFailure.reasons.map(compiledDefinitionReason)
      : unavailableProjection.instructions.reasons.map(runtimeInstructionReason);
    const state = definitionFailure != null
      ? definitionState(definitionFailure.state)
      : instructionState(unavailableProjection.instructions.state);
    return unavailablePreparation(unavailableMaterialization(resource, {
      state,
      source,
      reasons,
      value: null,
    }));
  }
  const exactProjected = projected.filter((entry): entry is Extract<typeof entry, { readonly state: 'exact' }> =>
    entry.state === 'exact'
  );
  const root = exactProjected[0];
  if (root == null) throw new Error('Exact occurrence family lost its projected root.');
  const sourceResources = new Map([
    ...emission.templates.resources,
    ...emission.templates.authoringResources,
  ].map((candidate) => [candidate.compilation.unit.templateSource.productHandle, candidate] as const));
  const localPreparations = occurrence.value.locals.map((relation, index) => {
    const localResource = sourceResources.get(relation.sourceTemplateProductHandle) ?? null;
    const projection = exactProjected[index + 1] ?? null;
    if (localResource == null || projection == null) {
      throw new Error(
        `Occurrence local definition '${relation.definition.name}' lost its source compilation `
        + `(resource=${localResource == null ? 'missing' : 'exact'}, projection=${projection == null ? 'missing' : 'exact'}, `
        + `product=${relation.localDefinitionProductHandle}).`,
      );
    }
    return new SemanticAppTemplateCompilerLocalPreparation(
      relation,
      localResource,
      projection.family,
      projection.instructions,
      projection.definitions,
    );
  });
  if (!root.definitions.isCurrent() || localPreparations.some((local) => !local.definitions.isCurrent())) {
    throw new Error(`Occurrence compiled handoff for '${compilation.definition.name}' changed before detachment.`);
  }
  const sourceAttachment = emission.resources.readDefinitionSourceAttachment(compilation.definition.productHandle);
  const definitionProductHandle = compilation.definition.productHandle;
  if (definitionProductHandle == null) {
    return unavailablePreparation(unavailableMaterialization(resource, unavailable(
      TemplateCompilerCompiledHandoffState.Pending,
      source,
      TemplateCompilerCompiledHandoffStage.CompiledDefinitions,
      'definition-product-unavailable',
      'Occurrence compiler handoff requires a materialized root resource definition identity.',
    )));
  }
  return {
    state: 'exact',
    resource,
    source,
    family: root.family,
    instructions: root.instructions,
    definitions: root.definitions,
    markup: templateSource.markup,
    authoredSourceRevision: occurrenceSource.sourceRevision,
    sourceAttachment,
    definitionProductHandle,
    localPreparations,
    occurrenceSource,
  };
}

function finalizeResource(
  preparation: Extract<SemanticAppTemplateCompilerPreparation, { readonly state: 'exact' }>,
  requestorFamiliesByDefinitionProduct: ReadonlyMap<ProductHandle, TemplateCompilerContextFamilyValue>,
  store: KernelStore,
): SemanticAppTemplateCompilerMaterialization {
  if (
    !preparation.family.isCurrent()
    || !preparation.instructions.isCurrent()
    || !preparation.definitions.isCurrent()
    || preparation.localPreparations.some((local) =>
      !local.family.isCurrent() || !local.instructions.isCurrent() || !local.definitions.isCurrent()
    )
  ) {
    throw new Error(`Compiled handoff for '${preparation.resource.compilation.definition.name}' changed before final detachment.`);
  }
  const resource = preparation.resource;
  const compilation = resource.compilation;
  const orphan = rootConditionalLinkFailure(resource, preparation.family, store);
  if (orphan != null) {
    return unavailableMaterialization(resource, {
      state: TemplateCompilerCompiledHandoffState.Abrupt,
      source: preparation.source,
      value: null,
      reasons: [orphan],
    });
  }
  const spreadCompilations = [
    projectRuntimeSpreadCompilationHandoffs({
      resource,
      family: preparation.family,
      requestorFamiliesByDefinitionProduct,
      store,
    }),
    ...preparation.localPreparations.map((local) => projectRuntimeSpreadCompilationHandoffs({
      resource: local.resource,
      family: local.family,
      requestorFamiliesByDefinitionProduct,
      store,
    })),
  ];
  const spreadClosure = combinedSpreadCompilationClosure(spreadCompilations);
  const spreadPlansByInstruction = new Map(spreadCompilations.flatMap((result) =>
    result.state === RuntimeSpreadCompilationHandoffState.Exact ? [...result.plansByInstruction] : []
  ));
  const definitionsByRootProduct = new Map<ProductHandle, TemplateCompilerCompiledDefinitionFamilyValue>([
    [preparation.definitionProductHandle, preparation.definitions],
    ...preparation.localPreparations.map((local) => [
      local.relation.localDefinitionProductHandle,
      local.definitions,
    ] as const),
  ]);
  const localProjections: TemplateCompilerCompiledHandoffLocalFamilyProjection[] = preparation.localPreparations.map(
    (local) => {
      const parentDefinitions = definitionsByRootProduct.get(local.relation.parentDefinitionProductHandle) ?? null;
      if (parentDefinitions == null) {
        throw new Error(`Local definition '${local.relation.definition.name}' lost its parent compiled family.`);
      }
      return {
        definitions: local.definitions,
        sourceCompiledTemplates: local.resource.compilation.compiledTemplate,
        parentDefinitions,
        localDefinitionProductHandle: local.relation.localDefinitionProductHandle,
        localDefinitionIdentityHandle: local.relation.localDefinitionIdentityHandle,
        parentDefinitionProductHandle: local.relation.parentDefinitionProductHandle,
        declarationOrdinal: local.relation.declarationOrdinal,
        compilerAddedDependencyOrdinal: local.relation.compilerAddedDependencyOrdinal,
      };
    },
  );
  const sourceMap = preparation.occurrenceSource?.compilation.unit.templateSource.sourceMap
    ?? compilation.unit.templateSource.sourceMap;
  const handoffValueRequest = {
    definitions: preparation.definitions,
    sourceCompiledTemplates: compilation.compiledTemplate,
    address: {
      definitionProductHandle: preparation.definitionProductHandle,
      definitionIdentityHandle: compilation.definition.identityHandle,
      compilerWorldProductHandle: compilation.compilerWorld.world.productHandle,
      compilerWorldIdentityHandle: compilation.compilerWorld.world.identityHandle,
      sourceAttachment: preparation.sourceAttachment,
    },
    markup: preparation.markup,
    compilerTarget: compilation.compilerWorld.compilerTarget,
    authoredSourceRevision: preparation.authoredSourceRevision,
    sourceMap,
    source: preparation.source,
    store,
    spreadPlansByInstruction,
    spreadClosure,
  } as const;
  let detachedValue: TemplateCompilerCompiledHandoffValue;
  try {
    detachedValue = localProjections.length === 0
      ? projectTemplateCompilerCompiledHandoff(handoffValueRequest)
      : projectTemplateCompilerOccurrenceCompiledHandoff({
          ...handoffValueRequest,
          locals: localProjections,
        });
  } catch (error) {
    if (!(error instanceof TemplateCompilerSourceCompiledTemplateUnavailable)) throw error;
    return unavailableMaterialization(resource, {
      state: TemplateCompilerCompiledHandoffState.Ineligible,
      source: preparation.source,
      value: null,
      reasons: [{
        stage: TemplateCompilerCompiledHandoffStage.CompiledDefinitions,
        reasonKind: error.reasonKind,
        summary: error.message,
        stableKeys: error.stableKeys,
        frontierCause: null,
      }],
    });
  }
  const handoff: SemanticAppTemplateCompilerHandoffOutcome = {
    state: TemplateCompilerCompiledHandoffState.Exact,
    source: preparation.source,
    reasons: [],
    value: detachedValue,
  };
  return new SemanticAppTemplateCompilerMaterialization(
    resource,
    handoff,
    [
      {
        resource,
        family: preparation.family,
        instructions: preparation.instructions,
        spreadHandoff: spreadCompilations[0]!,
        unavailableReasons: [],
      },
      ...preparation.localPreparations.map((local, index) => ({
        resource: local.resource,
        family: local.family,
        instructions: local.instructions,
        spreadHandoff: spreadCompilations[index + 1]!,
        unavailableReasons: [],
      })),
    ],
  );
}

/**
 * An authored controller issue alone cannot reject a build: hooks may reorder the final rows, and
 * lazy views need not run. Require the same unconditional built-in controller prefix at the app root.
 */
function rootConditionalLinkFailure(
  resource: TemplateResourceRuntimeAnalysisEmission,
  family: TemplateCompilerContextFamilyValue,
  store: KernelStore,
): TemplateCompilerCompiledHandoffReason | null {
  const { compilation, runtimeAnalysis: { runtimeRendering } } = resource;
  if (compilation.appRootDefinitionProductHandle !== compilation.definition.productHandle
    || !runtimeRendering.controllerIssues.some(issue => issue.issueKind === RuntimeControllerIssueKind.ElseWithoutIf)
    || family.sourceOpenSeams.length > 0) return null;

  const children = runtimeRendering.rootController.readChildren();
  for (const [index, row] of family.root.rows.entries()) {
    const instruction = row.instructions[0];
    const child = children[index];
    if (row.instructions.length !== 1 || !(instruction instanceof HydrateTemplateControllerInstruction)
      || instruction.attribute.productHandle == null || child?.instructionProductHandle == null
      || frameworkTemplateControllerSemanticsForInstruction(store, instruction) == null) return null;
    const authored = store.readProductDetail(TemplateProductDetails.Instruction, child.instructionProductHandle);
    if (!(authored instanceof HydrateTemplateControllerInstruction)
      || authored.attribute.productHandle !== instruction.attribute.productHandle
      || authored.definitionProductHandle !== instruction.definitionProductHandle
      || authored.linked !== instruction.linked) return null;
    const issue = runtimeRendering.controllerIssues.find(candidate =>
      candidate.issueKind === RuntimeControllerIssueKind.ElseWithoutIf && candidate.controllerProductHandle === child.productHandle);
    if (issue == null) continue;
    // RC.2 dereferences a missing first sibling before reaching the mapped AUR0810 throw.
    if (index === 0 && compilation.compilerWorld.compilerTarget === 'rc2') return null;
    return {
      stage: TemplateCompilerCompiledHandoffStage.RuntimeInstructions,
      reasonKind: issue.issueKind,
      summary: issue.message + ' Place [else] after [if] in the same controller sequence.',
      stableKeys: [issue.productHandle],
      frontierCause: {
        frontierKind: issue.phase,
        nodeOccurrenceKey: null,
        attributeOccurrenceKey: null,
        frameworkErrorCode: issue.frameworkErrorCode,
        source: sourceReference(store, issue.sourceAddressHandle),
        issue: issueAuthority(issue),
      },
    };
  }
  return null;
}

function uniquePreparedFamiliesByDefinitionProduct(
  preparations: readonly SemanticAppTemplateCompilerPreparation[],
): ReadonlyMap<ProductHandle, TemplateCompilerContextFamilyValue> {
  const grouped = new Map<ProductHandle, TemplateCompilerContextFamilyValue[]>();
  for (const preparation of preparations) {
    if (preparation.state !== 'exact') continue;
    for (const [definitionProductHandle, family] of [
      [preparation.definitionProductHandle, preparation.family] as const,
      ...preparation.localPreparations.map((local) => [
        local.relation.localDefinitionProductHandle,
        local.family,
      ] as const),
    ]) {
      const families = grouped.get(definitionProductHandle);
      if (families == null) {
        grouped.set(definitionProductHandle, [family]);
      } else {
        families.push(family);
      }
    }
  }
  return new Map([...grouped].flatMap(([definitionProductHandle, families]) =>
    families.length === 1
      ? [[definitionProductHandle, families[0]!] as const]
      : []
  ));
}

function unavailablePreparation(
  materialization: SemanticAppTemplateCompilerMaterialization,
): SemanticAppTemplateCompilerPreparation {
  return { state: 'unavailable', materialization };
}

function unavailableMaterialization(
  resource: TemplateResourceRuntimeAnalysisEmission,
  handoff: UnavailableSemanticAppTemplateCompilerHandoffResource,
): SemanticAppTemplateCompilerMaterialization {
  return new SemanticAppTemplateCompilerMaterialization(
    resource,
    handoff,
    [{
      resource,
      family: null,
      instructions: null,
      spreadHandoff: null,
      unavailableReasons: handoff.reasons.map((reason) => ({
        reasonKind: RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable,
        summary: reason.summary,
        stableKeys: [reason.stage, reason.reasonKind, ...reason.stableKeys],
      })),
    }],
  );
}

function resourceMatchesPath(
  app: SemanticApp,
  resource: TemplateResourceRuntimeAnalysisEmission,
  filePath: string,
  store: KernelStore,
): boolean {
  const source = sourceReference(store, resource.compilation.unit.templateSource.sourceAddressHandle);
  const candidates = path.isAbsolute(filePath)
    ? [
        filePath,
        path.relative(app.project.rootDir, filePath),
        path.relative(app.runtime.workspace.rootDir, filePath),
      ]
    : [filePath];
  return candidates.some((candidate) => semanticSourceReferenceMatchesFilePath(source, candidate));
}

function issueAuthority(issue: TemplateCompilerCompiledHandoffIssueAuthority): TemplateCompilerCompiledHandoffIssueAuthority {
  return {
    productHandle: issue.productHandle,
    identityHandle: issue.identityHandle,
    issueKind: issue.issueKind,
    frameworkErrorCode: issue.frameworkErrorCode,
  };
}

function contextFamilyReason(
  reason: TemplateCompilerContextFamilyCompilationReason,
  store: KernelStore,
): TemplateCompilerCompiledHandoffReason {
  const cause = reason.frontierCause;
  const issue = cause?.issue ?? null;
  return {
    stage: TemplateCompilerCompiledHandoffStage.ContextFamily,
    reasonKind: `${reason.stage}:${reason.reasonKind}`,
    summary: reason.summary,
    stableKeys: reason.stableKeys,
    frontierCause: cause == null
      ? null
      : {
          frontierKind: cause.frontierKind,
          frameworkErrorCode: cause.frameworkErrorCode,
          nodeOccurrenceKey: cause.nodeOccurrenceKey,
          attributeOccurrenceKey: cause.attributeOccurrenceKey,
          issue: issue == null ? null : issueAuthority(issue),
          source: sourceReference(store, cause.sourceAddressHandle),
        },
  };
}

function runtimeInstructionReason(
  reason: TemplateCompilerRuntimeInstructionReason,
): TemplateCompilerCompiledHandoffReason {
  return {
    stage: TemplateCompilerCompiledHandoffStage.RuntimeInstructions,
    reasonKind: reason.reasonKind,
    summary: reason.summary,
    stableKeys: [reason.instructionKind, reason.instructionProductHandle]
      .filter((value) => value != null)
      .map(String),
    frontierCause: null,
  };
}

function compiledDefinitionReason(
  reason: TemplateCompilerCompiledDefinitionReason,
): TemplateCompilerCompiledHandoffReason {
  return {
    stage: TemplateCompilerCompiledHandoffStage.CompiledDefinitions,
    reasonKind: reason.reasonKind,
    summary: reason.summary,
    stableKeys: reason.stableKeys,
    frontierCause: null,
  };
}

function unavailable(
  state: Exclude<TemplateCompilerCompiledHandoffState, TemplateCompilerCompiledHandoffState.Exact>,
  source: SemanticSourceReference | null,
  stage: TemplateCompilerCompiledHandoffStage,
  reasonKind: string,
  summary: string,
): UnavailableSemanticAppTemplateCompilerHandoffResource {
  return {
    state,
    source,
    value: null,
    reasons: [{ stage, reasonKind, summary, stableKeys: [], frontierCause: null }],
  };
}

function familyState(
  state: TemplateCompilerContextFamilyCompilationState,
): Exclude<TemplateCompilerCompiledHandoffState, TemplateCompilerCompiledHandoffState.Exact> {
  switch (state) {
    case TemplateCompilerContextFamilyCompilationState.Pending: return TemplateCompilerCompiledHandoffState.Pending;
    case TemplateCompilerContextFamilyCompilationState.Ineligible: return TemplateCompilerCompiledHandoffState.Ineligible;
    case TemplateCompilerContextFamilyCompilationState.Open: return TemplateCompilerCompiledHandoffState.Open;
    case TemplateCompilerContextFamilyCompilationState.Abrupt: return TemplateCompilerCompiledHandoffState.Abrupt;
    case TemplateCompilerContextFamilyCompilationState.Exact:
      throw new Error('Exact context-family state cannot be projected as unavailable.');
  }
}

function instructionState(
  state: TemplateCompilerRuntimeInstructionFamilyState,
): TemplateCompilerCompiledHandoffState.Pending | TemplateCompilerCompiledHandoffState.Ineligible {
  if (state === TemplateCompilerRuntimeInstructionFamilyState.Exact) {
    throw new Error('Exact instruction-family state cannot be projected as unavailable.');
  }
  return state === TemplateCompilerRuntimeInstructionFamilyState.Pending
    ? TemplateCompilerCompiledHandoffState.Pending
    : TemplateCompilerCompiledHandoffState.Ineligible;
}

function combinedSpreadCompilationClosure(
  results: readonly RuntimeSpreadCompilationHandoffResult[],
): TemplateCompilerCompiledHandoffSpreadClosure {
  const unavailable = results.filter((result) => result.state !== RuntimeSpreadCompilationHandoffState.Exact);
  if (unavailable.length === 0) return {
    state: 'exact', reasons: [], directExpressions: results.flatMap(result => result.directExpressions),
  };
  const state = unavailable.some((result) => result.state === RuntimeSpreadCompilationHandoffState.Ineligible)
    ? 'ineligible'
    : unavailable.some((result) => result.state === RuntimeSpreadCompilationHandoffState.Open)
      ? 'open'
      : 'pending';
  return {
    state,
    reasons: unavailable.flatMap((result) => result.reasons.map((reason) => ({
      reasonKind: reason.reasonKind,
      summary: reason.summary,
      stableKeys: reason.stableKeys,
      source: reason.source,
    }))),
  };
}

function definitionState(
  state: TemplateCompilerCompiledDefinitionFamilyState,
): TemplateCompilerCompiledHandoffState.Pending | TemplateCompilerCompiledHandoffState.Ineligible {
  if (state === TemplateCompilerCompiledDefinitionFamilyState.Exact) {
    throw new Error('Exact compiled-definition state cannot be projected as unavailable.');
  }
  return state === TemplateCompilerCompiledDefinitionFamilyState.Pending
    ? TemplateCompilerCompiledHandoffState.Pending
    : TemplateCompilerCompiledHandoffState.Ineligible;
}
