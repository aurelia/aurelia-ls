import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationAttempt } from '../src/configuration/app-analysis-computation.js';
import { ComputationRun } from '../src/kernel/computation-lifecycle.js';
import { TemplateCompilationLocus } from '../src/template/template-compilation-cohort.js';
import { routerReviewApp } from './support/router-review-app.js';

async function catalogue() {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import app from './app.html';
    import list from './list.html';
    import totals from './totals.html';
    import basket from './basket.html';
    @customElement({ name: 'price-list', template: list }) export class PriceList { price = 3; }
    @customElement({ name: 'price-totals', template: totals }) export class PriceTotals { sum = 42; }
    @customElement({ name: 'basket-view', template: basket }) export class Basket {}
    @customElement({ name: 'catalogue-app', template: app }) export class App {}
    new Aurelia().register(StandardConfiguration, PriceList, PriceTotals, Basket)
      .app({ host: document.body, component: App }).start();`);
  save('app.html', '<price-list></price-list><price-totals></price-totals><basket-view></basket-view>');
  save('list.html', '<p>${price}</p>');
  save('totals.html', '<p>${sum} ${tax}</p>');
  save('basket.html', '<p>Basket</p>');
  save('draft.ts', `import { customElement } from '@aurelia/runtime-html';
    import template from './draft.html';
    @customElement({ name: 'draft-invoice', template }) export class Draft {}`);
  save('draft.html', '<p>${recipient}</p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = runtime.appAnalysisComputations.authorityFor(projectKey);
  const latest = () => runtime.computationLifecycle.readLatestTransition(authority.admitted()!.computationId)!;
  const diagnose = (name: string) => {
    const filePath = path.join(root, name + '.html');
    return runtime.answerAppQuery({
      kind: 'app-diagnostics', analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local',
      inquiryProfile: 'lsp-diagnostics', sourceFilePath: filePath, sourceFile: { filePath },
      includeAuthoringTemplates: true, diagnosticProjection: 'type-projection', appRetention: 'retain-app',
    });
  };
  return { runtime, projectKey, authority, latest, diagnose, save,
    close() { runtime.retireWorkspaceIncarnation(); dispose(); } };
}

test('a document can extend ownership and visit another family without replacing the active compiler', async () => {
  const { runtime, projectKey, authority, latest, diagnose, save, close } = await catalogue();
  try {
    const boot = runtime.workspace.store.readKernelCountSnapshot();
    const overview = await runtime.answerAppQuery({
      kind: 'template-document-ownership', projectKey, analysisDepth: 'runtime-topology',
      templateAnalysisBreadth: 'resource-local', inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
      includeAuthoringTemplates: false,
    });
    const owner = authority.ownership()!;
    const compiler = owner.emission.preTemplate;
    expect(latest().installedRecordCount).toBe(0);

    // Discard after the candidate has prepared all its children. The compact
    // graph is still the sole incumbent; no temporary producer escapes.
    const discard = vi.spyOn(AureliaAppWorldProjectComputationAttempt.prototype, 'commit')
      .mockImplementationOnce(function (this: AureliaAppWorldProjectComputationAttempt) {
        this.discard();
        throw new Error('interrupted first editor');
      });
    try { await expect(diagnose('list')).rejects.toThrow('interrupted first editor'); }
    finally { discard.mockRestore(); }
    expect(authority.ownership() === owner && owner.isCurrent()).toBe(true);
    expect(authority.current()).toBeNull();

    const list = await diagnose('list');
    expect(list).toMatchObject({ result: 'answered', value: { rows: [] } });
    expect(latest().installedRecordCount).toBeGreaterThan(0);
    const first = authority.current()!;
    expect(first.emission.resourceIndex === compiler.resourceIndex).toBe(true);
    expect(first.emission.templates.runtimeScope?.files).toHaveLength(1);
    const totals = await diagnose('totals');
    expect(totals).toMatchObject({ value: { rows: [{
      diagnosticKind: 'missing-expression-member', source: { path: 'totals.html', start: 12, end: 15 },
    }] } });
    const pair = authority.current()!;
    expect(pair.emission.templates.runtimeScope?.files).toHaveLength(2);
    const active = latest().children.filter(child => child.locus.kind === 'template-compilation');
    expect(active).toHaveLength(4);
    expect(active.every(child => child.installedRecordCount > 0)).toBe(true);
    expect(first.isAdmitted()).toBe(false);
    expect((await diagnose('list')).value).toEqual(list.value);
    expect(authority.current() === pair).toBe(true);
    expect(receipt(overview)?.isCurrent()).toBe(true);

    save('totals.html', '<p>${sum}</p>');
    expect(await diagnose('totals')).toMatchObject({ value: { rows: [] } });
    expect(latest().installedRecordCount).toBe(0);
    expect(receipt(totals)?.isCurrent()).toBe(false);
    runtime.sessionAnalysisCacheClear();
    expect(runtime.workspace.store.readKernelCountSnapshot()).toEqual(boot);
  } finally { close(); }
}, 90_000);

test('a declined family keeps ordinary carry; a supplemental authoring world never becomes an app family', async () => {
  const { projectKey, authority, latest, diagnose, close } = await catalogue();
  try {
    const draft = await diagnose('draft');
    expect(draft).toMatchObject({ value: { rows: [{
      diagnosticKind: 'missing-expression-member', source: { path: 'draft.html', start: 5, end: 14 },
    }] } });
    const initial = authority.current()!.emission.templates;
    const standalone = initial.frontDoor.authoringCompilations[0]!;
    const key = (owner: typeof standalone) =>
      new TemplateCompilationLocus(projectKey, owner.familyOwnerHandle).reconciliationKey;
    const refuse = key(initial.frontDoor.appCompilations[0]!);
    const install = ComputationRun.prototype.tryInstallChild;
    const attempted = new Set<string>();
    const hook = vi.spyOn(ComputationRun.prototype, 'tryInstallChild')
      .mockImplementation(function (this: ComputationRun, locus, rebase) {
        attempted.add(locus.reconciliationKey);
        return locus.reconciliationKey === refuse ? null : install.call(this, locus, rebase);
      });
    try { expect(await diagnose('list')).toMatchObject({ value: { rows: [] } }); }
    finally { hook.mockRestore(); }
    expect(attempted.has(refuse)).toBe(true);
    expect(attempted.has(key(standalone))).toBe(false);
    const families = latest().children.filter(child => child.locus.kind === 'template-compilation');
    expect(families.find(child => child.locus.reconciliationKey === refuse))
      .toMatchObject({ kind: 'carried', installedRecordCount: 0 });
    expect(families.find(child => child.locus.reconciliationKey === key(standalone))?.installedRecordCount).toBe(0);
    expect((await diagnose('draft')).value).toEqual(draft.value);
  } finally { close(); }
}, 90_000);

test('rebasing installed inputs samples each template once but checks for late edits again at commit', async () => {
  const { runtime, projectKey, authority, diagnose, save, close } = await catalogue();
  try {
    const overview = await runtime.answerAppQuery({
      kind: 'template-document-ownership', projectKey, analysisDepth: 'runtime-topology',
      templateAnalysisBreadth: 'resource-local', inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
      includeAuthoringTemplates: false,
    });
    const owner = authority.ownership()!;
    const host = runtime.workspace.projectInputAuthority.host;
    const read = host.readFile.bind(host);
    const install = ComputationRun.prototype.tryInstallChild;
    const commit = AureliaAppWorldProjectComputationAttempt.prototype.commit;
    let sampling = false;
    let preTemplatePulls = 0;
    let finalPulls = 0;
    let changed = false;
    const watch = vi.spyOn(host, 'readFile').mockImplementation(file => {
      if (path.basename(file) === 'list.html') {
        if (sampling) preTemplatePulls++;
        if (changed) finalPulls++;
      }
      return read(file);
    });
    const sample = vi.spyOn(ComputationRun.prototype, 'tryInstallChild')
      .mockImplementation(function (this: ComputationRun, locus, rebase) {
        sampling = locus.kind === 'aurelia-app-analysis-phase';
        try { return install.call(this, locus, rebase); } finally { sampling = false; }
      });
    const interrupt = vi.spyOn(AureliaAppWorldProjectComputationAttempt.prototype, 'commit')
      .mockImplementationOnce(function (this: AureliaAppWorldProjectComputationAttempt) {
        save('list.html', '<p>${missing}</p>');
        changed = true;
        return commit.call(this);
      });
    try {
      await expect(diagnose('list')).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_ANALYSIS_CURRENTNESS_CHANGED' });
    } finally { interrupt.mockRestore(); sample.mockRestore(); watch.mockRestore(); }
    expect(preTemplatePulls).toBe(1);
    expect(finalPulls).toBeGreaterThan(0);
    expect(authority.ownership() === owner).toBe(true);
    expect(receipt(overview)?.isCurrent()).toBe(false);
    expect(await diagnose('list')).toMatchObject({ value: { rows: [{
      diagnosticKind: 'missing-expression-member', source: { path: 'list.html', start: 5, end: 12 },
    }] } });
  } finally { close(); }
}, 90_000);
