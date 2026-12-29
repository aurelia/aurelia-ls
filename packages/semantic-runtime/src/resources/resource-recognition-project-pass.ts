import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import type ts from 'typescript';
import { AuthoredSourceTextCache } from '../kernel/authored-source-text.js';
import type { resourceMetadataForSource } from '../framework/app-framework.js';
import type { SemanticFrameworkObservation, SemanticFrameworkRule } from '../framework/versions.js';
import { conventionVersionObservations } from './resource-convention.js';
import { viteVersionObservations } from './vite-version-observations.js';
import type { ViteRemap } from './vite-resolution.js';
import { HtmlPackageImports } from './html-package-imports.js';
import { evaluationModuleKey, type ResolvedEvaluationModuleOrigin } from '../evaluation/package-origin.js';

import type { KernelStore } from '../kernel/store.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import type { AddressHandle, EvidenceHandle, ProductHandle } from '../kernel/handles.js';
import type {
  ProjectBootFrame,
  SourceFileAdmission,
} from '../boot/frames.js';
import type { EvaluationModuleResolutionOpen } from '../evaluation/module-host.js';
import {
  mergeStaticCallableExecutionBindings,
  StaticCallableExecutionBindings,
} from '../evaluation/function-execution.js';
import {
  isEvaluatedProjectSource,
  type StaticProjectEvaluationAccess,
  type StaticProjectEvaluationResult,
} from '../evaluation/project-evaluation.js';
import type { TypeSystemProject } from '../type-system/project.js';
import {
  ResourceRecognitionContext,
  ResourceRecognitionContextIndex,
} from './resource-recognition-context.js';
import type { ResourceRecognitionObservation } from './resource-observation.js';
import { ResourceRecognitionPass } from './resource-recognition-pass.js';
import type {
  ResourceRecognitionPhaseTiming,
  ResourceRecognitionProfile,
} from './resource-recognition-pass.js';
import {
  ResourceRecognitionKernelEmission,
} from './resource-recognition-kernel-emitter.js';
import type { ResourceDefinitionHeaderEmission } from './resource-definition-header-emission.js';
import {
  ResourceDefinitionConvergenceEmission,
  ResourceDefinitionConverger,
} from './resource-definition-converger.js';
import type { FullResourceDefinition } from './resource-definition.js';
import {
  NamedResourceDefinitionContributionKind,
  ResourceDefinitionKind,
  registrationResourceKindFor,
} from './resource-kind.js';
import {
  ResourceConventionTransformAdmissionMaterializer,
  type ConventionRuleSelector,
  type NormalizedResourceConventionTransformAdmission,
  type ResourceConventionToolingEvaluationContext,
  type ResourceConventionTransformAdmissionIndex,
} from './resource-convention-transform-admission.js';
import {
  PackageResourceBuildBridgeMaterializer,
  type PackageResourceBuildBridgeIndex,
} from './package-resource-build-bridge.js';
import {
  materializeResourceDefinitionSourceAttachments,
  type ResourceDefinitionSourceAttachment,
} from './resource-definition-source-attachment.js';

/** Resource-recognition result for one boot-admitted source file. */
export class ResourceRecognitionSourceResult {
  constructor(
    /** Source admission that anchored emitted records. */
    readonly admission: SourceFileAdmission,
    /** Module key used by the static evaluator for this source. */
    readonly moduleKey: string,
    /** Resource observations found in the admitted source module. */
    readonly observations: readonly ResourceRecognitionObservation[],
    /** Kernel emission result carrying typed definition-header handles. */
    readonly emission: ResourceRecognitionKernelEmission,
    /** Full definition convergence result for the source. */
    readonly convergence: ResourceDefinitionConvergenceEmission,
    /** Detached authored geometry for the source's converged definitions. */
    readonly definitionSourceAttachments: ReadonlyMap<FullResourceDefinition, ResourceDefinitionSourceAttachment>,
    /** Module edges left unresolved while preparing evaluation for this source. */
    readonly unresolvedModules: readonly EvaluationModuleResolutionOpen[],
    /** Phase timings for this source's recognition work. */
    readonly profile: ResourceRecognitionProfile,
  ) {}
}

