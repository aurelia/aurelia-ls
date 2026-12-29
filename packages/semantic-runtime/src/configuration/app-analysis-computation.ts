import {
  ComputationCommitState,
  ComputationReadValidationScope,
  computationCommitCurrentnessError,
  computationReadCurrentnessError,
  type ComputationCommitResult,
  type ComputationGenerationAuthority,
  type ComputationGenerationReference,
  type ComputationId,
  type ComputationLifecycleRegistry,
  type ComputationLocus,
  type ComputationRead,
  type ComputationRun,
} from '../kernel/computation-lifecycle.js';
import type { ProductHandle } from '../kernel/handles.js';
import type {
  KernelStore,
  KernelStoreDisposalContext,
  KernelStoreSidecarIndex,
} from '../kernel/store.js';
import {
  combineGenerationCurrentnessWitnesses,
  requireGenerationCurrentness,
  type GenerationAuthority,
  type GenerationCurrentnessWitness,
} from '../kernel/generation-authority.js';
import type { ProjectBootFrame } from '../boot/frames.js';
import type {
  StaticProjectEvaluationAccess,
  StaticProjectEvaluationComputationService,
  StaticProjectEvaluationGeneration,
  StaticProjectEvaluationResult,
} from '../evaluation/project-evaluation.js';
import { StaticProjectEvaluationAcquisitionKind } from '../evaluation/project-evaluation.js';
import {
  SemanticApplicationEntrypointPolicy,
  normalizeSemanticApplicationEntrypointPolicy,
} from './app-analysis.js';
import type { SemanticRuntimeSupport } from '../framework/framework-support-authority.js';
import type { TypeSystemProjectComputationService } from '../type-system/project-computation.js';
import {
  resourceConventionToolingEvaluationProfile,
  resourceConventionTransformAdmissionsIdentityKey,
} from '../resources/resource-convention-transform-admission.js';
import {
  AureliaAppWorldProjectPass,
  AureliaAppWorldProjectEmission,
  NeedsObserverSources,
  NeedsFreshDeclarationPass,
  type CompilerProjection,
  type AureliaTemplateOwnershipEmission,
  type AureliaAppWorldProjectOptions,
} from './app-world-project-pass.js';
import { aureliaAppProjectEvaluationProfile } from './aurelia-project-evaluation.js';
import { observeAppCommit } from '../telemetry/phase.js';
import { activateNominatedSemanticAppEntry } from './nominated-app-entry.js';
import {
  readSemanticApplicationEntrypointPreflight,
  readSemanticApplicationEntrypointSourcePreflight,
  requireSupportedSemanticApplicationEntrypoints,
  type SemanticApplicationEntrypointPreflightResult,
} from './application-entrypoint-preflight.js';

/** Stable replacement locus for one complete project semantic generation. */
export class AureliaAppAnalysisLocus implements ComputationLocus {
  readonly kind = 'aurelia-app-analysis';
  readonly reconciliationKey: string;
  readonly summary: string;

  constructor(readonly projectKey: string) {
    this.reconciliationKey = projectKey;
    this.summary = `Aurelia app-analysis generation for ${projectKey}.`;
  }
}

/** Both publications live at the same project locus, never concurrent owners of
 * the same handles. Only a complete app has runtime and post-template products. */
