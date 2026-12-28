import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import type { SemanticRuntimeAnswer, SemanticTemplateCompletionResult } from '../src/api/contracts.js';
import { routerReviewApp } from './support/router-review-app.js';

function setup() {
  const app = routerReviewApp();
  const view = '<span>📦 ${item.sku} ${item.unknown} ${item.other}</span>';
  const peer = '<p>${shelf}</p>';
  const model = (key: string) => {
    app.save('model.ts', 'export const current = { ' + key + ': "A", cost: 5, inStock: true };');
    utimesSync(path.join(app.root, 'model.ts'), 1700000000, 1700000000);
  };
  model('sku');
  app.save('detail.html', view);
  app.save('detail.ts', `import {customElement,bindable} from '@aurelia/runtime-html';
    import template from './detail.html';
    @customElement({name:'line-detail', aliases:['sale-line'], template}) export class Detail { @bindable item: any; }`);
  app.save('other.html', peer);
  app.save('other.ts', `import {customElement} from '@aurelia/runtime-html';
    import template from './other.html';
    @customElement({name:'other-line', template}) export class Other { shelf = 'left'; }`);
  app.save('app.html', '<sale-line item.bind="line"></sale-line><other-line></other-line>');
  app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { current } from './model';
    import { Detail } from './detail';
    import { Other } from './other';
    import template from './app.html';
    @customElement({name:'order-root', template, dependencies:[Detail, Other]}) export class App { line = current; }
    new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`);
  const file = (name: string) => path.join(app.root, name + '.html');
  return { ...app, file, model, view, peer };
}

function menu(filePath: string, offset: number, size = 100, cursor: string | null = null) {
  return {
    kind: 'template-completions', sourceFilePath: filePath, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    cursor: { filePath, offset, line: 0, character: offset }, page: { size, cursor },
  } as const;
}

test('document completion spends an admitted supplier and its pages without republishing the whole project', async () => {
  const { root, file, view, peer, dispose } = setup();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const owner = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const target = file('detail');
  const start = view.indexOf('sku');
  const read = async (size = 100, cursor: string | null = null) =>
    await runtime.answerAppQuery(menu(target, start, size, cursor)) as SemanticRuntimeAnswer<SemanticTemplateCompletionResult>;
  const diagnostics = (cursor: string | null = null) => runtime.answerAppQuery({
    kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'lsp-diagnostics',
    sourceFile: { filePath: target }, sourceFilePath: target, includeAuthoringTemplates: true,
    analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection', page: { size: 1, cursor },
  });
  try {
    const first = await diagnostics();
    expect(first.page?.nextCursor).toBeTruthy();
    const generation = owner.current()!;
    const all = await read();
    expect(all.value.candidates).toContainEqual(expect.objectContaining({
      name: 'sku', typeDisplay: 'string',
      edit: expect.objectContaining({ newText: 'sku', source: expect.objectContaining({ start, end: start + 3 }) }),
    }));
    expect(all.value.candidates.map(row => row.name)).toEqual(expect.arrayContaining(['sku', 'inStock', 'cost']));
    const one = await read(1);
    expect(one.page?.nextCursor).toBeTruthy();
    const next = await read(1, one.page!.nextCursor);
    expect([...one.value.candidates, ...next.value.candidates]).toEqual(all.value.candidates.slice(0, 2));
    expect(owner.current() === generation).toBe(true);
    expect(generation.emission.templates.resources.map(row => row.compilation.definition.name)).toEqual(['order-root', 'line-detail']);
    expect(await diagnostics(first.page!.nextCursor)).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });

    await runtime.answerAppQuery(menu(file('other'), peer.indexOf('shelf')));
    expect(generation.isAdmitted()).toBe(false);
    expect(await read(1, one.page!.nextCursor)).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'stale' } } });
    const full = await runtime.answerAppQuery({ ...menu(target, start), inquiryProfile: 'mcp-orientation' });
    expect(owner.current()!.emission.templates.runtimeScope).toBeNull();
    expect(full.value).toEqual(all.value);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('the first completion after silent supplier change and Undo is current; changing during delivery withdraws it', async () => {
  const { root, file, model, view, dispose } = setup();
  const workspace = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const request = menu(file('detail'), view.indexOf('sku'));
  const names = (answer: unknown) => (answer as SemanticRuntimeAnswer<SemanticTemplateCompletionResult>).value.candidates.map(row => row.name);
  const read = () => workspace.run(({ runtime }) => runtime.answerAppQuery(request));
  try {
    const initial = await workspace.runWithReceipt(({ runtime }) => runtime.answerAppQuery(request));
    try {
      expect(names(initial.value)).toContain('sku');
      model('tax');
      const replaced = names(await read());
      expect(replaced).toContain('tax');
      expect(replaced).not.toContain('sku');
      expect(workspace.isCurrentForDelivery(initial.receipt)).toBe(false);
      model('sku');
      expect(names(await read())).toEqual(names(initial.value));
      let calls = 0;
      await expect(workspace.run(async ({ runtime }) => {
        calls++;
        const value = await runtime.answerAppQuery(request);
        model('tax');
        return value;
      })).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
      expect(calls).toBe(1);
      expect(names(await read())).toContain('tax');
    } finally { initial.receipt.dispose(); }
  } finally { await workspace.dispose(); dispose(); }
}, 60_000);

test('cold completion preserves every owner of a shared view and the same visible choices as full analysis', async () => {
  const { root, file, save, view, dispose } = setup();
  save('other.ts', `import {customElement} from '@aurelia/runtime-html';
    import template from './detail.html';
    @customElement({name:'other-line', template}) export class Other { item = { price: 2 }; }`);
  save('stock.ts', `import {customElement} from '@aurelia/runtime-html';
    @customElement({name:'stock-mark', template:'<span>unused</span>'}) export class Stock {}`);
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { current } from './model';
    import { Detail } from './detail';
    import { Other } from './other';
    import { Stock } from './stock';
    import template from './app.html';
    @customElement({name:'order-root', template, dependencies:[Detail, Other, Stock]}) export class App { line = current; }
    new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const owner = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  try {
    const request = menu(file('detail'), view.indexOf('sku'));
    const cold = await runtime.answerAppQuery(request);
    const generation = owner.current()!;
    const names = generation.emission.templates.resources.map(row => row.compilation.definition.name);
    expect(names.sort()).toEqual(['line-detail', 'order-root', 'other-line']);
    expect(generation.emission.templates.runtimeScope?.files).toEqual([file('detail')]);
    const full = await runtime.answerAppQuery({ ...request, inquiryProfile: 'mcp-orientation' });
    expect(owner.current()!.emission.templates.runtimeScope).toBeNull();
    expect((full.value as SemanticTemplateCompletionResult).candidates.length).toBeGreaterThan(0);
    expect(cold.value).toEqual(full.value);
    expect([cold.result, cold.coverage, cold.selection]).toEqual([full.result, full.coverage, full.selection]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
