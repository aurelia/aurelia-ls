import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticAppQueryKind, SemanticRuntimeDetail } from '../src/api/contracts.js';
import {
  SEMANTIC_RUNTIME_ANALYSIS_CURRENTNESS_ERROR_CODE,
  SemanticRuntimeAnalysisCurrentnessError,
} from '../src/kernel/analysis-currentness.js';
import { ComputationCommitState } from '../src/kernel/computation-lifecycle.js';
import { GenerationCurrentnessChangedError } from '../src/kernel/generation-authority.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
} from '../src/kernel/project-input.js';
import { ResourceDiKeyIdentity } from '../src/kernel/identity.js';
import { SourceFileAddress } from '../src/kernel/address.js';
import { EvidenceRecord } from '../src/kernel/evidence.js';
import { ProvenanceRecord } from '../src/kernel/provenance.js';
import { ObservationProductDetails } from '../src/observation/product-details.js';
import { RuntimeOperationRealization } from '../src/runtime-expression/runtime-operation.js';
import { TemplateProductDetails } from '../src/template/product-details.js';
import { StaticProjectEvaluationAcquisitionKind } from '../src/evaluation/project-evaluation.js';
import { readTypeSystemProjectDiagnostics } from '../src/type-system/diagnostics.js';
import { TypeSystemProjectBuilder } from '../src/type-system/project.js';
import { TypeSystemProjectAcquisitionKind } from '../src/type-system/project-computation.js';
import { TemplateTypeSystemOverlayBuilder } from '../src/template/template-type-system-overlay.js';

class MutableSourceOverlay {
  private readonly sourceTextByFileName = new Map<string, string>();

  write(fileName: string, sourceText: string): void {
    this.sourceTextByFileName.set(path.resolve(fileName), sourceText);
  }

  clear(fileName: string): void {
    this.sourceTextByFileName.delete(path.resolve(fileName));
  }

  readFile(fileName: string): string | undefined {
    return this.sourceTextByFileName.get(path.resolve(fileName));
  }

  fileExists(fileName: string): boolean | undefined {
    return this.sourceTextByFileName.has(path.resolve(fileName)) ? true : undefined;
  }
}

