import { utimesSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { aureliaAppProjectEvaluationProfile as appProfile } from '../src/configuration/aurelia-project-evaluation.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { ComputationCommitState, ComputationReadValidationScope } from '../src/kernel/computation-lifecycle.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';

afterEach(() => vi.restoreAllMocks());

const view = '<p>${label}</p>';
const typo = view.replace('label', 'other');
const augmentation = "import './app'; declare module './app' { interface Desk { other: number; } }";
const idle = 'export const id = 1;'.padEnd(augmentation.length);
const missing = { rows: [{ diagnosticKind: 'missing-expression-member', source: { start: 5, end: 10 } }] };

async function fixture(checkpoint?: () => void) {
  const app = routerReviewApp();
  const filePath = path.join(app.root, 'app.html');
  const slot = (text: string) => {
    app.save('slot.ts', text);
    utimesSync(path.join(app.root, 'slot.ts'), 1700000000, 1700000000);
  };
  slot(idle);
  app.save('app.html', view);
  app.save('app.ts', [
    "import { customElement, Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "@customElement({name:'ticket-desk', template}) export class Desk { label = 'A'; }",
    "new Aurelia().register(StandardConfiguration).app({host:document.body, component:Desk}).start();",
  ].join('\n'));
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(null, checkpoint));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root, projectInputAuthority: inputs });
  const edit = (text: string) => {
    app.save('app.html', text);
    inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, filePath)]);
  };
  const report = async () => (await runtime.answerAppQuery({
    kind: 'app-diagnostics', sourceFilePath: filePath, sourceFile: { filePath }, appRetention: 'retain-app',
    inquiryProfile: 'lsp-diagnostics', analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    includeAuthoringTemplates: true,
  })).value;
  return {
    inputs, edit, report, slot, apps: runtime.appAnalysisComputations, evaluator: runtime.projectEvaluations,
    close() { runtime.retireWorkspaceIncarnation(); app.dispose(); },
  };
}

test('typo and repair each spend just their own failed release probe in a fresh acquisition scope', async () => {
  const { report, edit, evaluator, close } = await fixture();
  try {
    expect(await report()).toMatchObject({ rows: [] });
    const probes = vi.spyOn(evaluator, 'probeCurrent');
    const replacements = vi.spyOn(evaluator, 'acquireReplacement');
    for (const text of [typo, view]) {
      probes.mockClear();
      replacements.mockClear();
      edit(text);
      expect(await report()).toMatchObject(text === typo ? missing : { rows: [] });
      const calls = probes.mock.calls;
      const i = calls.findIndex(([, profile]) => profile === appProfile);
      expect(calls.filter(([, profile]) => profile === appProfile)).toHaveLength(1);
      const issued = probes.mock.results[i]!.value.replacementProof;
      expect(issued).toBeTruthy();
      const spent = replacements.mock.calls.filter(([, profile]) => profile === appProfile);
      expect(spent).toHaveLength(1);
      expect(spent[0]![0]).toBe(calls[i]![0]);
      expect(spent[0]![2]).not.toBe(calls[i]![2]);
      expect(spent[0]![3]).toBe(issued);
    }
  } finally { close(); }
}, 60_000);

test('a successful release probe does not replace the preparation proof, even for identical bytes', async () => {
  const { report, inputs, evaluator, close } = await fixture();
  try {
    await report();
    const probes = vi.spyOn(evaluator, 'probeCurrent');
    const replace = vi.spyOn(evaluator, 'acquireReplacement');
    inputs.advance();
    expect(await report()).toMatchObject({ rows: [] });
    const calls = probes.mock.calls.filter(([, profile]) => profile === appProfile);
    expect(calls).toHaveLength(2);
    expect(replace.mock.calls.some(([, profile]) => profile === appProfile)).toBe(false);
  } finally { close(); }
}, 60_000);

test('a project revocation after release prevents consumption, and a later read can recover', async () => {
  const { report, edit, apps, inputs, evaluator, close } = await fixture();
  try {
    await report();
    edit(typo);
    const consume = vi.spyOn(evaluator, 'acquireReplacement');
    const prepare = apps.prepare.bind(apps);
    vi.spyOn(apps, 'prepare').mockImplementationOnce((...args) => {
      inputs.advance();
      return prepare(...args);
    });
    await expect(report()).rejects.toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
    expect(consume).not.toHaveBeenCalled();
    expect(await report()).toMatchObject(missing);
  } finally { close(); }
}, 60_000);

test('cancellation in a fresh replacement pull spends the proof, not the next request', async () => {
  const cancelled = new Error('test: cancelled inside replacement');
  let armed = false;
  const { report, edit, evaluator, close } = await fixture(() => {
    if (armed) { armed = false; throw cancelled; }
  });
  try {
    await report();
    edit(typo);
    const acquire = evaluator.acquireReplacement.bind(evaluator);
    const consume = vi.spyOn(evaluator, 'acquireReplacement').mockImplementationOnce((...args) => {
      armed = true;
      return acquire(...args);
    });
    await expect(report()).rejects.toBe(cancelled);
    const [project, profile, , proof] = consume.mock.calls[0]!;
    expect(profile).toBe(appProfile);
    expect(() => acquire(project, profile, new ComputationReadValidationScope(), proof))
      .toThrow(/exact failed current-generation probe/u);
    expect(await report()).toMatchObject(missing);
  } finally { close(); }
}, 60_000);

test.each(['before', 'during'] as const)('a newer evaluator installed %s replacement survives the handoff', async when => {
  let interrupt: (() => void) | undefined;
  const { report, edit, apps, evaluator, close } = await fixture(() => {
    const run = interrupt;
    interrupt = undefined;
    run?.();
  });
  try {
    await report();
    edit(typo);
    const prepare = apps.prepare.bind(apps);
    let reused = false;
    vi.spyOn(apps, 'prepare').mockImplementationOnce((project, ...args) => {
      let newer: object | undefined;
      const install = () => {
        newer = evaluator.acquire(project, appProfile).generation;
      };
      // The first host pull in preparation can itself install another evaluator.
      // Unlike installing it before prepare(), this crosses the initial identity test.
      if (when === 'before') install();
      else interrupt = install;
      const attempt = prepare(project, ...args);
      reused = attempt.candidateEmission.preTemplate.evaluationGeneration === newer;
      return attempt;
    });
    expect(await report()).toMatchObject(missing);
    expect(reused).toBe(true);
  } finally { close(); }
}, 60_000);

test('a silent new augmentation vetoes app commit after the handoff, not just later delivery', async () => {
  const { report, edit, slot, apps, close } = await fixture();
  try {
    await report();
    edit(typo);
    const prepare = apps.prepare.bind(apps);
    let outcome: ComputationCommitState | undefined;
    vi.spyOn(apps, 'prepare').mockImplementationOnce((...args) => {
      const attempt = prepare(...args);
      const commit = attempt.commit.bind(attempt);
      vi.spyOn(attempt, 'commit').mockImplementationOnce(() => {
        slot(augmentation);
        const result = commit();
        outcome = result.commit.state;
        return result;
      });
      return attempt;
    });
    await expect(report()).rejects.toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
    expect(outcome).toBe(ComputationCommitState.RejectedInputsChanged);
    expect(await report()).toMatchObject({ rows: [] });
    slot(idle);
    expect(await report()).toMatchObject(missing);
  } finally { close(); }
}, 60_000);
