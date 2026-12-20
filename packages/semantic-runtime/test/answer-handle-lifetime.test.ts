import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime, type SemanticRuntime } from '../src/api/runtime.js';
import { semanticRuntimeAnalysisReceiptFor as proof } from '../src/api/analysis-receipt.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';

const projectKey = 'reader';
const options = { projectKey, analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local',
  includeAuthoringTemplates: true } as const;
const markup = '<p>${data.nested.record.}</p>';
const source = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'my-app', template })
export class App { data = { nested: { record: { caption: 'Hello' } } }; }
new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`;

function fixture() {
  const app = routerReviewApp();
  app.save('app.html', markup);
  app.save('app.ts', source);
  return app;
}

async function expose(runtime: SemanticRuntime, root: string) {
  const store = runtime.workspace.store;
  const filePath = path.join(root, 'app.html');
  const app = await runtime.openApp({ ...options, sourceFilePath: filePath });
  const present = new Set(store.productDetails.readEntries().map(x => x.productHandle));
  const offset = markup.indexOf('}');
  const cursor = { filePath, line: 0, character: offset, offset };
  const query = { ...options, cursor, detail: 'handles' } as const;
  const answer = await runtime.templateCursorInfo(query);
  const owner = answer.value.memberOwnerType?.handles?.productHandle;
  if (!owner) throw new Error('Expected the projected record type at the incomplete member access');
  // A $this. cursor would select an already materialized owner and fail to detect early disposal.
  expect(present.has(owner)).toBe(false);
  const detail = store.productDetails.readEntry(owner);
  expect(detail != null).toBe(true);
  type Handle = Parameters<typeof store.read>[0];
  const handles = new Set<Handle>();
  function visit(value: unknown): void {
    if (typeof value === 'string' && store.read(value as Handle)) handles.add(value as Handle);
    if (value && typeof value === 'object') Object.values(value).forEach(visit);
  }
  visit(answer.value);
  expect(handles.size).toBeGreaterThan(3);
  const check = () => {
    expect(app.isCurrent()).toBe(true);
    expect(proof(answer)?.isCurrent()).toBe(true);
    expect([...handles].filter(handle => store.read(handle) == null)).toEqual([]);
    expect(store.productDetails.readEntry(owner) === detail).toBe(true);
  };
  check();
  return { app, query, owner, check, answer };
}

test('planning, evaluator and commit cancellation keep incumbent handles live until a successful replacement', async () => {
  const { root, save, dispose } = fixture();
  let active: AbortController | null = null;
  const beforeHostOperation = () => {
    if (active == null) return;
    active.abort(new Error('cancelled at host boundary'));
    active.signal.throwIfAborted();
  };
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projects: [{ projectKey, rootDir: root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(null, beforeHostOperation)),
  });
  const store = runtime.workspace.store;
  const prepare = runtime.appAnalysisComputations.prepare.bind(runtime.appAnalysisComputations);
  let arm: 'prepare' | 'commit' | null = null;
  const run = vi.spyOn(runtime.appAnalysisComputations, 'prepare').mockImplementation((project, plan) => {
    if (arm === 'prepare') active = new AbortController();
    const attempt = prepare(project, plan);
    if (arm === 'commit') active = new AbortController();
    return attempt;
  });
  const replace = () => runtime.answerAppQuery({ kind: 'app-diagnostics', analysisDepth: 'binding-observation', projectKey,
    inquiryProfile: 'lsp-cursor', templateAnalysisBreadth: 'app-aggregate', page: { size: 1 }, appRetention: 'retain-app' });
  try {
    const held = await expose(runtime, root);
    for (const phase of ['plan', 'prepare', 'commit', 'prepare'] as const) {
      if (phase === 'plan') active = new AbortController();
      else arm = phase;
      const failure = await replace().then(() => null, (error: unknown) => error);
      const controller: AbortController | null = active;
      active = arm = null;
      expect(controller?.signal.aborted, phase).toBe(true);
      expect(failure === controller?.signal.reason, phase).toBe(true);
      held.check(); // before any chance for another query to rematerialize the owner
    }
    await runtime.templateCursorInfo({ ...held.query, detail: 'compact' });
    held.check();
    await replace();
    expect(held.app.isCurrent()).toBe(false);
    expect(store.read(held.owner)).toBeNull();
    const next = await expose(runtime, root);
    expect(next.owner).toBe(held.owner);
    save('app.ts', source.replace('caption', 'heading'));
    runtime.workspace.projectInputAuthority.advance([
      new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, path.join(root, 'app.ts')),
    ]);
    const result = await runtime.templateCompletions(next.query);
    const names = result.value.candidates.map(item => item.name);
    expect(names).toContain('heading');
    expect(names).not.toContain('caption');
    expect(next.app.isCurrent()).toBe(false);
    runtime.clearAnalysisCache();
    expect(store.read(next.owner)).toBeNull();
    expect(store.productDetails.readEntry(next.owner)).toBeNull();
    expect(proof(held.answer)?.isCurrent()).toBe(false);
  } finally { run.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('pull-only checker replacement and restoration do not reuse a stale lazy owner', async () => {
  const { root, save, dispose } = fixture();
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{ projectKey, rootDir: root }] });
  try {
    const initial = await expose(runtime, root);
    for (const name of ['heading', 'caption']) {
      save('app.ts', source.replace('caption', name));
      const current = await runtime.templateCompletions(initial.query);
      const names = current.value.candidates.map(item => item.name);
      expect(names).toContain(name);
      expect(names).not.toContain(name === 'caption' ? 'heading' : 'caption');
      expect(initial.app.isCurrent()).toBe(false);
    }
    runtime.clearAnalysisCache();
    expect(runtime.workspace.store.read(initial.owner)).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test.each([true, false])('stale entrypoint refusal never sweeps a live sibling (reader first: %s)', async readerFirst => {
  const reader = fixture();
  const other = fixture();
  other.save('second.ts', source.replace('my-app', 'other-app'));
  const runtime = await createSemanticRuntime({
    workspaceRoot: path.dirname(reader.root),
    projects: [{ projectKey, rootDir: reader.root }, { projectKey: 'multiple', rootDir: other.root }],
  });
  const multi = () => runtime.openApp({ projectKey: 'multiple', applicationEntrypointPolicy: 'aggregate-independent-graphs' });
  const refuse = () => expect(runtime.openApp({ projectKey: 'multiple' })).rejects.toMatchObject({
    code: 'SEMANTIC_RUNTIME_APP_ENTRYPOINT_SELECTION_REQUIRED',
  });
  try {
    const early = readerFirst ? await expose(runtime, reader.root) : null;
    const previous = await multi();
    const held = early ?? await expose(runtime, reader.root);
    await refuse();
    expect(previous.isCurrent()).toBe(true);
    held.check();
    for (const text of [source + '\n// changed', source, source]) {
      const incumbent = await multi();
      other.save('app.ts', text);
      runtime.workspace.projectInputAuthority.advance([
        new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, path.join(other.root, 'app.ts')),
      ]);
      held.check();
      await refuse();
      held.check();
      expect(incumbent.isCurrent()).toBe(false);
      expect(runtime.sessionAnalysisCacheOverview().value.cachedAppCount).toBe(1);
      expect(runtime.typeSystemProjects.readEntryCount()).toBe(1);
    }
    runtime.clearAnalysisCache();
    expect(held.app.isCurrent()).toBe(false);
    expect(runtime.workspace.store.read(held.owner)).toBeNull();
    expect(runtime.workspace.store.productDetails.readEntry(held.owner)).toBeNull();
  } finally { runtime.retireWorkspaceIncarnation(); reader.dispose(); other.dispose(); }
}, 90_000);
