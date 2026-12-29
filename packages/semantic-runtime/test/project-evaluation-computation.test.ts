import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { createSemanticRuntime, type SemanticRuntime } from '../src/api/runtime.js';
import {
  SemanticAppQueryKind,
} from '../src/api/contracts.js';
import { aureliaAppProjectEvaluationProfile } from '../src/configuration/aurelia-project-evaluation.js';
import {
  aureliaInterfaceEvaluationForValue,
} from '../src/configuration/aurelia-evaluation-runtime.js';
import {
  StaticProjectEvaluationAcquisitionKind,
  StaticProjectEvaluationAccess,
  StaticProjectEvaluationComputationPreparation,
  StaticProjectEvaluationComputationProfile,
  StaticProjectEvaluationOptions,
  type StaticProjectEvaluationResult,
} from '../src/evaluation/project-evaluation.js';
import {
  EvaluationNumberValue,
  EvaluationObjectProperty,
  EvaluationObjectPropertyState,
  EvaluationValueKind,
} from '../src/evaluation/values.js';
import { SourceFileRole } from '../src/kernel/address.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputReadKind,
} from '../src/kernel/project-input.js';
import {
  resourceConventionToolingEvaluationProfile,
} from '../src/resources/resource-convention-transform-admission.js';

const temporaryRoots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('reusable project evaluation computations', () => {
  test('admits a sole direct template initializer but not other uses of the same imported value', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    const inputs = runtime.workspace.projectInputAuthority;
    const acquire = () => runtime.projectEvaluations.acquire(
      project.forInputGeneration(inputs.capture(project)), aureliaAppProjectEvaluationProfile,
    );
    for (const [member, extra, accepted, local = 'view'] of [
      ['template: view', '', true],
      ['template: template', '', true, 'template'],
      ['template: template, other: template', '', false, 'template'],
      ['template, template: "other"', '', false, 'template'],
      ['template: other', 'const other = view;', false],
      ['template: view', 'const read = () => view;', false],
      ['template: view', "const s = './view.html'; const read = () => import(s);", false],
      ['template: view', "export { default as alias } from './view.html';", false],
      ['view: template', "const template = 'unused';", false],
      ['template: view.trim()', '', false],
      ['template: view, get aliases() { return [this["template"]]; }', '', false],
      ['template: view, ...more', 'const more = {};', false],
      ['template: view, "template": "other"', '', false],
      ['["template"]: view', '', false],
      ['template: view, [key]: "other"', "const key = 'template';", false],
    ] as const) {
      writeFileSync(path.join(root, 'entry.ts'), [
        `import ${local} from './view.html';`,
        "import { customElement } from '@aurelia/runtime-html';",
        extra,
        "@customElement({ name: 'desk-app', " + member + " }) export class Board {}",
      ].join('\n'));
      const file = path.join(root, 'view.html');
      writeFileSync(file, 'old');
      const first = acquire();
      const session = first.forkSession();
      writeFileSync(file, 'new');
      const current = acquire();
      const next = current.generation.readHtmlRenewal(first.generation);
      expect(next?.length ?? 0, member + extra).toBe(accepted ? 1 : 0);
      expect(evaluatedBinding(session, 'entry.ts', local)).toMatchObject({ value: 'old' });
      expect(evaluatedBinding(current.readBaseline(), 'entry.ts', local)).toMatchObject({ value: 'new' });
    }
  });

  test('only the adjacent evaluator can witness direct template transport, never an old closure or grant', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    const inputs = runtime.workspace.projectInputAuthority;
    const acquire = () => runtime.projectEvaluations.acquire(
      project.forInputGeneration(inputs.capture(project)), aureliaAppProjectEvaluationProfile,
    );
    const file = path.join(root, 'view.html');
    writeFileSync(path.join(root, 'entry.ts'), [
      "import template from './view.html';",
      "import { customElement } from '@aurelia/runtime-html';",
      "const show = () => import('./other');",
      "@customElement({ name: 'desk-app', template }) export class Board {}",
    ].join('\n'));
    writeFileSync(file, 'old');
    const before = acquire();
    const old = before.forkSession();
    const text = (result: StaticProjectEvaluationResult) => {
      const cls = evaluatedBinding(result, 'entry.ts', 'Board');
      if (cls.kind !== EvaluationValueKind.Class) throw new Error('Expected evaluated class.');
      return cls.environment.readValue('template');
    };
    writeFileSync(file, 'new');
    const edited = acquire();
    const pair = edited.generation.readHtmlRenewal(before.generation);
    expect(pair).toHaveLength(1);
    expect(pair?.[0]?.before.text).toContain('"old"');
    expect(pair?.[0]?.after.text).toContain('"new"');
    expect(text(edited.forkSession())).toMatchObject({ value: 'new' });
    expect(text(old)).toMatchObject({ value: 'old' });
    expect(before.generation.isCurrent()).toBe(false);
    writeFileSync(file, 'old');
    const undo = acquire();
    expect(undo.generation.readHtmlRenewal(edited.generation)).toHaveLength(1);
    expect(undo.generation.readHtmlRenewal(before.generation)).toBeNull();
    expect(edited.generation.readHtmlRenewal(before.generation)).toBeNull();
    expect(text(undo.forkSession())).toMatchObject({ value: 'old' });

    writeFileSync(path.join(root, 'globals.d.ts'), 'declare const SECOND_AMBIENT: number;');
    writeFileSync(file, 'new');
    expect(acquire().generation.readHtmlRenewal(undo.generation)).toBeNull();
  });

  test('declines executed, latent, hidden and multiply-linked HTML readers even beside the shorthand', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    const inputs = runtime.workspace.projectInputAuthority;
    const acquire = () => runtime.projectEvaluations.acquire(
      project.forInputGeneration(inputs.capture(project)), aureliaAppProjectEvaluationProfile,
    );
    for (const extra of [
      "export const branch = template === 'old' ? 1 : 2;",
      "export const read = () => template;",
      "export const branch = templ\\u0061te === 'old' ? 1 : 2;",
      "const s = './view.html'; export const hidden = () => import(s);",
      "const s = './view.html'; export const hidden = () => require(s);",
      "export const hidden = () => import('./view.html');",
      "export { default as alias } from './view.html';",
      "import * as other from './view.html';",
    ]) {
      writeFileSync(path.join(root, 'entry.ts'), [
        "import template from './view.html';",
        "import { customElement } from '@aurelia/runtime-html';",
        "@customElement({ name: 'desk-app', template }) export class Board {}",
        extra,
      ].join('\n'));
      const file = path.join(root, 'view.html');
      writeFileSync(file, 'old');
      const before = acquire();
      const session = before.forkSession();
      writeFileSync(file, 'new');
      const after = acquire();
      expect(after.generation.readHtmlRenewal(before.generation), extra).toBeNull();
      expect(evaluatedBinding(session, 'entry.ts', 'template')).toMatchObject({ value: 'old' });
      expect(evaluatedBinding(after.readBaseline(), 'entry.ts', 'template')).toMatchObject({ value: 'new' });
      if (extra.startsWith('export const branch')) {
        expect(evaluatedBinding(after.readBaseline(), 'entry.ts', 'branch')).toMatchObject({ value: 2 });
      }
    }
  });

  test('renews links without sharing HTML exports, invocation arguments or dynamic imports', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    const inputs = runtime.workspace.projectInputAuthority;
    const acquire = () => runtime.projectEvaluations.acquire(
      project.forInputGeneration(inputs.capture(project)), aureliaAppProjectEvaluationProfile,
    );
    writeFileSync(path.join(root, 'entry.ts'), [
      "import view from './view.html'; import './other.html';",
      'function capture(x: unknown) { return x; }',
      'export const copy = capture({ view });',
      "export const selection = view === 'old' ? 1 : 2;",
      "export const late = import('./view.html');",
    ].join('\n'));
    const asset = path.join(root, 'view.html');
    writeFileSync(asset, 'old');
    const before = acquire();
    const historic = before.forkSession();
    const check = (session: StaticProjectEvaluationResult, text: string) => {
      const entry = session.readEvaluatedSources().find(s => s.admission.path === 'entry.ts')!;
      const invocation = entry.evaluation.invocations.find(row => row.node.getText().startsWith('capture('))!;
      const arg = invocation.argumentList.exactEvidence()?.[0]?.value;
      if (arg?.kind !== EvaluationValueKind.Object) throw new Error('Expected captured argument.');
      expect(arg.properties.get('view')?.value).toMatchObject({ value: text });
      const late = evaluatedBinding(session, 'entry.ts', 'late');
      if (late.kind !== EvaluationValueKind.Promise) throw new Error('Expected dynamic import.');
      const ns = late.settlement.evidence.value;
      if (ns.kind !== EvaluationValueKind.ModuleNamespace) throw new Error('Expected module namespace.');
      expect(ns.exportEntries.get('default')?.value).toMatchObject({ value: text });
      expect(entry.evaluation.environment.readValue('selection')).toMatchObject({ value: text === 'old' ? 1 : 2 });
    };
    check(historic, 'old');
    writeFileSync(asset, 'new');
    inputs.advance();
    const after = acquire();
    expect(before.generation.isCurrent()).toBe(false);
    expect(after.kind).toBe(StaticProjectEvaluationAcquisitionKind.Computed);
    check(after.forkSession(), 'new');
    check(historic, 'old');
    expect(after.readBaseline().profile.sourceHost.moduleResolutions.calls).toBe(0);
    expect(after.readBaseline().readUnresolvedModules()).toHaveLength(1);
    const other = path.join(root, 'other.html');
    writeFileSync(other, 'added');
    const added = acquire().readBaseline();
    expect(added.readUnresolvedModules()).toHaveLength(0);
    expect(added.profile.sourceHost.moduleResolutions.calls).toBeGreaterThan(0);
    rmSync(other);
    expect(acquire().readBaseline().readUnresolvedModules()).toHaveLength(1);
    runtime.projectEvaluations.retireAll();
    expect(acquire().readBaseline().profile.sourceHost.moduleResolutions.calls).toBeGreaterThan(0);
  }, 30_000);

  test.each(['retire evaluator', 'advance frame', 'advance ambient frame'])(
    'a synchronous input pull cannot validate its own interrupted generation: %s',
    async (operation) => {
      let interrupt: (() => void) | undefined;
      const root = mkdtempSync(path.join(tmpdir(), 'evaluator-validation-'));
      temporaryRoots.push(root);
      writeFileSync(path.join(root, 'entry.ts'), 'export const n = 1;');
      const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(null, () => {
        const once = interrupt;
        interrupt = undefined;
        once?.();
      }));
      const runtime = await createSemanticRuntime({
        workspaceRoot: root, projectInputAuthority: inputs,
        projects: [{
          projectKey: 'app', rootDir: root,
          sourceFiles: [{ path: 'entry.ts', role: SourceFileRole.AppSource }],
        }],
      });
      const service = runtime.projectEvaluations;
      const project = runtime.workspace.projects[0]!;
      const access = service.acquire(project, aureliaAppProjectEvaluationProfile);
      const subject = operation === 'advance ambient frame'
        ? access.readBaseline().readRegisteredInputs().find(read => read.readKey === 'static-evaluation-ambient-globals:app')!
        : access.generation;
      expect(subject.validate().isCurrent).toBe(true);
      interrupt = () => {
        if (operation === 'retire evaluator') expect(service.retire(access.generation)).toBe(true);
        else inputs.advance();
      };
      expect(subject.validate().isCurrent).toBe(false);
      expect(interrupt).toBeUndefined();
      expect(subject.validate().isCurrent).toBe(false);
      const fresh = project.forInputGeneration(inputs.capture(project));
      expect(service.acquire(fresh, aureliaAppProjectEvaluationProfile).generation.isCurrent()).toBe(true);
    }, 30_000,
  );

  test('relinks unchanged evaluator syntax against changed HTML values and newly satisfied imports', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    const inputs = runtime.workspace.projectInputAuthority;
    const acquire = () => runtime.projectEvaluations.acquire(
      project.forInputGeneration(inputs.capture(project)), aureliaAppProjectEvaluationProfile,
    ).generation;
    const entry = "import view from './view.html'; import './extra'; export const tier = view === 'a' ? 1 : 2;";
    writeFileSync(path.join(root, 'entry.ts'), entry);
    writeFileSync(path.join(root, 'view.html'), 'a');
    const before = acquire();
    const script = (r: StaticProjectEvaluationResult) => r.readEvaluatedSources()
      .find(s => s.admission.path === 'entry.ts')!.sourceFile;
    const first = before.readBaseline();
    expect(evaluatedBinding(first, 'entry.ts', 'tier')).toMatchObject({ value: 1 });
    expect(first.readUnresolvedModules()).toHaveLength(1);
    writeFileSync(path.join(root, 'view.html'), 'b');
    writeFileSync(path.join(root, 'extra.ts'), 'export const present = true;');
    inputs.advance();
    const after = acquire();
    const second = after.readBaseline();
    expect(before.isCurrent()).toBe(false);
    expect(evaluatedBinding(second, 'entry.ts', 'tier')).toMatchObject({ value: 2 });
    expect(evaluatedBinding(first, 'entry.ts', 'tier')).toMatchObject({ value: 1 });
    expect(second.readUnresolvedModules()).toHaveLength(0);
    expect(script(first) === script(second)).toBe(true);
    expect(first.profile.sourceHost.sourceFiles.reusedSyntaxFiles).toBe(0);
    expect(second.profile.sourceHost.sourceFiles.reusedSyntaxFiles).toBeGreaterThan(0);
    writeFileSync(path.join(root, 'entry.ts'), entry.replace('1 : 2', '1 : 3'));
    inputs.advance();
    const changed = acquire().readBaseline();
    expect(script(changed) === script(second)).toBe(false);
    expect(evaluatedBinding(changed, 'entry.ts', 'tier')).toMatchObject({ value: 3 });
    runtime.projectEvaluations.retireAll();
    expect(script(acquire().readBaseline()) === script(changed)).toBe(false);
  }, 30_000);

  test('shares one app evaluator identity while keeping tooling semantics in a separate profile', async () => {
    const { runtime, project } = await createEvaluationRuntime();
    const readBaseline = vi.spyOn(StaticProjectEvaluationAccess.prototype, 'readBaseline');

    const query = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.UnresolvedModules,
      projectKey: project.projectKey,
      telemetry: {},
    });
    expect(query.profile?.appWorldFreeProfile?.acquisitionKind)
      .toBe(StaticProjectEvaluationAcquisitionKind.Computed);
    expect(readBaseline).toHaveBeenCalledTimes(1);
    readBaseline.mockRestore();

    const firstAppAccess = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
    expect(firstAppAccess.kind).toBe(StaticProjectEvaluationAcquisitionKind.Reused);
    const baseline = firstAppAccess.readBaseline();
    expect(new Set(baseline.readEvaluatedSources().map((source) => source.evaluation.runtimeHost))).toHaveLength(1);
    const app = await runtime.openApp({ projectKey: project.projectKey });
    expect(app.emission.evaluation).not.toBe(baseline);
    expect(new Set(app.emission.evaluation.readEvaluatedSources().map((source) => source.evaluation.runtimeHost)))
      .toHaveLength(1);
    expect(app.emission.profile.phases.map((phase) => phase.name)).not.toContain('static-evaluation');
    expect(app.emission.profile.evaluationAcquisitions).toEqual([
      expect.objectContaining({
        profileKey: 'aurelia-app',
        kind: StaticProjectEvaluationAcquisitionKind.Reused,
      }),
      expect.objectContaining({
        profileKey: 'aurelia-vite-convention-tooling',
        kind: StaticProjectEvaluationAcquisitionKind.Computed,
      }),
    ]);

    const baselineState = evaluatedBinding(baseline, 'entry.ts', 'state');
    const appState = evaluatedBinding(app.emission.evaluation, 'entry.ts', 'state');
    expect(appState).not.toBe(baselineState);
    const baselineInterface = aureliaInterfaceEvaluationForValue(
      evaluatedBinding(baseline, 'entry.ts', 'IState'),
    );
    const appInterface = aureliaInterfaceEvaluationForValue(
      evaluatedBinding(app.emission.evaluation, 'entry.ts', 'IState'),
    );
    expect(appInterface).not.toBe(baselineInterface);
    expect(appInterface?.defaultRegistration?.value).toBe(appState);
    expect(baselineInterface?.defaultRegistration?.value).toBe(baselineState);
    if (appState.kind !== EvaluationValueKind.Object || baselineState.kind !== EvaluationValueKind.Object) {
      throw new Error('Expected app and baseline state bindings to remain object-valued.');
    }
    appState.properties.set('count', new EvaluationObjectProperty(
      'count',
      new EvaluationNumberValue(7),
      null,
      EvaluationObjectPropertyState.Closed,
    ));
    expect(readNumberProperty(appState.properties, 'count')).toBe(7);
    expect(readNumberProperty(baselineState.properties, 'count')).toBe(1);

    const toolingAccess = runtime.projectEvaluations.acquire(project, resourceConventionToolingEvaluationProfile);
    expect(toolingAccess.kind).toBe(StaticProjectEvaluationAcquisitionKind.Reused);
    expect(toolingAccess.generation).not.toBe(firstAppAccess.generation);
    expect(toolingAccess.generation.profileKey).toBe('aurelia-vite-convention-tooling');
    expect(toolingAccess.readBaseline().sources.map((source) => source.admission.path))
      .toContain('vite.config.ts');
    expect(baseline.sources.map((source) => source.admission.path))
      .not.toContain('vite.config.ts');
    const appInputKeys = baseline.readRegisteredInputs().map((read) => read.readKey);
    const toolingInputKeys = toolingAccess.readBaseline().readRegisteredInputs().map((read) => read.readKey);
    expect(appInputKeys.some((key) => key.includes('entry.ts'))).toBe(true);
    expect(appInputKeys.some((key) => key.includes('vite.config.ts'))).toBe(false);
    expect(toolingInputKeys.some((key) => key.includes('vite.config.ts'))).toBe(true);
    expect(toolingInputKeys.some((key) => key.includes('entry.ts'))).toBe(false);
    const appAmbientRead = appInputKeys.find((key) => key.startsWith('static-evaluation-ambient-globals:'));
    const toolingAmbientRead = toolingInputKeys.find((key) => key.startsWith('static-evaluation-ambient-globals:'));
    expect(appAmbientRead).toBe('static-evaluation-ambient-globals:app');
    expect(toolingAmbientRead).toBe(appAmbientRead);
    expect(runtime.computationLifecycle.readersFor(appAmbientRead!)).toHaveLength(2);
    expect(runtime.projectEvaluations.readEntryCount()).toBe(2);
  }, 30_000);

  test('rejects two semantic profile owners behind one evaluator locus key', async () => {
    const { runtime, project } = await createEvaluationRuntime();
    runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
    const conflictingProfile = new StaticProjectEvaluationComputationProfile(
      aureliaAppProjectEvaluationProfile.key,
      aureliaAppProjectEvaluationProfile.revision,
      'Conflicting app evaluator profile.',
      () => new StaticProjectEvaluationComputationPreparation(new StaticProjectEvaluationOptions(), null),
    );

    expect(() => runtime.projectEvaluations.acquire(project, conflictingProfile))
      .toThrow(/more than one in-process owner/);
  }, 30_000);

  test('reuses an exact-input-valid evaluator across an event-only project-input generation', async () => {
    const { runtime, project } = await createEvaluationRuntime();
    const first = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
    expect(first.kind).toBe(StaticProjectEvaluationAcquisitionKind.Computed);

    runtime.workspace.projectInputAuthority.advance();
    const nextProject = project.forInputGeneration(
      runtime.workspace.projectInputAuthority.capture(project),
    );
    expect(nextProject.inputGeneration.revision).not.toBe(project.inputGeneration.revision);
    expect(nextProject.observedRevision).toBe(project.observedRevision);

    const second = runtime.projectEvaluations.acquire(nextProject, aureliaAppProjectEvaluationProfile);
    expect(second.kind).toBe(StaticProjectEvaluationAcquisitionKind.Reused);
    expect(second.generation).toBe(first.generation);
    expect(second.readBaseline().project).toBe(nextProject);
    expect(first.generation.isCurrent()).toBe(true);
    const state = runtime.computationLifecycle.readState(first.generation.computationAuthority.computationId);
    expect(state?.reads.some((read) => read.domain.startsWith('project-input-generation'))).toBe(false);
    expect(runtime.computationLifecycle.readersFor(nextProject.inputGeneration.currentnessGuardKey)).toEqual([]);
  }, 30_000);

  test('invalidates a negative module read and preserves the admitted baseline across speculative forks', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.UnresolvedModules,
      projectKey: project.projectKey,
    });
    const first = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile).generation;
    const firstBaseline = first.readBaseline();
    expect(firstBaseline.readUnresolvedModules()).not.toHaveLength(0);
    expect(project.inputGeneration.readRegisteredInputs()).toContainEqual(expect.objectContaining({
      kind: SemanticRuntimeProjectInputReadKind.FileExistence,
      value: false,
      readKey: expect.stringContaining('missing'),
    }));

    const baselineState = evaluatedBinding(firstBaseline, 'entry.ts', 'state');
    const forkedState = evaluatedBinding(first.forkSession(), 'entry.ts', 'state');
    expect(baselineState.kind).toBe(EvaluationValueKind.Object);
    expect(forkedState.kind).toBe(EvaluationValueKind.Object);
    if (baselineState.kind !== EvaluationValueKind.Object || forkedState.kind !== EvaluationValueKind.Object) {
      throw new Error('Expected object-valued state bindings.');
    }
    expect(forkedState).not.toBe(baselineState);
    forkedState.properties.set('count', new EvaluationObjectProperty(
      'count',
      new EvaluationNumberValue(2),
      null,
      EvaluationObjectPropertyState.Closed,
    ));
    expect(readNumberProperty(forkedState.properties, 'count')).toBe(2);
    expect(readNumberProperty(baselineState.properties, 'count')).toBe(1);

    writeFileSync(path.join(root, 'missing.ts'), 'export const admitted = true;', 'utf8');
    await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.UnresolvedModules,
      projectKey: project.projectKey,
    });
    const currentProject = project.forInputGeneration(runtime.workspace.projectInputAuthority.capture(project));
    const second = runtime.projectEvaluations.acquire(currentProject, aureliaAppProjectEvaluationProfile).generation;
    expect(first.isCurrent()).toBe(false);
    expect(second).not.toBe(first);
    expect(second.readBaseline().readUnresolvedModules()).toHaveLength(0);
    expect(second.readBaseline().sources.map((source) => source.admission.path)).toContain('missing.ts');
    const admittedMissingSource = runtime.workspace.store.readSourceFileAddressesByFileName('missing.ts')[0];
    expect(admittedMissingSource).toBeDefined();
    expect(runtime.computationLifecycle.readState(second.computationAuthority.computationId)?.outputs)
      .not.toContainEqual(expect.objectContaining({ handle: admittedMissingSource?.handle }));

    writeFileSync(path.join(root, 'entry.ts'), [
      "import { DI } from '@aurelia/kernel';",
      'export const state = { count: 1 };',
      "export const IState = DI.createInterface('IState', builder => builder.instance(state));",
      "export const ISelf = DI.createInterface('ISelf', builder => builder.instance(builder));",
    ].join('\n'), 'utf8');
    const withoutImportProject = project.forInputGeneration(runtime.workspace.projectInputAuthority.capture(project));
    const withoutImport = runtime.projectEvaluations.acquire(
      withoutImportProject,
      aureliaAppProjectEvaluationProfile,
    ).generation;
    expect(withoutImport).not.toBe(second);
    expect(withoutImport.readBaseline().sources.map((source) => source.admission.path)).not.toContain('missing.ts');
    expect(runtime.workspace.store.read(admittedMissingSource!.handle)).toBe(admittedMissingSource);
  }, 30_000);

  test('rejects a stale ambient-declaration read and recomputes it once a new input generation is captured', async () => {
    const { runtime, project, root } = await createEvaluationRuntime();
    const first = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile).generation;

    writeFileSync(path.join(root, 'globals.d.ts'), 'declare const SECOND_AMBIENT: string;', 'utf8');
    expect(() => runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile))
      .toThrow(/rejected as rejected-inputs-changed/);

    const currentProject = project.forInputGeneration(runtime.workspace.projectInputAuthority.capture(project));
    const second = runtime.projectEvaluations.acquire(currentProject, aureliaAppProjectEvaluationProfile);
    expect(second.kind).toBe(StaticProjectEvaluationAcquisitionKind.Computed);
    expect(second.generation).not.toBe(first);
  }, 30_000);

  test('retires app, TypeScript, and evaluator generations during explicit analysis-cache clearing', async () => {
    const { runtime, project } = await createEvaluationRuntime();
    const app = await runtime.openApp({ projectKey: project.projectKey });
    const appEvaluation = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile).generation;
    const toolingEvaluation = runtime.projectEvaluations.acquire(
      project,
      resourceConventionToolingEvaluationProfile,
    ).generation;

    const cleared = runtime.clearAnalysisCache().value;
    expect(cleared).not.toBeNull();
    if (cleared == null) {
      throw new Error('Expected analysis-cache clear result.');
    }
    expect(cleared.disposedCachedApps).toBe(1);
    expect(cleared.disposedTypeSystemProjects).toBe(1);
    expect(cleared.disposedStaticProjectEvaluations).toBe(2);
    expect(cleared.remainingTypeSystemProjects).toBe(0);
    expect(cleared.remainingStaticProjectEvaluations).toBe(0);
    expect(runtime.computationLifecycle.readersFor('static-evaluation-ambient-globals:app')).toHaveLength(0);
    expect(app.isCurrent()).toBe(false);
    expect(appEvaluation.isCurrent()).toBe(false);
    expect(toolingEvaluation.isCurrent()).toBe(false);

    const reacquired = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
    expect(reacquired.kind).toBe(StaticProjectEvaluationAcquisitionKind.Computed);
    expect(reacquired.generation).not.toBe(appEvaluation);
  }, 30_000);

  test('keeps app-world-free batch acquisition telemetry opt-in', async () => {
    const { runtime, project } = await createEvaluationRuntime();

    const query = await runtime.answerAppQueries({
      projectKey: project.projectKey,
      queries: [{ kind: SemanticAppQueryKind.UnresolvedModules }],
    });

    expect(query.profile?.appWorldFreeProfile).toBeUndefined();
  });
});