describe('app analysis computation', () => {
  test('rejects duplicate explicit project keys before boot can merge their input authority', async () => {
    const pressureRoot = path.resolve(fileURLToPath(new URL('../fixtures/pressure', import.meta.url)));
    await expect(createSemanticRuntime({
      workspaceRoot: pressureRoot,
      storeKey: 'contract:duplicate-project-key',
      projects: [
        { projectKey: 'duplicate', rootDir: 'template-completion-member-metadata' },
        { projectKey: 'duplicate', rootDir: 'au-compose-dynamic-composition' },
      ],
    })).rejects.toThrow(/duplicate project key 'duplicate'/);
  });

  test('publishes one complete app candidate atomically and invalidates every retained facade on replacement', async () => {
    const fixtureRoot = pressureFixtureRoot('au-compose-dynamic-composition');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-atomic-publication',
    });
    const incumbent = await runtime.openApp({ analysisDepth: 'runtime-topology' });
    const projectKey = incumbent.project.projectKey;
    const incumbentGeneration = runtime.appAnalysisComputations.authorityFor(projectKey).committed();
    expect(incumbentGeneration).not.toBeNull();
    if (incumbentGeneration == null) {
      throw new Error('Expected the incumbent app generation to be committed.');
    }
    const retainedExpressionWorld = incumbent.emission.templates.expressionWorld;
    const retainedInquiryWorld = retainedExpressionWorld.freshInquiryGeneration();
    const retainedAsk = incumbent.ask.bind(incumbent);
    const baselineResource = incumbent.emission.templates.resources[0];
    const baselineSource = baselineResource?.compilation.unit.templateSource ?? null;
    expect(baselineSource).not.toBeNull();
    if (baselineResource == null || baselineSource == null) {
      throw new Error('Expected the fixture to publish a baseline template source.');
    }

    const store = runtime.workspace.store;
    const committedRecordHandles = new Set(store.readAllRecords().map((record) => record.handle));
    const attempt = runtime.appAnalysisComputations.prepare(incumbent.project, {
      analysisDepth: 'binding-observation',
    });
    const candidate = attempt.candidateEmission;
    const candidateResource = candidate.templates.resources.find(
      (resource) => resource.localKey === baselineResource.localKey,
    );
    const candidateSource = candidateResource?.compilation.unit.templateSource ?? null;
    const candidateDataFlow = candidate.templates.resources
      .flatMap((resource) => resource.runtimeAnalysis.bindingDataFlow.dataFlows)[0] ?? null;
    expect(candidateSource).not.toBeNull();
    expect(candidateDataFlow).not.toBeNull();
    if (candidateSource == null || candidateDataFlow == null) {
      throw new Error('Expected the deeper candidate to stage template-source and data-flow details.');
    }
    const candidatePublication = candidate.templates.expressionWorld.projector.publication;

    const supportRecordsPublishedDuringCandidate = store.readAllRecords()
      .filter((record) => !committedRecordHandles.has(record.handle));
    expect(supportRecordsPublishedDuringCandidate.every((record) =>
      record instanceof SourceFileAddress
        ? record.workspaceKey === runtime.workspace.semanticWorkspaceKey
        : record instanceof EvidenceRecord || record instanceof ProvenanceRecord
    )).toBe(true);
    expect(store.read(candidateDataFlow.productHandle)).toBeNull();
    expect(store.productDetails.read(
      ObservationProductDetails.RuntimeBindingDataFlow,
      candidateDataFlow.productHandle,
    )).toBeNull();
    expect(candidatePublication.readProductDetail(
      ObservationProductDetails.RuntimeBindingDataFlow,
      candidateDataFlow.productHandle,
    )).toBe(candidateDataFlow);
    expect(store.productDetails.read(TemplateProductDetails.Source, baselineSource.productHandle)).toBe(baselineSource);
    expect(candidatePublication.readProductDetail(
      TemplateProductDetails.Source,
      candidateSource.productHandle,
    )).toBe(candidateSource);
    expect(incumbent.isCurrent()).toBe(true);

    const replacement = attempt.commit();
    const generation = replacement.committedGeneration;
    expect(replacement.commit.state).toBe(ComputationCommitState.Committed);
    expect(generation).not.toBeNull();
    if (generation == null) {
      throw new Error('Expected the full-app replacement to commit.');
    }
    expect(store.productDetails.read(
      ObservationProductDetails.RuntimeBindingDataFlow,
      candidateDataFlow.productHandle,
    )).toBe(candidateDataFlow);
    expect(store.productDetails.read(TemplateProductDetails.Source, candidateSource.productHandle)).toBe(candidateSource);
    expect(generation.emission.templates.expressionWorld.projector.publication.isCurrent()).toBe(true);
    expect(incumbent.isCurrent()).toBe(false);
    const incumbentInvalidGenerationKeys = [
      `computation-generation:${incumbentGeneration.computationId}`,
    ];
    expectGenerationCurrentnessChanged(() => incumbent.emission, incumbentInvalidGenerationKeys);
    expectGenerationCurrentnessChanged(() => incumbent.queryClaims, incumbentInvalidGenerationKeys);
    expectGenerationCurrentnessChanged(
      () => retainedAsk({ kind: SemanticAppQueryKind.TemplateCompilations }),
      incumbentInvalidGenerationKeys,
    );
    expectGenerationCurrentnessChanged(() => retainedExpressionWorld.evaluator(), incumbentInvalidGenerationKeys);
    expectGenerationCurrentnessChanged(() => retainedInquiryWorld.evaluator(), incumbentInvalidGenerationKeys);
    expect(runtime.appAnalysisComputations.retire(generation)).toBe(true);
    expect(runtime.appAnalysisComputations.authorityFor(projectKey).current()).toBeNull();
  }, 60_000);

  test('keeps the incumbent intact when source validation rejects a candidate and when an older run loses', async () => {
    const fixtureRoot = pressureFixtureRoot('au-compose-dynamic-composition');
    const sourceOverlay = new MutableSourceOverlay();
    const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost(sourceOverlay),
    );
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-rejection',
      projectInputAuthority,
    });
    const incumbent = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const service = runtime.appAnalysisComputations;
    const incumbentGeneration = service.authorityFor(incumbent.project.projectKey).current();
    expect(incumbentGeneration).not.toBeNull();

    const racedAttempt = service.prepare(incumbent.project, { analysisDepth: 'runtime-topology' });
    const racedFileName = path.join(fixtureRoot, 'src/compose-dashboard-app.html');
    const racedSourceText = readFileSync(racedFileName, 'utf8');
    sourceOverlay.write(racedFileName, `${racedSourceText}\n<!-- raced -->`);
    const raced = racedAttempt.commit();
    expect(raced.commit.state).toBe(ComputationCommitState.RejectedInputsChanged);
    expect(raced.commit.transition.invalidReads).toContainEqual(expect.objectContaining({
      domain: 'project-input',
      changedFacets: ['file-content'],
    }));
    const authority = service.authorityFor(incumbent.project.projectKey);
    expect(authority.committed()?.key).toBe(incumbentGeneration?.key);
    expect(authority.current()).toBeNull();
    expect(incumbent.isCurrent()).toBe(false);
    sourceOverlay.clear(racedFileName);
    expect(authority.current()?.key).toBe(incumbentGeneration?.key);
    expect(incumbent.isCurrent()).toBe(true);
    expect(incumbent.emission.templates.resources.length).toBeGreaterThan(0);

    const olderAttempt = service.prepare(incumbent.project, { analysisDepth: 'runtime-topology' });
    const winningAttempt = service.prepare(incumbent.project, { analysisDepth: 'binding-observation' });
    const winning = winningAttempt.commit();
    const winningGeneration = winning.committedGeneration;
    expect(winning.commit.state).toBe(ComputationCommitState.Committed);
    expect(winningGeneration).not.toBeNull();
    expect(olderAttempt.commit().commit.state).toBe(ComputationCommitState.RejectedSuperseded);
    expect(service.authorityFor(incumbent.project.projectKey).current()).toBe(winningGeneration);
    expect(incumbent.isCurrent()).toBe(false);

    if (winningGeneration == null) {
      throw new Error('Expected the winning app generation to become current.');
    }
    const ownedSource = winningGeneration.emission.templates.resources[0]?.compilation.unit.templateSource ?? null;
    expect(ownedSource).not.toBeNull();
    if (ownedSource == null) {
      throw new Error('Expected the winning generation to own a template source.');
    }
    expect(runtime.workspace.store.read(ownedSource.productHandle)).not.toBeNull();
    expect(service.retire(winningGeneration)).toBe(true);
    expect(runtime.workspace.store.read(ownedSource.productHandle)).toBeNull();
    expect(service.authorityFor(incumbent.project.projectKey).current()).toBeNull();
    expect(winningGeneration.isCurrent()).toBe(false);
    expectGenerationCurrentnessChanged(
      () => winningGeneration.emission,
      [`computation-generation:${winningGeneration.computationId}`],
    );
    expect(service.retire(winningGeneration)).toBe(false);
  }, 90_000);

  test('pins runtime caches to project-input generations and rejects retained objects after an input event', async () => {
    const fixtureRoot = pressureFixtureRoot('template-completion-member-metadata');
    const projectInputAuthority = new SemanticRuntimeProjectInputAuthority();
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-project-input-generation',
      projectInputAuthority,
    });
    const first = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const retainedAsk = first.ask.bind(first);
    expect(first.isCurrent()).toBe(true);

    const firstGeneration = runtime.appAnalysisComputations
      .authorityFor(first.project.projectKey)
      .committed();
    expect(firstGeneration).not.toBeNull();
    const typeSystemGeneration = firstGeneration?.readCommittedEmission().preTemplate.typeSystemGeneration;
    if (typeSystemGeneration == null) {
      throw new Error('Expected a committed app generation with a TypeScript dependency generation.');
    }
    const validateTypeSystemGeneration = typeSystemGeneration.validate.bind(typeSystemGeneration);
    let advancedDuringValidation = false;
    const validationSpy = vi.spyOn(typeSystemGeneration, 'validate').mockImplementation((scope) => {
      const validation = validateTypeSystemGeneration(scope);
      if (!advancedDuringValidation) {
        advancedDuringValidation = true;
        projectInputAuthority.advance();
      }
      return validation;
    });
    expect(first.isCurrent()).toBe(false);
    expect(advancedDuringValidation).toBe(true);
    validationSpy.mockRestore();
    const invalidProjectInputGenerationKeys = [`project-input-generation:${first.project.projectKey}`];
    expectGenerationCurrentnessChanged(() => first.emission, invalidProjectInputGenerationKeys);
    expectGenerationCurrentnessChanged(
      () => retainedAsk({ kind: SemanticAppQueryKind.TemplateCompilations }),
      invalidProjectInputGenerationKeys,
    );

    const second = await runtime.openApp({ analysisDepth: 'binding-observation' });
    expect(second).not.toBe(first);
    expect(second.project.inputGeneration.revision).not.toBe(first.project.inputGeneration.revision);
    expect(second.isCurrent()).toBe(true);
    expect(second.emission.profile.evaluationAcquisitions).toEqual([
      expect.objectContaining({ kind: StaticProjectEvaluationAcquisitionKind.Reused }),
      expect.objectContaining({ kind: StaticProjectEvaluationAcquisitionKind.Reused }),
    ]);
    expect(runtime.analysisCacheOverview().value?.cachedAppCount).toBe(1);

    const beforeClear = runtime.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    const clear = runtime.clearAnalysisCache().value;
    const afterClear = runtime.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    expect(clear).not.toBeNull();
    if (clear == null) {
      throw new Error('Expected analysis-cache clear telemetry.');
    }
    expect(clear.disposedKernelRecords).toBe(beforeClear.totalRecords - afterClear.totalRecords);
    expect(clear.disposedProductDetails).toBe(beforeClear.productDetails - afterClear.productDetails);
    expect(clear.disposedHotDetails).toBe(beforeClear.hotDetails - afterClear.hotDetails);
    expect(clear.disposedKernelHandleCharacters).toBe(beforeClear.handleCharacters - afterClear.handleCharacters);
    expect(clear.remainingCachedApps).toBe(0);
    expect(afterClear.totalRecords).toBeGreaterThan(0);
    expect(second.isCurrent()).toBe(false);
  }, 60_000);

  test('reuses an exact checker across input events and rebuilds it after a TypeScript edit', async () => {
    const fixtureRoot = pressureFixtureRoot('typescript-program-fidelity-node-types');
    const sourceOverlay = new MutableSourceOverlay();
    const mainFileName = path.join(fixtureRoot, 'src/main.ts');
    sourceOverlay.write(path.join(fixtureRoot, 'package.json'), JSON.stringify({ type: 'module' }));
    sourceOverlay.write(mainFileName, `import './missing';\n${readFileSync(mainFileName, 'utf8')}`);
    const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost(sourceOverlay),
    );
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-typescript-program-host-rebase',
      projectInputAuthority,
    });
    const first = await runtime.openApp({ analysisDepth: 'runtime-topology' });
    const firstProgram = first.emission.typeSystem.program;
    const firstChecker = first.emission.typeSystem.checker;

    projectInputAuthority.advance();
    const second = await runtime.openApp({
      projectKey: first.project.projectKey,
      analysisDepth: 'runtime-topology',
    });
    const readsBeforeDiagnostics = second.emission.typeSystem.readRegisteredInputs().length;
    const diagnostics = readTypeSystemProjectDiagnostics(second.emission.typeSystem);

    expect(second.emission.typeSystem.program).toBe(firstProgram);
    expect(second.emission.typeSystem.checker).toBe(firstChecker);
    expect(second.emission.profile.typeSystemAcquisition.kind).toBe(TypeSystemProjectAcquisitionKind.Reused);
    // The evaluator may already have proved the same config leaves in a
    // whole-app proof. A standalone checker must not need that ordering.
    const rebased = second.emission.preTemplate.typeSystemGeneration;
    expect(rebased.isCurrent()).toBe(true);
    expect(rebased.readProject().program).toBe(firstProgram);
    expect(rebased.project.inputGeneration).toBe(second.project.inputGeneration);
    expect(diagnostics).toContainEqual(expect.objectContaining({
      phase: 'semantic',
      source: expect.objectContaining({ fileName: expect.stringContaining('main.ts') }),
    }));
    expect(second.emission.typeSystem.readRegisteredInputs().length).toBeGreaterThanOrEqual(readsBeforeDiagnostics);
    expect(second.emission.typeSystem.readRegisteredInputs().every((read) => read.validate().isCurrent)).toBe(true);

    expect(() => second.emission.typeSystem.readProgramExportedSymbol('typescript', 'createProgram')).not.toThrow();
    expect(second.emission.typeSystem.readRegisteredInputs().every((read) => read.validate().isCurrent)).toBe(true);

    sourceOverlay.write(mainFileName, [
      `import './missing';`,
      readFileSync(mainFileName, 'utf8'),
      'export const checkerEpochTwo = true;',
    ].join('\n'));
    expect(rebased.isCurrent()).toBe(false);
    expect(() => rebased.readProject()).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    projectInputAuthority.advance();
    const third = await runtime.openApp({
      projectKey: first.project.projectKey,
      analysisDepth: 'runtime-topology',
    });

    expect(third.emission.typeSystem.program).not.toBe(firstProgram);
    expect(third.emission.typeSystem.checker).not.toBe(firstChecker);
    expect(rebased.isCurrent()).toBe(false);
    expect(third.emission.profile.typeSystemAcquisition.kind).toBe(TypeSystemProjectAcquisitionKind.Computed);
    expect(third.emission.typeSystem.readRegisteredInputs().every((read) => read.validate().isCurrent)).toBe(true);
  }, 60_000);

  test('reuses the checker across an HTML edit while overlay projection reads the current app frame', async () => {
    const fixtureRoot = pressureFixtureRoot('template-overlay-type-errors');
    const templateFileName = path.join(fixtureRoot, 'src/template-overlay-type-errors-app.html');
    const sourceOverlay = new MutableSourceOverlay();
    const originalTemplate = readFileSync(templateFileName, 'utf8');
    sourceOverlay.write(templateFileName, originalTemplate);
    const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost(sourceOverlay),
    );
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-html-checker-reuse',
      projectInputAuthority,
    });
    const first = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const firstProgram = first.emission.typeSystem.program;
    const firstChecker = first.emission.typeSystem.checker;
    const firstOverlay = first.emission.templates.resources
      .map((resource) => new TemplateTypeSystemOverlayBuilder(
        runtime.workspace.store,
        first.emission.project,
        first.emission.typeSystem,
      ).build(resource).overlaySource)
      .find((source) => source?.text.includes('missingLabel') === true) ?? null;
    expect(firstOverlay?.text).toContain('missingLabel');

    sourceOverlay.write(templateFileName, originalTemplate.replace('item.missingLabel', 'item.label'));
    projectInputAuthority.advance();
    const second = await runtime.openApp({
      projectKey: first.project.projectKey,
      analysisDepth: 'binding-observation',
    });
    const secondOverlay = second.emission.templates.resources
      .map((resource) => new TemplateTypeSystemOverlayBuilder(
        runtime.workspace.store,
        second.emission.project,
        second.emission.typeSystem,
      ).build(resource).overlaySource)
      .find((source) => source?.text.includes('item.label') === true) ?? null;

    expect(second.project.observedRevision).toBe(first.project.observedRevision);
    expect(second.emission.profile.evaluationAcquisitions).toEqual([
      expect.objectContaining({ kind: StaticProjectEvaluationAcquisitionKind.Computed }),
      expect.objectContaining({ kind: StaticProjectEvaluationAcquisitionKind.Reused }),
    ]);
    expect(second.emission.typeSystem.program).toBe(firstProgram);
    expect(second.emission.typeSystem.checker).toBe(firstChecker);
    expect(second.emission.profile.typeSystemAcquisition.kind).toBe(TypeSystemProjectAcquisitionKind.Reused);
    expect(secondOverlay?.text).toContain('item.label');
    expect(secondOverlay?.text).not.toContain('item.missingLabel');
  }, 60_000);

  test('keeps a checker-backed attribute pattern registered across an HTML-only edit', async () => {
    const fixtureRoot = pressureFixtureRoot('resource-registration-effective-definitions');
    const templateFileName = path.join(fixtureRoot, 'src/effective-definitions-app.html');
    const sourceOverlay = new MutableSourceOverlay();
    // Both the aggregate and the owning configured checker must return the current evaluator's nodes.
    const config = path.join(fixtureRoot, 'tsconfig.json');
    const { compilerOptions } = JSON.parse(readFileSync(config, 'utf8'));
    sourceOverlay.write(config, JSON.stringify({
      files: [],
      references: ['main', 'resources'].map(name => ({ path: `./tsconfig.${name}.json` })),
    }));
    for (const name of ['main', 'resources']) {
      sourceOverlay.write(path.join(fixtureRoot, `tsconfig.${name}.json`), JSON.stringify({
        compilerOptions, files: [`src/${name}.ts`, 'src/aurelia-assets.d.ts'],
      }));
    }
    const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost(sourceOverlay),
    );
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:attribute-pattern-checker-reuse',
      projectInputAuthority,
    });
    const read = async () => {
      const app = await runtime.openApp({ analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local' });
      const inventory = app.resourceInventory({ size: 100 });
      const patterns = app.emission.templates.compilerWorlds.flatMap(world =>
        world.attributePatterns.flatMap(({ executable }) => executable.patterns.map(entry => entry.pattern))
      );
      const source = app.emission.evaluation.readEvaluatedSources().find(s => s.moduleKey === 'src/resources.ts')!;
      const types = app.emission.typeSystem;
      const owner = types.forSourceFile(source.sourceFile.fileName);
      expect(owner.checker === types.checker).toBe(false);
      const result = {
        coverage: inventory.coverage,
        openVisibility: inventory.value.completeness.openVisibility,
        created: patterns.includes('PART::created'),
        decorated: patterns.includes('PART.data'),
      };
      return { result, types, owner, source };
    };
    const healthy = { coverage: 'complete', openVisibility: 0, created: true, decorated: true };
    const before = await read();
    expect(before.result).toEqual(healthy);

    sourceOverlay.write(templateFileName, readFileSync(templateFileName, 'utf8') + '\n');
    projectInputAuthority.advance();
    const after = await read();
    expect(after.types.checker).toBe(before.types.checker);
    expect(after.owner.checker).toBe(before.owner.checker);
    expect(after.result).toEqual(healthy);
    // The evaluator can now share unchanged script syntax across an HTML edit.
    expect(after.source.sourceFile === before.source.sourceFile).toBe(true);

    // Also exercise a cold evaluator with warm checkers. Distinct nodes with the
    // same text make a stale inverse map observable in either checker view.
    expect(runtime.projectEvaluations.retireAll()).toBeGreaterThan(0);
    sourceOverlay.write(templateFileName, readFileSync(templateFileName, 'utf8') + '\n\n');
    projectInputAuthority.advance();
    const cold = await read();
    expect(cold.types.checker).toBe(after.types.checker);
    expect(cold.owner.checker).toBe(after.owner.checker);
    expect(cold.result).toEqual(healthy);
    expect(cold.source.sourceFile === after.source.sourceFile).toBe(false);
    for (const { types, owner, source } of [before, after, cold]) {
      for (const checkerView of [types, owner]) {
        expect(checkerView.readEvaluatedSourceFileByModuleKey(source.moduleKey) === source.sourceFile).toBe(true);
      }
    }

    // A real registration edit must not reuse the old checker or retain the removed factory result.
    const main = path.join(fixtureRoot, 'src/main.ts');
    sourceOverlay.write(main, readFileSync(main, 'utf8').replace('    CreatedAttributePatternRegistration,', ''));
    projectInputAuthority.advance();
    const removed = await read();
    expect(removed.types.checker).not.toBe(cold.types.checker);
    expect(removed.result).toEqual({ ...healthy, created: false });
    runtime.retireWorkspaceIncarnation();
  }, 60_000);

  test('keeps spread-member flow identity stable when an earlier candidate closes from open', async () => {
    const fixtureRoot = pressureFixtureRoot('template-spread-capture-semantics');
    const sourceFileName = path.join(fixtureRoot, 'src/template-spread-capture-semantics-app.ts');
    const originalSource = readFileSync(sourceFileName, 'utf8');
    const sourceWithoutOptionalTitle = originalSource.replace(
      'optionalSpread: { title?: string; count: number }',
      'optionalSpread: { count: number }',
    );
    expect(sourceWithoutOptionalTitle).not.toBe(originalSource);

    const sourceOverlay = new MutableSourceOverlay();
    sourceOverlay.write(sourceFileName, sourceWithoutOptionalTitle);
    const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost(sourceOverlay),
    );
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:spread-member-flow-stable-candidate-index',
      projectInputAuthority,
    });
    const first = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const spreadDataFlow = (app: typeof first, sourceName: string) =>
      app.emission.templates.resources
        .flatMap((resource) => resource.runtimeAnalysis.bindingDataFlow.dataFlows)
        .find((flow) => flow.binding.bindingKind === 'spread-value' && flow.sourceName === sourceName)
      ?? null;
    const firstCountFlow = spreadDataFlow(first, 'optionalSpread.count');
    const firstTitleFlow = spreadDataFlow(first, 'optionalSpread.title');
    expect(firstCountFlow).not.toBeNull();
    expect(firstTitleFlow?.realization).toBe(RuntimeOperationRealization.Open);

    sourceOverlay.write(sourceFileName, originalSource);
    projectInputAuthority.advance();
    const second = await runtime.openApp({
      projectKey: first.project.projectKey,
      analysisDepth: 'binding-observation',
    });
    const secondCountFlow = spreadDataFlow(second, 'optionalSpread.count');
    const secondTitleFlow = spreadDataFlow(second, 'optionalSpread.title');
    expect(secondCountFlow).not.toBeNull();
    expect(secondTitleFlow?.realization).toBe(RuntimeOperationRealization.Conditional);
    expect(secondCountFlow?.productHandle).toBe(firstCountFlow?.productHandle);
    expect(secondTitleFlow?.productHandle).toBe(firstTitleFlow?.productHandle);
  }, 60_000);

  test('retires the reusable checker when explicit app disposal ends its owning epoch', async () => {
    const fixtureRoot = pressureFixtureRoot('template-completion-member-metadata');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-checker-disposal',
    });
    const retained = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const retainedChecker = retained.emission.typeSystem.checker;

    await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.AppDiagnostics,
      appRetention: 'dispose-app',
      typeSystemDependencyCacheClearPolicy: 'preserve',
    });

    expect(retained.isCurrent()).toBe(false);
    expect(runtime.analysisCacheOverview().value).toEqual(expect.objectContaining({
      cachedAppCount: 0,
      typeSystemProjectCount: 0,
    }));

    const reopened = await runtime.openApp({ analysisDepth: 'binding-observation' });
    expect(reopened.emission.typeSystem.checker).not.toBe(retainedChecker);
    expect(reopened.emission.profile.typeSystemAcquisition.kind).toBe(TypeSystemProjectAcquisitionKind.Computed);
  }, 60_000);

  test('retains independent project generations while replacing and clearing them exactly', async () => {
    const pressureRoot = path.resolve(fileURLToPath(new URL('../fixtures/pressure', import.meta.url)));
    const runtime = await createSemanticRuntime({
      workspaceRoot: pressureRoot,
      storeKey: 'contract:app-analysis-multi-project-generations',
      projects: [
        { projectKey: 'completion', rootDir: 'template-completion-member-metadata' },
        { projectKey: 'composition', rootDir: 'au-compose-dynamic-composition' },
      ],
    });

    const completion = await runtime.openApp({
      projectKey: 'completion',
      analysisDepth: 'runtime-topology',
    });
    const completionSource = completion.emission.templates.resources[0]?.compilation.unit.templateSource ?? null;
    expect(completionSource).not.toBeNull();
    if (completionSource == null) {
      throw new Error('Expected the completion project to publish a template source.');
    }

    const composition = await runtime.openApp({
      projectKey: 'composition',
      analysisDepth: 'runtime-topology',
    });
    const compositionSource = composition.emission.templates.resources[0]?.compilation.unit.templateSource ?? null;
    expect(compositionSource).not.toBeNull();
    if (compositionSource == null) {
      throw new Error('Expected the composition project to publish a template source.');
    }
    expect(completion.isCurrent()).toBe(true);
    expect(composition.isCurrent()).toBe(true);
    expect(runtime.workspace.store.read(completionSource.productHandle)).not.toBeNull();
    expect(runtime.workspace.store.read(compositionSource.productHandle)).not.toBeNull();
    expect(runtime.analysisCacheOverview().value?.cachedAppCount).toBe(2);
    expect(runtime.analysisCacheOverview().value?.typeSystemProjectCount).toBe(2);
    expect(runtime.sessionAnalysisCacheOverview({ cachedAppLimit: 1 }).value).toMatchObject({
      cachedAppCount: 2,
      cachedApps: [expect.any(Object)],
    });

    const deeperCompletion = await runtime.openApp({
      projectKey: 'completion',
      analysisDepth: 'binding-observation',
    });
    expect(deeperCompletion).not.toBe(completion);
    expect(completion.isCurrent()).toBe(false);
    expect(deeperCompletion.isCurrent()).toBe(true);
    expect(composition.isCurrent()).toBe(true);
    expect(runtime.workspace.store.read(compositionSource.productHandle)).not.toBeNull();
    expect(runtime.analysisCacheOverview().value?.cachedAppCount).toBe(2);

    const beforeClear = runtime.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    const clear = runtime.clearAnalysisCache().value;
    const afterClear = runtime.workspace.store.readTelemetrySnapshot({ includeBreakdowns: false });
    expect(clear).not.toBeNull();
    if (clear == null) {
      throw new Error('Expected multi-project cache-clear telemetry.');
    }
    expect(clear.disposedCachedApps).toBe(2);
    expect(clear.disposedTypeSystemProjects).toBe(2);
    expect(clear.disposedKernelRecords).toBe(beforeClear.totalRecords - afterClear.totalRecords);
    expect(clear.disposedProductDetails).toBe(beforeClear.productDetails - afterClear.productDetails);
    expect(clear.disposedHotDetails).toBe(beforeClear.hotDetails - afterClear.hotDetails);
    expect(clear.disposedKernelHandleCharacters).toBe(beforeClear.handleCharacters - afterClear.handleCharacters);
    expect(clear.remainingCachedApps).toBe(0);
    expect(clear.remainingTypeSystemProjects).toBe(0);
    expect(deeperCompletion.isCurrent()).toBe(false);
    expect(composition.isCurrent()).toBe(false);
    expect(runtime.appAnalysisComputations.authorityFor('completion').current()).toBeNull();
    expect(runtime.appAnalysisComputations.authorityFor('composition').current()).toBeNull();
  }, 120_000);

  test('keeps same-layout project publications independently retireable', async () => {
    const pressureRoot = path.resolve(fileURLToPath(new URL('../fixtures/pressure', import.meta.url)));
    const projectRoot = 'resource-registration-effective-definitions';
    const runtime = await createSemanticRuntime({
      workspaceRoot: pressureRoot,
      storeKey: 'contract:app-analysis-independent-project-ownership',
      projects: [
        { projectKey: 'clone-a', rootDir: projectRoot },
        { projectKey: 'clone-b', rootDir: projectRoot },
      ],
    });
    const showKey = runtime.workspace.store.readIdentities().find(
      (identity) => identity instanceof ResourceDiKeyIdentity
        && identity.resourceKey === 'au:resource:custom-attribute:show',
    );
    const hideKey = runtime.workspace.store.readIdentities().find(
      (identity) => identity instanceof ResourceDiKeyIdentity
        && identity.resourceKey === 'au:resource:custom-attribute:hide',
    );
    expect(showKey).toBeInstanceOf(ResourceDiKeyIdentity);
    expect(hideKey).toBeInstanceOf(ResourceDiKeyIdentity);
    expect(showKey?.resourceHandle).toBe(hideKey?.resourceHandle);
    expect(showKey?.handle).not.toBe(hideKey?.handle);
    const cloneA = await runtime.openApp({ projectKey: 'clone-a', analysisDepth: 'binding-observation' });
    const cloneB = await runtime.openApp({ projectKey: 'clone-b', analysisDepth: 'binding-observation' });
    const definitionA = cloneA.emission.resources.readDefinitions().find((definition) => definition.name === 'alias-carrier') ?? null;
    const definitionB = cloneB.emission.resources.readDefinitions().find((definition) => definition.name === 'alias-carrier') ?? null;
    const builtInShowA = cloneA.emission.appWorld.configuredResources.catalogEmission.resources
      .find((emission) => emission.resource.name === 'show')?.definition ?? null;
    const builtInShowB = cloneB.emission.appWorld.configuredResources.catalogEmission.resources
      .find((emission) => emission.resource.name === 'show')?.definition ?? null;
    expect(definitionA?.identityHandle).not.toBeNull();
    expect(definitionB?.identityHandle).not.toBeNull();
    expect(builtInShowA?.productHandle).not.toBe(builtInShowB?.productHandle);
    if (definitionA?.identityHandle == null || definitionB?.identityHandle == null) {
      throw new Error('Expected both logical projects to publish their own app resource identity.');
    }
    const resourceKeyA = runtime.workspace.store.readIdentities().find(
      (identity) => identity instanceof ResourceDiKeyIdentity && identity.resourceHandle === definitionA.identityHandle,
    );
    const resourceKeyB = runtime.workspace.store.readIdentities().find(
      (identity) => identity instanceof ResourceDiKeyIdentity && identity.resourceHandle === definitionB.identityHandle,
    );
    expect(resourceKeyA).toBeInstanceOf(ResourceDiKeyIdentity);
    expect(resourceKeyB).toBeInstanceOf(ResourceDiKeyIdentity);
    expect(resourceKeyA?.handle).not.toBe(resourceKeyB?.handle);
    const sharedProgramSources = runtime.workspace.store.readAddresses().filter(
      (address) => address instanceof SourceFileAddress
        && address.workspaceKey === runtime.workspace.semanticWorkspaceKey
        && address.path.endsWith('.d.ts'),
    );
    const cloneASources = runtime.workspace.store.readAddresses().filter(
      (address): address is SourceFileAddress => address instanceof SourceFileAddress
        && address.workspaceKey === 'clone-a',
    );
    const cloneBSources = runtime.workspace.store.readAddresses().filter(
      (address): address is SourceFileAddress => address instanceof SourceFileAddress
        && address.workspaceKey === 'clone-b',
    );
    expect(sharedProgramSources.length).toBeGreaterThan(0);
    expect(cloneASources.length).toBeGreaterThan(0);
    expect(cloneBSources.length).toBeGreaterThan(0);
    expect(cloneASources.map((address) => address.path).sort()).toEqual(
      cloneBSources.map((address) => address.path).sort(),
    );
    const cloneBSourceHandles = new Set(cloneBSources.map((address) => address.handle));
    expect(cloneASources.every((address) => !cloneBSourceHandles.has(address.handle))).toBe(true);
    expect(() => new TypeSystemProjectBuilder(runtime.frameworkSupport).build(
      cloneB.project,
      cloneB.emission.evaluation,
      { previousProject: cloneA.emission.typeSystem },
    )).toThrow(/Program reuse cannot cross logical projects: clone-a -> clone-b/);

    expect(cloneA.retireGeneration()).toBe(true);
    expect(cloneA.isCurrent()).toBe(false);
    expect(cloneB.isCurrent()).toBe(true);
    expect(runtime.appAnalysisComputations.authorityFor('clone-a').current()).toBeNull();
    expect(runtime.appAnalysisComputations.authorityFor('clone-b').current()).not.toBeNull();
    expect(showKey == null ? null : runtime.workspace.store.read(showKey.handle)).toBe(showKey);
    expect(cloneASources.every((address) => runtime.workspace.store.read(address.handle) === address)).toBe(true);
    expect(cloneBSources.every((address) => runtime.workspace.store.read(address.handle) === address)).toBe(true);
    expect(sharedProgramSources.every((address) => runtime.workspace.store.read(address.handle) === address)).toBe(true);
    runtime.clearAnalysisCache();
    expect(cloneB.isCurrent()).toBe(false);
  }, 120_000);

  test('keeps lazily projected targets alive when a handle-detail answer exposes them', async () => {
    const fixtureRoot = pressureFixtureRoot('template-completion-member-metadata');
    const templateFile = path.join(fixtureRoot, 'src/app.html');
    const sourceText = readFileSync(templateFile, 'utf8');
    const cursorOffset = sourceText.indexOf('$this.') + '$this.'.length;
    expect(cursorOffset).toBeGreaterThan('$this.'.length - 1);
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-handle-answer-lifetime',
    });

    const answer = await runtime.templateCursorInfo({
      cursor: { filePath: templateFile, offset: cursorOffset },
      detail: SemanticRuntimeDetail.Handles,
    });
    const ownerTypeHandle = answer.value?.memberOwnerType?.handles?.productHandle ?? null;
    expect(ownerTypeHandle).not.toBeNull();
    if (ownerTypeHandle == null) {
      throw new Error('Expected the cursor answer to expose its projected member-owner type handle.');
    }
    expect(runtime.workspace.store.read(ownerTypeHandle)).not.toBeNull();
    expect(runtime.workspace.store.productDetails.readEntry(ownerTypeHandle)).not.toBeNull();

    runtime.clearAnalysisCache();
    expect(runtime.workspace.store.read(ownerTypeHandle)).toBeNull();
    expect(runtime.workspace.store.productDetails.readEntry(ownerTypeHandle)).toBeNull();
  }, 60_000);

  test('retains an app generation for routed handle answers and rejects contradictory disposal', async () => {
    const fixtureRoot = pressureFixtureRoot('template-completion-member-metadata');
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'contract:app-analysis-routed-handle-lifetime',
    });
    const query = {
      kind: SemanticAppQueryKind.ResourceDefinitions,
      detail: SemanticRuntimeDetail.Handles,
      page: { size: 1 },
    } as const;

    const answer = await runtime.answerAppQuery(query);
    const definitionHandle = answer.value?.rows[0]?.handles?.definitionProductHandle ?? null;
    expect(definitionHandle).not.toBeNull();
    if (definitionHandle == null) {
      throw new Error('Expected a routed resource-definition answer to expose its product handle.');
    }
    expect(runtime.workspace.store.read(definitionHandle)).not.toBeNull();
    expect(runtime.analysisCacheOverview().value?.cachedAppCount).toBe(1);

    await expect(runtime.answerAppQuery({
      ...query,
      appRetention: 'dispose-app',
    })).rejects.toThrow(/detail='handles'.*appRetention='dispose-app'/);
    await expect(runtime.answerAppQueries({
      appRetention: 'dispose-app',
      queries: [query],
    })).rejects.toThrow(/detail='handles'.*appRetention='dispose-app'/);
    expect(runtime.workspace.store.read(definitionHandle)).not.toBeNull();

    runtime.clearAnalysisCache();
    expect(runtime.workspace.store.read(definitionHandle)).toBeNull();
  }, 60_000);
});

function pressureFixtureRoot(fixtureName: string): string {
  const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  return path.join(packageRoot, 'fixtures/pressure', fixtureName);
}

function expectGenerationCurrentnessChanged(
  operation: () => unknown,
  invalidGenerationKeys: readonly string[],
): void {
  let failure: unknown;
  try {
    operation();
  } catch (error) {
    failure = error;
  }

  expect(failure).toBeInstanceOf(GenerationCurrentnessChangedError);
  expect(failure).toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
  expect(failure).toMatchObject({
    code: SEMANTIC_RUNTIME_ANALYSIS_CURRENTNESS_ERROR_CODE,
    reason: 'generation-changed',
    answerLeaseKind: null,
    invalidKeys: invalidGenerationKeys,
    invalidGenerationKeys,
    changedReadKeys: [],
    changedFacets: [],
  });
}
