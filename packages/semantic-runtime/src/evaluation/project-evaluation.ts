import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { observeSemanticRuntimePhase } from '../telemetry/phase.js';
import ts from 'typescript';
import { EvaluationValueKind } from './values.js';
import type {
  ProjectBootFrame,
  SourceFileAdmission,
} from '../boot/frames.js';
import { admitSourceFile } from '../boot/boot-workspace.js';
import {
  SourceFileRole,
  SourceLanguage,
} from '../kernel/address.js';
import type { KernelPublicationContext } from '../kernel/publication.js';
import {
  computationCommitCurrentnessError,
  computationReadCurrentnessError,
  ComputationCommitState,
  ComputationReadValidationScope,
  type ComputationGenerationAuthority,
  type ComputationLifecycleRegistry,
  type ComputationLocus,
  type ComputationRead,
  type ComputationReadValidation,
} from '../kernel/computation-lifecycle.js';
import type { ProductHandle } from '../kernel/handles.js';
import type {
  SemanticRuntimeProjectInputRead,
  SemanticRuntimeProjectInputReadScope,
} from '../kernel/project-input.js';
import {
  externalizeSourceFileRole,
  inferSourceFileRole,
} from '../kernel/source-classification.js';
import type {
  KernelStore,
  KernelStoreDisposalContext,
  KernelStoreSidecarIndex,
} from '../kernel/store.js';
import type { StaticEvaluationRuntimeHost } from './evaluator.js';
import type { StaticModuleEvaluationResult } from './module-evaluation-result.js';
import { EvaluationKernelEmitter } from './kernel-emitter.js';
import type {
  EvaluationOpenSeamSource,
} from './kernel-emitter.js';
import {
  buildEvaluationModuleGraphForEntries,
  FileSystemEvaluationModuleSourceHost,
  EvaluationModuleGraphBuildResult,
  type EvaluationModuleSourceHostProfile,
  type EvaluationModuleResolutionPolicy,
  type EvaluationModuleResolutionOpen,
} from './module-host.js';
import {
  evaluationModuleKey,
  type ResolvedEvaluationModuleOrigin,
  ResolvedEvaluationModuleSourceScope,
} from './package-origin.js';
import { HtmlExecutionReads, StaticModuleGraphEvaluator, type StaticModuleGraphEvaluationResult } from './module-evaluator.js';
import type { StaticModuleExternalValueResolver } from './module-evaluator.js';
import {
  EvaluationImportKind,
  type EvaluationImportEntry,
  normalizeModuleKey,
  type EvaluationModuleGraph,
  type EvaluationModuleRecord,
} from './module-graph.js';
import type { EvaluationOpenSeam } from './seams.js';
import type { StaticInvocationOccurrence } from './invocation.js';
import {
  DefaultStaticEvaluationPolicy,
  type StaticEvaluationPolicy,
} from './policy.js';
import {
  readStaticEvaluationAmbientGlobalDeclarations,
  type StaticEvaluationAmbientGlobalDeclarations,
  withStaticEvaluationAmbientGlobals,
} from './ambient-globals.js';
import { StaticEvaluationSessionFork } from './evaluation-session.js';
import { StaticDataSnapshotPool } from './data-snapshot.js';
import { DefaultStaticEvaluationRuntimeHost } from './runtime-host.js';
import type { EvaluationUnknownValue } from './values.js';

export type EvaluatedProjectSource = StaticProjectEvaluationSourceResult & {
  readonly sourceFile: ts.SourceFile;
  readonly evaluation: StaticModuleEvaluationResult;
};

export type StaticProjectEvaluationPhaseName =
  | 'admission-index'
  | 'ambient-globals'
  | 'module-graph'
  | 'module-evaluation'
  | 'result-publication';

export interface StaticProjectEvaluationPhaseTiming {
  readonly name: StaticProjectEvaluationPhaseName;
  readonly milliseconds: number;
  readonly itemCount?: number;
}

export interface StaticProjectEvaluationPerformanceProfile {
  readonly totalMilliseconds: number;
  readonly phases: readonly StaticProjectEvaluationPhaseTiming[];
  readonly sourceHost: EvaluationModuleSourceHostProfile;
  readonly sourceFiles: StaticProjectEvaluationSourceFileStats;
}

export interface StaticProjectEvaluationSourceFileStats {
  readonly total: number;
  readonly evaluated: number;
  readonly open: number;
  readonly projectSources: number;
  readonly nodeModuleSources: number;
  readonly externalSources: number;
  readonly typeScriptJavaScriptSources: number;
  readonly assetSources: number;
  readonly sourceTextCharacters: number;
  readonly projectSourceTextCharacters: number;
  readonly nodeModuleSourceTextCharacters: number;
  readonly externalSourceTextCharacters: number;
}

export const enum StaticProjectEvaluationSourceOriginKind {
  /** The module was evaluated because boot admitted it as an app-world TS/JS source root. */
  StaticEvaluationRoot = 'static-evaluation-root',
  /** The module was reached through a runtime import/export edge from another evaluation root. */
  ModuleGraphDependency = 'module-graph-dependency',
}

/** Compact query-time provenance for why one source participated in static project evaluation. */
export class StaticProjectEvaluationSourceOrigin {
  constructor(
    /** Evaluation origin category for this source contribution. */
    readonly kind: StaticProjectEvaluationSourceOriginKind,
    /** Module key of the root that caused this contribution. */
    readonly entryModuleKey: string,
    /** Project-relative path for the entry source when known. */
    readonly entrySourcePath: string | null,
  ) {}
}

/** Static-evaluation result for one boot-admitted source file. */
export class StaticProjectEvaluationSourceResult {
  constructor(
    /** Source admission that anchored evaluation. */
    readonly admission: SourceFileAdmission,
    /** Module key used by the static evaluator. */
    readonly moduleKey: string,
    /** Parsed source file when module graph construction reached the admission. */
    readonly sourceFile: ts.SourceFile | null,
    /** Static evaluator result for the admitted module when evaluation closed enough for materializers. */
    readonly evaluation: StaticModuleEvaluationResult | null,
    /** Module edges left unresolved while preparing evaluation for this source. */
    readonly unresolvedModules: readonly EvaluationModuleResolutionOpen[],
    /** Compact reasons this source entered static project evaluation. */
    readonly origins: readonly StaticProjectEvaluationSourceOrigin[] = [],
    /** Resolver-owned package identity; independent from authored project ownership and editability. */
    readonly packageOrigin: ResolvedEvaluationModuleOrigin | null = null,
    /** Resolved runtime bindings, not the checker's declaration targets or another host's guesses. */
    readonly linkedImports: readonly {
      readonly localName: string;
      readonly moduleSpecifier: string;
      readonly targetModuleKey: string;
    }[] = [],
  ) {}
}

/** Static-evaluation result for one booted project frame. */
export class StaticProjectEvaluationResult {
  private projectFrame: ProjectBootFrame;
  private readonly packageOriginsByModuleKey = new Map<string, ResolvedEvaluationModuleOrigin>();
  /** Definitely reached invocations in one project-wide modeled execution order. */
  readonly executionOrderInvocations: readonly StaticInvocationOccurrence[];

  constructor(
    /** Project frame whose TS/JS source files were evaluated. */
    project: ProjectBootFrame,
    /** Per-source static-evaluation results. */
    readonly sources: readonly StaticProjectEvaluationSourceResult[],
    /** Module keys in the order their modeled execution completed, dependencies before their importing entry. */
    readonly evaluationOrderModuleKeys: readonly string[],
    /** Timing profile for graph construction, evaluator execution, and result publication. */
    readonly profile: StaticProjectEvaluationPerformanceProfile,
    /** Project-level import/export/cycle values whose module linkage remained open. */
    readonly graphOpenValues: readonly EvaluationUnknownValue[] = [],
    /** Exact project-input reads made while constructing this evaluator graph. */
    private readonly inputReadScope: SemanticRuntimeProjectInputReadScope | null = null,
    /** Typed upstream products consumed while constructing this evaluator graph. */
    private readonly upstreamReads: readonly ComputationRead[] = [],
    /** Explicit execution overlay order; omitted for ordinary dependency-before-entry module evaluation. */
    executionOrderInvocations: readonly StaticInvocationOccurrence[] | null = null,
    /** Generation-owned immutable states; each analysis fork still owns its writable views. */
    private readonly dataSnapshots: StaticDataSnapshotPool = new StaticDataSnapshotPool(),
  ) {
    this.projectFrame = project;
    this.executionOrderInvocations = executionOrderInvocations
      ?? deriveProjectExecutionOrderInvocations(sources, evaluationOrderModuleKeys);
    for (const source of sources) {
      if (source.packageOrigin == null) {
        continue;
      }
      this.packageOriginsByModuleKey.set(
        evaluationModuleKey(project.rootDir, source.moduleKey),
        source.packageOrigin,
      );
      if (source.sourceFile != null) {
        this.packageOriginsByModuleKey.set(
          evaluationModuleKey(project.rootDir, source.sourceFile.fileName),
          source.packageOrigin,
        );
      }
    }
  }

  get project(): ProjectBootFrame {
    return this.projectFrame;
  }

  readEvaluatedSources(): readonly EvaluatedProjectSource[] {
    return this.sources.filter(isEvaluatedProjectSource);
  }

  readUnresolvedModules(): readonly EvaluationModuleResolutionOpen[] {
    return this.sources.flatMap((source) => source.unresolvedModules);
  }

  /** Module-linkage pressure retained by the graph evaluator, including cycles and dynamic/open imports. */
  readGraphOpenValues(): readonly EvaluationUnknownValue[] {
    return this.graphOpenValues;
  }