class ProjectGeneration<T extends AureliaAppWorldProjectEmission | AureliaTemplateOwnershipEmission>
implements GenerationAuthority, ComputationGenerationReference {
  readonly key: string;
  readonly projectKey: string;
  readonly currentnessWitness: GenerationCurrentnessWitness;

  constructor(
    readonly computationAuthority: ComputationGenerationAuthority,
    private readonly currentEmission: T,
    private readonly directInputs: readonly ComputationRead[],
  ) {
    this.key = computationAuthority.key;
    this.projectKey = currentEmission.project.projectKey;
    this.currentnessWitness = combineGenerationCurrentnessWitnesses([
      computationAuthority.currentnessWitness,
      currentEmission.project.inputGeneration.currentnessWitness,
      currentEmission.preTemplate.evaluationGeneration.computationAuthority.currentnessWitness,
      currentEmission.preTemplate.conventionToolingEvaluationGeneration.computationAuthority.currentnessWitness,
      currentEmission.preTemplate.typeSystemGeneration.computationAuthority.currentnessWitness,
    ]);
  }

  get computationId(): ComputationId {
    return this.computationAuthority.computationId;
  }

  get runSequence(): number {
    return this.computationAuthority.runSequence;
  }

  isCurrent(
    validationScope: ComputationReadValidationScope = new ComputationReadValidationScope(),
  ): boolean {
    return this.isAdmitted()
      && this.currentEmission.project.inputGeneration.isCurrent()
      && validationScope.validate(this.currentEmission.preTemplate.evaluationGeneration).isCurrent
      && validationScope.validate(this.currentEmission.preTemplate.conventionToolingEvaluationGeneration).isCurrent
      && validationScope.validate(this.currentEmission.preTemplate.typeSystemGeneration).isCurrent
      && this.directInputs.every(read => validationScope.validate(read).isCurrent)
      // Dependency validation may reenter project input or computation publication. Close the callback window by
      // resampling the combined app-generation witness after every validation has returned.
      && this.currentnessWitness.isCurrent();
  }

  /** Whether the atomic app publication remains the private committed incumbent. */
  isAdmitted(): boolean {
    return this.computationAuthority.isCurrent();
  }

  requireCurrent(): void {
    const validationScope = new ComputationReadValidationScope();
    this.computationAuthority.requireCurrent();
    this.currentEmission.project.inputGeneration.requireCurrent();
    this.currentEmission.preTemplate.evaluationGeneration.requireCurrent(validationScope);
    this.currentEmission.preTemplate.conventionToolingEvaluationGeneration.requireCurrent(validationScope);
    this.currentEmission.preTemplate.typeSystemGeneration.requireCurrent(validationScope);
    for (const read of this.directInputs) {
      const current = validationScope.validate(read);
      if (!current.isCurrent) throw computationReadCurrentnessError(read, current);
    }
    requireGenerationCurrentness(this.currentnessWitness);
  }

  get emission(): T {
    this.requireCurrent();
    return this.currentEmission;
  }

  /** Internal committed handoff; unlike the public emission it may be read while source inputs are temporarily stale. */
  readCommittedEmission(): T {
    this.computationAuthority.requireCurrent();
    return this.currentEmission;
  }
}

export class AureliaAppWorldProjectGeneration extends ProjectGeneration<AureliaAppWorldProjectEmission> {}
export class AureliaTemplateOwnershipGeneration extends ProjectGeneration<AureliaTemplateOwnershipEmission> {}
type CommittedProject = AureliaAppWorldProjectGeneration | AureliaTemplateOwnershipGeneration;

/** Current committed app generation at one project locus. */
export class AureliaAppWorldProjectAuthority {
  private generation: CommittedProject | null = null;

  constructor(
    readonly projectKey: string,
    private readonly lifecycle: ComputationLifecycleRegistry,
  ) {}

  current(): AureliaAppWorldProjectGeneration | null {
    const generation = this.committed();
    return generation?.isCurrent() === true ? generation : null;
  }

  /** Private committed incumbent retained across temporary input invalidity until replacement or retirement. */
  committed(): AureliaAppWorldProjectGeneration | null {
    const generation = this.admitted();
    return generation instanceof AureliaAppWorldProjectGeneration ? generation : null;
  }

  ownership(): AureliaTemplateOwnershipGeneration | null {
    const generation = this.admitted();
    return generation instanceof AureliaTemplateOwnershipGeneration ? generation : null;
  }

  admitted(): CommittedProject | null {
    if (this.generation?.isAdmitted() !== true) {
      this.generation = null;
    }
    return this.generation;
  }