export type ResourceRecognitionProjectPhaseName =
  | 'source-file-selection'
  | 'evaluated-source'
  | 'open-source'
  | ResourceRecognitionPhaseTiming['name'];

export interface ResourceRecognitionProjectPhaseTiming {
  readonly name: ResourceRecognitionProjectPhaseName;
  readonly milliseconds: number;
}

export interface ResourceRecognitionProjectProfile {
  readonly totalMilliseconds: number;
  readonly phases: readonly ResourceRecognitionProjectPhaseTiming[];
}

/** One framework-effective resource definition and the observed carrier variants it superseded. */
export class EffectiveResourceDefinitionSelection {
  constructor(
    readonly definition: FullResourceDefinition,
    readonly supersededDefinitions: readonly FullResourceDefinition[],
    readonly sourceAttachment: ResourceDefinitionSourceAttachment | null,
    readonly supersededSourceAttachments: readonly ResourceDefinitionSourceAttachment[],
  ) {}
}

/** Resource-recognition result for one booted project frame. */
export class ResourceRecognitionProjectResult {
  readonly definitionSelections: readonly EffectiveResourceDefinitionSelection[];
  readonly callableBindings: StaticCallableExecutionBindings;

  constructor(
    /** Project frame whose source files were recognized. */
    readonly project: ProjectBootFrame,
    /** Per-source recognition results. */
    readonly sources: readonly ResourceRecognitionSourceResult[],
    /** Aggregate resource-recognition timings for app-world pressure. */
    readonly profile: ResourceRecognitionProjectProfile,
    readonly frameworkObservations: readonly SemanticFrameworkObservation[] = [],
    private readonly templatePackages: ReadonlyMap<string, ResolvedEvaluationModuleOrigin> = new Map(),
    readonly conventionRules: readonly SemanticFrameworkRule[] = [],
    readonly viteRemaps: readonly ViteRemap[] = [],
    readonly canRenew = false,
    readonly activeConsumers?: ActiveConsumers,
  ) {
    const sourceAttachments = new Map(
      sources.flatMap((source) => [...source.definitionSourceAttachments.entries()]),
    );
    this.definitionSelections = effectiveResourceDefinitionSelections(
      sources.flatMap((source) => source.convergence.definitions),
      sourceAttachments,
    );
    this.callableBindings = mergeStaticCallableExecutionBindings(
      sources.map((source) => source.convergence.callableBindings),
    );
  }

  readObservations(): readonly ResourceRecognitionObservation[] {
    return this.sources.flatMap((source) => source.observations);
  }

  templatePackageOrigin(moduleKey: string): ResolvedEvaluationModuleOrigin | null {
    return this.templatePackages.get(evaluationModuleKey(this.project.rootDir, moduleKey)) ?? null;
  }

  readDefinitionHeaders(): readonly ResourceDefinitionHeaderEmission[] {
    return this.sources.flatMap((source) => source.emission.definitions);
  }

  readDefinitions(): readonly FullResourceDefinition[] {
    return this.definitionSelections.map((selection) => selection.definition);
  }

  readSupersededDefinitions(): readonly FullResourceDefinition[] {
    return this.definitionSelections.flatMap((selection) => selection.supersededDefinitions);
  }

  readDefinitionSourceAttachments(): readonly ResourceDefinitionSourceAttachment[] {
    return this.definitionSelections.flatMap((selection) =>
      selection.sourceAttachment == null ? [] : [selection.sourceAttachment]
    );
  }

  /** Join a current definition product to its authored carrier even when commit retained an equivalent detail object. */
  readDefinitionSourceAttachment(productHandle: ProductHandle | null): ResourceDefinitionSourceAttachment | null {
    return productHandle == null ? null : this.definitionSelections.find((selection) =>
      selection.definition.productHandle === productHandle,
    )?.sourceAttachment ?? null;
  }

  readSupersededDefinitionSourceAttachments(): readonly ResourceDefinitionSourceAttachment[] {
    return this.definitionSelections.flatMap((selection) => selection.supersededSourceAttachments);
  }

  readUnresolvedModules(): readonly EvaluationModuleResolutionOpen[] {
    return this.sources.flatMap((source) => source.unresolvedModules);
  }
}

interface EffectiveResourceDefinitionSelectionFrame {
  definition: FullResourceDefinition;
  readonly candidates: FullResourceDefinition[];
}

