import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { queryKeyPart, semanticAppQueryKey } from '../src/api/app-query-identity.js';
import {
  SemanticObservedDependencyLocusKind,
  type SemanticBindingObservedDependencyResult,
  type SemanticBindingObservedDependencySummaryResult,
} from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

function setup() {
  const app = routerReviewApp();
  app.save('app.ts', `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({name:'app-root',template}) export class App { label='Start'; }
    new Aurelia().register(StandardConfiguration).app({component:App,host:document.body}).start();`);
  app.save('app.html', '<p>${label}</p>');
  return app;
}

const cursor = { filePath: 'app.html', line: 0, character: 6 };
const request = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;

test('an incoming parameter search cannot reuse a cheap cursor answer or broaden another query', async () => {
  const local = { kind: 'navigation-context', cursor } as const;
  const key = semanticAppQueryKey(local);
  expect(semanticAppQueryKey({ ...local, includeIncoming: false })).toBe(key);
  expect(semanticAppQueryKey({ ...local, includeIncoming: true })).not.toBe(key);
  const app = setup();
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    for (const selector of [
      { kind: 'template-cursor-info' as const, includeIncoming: true },
      { kind: 'router-overview' as const, includeIncoming: false },
      { kind: 'navigation-context' as const, includeIncoming: 'false' as unknown as boolean },
    ]) {
      expect(await runtime.answerAppQuery({ ...local, ...selector })).toMatchObject({
        result: 'unsupported', value: { unsupportedFields: expect.arrayContaining(['includeIncoming']) },
      });
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
});

test('literal escaped text cannot borrow a selector with separators or control characters', () => {
  const specials = ['\0', '\n', '\u001f', '\u007f', '\u0085', '\u009f', '%', '|', ',', ':', '\\'];
  const inputs = specials.flatMap(char => [char, '%' + char.charCodeAt(0).toString(16).padStart(2, '0')]);
  const segments = inputs.map(queryKeyPart);
  expect(new Set(segments).size).toBe(inputs.length);
  expect(segments.join('')).not.toMatch(/[\p{Cc}|,:\\]/u);
  expect(queryKeyPart(' 🧾/Invoice ')).toBe(' 🧾/Invoice ');
});

test('a submitted owner is stable through caller reuse, retained replay and the next page', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-routed-state-backed-form');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const kind = 'binding-observed-dependencies';
  const owner = (ownerKey: string) => ({ kind: SemanticObservedDependencyLocusKind.Owner, ownerKey } as const);
  try {
    const first = await runtime.answerAppQuery({ ...request, kind, page: { size: 1 } });
    const expected = (first.value as SemanticBindingObservedDependencyResult).rows[0]!.owner.ownerKey;
    const input = { ...owner(expected) };
    const read = (observedDependencyLocus: typeof input) =>
      runtime.answerAppQuery({ ...request, kind, observedDependencyLocus, page: { size: 0 } });
    const submitted = read(input);
    input.ownerKey = 'next request';
    const initial = await submitted;
    expect((await read(input)).page?.totalRows).toBe(0);
    const replay = await read(owner(expected));
    expect(replay.value).toBe(initial.value);
    const next = replay.continuations!.find(item => item.kind === 'next-page')!.targetQuery!;
    expect(next.observedDependencyLocus).toEqual(owner(expected));
    const followed = await runtime.answerAppQuery({ ...request, ...next });
    expect(followed.result).toBe('answered');
    const rows = (followed.value as SemanticBindingObservedDependencyResult).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(row => row.owner.ownerKey === expected)).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('follow-up pages retain only the selected dependency scope, not caller state', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-routed-state-backed-form');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const kind = 'binding-observed-dependencies';
  try {
    const first = await runtime.answerAppQuery({ ...request, kind, page: { size: 1 } });
    const row = (first.value as SemanticBindingObservedDependencyResult).rows[0]!;
    const summary = await runtime.answerAppQuery({ ...request, kind: 'binding-observed-dependency-summary' });
    const cluster = (summary.value as SemanticBindingObservedDependencySummaryResult).rows[0]!;
    const filePath = row.owner.source?.path;
    if (!filePath) throw new Error('Expected a file-backed owner');
    const scopes = [
      { kind: SemanticObservedDependencyLocusKind.Project },
      { kind: SemanticObservedDependencyLocusKind.SourceFile, sourceFile: { filePath } },
      { kind: SemanticObservedDependencyLocusKind.Row, rowKey: row.rowKey },
      { kind: SemanticObservedDependencyLocusKind.Cluster, clusterKey: cluster.clusterKey },
    ] as const;
    for (const scope of scopes) {
      const observedDependencyLocus = 'sourceFile' in scope
        ? { ...scope, sourceFile: { filePath, viewState: first }, viewState: first }
        : { ...scope, viewState: first };
      const issued = await runtime.answerAppQuery({ ...request, kind, observedDependencyLocus, page: { size: 0 } });
      const next = issued.continuations!.find(item => item.kind === 'next-page')!.targetQuery!;
      expect(next.observedDependencyLocus).toStrictEqual(scope);
      const page = await runtime.answerAppQuery({ ...request, ...next });
      const rows = (page.value as SemanticBindingObservedDependencyResult).rows;
      expect(rows.length).toBeGreaterThan(0);
      if (scope.kind === SemanticObservedDependencyLocusKind.Cluster) {
        expect(page.page?.totalRows).toBe(cluster.count);
        expect(rows.every(r => r.bindingKind === cluster.bindingKind && r.occurrence.dependencyKind === cluster.dependencyKind)).toBe(true);
      } else {
        expect(rows[0]!.rowKey).toBe(row.rowKey);
        if (scope.kind === SemanticObservedDependencyLocusKind.Row) expect(page.page?.totalRows).toBe(1);
        if (scope.kind === SemanticObservedDependencyLocusKind.Project) expect(page.page?.totalRows).toBe(first.page?.totalRows);
        if (scope.kind === SemanticObservedDependencyLocusKind.SourceFile) expect(rows.every(r => r.owner.source?.path === filePath)).toBe(true);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a generated plan cannot change its target when the caller edits the next request', async () => {
  const app = setup();
  const fixture = path.resolve(import.meta.dirname, '../fixtures/app-builder/minimal-app-shell-decorator/app-builder-request.json');
  const template = readFileSync(fixture, 'utf8');
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const create = () => ({ ...JSON.parse(template), inquiryProfile: request.inquiryProfile });
  try {
    const input = create();
    const original = runtime.answerAppBuilderQuery(input);
    input.sourceLoweringSourcePlan.sourceLoweringAppShell.targetRef.id = 'updated';
    const replay = runtime.answerAppBuilderQuery(create());
    expect(replay.value).toBe(original.value);
    expect(replay.value).toMatchObject({ sourceLoweringTargetRefs: [{ id: 'app-shell' }] });
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);

test('a retained generator answer distinguishes a backslash from two slashes in application text', async () => {
  const fixture = path.resolve(import.meta.dirname, '../fixtures/app-builder/minimal-app-shell-decorator/app-builder-request.json');
  const template = readFileSync(fixture, 'utf8');
  const app = setup();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const ask = (name: string) => session.run(({ runtime }) => runtime.answerAppBuilderQuery({
    ...JSON.parse(template.replace('"Aurelia Decorator App"', JSON.stringify(name))), inquiryProfile: request.inquiryProfile,
  }));
  const title = (name: string) => ({
    sourcePlan: { projectTooling: { files: expect.arrayContaining([expect.objectContaining({
      path: 'index.html', text: expect.stringContaining(`<title>${name}</title>`),
    })]) } },
  });
  try {
    const first = await ask('Orders\\History');
    const second = await ask('Orders//History');
    expect(first.value).toMatchObject(title('Orders\\History'));
    expect(second.value).toMatchObject(title('Orders//History'));
    expect((await ask('Orders\\History')).value).toBe(first.value);
    await session.clearAnalysisCache({}, () => {});
    const actual = await ask('Orders//History');
    expect(second.value).toEqual(actual.value);
    expect(second.value).not.toBe(actual.value);
  } finally { await session.dispose(); app.dispose(); }
}, 60_000);

test('a different destination cannot share the claim identity of a valid member edit', async () => {
  const app = setup();
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const query = (newName?: string) => ({ kind: 'template-rename', cursor, newName } as const);
  const ask = (name: string) => runtime.answerAppQuery({ ...request, ...query(name) });
  try {
    expect(new Set([undefined, 'no-new-name', 'heading', 'heading '].map(name => semanticAppQueryKey(query(name)))).size)
      .toBe(4);
    expect((await ask('heading')).value).toMatchObject({ status: 'available', edits: [expect.anything(), expect.anything()] });
    expect((await ask('heading ')).value).toMatchObject({ edits: [], reason: 'invalid-new-name' });
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);

test('a stale lookup key cannot borrow the implicit resource selection', async () => {
  const app = setup();
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const ask = (templateResourceScopeIdentityKey?: string) =>
    runtime.answerAppQuery({ ...request, kind: 'template-resource-availability', cursor, templateResourceScopeIdentityKey });
  try {
    expect((await ask()).selection).toBe('exact');
    expect((await ask('no-template-resource-scope')).selection).toBe('absent');
    expect((await ask()).selection).toBe('exact');
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);

test('a seam filter cannot stand in for all seams on the same app', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-task-execution-order');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const ask = (openSeamKindKey?: string) =>
    runtime.answerAppQuery({ ...request, kind: 'open-seams', openSeamKindKey, page: { size: 0 } });
  try {
    const none = await ask('all-open-seam-kinds');
    expect(none.page?.totalRows).toBe(0);
    const all = await ask();
    expect(all.page!.totalRows).toBeGreaterThan(0);
    expect(all.value).toMatchObject({ displayText: expect.not.stringContaining('all-open-seam-kinds') });
    expect((await ask('all-open-seam-kinds')).value).toBe(none.value);
    const kind = 'configuration.open-configuration-option';
    const batch = await runtime.answerAppQueries({
      ...request, queries: [kind, kind + ' ', kind].map(openSeamKindKey => ({
        kind: 'open-seams', openSeamKindKey, page: { size: 0 },
      })),
    });
    const counts = batch.value.rows.map(row => row.answer.page!.totalRows);
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts).toEqual([counts[0], 0, counts[0]]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
