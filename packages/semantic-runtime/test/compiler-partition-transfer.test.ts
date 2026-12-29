import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SEMANTIC_APP_ENTRY_ACTIVATION_ERROR_CODE } from '../src/configuration/nominated-app-entry.js';
import { ComputationRun, type ComputationState } from '../src/kernel/computation-lifecycle.js';
import { readHotDetailEntry } from '../src/kernel/hot-details.js';
import { readProductDetailEnvelope } from '../src/kernel/product-details.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { routerReviewApp } from './support/router-review-app.js';

const base = "export class Base { caption = 'posted'; }";
const invoice = '<b>📦 ${caption}</b>';
const statement = '<p>${caption}</p><small>${total}</small>';
const ledger = '<i>${caption}</i>';

async function desk() {
  const { root, save, dispose } = routerReviewApp();
  save('base.ts', base);
  for (const [name, markup] of [['Invoice', invoice], ['Statement', statement], ['Ledger', ledger]] as const) {
    const file = name.toLowerCase();
    save(file + '.html', markup);
    save(file + '.ts', `import { customElement } from '@aurelia/runtime-html';
      import { Base } from './base';
      import template from './${file}.html';
      @customElement({ name: '${file}-row', template }) export class ${name} extends Base {}`);
  }
  save('app.html', '<invoice-row></invoice-row><statement-row></statement-row><ledger-row></ledger-row>');
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { Invoice } from './invoice';
    import { Statement } from './statement';
    import { Ledger } from './ledger';
    import template from './app.html';
    @customElement({ name: 'desk-app', dependencies: [Invoice, Statement, Ledger], template }) export class Desk {}
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();
    export function mount(host: HTMLElement) {
      new Aurelia().register(StandardConfiguration).app({ host, component: Statement }).start();
    }`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const store = runtime.workspace.store;
  const boot = store.readKernelCountSnapshot();
  const app = () => runtime.appAnalysisComputations.authorityFor(projectKey).current()!;
  const state = () => runtime.computationLifecycle.readState(app().computationId)!;
  const transition = () => runtime.computationLifecycle.readLatestTransition(app().computationId)!;
  const session = {
    projectKey, analysisDepth: 'binding-observation', appRetention: 'retain-app',
    includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
  } as const;
  const diagnose = (name: string) => {
    const filePath = path.join(root, name + '.html');
    return runtime.answerAppQuery({
      ...session, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFilePath: filePath, sourceFile: { filePath },
    });
  };
  const rename = () => {
    const filePath = path.join(root, 'invoice.html');
    const offset = invoice.indexOf('caption') + 1;
    return runtime.answerAppQuery({
      ...session, kind: 'template-rename', inquiryProfile: 'lsp-cursor', sourceFilePath: filePath, newName: 'summary',
      cursor: { filePath, offset, line: 0, character: offset },
    });
  };
  const clear = () => {
    runtime.sessionAnalysisCacheClear();
    expect(store.readKernelCountSnapshot()).toEqual(boot);
  };
  return {
    runtime, projectKey, app, state, transition, store, diagnose, rename, save, clear,
    close() { runtime.retireWorkspaceIncarnation(); dispose(); },
  };
}

// An answer can look identical while the next app inherits references to
// itself as though they belonged to an external committed producer.
function checkOwnership(state: ComputationState) {
  const owners = new Map(state.children.flatMap(child => child.outputs.map(row => [row.readKey, child.childId] as const)));
  expect(owners.size).toBe(state.outputs.length);
  expect(state.children.flatMap(child => child.reads.filter(read => owners.has(read.readKey)))).toEqual([]);
  expect(state.children.flatMap(child =>
    [...child.candidateReads, ...child.structuralDependencies].filter(read =>
      (owners.get(read.readKey) ?? null) !== read.producerChildId))).toEqual([]);
}

async function expand(workspace: Awaited<ReturnType<typeof desk>>) {
  expect(await workspace.diagnose('invoice')).toMatchObject({ result: 'answered', value: { rows: [] } });
  const first = workspace.app();
  expect(first.emission.templates.runtimeScope?.files).toHaveLength(1);
  const second = await workspace.diagnose('statement');
  const start = statement.indexOf('total');
  expect(second).toMatchObject({ result: 'answered', value: { rows: [{
    diagnosticKind: 'missing-expression-member', source: { path: 'statement.html', start, end: start + 5 },
  }] } });
  expect(first.isAdmitted()).toBe(false);
  const app = workspace.app();
  expect(app.emission.templates.runtimeScope?.files).toHaveLength(2);
  expect(app.emission.templates.resources.map(row => row.compilation.definition.name)).not.toContain('ledger-row');
  // A decline followed by a correct ordinary carry is not a test of installation.
  const installed = workspace.transition().children.filter(child => child.installedRecordCount > 0);
  expect(installed.map(child => child.locus.kind)).toEqual(expect.arrayContaining([
    'aurelia-app-analysis-phase', 'template-compilation',
  ]));
  checkOwnership(workspace.state());
  return app;
}

test('a wider AOT request transfers every compiler family, including the unvisited view, on the ordinary app basis', async () => {
  const workspace = await desk();
  const { runtime, projectKey, save, clear } = workspace;
  const transfer = async () => {
    const app = await runtime.openApp({
      projectKey, analysisDepth: 'binding-observation', templateAnalysisBreadth: 'app-aggregate',
      includeAuthoringTemplates: false, includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
    });
    expect(app.emission.templates.runtimeScope).toBeNull();
    expect(app.emission.templates.frontDoor.families.every(row => row.occurrencePrecedentsRequested)).toBe(true);
    return materializeSemanticAppTemplateCompilerHandoffs({ app });
  };
  try {
    const narrow = await expand(workspace);
    const warm = await transfer();
    expect(narrow.isAdmitted()).toBe(false);
    expect(workspace.transition().installedRecordCount).toBe(0);
    expect(warm.resources.map(row => row.resourceName).sort()).toEqual(['desk-app', 'invoice-row', 'ledger-row', 'statement-row']);
    expect(warm.resources.every(row => row.state === 'exact')).toBe(true);
    clear();
    expect(await transfer()).toEqual(warm);
    save('ledger.html', ledger.replace('caption', 'balance'));
    const current = await transfer();
    const source = (batch: typeof warm) => batch.resources.find(row => row.resourceName === 'ledger-row')!.value!.source.markup;
    expect(source(current)).toBe('<i>${balance}</i>');
    expect(source(warm)).toBe(ledger);
    clear();
  } finally { workspace.close(); }
}, 60_000);

test('a refused nomination leaves the live partition intact; a new root cannot contaminate the following project rename', async () => {
  const workspace = await desk();
  const nominate = (name: string) => workspace.runtime.openApp({
    projectKey: workspace.projectKey, analysisDepth: 'binding-observation', applicationEntrypointPolicy: 'aggregate-independent-graphs',
    nominatedEntry: { sourceFilePath: 'app.ts', callable: { kind: 'export', name },
      arguments: [{ kind: 'host-environment', path: '#alternate-host' }] },
  });
  try {
    const held = await expand(workspace);
    await expect(nominate('missing')).rejects.toMatchObject({ code: SEMANTIC_APP_ENTRY_ACTIVATION_ERROR_CODE });
    expect(workspace.app() === held).toBe(true);
    const alternate = await nominate('mount');
    expect(workspace.transition().installedRecordCount).toBe(0);
    expect(held.isAdmitted()).toBe(false);
    expect(alternate.emission.configuration.readConfiguration().appRoots.map(root => root.component?.localName).sort())
      .toEqual(['Desk', 'Statement']);
    expect(alternate.emission.templates.resources.filter(row => row.compilation.definition.name === 'statement-row')).toHaveLength(2);
    const rename = await workspace.rename();
    expect(alternate.isCurrent()).toBe(false);
    const sources = { 'base.ts': base, 'invoice.html': invoice, 'ledger.html': ledger, 'statement.html': statement };
    const edits = Object.entries(sources).map(([path, text]) => {
      const start = text.indexOf('caption');
      return { source: { path, start, end: start + 'caption'.length }, oldText: 'caption', newText: 'summary' };
    });
    expect(rename).toMatchObject({ result: 'answered', coverage: 'complete', value: { status: 'available', edits } });
    expect(workspace.app().emission.configuration.readConfiguration().appRoots).toHaveLength(1);
    expect(workspace.transition().installedRecordCount).toBe(0);
    workspace.clear();
  } finally { workspace.close(); }
}, 60_000);

test('late interruption of a sibling transfer preserves the admitted outputs and allows retry, edit and undo', async () => {
  const workspace = await desk();
  const { store, diagnose, app, state, save } = workspace;
  try {
    const answer = await diagnose('invoice');
    const held = app();
    const previous = state();
    const manifest = previous.publication;
    const snapshot = () => [
      ...manifest.recordHandles.flatMap(handle => [
        store.read(handle), store.readRecordRevision(handle), store.readRecordLifetimeOrdinal(handle),
      ]),
      ...manifest.productDetailHandles.map(handle => store.productDetails.readEntry(handle)),
      ...manifest.hotDetailHandles.map(handle => store.hotDetails.readEntry(handle)),
    ];
    const before = snapshot();
    const stop = new Error('interrupted after checking the new app');
    const replace = store.replaceOwnedPublicationCandidate.bind(store);
    // Capture each object's first binding before staging. Some materializers
    // supply an envelope; other bindings exist only while the candidate is live.
    const products = new Map<unknown, ReturnType<typeof readProductDetailEnvelope>>();
    const hot = new Map<unknown, ReturnType<typeof readHotDetailEntry>>();
    const publish = ComputationRun.prototype.publish;
    const capture = vi.spyOn(ComputationRun.prototype, 'publish').mockImplementation(function (this: ComputationRun, plan) {
      if (this.locus.kind === 'aurelia-app-analysis') {
        for (const { detail } of plan.productDetails) {
          if (!products.has(detail)) products.set(detail, readProductDetailEnvelope(detail));
        }
        for (const { detail } of plan.hotDetails) {
          if (!hot.has(detail)) hot.set(detail, readHotDetailEntry(detail));
        }
      }
      return publish.call(this, plan);
    });
    const interrupt = vi.spyOn(store, 'replaceOwnedPublicationCandidate').mockImplementation((next, owner, checks, lifetime) => {
      if (!next.installedRecordRevisions.size) return replace(next, owner, checks, lifetime);
      return replace(next, owner, {
        ...checks, validateCurrent() { checks.validateCurrent(); throw stop; },
      }, lifetime);
    });
    try { await expect(diagnose('statement')).rejects.toBe(stop); }
    finally { interrupt.mockRestore(); capture.mockRestore(); }
    expect(app() === held && state() === previous).toBe(true);
    expect(snapshot().every((value, i) => value != null && value === before[i])).toBe(true);
    expect(products.size).toBeGreaterThan(0);
    expect(hot.size).toBeGreaterThan(0);
    expect([...products].every(([detail, prior]) => readProductDetailEnvelope(detail) === prior)).toBe(true);
    expect([...hot].every(([detail, prior]) => readHotDetailEntry(detail) === prior)).toBe(true);
    expect(receipt(answer)?.isCurrent()).toBe(true);
    await expand(workspace);
    const missing = await diagnose('statement');
    save('statement.html', statement.replace('total', 'caption'));
    expect(await diagnose('statement')).toMatchObject({ result: 'answered', value: { rows: [] } });
    expect(workspace.transition().installedRecordCount).toBe(0);
    expect(receipt(missing)?.isCurrent()).toBe(false);
    save('statement.html', statement);
    expect((await diagnose('statement')).value).toEqual(missing.value);
    expect(workspace.transition().installedRecordCount).toBe(0);
    workspace.clear();
  } finally { workspace.close(); }
}, 60_000);

test('an edit carries the unopened sibling, not the old attribute mapper or its source offsets', async () => {
  const workspace = await desk();
  const { diagnose, save, app, store } = workspace;
  const initial = '<input type="text" value.bind="caption">';
  const changed = '<!--📦-->\r\n<input type="checkbox" value.bind="caption"><b>${gone}</b>';
  const compiled = (name: string) => app().emission.templates.frontDoor.appCompilations
    .find(row => row.definition.name === name)!;
  const check = (html: string, type: string, mode: string) => {
    const row = compiled('invoice-row');
    expect(row.unit.templateSource.markup).toBe(html);
    const attr = row.html.attributes.find(item => item.rawName === 'value.bind')!;
    const start = html.indexOf('caption');
    expect(store.read(attr.valueAddressHandle!)).toMatchObject({ start, end: start + 'caption'.length });
    expect(row.attributeOwnerProgression.siteForAttribute(attr.productHandle)?.ownerView?.getAttribute('type')).toBe(type);
    expect(row.bindingCommandLowering.instructions).toContainEqual(
      expect.objectContaining({ targetProperty: 'value', bindingMode: mode }),
    );
  };
  try {
    save('invoice.html', initial);
    const first = await diagnose('invoice');
    check(initial, 'text', 'two-way');
    const before = compiled('invoice-row').compiledTemplate;
    const sibling = compiled('ledger-row').compiledTemplate;
    save('invoice.html', changed);
    const edited = await diagnose('invoice');
    expect(receipt(first)?.isCurrent()).toBe(false);
    const start = changed.indexOf('gone');
    const missing = expect.objectContaining({
      diagnosticKind: 'missing-expression-member',
      source: expect.objectContaining({ path: 'invoice.html', start, end: start + 4 }),
    });
    expect(edited).toMatchObject({ result: 'answered', value: { rows: expect.arrayContaining([missing]) } });
    expect(compiled('invoice-row').compiledTemplate === before).toBe(false);
    expect(compiled('ledger-row').compiledTemplate === sibling).toBe(true);
    check(changed, 'checkbox', 'to-view');
    save('invoice.html', initial);
    expect((await diagnose('invoice')).value).toEqual(first.value);
    expect(receipt(edited)?.isCurrent()).toBe(false);
    check(initial, 'text', 'two-way');
    expect(compiled('ledger-row').compiledTemplate === sibling).toBe(true);
    checkOwnership(workspace.state());
    workspace.clear();
  } finally { workspace.close(); }
}, 60_000);