function effectiveResourceDefinitionSelections(
  definitions: readonly FullResourceDefinition[],
  sourceAttachments: ReadonlyMap<FullResourceDefinition, ResourceDefinitionSourceAttachment>,
): readonly EffectiveResourceDefinitionSelection[] {
  const selected: EffectiveResourceDefinitionSelectionFrame[] = [];
  const selectedIndexByTarget = new Map<string, number>();
  for (const definition of definitions) {
    const key = effectiveResourceDefinitionKey(definition);
    if (key == null) {
      selected.push({ definition, candidates: [definition] });
      continue;
    }
    const selectedIndex = selectedIndexByTarget.get(key);
    if (selectedIndex == null) {
      selectedIndexByTarget.set(key, selected.length);
      selected.push({ definition, candidates: [definition] });
      continue;
    }
    const selection = selected[selectedIndex]!;
    selection.candidates.push(definition);
    if (resourceDefinitionSupersedes(definition, selection.definition)) {
      selection.definition = definition;
    }
  }
  return selected.map((selection) => new EffectiveResourceDefinitionSelection(
    selection.definition,
    selection.candidates.filter((candidate) => candidate !== selection.definition),
    sourceAttachments.get(selection.definition) ?? null,
    selection.candidates
      .filter((candidate) => candidate !== selection.definition)
      .flatMap((candidate) => {
        const attachment = sourceAttachments.get(candidate);
        return attachment == null ? [] : [attachment];
      }),
  ));
}

function effectiveResourceDefinitionKey(definition: FullResourceDefinition): string | null {
  const registrationKind = registrationResourceKindFor(definition.type);
  if (registrationKind == null) {
    return null;
  }
  const targetKey = definition.target.identityHandle
    ?? (definition.target.moduleKey != null && definition.target.localName != null
      ? `${definition.target.moduleKey}\0${definition.target.localName}`
      : null);
  return targetKey == null ? null : `${registrationKind}\0${targetKey}`;
}

function resourceDefinitionSupersedes(
  candidate: FullResourceDefinition,
  current: FullResourceDefinition,
): boolean {
  const candidateKind = primaryContributionKind(candidate);
  const currentKind = primaryContributionKind(current);
  const candidateRank = resourceDefinitionContributionRank(candidateKind, candidate.type);
  const currentRank = resourceDefinitionContributionRank(currentKind, current.type);
  if (candidateRank !== currentRank) {
    return candidateRank > currentRank;
  }
  // Direct define calls execute in source order; class decorator initializers execute bottom-up,
  // making the topmost (first recognized) decorator the final metadata writer.
  return candidateKind === NamedResourceDefinitionContributionKind.DefinitionObject;
}

function primaryContributionKind(
  definition: FullResourceDefinition,
): NamedResourceDefinitionContributionKind | null {
  const contributionKind = definition.contributions[0]?.contributionKind;
  switch (contributionKind) {
    case NamedResourceDefinitionContributionKind.DefinitionObject:
    case NamedResourceDefinitionContributionKind.Annotation:
    case NamedResourceDefinitionContributionKind.TypeStaticProperty:
    case NamedResourceDefinitionContributionKind.Convention:
    case NamedResourceDefinitionContributionKind.LocalTemplate:
    case NamedResourceDefinitionContributionKind.Header:
      return contributionKind;
    default:
      return null;
  }
}

function resourceDefinitionContributionRank(
  kind: NamedResourceDefinitionContributionKind | null,
  type: ResourceDefinitionKind,
): number {
  switch (kind) {
    case NamedResourceDefinitionContributionKind.DefinitionObject:
      return 5;
    case NamedResourceDefinitionContributionKind.Annotation:
      return 3;
    case NamedResourceDefinitionContributionKind.TypeStaticProperty:
      return 2;
    case NamedResourceDefinitionContributionKind.Convention:
      // The transform prepends a non-element decorator. Its initializer therefore runs
      // after the authored decorators, and installed metadata wins over static $au.
      return type === ResourceDefinitionKind.CustomElement ? 1 : 4;
    case NamedResourceDefinitionContributionKind.LocalTemplate:
      return 0;
    case NamedResourceDefinitionContributionKind.Header:
    case null:
      return 0;
  }
}