  /** Read exact package provenance for an evaluated module without changing authored source ownership. */
  packageOriginForModuleKey(moduleKey: string): ResolvedEvaluationModuleOrigin | null {
    return this.packageOriginsByModuleKey.get(evaluationModuleKey(this.projectFrame.rootDir, moduleKey)) ?? null;
  }

  readRegisteredInputs(): readonly ComputationRead[] {
    return [
      ...this.upstreamReads,
      ...(this.inputReadScope?.readRegisteredInputs() ?? []),
    ];
  }

  /** Replace session-local source execution evidence while preserving the exact baseline input authority. */
  withExecutionOverlay(
    sources: readonly StaticProjectEvaluationSourceResult[],
    executionOrderInvocations: readonly StaticInvocationOccurrence[],
  ): StaticProjectEvaluationResult {
    return new StaticProjectEvaluationResult(
      this.project,
      sources,
      this.evaluationOrderModuleKeys,
      this.profile,
      this.graphOpenValues,
      this.inputReadScope,
      this.upstreamReads,
      executionOrderInvocations,
      this.dataSnapshots,
    );
  }

  /** Rebind unchanged evaluator inputs to the current project generation without rebuilding evaluator values. */
  tryRebaseCurrentInputGeneration(
    project: ProjectBootFrame,
    validationScope: ComputationReadValidationScope,
  ): boolean {
    if (
      project.projectKey !== this.projectFrame.projectKey
      || project.observedRevision !== this.projectFrame.observedRevision
      || this.inputReadScope?.tryRebaseCurrentInScope(project.inputGeneration, validationScope) === false
    ) {
      return false;
    }
    this.projectFrame = project;
    return true;
  }

  /** Fork mutable evaluator values and environments for one speculative follow-up analysis session. */
  forkSession(): StaticProjectEvaluationResult {
    return observeSemanticRuntimePhase('evaluation-session-fork', () => this.forkSessionGraph());
  }

  private forkSessionGraph(): StaticProjectEvaluationResult {
    const runtimeHost = this.readEvaluatedSources()[0]?.evaluation.runtimeHost
      ?? DefaultStaticEvaluationRuntimeHost;
    const session = new StaticEvaluationSessionFork(runtimeHost, 'complete', this.dataSnapshots);
    const forkedSources = this.sources.map((source) => isEvaluatedProjectSource(source)
      ? new StaticProjectEvaluationSourceResult(
          source.admission,
          source.moduleKey,
          source.sourceFile,
          session.forkModuleEvaluation(source.evaluation),
          source.unresolvedModules,
          source.origins,
          source.packageOrigin,
          source.linkedImports,
        )
      : source);
    const forkedInvocationsBySourceIdentity = new Map<StaticInvocationOccurrence, StaticInvocationOccurrence>();
    for (let sourceIndex = 0; sourceIndex < this.sources.length; sourceIndex++) {
      const source = this.sources[sourceIndex];
      const forkedSource = forkedSources[sourceIndex];
      if (!isEvaluatedProjectSource(source!) || !isEvaluatedProjectSource(forkedSource!)) {
        continue;
      }
      for (let invocationIndex = 0; invocationIndex < source.evaluation.invocations.length; invocationIndex++) {
        const invocation = source.evaluation.invocations[invocationIndex];
        const forkedInvocation = forkedSource.evaluation.invocations[invocationIndex];
        if (invocation != null && forkedInvocation != null) {
          forkedInvocationsBySourceIdentity.set(invocation, forkedInvocation);
        }
      }
    }
    return new StaticProjectEvaluationResult(
      this.project,
      forkedSources,
      this.evaluationOrderModuleKeys,
      this.profile,
      this.graphOpenValues.map((value) => session.forkValue(value)),
      this.inputReadScope,
      this.upstreamReads,
      this.executionOrderInvocations.map((invocation) => {
        const forked = forkedInvocationsBySourceIdentity.get(invocation);
        if (forked == null) {
          throw new Error('Static project evaluation fork lost a globally ordered invocation occurrence.');
        }
        return forked;
      }),
      this.dataSnapshots,
    );
  }
}

function deriveProjectExecutionOrderInvocations(
  sources: readonly StaticProjectEvaluationSourceResult[],
  evaluationOrderModuleKeys: readonly string[],
): readonly StaticInvocationOccurrence[] {
  const evaluatedSourcesByModule = new Map(sources.filter(isEvaluatedProjectSource).map((source) => [
    normalizeModuleKey(source.moduleKey),
    source,
  ]));
  const indexedSources = new Set<EvaluatedProjectSource>();
  const invocations: StaticInvocationOccurrence[] = [];
  for (const moduleKey of evaluationOrderModuleKeys) {
    const source = evaluatedSourcesByModule.get(normalizeModuleKey(moduleKey));
    if (source == null || indexedSources.has(source)) {
      continue;
    }
    indexedSources.add(source);
    invocations.push(...source.evaluation.invocations);
  }
  return invocations;
}

export class StaticProjectEvaluationOptions {
  constructor(
    /** Product-specific ownership hooks for source effects that are intentionally modeled by later passes. */
    readonly policy: StaticEvaluationPolicy = DefaultStaticEvaluationPolicy,
    /** Product-specific call intrinsics layered on top of generic ECMAScript evaluation. */
    readonly runtimeHost: StaticEvaluationRuntimeHost = DefaultStaticEvaluationRuntimeHost,
    /** Product-specific values for declaration/external imports that remain outside the local graph. */
    readonly externalValueResolver: StaticModuleExternalValueResolver | null = null,
    /** Module-source resolution completeness/performance policy for project-level graph construction. */
    readonly moduleResolutionPolicy?: EvaluationModuleResolutionPolicy,
    /** Boot source roles admitted as graph roots for this evaluation pass. */
    readonly admittedSourceRoles: readonly SourceFileRole[] = [SourceFileRole.AppSource],
  ) {}
}

/** Options plus profile-owned interpretation state prepared for one evaluation run. */
export class StaticProjectEvaluationComputationPreparation<TContext> {
  constructor(
    readonly options: StaticProjectEvaluationOptions,
    readonly context: TContext,
  ) {}
}

/** Stable semantic profile for one family of project-evaluation computations. */
export class StaticProjectEvaluationComputationProfile<TContext> implements ComputationRead {
  readonly domain = 'static-project-evaluation-profile';
  readonly readKey: string;
  readonly observedRevision: string;

  constructor(
    readonly key: string,
    readonly revision: string,
    readonly summary: string,
    private readonly prepareRun: () => StaticProjectEvaluationComputationPreparation<TContext>,
    readonly trackHtmlTransport = false,
  ) {
    this.readKey = `static-project-evaluation-profile:${key}`;
    this.observedRevision = revision;
  }

  prepare(): StaticProjectEvaluationComputationPreparation<TContext> {
    return this.prepareRun();
  }

  validate(): ComputationReadValidation {
    return {
      isCurrent: true,
      currentRevision: this.observedRevision,
      changedFacets: [],
    };
  }

  tryRebaseCurrent(): ComputationRead | null {
    return this.validate().isCurrent
      ? new StaticProjectEvaluationComputationProfile(
          this.key,
          this.revision,
          this.summary,
          this.prepareRun,
          this.trackHtmlTransport,
        )
      : null;
  }
}

export const enum StaticProjectEvaluationAcquisitionKind {
  /** A new project/profile generation was evaluated and committed. */
  Computed = 'computed',
  /** The current project/profile generation was reused without evaluator execution. */
  Reused = 'reused',
}

/** One acquisition of a reusable project-evaluation generation. */
export class StaticProjectEvaluationAccess<TContext> {
  constructor(
    readonly generation: StaticProjectEvaluationGeneration<TContext>,
    readonly kind: StaticProjectEvaluationAcquisitionKind,
    readonly milliseconds: number,
    private readonly validationScope: ComputationReadValidationScope,
  ) {}

  readProfile(): StaticProjectEvaluationAcquisitionProfile {
    return new StaticProjectEvaluationAcquisitionProfile(
      this.generation.profileKey,
      this.kind,
      this.milliseconds,
      this.generation.readConstructionProfile(this.validationScope).totalMilliseconds,
    );
  }

  readBaseline(): StaticProjectEvaluationResult {
    return this.generation.readBaseline(this.validationScope);
  }

  forkSession(): StaticProjectEvaluationResult {
    return this.generation.forkSession(this.validationScope);
  }

  readBaselineContext(): TContext {
    return this.generation.readBaselineContext(this.validationScope);
  }
}

export interface StaticProjectEvaluationCurrentProbe<TContext> {
  readonly access: StaticProjectEvaluationAccess<TContext> | null;
  /** Opaque, single-use authority to replace only the incumbent observed by this failed probe. */
  readonly replacementProof: object | null;
}

/** Per-consumer timing and reuse facts for one acquired evaluator generation. */
export class StaticProjectEvaluationAcquisitionProfile {
  constructor(
    readonly profileKey: string,
    readonly kind: StaticProjectEvaluationAcquisitionKind,
    readonly milliseconds: number,
    readonly constructionMilliseconds: number,
  ) {}
}

/** Stable replacement locus for ambient declarations shared by every evaluator profile of one project. */
class StaticEvaluationAmbientGlobalLocus implements ComputationLocus {
  readonly kind = 'static-evaluation-ambient-globals';
  readonly reconciliationKey: string;
  readonly summary: string;

  constructor(readonly projectKey: string) {
    this.reconciliationKey = projectKey;
    this.summary = `Static-evaluation ambient globals for ${projectKey}.`;
  }
}

