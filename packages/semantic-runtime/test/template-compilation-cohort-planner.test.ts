import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { AureliaAppWorldEmission } from '../src/configuration/app-world-composer.js';
import {
  type KernelPublicationWriterId,
  StagedKernelPublicationContext,
} from '../src/kernel/publication.js';
import type { ProductDetailSlot } from '../src/kernel/product-details.js';
import type { ProductHandle } from '../src/kernel/handles.js';
import {
  KernelReadProjectionRevision,
  type KernelStore,
} from '../src/kernel/store.js';
import type {
  MaterializationOwnerHandle,
  MaterializationRecord,
} from '../src/kernel/materialization.js';
import {
  TemplateCompilerReadObservation,
  TemplateCompilerReadView,
  TemplateCompilerWorldAuthority,
} from '../src/template/compiler-read-view.js';
import { TemplateResourceVisibilityKind } from '../src/template/compiler-world-reference.js';
import { TemplateCompilerWorldMaterializer } from '../src/template/compiler-world-materializer.js';
import {
  TemplateCompilationAdmissionOriginKind,
  TemplateCompilationCohortKind,
  TemplateCompilationCohortProjectPlan,
  TemplateCompilationOwnerPlan,
} from '../src/template/template-compilation-cohort.js';
import {
  TemplateCompilationCohortPlanner,
  TemplateCompilationCohortPlanningPhase,
  TemplateCompilationCohortPlanningRequest,
} from '../src/template/template-compilation-cohort-planner.js';
import { TemplateTypeSystemOverlayBuilder } from '../src/template/template-type-system-overlay.js';