/** Run resource recognition over boot-admitted TS/JS sources using graph-linked static evaluation. */
export class ResourceRecognitionProjectPass {
  recognizeAndEmit(
    store: KernelStore,
    project: ProjectBootFrame,
    evaluation: StaticProjectEvaluationResult,
    conventionToolingEvaluation: StaticProjectEvaluationAccess<ResourceConventionToolingEvaluationContext>,
    typeSystem: TypeSystemProject | null,
    publication: KernelPublicationContext,
    providerConventionTransforms: readonly NormalizedResourceConventionTransformAdmission[] = [],
    selectConventionRules?: ConventionRuleSelector,
    selectMetadata?: (remaps: readonly ViteRemap[]) => ReturnType<typeof resourceMetadataForSource>,
  ): ResourceRecognitionProjectResult {
    const started = performance.now();
    const phases: ResourceRecognitionProjectPhaseTiming[] = [];
    const recognition = new ResourceRecognitionPass(project.inputGeneration.host);
    const packageBuildBridges = new PackageResourceBuildBridgeMaterializer()
      .materializeAndEmit(store, project, evaluation, publication);
    const sourceFiles = measureResourceRecognitionProjectPhase(phases, 'source-file-selection', () =>
      resourceRecognitionSourceFiles(project, evaluation, packageBuildBridges)
    );
    const conventionTransforms = new ResourceConventionTransformAdmissionMaterializer()
      .materializeAndEmit(
        store,
        project,
        conventionToolingEvaluation,
        publication,
        providerConventionTransforms,
        selectConventionRules,
      );
    const packages = new HtmlPackageImports(store, project);
    const metadata = selectMetadata?.(conventionTransforms.remaps);
    const activity = new RecognitionActivity();
    const contexts = evaluatedResourceRecognitionContexts(
      project,
      evaluation.sources,
      typeSystem,
      sourceFiles,
      conventionTransforms,
      packages,
      metadata,
      activity,
    );
    const frameworkObservations: SemanticFrameworkObservation[] = [];
    const recognize = (source: StaticProjectEvaluationResult['sources'][number],
      contexts: ReadonlyMap<string, ResourceRecognitionContext>) => {
      const sourceStarted = performance.now();
      activity.driver = source.moduleKey;
      const result = this.recognizeSource(
        store,
        project,
        publication,
        recognition,
        source,
        contexts,
        packageBuildBridges,
      );
      phases.push({
        name: isEvaluatedProjectSource(source) ? 'evaluated-source' : 'open-source',
        milliseconds: performance.now() - sourceStarted,
      });
      phases.push(...result.profile.phases);
      activity.driver = undefined;
      const context = contexts.get(source.moduleKey);
      if (context != null) {
        const rows = [...context.frameworkObservations, ...conventionVersionObservations(context, result.convergence.definitions)];
        activity.recordObservations(source.moduleKey, rows);
        frameworkObservations.push(...rows);
      }
      return result;
    };
    const sources = evaluation.sources.map(source => recognize(source, contexts));
    frameworkObservations.push(...viteVersionObservations(project, publication, conventionTransforms, evaluation, sources));
    const templatePackages = new Map<string, ResolvedEvaluationModuleOrigin>();
    const additional = [...packages.sources.values()].filter(source => !contexts.has(source.moduleKey));
    if (additional.length) {
      const local = evaluatedResourceRecognitionContexts(project, additional, typeSystem, sourceFiles, conventionTransforms, undefined, metadata);
      for (const source of additional) {
        sources.push(recognize(source, local));
        templatePackages.set(evaluationModuleKey(project.rootDir, source.moduleKey), source.packageOrigin!);
      }
    }
    const active = !packages.sources.size && !activity.blocked && activity.reads.length > 0
      && !sources.some(source => source.convergence.callableBindings.readBindings().length)
      ? activity.detach(contexts, sourceFiles, packageBuildBridges) : undefined;
    return new ResourceRecognitionProjectResult(
      project,
      sources,
      {
        totalMilliseconds: performance.now() - started,
        phases,
      },
      frameworkObservations,
      templatePackages,
      conventionTransforms.rules,
      conventionTransforms.remaps,
      active != null || (!packages.sources.size && ![...contexts.values()].some(context => context.expressionReader.hasExecuted)),
      active,
    );
  }