class StaticEvaluationAmbientGlobalAuthority {
  private generation: StaticEvaluationAmbientGlobalGeneration | null = null;

  constructor(readonly projectKey: string) {}

  current(
    project: ProjectBootFrame,
    validationScope: ComputationReadValidationScope,
  ): StaticEvaluationAmbientGlobalGeneration | null {
    const generation = this.committedGeneration();
    return generation?.tryRebaseFor(project, validationScope) === true ? generation : null;
  }

  /** Private committed incumbent, retained while exact inputs are stale so replacement remains atomic. */
  committedGeneration(): StaticEvaluationAmbientGlobalGeneration | null {
    if (this.generation != null && !this.isAdmitted(this.generation)) {
      this.generation = null;
    }
    return this.generation;
  }

  accept(
    authority: ComputationGenerationAuthority,
    project: ProjectBootFrame,
    declarations: StaticEvaluationAmbientGlobalDeclarations,
    inputReadScope: SemanticRuntimeProjectInputReadScope,
  ): StaticEvaluationAmbientGlobalGeneration {
    const generation = new StaticEvaluationAmbientGlobalGeneration(
      this,
      authority,
      project,
      declarations,
      inputReadScope,
    );
    this.generation = generation;
    return generation;
  }

  isAdmitted(generation: StaticEvaluationAmbientGlobalGeneration): boolean {
    return this.generation === generation
      && generation.computationAuthority.isCurrent();
  }

  currentRevision(): string {
    return this.committedGeneration()?.observedRevision ?? 'absent';
  }
}

/** Current project/compiler ambient declaration set and the exact source reads that produced it. */
class StaticEvaluationAmbientGlobalGeneration implements ComputationRead {
  readonly domain = 'static-evaluation-ambient-globals';
  readonly readKey: string;
  readonly observedRevision: string;

  constructor(
    private readonly owner: StaticEvaluationAmbientGlobalAuthority,
    readonly computationAuthority: ComputationGenerationAuthority,
    private projectFrame: ProjectBootFrame,
    private readonly declarations: StaticEvaluationAmbientGlobalDeclarations,
    private readonly inputReadScope: SemanticRuntimeProjectInputReadScope,
  ) {
    this.readKey = `static-evaluation-ambient-globals:${projectFrame.projectKey}`;
    this.observedRevision = `${projectFrame.observedRevision}:${computationAuthority.key}`;
  }

  get project(): ProjectBootFrame {
    return this.projectFrame;
  }

  readDeclarations(scope?: ComputationReadValidationScope): StaticEvaluationAmbientGlobalDeclarations {
    const validation = (scope ?? new ComputationReadValidationScope()).validate(this);
    if (!validation.isCurrent) {
      throw computationReadCurrentnessError(
        this,
        validation,
        `Ambient-global generation ${this.readKey}@${this.observedRevision} is no longer current.`,
      );
    }
    return this.declarations;
  }

  validate(scope?: ComputationReadValidationScope): ComputationReadValidation {
    if (scope == null) {
      return new ComputationReadValidationScope().validate(this);
    }
    const frame = this.project;
    const admitted = this.owner.isAdmitted(this) && frame.inputGeneration.isCurrent();
    const invalidInputs = admitted
      ? scope.validateAll([
          ...this.project.readRegisteredInputs(),
          ...this.inputReadScope.readRegisteredInputs(),
        ]).filter((validation) => !validation.isCurrent)
      : [];
    // Host pulls can retire or rebase this generation synchronously.
    const generationAdmitted = admitted && this.project === frame
      && frame.inputGeneration.isCurrent() && this.owner.isAdmitted(this);
    const isCurrent = generationAdmitted && invalidInputs.length === 0;
    return {
      isCurrent,
      currentRevision: isCurrent
        ? this.observedRevision
        : generationAdmitted
          ? `${this.observedRevision}:inputs-changed`
          : this.owner.currentRevision(),
      changedFacets: isCurrent
        ? []
        : !generationAdmitted
          ? ['generation']
          : [...new Set(invalidInputs.flatMap((validation) => validation.changedFacets))],
    };
  }

  tryRebaseCurrent(): ComputationRead | null {
    return this.validate().isCurrent ? this : null;
  }

  readComputationDependencies() {
    return [this.computationAuthority];
  }

  tryRebaseFor(
    project: ProjectBootFrame,
    validationScope: ComputationReadValidationScope,
  ): boolean {
    if (
      project.projectKey !== this.projectFrame.projectKey
      || project.observedRevision !== this.projectFrame.observedRevision
      || !this.owner.isAdmitted(this)
      || !project.readRegisteredInputs().every((read) => validationScope.validate(read).isCurrent)
      || !this.inputReadScope.tryRebaseCurrentInScope(project.inputGeneration, validationScope)
    ) {
      return false;
    }
    this.projectFrame = project;
    return validationScope.validate(this).isCurrent;
  }

  isCurrent(scope?: ComputationReadValidationScope): boolean {
    return (scope ?? new ComputationReadValidationScope()).validate(this).isCurrent;
  }
}

class StaticEvaluationAmbientGlobalAccess {
  constructor(
    readonly generation: StaticEvaluationAmbientGlobalGeneration,
    readonly kind: StaticProjectEvaluationAcquisitionKind,
    readonly milliseconds: number,
    private readonly validationScope: ComputationReadValidationScope,
  ) {}

  readDeclarations(): StaticEvaluationAmbientGlobalDeclarations {
    return this.generation.readDeclarations(this.validationScope);
  }
}

/** Stable replacement locus for one project and evaluation-profile family. */
export class StaticProjectEvaluationLocus implements ComputationLocus {
  readonly kind = 'static-project-evaluation';
  readonly reconciliationKey: string;
  readonly summary: string;

  constructor(
    readonly projectKey: string,
    readonly profileKey: string,
  ) {
    this.reconciliationKey = `${projectKey}\0${profileKey}`;
    this.summary = `Static project evaluation for ${projectKey} using profile ${profileKey}.`;
  }
}

class StaticProjectEvaluationAuthority {
  private generation: StaticProjectEvaluationGeneration<unknown> | null = null;

  constructor(
    readonly projectKey: string,
    readonly profileKey: string,
  ) {}

  current<TContext>(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    validationScope: ComputationReadValidationScope,
  ): StaticProjectEvaluationGeneration<TContext> | null {
    const generation = this.committedGeneration();
    return generation?.tryRebaseFor(project, profile, validationScope) === true
      ? generation as StaticProjectEvaluationGeneration<TContext>
      : null;
  }

  /** Private committed incumbent, retained while exact inputs are stale so replacement remains atomic. */
  committedGeneration(): StaticProjectEvaluationGeneration<unknown> | null {
    if (this.generation != null && !this.isAdmitted(this.generation)) {
      this.generation = null;
    }
    return this.generation;
  }

  accept<TContext>(
    authority: ComputationGenerationAuthority,
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    result: StaticProjectEvaluationResult,
    context: TContext,
  ): StaticProjectEvaluationGeneration<TContext> {
    const generation = new StaticProjectEvaluationGeneration(
      this,
      authority,
      project,
      profile,
      result,
      context,
    );
    this.generation = generation;
    return generation;
  }

  isAdmitted(generation: StaticProjectEvaluationGeneration<unknown>): boolean {
    return this.generation === generation
      && generation.computationAuthority.isCurrent();
  }

  currentRevision(): string {
    return this.committedGeneration()?.observedRevision ?? 'absent';
  }
}

/** Current reusable evaluator graph plus the exact computation read consumed by dependents. */
export class StaticProjectEvaluationGeneration<TContext> implements ComputationRead {
  readonly domain = 'static-project-evaluation-generation';
  readonly readKey: string;
  readonly observedRevision: string;
  readonly profileKey: string;
  readonly profileRevision: string;

  constructor(
    private readonly owner: StaticProjectEvaluationAuthority,
    readonly computationAuthority: ComputationGenerationAuthority,
    private projectFrame: ProjectBootFrame,
    private readonly profile: StaticProjectEvaluationComputationProfile<TContext>,
    private readonly baseline: StaticProjectEvaluationResult,
    private readonly context: TContext,
  ) {
    this.profileKey = profile.key;
    this.profileRevision = profile.revision;
    this.readKey = `static-project-evaluation-generation:${projectFrame.projectKey}:${profile.key}`;
    this.observedRevision = `${projectFrame.observedRevision}:${profile.revision}:${computationAuthority.key}`;
  }

  get project(): ProjectBootFrame {
    return this.projectFrame;
  }

  isCurrent(scope?: ComputationReadValidationScope): boolean {
    return (scope ?? new ComputationReadValidationScope()).validate(this).isCurrent;
  }

  readComputationDependencies() {
    return [this.computationAuthority];
  }

  requireCurrent(scope?: ComputationReadValidationScope): void {
    const validation = (scope ?? new ComputationReadValidationScope()).validate(this);
    if (!validation.isCurrent) {
      throw computationReadCurrentnessError(
        this,
        validation,
        `Static project evaluation ${this.readKey}@${this.observedRevision} is no longer current.`,
      );
    }
  }

  /** Whether this semantic evaluator belongs to an equivalent boot topology and compiler-options frame. */
  belongsToProject(project: ProjectBootFrame): boolean {
    return this.project.projectKey === project.projectKey
      && this.project.observedRevision === project.observedRevision;
  }

  /**
   * Read the admitted evaluator graph without cloning it.
   *
   * This is only for consumers that inspect evaluator facts without executing evaluator functions or mutating values.
   * Candidate analyses must use {@link forkSession}.
   */
  readBaseline(scope?: ComputationReadValidationScope): StaticProjectEvaluationResult {
    this.requireCurrent(scope);
    return this.baseline;
  }