  /** Release the exact retired graph immediately, even when no subsequent lookup occurs. */
  releaseRetired(generation: CommittedProject): void {
    if (this.generation === generation && !generation.isAdmitted()) {
      this.generation = null;
    }
  }

  accept(
    computationId: ComputationId,
    runSequence: number,
    candidate: AureliaAppWorldProjectEmission,
  ): AureliaAppWorldProjectGeneration {
    const { authority, inputs } = this.admission(computationId, runSequence, candidate.project.projectKey);
    return this.generation = new AureliaAppWorldProjectGeneration(authority, candidate.forCommittedGeneration(authority), inputs);
  }

  acceptOwnership(run: ComputationRun, candidate: AureliaTemplateOwnershipEmission): AureliaTemplateOwnershipGeneration {
    const { authority, inputs } = this.admission(run.computationId, run.runSequence, candidate.project.projectKey);
    return this.generation = new AureliaTemplateOwnershipGeneration(authority, candidate, inputs);
  }

  private admission(computationId: ComputationId, runSequence: number, projectKey: string) {
    const state = this.lifecycle.readState(computationId);
    if (state?.committedRunSequence !== runSequence) {
      throw new Error(`Cannot admit uncommitted app-analysis run ${computationId}@${runSequence}.`);
    }
    if (
      state.locus.kind !== 'aurelia-app-analysis'
      || state.locus.reconciliationKey !== this.projectKey
    ) {
      throw new Error(`App-analysis run ${computationId}@${runSequence} belongs to another project locus.`);
    }
    if (projectKey !== this.projectKey) {
      throw new Error(
        `Cannot admit app-analysis candidate for ${projectKey} at project ${this.projectKey}.`,
      );
    }
    const generationAuthority = this.lifecycle.admitCommittedGeneration(
      computationId,
      runSequence,
      'aurelia-app-analysis',
    );
    return {
      authority: generationAuthority,
      // Convention-paired HTML and other app-owned reads need not appear in
      // the evaluator or checker. Use this commit's sealed set, never all reads
      // that other consumers happen to register on the same input generation.
      inputs: state.reads.filter(read => read.domain === 'project-input'),
    };
  }
}

/** Prepared full-app candidate whose semantic incumbent remains current until this attempt commits. */
export class AureliaAppWorldProjectComputationAttempt {
  constructor(
    private readonly run: ComputationRun,
    private readonly authority: AureliaAppWorldProjectAuthority,
    private readonly afterCommitted: () => void,
    readonly locus: AureliaAppAnalysisLocus,
    readonly candidateEmission: AureliaAppWorldProjectEmission,
  ) {}

  get computationId(): ComputationId {
    return this.run.computationId;
  }

  get runSequence(): number {
    return this.run.runSequence;
  }

  commit(): AureliaAppWorldProjectComputationResult {
    return observeAppCommit(this.run, () => this.commitAndAccept());
  }

  /** Decline an unproved wider authoring selection without publishing a prefix. */
  discard(): void {
    this.run.abort();
  }

  private commitAndAccept(): AureliaAppWorldProjectComputationResult {
    const commit = this.run.commit();
    const committedGeneration = commit.state === ComputationCommitState.Committed
      ? this.authority.accept(
          this.run.computationId,
          this.run.runSequence,
          this.candidateEmission,
        )
      : null;
    if (committedGeneration != null) {
      // Program replacement precedes the atomic app replacement. Compact only after the latter has withdrawn or
      // refreshed every declaration record that could still structurally reference an old checker-source identity.
      this.afterCommitted();
    }
    return new AureliaAppWorldProjectComputationResult(
      this.locus,
      this.candidateEmission,
      commit,
      committedGeneration,
      committedGeneration ?? this.authority.current(),
    );
  }
}