  private recognizeSource(
    store: KernelStore,
    project: ProjectBootFrame,
    publication: KernelPublicationContext,
    recognition: ResourceRecognitionPass,
    source: StaticProjectEvaluationResult['sources'][number],
    contexts: ReadonlyMap<string, ResourceRecognitionContext>,
    packageBuildBridges: PackageResourceBuildBridgeIndex,
  ): ResourceRecognitionSourceResult {
    if (!isEvaluatedProjectSource(source)) {
      return this.openSourceResult(source);
    }
    const context = contexts.get(source.moduleKey);
    if (context == null) {
      return this.openSourceResult(source);
    }
    const result = recognition.recognizeAndEmit(
      store,
      context,
      publication,
      packageBuildBridges.observationsForContext(context),
    );
    const definitionSourceAttachments = materializeResourceDefinitionSourceAttachments(
      project,
      context,
      result.observations,
      result.emission.definitions,
      result.convergence.definitions,
      publication,
    );
    return new ResourceRecognitionSourceResult(
      source.admission,
      source.moduleKey,
      result.observations,
      result.emission,
      result.convergence,
      definitionSourceAttachments,
      source.unresolvedModules,
      result.profile,
    );
  }

  private openSourceResult(
    source: StaticProjectEvaluationResult['sources'][number],
  ): ResourceRecognitionSourceResult {
    return new ResourceRecognitionSourceResult(
      source.admission,
      source.moduleKey,
      [],
      emptyResourceEmission(),
      emptyDefinitionConvergence(),
      new Map(),
      source.unresolvedModules,
      emptyResourceRecognitionProfile(),
    );
  }
}

function evaluatedResourceRecognitionContexts(
  project: ProjectBootFrame,
  sources: StaticProjectEvaluationResult['sources'],
  typeSystem: TypeSystemProject | null,
  sourceFiles: readonly SourceFileAdmission[],
  conventionTransforms: ResourceConventionTransformAdmissionIndex,
  packages?: HtmlPackageImports,
  metadata?: ReturnType<typeof resourceMetadataForSource>,
  activity?: RecognitionActivity,
): ReadonlyMap<string, ResourceRecognitionContext> {
  const index = new ResourceRecognitionContextIndex();
  const contexts = new Map<string, ResourceRecognitionContext>();
  for (const source of sources) {
    if (!isEvaluatedProjectSource(source)) {
      continue;
    }
    const paired = (template: SourceFileAdmission) => {
      const evidence = conventionTransforms.evidenceHandlesForSource(source.admission, template);
      activity?.pair(source.moduleKey, template.addressHandle, evidence);
      return evidence;
    };
    const rules = conventionTransforms.rulesForSource(source.admission);
    const context = new ResourceRecognitionContext(
      source.sourceFile,
      source.moduleKey,
      source.admission.addressHandle,
      project.projectKey,
      source.evaluation,
      typeSystem?.forSourceFile(source.sourceFile.fileName) ?? null,
      project.rootDir,
      sourceFiles,
      conventionTransforms.evidenceHandlesForSource(source.admission),
      index,
      paired,
      conventionTransforms.exportedClassesOnly(source.admission),
      rules,
      packages && ((template, specifier, aliased) => paired(template).length
        ? packages.resolve(template, specifier, aliased)
        : null),
      metadata?.(source.sourceFile.fileName),
      project.inputGeneration.host,
    );
    index.add(context);
    activity?.observe(context, rules);
    contexts.set(source.moduleKey, context);
  }
  return contexts;
}

function resourceRecognitionSourceFiles(
  project: ProjectBootFrame,
  evaluation: StaticProjectEvaluationResult,
  packageBuildBridges: PackageResourceBuildBridgeIndex,
): readonly SourceFileAdmission[] {
  const sourceFiles = new Map(project.sourceFiles.map((source) => [source.addressHandle, source] as const));
  for (const source of evaluation.sources) {
    sourceFiles.set(source.admission.addressHandle, source.admission);
  }
  for (const admission of packageBuildBridges.templateAdmissions) {
    sourceFiles.set(admission.addressHandle, admission);
  }
  return [...sourceFiles.values()];
}