  /** Adjacent module-transport evidence only. Keep the current generation guard
   * and use a fresh evaluation for every callable, lexical or module-host read. */
  readHtmlRenewal(previous: StaticProjectEvaluationGeneration<unknown>): readonly HtmlRenewal[] | null {
    const changes = renewedHtml.get(this)?.get(previous);
    if (!changes || !this.owner.isAdmitted(this) || !this.project.inputGeneration.isCurrent()) return null;
    const before = executionReads.get(previous)?.usage;
    const after = executionReads.get(this)?.usage;
    return changes.every(c => before?.unobserved.has(c.before) && after?.unobserved.has(c.after)) ? changes : null;
  }

  /** Fork one candidate-owned evaluator graph from the admitted reusable baseline. */
  forkSession(scope?: ComputationReadValidationScope): StaticProjectEvaluationResult {
    this.requireCurrent(scope);
    return this.baseline.forkSession();
  }

  readConstructionProfile(scope?: ComputationReadValidationScope): StaticProjectEvaluationPerformanceProfile {
    this.requireCurrent(scope);
    return this.baseline.profile;
  }

  /** Read profile-owned interpretation state only alongside the admitted baseline graph it indexes. */
  readBaselineContext(scope?: ComputationReadValidationScope): TContext {
    this.requireCurrent(scope);
    return this.context;
  }

  validate(scope?: ComputationReadValidationScope): ComputationReadValidation {
    if (scope == null) {
      return new ComputationReadValidationScope().validate(this);
    }
    const frame = this.project;
    const admitted = this.owner.isAdmitted(this) && frame.inputGeneration.isCurrent();
    const invalidInputs = admitted
      ? scope.validateAll([
          ...this.project.readRegisteredInputs(),
          this.profile,
          ...this.baseline.readRegisteredInputs(),
        ]).filter((validation) => !validation.isCurrent)
      : [];
    // Host pulls can retire or rebase this generation synchronously.
    const generationAdmitted = admitted && this.project === frame
      && frame.inputGeneration.isCurrent() && this.owner.isAdmitted(this);
    const isCurrent = generationAdmitted && invalidInputs.length === 0;
    return {
      isCurrent,
      currentRevision: isCurrent
        ? this.observedRevision
        : generationAdmitted
          ? `${this.observedRevision}:inputs-changed`
          : this.owner.currentRevision(),
      changedFacets: isCurrent
        ? []
        : !generationAdmitted
          ? ['generation']
          : [...new Set(invalidInputs.flatMap((validation) => validation.changedFacets))],
    };
  }

  tryRebaseCurrent(): ComputationRead | null {
    return this.validate().isCurrent ? this : null;
  }

  tryRebaseFor(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    validationScope: ComputationReadValidationScope,
  ): boolean {
    if (
      project.projectKey !== this.projectFrame.projectKey
      || project.observedRevision !== this.projectFrame.observedRevision
      || profile.key !== this.profileKey
      || profile.revision !== this.profileRevision
      || !this.owner.isAdmitted(this)
      || !project.readRegisteredInputs().every((read) => validationScope.validate(read).isCurrent)
      || !this.baseline.tryRebaseCurrentInputGeneration(project, validationScope)
    ) {
      return false;
    }
    this.projectFrame = project;
    return validationScope.validate(this).isCurrent;
  }
}

/** Owns one committed evaluator graph per project/profile locus. */
export class StaticProjectEvaluationComputationService implements KernelStoreSidecarIndex {
  private readonly authoritiesByLocus = new Map<string, StaticProjectEvaluationAuthority>();
  private readonly ambientAuthoritiesByProject = new Map<string, StaticEvaluationAmbientGlobalAuthority>();
  private readonly profilesByKey = new Map<string, StaticProjectEvaluationComputationProfile<unknown>>();
  private readonly graphs = new WeakMap<StaticProjectEvaluationGeneration<unknown>, EvaluationLinks>();
  // No second owner of syntax: these sources already belong to this exact generation.
  private readonly sourcesByGeneration = new WeakMap<StaticProjectEvaluationGeneration<unknown>, readonly StaticProjectEvaluationSourceResult[]>();
  private readonly replacementProofs = new WeakMap<object, {
    readonly project: ProjectBootFrame;
    readonly profile: object;
    readonly projectKey: string;
    readonly profileKey: string;
    readonly incumbent: StaticProjectEvaluationGeneration<unknown> | null;
  }>();
  readonly key = 'static-project-evaluation-generations';
  readonly summary = 'Current reusable static project-evaluation generations by project and semantic profile.';

  constructor(
    private readonly store: KernelStore,
    private readonly lifecycle: ComputationLifecycleRegistry,
  ) {
    store.registerSidecarIndex(this);
  }

  readEntryCount(): number {
    return [...this.authoritiesByLocus.values()]
      .filter((authority) => authority.committedGeneration() != null).length;
  }

  dispose(_context: KernelStoreDisposalContext): void {
    for (const [key, authority] of this.authoritiesByLocus) {
      if (authority.committedGeneration() == null) {
        this.authoritiesByLocus.delete(key);
      }
    }
    for (const [key, authority] of this.ambientAuthoritiesByProject) {
      if (authority.committedGeneration() == null) {
        this.ambientAuthoritiesByProject.delete(key);
      }
    }
  }

  hasProductDetail(_productHandle: ProductHandle): boolean {
    return false;
  }

  /** Whether one admitted evaluator generation exists before any currentness or ambient-world work is requested. */
  hasCommittedGeneration<TContext>(
    projectKey: string,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
  ): boolean {
    this.requireProfileOwnership(profile);
    return this.authorityFor(projectKey, profile.key).committedGeneration() != null;
  }

  /** Reuse one exact current generation without constructing a replacement when its inputs no longer match. */
  probeCurrent<TContext>(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    validationScope: ComputationReadValidationScope = new ComputationReadValidationScope(),
  ): StaticProjectEvaluationCurrentProbe<TContext> {
    project.requireCurrent();
    this.requireProfileOwnership(profile);
    const started = performance.now();
    // Static-evaluation currentness includes the shared ambient declaration generation. Reconcile that upstream locus
    // before asking the evaluator authority to rebase, exactly as a normal acquisition does.
    this.acquireAmbientGlobals(project, validationScope);
    const authority = this.authorityFor(project.projectKey, profile.key);
    const incumbent = authority.committedGeneration();
    const current = authority.current(
      project,
      profile,
      validationScope,
    );
    if (current != null) {
      return {
        access: new StaticProjectEvaluationAccess(
          current,
          StaticProjectEvaluationAcquisitionKind.Reused,
          performance.now() - started,
          validationScope,
        ),
        replacementProof: null,
      };
    }
    const replacementProof = {};
    this.replacementProofs.set(replacementProof, {
      project,
      profile,
      projectKey: project.projectKey,
      profileKey: profile.key,
      incumbent,
    });
    return { access: null, replacementProof };
  }

  acquire<TContext>(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    validationScope: ComputationReadValidationScope = new ComputationReadValidationScope(),
  ): StaticProjectEvaluationAccess<TContext> {
    project.requireCurrent();
    this.requireProfileOwnership(profile);
    const started = performance.now();
    const authority = this.authorityFor(project.projectKey, profile.key);
    const ambientAccess = this.acquireAmbientGlobals(project, validationScope);
    const current = authority.current(project, profile, validationScope);
    if (current != null) {
      return new StaticProjectEvaluationAccess(
        current,
        StaticProjectEvaluationAcquisitionKind.Reused,
        performance.now() - started,
        validationScope,
      );
    }
    return this.computeReplacement(project, profile, validationScope, authority, ambientAccess, started);
  }

  /** Compute after an exact current-generation probe failed, without letting intervening preflight reads retry it. */
  acquireReplacement<TContext>(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    validationScope: ComputationReadValidationScope,
    replacementProof: object,
  ): StaticProjectEvaluationAccess<TContext> {
    project.requireCurrent();
    this.requireProfileOwnership(profile);
    const proof = this.replacementProofs.get(replacementProof);
    this.replacementProofs.delete(replacementProof);
    if (
      proof == null
      || proof.project !== project
      || proof.profile !== profile
      || proof.projectKey !== project.projectKey
      || proof.profileKey !== profile.key
    ) {
      throw new Error('Static project-evaluation replacement requires its exact failed current-generation probe.');
    }
    const authority = this.authorityFor(project.projectKey, profile.key);
    if (authority.committedGeneration() !== proof.incumbent) {
      return this.acquire(project, profile, validationScope);
    }
    const started = performance.now();
    const ambient = this.acquireAmbientGlobals(project, validationScope);
    // A host pull can install a different evaluator before we begin our run.
    // Do not spend the failed probe against it or lend it the interrupted scope.
    project.requireCurrent();
    if (authority.committedGeneration() !== proof.incumbent) {
      return this.acquire(project, profile);
    }
    return this.computeReplacement(project, profile, validationScope, authority, ambient, started);
  }

  /** Retire only the stale incumbent authorized by one failed current-generation probe. */
  retireProbedIncumbent<TContext>(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    replacementProof: object,
  ): boolean {
    project.requireCurrent();
    this.requireProfileOwnership(profile);
    const proof = this.replacementProofs.get(replacementProof);
    this.replacementProofs.delete(replacementProof);
    if (
      proof == null
      || proof.project !== project
      || proof.profile !== profile
      || proof.projectKey !== project.projectKey
      || proof.profileKey !== profile.key
    ) {
      throw new Error('Static project-evaluation retirement requires its exact failed current-generation probe.');
    }
    const incumbent = proof.incumbent;
    if (
      incumbent == null
      || this.authorityFor(project.projectKey, profile.key).committedGeneration() !== incumbent
    ) {
      return false;
    }
    return this.lifecycle.retireCommittedGeneration(
      incumbent.computationAuthority.computationId,
      incumbent.computationAuthority.runSequence,
    );
  }