/** Atomic app-analysis replacement outcome. */
export class AureliaAppWorldProjectComputationResult {
  constructor(
    readonly locus: AureliaAppAnalysisLocus,
    readonly candidateEmission: AureliaAppWorldProjectEmission,
    readonly commit: ComputationCommitResult,
    readonly committedGeneration: AureliaAppWorldProjectGeneration | null,
    readonly currentGeneration: AureliaAppWorldProjectGeneration | null,
  ) {}
}

/** Prepares and atomically publishes one complete Aurelia app-analysis generation. */
export class AureliaAppWorldProjectComputationService implements KernelStoreSidecarIndex {
  private readonly authoritiesByProjectKey = new Map<string, AureliaAppWorldProjectAuthority>();
  private readonly entrypointPreflights = new WeakMap<
    StaticProjectEvaluationGeneration<null>,
    SemanticApplicationEntrypointPreflightResult
  >();
  readonly key = 'aurelia-app-analysis-authorities';
  readonly summary = 'Current committed Aurelia compiler-ownership or complete app generations.';

  constructor(
    private readonly store: KernelStore,
    private readonly lifecycle: ComputationLifecycleRegistry,
    private readonly support: SemanticRuntimeSupport,
    private readonly projectEvaluations: StaticProjectEvaluationComputationService,
    private readonly typeSystemProjects: TypeSystemProjectComputationService,
  ) {
    store.registerSidecarIndex(this);
  }

  readEntryCount(): number {
    return [...this.authoritiesByProjectKey.values()]
      .filter((authority) => authority.admitted() != null)
      .length;
  }

  dispose(_context: KernelStoreDisposalContext): void {
    for (const [projectKey, authority] of this.authoritiesByProjectKey) {
      if (authority.admitted() == null) {
        this.authoritiesByProjectKey.delete(projectKey);
      }
    }
  }

  hasProductDetail(_productHandle: ProductHandle): boolean {
    return false;
  }

  authorityFor(projectKey: string): AureliaAppWorldProjectAuthority {
    let authority = this.authoritiesByProjectKey.get(projectKey);
    if (authority == null) {
      authority = new AureliaAppWorldProjectAuthority(projectKey, this.lifecycle);
      this.authoritiesByProjectKey.set(projectKey, authority);
    }
    return authority;
  }

  ownershipGenerations(): AureliaTemplateOwnershipGeneration[] {
    return [...this.authoritiesByProjectKey.values()].flatMap(authority => authority.ownership() ?? []);
  }

  retire(generation: CommittedProject): boolean {
    const retired = this.lifecycle.retireCommittedGeneration(generation.computationId, generation.runSequence);
    this.authoritiesByProjectKey.get(generation.projectKey)?.releaseRetired(generation);
    return retired;
  }

  /** Check before releasing revoked answers. A miss may lend the exact single-use
   * replacement proof to the immediately following full acquisition, never a successful validation. */
  requireSupportedApplicationEntrypoints(
    project: ProjectBootFrame,
    policy:
      | SemanticApplicationEntrypointPolicy
      | `${SemanticApplicationEntrypointPolicy}`
      | null
      | undefined,
    validationScope: ComputationReadValidationScope = new ComputationReadValidationScope(),
  ): object | undefined {
    project.requireCurrent();
    const normalizedPolicy = normalizeSemanticApplicationEntrypointPolicy(policy);
    if (normalizedPolicy === SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs) {
      return;
    }
    // Probe an incumbent before source-only reads can affect its input rebase. Never construct a replacement merely to
    // decide whether incumbent answer state is disposable.
    const currentProbe = this.projectEvaluations.hasCommittedGeneration(
      project.projectKey,
      aureliaAppProjectEvaluationProfile,
    )
      ? this.projectEvaluations.probeCurrent(
          project,
          aureliaAppProjectEvaluationProfile,
          validationScope,
        )
      : null;
    const current = currentProbe?.access ?? null;
    if (current != null) {
      requireSupportedSemanticApplicationEntrypoints(
        project.projectKey,
        this.readEntrypointPreflight(current.generation, () => current.readBaseline()),
        normalizedPolicy,
      );
      return;
    }
    try {
      requireSupportedSemanticApplicationEntrypoints(
        project.projectKey,
        this.readSourceEntrypointPreflight(project),
        normalizedPolicy,
      );
    } catch (error) {
      if (currentProbe?.replacementProof != null) {
        this.projectEvaluations.retireProbedIncumbent(
          project,
          aureliaAppProjectEvaluationProfile,
          currentProbe.replacementProof,
        );
      }
      this.projectEvaluations.retireStaleProject(project);
      throw error;
    }
    return currentProbe?.replacementProof ?? undefined;
  }