function emptyResourceEmission(): ResourceRecognitionKernelEmission {
  return new ResourceRecognitionKernelEmission([], [], {
    totalMilliseconds: 0,
    phases: [],
  });
}

function emptyDefinitionConvergence(): ResourceDefinitionConvergenceEmission {
  return new ResourceDefinitionConvergenceEmission(
    [],
    [],
    [],
    StaticCallableExecutionBindings.empty,
  );
}

function emptyResourceRecognitionProfile(): ResourceRecognitionProfile {
  return {
    totalMilliseconds: 0,
    phases: [],
  };
}

function measureResourceRecognitionProjectPhase<TValue>(
  phases: ResourceRecognitionProjectPhaseTiming[],
  name: ResourceRecognitionProjectPhaseName,
  read: () => TValue,
): TValue {
  const started = performance.now();
  const value = read();
  phases.push({
    name,
    milliseconds: performance.now() - started,
  });
  return value;
}

/** Detached configuration selected by the ordinary owner. Do not retain
 * contexts, transform closures, evaluator objects or a project generation. */
interface RecognitionRecipe {
  readonly evidence: readonly EvidenceHandle[];
  readonly exported: boolean;
  readonly rules: readonly SemanticFrameworkRule[];
  readonly metadata: ResourceRecognitionContext['metadata'];
  readonly observations: readonly SemanticFrameworkObservation[];
  readonly pairs?: ReadonlyMap<AddressHandle, readonly EvidenceHandle[]>;
}

interface ActiveRead {
  readonly driver: string;
  readonly reader: string;
  readonly expression: ts.Expression;
  readonly calls: readonly ts.Node[];
}

interface ActiveConsumers {
  readonly reads: readonly ActiveRead[];
  readonly recipes: ReadonlyMap<string, RecognitionRecipe>;
  readonly files: readonly SourceFileAdmission[];
  readonly bridges: PackageResourceBuildBridgeIndex;
}

/** Record activity at the actual consumer. A base class reader, for
 * example, may have run while recognizing its subclass. */
class RecognitionActivity {
  blocked = false;
  driver?: string;
  readonly reads: ActiveRead[] = [];
  private readonly paired = new Map<string, Map<AddressHandle, readonly EvidenceHandle[]>>();
  private readonly rules = new Map<string, readonly SemanticFrameworkRule[]>();
  private readonly rows = new Map<string, readonly SemanticFrameworkObservation[]>();

  recordObservations(key: string, rows: readonly SemanticFrameworkObservation[]) {
    if (rows.length) this.rows.set(key, rows);
  }

  pair(key: string, address: AddressHandle, evidence: readonly EvidenceHandle[]) {
    let inputs = this.paired.get(key);
    if (!inputs) {
      inputs = new Map<AddressHandle, readonly EvidenceHandle[]>();
      this.paired.set(key, inputs);
    }
    inputs.set(address, evidence);
  }

  observe(context: ResourceRecognitionContext, rules: readonly SemanticFrameworkRule[]) {
    this.rules.set(context.moduleKey, rules);
    context.expressionReader.observeExecution((reader, expression, property, result) => {
      if (!this.driver || context.expressionReader !== reader || property != null
        || result.mutationCount || result.invalidatedWrite
        || result.abruptCompletion || result.executionTopology.events.length !== result.invocations.length) {
        this.blocked = true;
        return;
      }
      this.reads.push({
        driver: this.driver, reader: context.moduleKey, expression,
        calls: result.invocations.map(call => call.node),
      });
    });
  }

  detach(
    contexts: ReadonlyMap<string, ResourceRecognitionContext>,
    files: readonly SourceFileAdmission[],
    bridges: PackageResourceBuildBridgeIndex,
  ): ActiveConsumers {
    const recipes = new Map<string, RecognitionRecipe>();
    for (const [key, context] of contexts) {
      recipes.set(key, {
        evidence: context.conventionTransformEvidenceHandles,
        exported: context.exportedClassesOnly,
        rules: this.rules.get(key)!,
        metadata: context.metadata,
        observations: this.rows.get(key) ?? [],
        pairs: this.paired.get(key),
      });
    }
    return { reads: this.reads, recipes, files, bridges };
  }
}