describe('template compilation cohort planning', () => {
  test('selects an owning library component’s declared dependency ahead of an unrelated same-named resource', async () => {
    const root = fixturePath('template-completion-member-metadata');
    const files = new Map([
      [path.join(root, 'src/main.ts'), 'export { App } from "./app";'],
      [path.join(root, 'src/app.ts'), [
        "import {customElement} from 'aurelia'; import template from './app.html';",
        "@customElement({name:'same-chip',template:'<span></span>'}) export class OtherChip {}",
        "@customElement({name:'same-chip',template:'<i></i>',bindables:['beta']}) export class SelectedChip {}",
        "@customElement({name:'app',template,dependencies:[SelectedChip]}) export class App { title = 'hello'; }",
      ].join('\n')],
      [path.join(root, 'src/app.html'), '<same-chip beta.bind="title"></same-chip>'],
    ]);
    const runtime = await createSemanticRuntime({ workspaceRoot: root,
      projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
        readFile: file => files.get(path.resolve(file)), fileExists: file => files.has(path.resolve(file)) || undefined,
      })),
    });
    try {
      const app = await runtime.openApp({ sourceFilePath: path.join(root, 'src/app.html'), includeAuthoringTemplates: true });
      const cohort = owner(app.emission.templates.cohortPlan, 'app').cohorts[0]!;
      const selected = cohort.parentCompilerWorld.resourceResolver.el('same-chip');
      const expected = app.emission.resourceIndex.entries.find(row => row.definition.target.localName === 'SelectedChip')!.definition;
      expect(cohort.kind).toBe(TemplateCompilationCohortKind.Authoring);
      expect(selected?.definitionProductHandle).toBe(expected.productHandle);
    } finally {
      runtime.retireWorkspaceIncarnation();
    }
  });

  test('infers generated slots from each concrete parent binding and preserves the definition-wide union', async () => {
    const runtime = await createSemanticRuntime({ workspaceRoot: fixturePath('template-local-template-semantics') });
    try {
      const app = await runtime.openApp({ analysisDepth: 'binding-observation', templateAnalysisBreadth: 'app-aggregate' });
      const owner = app.emission.templates.resources.find(r => r.compilation.definition.name === 'template-local-template-semantics-app')!;
      const local = app.emission.templates.resources.find(r => r.compilation.definition.name === 'mode-panel')!;
      const scopes = owner.runtimeAnalysis.scopes.readScopes();
      const concrete = owner.runtimeAnalysis.runtimeRendering.controllers.filter(controller => controller.name === 'mode-panel').map(controller =>
        scopes.find(scope => scope.productHandle === controller.readScopeReference()?.productHandle)!);
      expect(concrete.map(scope => scope.lookup('mixedValue').slot?.targetType?.display).sort()).toEqual(['number', 'string']);
      expect(concrete.every(scope => scope.lookup('fromViewValue').slot?.targetType == null)).toBe(true);
      expect(local.runtimeAnalysis.scopes.rootScope.lookup('mixedValue').slot?.targetType?.display).toBe('string | number');
    } finally {
      runtime.retireWorkspaceIncarnation();
    }
  });
  test('selects source-filtered authoring owners from the staged app generation', async () => {
    const fixtureRoot = fixturePath('resource-metadata-errors');
    const sourceFile = path.join(fixtureRoot, 'src/resource-metadata-errors-app.ts');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:template-compilation-cohort-plan:staged-authoring-source',
    });
    const app = await runtime.openApp({
      includeAuthoringTemplates: true,
      authoringTemplateSourceFiles: [sourceFile],
    });

    expect(owner(app.emission.templates.cohortPlan, 'containerless-slot-conflict').cohorts.map((cohort) => cohort.kind))
      .toEqual([TemplateCompilationCohortKind.Authoring]);
    const slotConflict = app.emission.templates.authoringResources.find((resource) =>
      resource.compilation.definition.name === 'containerless-slot-conflict'
    );
    expect(slotConflict?.compilation.compiledTemplate.issues.map((issue) => issue.frameworkErrorCode))
      .toContain('AUR0717');
  }, 30_000);

  test('partitions routeable owners by app-root context and retains every admission origin', async () => {
    const fixtureRoot = fixturePath('router-configuration-root-ownership');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:template-compilation-cohort-plan:route-ownership',
    });
    const app = await runtime.openApp({ includeAuthoringTemplates: true });
    const plan = app.emission.templates.cohortPlan;
    const rootNames = new Map(plan.appRootCompilerWorlds.map((world) => [
      world.world.appRoot?.productHandle ?? '',
      world.resourceScope.resources.find((resource) =>
        resource.visibilityKind === TemplateResourceVisibilityKind.AppRoot
      )?.name ?? '',
    ]));

    expect(appCohortRootNames(plan, rootNames, 'first-child')).toEqual(['first-router-root']);
    expect(appCohortRootNames(plan, rootNames, 'shared-child')).toEqual([
      'shared-router-root',
      'shared-router-root',
    ]);
    expect(appCohortRootNames(plan, rootNames, 'registry-child')).toEqual(['registry-router-root']);
    expect(appCohortRootNames(plan, rootNames, 'duplicate-child')).toEqual([]);
    expect(owner(plan, 'duplicate-child').cohorts.map((cohort) => cohort.kind))
      .toEqual([TemplateCompilationCohortKind.Authoring]);

    for (const ownerPlan of plan.ownerPlans) {
      for (const cohort of ownerPlan.cohorts) {
        const ownerResource = cohort.parentCompilerWorld.resourceScope.resources.find((resource) =>
          resource.definitionProductHandle === ownerPlan.definition.productHandle
        ) ?? null;
        expect(ownerResource).not.toBeNull();
        const readView = new TemplateCompilerReadView(
          runtime.workspace.store,
          TemplateCompilerWorldAuthority.fixed(cohort.parentCompilerWorld),
        );
        expect(readView.templateOwnerResource(ownerPlan.definition)).toBe(ownerResource);
      }
    }

    const firstChildPlan = owner(plan, 'first-child');
    expect(firstChildPlan.cohorts).toHaveLength(1);
    const firstChildWorld = firstChildPlan.cohorts[0]!.parentCompilerWorld;
    const firstChildOwner = firstChildWorld.resourceScope.resources.find((resource) =>
      resource.definitionProductHandle === firstChildPlan.definition.productHandle
    ) ?? null;
    expect(firstChildOwner).not.toBeNull();
    expect(firstChildWorld.resourceScope.lookups.some((lookup) =>
      lookup.winner.definitionProductHandle === firstChildPlan.definition.productHandle
    )).toBe(true);
    expect(plan.appRootCompilerWorlds.some(world => world.resourceScope.lookups.some(lookup =>
      lookup.winner.definitionProductHandle === firstChildPlan.definition.productHandle))).toBe(false);
    const firstChildCompilation = app.emission.templates.resources.find((resource) =>
      resource.compilation.definition.productHandle === firstChildPlan.definition.productHandle
    ) ?? null;
    expect(firstChildCompilation).not.toBeNull();
    expect(firstChildCompilation?.compilation.compiledTemplate.issues.some((issue) =>
      issue.frameworkErrorCode === 'AUR0717'
    )).toBe(false);

    expect(originKinds(plan, 'first-router-root')).toEqual(expect.arrayContaining([
      TemplateCompilationAdmissionOriginKind.AppVisibility,
      TemplateCompilationAdmissionOriginKind.RouteComponent,
    ]));
    expect(originKinds(plan, 'first-child')).toEqual([
      TemplateCompilationAdmissionOriginKind.RouteComponent,
    ]);
    expect(originKinds(plan, 'shared-child')).toEqual([
      TemplateCompilationAdmissionOriginKind.RouteComponent,
      TemplateCompilationAdmissionOriginKind.RouteComponent,
    ]);

    const reorderedAppWorld = new AureliaAppWorldEmission(
      app.emission.appWorld.configuration,
      app.emission.appWorld.diWorld,
      app.emission.appWorld.containerChainFacts,
      app.emission.appWorld.configuredSyntax,
      app.emission.appWorld.configuredResources,
      app.emission.appWorld.configuredRenderers,
      app.emission.appWorld.frameworkServiceCustomizations,
      app.emission.appWorld.resourceCallableBindings,
      [...app.emission.appWorld.compilerWorlds].reverse(),
    );
    const committedRecordCount = runtime.workspace.store.readAllRecords().length;
    const appGeneration = runtime.appAnalysisComputations.authorityFor(app.project.projectKey).current();
    expect(appGeneration).not.toBeNull();
    if (appGeneration == null) {
      throw new Error('Expected a current app-analysis generation.');
    }
    const currentComputation = runtime.computationLifecycle.readState(appGeneration.computationId);
    expect(currentComputation).not.toBeNull();
    if (currentComputation == null) {
      throw new Error('Expected a current app-analysis computation.');
    }
    const projectionWriter = 'test:reordered-cohort-plan' as KernelPublicationWriterId;
    const projection = new StagedKernelPublicationContext(
      runtime.workspace.store,
      currentComputation.publication,
      projectionWriter,
    );
    const compilerWorlds = new TemplateCompilerWorldMaterializer(projection);
    for (const world of reorderedAppWorld.compilerWorlds) {
      compilerWorlds.publish(`test-replay:${world.world.productHandle}`, world);
    }
    const planner = new TemplateCompilationCohortPlanner(
      runtime.workspace.store,
      projection,
      runtime.frameworkSupport,
    );
    const request = new TemplateCompilationCohortPlanningRequest(
      app.project.projectKey,
      reorderedAppWorld,
      app.emission.typeSystem,
      app.emission.resourceIndex,
      app.emission.routeContexts,
      true,
      [],
      null,
      {
        measure<TValue>(_phase: TemplateCompilationCohortPlanningPhase, read: () => TValue): TValue {
          return read();
        },
      },
    );
    const base = planner.plan({ ...request, includeAuthoringTemplates: false });
    expect(base.ownerPlans.some(row => row.definition.name === 'duplicate-child')).toBe(false);
    const capped = planner.supplementAuthoring(base, { ...request, authoringTemplateLimit: 0 });
    expect(capped.authoringCompilerWorld).toBeNull();
    expect(capped.budgetOmittedTemplateSources).toHaveLength(base.omittedAuthoringDefinitions);
    expect(() => planner.supplementAuthoring(capped, request)).toThrow(/app-only/);
    expect(() => planner.supplementAuthoring(base, { ...request, appWorld: app.emission.appWorld }))
      .toThrow(/current compiler world/);
    const reorderedPlan = planner.supplementAuthoring(base, request);
    expect(planOccurrenceKeys(reorderedPlan)).toEqual(planOccurrenceKeys(plan));
    expect(owner(reorderedPlan, 'shared-child')).toBe(owner(base, 'shared-child'));
    expect(reorderedPlan.omittedAuthoringDefinitions).toBe(0);
    expect(() => planner.supplementAuthoring(reorderedPlan, request)).toThrow(/app-only/);
    expect(base.ownerPlans.some(row => row.definition.name === 'duplicate-child')).toBe(false);
    expect(projection.hasStagedActivityFrom(projectionWriter)).toBe(true);
    expect(runtime.workspace.store.readAllRecords()).toHaveLength(committedRecordCount);

    const overlayBuilder = new TemplateTypeSystemOverlayBuilder(
      runtime.workspace.store,
      app.emission.project,
      app.emission.typeSystem,
    );
    const overlayFileNames = [
      ...app.emission.templates.resources,
      ...app.emission.templates.authoringResources,
    ].flatMap((resource) => {
      const overlaySource = overlayBuilder.build(resource).overlaySource;
      return overlaySource == null ? [] : [overlaySource.fileName];
    });
    expect(new Set(overlayFileNames).size).toBe(overlayFileNames.length);
  }, 30_000);

  test('shares compiler-scope closure validation until the kernel projection revision advances', async () => {
    const fixtureRoot = fixturePath('router-configuration-root-ownership');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:template-compiler-read-shared-validation',
    });
    const app = await runtime.openApp({ includeAuthoringTemplates: true });
    const world = owner(app.emission.templates.cohortPlan, 'first-child').cohorts[0]?.parentCompilerWorld ?? null;
    expect(world).not.toBeNull();
    if (world == null) {
      throw new Error('Expected a compiler world for first-child.');
    }

    const observedStore = new CountingTemplateCompilerReadStore(runtime.workspace.store);
    const observedView = new TemplateCompilerReadView(
      observedStore,
      TemplateCompilerWorldAuthority.fixed(world),
    );
    observedView.element('first-child');
    observedView.resolveResources();
    const reads = observedView.readAll();
    expect(reads.length).toBeGreaterThan(1);
    expect(observedStore.ownerReadCount).toBeGreaterThan(0);

    const currentStore = new CountingTemplateCompilerReadStore(runtime.workspace.store);
    const rebase = TemplateCompilerReadObservation.createRebaser(
      currentStore,
      TemplateCompilerWorldAuthority.fixed(world),
    );
    const rebased = reads.map((read) => rebase(read));
    expect(rebased.every((read) => read != null)).toBe(true);
    const readsPerSnapshot = currentStore.ownerReadCount;
    expect(readsPerSnapshot).toBeGreaterThan(0);

    for (const read of rebased) {
      expect(read?.validate().isCurrent).toBe(true);
    }
    expect(currentStore.ownerReadCount).toBe(readsPerSnapshot);

    currentStore.advanceCandidateRevision();
    for (const read of rebased) {
      expect(read?.validate().isCurrent).toBe(true);
    }
    expect(currentStore.ownerReadCount).toBe(readsPerSnapshot * 2);
  }, 30_000);

  test('indexes immutable owner plans and rejects duplicate owner or cohort identities', async () => {
    const fixtureRoot = fixturePath('router-configuration-root-ownership');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:template-compilation-cohort-plan:current-authority',
    });
    const app = await runtime.openApp({ includeAuthoringTemplates: true });
    const currentPlan = app.emission.templates.cohortPlan;
    const sharedChild = owner(currentPlan, 'shared-child');
    expect(sharedChild.cohorts).toHaveLength(2);
    expect(() => new TemplateCompilationOwnerPlan(
      sharedChild.definition,
      [sharedChild.cohorts[0]!, sharedChild.cohorts[0]!],
    )).toThrow(/duplicate cohort/u);
    expect(() => new TemplateCompilationCohortProjectPlan(
      currentPlan.projectKey,
      currentPlan.appRootCompilerWorlds,
      [sharedChild, sharedChild],
      currentPlan.authoringCompilerWorld,
      currentPlan.omittedAuthoringDefinitions,
      currentPlan.budgetOmittedTemplateSources,
    )).toThrow(/duplicate owner/u);

    const retainedCohortPlan = sharedChild.cohorts[0]!;
    const retainedSharedChild = new TemplateCompilationOwnerPlan(
      sharedChild.definition,
      [retainedCohortPlan],
    );
    const retainedPlan = new TemplateCompilationCohortProjectPlan(
      currentPlan.projectKey,
      [...currentPlan.appRootCompilerWorlds].reverse(),
      currentPlan.ownerPlans.map((candidate) =>
        candidate.ownerHandle === sharedChild.ownerHandle ? retainedSharedChild : candidate
      ),
      currentPlan.authoringCompilerWorld,
      currentPlan.omittedAuthoringDefinitions,
      currentPlan.budgetOmittedTemplateSources,
    );

    expect(owner(retainedPlan, 'shared-child').cohorts).toEqual([retainedCohortPlan]);
    const removedCohort = sharedChild.cohorts.find((cohort) => cohort.key !== retainedCohortPlan.key)!;
    expect(owner(retainedPlan, 'shared-child').cohorts).not.toContain(removedCohort);
    expect(sharedChild.cohorts).toContain(removedCohort);
  }, 30_000);
});

