import { mkdirSync, utimesSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { ComputationCommitState } from '../src/kernel/computation-lifecycle.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { observeSemanticRuntimePhases } from '../src/telemetry/phase.js';
import { routerReviewApp } from './support/router-review-app.js';

const owner = `import { customElement, Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import type { Invoice } from 'billing';
import template from './app.html';
@customElement({ name: 'invoice-view', template, capture: name => name === 'title' })
export class InvoiceView { invoice!: Invoice; }
new Aurelia().register(StandardConfiguration).app({host:document.body, component:InvoiceView}).start();`;

async function fixture(onOwnerRead?: () => void) {
  const app = routerReviewApp();
  const declaration = 'node_modules/billing/index.d.ts';
  mkdirSync(path.dirname(path.join(app.root, declaration)), { recursive: true });
  const save = (type: 'string' | 'number') => {
    app.save(declaration, `export interface Invoice { total:${type}; }`);
    utimesSync(path.join(app.root, declaration), 1700000000, 1700000000);
  };
  save('number');
  app.save('app.html', '<p>${invoice.total}</p>');
  app.save('app.ts', owner);
  let pulls = 0;
  const host = new NodeSemanticRuntimeProjectInputHost({
    readFile(name) {
      if (path.resolve(name) === path.join(app.root, declaration)) pulls++;
      if (path.resolve(name) === path.join(app.root, 'app.ts')) onOwnerRead?.();
      return undefined;
    },
    fileExists: () => undefined,
  });
  const inputs = new SemanticRuntimeProjectInputAuthority(host);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectInputAuthority: inputs });
  const project = runtime.workspace.projects[0]!;
  const service = runtime.appAnalysisComputations;
  const prepare = () => service.prepare(project, { analysisDepth: 'binding-observation' });
  return { app, runtime, inputs, project, prepare, save, pulls: () => pulls };
}

test('the app takes the freshly committed Program once and proves its declaration again at publication', async () => {
  const { app, runtime, inputs, project, prepare, save, pulls } = await fixture();
  try {
    const attempt = prepare();
    expect(pulls()).toBe(2); // one actual TS load and the independent checker commit
    save('string');
    const result = attempt.commit();
    expect(result.commit.state).toBe(ComputationCommitState.RejectedInputsChanged);
    expect(result.commit.transition.invalidReads).toContainEqual(expect.objectContaining({
      domain: 'type-system-project-generation', changedFacets: ['file-content'],
    }));
    expect(pulls()).toBe(3);
    expect(runtime.appAnalysisComputations.authorityFor(project.projectKey).committed()).toBeNull();
    expect(inputs.currentEventSequence).toBe(0);
    const filePath = path.join(app.root, 'app.html');
    const answer = await runtime.answerAppQuery({
      kind: 'template-cursor-info', sourceFilePath: filePath, analysisDepth: 'binding-observation',
      cursor: { filePath, line: 0, character: 14, offset: 14 },
    });
    expect(answer.value).toMatchObject({ selectedMember: { name: 'total', typeDisplay: 'string' } });
  } finally { app.dispose(); }
}, 60_000);

test('binding composition does not re-pull the evaluator, but both published sets guard every use', async () => {
  let composing = false, compositions = 0, pulls = 0;
  const { app, prepare } = await fixture(() => { if (composing) pulls++; });
  const stop = observeSemanticRuntimePhases((phase, status) => {
    if (phase !== 'app-world-composition') return;
    composing = status === 'started';
    if (composing) compositions++;
  });
  try {
    const result = prepare().commit();
    expect(result.commit.state).toBe(ComputationCommitState.Committed);
    expect(compositions).toBe(1);
    expect(pulls).toBe(0);
    const world = result.committedGeneration!.emission.appWorld;
    const project = world.resourceCallableBindings;
    const compiler = world.compilerWorlds[0]!.callableBindings;
    const [binding] = project.readBindings();
    expect(binding).toBeDefined();
    expect(compiler.target(binding!.slot)).toBe(binding!.target);
    app.save('app.ts', owner.replace('title', 'class'));
    for (const bindings of [project, compiler]) {
      expect(() => bindings.readBindings()).toThrow(SemanticRuntimeAnalysisCurrentnessError);
      expect(() => bindings.target(binding!.slot)).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    }
  } finally { stop(); app.dispose(); }
}, 60_000);
