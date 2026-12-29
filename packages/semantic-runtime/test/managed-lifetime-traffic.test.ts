import path from 'node:path';
import { expect, test } from 'vitest';
import {
  ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceRuntimeReadFacade,
} from '../src/api/managed-workspace-session.js';
import { routerReviewApp } from './support/router-review-app.js';

function lazy<T>(work: () => T): PromiseLike<T> {
  return { then(fulfilled, rejected) { return Promise.resolve().then(work).then(fulfilled, rejected); } };
}

test('membership is pinned to one operation even if the package changes while choosing a project', async () => {
  const app = routerReviewApp();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const save = (name: string) => app.save('package.json', JSON.stringify({ name }));
  try {
    save('warehouse');
    const lookup = await session.run(({ projectRoot }) => {
      expect(projectRoot('warehouse')).toBe(app.root);
      expect(projectRoot('absent')).toBeUndefined();
      return projectRoot;
    });
    expect(() => lookup('warehouse')).toThrow(/operation has closed/);
    const old = await session.runWithReceipt(({ hasProject }) => hasProject);
    expect(() => old.value('warehouse')).toThrow(/operation has closed/);
    await expect(session.run(({ hasProject }) => {
      expect(hasProject('warehouse')).toBe(true);
      save('deliveries');
      expect(hasProject('warehouse')).toBe(true);
      expect(hasProject('deliveries')).toBe(false);
    })).rejects.toMatchObject({ reason: 'source-world-changed' });
    await session.run(({ hasProject, tryAbsorbReceipt }) => {
      expect(hasProject('deliveries')).toBe(true);
      expect(hasProject('warehouse')).toBe(false);
      expect(tryAbsorbReceipt(old.receipt)).toBe(false);
    });
  } finally { await session.dispose(); app.dispose(); }
});

test.each(['reader', 'overview', 'clear'])('a lazy %s cannot enqueue work behind its own lease', async kind => {
  const app = routerReviewApp();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const queued: Promise<unknown>[] = [];
  const project = () => lazy(() => {
    // Don't await an accidentally admitted writer here: it would wait for this same projection to finish.
    expect(() => queued.push(session.clearAnalysisCache({}, () => 'nested'))).toThrow(expect.objectContaining({
      code: 'SEMANTIC_RUNTIME_WORKSPACE_REENTRANT_OPERATION',
      action: 'clear-analysis-cache',
    }));
    return 'complete';
  });
  try {
    const result = kind === 'reader' ? session.run(project)
      : kind === 'overview' ? session.analysisCacheOverview({}, project)
      : session.clearAnalysisCache({}, project);
    expect(await result).toBe('complete');
    expect(await session.run(() => 'reopened')).toBe('reopened');
  } finally { await Promise.allSettled(queued); await session.dispose(); app.dispose(); }
});

test('the first idle trim preserves paging in the last project used, not the last opened', async () => {
  const a = routerReviewApp(), b = routerReviewApp();
  a.save('app.html', '<p>${first} ${second}</p>');
  b.save('app.html', '<p>${third} ${fourth}</p>');
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: path.dirname(a.root),
    projects: [{ projectKey: 'a', rootDir: a.root }, { projectKey: 'b', rootDir: b.root }],
  });
  const page = (runtime: ManagedSemanticWorkspaceRuntimeReadFacade, projectKey: string, cursor?: string) =>
    runtime.answerAppQuery({
      projectKey, kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'mcp-orientation',
      sourceFile: { filePath: 'app.html' }, page: { size: 1, cursor },
    });
  try {
    const first = await session.run(async ({ runtime }) => {
      const initial = await page(runtime, 'a');
      const other = await page(runtime, 'b');
      const recent = await page(runtime, 'a');
      expect(initial.page).toMatchObject({ totalRows: 2, nextCursor: expect.any(String) });
      expect(other.page).toMatchObject({ totalRows: 2, nextCursor: expect.any(String) });
      expect(recent.page).toEqual(initial.page);
      return { a: recent.page!.nextCursor!, b: other.page!.nextCursor! };
    });
    session.trimIdleAppEpochs(1);
    expect(await session.run(({ runtime }) => page(runtime, 'a', first.a))).toMatchObject({
      result: 'answered', page: { returnedRows: 1, exhausted: true },
    });
    expect(await session.run(({ runtime }) => page(runtime, 'b', first.b))).toMatchObject({
      result: 'invalid', page: { returnedRows: 0, cursorProblem: { kind: 'stale' } },
    });
  } finally { await session.dispose(); a.dispose(); b.dispose(); }
}, 60_000);

test('a queued overview keeps its submitted row policy even if a caller reuses the options object', async () => {
  const app = routerReviewApp();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  try {
    await session.run(({ runtime }) => runtime.answerAppQuery({ kind: 'summary', appRetention: 'retain-app' }));
    const options = { cachedAppLimit: 0 };
    const read = () => session.analysisCacheOverview(options, ({ value }) => [value.cachedAppCount, value.cachedApps.length]);
    const compact = read();
    options.cachedAppLimit = 1;
    expect(await compact).toEqual([1, 0]);
    expect(await read()).toEqual([1, 1]);
  } finally { await session.dispose(); app.dispose(); }
}, 60_000);