  /** Retire one exact evaluator generation after a consumer rejects its newly computed semantic shape. */
  retire(generation: StaticProjectEvaluationGeneration<unknown>): boolean {
    return this.lifecycle.retireCommittedGeneration(
      generation.computationAuthority.computationId,
      generation.computationAuthority.runSequence,
    );
  }

  /** Syntax alone suffices when a replacement must resolve links from scratch. */
  private priorSyntax(authority: StaticProjectEvaluationAuthority): ReadonlyMap<string, ts.SourceFile> | undefined {
    const incumbent = authority.committedGeneration();
    if (incumbent == null) return undefined;
    const syntax = new Map<string, ts.SourceFile>();
    for (const { sourceFile } of this.sourcesByGeneration.get(incumbent) ?? []) {
      if (sourceFile != null) syntax.set(sourceFile.fileName, sourceFile);
    }
    return syntax;
  }

  private computeReplacement<TContext>(
    project: ProjectBootFrame,
    profile: StaticProjectEvaluationComputationProfile<TContext>,
    validationScope: ComputationReadValidationScope,
    authority: StaticProjectEvaluationAuthority,
    ambientAccess: StaticEvaluationAmbientGlobalAccess,
    started: number,
  ): StaticProjectEvaluationAccess<TContext> {
    const run = this.lifecycle.begin(new StaticProjectEvaluationLocus(project.projectKey, profile.key));
    let finished = false;
    try {
      run.guardCurrent(project.inputGeneration.currentnessGuardKey, project.inputGeneration);
      const preparation = profile.prepare();
      const old = authority.committedGeneration();
      const links: EvaluationLinkAttempt = {
        usage: profile.trackHtmlTransport ? new HtmlExecutionReads() : undefined,
        previous: old != null && old.project.sharesModuleLayout(project)
          ? this.graphs.get(old) : undefined,
      };
      const result = observeSemanticRuntimePhase('static-evaluation', () => new StaticProjectEvaluationPass(this.priorSyntax(authority), links).evaluateAndEmit(
        this.store,
        project,
        preparation.options,
        run,
        profile.readKey,
        ambientAccess,
        started,
      ));
      run.observe(profile);
      for (const read of project.readRegisteredInputs()) {
        run.observe(read);
      }
      for (const read of result.readRegisteredInputs()) {
        run.observe(read);
      }
      finished = true;
      const commit = run.commit();
      if (commit.state !== ComputationCommitState.Committed) {
        throw computationCommitCurrentnessError(
          commit,
          `Static project evaluation ${project.projectKey}/${profile.key} was rejected as ${commit.state}.`,
        );
      }
      const generation = authority.accept(
        this.lifecycle.admitCommittedGeneration(
          run.computationId,
          run.runSequence,
          'static-project-evaluation',
        ),
        project,
        profile,
        result,
        preparation.context,
      );
      this.sourcesByGeneration.set(generation, result.sources);
      if (links.next) this.graphs.set(generation, links.next);
      if (links.usage && links.next) {
        executionReads.set(generation, { source: result, usage: links.usage, ambient: ambientAccess.generation, profile });
        if (old) certifyRenewal(generation, old, result, links);
      }
      return new StaticProjectEvaluationAccess(
        generation,
        StaticProjectEvaluationAcquisitionKind.Computed,
        performance.now() - started,
        validationScope,
      );
    } catch (error) {
      if (!finished) {
        run.abort();
      }
      throw error;
    }
  }

  retireAll(): number {
    let retired = 0;
    for (const authority of this.authoritiesByLocus.values()) {
      const generation = authority.committedGeneration();
      if (
        generation != null
        && this.lifecycle.retireCommittedGeneration(
          generation.computationAuthority.computationId,
          generation.computationAuthority.runSequence,
        )
      ) {
        retired += 1;
      }
    }
    for (const authority of this.ambientAuthoritiesByProject.values()) {
      const generation = authority.committedGeneration();
      if (generation != null) {
        // The public count is profile-shaped; ambient declarations are one shared upstream compiler-world input.
        this.lifecycle.retireCommittedGeneration(
          generation.computationAuthority.computationId,
          generation.computationAuthority.runSequence,
        );
      }
    }
    return retired;
  }

  /** Retire every evaluator profile and shared ambient generation owned by one project. */
  retireProject(projectKey: string): number {
    let retired = 0;
    for (const authority of this.authoritiesByLocus.values()) {
      if (authority.projectKey !== projectKey) continue;
      const generation = authority.committedGeneration();
      if (
        generation != null
        && this.lifecycle.retireCommittedGeneration(
          generation.computationAuthority.computationId,
          generation.computationAuthority.runSequence,
        )
      ) {
        retired += 1;
      }
    }
    const ambient = this.ambientAuthoritiesByProject.get(projectKey)?.committedGeneration() ?? null;
    if (ambient != null) {
      this.lifecycle.retireCommittedGeneration(
        ambient.computationAuthority.computationId,
        ambient.computationAuthority.runSequence,
      );
    }
    return retired;
  }

  /** Revalidate one project's incumbents against an exact current frame and retire only stale profiles. */
  retireStaleProject(project: ProjectBootFrame): number {
    project.requireCurrent();
    let retired = 0;
    for (const authority of this.authoritiesByLocus.values()) {
      if (authority.projectKey !== project.projectKey) continue;
      const generation = authority.committedGeneration();
      const profile = this.profilesByKey.get(authority.profileKey) ?? null;
      if (
        generation == null
        || profile == null
        || authority.current(project, profile, new ComputationReadValidationScope()) != null
      ) {
        continue;
      }
      if (this.lifecycle.retireCommittedGeneration(
        generation.computationAuthority.computationId,
        generation.computationAuthority.runSequence,
      )) {
        retired += 1;
      }
    }
    const ambientAuthority = this.ambientAuthoritiesByProject.get(project.projectKey) ?? null;
    const ambient = ambientAuthority?.committedGeneration() ?? null;
    if (
      ambient != null
      && ambientAuthority?.current(project, new ComputationReadValidationScope()) == null
    ) {
      this.lifecycle.retireCommittedGeneration(
        ambient.computationAuthority.computationId,
        ambient.computationAuthority.runSequence,
      );
    }
    return retired;
  }

  private acquireAmbientGlobals(
    project: ProjectBootFrame,
    validationScope: ComputationReadValidationScope,
  ): StaticEvaluationAmbientGlobalAccess {
    const started = performance.now();
    const authority = this.ambientAuthorityFor(project.projectKey);
    const current = authority.current(project, validationScope);
    if (current != null) {
      return new StaticEvaluationAmbientGlobalAccess(
        current,
        StaticProjectEvaluationAcquisitionKind.Reused,
        performance.now() - started,
        validationScope,
      );
    }

    const run = this.lifecycle.begin(new StaticEvaluationAmbientGlobalLocus(project.projectKey));
    const inputReadScope = project.inputGeneration.createReadScope('static-evaluation-ambient-globals');
    let finished = false;
    try {
      run.guardCurrent(project.inputGeneration.currentnessGuardKey, project.inputGeneration);
      const declarations = readStaticEvaluationAmbientGlobalDeclarations(project, inputReadScope.host);
      for (const read of project.readRegisteredInputs()) {
        run.observe(read);
      }
      for (const read of inputReadScope.readRegisteredInputs()) {
        run.observe(read);
      }
      finished = true;
      const commit = run.commit();
      if (commit.state !== ComputationCommitState.Committed) {
        throw computationCommitCurrentnessError(
          commit,
          `Static-evaluation ambient globals for ${project.projectKey} were rejected as ${commit.state}.`,
        );
      }
      const generation = authority.accept(
        this.lifecycle.admitCommittedGeneration(
          run.computationId,
          run.runSequence,
          'static-evaluation-ambient-globals',
        ),
        project,
        declarations,
        inputReadScope,
      );
      return new StaticEvaluationAmbientGlobalAccess(
        generation,
        StaticProjectEvaluationAcquisitionKind.Computed,
        performance.now() - started,
        validationScope,
      );
    } catch (error) {
      if (!finished) {
        run.abort();
      }
      throw error;
    }
  }

  private authorityFor(projectKey: string, profileKey: string): StaticProjectEvaluationAuthority {
    const key = `${projectKey}\0${profileKey}`;
    let authority = this.authoritiesByLocus.get(key);
    if (authority == null) {
      authority = new StaticProjectEvaluationAuthority(projectKey, profileKey);
      this.authoritiesByLocus.set(key, authority);
    }
    return authority;
  }

  private ambientAuthorityFor(projectKey: string): StaticEvaluationAmbientGlobalAuthority {
    let authority = this.ambientAuthoritiesByProject.get(projectKey);
    if (authority == null) {
      authority = new StaticEvaluationAmbientGlobalAuthority(projectKey);
      this.ambientAuthoritiesByProject.set(projectKey, authority);
    }
    return authority;
  }

  private requireProfileOwnership<TContext>(profile: StaticProjectEvaluationComputationProfile<TContext>): void {
    const existing = this.profilesByKey.get(profile.key) ?? null;
    if (existing != null && existing !== profile) {
      throw new Error(
        `Static project-evaluation profile '${profile.key}' has more than one in-process owner. `
        + 'Reuse one profile object so its revision and preparation semantics cannot diverge behind the same key.',
      );
    }
    this.profilesByKey.set(profile.key, profile);
  }
}

