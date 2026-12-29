import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { SemanticRuntimeProjectInputRead } from '../src/kernel/project-input.js';
import { ComputationRun } from '../src/kernel/computation-lifecycle.js';
import { ResourceProductDetails } from '../src/resources/product-details.js';
import { ResourceDefinitionConverger } from '../src/resources/resource-definition-converger.js';
import { ResourceRecognitionProjectPass } from '../src/resources/resource-recognition-project-pass.js';
import { TemplateCompilationProjectPass } from '../src/template/template-compilation-project-pass.js';
import { routerReviewApp } from './support/router-review-app.js';

async function board(metadata = "name:'first-card', template") {
  const { root, save, dispose } = routerReviewApp();
  const original = '<span>${title}</span>';
  const changed = '📍\r\n<span>${lost}</span>';
  const set = (text: string) => {
    save('first.html', text);
    utimesSync(path.join(root, 'first.html'), 1700000000, 1700000000);
  };
  set(original);
  for (const [file, name, options] of [
    ['first', 'First', metadata], ['next', 'Next', "name:'next-card', template"],
    ['spare', 'Spare', "name:'spare-card', template"],
  ] as const) {
    save(file + '.ts', `import { customElement } from '@aurelia/runtime-html';
import template from './${file}.html';
@customElement({ ${options} })
export class ${name} { title = 'Ready'; }`);
    if (file !== 'first') save(file + '.html', original);
  }
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { First } from './first';
import { Next } from './next';
import template from './app.html';
@customElement({ name: 'board-app', template, dependencies: [First, Next] }) export class Board {}
new Aurelia().register(StandardConfiguration).app({ host:document.body, component:Board }).start();`);
  save('app.html', '<first-card></first-card><next-card></next-card>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const app = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const recognition = vi.spyOn(ResourceRecognitionProjectPass.prototype, 'recognizeAndEmit');
  const ask = (file = 'first') => {
    const filePath = path.join(root, file + '.html');
    return runtime.answerAppQuery({
      kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'lsp-diagnostics',
      sourceFile: { filePath }, sourceFilePath: filePath, diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true, analysisDepth: 'binding-observation', page: { size: 100 },
    });
  };
  function close() { recognition.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
  return { runtime, app, original, changed, ask, set, save, recognition, close };
}

test('reissue changed bodies and all attachment revisions but execute the current application', async () => {
  const { runtime, app, original, changed, ask, set, recognition, close } = await board();
  try {
    const first = await ask();
    expect(first.value).toMatchObject({ rows: [] });
    const before = app.current()!.emission;
    const slot = before.resources.readDefinitionSourceAttachments().find(x => x.templateSource?.oldText === original)!;
    set(changed);
    expect(receipt(first)?.isCurrent()).toBe(false);
    const start = changed.indexOf('lost');
    const next = await ask();
    expect(next.value).toMatchObject({
      rows: [{ diagnosticKind: 'missing-expression-member', source: { path: 'first.html', start, end: start + 4 } }],
    });
    const current = app.current()!.emission;
    expect(current.appWorld === before.appWorld).toBe(false);
    expect(current.evaluation === before.evaluation).toBe(false);
    expect(current.evaluation.project === current.project).toBe(true);
    expect(current.configuration.project === current.project).toBe(true);
    expect(current.preTemplate.packageCapture.graph === before.preTemplate.packageCapture.graph).toBe(true);
    const attachments = current.resources.readDefinitionSourceAttachments();
    expect(attachments.every(x => x.projectInputRevision === current.project.inputGeneration.revision)).toBe(true);
    const updated = attachments.find(x => x.templateSource?.oldText === changed)!;
    const detail = runtime.workspace.store.readProductDetail(ResourceProductDetails.Definition, updated.definitionProductHandle);
    expect(detail).toMatchObject({ template: { markup: changed }, contributions: [{ template: { markup: changed } }] });
    expect(slot.templateSource?.oldText).toBe(original);
    set(original);
    expect(receipt(next)?.isCurrent()).toBe(false);
    expect((await ask()).value).toEqual(first.value);
    expect(recognition).toHaveBeenCalledTimes(1);
    expect(updated.templateSource?.oldText).toBe(changed);
  } finally { close(); }
}, 90_000);

test('validate a common current input once while installing declarations and the pre-template child', async () => {
  const { ask, close } = await board();
  const validate = SemanticRuntimeProjectInputRead.prototype.validate;
  const install = ComputationRun.prototype.tryInstallChild;
  const seen: string[] = [];
  let phase = '';
  try {
    vi.spyOn(SemanticRuntimeProjectInputRead.prototype, 'validate').mockImplementation(function (
      this: SemanticRuntimeProjectInputRead, proof,
    ) {
      if (phase && this.descriptor.kind === 'file-content' && path.basename(this.descriptor.fileName) === 'first.html') {
        seen.push(phase);
      }
      return validate.call(this, proof);
    });
    await ask();
    vi.spyOn(ComputationRun.prototype, 'tryInstallChild').mockImplementation(function (
      this: ComputationRun, locus, rebase,
    ) {
      const current = locus.summary.split(' ')[0]!;
      const tracking = current === 'declarations' || current === 'pre-template';
      if (tracking) phase = current;
      try {
        const result = install.call(this, locus, rebase);
        if (tracking) expect(result).not.toBeNull();
        return result;
      } finally { phase = ''; }
    });
    expect((await ask('next')).value).toMatchObject({ rows: [] });
    expect(seen).toEqual(['declarations']);
  } finally { vi.restoreAllMocks(); close(); }
}, 90_000);

test('a silent peer change after the declaration install still vetoes publication', async () => {
  const { ask, app, original, changed, set, close } = await board();
  const install = ComputationRun.prototype.tryInstallChild;
  try {
    await ask();
    const before = app.current()!;
    let interrupted = false;
    vi.spyOn(ComputationRun.prototype, 'tryInstallChild').mockImplementation(function (
      this: ComputationRun, locus, rebase,
    ) {
      const result = install.call(this, locus, rebase);
      if (result && !interrupted && locus.summary.startsWith('declarations ')) {
        interrupted = true;
        set(original.replace('title', 'other'));
      }
      return result;
    });
    await expect(ask('next')).rejects.toMatchObject({ reason: 'computation-inputs-changed' });
    expect(interrupted).toBe(true);
    expect(before.isAdmitted()).toBe(true);
    expect(before.isCurrent()).toBe(false);
    expect((await ask()).value).toMatchObject({ rows: [{ diagnosticKind: 'missing-expression-member' }] });
    set(changed);
    expect((await ask()).value).toMatchObject({ rows: [{ diagnosticKind: 'missing-expression-member' }] });
    set(original);
    expect((await ask()).value).toMatchObject({ rows: [] });
  } finally { vi.restoreAllMocks(); close(); }
}, 90_000);

test('a failed attempt after renewal cannot corrupt a held declaration or poison the next edit', async () => {
  const { app, ask, original, changed, set, close } = await board();
  const compile = vi.spyOn(TemplateCompilationProjectPass.prototype, 'compileFrontDoors');
  try {
    await ask();
    const held = app.current()!;
    const history = held.emission.resources.readDefinitionSourceAttachments();
    set(changed);
    compile.mockImplementationOnce(() => { throw new Error('stop after renewal'); });
    await expect(ask()).rejects.toThrow('stop after renewal');
    expect(held.isAdmitted()).toBe(true);
    expect(held.isCurrent()).toBe(false);
    expect((await ask()).value).toMatchObject({ rows: [{ diagnosticKind: 'missing-expression-member' }] });
    expect(held.isAdmitted()).toBe(false);
    expect(history.filter(a => a.templateSource?.oldText === original).length).toBeGreaterThan(0);
    expect(history.some(a => a.templateSource?.oldText === changed)).toBe(false);
  } finally { compile.mockRestore(); close(); }
}, 90_000);

test('a declined activation after declaration install starts again without partially staged state', async () => {
  const { ask, close, recognition } = await board();
  const install = ComputationRun.prototype.tryInstallChild;
  const carry = ComputationRun.prototype.tryCarryChild;
  try {
    await ask();
    const pre = (locus: { summary: string }) => locus.summary.startsWith('pre-template ');
    vi.spyOn(ComputationRun.prototype, 'tryInstallChild').mockImplementation(function (
      this: ComputationRun, locus, rebase,
    ) { return pre(locus) ? null : install.call(this, locus, rebase); });
    vi.spyOn(ComputationRun.prototype, 'tryCarryChild').mockImplementation(function (
      this: ComputationRun, locus, rebase,
    ) { return pre(locus) ? null : carry.call(this, locus, rebase); });
    expect((await ask('next')).value).toMatchObject({ rows: [] });
    expect(recognition).toHaveBeenCalledTimes(2);
  } finally { vi.restoreAllMocks(); close(); }
}, 90_000);

test.each([
  "name: template.includes('lost') ? 'moved-card' : 'first-card', template",
  "get name() { return this['templ' + 'ate'] === '' ? 'moved-card' : 'first-card'; }, template",
  "name: (() => 'first-card')(), template, capture: key => key === 'state'",
])('re-examine executable or data-dependent metadata: %s', async metadata => {
  const { ask, changed, set, recognition, close } = await board(metadata);
  try {
    await ask();
    set(changed);
    expect((await ask()).result).toBe('answered');
    expect(recognition).toHaveBeenCalledTimes(2);
  } finally { close(); }
}, 90_000);

test('re-examine executing metadata on the consumer while reissuing unrelated declarations', async () => {
  const { ask, original, changed, set, recognition, close, app } = await board("name: (() => 'first-card')(), template");
  const verify = ResourceDefinitionConverger.prototype.verifyActiveDefinitions;
  const check = vi.spyOn(ResourceDefinitionConverger.prototype, 'verifyActiveDefinitions');
  try {
    const first = await ask();
    set(changed);
    expect((await ask()).value).toMatchObject({ rows: [{ diagnosticKind: 'missing-expression-member' }] });
    expect(check.mock.calls.map(([context]) => context.moduleKey)).toEqual(['first.ts']);
    expect(recognition).toHaveBeenCalledTimes(1);
    const old = app.current()!;
    check.mockImplementationOnce(function (this: ResourceDefinitionConverger, ...args) {
      // Observe after execution in the disposable fork, not before entering it.
      expect(verify.apply(this, args)).toBe(true);
      return false;
    });
    set(original);
    expect((await ask()).value).toEqual(first.value);
    expect(recognition).toHaveBeenCalledTimes(2);
    expect(old.isAdmitted()).toBe(false);
    const current = app.current()!.emission.evaluation.sources.find(s => s.moduleKey === 'first.ts');
    expect(current?.evaluation).toBeDefined();
    expect(current!.evaluation!.environment).not.toBe(check.mock.calls[1]![0].evaluation.environment);
  } finally { check.mockRestore(); close(); }
}, 90_000);
