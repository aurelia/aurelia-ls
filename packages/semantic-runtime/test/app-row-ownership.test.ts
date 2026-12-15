import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { SemanticObservedDependencyLocusKind, type SemanticTemplateCompilationResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { capturedAttributeSyntaxForDynamicInstruction } from '../src/template/runtime-resource-ownership.js';

test('summaries and operation rows count captured instructions under their author, not each rendering host', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/template-spread-capture-semantics');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const summary = app.summary().value;
    const topology = app.appTopology().value;
    const compilations = app.ask({ kind: 'template-compilations', page: { size: 100 } }).value as SemanticTemplateCompilationResult;
    const operations = app.targetOperations({ size: 100 }, 'handles').value.rows;
    let total = 0;
    for (const resource of app.emission.templates.resources) {
      const { compilation, runtimeAnalysis } = resource;
      const name = compilation.definition.name;
      const rendering = runtimeAnalysis.runtimeRendering;
      // Independent direction: start with each authored instruction and follow its rendered contexts.
      const captured = [...rendering.dynamicInstructions, ...runtimeAnalysis.runtimeComposition.spreads.instructions]
        .filter(instruction => capturedAttributeSyntaxForDynamicInstruction(resource, instruction) != null);
      const bindings = [...compilation.compiledTemplate.instructions, ...captured]
        .flatMap(instruction => rendering.readBindingsForInstruction(instruction.productHandle));
      if (name === 'template-spread-capture-semantics-app') {
        expect(captured.length).toBeGreaterThan(0);
        expect(bindings.length).toBeGreaterThan(0);
        expect(rendering.bindings.length).toBeGreaterThan(bindings.length);
      }
      const rows = operations.filter(row => row.definitionName === name);
      const bound = rows.filter(row => row.handles?.bindingProductHandle != null);
      const owners = new Set(bindings.map(binding => binding.productHandle));
      for (const row of bound) expect(owners.has(row.handles!.bindingProductHandle!)).toBe(true);
      const expected = {
        runtimeBindings: bindings.length,
        runtimeTargetOperations: rows.length,
        runtimeBindingTargetOperations: bound.length,
        runtimeRendererTargetOperations: rows.length - bound.length,
      };
      expect(compilations.rows.find(row => row.definitionName === name)).toMatchObject(expected);
      expect(topology.components.find(component => component.elementName === name)?.template).toMatchObject(expected);
      total += bindings.length;
    }
    expect(summary.runtimeBindings).toBe(total);
    expect(summary.runtimeTargetOperations).toBe(operations.length);
    expect(summary.runtimeRendererTargetOperations).toBeGreaterThan(0);
    expect(summary.runtimeBindingTargetOperations).toBeGreaterThan(0);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 45_000);

test('named tables share claim and depth policy without conflating aliases, partial answers or loci', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/mixed-form-surfaces');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-targets' });
    expect(app.observationIssues()).toMatchObject({ result: 'answered', coverage: 'open' });
    for (const result of [app.bindingDataFlows(), app.bindingDataFlowSummary(), app.i18nTranslationBindings()]) {
      expect(result).toMatchObject({
        result: 'unsupported', coverage: 'not-applicable',
        summary: expect.stringContaining("require analysisDepth='binding-observation'"),
      });
    }

    const page = { size: 1 };
    const first = app.targetOperations(page, 'handles');
    const alias = app.bindingTargetOperations(page, 'handles');
    expect(first.value.rows[0]?.handles).toBeDefined();
    expect(alias.value).toEqual(first.value);
    expect(semanticRuntimeAnalysisReceiptFor(first)?.isCurrent()).toBe(true);
    const next = { ...page, cursor: first.page!.nextCursor! };
    expect(next.cursor).toBeTruthy();
    expect(app.targetOperations(next, 'handles').value.rows).toHaveLength(1);
    expect(app.bindingTargetOperations(next, 'handles')).toMatchObject({
      result: 'invalid', page: { cursorProblem: { kind: 'query-mismatch' } },
    });

    const deep = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const sample = deep.bindingObservedDependencies({ size: 1 }).value.rows[0]!;
    const locus = { kind: SemanticObservedDependencyLocusKind.Owner, ownerKey: sample.owner.ownerKey } as const;
    const direct = deep.bindingObservedDependencies({ size: 0 }, 'compact', locus);
    expect(direct.page!.totalRows).toBeGreaterThan(0);
    expect(direct.page!.totalRows).toBeLessThan(deep.bindingObservedDependencies({ size: 0 }).page!.totalRows);
    const query = { kind: 'binding-observed-dependencies', observedDependencyLocus: locus, page: { size: 0 } } as const;
    const batch = await runtime.answerAppQueries({ queries: [query], appRetention: 'retain-app' });
    expect(batch.value.rows[0]!.answer).toMatchObject({
      result: 'answered', coverage: 'complete',
      page: { totalRows: direct.page!.totalRows, returnedRows: 0 }, value: { rows: [] },
    });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('overview counts each authored injection site joined to a binding, and excludes shadow roots', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/listener-method-reference');
  const component = path.join(workspaceRoot, 'src/listener-method-reference-app');
  const script = `import { resolve } from '@aurelia/kernel';
    import { customElement } from '@aurelia/runtime-html';
    import { ListenerState } from './state/listener-state';
    import template from './listener-method-reference-app.html';
    declare const choose: boolean;
    @customElement({ name: 'listener-method-reference-app', template })
    export class ListenerMethodReferenceApp {
      readonly state = choose ? resolve(ListenerState) : resolve(ListenerState);
    }`;
  const html = '<button click.trigger="state.submitWithEvent">send</button>';
  const overlay = new Map([
    [component + '.ts', script],
    [component + '.html', html + '<div repeat.for="state of []">' + html + '</div>'],
  ]);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => overlay.get(path.resolve(file)),
      fileExists: file => overlay.has(path.resolve(file)) || undefined,
    })),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const overview = app.overview();
    const links = app.appTopology().value.serviceInteractionBindings;
    expect(links.map(link => link.interactionSource?.start)).toEqual([
      script.indexOf('resolve('), script.lastIndexOf('resolve('),
    ]);
    for (const link of links) {
      expect(link).toMatchObject({
        interactionMemberName: 'submitWithEvent', interactionOperationKind: 'call', interactionTargetRole: 'state-source',
      });
      expect(link.bindingSource!.start!).toBeLessThan(html.length);
    }
    expect(overview.value.topology.value.counts).toMatchObject({ injections: 2, serviceInteractionBindings: 2 });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('binding results, nested values and callback locals do not become extra service members', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/listener-method-reference');
  const template = path.join(workspaceRoot, 'src/listener-method-reference-app.html');
  const overlay = new Map([
    [template, [
      '<input value.two-way="state.lastEventType">',
      '<span>${state.submittedCount + state.lastEventType}</span>',
      '<b>${state.items.map(state => state.child)}</b>',
      '<b>${state.lastEventType.length}</b>',
    ].join('\n')],
    [path.join(workspaceRoot, 'src/state/listener-state.ts'),
      "export class ListenerState { submittedCount = 0; lastEventType = ''; items = [{ child:'value' }]; }"],
  ]);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => overlay.get(path.resolve(file)),
      fileExists: file => overlay.has(path.resolve(file)) || undefined,
    })),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = app.appTopology().value.serviceInteractionBindings;
    expect(rows.map(row => [row.bindingSourceName, row.interactionOperationKind, row.interactionMemberName])).toEqual([
      ['state.items.map()', 'read', 'items'],
      ['state.lastEventType', 'read', 'lastEventType'],
      ['state.lastEventType', 'write', 'lastEventType'],
      ['state.lastEventType.length', 'read', 'lastEventType'],
      ['state.submittedCount + state.lastEventType', 'read', 'lastEventType'],
      ['state.submittedCount + state.lastEventType', 'read', 'submittedCount'],
    ]);
    expect(app.overview().value.topology.value.counts.serviceInteractionBindings).toBe(6);
    expect(app.bindingObservedDependencies({ size: 100 }).value.rows.some(row =>
      row.occurrence.dependencyKind === 'binding-result-collection-read' && row.occurrence.expressionKind === 'Binary'
    )).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