  prepare(
    project: ProjectBootFrame,
    options: AureliaAppWorldProjectOptions = {},
    replacementProof?: object,
  ): AureliaAppWorldProjectComputationAttempt {
    const { run, authority, locus, candidate } = this.prepareApplication(project, options, replacementProof);
    return new AureliaAppWorldProjectComputationAttempt(
      run, authority, () => this.typeSystemProjects.compactProgramSources(), locus, candidate,
    );
  }

  private prepareApplication(project: ProjectBootFrame, options: AureliaAppWorldProjectOptions, proof?: object) {
    try {
      return this.build(project, options, pass => pass.constructAndEmit(), proof);
    } catch (error) {
      if (!options.documentProjection || !(error instanceof NeedsObserverSources)) throw error;
      return this.build(project, { ...options, documentProjection: false }, pass => pass.constructAndEmit());
    }
  }

  publishCompilerProjection(
    project: ProjectBootFrame,
    options: AureliaAppWorldProjectOptions,
    projection: CompilerProjection,
  ): AureliaTemplateOwnershipGeneration | AureliaAppWorldProjectComputationResult {
    const { run, authority, locus, candidate } = this.build(project, options, pass => pass.constructCompilerProjection(projection));
    if (candidate instanceof AureliaAppWorldProjectEmission) {
      return new AureliaAppWorldProjectComputationAttempt(
        run, authority, () => this.typeSystemProjects.compactProgramSources(), locus, candidate,
      ).commit();
    }
    return observeAppCommit(run, () => {
      const commit = run.commit();
      if (commit.state !== ComputationCommitState.Committed) {
        throw computationCommitCurrentnessError(commit, `Ownership for ${project.projectKey} did not commit: ${commit.state}.`);
      }
      const generation = authority.acceptOwnership(run, candidate);
      this.typeSystemProjects.compactProgramSources();
      return { committedGeneration: generation };
    }).committedGeneration;
  }

