import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticRuntimeExpressionAccessUseResult } from '../src/api/contracts.js';
import type { SemanticSourceReference } from '../src/api/source-reference.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  TemplateCompilerFrameworkInstructionType as Instruction,
} from '../src/template/browser-template.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
const template = path.join(workspaceRoot, 'src/app.html');

async function open(markup: string) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(template, markup);
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority: inputs });
  return {
    runtime,
    edit(next: string) {
      overlay.write(template, next);
      inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, template)]);
    },
    app: () => runtime.openApp({
      analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'app-aggregate',
      includeCompilerOccurrencePrecedents: true, includeAuthoringTemplates: false, telemetry: { inquiryProfile: 'aot' },
    }),
  };
}

test('joins the final prop index to the decoded command source, independently of the child text binding', async () => {
  const markup = [
    '<product-card repeat.for="item of items; key: id" title="fixed"',
    '  display-label.bind="item.l&#97;bel" accent-tone.two-way="item.tone"></product-card>',
    '<product-card title.one-time="titleText" display-label.from-view="aliasLabel" accent-tone.bind></product-card>',
    '<input value.bind="aliasLabel">',
  ].join('\r\n');
  const { runtime, app } = await open(markup);
  try {
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app: await app() });
    const parent = batch.resources.find(r => r.resourceName === 'app-root')!.value!;
    const child = batch.resources.find(r => r.resourceName === 'product-card')!.value!;
    const [host] = parent.definitions[1]!.rows.flat();
    expect(host!.value).toMatchObject({
      type: Instruction.HydrateElement,
      props: [{ type: Instruction.SetProperty }, { type: Instruction.PropertyBinding, to: 'labelText', mode: 2 },
        { type: Instruction.PropertyBinding, to: 'tone', mode: 6 }],
    });
    expect(host!.scopeReads).toMatchObject([{
      target: 'element-property', propIndex: 1, scope: { name: 'item', ancestor: 0 },
      member: { name: 'label', optional: false }, iteratorLocal: true,
    }]);
    const read = host!.scopeReads![0]!;
    const slice = (ref: SemanticSourceReference) => markup.slice(ref.start, ref.end);
    expect([read.source, read.scopeSource, read.memberSource!].map(slice)).toEqual(['item.l&#97;bel', 'item', 'l&#97;bel']);
    expect(parent.definitions[0]!.rows.flat().flatMap(i => i.scopeReads ?? [])).toEqual([]);
    expect(child.definitions[0]!.rows.flat().flatMap(i => i.scopeReads ?? []).find(r => r.scope.name === 'labelText'))
      .toMatchObject({ target: 'text', propIndex: null, member: null, iteratorLocal: false,
        source: { path: 'src/product-card.html' } });
  } finally { runtime.retireWorkspaceIncarnation(); }
});

test('distinguishes repeated holes and open lookup, revoking the old app but not its detached evidence on edit and undo', async () => {
  const markup = '<p repeat.for="i of items">${i.message} ${i.message} ${i?.message} ${$parent.i.message} '
    + '${i[key]} ${i.message & oneTime} ${i.message | unknown} ${i.message.length} ${call(i)}</p>';
  const { runtime, app, edit } = await open(markup);
  const read = (a: Awaited<ReturnType<typeof app>>) => materializeSemanticAppTemplateCompilerHandoffs({ app: a })
    .resources.find(r => r.resourceName === 'app-root')!.value!.definitions[1]!.rows.flat().flatMap(i => i.scopeReads ?? []);
  try {
    const first = await app();
    const reads = read(first);
    expect(reads.map(r => [r.scope.ancestor, r.member?.optional, r.iteratorLocal])).toEqual([
      [0, false, true], [0, false, true], [0, true, true], [1, false, false],
    ]);
    expect(reads.slice(0, 2).map(r => r.source.start)).toEqual([markup.indexOf('i.message'), markup.indexOf('i.message', markup.indexOf('i.message') + 1)]);
    const original = JSON.stringify(reads);
    edit(markup.replaceAll('i.message', 'i[key]'));
    expect(() => read(first)).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    const second = await app();
    expect(read(second)).toMatchObject([{ member: { optional: true } }]);
    edit(markup);
    expect(() => read(second)).toThrow(SemanticRuntimeAnalysisCurrentnessError);
    expect(read(await app())).toEqual(reads);
    runtime.clearAnalysisCache();
    expect(JSON.stringify(reads)).toBe(original);
  } finally { runtime.retireWorkspaceIncarnation(); }
});

