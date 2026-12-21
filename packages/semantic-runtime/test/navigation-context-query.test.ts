import path from 'node:path';
import { expect, test, vi } from 'vitest';
import * as navigation from '../src/router/navigation-context.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { SemanticAppQueryKind as Q, type SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { declarations, linkedRouterReviewApp, renamed } from './support/router-review-app.js';

const kind = Q.NavigationContext;
const prefix = '<p>📍</p>\r\n📁 <a load="';
const markup = prefix + 'reports">reports</a>\r\n<au-viewport></au-viewport>';
const cursor = { filePath: 'app.html', line: 1, character: prefix.split('\n')[1]!.length };
const request = { kind, cursor, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app' } as const;

test('a route cursor selects exactly the UTF-16 operand; absence is not invalid input or a comparison', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  save('app.html', markup);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    expect((await runtime.answerAppQuery({ kind })).result).toBe('invalid');
    for (const point of [{ offset: -1 }, { offset: markup.length + 1 }, { line: 9 }, { character: 900 }]) {
      const result = await runtime.answerAppQuery({ ...request, cursor: { ...cursor, ...point } });
      expect(result.result).toBe('invalid');
    }
    for (const extra of [{ routerComparison: 'redesign-2595' as const }, { page: { size: 2 } }]) {
      expect((await runtime.answerAppQuery({ ...request, ...extra })).result).toBe('unsupported');
    }
    for (const offset of [prefix.length - 1, prefix.length + 7, markup.lastIndexOf('reports'), markup.length]) {
      const point = { ...cursor, offset };
      expect(await runtime.answerAppQuery({ ...request, cursor: point })).toMatchObject({
        result: 'answered', selection: 'absent', value: { selection: null, rows: [] },
      });
      const hover = await runtime.answerAppQuery({ ...request, kind: Q.TemplateCursorInfo, cursor: point });
      expect((hover.value as SemanticTemplateCursorInfoResult).navigationContext).toBeUndefined();
    }
    // RC.2 recognizes the colliding ID on entry through /reports too.
    // The pinned preview resolves the path instead (next test).
    const result = await runtime.answerAppQuery(request);
    expect(result).toMatchObject({
      result: 'answered', selection: 'exact', coverage: 'complete',
      value: {
        selection: { filePath: path.join(root, 'app.html'), start: prefix.length, end: prefix.length + 7 },
        rows: [{ status: 'planned', outcome: {
          destination: { component: 'Archive' }, href: '/reports', address: '/archive', copied: { component: 'Archive' },
        } }],
      },
    });
    const direct = await runtime.answerAppQuery({ ...request, cursor: {
      ...cursor, filePath: path.join(root, 'app.html'), offset: prefix.length + 6,
    } });
    expect(direct.value).toEqual(result.value);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a removed literal ID is a failed lookup, not a dynamic binding', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  save('app.ts', renamed.replace('class App {}', 'class App { destination!: string }'));
  const link = '<a load="route: reports">Show</a>';
  const dynamic = '<a load="route.bind: destination">Show</a>';
  save('app.html', [link, dynamic, '<au-viewport></au-viewport>'].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const read = async (line: number, character: number) => (await runtime.answerAppQuery({
      ...request, kind: Q.TemplateCursorInfo, cursor: { filePath: 'app.html', line, character },
    })).value as SemanticTemplateCursorInfoResult;
    const missing = await read(0, link.indexOf('reports'));
    expect(missing.navigationContext?.rows).toMatchObject([{ status: 'failure', failureCode: 'AUR3405' }]);
    expect(missing.uncertainty?.category).not.toBe('dynamic-route-target');
    const unresolved = await read(1, dynamic.indexOf('destination'));
    expect(unresolved.navigationContext?.rows).toMatchObject([{ status: 'unknown' }]);
    expect(unresolved.navigationContext?.rows[0]?.outcome?.destination).toBeFalsy();
    expect(unresolved.uncertainty).toMatchObject({ affectedDomain: 'route', affectedLocus: 'route-target' });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a compiler failure, native document link and planned route are different answers at adjacent cursors', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const inputs = [
    `<a load="path: items/:id; params.bind: {id:'42'}">Item</a>`,
    '<svg><use href="#icon"></use></svg>',
    '<a load="reports">Reports</a>',
    '<au-viewport></au-viewport>',
  ];
  save('app.html', inputs.join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const read = async (line: number, token: string) => {
      const character = inputs[line]!.indexOf(token) + 1;
      expect(character).toBeGreaterThan(0);
      const point = { filePath: 'app.html', line, character };
      const direct = await runtime.answerAppQuery({ ...request, cursor: point });
      const hover = await runtime.answerAppQuery({ ...request, kind: Q.TemplateCursorInfo, cursor: point });
      expect((hover.value as SemanticTemplateCursorInfoResult).navigationContext).toEqual(direct.value);
      return direct;
    };
    expect(await read(0, 'items')).toMatchObject({
      selection: 'exact', value: { rows: [{ status: 'failure', failureCode: 'AUR0707',
        outcome: { disposition: 'compile-error', destination: null } }] },
    });
    expect(await read(2, 'reports')).toMatchObject({ value: {
      rows: [{ status: 'planned', outcome: { destination: { component: 'Archive' } } }],
    } });
    save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
    expect(await read(1, 'icon')).toMatchObject({ value: {
      rows: [{ status: 'native', outcome: { href: '#icon', destination: null, address: null } }],
    } });
    expect(await read(2, 'reports')).toMatchObject({ value: {
      rows: [{ status: 'planned', outcome: { destination: { component: 'Report' } } }],
    } });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('an unproved source stays open on hover and navigation work is not required for references', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  save('app.html', markup);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const inspect = vi.spyOn(navigation, 'templateNavigationContextAt');
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const target = { ...cursor, offset: prefix.length };
    app.ask({ kind: Q.TemplateReferences, cursor: target });
    expect(inspect).not.toHaveBeenCalled();
    inspect.mockReturnValueOnce({
      selection: null, source: null, kind: null, operation: null, text: null, rows: [],
      reason: 'Overlapping sources do not establish one navigation token.',
    });
    const result = app.ask({ kind: Q.TemplateCursorInfo, cursor: target });
    expect(inspect).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      result: 'answered', coverage: 'open',
      value: { missingInputs: expect.arrayContaining(['router-navigation-target-source']) },
    });
    expect((result.value as SemanticTemplateCursorInfoResult).navigationContext).toBeUndefined();
  } finally { inspect.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a retained navigation and the ordinary hover follow route-only edits, without borrowing the comparison', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  save('app.html', markup);
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    let previous: ReturnType<typeof receipt> | undefined;
    for (const text of [declarations, renamed, declarations]) {
      overlay.write(path.join(root, 'app.ts'), text);
      if (previous) expect(previous.isCurrent()).toBe(false);
      const direct = await runtime.answerAppQuery(request);
      previous = receipt(direct);
      const active = text === declarations ? 'Archive' : 'Report';
      expect(direct.value).toMatchObject({ rows: [{ outcome: { destination: { component: active } } }] });
      const hover = { ...request, kind: Q.TemplateCursorInfo };
      const compared = await runtime.answerAppQuery({ ...hover, routerComparison: 'redesign-2595' });
      expect(compared.value).toMatchObject({
        routerComparison: { preview: { click: { component: 'Report' } } }, navigationContext: direct.value,
      });
      const plain = (await runtime.answerAppQuery(hover)).value as SemanticTemplateCursorInfoResult;
      expect(plain.routerComparison).toBeUndefined();
      expect(plain.navigationContext).toEqual(direct.value);
      expect(plain.selectedRouteTarget).toBeTruthy();
      expect(plain.displayText).not.toContain('Selected route target:');
      expect(receipt(direct)?.isCurrent()).toBe(true);
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