  private build<T>(
    project: ProjectBootFrame,
    options: AureliaAppWorldProjectOptions,
    construct: (pass: AureliaAppWorldProjectPass) => T,
    replacementProof?: object,
  ) {
    project.requireCurrent();
    const { access: appEvaluationAccess, validationScope: evaluationScope } = this.acquireSupportedAppEvaluation(
      project,
      options.applicationEntrypointPolicy,
      replacementProof,
    );
    // The generation's cached preflight describes module evaluation only. An explicit activation adds
    // invocations to a private fork; check that exact overlay without poisoning the baseline for other callers.
    let nominatedEvaluation: StaticProjectEvaluationResult | undefined;
    if (options.nominatedEntry != null) {
      try {
        nominatedEvaluation = activateNominatedSemanticAppEntry(appEvaluationAccess.forkSession(), options.nominatedEntry);
        if (options.applicationEntrypointPolicy !== SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs) {
          requireSupportedSemanticApplicationEntrypoints(
            project.projectKey,
            readSemanticApplicationEntrypointPreflight(nominatedEvaluation),
            options.applicationEntrypointPolicy,
          );
        }
      } catch (error) {
        if (appEvaluationAccess.kind === StaticProjectEvaluationAcquisitionKind.Computed) {
          this.projectEvaluations.retire(appEvaluationAccess.generation);
        }
        throw error;
      }
    }
    // Explicit entry activation runs between acquisitions. Keep it outside the shared proof.
    const validationScope = nominatedEvaluation == null ? evaluationScope : new ComputationReadValidationScope();
    const conventionToolingEvaluationAccess = this.projectEvaluations.acquire(
      project,
      resourceConventionToolingEvaluationProfile,
      validationScope,
    );
    const typeSystemProjectAccess = this.typeSystemProjects.acquireForAppCandidate(
      project,
      appEvaluationAccess.generation,
      validationScope,
    );
    const appEvaluationProfile = appEvaluationAccess.readProfile();
    const conventionToolingEvaluationProfile = conventionToolingEvaluationAccess.readProfile();
    const locus = new AureliaAppAnalysisLocus(project.projectKey);
    const authority = this.authorityFor(project.projectKey);
    const previous = authority.admitted();
    const committedIncumbent = previous?.readCommittedEmission() ?? null;
    const nominatedEntryKey = options.nominatedEntry?.identityKey ?? null;
    const conventionTransformAdmissionsKey = resourceConventionTransformAdmissionsIdentityKey(
      options.conventionTransformAdmissions ?? [],
    );
    const incumbent = (
      (committedIncumbent?.preTemplate.nominatedEntry?.identityKey ?? null) === nominatedEntryKey
      && (this.support.buildCompilerTarget != null
        || committedIncumbent?.preTemplate.framework.profile === (options.frameworkProfile ?? project.projectConfiguration.frameworkProfile))
      && resourceConventionTransformAdmissionsIdentityKey(
        committedIncumbent?.preTemplate.conventionTransformAdmissions ?? [],
      ) === conventionTransformAdmissionsKey
    )
      ? committedIncumbent
      : null;
    let run = this.lifecycle.begin(locus);
    const attempt = (reuse: boolean) => {
      run.guardCurrent(project.inputGeneration.currentnessGuardKey, project.inputGeneration);
      const candidate = construct(new AureliaAppWorldProjectPass(
        this.store,
        run,
        project,
        this.support,
        appEvaluationAccess.generation,
        () => nominatedEvaluation ?? appEvaluationAccess.forkSession(),
        typeSystemProjectAccess.generation,
        typeSystemProjectAccess.typeSystem,
        conventionToolingEvaluationAccess,
        [
          appEvaluationProfile,
          conventionToolingEvaluationProfile,
        ],
        typeSystemProjectAccess.profile,
        [
          appEvaluationAccess.generation,
          conventionToolingEvaluationAccess.generation,
          typeSystemProjectAccess.generation,
        ],
        options,
        reuse && incumbent && previous instanceof AureliaAppWorldProjectGeneration ? previous.readCommittedEmission() : null,
        reuse && incumbent && previous instanceof AureliaTemplateOwnershipGeneration ? previous.readCommittedEmission() : null,
      ));
      return { run, authority, locus, candidate };
    };
    try {
      try {
        return attempt(true);
      } catch (error) {
        if (!(error instanceof NeedsFreshDeclarationPass) || nominatedEvaluation || !this.lifecycle.isLatestRun(run)) throw error;
        run.abort();
        project.requireCurrent();
        run = this.lifecycle.begin(locus);
        return attempt(false);
      }
    } catch (error) {
      run.abort();
      throw error;
    }
  }

  private readEntrypointPreflight(
    generation: StaticProjectEvaluationGeneration<null>,
    readEvaluation: () => StaticProjectEvaluationResult,
  ): SemanticApplicationEntrypointPreflightResult {
    const retained = this.entrypointPreflights.get(generation);
    if (retained != null) {
      return retained;
    }
    const computed = readSemanticApplicationEntrypointPreflight(readEvaluation());
    this.entrypointPreflights.set(generation, computed);
    return computed;
  }

