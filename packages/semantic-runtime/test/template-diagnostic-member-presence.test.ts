import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { CheckerTypeMemberProjectionPolicy, CheckerTypeProjector } from '../src/type-system/checker-projector.js';
import { TypeSystemProductDetails } from '../src/type-system/product-details.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticAppDiagnosticsResult, SemanticTemplateCompletionResult, SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

const markup = '<b>${order.total}</b><b>${order.missing}</b><b>${prices.code}</b><b>${title}</b>';
const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
interface Order { readonly total: number; caption: string; }
@customElement({ name: 'desk-app', template })
export class Desk {
  title = 'Orders';
  order!: Order;
  prices!: Record<string, number>;
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();`;

async function desk(view = markup, model = script) {
  const app = routerReviewApp();
  app.save('app.html', view);
  app.save('app.ts', model);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const filePath = path.join(app.root, 'app.html');
  const base = {
    analysisDepth: 'binding-observation', appRetention: 'retain-app', includeAuthoringTemplates: true,
    sourceFilePath: filePath, diagnosticProjection: 'type-projection',
  } as const;
  const diagnose = () => runtime.answerAppQuery({
    ...base, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath },
  });
  const inspect = async (token: string) => {
    const start = view.indexOf(token);
    expect(start).toBeGreaterThanOrEqual(0);
    const answer = await runtime.answerAppQuery({
      ...base, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor',
      cursor: { filePath, line: 0, offset: start + 1, character: start + 1 },
    });
    expect(answer.result).toBe('answered');
    return answer.value as SemanticTemplateCursorInfoResult;
  };
  return {
    diagnose, inspect, save: app.save, store: runtime.workspace.store,
    close() { runtime.retireWorkspaceIncarnation(); app.dispose(); },
  };
}

test('checking neighboring expressions does not publish an eager declaration graph', async () => {
  const { diagnose, inspect, save, store, close } = await desk();
  try {
    const first = await diagnose();
    const rows = (first.value as SemanticAppDiagnosticsResult).rows;
    const missing = markup.indexOf('missing'), index = markup.indexOf('code');
    expect(rows).toContainEqual(expect.objectContaining({
      diagnosticKind: 'missing-expression-member',
      source: expect.objectContaining({ path: 'app.html', start: missing, end: missing + 7 }),
    }));
    expect(rows).toContainEqual(expect.objectContaining({
      diagnosticKind: 'weak-expression-member-owner', missingInput: 'expression-member-owner-type:index-signature-only',
      source: expect.objectContaining({ path: 'app.html', start: index, end: index + 4 }),
    }));

    // Check mutation history, not occupancy. Publishing and immediately
    // disposing the same type graph also leaves the final row count unchanged.
    const before = store.markObservation();
    expect((await diagnose()).value).toEqual(first.value);
    expect((await inspect('title')).selectedMember).toMatchObject({ name: 'title', typeDisplay: 'string' });
    expect(await inspect('missing')).toMatchObject({ selectedMember: null });
    expect((await inspect('code')).selectedMember).toMatchObject({
      memberKind: 'index-signature', typeDisplay: 'number', source: null,
    });
    expect(store.markObservation()).toEqual(before);

    // Directly asking for the declaration is different from checking its presence.
    const start = script.indexOf('total');
    expect((await inspect('total')).selectedMember).toMatchObject({
      name: 'total', typeDisplay: 'number', isReadonly: true,
      source: { path: 'app.ts', start, end: start + 5 },
    });
    save('app.ts', script.replace('total: number', 'missing: number'));
    expect(receipt(first)?.isCurrent()).toBe(false);
    const changed = ((await diagnose()).value as SemanticAppDiagnosticsResult).rows;
    expect(changed).toContainEqual(expect.objectContaining({
      diagnosticKind: 'missing-expression-member', source: expect.objectContaining({ start: markup.indexOf('total') }),
    }));
    expect(changed.some(row => row.source?.start === missing)).toBe(false);
    save('app.ts', script);
    expect(((await diagnose()).value as SemanticAppDiagnosticsResult).rows).toEqual(rows);
  } finally { close(); }
}, 60_000);

test('enumerated diagnostics preserve optional access, weak owners and a union’s common surface', async () => {
  const view = '<i>${previous?.total}</i><i>${mixed.total}</i><i>${mixed.caption}</i><i>${unknown.info}</i>';
  const { diagnose, inspect, store, close } = await desk(view, script.replace('order!: Order;', `
    previous!: Order | null;
    mixed!: Order | { total: string };
    unknown!: any;
  `));
  try {
    const rows = ((await diagnose()).value as SemanticAppDiagnosticsResult).rows;
    expect(rows.filter(row => row.diagnosticKind === 'missing-expression-member')).toMatchObject([
      { source: { path: 'app.html', start: view.indexOf('caption') } },
    ]);
    expect(rows).toContainEqual(expect.objectContaining({
      diagnosticKind: 'weak-expression-member-owner',
      source: expect.objectContaining({ path: 'app.html', start: view.indexOf('info') }),
    }));
    const before = store.markObservation();
    expect(((await diagnose()).value as SemanticAppDiagnosticsResult).rows).toEqual(rows);
    expect((await inspect('caption')).selectedMember).toBeNull();
    expect(store.markObservation()).toEqual(before);
  } finally { close(); }
}, 60_000);

test('unpaged template candidates preserve ordinary pages, explicit budgets and the other members after a cursor read', async () => {
  const app = routerReviewApp();
  const view = '<span>${order.total}</span>';
  app.save('app.html', view);
  app.save('app.ts', script);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const filePath = path.join(app.root, 'app.html');
  const start = view.indexOf('total');
  const base = {
    sourceFilePath: filePath, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    cursor: { filePath, line: 0, character: start, offset: start },
  } as const;
  const query = { ...base, kind: 'template-completions' } as const;
  const all = { templateCompletions: 'all' } as const;
  try {
    const read = await runtime.answerAppQuery({
      ...base, kind: 'template-cursor-info', cursor: { ...base.cursor, character: start + 1, offset: start + 1 },
    });
    expect((read.value as SemanticTemplateCursorInfoResult).selectedMember).toMatchObject({
      name: 'total', typeDisplay: 'number', isReadonly: true, source: { path: 'app.ts' },
    });
    const first = await runtime.answerAppQuery({ ...query, page: { size: 1 } });
    expect(first.page).toMatchObject({ returnedRows: 1, totalRows: 2, exhausted: false });
    expect(first.page?.nextCursor).toBeTruthy();
    const list = await runtime.answerAppQuery({ ...query, pagePolicy: all });
    expect(list.page).toBeNull();
    const names = (value: unknown) => (value as SemanticTemplateCompletionResult).candidates.map(row => row.name);
    expect(names(list.value).sort()).toEqual(['caption', 'total']);
    const second = await runtime.answerAppQuery({
      ...query, pagePolicy: all, page: { size: 1, cursor: first.page!.nextCursor },
    });
    expect(second.page).toMatchObject({ returnedRows: 1, totalRows: 2, exhausted: true });
    expect([...names(first.value), ...names(second.value)]).toEqual(names(list.value));
    const ordinary = await runtime.answerAppQuery(query);
    expect(ordinary.page).toMatchObject({ totalRows: 2, returnedRows: 2 });
    expect(ordinary.value).toEqual(list.value);
    const zero = await runtime.answerAppQuery({ ...query, pagePolicy: all, page: { size: 0 } });
    expect(zero.page).toMatchObject({ returnedRows: 0, totalRows: 2 });
    for (const bound of [{ maxSize: 1 }, { maxRowsJsonBytes: 1 }]) {
      const limited = await runtime.answerAppQuery({ ...query, pagePolicy: { ...all, ...bound } });
      expect(limited.page).toMatchObject({ returnedRows: 1, totalRows: 2, exhausted: false });
    }
    const invalid = await runtime.answerAppQuery({ ...query, pagePolicy: all, page: { cursor: 'not-a-cursor' } });
    expect(invalid.result).toBe('invalid');
    app.save('app.ts', script.replace('caption: string', 'description: string'));
    const stale = await runtime.answerAppQuery({ ...query, pagePolicy: all, page: { cursor: first.page!.nextCursor } });
    expect(stale.page?.cursorProblem?.kind).toBe('stale');
    const changed = await runtime.answerAppQuery({ ...query, pagePolicy: all });
    expect(names(changed.value).sort()).toEqual(['description', 'total']);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);

test('a bindable spread cannot substitute its object member for the ordinary union member', async () => {
  const script = [
    "import { Aurelia, StandardConfiguration, customElement, bindable } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "@customElement({ name: 'line-box', template: '<span>${length}</span>' }) export class Line { @bindable length!: string; }",
    "@customElement({ name: 'catalog-panel', template, dependencies: [Line] })",
    "export class Board { payload!: string | { length: string }; }",
    "new Aurelia().register(StandardConfiguration).app({host:document.body, component:Board}).start();",
  ].join('\n');
  const view = '<line-box ...$bindables="payload"></line-box><span>${payload.length}</span>';
  const { diagnose, inspect, close } = await desk(view, script);
  try {
    await diagnose();
    const first = await inspect('length');
    expect(first.selectedMember).toMatchObject({
      name: 'length', typeDisplay: 'string | number', isReadonly: true,
    });
    expect((await inspect('length')).selectedMember).toEqual(first.selectedMember);
  } finally { close(); }
}, 60_000);

test('a bindable context asks for its own value, not every member of the controller', async () => {
  const app = routerReviewApp();
  const view = '<price-tag mode.bind="invoice.mode"></price-tag><rate-card mode="cash"></rate-card>';
  const declaration = `import { Aurelia, StandardConfiguration, customElement, bindable } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'rate-card', aliases: ['price-tag'], template: '<p>Fee</p>' })
    export class Rate { @bindable mode!: 'cash' | 'debit'; @bindable shipping = 0; unrelated = false; }
    @customElement({ name: 'desk-app', template, dependencies: [Rate] }) export class Board {
      invoice = { mode: 'cash' as const };
    }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();`;
  app.save('app.html', view);
  app.save('app.ts', declaration);
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const filePath = path.join(app.root, 'app.html');
  const at = (offset: number) => ({
    sourceFilePath: filePath, inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
    cursor: { filePath, line: 0, offset, character: offset },
  } as const);
  const explain = () => runtime.answerAppQuery({ ...at(view.indexOf('.mode') + 2), kind: 'template-cursor-info' });
  const read = vi.spyOn(CheckerTypeProjector.prototype, 'ensureProjection');
  try {
    const first = await explain();
    expect((first.value as SemanticTemplateCursorInfoResult).selectedMember).toMatchObject({ name: 'mode' });
    read.mockClear();
    expect((await explain()).value).toEqual(first.value);
    expect(read.mock.calls.some(([request]) => request.type.getSymbol()?.name === 'Rate'
      && request.memberProjection === CheckerTypeMemberProjectionPolicy.Eager)).toBe(false);

    // Literal completion candidates expose a navigable owner. That surface still
    // needs every member, not the one value required by an expression context.
    const options = { ...at(view.indexOf('cash')), kind: 'template-completions', detail: 'handles' } as const;
    const complete = await runtime.answerAppQuery(options);
    const candidates = (complete.value as SemanticTemplateCompletionResult).candidates;
    expect(candidates.map(row => row.name)).toEqual(['cash', 'debit']);
    const owner = candidates[0]!.handles!.productHandle!;
    expect(runtime.workspace.store.productDetails.read(TypeSystemProductDetails.TypeShape, owner)?.members
      .map(row => row.name)).toEqual(expect.arrayContaining(['mode', 'shipping', 'unrelated']));
    app.save('app.ts', declaration.replace("'debit'", "'other'"));
    expect(receipt(complete)?.isCurrent()).toBe(false);
    const fresh = await runtime.answerAppQuery(options);
    expect((fresh.value as SemanticTemplateCompletionResult).candidates.map(row => row.name)).toEqual(['cash', 'other']);
  } finally { read.mockRestore(); runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