test('ordinary retained and disposed inquiries preserve the member guard separately from array-result observation', async () => {
  const markup = '<p repeat.for="i of items">${i.message}</p>';
  const { runtime } = await open(markup);
  try {
    const use = {
      operationKind: 'interpolation-part', operationIndex: 0, accessForm: 'member', tracking: 'connectable',
      minimumExecutions: 'zero', maximumExecutions: 'one',
      nameSource: expect.objectContaining({ path: 'src/app.html', start: markup.indexOf('message') }),
      executionQualifiers: [expect.objectContaining({ kind: 'runtime-receiver-guard',
        source: expect.objectContaining({ start: markup.indexOf('i.message'), end: markup.indexOf('i.message') + 1 }) })],
    };
    for (const appRetention of ['retain-app', 'dispose-app'] as const) {
      const options = { appRetention, page: { size: 100 }, detail: appRetention === 'retain-app' ? 'handles' : 'compact' } as const;
      const answer = await runtime.answerAppQuery({ ...options, kind: 'runtime-expression-access-uses' });
      expect(answer.value).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining(use)]) });
      if (appRetention === 'retain-app') {
        const { rows } = answer.value as SemanticRuntimeExpressionAccessUseResult;
        const member = rows.find(row => row.nameSource?.start === markup.indexOf('message'))!;
        const receiver = rows.find(row => row.nameSource?.start === markup.indexOf('i.message'))!;
        expect(receiver.handles?.sourceAddressHandle).toBeTruthy();
        expect(member.executionQualifiers[0]?.sourceAddressHandle).toBe(receiver.handles?.sourceAddressHandle);
      }
      const effects = await runtime.answerAppQuery({ ...options, kind: 'binding-observed-dependencies' });
      expect(effects.value).toMatchObject({ rows: expect.arrayContaining([
        expect.objectContaining({ occurrence: expect.objectContaining({ accessUse: expect.objectContaining(use) }) }),
        expect.objectContaining({ occurrence: expect.objectContaining({ dependencyKind: 'binding-result-collection-read' }) }),
      ]) });
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
});

test('framework evaluates the scope again after replacement and observes the member only on a live receiver', () => {
  const framework = createRequire(path.resolve(import.meta.dirname, '../../../aurelia/package.json'));
  const { astEvaluate, Scope } = framework('@aurelia/runtime');
  const { ExpressionParser } = framework('@aurelia/expression-parser');
  const expression = new ExpressionParser().parse('i.message', 'IsProperty');
  const item = { message: ['shared'] };
  const parent = Scope.create({ i: item });
  const scope = Scope.fromParent(parent, { i: null });
  const calls: unknown[] = [];
  const observer = { observe(object: object, key: string) { calls.push([object, key]); } };
  expect(astEvaluate(expression, scope, { strict: false }, observer)).toBeUndefined();
  expect(calls).toEqual([[scope.bindingContext, 'i']]);
  expect(() => astEvaluate(expression, scope, { strict: true }, null)).toThrow();
  scope.bindingContext.i = item;
  expect(astEvaluate(expression, scope, {}, observer)).toBe(item.message);
  expect(calls.slice(1)).toEqual([[scope.bindingContext, 'i'], [item, 'message']]);
  scope.overrideContext.i = { message: 'shadow' };
  expect(astEvaluate(expression, scope, {}, observer)).toBe('shadow');
  expect(calls.at(-2)).toEqual([scope.overrideContext, 'i']);
});

test('a later hook restoring the decoded value does not restore authored expression provenance', async () => {
  const file = path.join(workspaceRoot, 'src/app.ts');
  const markup = '<my-gate><my-card label.bind="item.l&#97;bel"></my-card></my-gate>';
  const component = (rewrite: boolean) => `
    import { customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'my-gate', template: '<au-slot></au-slot>' })
    class Gate {
      ${rewrite ? "static processContent(el: HTMLElement) { el.children[0].setAttribute('label.bind', 'other'); }" : ''}
    }
    @customElement({ name: 'my-card', template: '', bindables: ['label'] })
    class Card {
      ${rewrite ? "static processContent(el: HTMLElement) { el.setAttribute('label.bind', 'item.label'); }" : ''}
    }
    @customElement({ name: 'app-root', dependencies: [Gate, Card], template })
    export class App { item = { label: 'live' }; other = 'intermediate'; }
  `;
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(template, markup);
  overlay.write(file, component(false));
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority: inputs });
  try {
    const read = async () => {
      const app = await runtime.openApp({
        analysisDepth: 'runtime-topology', includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
      });
      const row = materializeSemanticAppTemplateCompilerHandoffs({ app }).resources.find(r => r.resourceName === 'app-root')!;
      expect(row.state, JSON.stringify(row.reasons)).toBe('exact');
      const card = row.value!.definitions.flatMap(d => d.rows.flat())
        .find(i => i.value.type === Instruction.HydrateElement && i.value.res === 'my-card');
      expect(card?.value).toMatchObject({ props: [{ to: 'label', from: { name: 'label', object: { name: 'item' } } }] });
      return card!.scopeReads;
    };
    const before = await read();
    expect(before).toMatchObject([{ memberSource: { start: markup.indexOf('l&#97;bel') } }]);
    overlay.write(file, component(true));
    inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
    expect(await read()).toBeUndefined();
    overlay.write(file, component(false));
    inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file)]);
    expect(await read()).toEqual(before);
  } finally { runtime.retireWorkspaceIncarnation(); }
});