  private acquireSupportedAppEvaluation(
    project: ProjectBootFrame,
    policy:
      | SemanticApplicationEntrypointPolicy
      | `${SemanticApplicationEntrypointPolicy}`
      | null
      | undefined,
    replacementProof?: object,
  ): { access: StaticProjectEvaluationAccess<null>; validationScope: ComputationReadValidationScope } {
    const normalizedPolicy = normalizeSemanticApplicationEntrypointPolicy(policy);
    let sourcePreflightRead = false;
    const hasIncumbent = this.projectEvaluations.hasCommittedGeneration(
      project.projectKey,
      aureliaAppProjectEvaluationProfile,
    );
    if (
      !hasIncumbent
      && normalizedPolicy !== SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs
    ) {
      requireSupportedSemanticApplicationEntrypoints(
        project.projectKey,
        this.readSourceEntrypointPreflight(project),
        normalizedPolicy,
      );
      sourcePreflightRead = true;
    }
    // An incumbent must be checked before the source-only guard changes the
    // observed inputs. Without one that guard already ran above (if required).
    // Only the failure of the earlier release probe can cross into this call.
    const probeScope = new ComputationReadValidationScope();
    const { access: current, replacementProof: failed } = replacementProof == null
      ? this.projectEvaluations.probeCurrent(project, aureliaAppProjectEvaluationProfile, probeScope)
      : { access: null, replacementProof };
    if (current != null) {
      if (normalizedPolicy !== SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs) {
        requireSupportedSemanticApplicationEntrypoints(
          project.projectKey,
          this.readEntrypointPreflight(current.generation, () => current.readBaseline()),
          normalizedPolicy,
        );
      }
      // The same synchronous acquisition of convention tooling and the checker
      // can use the shared ambient proof. Publication checks everything again.
      return { access: current, validationScope: probeScope };
    }
    if (
      !sourcePreflightRead
      && normalizedPolicy !== SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs
    ) {
      try {
        requireSupportedSemanticApplicationEntrypoints(
          project.projectKey,
          this.readSourceEntrypointPreflight(project),
          normalizedPolicy,
        );
      } catch (error) {
        if (failed != null) {
          this.projectEvaluations.retireProbedIncumbent(project, aureliaAppProjectEvaluationProfile, failed);
        }
        this.projectEvaluations.retireStaleProject(project);
        throw error;
      }
    }
    if (failed == null) {
      throw new Error('Static project-evaluation currentness probe returned no access or replacement proof.');
    }
    // A failed probe memoizes negative facts by locus. Never pass them to
    // the replacement. For a handed-off failure probeScope is still unused.
    const validationScope = replacementProof == null ? new ComputationReadValidationScope() : probeScope;
    const access = this.projectEvaluations.acquireReplacement(
      project,
      aureliaAppProjectEvaluationProfile,
      validationScope,
      failed,
    );
    if (normalizedPolicy !== SemanticApplicationEntrypointPolicy.AggregateIndependentGraphs) {
      try {
        requireSupportedSemanticApplicationEntrypoints(
          project.projectKey,
          this.readEntrypointPreflight(access.generation, () => access.readBaseline()),
          normalizedPolicy,
        );
      } catch (error) {
        if (access.kind === StaticProjectEvaluationAcquisitionKind.Computed) {
          this.projectEvaluations.retire(access.generation);
        }
        throw error;
      }
    }
    return { access, validationScope };
  }

  private readSourceEntrypointPreflight(
    project: ProjectBootFrame,
  ): SemanticApplicationEntrypointPreflightResult {
    // The source graph carries host reads whose currentness authorizes an early refusal. Rebuild this bounded preflight
    // instead of reusing detached cluster counts after an external pull-validated edit.
    return readSemanticApplicationEntrypointSourcePreflight(
      project,
      aureliaAppProjectEvaluationProfile.prepare().options.moduleResolutionPolicy!,
    );
  }
}