async function createEvaluationRuntime(): Promise<{
  readonly runtime: SemanticRuntime;
  readonly project: SemanticRuntime['workspace']['projects'][number];
  readonly root: string;
}> {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-ls-project-evaluation-computation-'));
  temporaryRoots.push(root);
  writeFileSync(path.join(root, 'entry.ts'), [
    "import { DI } from '@aurelia/kernel';",
    "import './missing';",
    'export const state = { count: 1 };',
    "export const IState = DI.createInterface('IState', builder => builder.instance(state));",
    "export const ISelf = DI.createInterface('ISelf', builder => builder.instance(builder));",
  ].join('\n'), 'utf8');
  writeFileSync(path.join(root, 'vite.config.ts'), [
    "import { aurelia } from '@aurelia/vite-plugin';",
    "import { defineConfig } from 'vite';",
    'export default defineConfig({ plugins: [aurelia()] });',
  ].join('\n'), 'utf8');
  writeFileSync(path.join(root, 'globals.d.ts'), 'declare const FIRST_AMBIENT: string;', 'utf8');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    storeKey: `test:project-evaluation-computation:${path.basename(root)}`,
    projects: [{
      projectKey: 'app',
      rootDir: root,
      sourceFiles: [
        { path: 'entry.ts', role: SourceFileRole.AppSource },
        { path: 'vite.config.ts', role: SourceFileRole.ToolingConfig },
        { path: 'globals.d.ts', role: SourceFileRole.Declaration },
      ],
    }],
  });

  const project = runtime.workspace.projects[0];
  if (project == null) {
    throw new Error('Expected one booted project.');
  }
  return { runtime, project, root };
}

function evaluatedBinding(
  evaluation: StaticProjectEvaluationResult,
  sourcePath: string,
  bindingName: string,
) {
  const source = evaluation.readEvaluatedSources().find((candidate) => candidate.admission.path === sourcePath);
  const value = source?.evaluation.environment.readValue(bindingName) ?? null;
  if (value == null) {
    throw new Error(`Expected evaluated binding ${sourcePath}:${bindingName}.`);
  }
  return value;
}

function readNumberProperty(
  properties: ReadonlyMap<string, EvaluationObjectProperty>,
  name: string,
): number | null {
  const value = properties.get(name)?.value ?? null;
  return value?.kind === EvaluationValueKind.Number ? value.value : null;
}
