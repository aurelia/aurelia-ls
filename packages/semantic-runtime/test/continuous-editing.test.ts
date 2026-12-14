import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticTemplateCursorInfoResult, SemanticTemplateRenameResult, SemanticTypeScriptDiagnosticsResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind, SemanticRuntimeProjectInputCurrentnessMode,
  SemanticRuntimeProjectInputReadKind,
} from '../src/kernel/project-input.js';
import { TypeSystemProjectBuilder } from '../src/type-system/project.js';

const view = '<strong>${labelText}</strong><span>${state.title}</span>';
const request = {
  analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local',
  includeAuthoringTemplates: true, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
} as const;
const workspaces: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(checkpoint?: () => void) {
  const workspaceRoot = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'au-continuous-')));
  workspaces.push(workspaceRoot);
  const file = (...parts: string[]) => path.join(workspaceRoot, ...parts);
  const write = (location: string, value: string) => {
    mkdirSync(path.dirname(location), { recursive: true });
    writeFileSync(location, value);
  };
  const statePath = (name: string) => file('stores', name, 'index.d.ts');
  const state = 'export interface State { title: string; }';
  for (const name of ['north', 'south', 'other']) {
    write(statePath(name), state);
    write(file('stores', name, 'package.json'), JSON.stringify({ name: '@shared/state', types: 'index.d.ts', version: '1.0.0' }));
  }
  const link = (app: string, target: string) => {
    const alias = file(app, 'node_modules', '@shared', 'state');
    mkdirSync(path.dirname(alias), { recursive: true });
    symlinkSync(file('stores', target), alias, process.platform === 'win32' ? 'junction' : 'dir');
    return () => unlinkSync(alias);
  };
  const dependencies = path.resolve(import.meta.dirname, '../node_modules/@aurelia').replaceAll('\\', '/');
  const projects = ['north', 'south'].map(projectKey => {
    const rootDir = file(projectKey);
    write(file(projectKey, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true,
        skipLibCheck: true, paths: { '@aurelia/*': [dependencies + '/*/dist/types/index.d.ts'] } },
    }));
    write(file(projectKey, 'assets.d.ts'), "declare module '*.html' { const value:string; export default value; }");
    const script = `import {Aurelia, StandardConfiguration, customElement, bindable} from '@aurelia/runtime-html';
      import type {State} from '@shared/state';
      import template from './card.html';
      @customElement({name:'product-card', template})
      export class Card {
        @bindable({ attribute: 'display-label' }) labelText = '${projectKey}';
        produce(amount: number) { return amount; }
        state!: State;
        get summary() { return this.state.title; }
      }
      @customElement({name:'app-root', dependencies:[Card], template:'<product-card display-label.bind="title"></product-card>'})
      export class App { title = '${projectKey}'; }
      new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();`;
    write(file(projectKey, 'app.ts'), script);
    write(file(projectKey, 'card.html'), view);
    return { projectKey, rootDir };
  });
  const unlinkNorth = link('north', 'north');
  link('south', 'south');
  const buffers = new Map<string, string>();
  const host = new NodeSemanticRuntimeProjectInputHost({
    readFile: name => buffers.get(path.resolve(name)),
    fileExists: name => buffers.has(path.resolve(name)) ? true : undefined,
  }, checkpoint);
  const authority = new SemanticRuntimeProjectInputAuthority(host, {
    authorityForRead: descriptor => descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent
      && buffers.has(path.resolve(descriptor.fileName)) ? { mode: SemanticRuntimeProjectInputCurrentnessMode.PushObserved } : null,
  });
  const buffer = (name: string, value?: string) => {
    if (value == null) buffers.delete(name);
    else buffers.set(name, value);
    authority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, name)]);
  };
  const cursor = (project: string, member = 'labelText') => ({
    filePath: file(project, 'card.html'), line: 0, character: view.indexOf(member) + 1,
  });
  const select = (project: string, member?: string) => ({
    ...request, kind: 'template-cursor-info', cursor: cursor(project, member),
  } as const);
  const rename = (member?: string) => ({
    ...request, kind: 'template-rename', cursor: cursor('north', member), newName: 'headlineText',
  } as const);
  return {
    options: { workspaceRoot, projects, projectInputAuthority: authority },
    authority, host, buffer, file, write, statePath, state, link, unlinkNorth, cursor, select, rename,
  };
}

