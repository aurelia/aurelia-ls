import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticAppDiagnosticsResult, SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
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