class CountingTemplateCompilerReadStore {
  private candidateMutationOrdinal = 0;
  ownerReadCount = 0;

  constructor(private readonly store: KernelStore) {}

  readProjectionRevision(): KernelReadProjectionRevision {
    const committed = this.store.readProjectionRevision();
    return new KernelReadProjectionRevision(
      this,
      committed.committedMutationOrdinal,
      this.candidateMutationOrdinal,
    );
  }

  readMaterializationsByOwner(ownerHandle: MaterializationOwnerHandle): readonly MaterializationRecord[] {
    this.ownerReadCount += 1;
    return this.store.readMaterializationsByOwner(ownerHandle);
  }

  readProductDetail<TDetail>(slot: ProductDetailSlot<TDetail>, productHandle: ProductHandle): TDetail | null {
    return this.store.readProductDetail(slot, productHandle);
  }

  advanceCandidateRevision(): void {
    this.candidateMutationOrdinal += 1;
  }
}

function fixturePath(name: string): string {
  const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  return path.join(packageRoot, 'fixtures/pressure', name);
}

function owner(
  plan: TemplateCompilationCohortProjectPlan,
  name: string,
): TemplateCompilationOwnerPlan {
  const result = plan.ownerPlans.find((candidate) => candidate.definition.name === name);
  if (result == null) {
    throw new Error(`Expected template cohort owner ${name}.`);
  }
  return result;
}

function appCohortRootNames(
  plan: TemplateCompilationCohortProjectPlan,
  roots: ReadonlyMap<string, string>,
  ownerName: string,
): readonly string[] {
  return owner(plan, ownerName).cohorts.flatMap((cohort) => {
    if (cohort.kind !== TemplateCompilationCohortKind.App) {
      return [];
    }
    const appRoot = cohort.parentCompilerWorld.world.appRoot?.productHandle ?? '';
    return [roots.get(appRoot) ?? ''];
  });
}

function originKinds(
  plan: TemplateCompilationCohortProjectPlan,
  ownerName: string,
): readonly TemplateCompilationAdmissionOriginKind[] {
  return owner(plan, ownerName).cohorts.flatMap((cohort) => cohort.admissions.map((origin) => origin.kind));
}

function planOccurrenceKeys(
  plan: TemplateCompilationCohortProjectPlan,
): readonly string[] {
  return plan.ownerPlans.flatMap((ownerPlan) => ownerPlan.cohorts.map((cohort) => [
    ownerPlan.ownerHandle,
    cohort.key,
    cohort.parentCompilerWorld.resourceScope.identityHandle,
  ].join('|'))).sort();
}