test('nested projects project the same authored expression and call as a standalone app, including warm proof and undo', async () => {
  const w = workspace();
  const html = '<!-- 🧭 -->\r\n<strong>${produce(labelText)}</strong>';
  const app = w.file('north', 'app.ts'), card = w.file('north', 'card.html');
  const original = readFileSync(app, 'utf8');
  w.write(card, html);
  w.write(w.file('south', 'card.html'), html.replace('labelText', '42'));
  const alone = await createSemanticRuntime({ workspaceRoot: w.file('north') });
  const runtime = await createSemanticRuntime(w.options);
  const diagnostics = (owner: typeof runtime, filePath: string) => owner.answerAppQuery({
    ...request, kind: 'app-diagnostics', sourceFilePath: filePath, sourceFile: { filePath },
  });
  try {
    const standalone = await diagnostics(alone, card);
    const first = await diagnostics(runtime, card);
    const start = html.indexOf('labelText');
    const diagnostic = {
      diagnosticKind: 'template-expression-typescript-diagnostic', summary: expect.stringContaining('TS2345'),
      source: { start, end: start + 'labelText'.length },
    };
    expect(standalone.value).toMatchObject({ rows: [diagnostic] });
    expect(first.value).toMatchObject({ rows: [{ ...diagnostic, source: { ...diagnostic.source, path: 'north/card.html' } }] });
    const warm = await diagnostics(runtime, card);
    expect(warm.value).toEqual(first.value);
    expect(warm.analysisBasis).toEqual(first.analysisBasis);
    const call = (filePath = card) => runtime.answerAppQuery({
      ...request, kind: 'template-cursor-info', cursor: { filePath, line: 1, character: 12 },
    });
    // A type-error call must not claim an exact overload. The same spelling
    // in the neighboring valid application must point to its own declaration.
    expect((await call()).value).toMatchObject({
      selectedCall: { status: 'open', signatureName: 'produce', signatureTail: null },
    });
    const neighbor = await diagnostics(runtime, w.file('south', 'card.html'));
    expect(neighbor.value).toMatchObject({ rows: [] });
    expect((await call(w.file('south', 'card.html'))).value).toMatchObject({
      selectedCall: { status: 'exact', signatureTail: expect.stringContaining('number'), declarationSource: { path: 'south/app.ts' } },
    });
    w.buffer(app, original.replace('amount: number', 'amount: string'));
    expect(receipt(warm)!.isCurrent()).toBe(false);
    expect(receipt(neighbor)!.isCurrent()).toBe(true);
    expect((await diagnostics(runtime, card)).value).toMatchObject({ rows: [] });
    expect((await call()).value).toMatchObject({
      selectedCall: { status: 'exact', signatureTail: expect.stringContaining('string'), declarationSource: { path: 'north/app.ts' } },
    });
    w.buffer(app);
    expect((await diagnostics(runtime, card)).value).toEqual(first.value);
  } finally { runtime.retireWorkspaceIncarnation(); alone.retireWorkspaceIncarnation(); }
}, 90_000);

