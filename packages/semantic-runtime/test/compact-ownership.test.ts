import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { observeSemanticRuntimePhases } from '../src/telemetry/phase.js';
import { TemplateCompilationProjectPass } from '../src/template/template-compilation-project-pass.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const compact = {
  kind: 'template-document-ownership', analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
  includeAuthoringTemplates: false, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
} as const;
const diagnostics = (filePath: string) => ({
  kind: 'app-diagnostics', analysisDepth: 'binding-observation', inquiryProfile: 'lsp-diagnostics',
  sourceFilePath: filePath, sourceFile: { filePath }, includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
  appRetention: 'retain-app',
} as const);

test('compact ownership seals exact sources and a broader successor carries the same compiler evidence', async () => {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  const file = path.join(root, 'app.html');
  save('app.html', '<p>${caption}</p><a load="reports">link</a><au-viewport></au-viewport>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const boot = runtime.workspace.store.readKernelCountSnapshot();
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const compile = vi.spyOn(TemplateCompilationProjectPass.prototype, 'compileFrontDoors');
  const analyze = vi.spyOn(TemplateCompilationProjectPass.prototype, 'analyzeFrontDoors');
  const phases: string[] = [];
  const stop = observeSemanticRuntimePhases((name, status) => {
    if (status === 'started') phases.push(name);
  });
  const report = () => runtime.sessionAnalysisCacheOverview().value;
  const authority = () => runtime.appAnalysisComputations.authorityFor(projectKey);
  try {
    for (const changed of [false, true]) {
      phases.length = 0;
      compile.mockClear();
      analyze.mockClear();
      if (changed) save('app.ts', declarations.replace('class App {}', "class App { caption = 'Hello'; }"));
      const answer = await runtime.answerAppQuery({ ...compact, projectKey });
      expect(answer).toMatchObject({
        result: 'answered', coverage: 'complete',
        value: { components: expect.arrayContaining([expect.objectContaining({
          className: 'App', templateSource: expect.objectContaining({ path: 'app.html' }),
        })]) },
      });
      const compiler = authority().ownership()!;
      expect(compiler.isCurrent()).toBe(true);
      expect(authority().current()).toBeNull();
      const plan = compiler.emission.preTemplate;
      expect(report()).toMatchObject({ cachedAppCount: 0, compactOwnershipCount: 1 });
      expect(phases).toEqual(expect.arrayContaining(['compact-ownership', 'ownership-sources', 'resource-recognition']));
      const byPath = await runtime.answerAppQuery({ ...compact, sourceFilePath: file });
      expect(byPath.value).toEqual(answer.value);
      expect(authority().ownership()).toBe(compiler);
      expect(compile).not.toHaveBeenCalled();
      expect(analyze).not.toHaveBeenCalled();
      expect(phases).not.toContain('app-construction');

      const diagnostic = await runtime.answerAppQuery(diagnostics(file));
      expect(diagnostic).toMatchObject({ result: 'answered', analysisDepth: 'binding-observation' });
      const missing = expect.objectContaining({ diagnosticKind: 'missing-expression-member',
        source: expect.objectContaining({ path: 'app.html', start: 5, end: 12 }) });
      const expected = { rows: expect.arrayContaining([missing]) };
      if (changed) expect(diagnostic.value).not.toMatchObject(expected);
      else expect(diagnostic.value).toMatchObject(expected);
      expect(authority().ownership()).toBeNull();
      expect(compiler.isAdmitted()).toBe(false);
      expect(() => compiler.readCommittedEmission()).toThrow();
      const full = authority().current()!;
      expect(full.emission.resourceIndex).toBe(plan.resourceIndex);
      expect(full.emission.templates.resources.length).toBeGreaterThan(0);
      expect(phases.filter(name => name === 'resource-recognition')).toHaveLength(1);
      expect(compile).toHaveBeenCalledOnce();
      expect(analyze).toHaveBeenCalledOnce();
      expect(receipt(answer)?.isCurrent()).toBe(true);
      const again = await runtime.answerAppQuery(compact);
      expect(again.value).toEqual(answer.value);
      expect(again.analysisDepth).toBe('binding-observation');
      expect(authority().current()).toBe(full);
      expect(report()).toMatchObject({ cachedAppCount: 1, compactOwnershipCount: 0 });
    }
    runtime.sessionAnalysisCacheClear();
    expect(runtime.workspace.store.readKernelCountSnapshot()).toEqual(boot);
    const final = await runtime.answerAppQuery(compact);
    expect(report().compactOwnershipCount).toBe(1);
    runtime.sessionAnalysisCacheClear();
    expect(report().compactOwnershipCount).toBe(0);
    expect(receipt(final)?.isCurrent()).toBe(false);
    expect(runtime.workspace.store.readKernelCountSnapshot()).toEqual(boot);
  } finally { stop(); compile.mockRestore(); analyze.mockRestore(); runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 90_000);

test('requested ownership classification follows the selected generation without leaking into plain reads', async () => {
  const fixture = routerReviewApp();
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const plain = { ...compact, projectKey };
  const classified = { ...plain, includeOwnershipAnalysisKind: true };
  const check = async (expected: string) => {
    const original = await runtime.answerAppQuery(plain);
    const answer = await runtime.answerAppQuery(classified);
    const project = runtime.projectCandidates({ projectKeys: [projectKey] }, 'lsp-cursor').value[0]!;
    expect(project.analysisKind).toBe(expected);
    expect(original.value).not.toHaveProperty('projectAnalysisKind');
    expect(answer.value).toEqual({ ...original.value as object, projectAnalysisKind: project.analysisKind });
    expect((await runtime.answerAppQuery(plain)).value).toEqual(original.value);
    expect((await runtime.answerAppQuery(classified)).value).toEqual(answer.value);
    return answer;
  };
  try {
    const initial = await check('app-world');
    expect(runtime.sessionAnalysisCacheOverview().value.cachedAppCount).toBe(0);
    await runtime.answerAppQuery(diagnostics(path.join(fixture.root, 'app.html')));
    const expanded = await check('app-world');
    expect(expanded.analysisDepth).toBe('binding-observation');
    fixture.save('app.ts', declarations.split('new Aurelia()')[0]!);
    await check('resource-library-authoring');
    expect(receipt(initial)?.isCurrent()).toBe(false);
    expect(receipt(expanded)?.isCurrent()).toBe(false);
    fixture.save('app.ts', declarations);
    await check('app-world');
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 90_000);

test('recursive local definitions preserve compiler order without running the template runtime for ownership', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/resource-registration-local-templates');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const analyze = vi.spyOn(TemplateCompilationProjectPass.prototype, 'analyzeFrontDoors');
  try {
    const first = await runtime.answerAppQuery(compact);
    const compiler = authority.ownership()!.emission;
    expect(compiler.frontDoor!.appCompilations.length).toBeGreaterThan(compiler.preTemplate.templatePlan.cohortPlan.ownerPlans.length);
    expect(first.value).toMatchObject({ sources: expect.arrayContaining([
      expect.objectContaining({ path: 'src/secondary-host.html' }),
    ]) });
    expect(analyze).not.toHaveBeenCalled();
    const detailed = await runtime.answerAppQuery({ ...compact, detail: 'handles' });
    expect(detailed.value).toHaveProperty('features');
    expect(detailed.value).toMatchObject(first.value as object);
    expect(analyze).toHaveBeenCalledOnce();
    expect(authority.ownership()).toBeNull();
  } finally { analyze.mockRestore(); runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('the compiler handoff does not swallow an authoring-only owner needed for later diagnostics', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/template-compiler-errors');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  try {
    const first = await runtime.answerAppQuery(compact);
    const compiler = authority.ownership()!.emission;
    expect(compiler.preTemplate.templatePlan.cohortPlan.authoringCompilerWorld).toBeNull();
    const read = await runtime.answerAppQuery(diagnostics(path.join(workspaceRoot, 'src/local-bindable-probe.html')));
    expect(read.value).toMatchObject({ rows: expect.arrayContaining([
      expect.objectContaining({ diagnosticKind: 'template-compiler-error' }),
    ]) });
    expect(authority.current()!.emission.templates.authoringResources.length).toBeGreaterThan(0);
    expect((await runtime.answerAppQuery(compact)).value).toEqual(first.value);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
