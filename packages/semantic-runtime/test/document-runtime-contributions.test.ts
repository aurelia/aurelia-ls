import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ComputationRun } from '../src/kernel/computation-lifecycle.js';
import { TemplateCompilationProjectPass } from '../src/template/template-compilation-project-pass.js';
import { routerReviewApp } from './support/router-review-app.js';

async function desk(evaluate = false) {
  const { root, save, dispose } = routerReviewApp();
  const names = ['North', 'South', 'West', 'East'];
  const file = (name: string) => path.join(root, name.toLowerCase() + '.html');
  const view = '<b>${title}</b><span>${missing}</span>';
  function writer(active: boolean) {
    save('east.html', view + (active ? '<div as-element="north-row" title.bind="cost"></div>'
      : '<div data-probe="north-row" title.bind="cost"></div>'));
    utimesSync(file('East'), 1700000000, 1700000000);
  }
  for (const name of names) {
    const stem = name.toLowerCase();
    save(stem + '.html', view + (evaluate && name === 'North' ? '<let subtotal.bind="fee"></let>' : ''));
    save(stem + '.ts', `import { customElement, bindable } from '@aurelia/runtime-html';
      import template from './${stem}.html';
      @customElement({ name: '${stem}-row', template })
      export class ${name} { @bindable title = 'local'; cost = 7; get fee() { return this.cost; } }`);
  }
  writer(false);
  save('app.html', names.map(name => {
    const tag = name.toLowerCase() + '-row';
    return `<${tag} title.bind="name"></${tag}>`;
  }).join(''));
  save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...names.map(name => `import { ${name} } from './${name.toLowerCase()}';`),
    `@customElement({ name: 'desk-app', template, dependencies: [${names.join(',')}] })`,
    "export class Desk { name = 'Tea'; }",
    'new Aurelia().register(StandardConfiguration, North).app({ host: document.body, component: Desk }).start();',
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const analyze = vi.spyOn(TemplateCompilationProjectPass.prototype, 'analyzeResource');
  const requests = () => analyze.mock.calls.map(([compilation]) => compilation.definition.name);
  const point = view.indexOf('title') + 1;
  async function ask(name: string) {
    analyze.mockClear();
    const filePath = file(name);
    return runtime.answerAppQuery({
      kind: 'template-cursor-info', sourceFilePath: filePath,
      cursor: { filePath, line: 0, character: point, offset: point },
      appRetention: 'retain-app', inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation',
      includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
    });
  }
  return {
    runtime, authority, writer, ask, analyze, requests,
    close() { analyze.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); },
  };
}

test('document growth retains the executed prefix and reissues the writer under the new authority', async () => {
  const { runtime, ask, authority, writer, requests, close } = await desk();
  try {
    const first = await ask('North');
    expect(first).toMatchObject({ value: { selectedMember: { typeDisplay: 'string' } } });
    expect(requests()).toEqual(['desk-app', 'north-row']);
    const old = authority.current()!;
    const prior = old.emission.templates;
    const south = await ask('South');
    expect(south).toMatchObject({ value: { selectedMember: { typeDisplay: 'string' } } });
    expect(requests()).toEqual(['south-row']);
    expect(old.isAdmitted()).toBe(false);
    expect(prior.expressionWorld.projector.publication.isCurrent()).toBe(false);
    const current = authority.current()!.emission.templates;
    expect(current.expressionWorld.projector.publication.isCurrent()).toBe(true);
    for (const [i, earlier] of prior.resources.entries()) {
      const row = current.resources[i]!;
      expect(row.runtimeAnalysis.runtimeRendering === earlier.runtimeAnalysis.runtimeRendering).toBe(true);
      expect(row.runtimeAnalysis.expressionWorld === current.expressionWorld).toBe(true);
      expect(row.compilation === current.frontDoor.familyForOwner(row.compilation.familyOwnerHandle)!.appCompilations[0]).toBe(true);
    }
    await ask('West');
    expect(requests()).toEqual(['west-row']);
    expect((await ask('North')).value).toEqual(first.value);
    expect(requests()).toEqual([]);

    // A formerly unrequested view can become a real second supplier.
    writer(true);
    expect(await ask('North')).toMatchObject({ value: { selectedMember: { typeDisplay: 'string | number' } } });
    expect(requests()).toEqual(['desk-app', 'east-row', 'north-row']);
    await ask('South');
    expect(requests()).toEqual(['south-row', 'east-row', 'north-row']);
    writer(false);
    expect((await ask('North')).value).toEqual(first.value);
    expect(requests()).toEqual(['desk-app', 'north-row']);

    const full = await runtime.openApp({
      analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local', includeAuthoringTemplates: true,
    });
    expect(full.emission.templates.runtimeScope).toBeNull();
    expect(full.emission.templates.resources).toHaveLength(5);
  } finally { close(); }
}, 90_000);

test('rejecting an expansion after carry cannot retire the incumbent or lend a later suffix', async () => {
  const { ask, authority, analyze, requests, close } = await desk();
  try {
    await ask('North');
    const before = authority.current()!;
    analyze.mockImplementationOnce(() => { throw new Error('stop inside the next group'); });
    await expect(ask('South')).rejects.toThrow('stop inside the next group');
    expect(requests()).toEqual(['south-row']);
    expect(authority.current() === before).toBe(true);
    expect(before.emission.templates.expressionWorld.projector.publication.isCurrent()).toBe(true);
    await ask('South');
    expect(requests()).toEqual(['south-row']);
    const install = ComputationRun.prototype.tryInstallChild;
    let attempts = 0;
    const veto = vi.spyOn(ComputationRun.prototype, 'tryInstallChild').mockImplementation(function (
      this: ComputationRun, locus, rebase,
    ) {
      if (locus.kind === 'template-runtime-contribution' && ++attempts === 2) return null;
      return install.call(this, locus, rebase);
    });
    try {
      expect(await ask('West')).toMatchObject({ value: { selectedMember: { typeDisplay: 'string' } } });
      expect(requests()).toEqual(['north-row', 'south-row', 'west-row']);
    } finally { veto.mockRestore(); }
    await ask('East');
    expect(requests()).toEqual(['east-row']);
  } finally { close(); }
}, 60_000);

test('a modeled getter is not assumed to be free of effects on the next resource', async () => {
  const { ask, requests, close } = await desk(true);
  try {
    await ask('North');
    await ask('South');
    expect(requests()).toEqual(['desk-app', 'north-row', 'south-row']);
  } finally { close(); }
}, 60_000);

test('changing a writer during expansion invalidates the carried analysis before commit; a fresh query sees it', async () => {
  const { ask, authority, writer, close } = await desk();
  try {
    await ask('North');
    const old = authority.current()!;
    const install = ComputationRun.prototype.tryInstallChild;
    let changed = false;
    const crossing = vi.spyOn(ComputationRun.prototype, 'tryInstallChild').mockImplementation(function (
      this: ComputationRun, locus, rebase,
    ) {
      const result = install.call(this, locus, rebase);
      if (!changed && result && locus.kind === 'template-runtime-contribution') {
        changed = true;
        writer(true);
      }
      return result;
    });
    try {
      await expect(ask('South')).rejects.toMatchObject({ reason: 'computation-inputs-changed' });
      expect(changed).toBe(true);
      expect(old.isAdmitted()).toBe(true);
      expect(old.isCurrent()).toBe(false);
    } finally { crossing.mockRestore(); }
    expect(await ask('North')).toMatchObject({ value: { selectedMember: { typeDisplay: 'string | number' } } });
    expect(old.isAdmitted()).toBe(false);
  } finally { close(); }
}, 60_000);