// A file can be both a generated HTML module and a resolver input. Keep
// both obligations, in encounter order, even when they have the same path.
type LinkInput = SemanticRuntimeProjectInputRead | { readonly htmlModuleKey: string };

interface EvaluationLinks {
  readonly build: EvaluationModuleGraphBuildResult;
  readonly reads: readonly LinkInput[];
  readonly origins: FileSystemEvaluationModuleSourceHost['origins'];
  readonly policy: string;
}

interface HtmlRenewal {
  readonly before: ts.SourceFile;
  readonly after: ts.SourceFile;
}

type EvaluatorGeneration = StaticProjectEvaluationGeneration<unknown>;
const executionReads = new WeakMap<EvaluatorGeneration, {
  readonly source: StaticProjectEvaluationResult;
  readonly usage: HtmlExecutionReads;
  readonly ambient: StaticEvaluationAmbientGlobalGeneration;
  readonly profile: StaticProjectEvaluationComputationProfile<unknown>;
}>();
const renewedHtml = new WeakMap<EvaluatorGeneration, WeakMap<EvaluatorGeneration, readonly HtmlRenewal[]>>();

/** Require the actual immutable default value in both runs. A matching import name alone
 * cannot distinguish a shadowed declaration, an open dependency or a different exporter. */
function transportsTemplate(
  source: StaticProjectEvaluationResult,
  file: ts.SourceFile,
  record: EvaluationModuleRecord,
  entry: EvaluationImportEntry,
): boolean {
  const local = entry.localName;
  if (local == null || !ts.isIdentifier(entry.node)) return false;
  const module = source.sources.find(s => s.sourceFile === record.sourceFile)?.evaluation;
  const imported = module?.environment.readOwnBinding(local);
  const target = source.sources.find(s => s.sourceFile === file)?.evaluation?.environment.readOwnBinding('default');
  if (target == null || imported == null || imported.importTarget != null || imported.mutable || target.mutable || imported.declaration !== entry.node.parent
    || imported.value !== target.value || imported.openSeams.length || target.openSeams.length) return false;
  const value = target.value;
  return value.kind === EvaluationValueKind.String && value.node?.getSourceFile() === file
    && ts.isStringLiteral(value.node) && value.node.text === value.value;
}

/** One direct path to a named class annotation. No barrel, namespace, secondary consumer,
 * same-key computed import/require, property indirection, or other reference even in late code. */
function templateAnnotation(record: EvaluationModuleRecord, entry: EvaluationImportEntry): boolean {
  if (entry.importKind !== EvaluationImportKind.Default || entry.localName == null) return false;
  let found: ts.Identifier | undefined;
  let refused = false;
  function visit(node: ts.Node): void {
    if (refused) return;
    if (ts.isIdentifier(node) && node.text === 'require' || node.kind === ts.SyntaxKind.ImportKeyword && (
      !ts.isCallExpression(node.parent) || !ts.isStringLiteralLike(node.parent.arguments[0] ?? node)
      || !record.imports.some(edge => edge.importKind === EvaluationImportKind.DynamicImport && edge.node === node.parent)
    )) {
      refused = true;
      return;
    }
    if (ts.isIdentifier(node) && node.text === entry.localName && node !== entry.node) {
      // In { template: template } only the initializer reads the import.
      if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) return;
      if (found) refused = true;
      found = node;
    }
    ts.forEachChild(node, visit);
  }
  visit(record.sourceFile);
  if (refused || !found) return false;
  const field = found.parent;
  const object = field.parent;
  if (!ts.isObjectLiteralExpression(object)) return false;
  if (ts.isShorthandPropertyAssignment(field)) {
    if (entry.localName !== 'template' || field.objectAssignmentInitializer) return false;
  } else {
    if (!ts.isPropertyAssignment(field) || field.initializer !== found
      || !ts.isIdentifier(field.name) || field.name.text !== 'template') return false;
  }
  // Neither spelling may hide an accessor or a second definition of the key.
  for (const other of object.properties) {
    if (other === field) continue;
    if ((!ts.isPropertyAssignment(other) && !ts.isShorthandPropertyAssignment(other))
      || ts.isComputedPropertyName(other.name) || other.name.text === '__proto__'
      || other.name.text === 'template') return false;
  }
  const call = object.parent;
  if (!ts.isCallExpression(call) || call.arguments.length !== 1 || call.arguments[0] !== object
    || !ts.isIdentifier(call.expression) || !ts.isDecorator(call.parent)) return false;
  const owner = call.parent.parent;
  if (!ts.isClassDeclaration(owner) || !owner.name || owner.parent !== record.sourceFile) return false;
  const name = call.expression.text;
  const imports = record.imports.filter(i => i.localName === name);
  return imports.length === 1 && imports[0]!.exportName === 'customElement'
    && ['aurelia', '@aurelia/runtime-html'].includes(imports[0]!.moduleSpecifier);
}

function certifyRenewal(
  generation: EvaluatorGeneration,
  previous: EvaluatorGeneration,
  current: StaticProjectEvaluationResult,
  links: EvaluationLinkAttempt,
): void {
  const old = executionReads.get(previous);
  const next = executionReads.get(generation);
  const changed = links.changed;
  const graph = links.next?.build.graph;
  if (!old || !next || old.profile !== next.profile || old.ambient !== next.ambient || !graph || !changed?.size) return;
  const byKey = new Map<string, HtmlRenewal>();
  const records = graph.readModules();
  const beforeByAfter = new Map([...changed].map(([before, after]) => [after, before]));
  for (const { moduleKey, sourceFile } of records) {
    const before = beforeByAfter.get(sourceFile);
    if (!before) continue;
    if (!old.usage.unobserved.has(before) || !next.usage.unobserved.has(sourceFile)) return;
    byKey.set(moduleKey, { before, after: sourceFile });
  }
  if (byKey.size !== changed.size) return;
  const seen = new Set<HtmlRenewal>();
  for (const record of records) {
    for (const entry of record.exports) {
      if (entry.moduleSpecifier != null && byKey.has(graph.readLinkedModule(record.moduleKey, entry.moduleSpecifier, entry.resolutionMode) ?? '')) return;
    }
    for (const entry of record.imports) {
      const pair = byKey.get(graph.readLinkedModule(record.moduleKey, entry.moduleSpecifier, entry.resolutionMode) ?? '');
      if (!pair) continue;
      if (seen.has(pair) || !templateAnnotation(record, entry)
        || !transportsTemplate(old.source, pair.before, record, entry)
        || !transportsTemplate(current, pair.after, record, entry)) return;
      seen.add(pair);
    }
  }
  if (seen.size === changed.size) renewedHtml.set(generation, new WeakMap([[previous, [...seen]]]));
}

interface EvaluationLinkAttempt {
  readonly usage?: HtmlExecutionReads;
  changed?: ReadonlyMap<ts.SourceFile, ts.SourceFile>;
  readonly previous?: EvaluationLinks;
  next?: EvaluationLinks;
}

/** Project-level static evaluation shared by Aurelia semantic passes. */
export class StaticProjectEvaluationPass {
  constructor(
    private readonly priorSyntax?: ReadonlyMap<string, ts.SourceFile>,
    private readonly links?: EvaluationLinkAttempt,
  ) {}

  evaluate(
    project: ProjectBootFrame,
    options: StaticProjectEvaluationOptions = new StaticProjectEvaluationOptions(),
  ): StaticProjectEvaluationResult {
    const started = performance.now();
    return this.evaluateCore(
      project,
      null,
      options,
      project.inputGeneration.createReadScope('static-project-evaluation:standalone'),
      null,
      started,
    );
  }

  evaluateAndEmit(
    store: KernelStore,
    project: ProjectBootFrame,
    options: StaticProjectEvaluationOptions,
    publication: KernelPublicationContext,
    readScopeKey = 'static-project-evaluation:publication',
    ambientAccess: StaticEvaluationAmbientGlobalAccess | null = null,
    started = performance.now(),
  ): StaticProjectEvaluationResult {
    return this.evaluateCore(
      project,
      new EvaluationKernelEmitter(store, publication),
      options,
      project.inputGeneration.createReadScope(readScopeKey),
      ambientAccess,
      started,
    );
  }

  private evaluateCore(
    project: ProjectBootFrame,
    kernelEmitter: EvaluationKernelEmitter | null,
    options: StaticProjectEvaluationOptions,
    inputReadScope: SemanticRuntimeProjectInputReadScope,
    ambientAccess: StaticEvaluationAmbientGlobalAccess | null,
    started: number,
  ): StaticProjectEvaluationResult {
    return new StaticProjectEvaluationFrame(
      project,
      kernelEmitter,
      options,
      inputReadScope,
      ambientAccess,
      started,
      this.priorSyntax, this.links,
    ).evaluate();
  }
}

class StaticProjectEvaluationFrame {
  private readonly dataSnapshots = new StaticDataSnapshotPool();
  private readonly phases: StaticProjectEvaluationPhaseTiming[] = [];
  private readonly host: FileSystemEvaluationModuleSourceHost;
  private readonly graphReads = new Map<string, LinkInput>();
  private origins: FileSystemEvaluationModuleSourceHost['origins'];
  private html = 0;
  private missingHtml = false;
  private readonly runtimeHost: StaticEvaluationRuntimeHost;
  private readonly sources: StaticProjectEvaluationSourceResult[] = [];
  private readonly sourceResultsByModuleKey = new Map<string, StaticProjectEvaluationSourceResult>();
  private readonly admissionsByModuleKey = new Map<string, SourceFileAdmission>();
  private readonly originsByModuleKey = new Map<string, StaticProjectEvaluationSourceOrigin[]>();