/** A selective recognition attempt in the current app fork, before any
 * kernel reissue. The caller must discard that fork on ANY subsequent
 * refusal. Execute the real reads, not a reconstruction of opaque values. */
export function verifyActiveConsumers(
  before: ActiveConsumers,
  project: ProjectBootFrame,
  sources: readonly ResourceRecognitionSourceResult[],
  current: {
    readonly evaluation: StaticProjectEvaluationResult;
    readonly typeSystem: TypeSystemProject;
    readonly store: KernelStore;
    readonly publication: KernelPublicationContext;
  },
): boolean {
  const active = new RecognitionActivity();
  const index = new ResourceRecognitionContextIndex();
  const reject = () => { active.blocked = true; return null; };
  for (const source of current.evaluation.readEvaluatedSources()) {
    const key = source.moduleKey;
    const recipe = before.recipes.get(key);
    if (!recipe) return false;
    const context = new ResourceRecognitionContext(
      source.sourceFile, key, source.admission.addressHandle, project.projectKey, source.evaluation,
      current.typeSystem.forSourceFile(source.sourceFile.fileName), project.rootDir, before.files, recipe.evidence,
      index, template => {
        const evidence = recipe.pairs?.get(template.addressHandle);
        if (!evidence) active.blocked = true;
        return evidence ?? [];
      }, recipe.exported,
      recipe.rules, reject, recipe.metadata, project.inputGeneration.host,
    );
    active.observe(context, recipe.rules);
    index.add(context);
  }
  const drivers = new Set(before.reads.map(read => read.driver));
  const recognize = new ResourceRecognitionPass(project.inputGeneration.host);
  const convergence = new ResourceDefinitionConverger(current.store,
    new AuthoredSourceTextCache('', project.inputGeneration.host), current.publication);
  for (const source of sources) {
    if (!drivers.has(source.moduleKey)) continue;
    const context = index.readModuleContext(source.moduleKey);
    if (!context || context.sourceFileAddressHandle !== source.admission.addressHandle) return false;
    active.driver = source.moduleKey;
    const observations = recognize.recognize(context, before.bridges.observationsForContext(context));
    if (active.blocked || observations.length !== source.observations.length
      || !observations.every((item, i) => sameCarrier(item, source.observations[i]!))) return false;
    if (!convergence.verifyActiveDefinitions(context, observations, source.emission, source.convergence)) return false;
    const recipe = before.recipes.get(source.moduleKey)!;
    active.driver = undefined;
    const rows = [...context.frameworkObservations, ...conventionVersionObservations(context, source.convergence.definitions)];
    if (active.blocked || !isDeepStrictEqual(rows, recipe.observations)) return false;
  }
  return !active.blocked && before.reads.length === active.reads.length
    && before.reads.every(({ driver, reader, expression, calls }, i) => {
      const row = active.reads[i]!;
      return driver === row.driver && reader === row.reader && expression === row.expression
        && calls.length === row.calls.length && calls.every((node, at) => node === row.calls[at]);
    });
}

/** Require actual syntax identity, not merely a matching source range
 * or a structural comparison walking a different checker's AST. */
function sameCarrier(next: ResourceRecognitionObservation, prior: ResourceRecognitionObservation): boolean {
  const left = next.definition;
  const right = prior.definition;
  if (next.sourceNode !== prior.sourceNode || next.definitionNode !== prior.definitionNode
    || next.openSeams.some((row, i) => row.node !== prior.openSeams[i]?.node)
    || next.nameInputNodes.some((node, i) => node !== prior.nameInputNodes[i])
    || left?.type !== right?.type
    || left?.target?.node !== right?.target?.node
    || left?.target?.declarationNode !== right?.target?.declarationNode) return false;
  if (left && right) {
    if ('aliases' in left && 'aliases' in right) {
      if (left.nameSourceNode !== right.nameSourceNode
        || left.aliases.some((row, i) => row.node !== right.aliases[i]?.node)) return false;
    } else if ('patterns' in left && 'patterns' in right) {
      if (left.patterns.some((row, i) => row.node !== right.patterns[i]?.node)) return false;
    } else return false;
  }
  return isDeepStrictEqual(next, prior);
}