test('typing, saving, closing and reopening a view neither polls nor rebuilds a matching independent app', async () => {
  const w = workspace();
  const runtime = await createSemanticRuntime(w.options);
  const file = w.file('north', 'card.html');
  try {
    const south = await runtime.openApp({ ...request, projectKey: 'south' });
    const references = {
      kind: 'template-references', cursor: w.cursor('south'), page: { size: 1 },
      includeDeclaration: true, inquiryProfile: 'mcp-orientation',
    } as const;
    const held = south.ask(references);
    // The orientation budget keeps projection values, not checker-backed reference DTOs.
    const summary = { kind: 'summary', inquiryProfile: 'mcp-orientation' } as const;
    const retained = south.ask(summary);
    const next = held.continuations!.find(item => item.kind === 'next-page')!.targetQuery!;
    const first = await runtime.answerAppQuery(w.select('north'));
    const readFile = vi.spyOn(w.host, 'readFile');
    const build = vi.spyOn(TypeSystemProjectBuilder.prototype, 'build');
    for (const [action, text] of [
      ['dirty', view.replace('labelText', 'labelTypo')], ['repair', view],
      ['save', view + ' '], ['close', undefined], ['reopen', view + ' '],
    ] as const) {
      if (action === 'save') w.write(file, text!);
      readFile.mockClear();
      w.buffer(file, text);
      const current = await runtime.answerAppQuery(w.select('north'));
      expect((current.value as SemanticTemplateCursorInfoResult).selectedMemberName)
        .toBe(action === 'dirty' ? 'labelTypo' : 'labelText');
      expect(readFile.mock.calls.some(([name]) => path.resolve(name).startsWith(w.file('south') + path.sep))).toBe(false);
      expect(receipt(held)!.isCurrent()).toBe(true);
      expect(await runtime.openApp({ ...request, projectKey: 'south' })).toBe(south);
      expect(south.ask(next)).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });
      expect(south.ask(references).value).toEqual(held.value);
      expect(south.ask(summary).value).toBe(retained.value);
      if (action === 'repair') expect(current.value).toEqual(first.value);
    }
    expect(build.mock.calls.some(([project]) => project.projectKey === 'south')).toBe(false);
    expect(runtime.sessionAnalysisCacheOverview().value.cachedAppCount).toBe(2);
    // A real unannounced modification must still revoke the previous proof on access.
    w.write(w.file('south', 'card.html'), view.replace('labelText', 'newTitle'));
    expect(receipt(held)!.isCurrent()).toBe(false);
    const replacement = await runtime.openApp({ ...request, projectKey: 'south' });
    expect(replacement).not.toBe(south);
    expect(replacement.ask(next)).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'stale' } } });
    expect(runtime.sessionAnalysisCacheClear().value.remainingCachedApps).toBe(0);
    expect(replacement.isCurrent()).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('unwatched linked replacements change exact declarations; physical edits do not authorize external renames', async () => {
  const w = workspace();
  const runtime = await createSemanticRuntime(w.options);
  const inspect = async (target: string) => {
    const site = await runtime.answerAppQuery(w.select('north', 'title'));
    const member = (site.value as SemanticTemplateCursorInfoResult).selectedMember!;
    expect(member.name).toBe('title');
    expect(path.resolve(w.options.workspaceRoot, member.declarationSource!.path!)).toBe(w.statePath(target));
    return site;
  };
  const errors = async () => {
    const result = await runtime.answerAppQuery({ ...request, projectKey: 'north', kind: 'typescript-diagnostics' });
    return (result.value as SemanticTypeScriptDiagnosticsResult).rows.filter(row => row.code === 2339).map(row => row.message);
  };
  try {
    const prior = await inspect('north');
    const plan = await runtime.answerAppQuery(w.rename());
    expect((plan.value as SemanticTemplateRenameResult).status).toBe('available');
    expect(await runtime.answerAppQuery(w.rename('title'))).toMatchObject({ value: { status: 'not-available', edits: [] } });
    const other = await runtime.answerAppQuery(w.select('south', 'title'));
    w.unlinkNorth();
    const undoLink = w.link('north', 'other');
    expect(receipt(prior)!.isCurrent()).toBe(false);
    expect(receipt(plan)!.isCurrent()).toBe(false);
    expect(receipt(other)!.isCurrent()).toBe(true);
    const linked = await inspect('other');
    const newPlan = await runtime.answerAppQuery(w.rename());
    expect(newPlan.value).toEqual(plan.value);
    expect(newPlan.analysisBasis).not.toEqual(plan.analysisBasis);
    const target = w.statePath('other');
    w.buffer(target, w.state.replace('title', 'other'));
    expect(receipt(linked)!.isCurrent()).toBe(false);
    expect(await errors()).toHaveLength(1);
    w.buffer(target);
    expect(await errors()).toEqual([]);
    w.write(target, w.state.replace('title', 'saved'));
    expect(await errors()).toHaveLength(1);
    undoLink();
    w.link('north', 'north');
    expect((await inspect('north')).value).toEqual(prior.value);
    expect(await errors()).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a late change during edit mapping invalidates the plan without replay or collateral receipt loss', async () => {
  const w = workspace();
  const session = new ManagedSemanticWorkspaceSession(w.options);
  try {
    const sibling = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(w.select('south')));
    const invoke = vi.fn();
    const veto = session.run(async context => {
      const answer = await context.runtime.answerAppQuery(w.rename());
      expect(answer).toMatchObject({ result: 'answered', value: { status: 'available' } });
      invoke();
      const source = w.statePath('north');
      context.readSourceText(source);
      await Promise.resolve();
      w.write(source, w.state.replace('title', 'unrelated'));
      return answer.value;
    });
    await expect(veto).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_OPERATION_STALE', reason: 'analysis-basis-changed' });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(await session.run(context => context.tryAbsorbReceipt(sibling.receipt))).toBe(true);
    await session.clearAnalysisCache({}, () => undefined);
    expect(await session.run(context => context.tryAbsorbReceipt(sibling.receipt))).toBe(false);
    sibling.receipt.dispose();
    expect(await session.run(({ runtime }) => runtime.answerAppQuery(w.rename())))
      .toMatchObject({ result: 'answered', value: { status: 'available' } });
  } finally { await session.dispose(); }
}, 90_000);

test('cancellation at final validation cannot publish a mapped edit or strand the next reader', async () => {
  const stop = new Error('cancel during validation');
  let signal: AbortSignal | undefined;
  const w = workspace(() => signal?.throwIfAborted());
  const session = new ManagedSemanticWorkspaceSession(w.options);
  const controller = new AbortController();
  const mapped = vi.fn();
  try {
    const first = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(w.rename()));
    const aborted = session.runWithReceipt(async ({ runtime }) => {
      const selected = await runtime.answerAppQuery(w.rename());
      expect(selected.value).toEqual(first.value.value);
      mapped();
      signal = controller.signal;
      controller.abort(stop);
      return selected.value;
    });
    await expect(aborted).rejects.toBe(stop);
    signal = undefined;
    expect(mapped).toHaveBeenCalledTimes(1);
    expect(await session.run(context => context.tryAbsorbReceipt(first.receipt))).toBe(true);
    const script = w.file('north', 'app.ts');
    const original = readFileSync(script, 'utf8');
    w.buffer(script, original.replace('state!: State;', "headlineText = 'occupied'; state!: State;"));
    expect(await session.run(context => context.tryAbsorbReceipt(first.receipt))).toBe(false);
    const blocked = await session.run(({ runtime }) => runtime.answerAppQuery(w.rename()));
    expect(blocked.value).toMatchObject({ status: 'not-available', reason: 'name-conflict', edits: [] });
    w.buffer(script);
    const restored = await session.run(({ runtime }) => runtime.answerAppQuery(w.rename()));
    expect(restored.value).toEqual(first.value.value);
    first.receipt.dispose();
  } finally { signal = undefined; await session.dispose(); }
}, 90_000);