  constructor(
    private readonly project: ProjectBootFrame,
    private readonly kernelEmitter: EvaluationKernelEmitter | null,
    private readonly options: StaticProjectEvaluationOptions,
    private readonly inputReadScope: SemanticRuntimeProjectInputReadScope,
    private readonly ambientAccess: StaticEvaluationAmbientGlobalAccess | null,
    private readonly started: number,
    priorSyntax?: ReadonlyMap<string, ts.SourceFile>,
    private readonly links?: EvaluationLinkAttempt,
  ) {
    const structural = links == null ? inputReadScope.host : project.inputGeneration.observedHost(read => {
      this.graphReads.set(read.readKey, read);
      inputReadScope.observe(read);
    });
    this.host = FileSystemEvaluationModuleSourceHost.forProject(
      project, structural, options.moduleResolutionPolicy, priorSyntax,
      links == null ? undefined : (htmlModuleKey, file) => {
        const text = inputReadScope.host.readFile(file);
        if (text == null) this.missingHtml = true;
        else this.graphReads.set('html:' + this.html++, { htmlModuleKey });
        return text;
      },
    );
    this.origins = this.host.origins;
    const ambientGlobals = this.readAmbientGlobals();
    this.runtimeHost = withStaticEvaluationAmbientGlobals(this.options.runtimeHost, ambientGlobals);
  }

  private readAmbientGlobals(): StaticEvaluationAmbientGlobalDeclarations {
    const access = this.ambientAccess;
    const started = performance.now();
    const declarations = access == null
      ? readStaticEvaluationAmbientGlobalDeclarations(this.project, this.inputReadScope.host)
      : access.readDeclarations();
    this.phases.push({
      name: 'ambient-globals',
      milliseconds: access?.milliseconds ?? performance.now() - started,
      // Recording the phase must not force a library parse for an unused count.
      get itemCount() { return declarations.readNameCount(); },
    });
    return declarations;
  }

  evaluate(): StaticProjectEvaluationResult {
    this.indexProjectAdmissions();
    const entries = this.staticEvaluationEntries();
    const entryModuleKeys = entries.map((entry) => entry.moduleKey);
    const build = measureStaticProjectEvaluationPhase(
      this.phases,
      'module-graph',
      () => this.buildGraph(entryModuleKeys),
      (result) => result.graph.readModules().length,
    );
    const unresolvedByEntry = this.recordGraphOriginsAndUnresolvedModules(entryModuleKeys, build);
    const graphEvaluation = measureStaticProjectEvaluationPhase(
      this.phases,
      'module-evaluation',
      () => new StaticModuleGraphEvaluator(
        build.graph,
        this.options.policy,
        this.runtimeHost,
        this.options.externalValueResolver,
        this.dataSnapshots,
        this.links?.usage,
      ).evaluateEntries(entryModuleKeys),
      (result) => result.modules.size,
    );
    this.publishGraphResults(graphEvaluation, build.graph, unresolvedByEntry);
    this.publishMissingEntryResults(entries, build, unresolvedByEntry);
    return new StaticProjectEvaluationResult(this.project, this.sources, [...graphEvaluation.modules.keys()], {
      totalMilliseconds: performance.now() - this.started,
      phases: this.phases,
      sourceHost: this.host.snapshotProfile(),
      sourceFiles: staticProjectEvaluationSourceFileStats(this.project.rootDir, this.sources),
    }, graphEvaluation.openValues, this.inputReadScope, this.ambientAccess == null
      ? []
      : [this.ambientAccess.generation], null, this.dataSnapshots);
  }

  private buildGraph(entries: readonly string[]): EvaluationModuleGraphBuildResult {
    if (!this.links) return buildEvaluationModuleGraphForEntries(entries, this.host);
    const policy = JSON.stringify([
      this.host.moduleResolutionPolicy.admitSourceShippedPackageEntrypoints,
      this.host.moduleResolutionPolicy.postTypeScriptRelativePathProbe,
      this.host.moduleResolutionPolicy.externalPackageEntrypoints,
      this.options.admittedSourceRoles,
    ]);
    const old = this.links.previous;
    if (old?.policy === policy) {
      const next = this.renewGraph(old);
      if (next != null) {
        this.links.next = next;
        this.origins = next.origins;
        return next.build;
      }
    }
    const build = buildEvaluationModuleGraphForEntries(entries, this.host);
    if (this.html && !this.missingHtml) {
      this.links.next = { build, policy, origins: this.origins, reads: [...this.graphReads.values()] };
    }
    return build;
  }

  private renewGraph(old: EvaluationLinks): EvaluationLinks | null {
    const current = this.project.inputGeneration;
    const reads: LinkInput[] = [];
    const body = current.createReadScope('static-evaluation:html');
    const replacements = new Map<ts.SourceFile, ts.SourceFile>();
    for (const prior of old.reads) {
      if ('htmlModuleKey' in prior) {
        const before = old.build.graph.readModule(prior.htmlModuleKey)?.sourceFile;
        if (before == null) return null;
        const after = this.host.readLinkedHtml(prior.htmlModuleKey, body.host, before);
        if (after == null) return null;
        if (before !== after) replacements.set(before, after);
        reads.push(prior);
      } else {
        const read = current.tryRebaseRead(prior);
        if (read == null) return null;
        reads.push(read);
      }
    }
    // Only a complete match can supply inputs for execution and publication.
    current.requireCurrent();
    for (const read of reads) if (!('htmlModuleKey' in read)) this.inputReadScope.observe(read);
    for (const read of body.readRegisteredInputs()) this.inputReadScope.observe(read);
    if (this.links) this.links.changed = replacements;
    const graph = old.build.graph.withHtmlSources(replacements);
    const build = new EvaluationModuleGraphBuildResult(graph, old.build.unresolvedModules);
    return { build, reads, policy: old.policy, origins: old.origins };
  }

  private indexProjectAdmissions(): void {
    measureStaticProjectEvaluationPhase(
      this.phases,
      'admission-index',
      () => {
        for (const admission of this.project.sourceFiles) {
          indexSourceAdmission(this.admissionsByModuleKey, this.project, admission);
        }
      },
      () => this.project.sourceFiles.length,
    );
  }

  private staticEvaluationEntries(): readonly {
    readonly admission: SourceFileAdmission;
    readonly moduleKey: string;
  }[] {
    return this.project.sourceFiles
      .filter((admission) => isStaticEvaluationAdmission(admission, this.options.admittedSourceRoles))
      .map((admission) => ({ admission, moduleKey: normalizeModuleKey(admission.path) }));
  }

  private publishGraphResults(
    graphEvaluation: StaticModuleGraphEvaluationResult,
    graph: EvaluationModuleGraph,
    unresolvedByEntry: ReadonlyMap<string, readonly EvaluationModuleResolutionOpen[]>,
  ): void {
    const graphModules = graph.readModules();
    measureStaticProjectEvaluationPhase(
      this.phases,
      'result-publication',
      () => {
        for (const graphRecord of graphModules) {
          this.publishGraphRecord(graphEvaluation, graph, graphRecord, unresolvedByEntry);
        }
      },
      () => graphModules.length,
    );
  }

  private publishGraphRecord(
    graphEvaluation: StaticModuleGraphEvaluationResult,
    graph: EvaluationModuleGraph,
    graphRecord: EvaluationModuleRecord,
    unresolvedByEntry: ReadonlyMap<string, readonly EvaluationModuleResolutionOpen[]>,
  ): void {
    const graphModuleKey = normalizeModuleKey(graphRecord.moduleKey);
    const graphAdmission = this.graphRecordAdmission(graphModuleKey, graphRecord.sourceFile);
    if (graphAdmission == null) {
      return;
    }
    const evaluation = graphEvaluation.modules.get(graphModuleKey) ?? null;
    if (evaluation == null) {
      this.publishSourceResult(new StaticProjectEvaluationSourceResult(
        graphAdmission,
        graphModuleKey,
        graphRecord.sourceFile,
        null,
        unresolvedByEntry.get(graphModuleKey) ?? [],
        this.originsForModule(graphModuleKey),
        this.origins.read(graphModuleKey),
      ));
      return;
    }

    const kernelEmitter = this.kernelEmitter;
    if (kernelEmitter != null) {
      kernelEmitter.emitOpenSeams(evaluation, (seam) =>
        resolveOpenSeamSource(
          kernelEmitter.store,
          this.project,
          this.admissionsByModuleKey,
          seam,
          this.origins.read(seam.sourceFile.fileName),
        )
      );
    }
    this.publishSourceResult(new StaticProjectEvaluationSourceResult(
      graphAdmission,
      graphModuleKey,
      graphRecord.sourceFile,
      evaluation,
      unresolvedByEntry.get(graphModuleKey) ?? [],
      this.originsForModule(graphModuleKey),
      this.origins.read(graphModuleKey),
      graphRecord.imports.flatMap(({ localName, moduleSpecifier, resolutionMode }) => {
        if (localName == null) return [];
        const targetModuleKey = graph.readLinkedModule(graphRecord.moduleKey, moduleSpecifier, resolutionMode);
        return targetModuleKey == null ? [] : [{ localName, moduleSpecifier, targetModuleKey }];
      }),
    ));
  }

  private publishMissingEntryResults(
    entries: readonly { readonly admission: SourceFileAdmission; readonly moduleKey: string }[],
    build: EvaluationModuleGraphBuildResult,
    unresolvedByEntry: ReadonlyMap<string, readonly EvaluationModuleResolutionOpen[]>,
  ): void {
    for (const entry of entries) {
      if (this.sourceResultsByModuleKey.has(entry.moduleKey)) {
        continue;
      }
      this.publishSourceResult(new StaticProjectEvaluationSourceResult(
        entry.admission,
        entry.moduleKey,
        build.graph.readModule(entry.moduleKey)?.sourceFile ?? null,
        null,
        unresolvedByEntry.get(entry.moduleKey) ?? [],
        this.originsForModule(entry.moduleKey),
        this.origins.read(entry.moduleKey),
      ));
    }
  }

  private recordGraphOriginsAndUnresolvedModules(
    entryModuleKeys: readonly string[],
    build: EvaluationModuleGraphBuildResult,
  ): ReadonlyMap<string, readonly EvaluationModuleResolutionOpen[]> {
    const unresolvedByEntry = new Map<string, EvaluationModuleResolutionOpen[]>(
      entryModuleKeys.map((key) => [key, []]),
    );
    // No source has been published yet. Each root contributes once per
    // reachable module even through re-exports, duplicate imports and cycles.
    build.graph.visitEntryOrigins(entryModuleKeys, (entry, key) => {
      const kind = key === entry
        ? StaticProjectEvaluationSourceOriginKind.StaticEvaluationRoot
        : StaticProjectEvaluationSourceOriginKind.ModuleGraphDependency;
      const origin = new StaticProjectEvaluationSourceOrigin(kind, entry, this.admissionsByModuleKey.get(entry)?.path ?? null);
      const prior = this.originsByModuleKey.get(key);
      if (prior) prior.push(origin);
      else this.originsByModuleKey.set(key, [origin]);
    });
    for (const unresolved of build.unresolvedModules) {
      // Origins are still in entry order here, not public presentation order.
      const owner = this.originsByModuleKey.get(normalizeModuleKey(unresolved.fromModuleKey))?.[0];
      if (owner) unresolvedByEntry.get(owner.entryModuleKey)!.push(unresolved);
    }
    return unresolvedByEntry;
  }

  private graphRecordAdmission(
    graphModuleKey: string,
    sourceFile: ts.SourceFile,
  ): SourceFileAdmission | null {
    const existing = this.admissionsByModuleKey.get(graphModuleKey);
    if (existing != null) {
      return existing;
    }
    if (this.kernelEmitter == null) {
      return null;
    }
    const admitted = linkedSourceAdmission(
      this.kernelEmitter.store,
      this.project,
      sourceFile,
      this.origins.read(graphModuleKey),
    );
    indexSourceAdmission(this.admissionsByModuleKey, this.project, admitted);
    this.admissionsByModuleKey.set(graphModuleKey, admitted);
    this.admissionsByModuleKey.set(normalizeModuleKey(sourceFile.fileName), admitted);
    return admitted;
  }

  private publishSourceResult(source: StaticProjectEvaluationSourceResult): void {
    const existing = this.sourceResultsByModuleKey.get(source.moduleKey) ?? null;
    const index = existing == null ? -1 : this.sources.indexOf(existing);
    if (index === -1) {
      this.sources.push(source);
    } else {
      this.sources[index] = source;
    }
    this.sourceResultsByModuleKey.set(source.moduleKey, source);
  }

  private originsForModule(moduleKey: string): readonly StaticProjectEvaluationSourceOrigin[] {
    return [...(this.originsByModuleKey.get(normalizeModuleKey(moduleKey)) ?? [])]
      .sort((left, right) =>
        left.kind.localeCompare(right.kind)
        || left.entryModuleKey.localeCompare(right.entryModuleKey)
      );
  }
}

function measureStaticProjectEvaluationPhase<TValue>(
  phases: StaticProjectEvaluationPhaseTiming[],
  name: StaticProjectEvaluationPhaseName,
  read: () => TValue,
  itemCount?: (value: TValue) => number | undefined,
): TValue {
  const started = performance.now();
  const value = read();
  phases.push({
    name,
    milliseconds: performance.now() - started,
    itemCount: itemCount?.(value),
  });
  return value;
}

function resolveOpenSeamSource(
  store: KernelStore,
  project: ProjectBootFrame,
  admissionsByModuleKey: Map<string, SourceFileAdmission>,
  seam: EvaluationOpenSeam,
  packageOrigin: ResolvedEvaluationModuleOrigin | null,
): EvaluationOpenSeamSource {
  const sourceFile = seam.sourceFile;
  const sourceModuleKey = normalizeModuleKey(sourceFile.fileName);
  const existing = admissionsByModuleKey.get(sourceModuleKey);
  if (existing != null) {
    return {
      sourceFile,
      sourceFileAddressHandle: existing.addressHandle,
    };
  }
  const admitted = linkedSourceAdmission(store, project, sourceFile, packageOrigin);
  indexSourceAdmission(admissionsByModuleKey, project, admitted);
  admissionsByModuleKey.set(sourceModuleKey, admitted);
  return {
    sourceFile,
    sourceFileAddressHandle: admitted.addressHandle,
  };
}

function indexSourceAdmission(
  admissionsByModuleKey: Map<string, SourceFileAdmission>,
  project: ProjectBootFrame,
  admission: SourceFileAdmission,
): void {
  admissionsByModuleKey.set(normalizeModuleKey(admission.path), admission);
  admissionsByModuleKey.set(normalizeModuleKey(path.resolve(project.rootDir, admission.path)), admission);
}

export function linkedSourceAdmission(
  store: KernelStore,
  project: ProjectBootFrame,
  sourceFile: ts.SourceFile,
  packageOrigin: ResolvedEvaluationModuleOrigin | null,
): SourceFileAdmission {
  // Source locations are project-lifetime identities. Import reachability and text stay evaluator-generation reads.
  const physicalSourcePath = packageOrigin == null
    ? sourceFile.fileName
    : path.resolve(
        packageOrigin.packageInstance.physicalRootDir,
        packageOrigin.packageRelativePath,
      );
  const inferredRole = inferSourceFileRole(physicalSourcePath);
  const authored = packageOrigin == null
    ? project.authoredSources.contains(physicalSourcePath)
    : packageOrigin.sourceScope === ResolvedEvaluationModuleSourceScope.AuthoredProject;
  const role = authored ? inferredRole : externalizeSourceFileRole(inferredRole);
  return admitSourceFile(store, project.workspaceRootDir, project.rootDir, project.projectKey, {
    path: sourceFile.fileName,
    role,
    note: 'Source file admitted as a static evaluation dependency.',
  });
}

function staticProjectEvaluationSourceFileStats(
  projectRootDir: string,
  sources: readonly StaticProjectEvaluationSourceResult[],
): StaticProjectEvaluationSourceFileStats {
  const projectRootPath = normalizeModuleKey(path.resolve(projectRootDir)).toLowerCase();
  let evaluated = 0;
  let projectSources = 0;
  let nodeModuleSources = 0;
  let externalSources = 0;
  let typeScriptJavaScriptSources = 0;
  let assetSources = 0;
  let sourceTextCharacters = 0;
  let projectSourceTextCharacters = 0;
  let nodeModuleSourceTextCharacters = 0;
  let externalSourceTextCharacters = 0;

  for (const source of sources) {
    if (isEvaluatedProjectSource(source)) {
      evaluated += 1;
    }
    const fileName = source.sourceFile?.fileName ?? path.resolve(projectRootDir, source.admission.path);
    const normalized = normalizeModuleKey(path.resolve(fileName)).toLowerCase();
    const sourceTextLength = source.sourceFile?.text.length ?? 0;
    const isProjectSource = isNormalizedPathAtOrUnder(normalized, projectRootPath);
    const isNodeModuleSource = normalized.includes('/node_modules/');
    if (isProjectSource) {
      projectSources += 1;
      projectSourceTextCharacters += sourceTextLength;
    } else if (isNodeModuleSource) {
      nodeModuleSources += 1;
      nodeModuleSourceTextCharacters += sourceTextLength;
    } else {
      externalSources += 1;
      externalSourceTextCharacters += sourceTextLength;
    }
    if (isStaticEvaluationSource(source.admission.language)) {
      typeScriptJavaScriptSources += 1;
    } else {
      assetSources += 1;
    }
    sourceTextCharacters += sourceTextLength;
  }

  return {
    total: sources.length,
    evaluated,
    open: sources.length - evaluated,
    projectSources,
    nodeModuleSources,
    externalSources,
    typeScriptJavaScriptSources,
    assetSources,
    sourceTextCharacters,
    projectSourceTextCharacters,
    nodeModuleSourceTextCharacters,
    externalSourceTextCharacters,
  };
}

function isNormalizedPathAtOrUnder(
  normalizedPath: string,
  normalizedRoot: string,
): boolean {
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

export function isStaticEvaluationSource(language: SourceLanguage): boolean {
  switch (language) {
    case SourceLanguage.TypeScript:
    case SourceLanguage.JavaScript:
      return true;
    default:
      return false;
  }
}

export function isStaticEvaluationAdmission(
  admission: Pick<SourceFileAdmission, 'language' | 'role'>,
  admittedSourceRoles: readonly SourceFileRole[] = [SourceFileRole.AppSource],
): boolean {
  return isStaticEvaluationSource(admission.language) && admittedSourceRoles.includes(admission.role);
}

export function isEvaluatedProjectSource(
  source: StaticProjectEvaluationSourceResult,
): source is EvaluatedProjectSource {
  return source.sourceFile != null && source.evaluation != null;
}
