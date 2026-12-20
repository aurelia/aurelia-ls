import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  ManagedSemanticWorkspaceSession, ManagedSemanticWorkspaceOperationStaleError,
  type SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(ready => { resolve = ready; });
  return { promise, resolve };
}

function fixture() {
  const registry = new SemanticRuntimeSessionRegistry();
  const apps = Array.from({ length: 5 }, () => routerReviewApp());
  const workspace = (index: number) => ({ workspaceRoot: apps[index]!.root });
  const read = (index: number) => registry.run(workspace(index), ({ runtime }) => runtime.summary().result);
  const retained = (index: number) => registry.overview(workspace(index), {}, value => value.matchingSessions);
  return {
    registry, apps, workspace, read, retained,
    async dispose() {
      try { await registry.disposeAll(); }
      finally { for (const app of apps) app.dispose(); }
    },
  };
}

test('a recent check stays pageable under pressure; a cold workspace restarts paging but keeps its saved baseline', async () => {
  const { registry, apps, workspace, read, retained, dispose } = fixture();
  const task = aureliaTaskOperations(registry).find(t => t.name === 'aurelia_check')!;
  const check = async (input: object) => {
    const reply = await task.invoke({ ...workspace(0), filePath: 'app.html', ...input });
    return reply.structuredContent.value as SemanticRuntimeAnswer<{
      baselineId?: string; rows?: unknown[]; totals?: { absent: number };
    }>;
  };
  apps[0]!.save('app.html', '<p>${missing} ${notHere}</p>');
  try {
    const first = await check({ page: { size: 1 } });
    const next = { page: { size: 1, cursor: first.page!.nextCursor! } };
    expect(first.page).toMatchObject({ totalRows: 2, nextCursor: expect.any(String) });
    const { baselineId } = (await check({ view: 'baseline' })).value;
    expect(baselineId).toBeTruthy();
    await read(1);
    await read(2);
    expect(await check(next)).toMatchObject({ result: 'answered', page: { returnedRows: 1 } });
    // Inspection cannot rescue the coldest session or displace the active one.
    expect(await retained(1)).toBe(1);
    await read(3);
    expect(await retained(1)).toBe(0);
    expect(await retained(0)).toBe(1);
    await read(4);
    await read(1);
    expect(await retained(0)).toBe(0);
    apps[0]!.save('app.html', '<p>Ready</p>');
    expect(await check(next)).toMatchObject({
      result: 'invalid', page: { returnedRows: 0, cursorProblem: { kind: 'stale' } },
    });
    expect(await check({ since: baselineId })).toMatchObject({ value: { totals: { absent: 2 } } });
    expect(await check({})).toMatchObject({ result: 'answered', page: { totalRows: 0 } });
  } finally { await dispose(); }
}, 90_000);

test('pins every reader until egress without blocking independent roots or bypassing stale checks', async () => {
  const { registry, apps, workspace, read, retained, dispose } = fixture();
  const start = signal();
  const finish = signal();
  const active = registry.run(workspace(0), async ({ runtime }) => {
    await runtime.answerAppQuery({ kind: 'app-diagnostics', sourceFile: { filePath: 'app.html' } });
    start.resolve();
    await finish.promise;
  });
  try {
    await Promise.race([start.promise, active]);
    await read(0);
    for (const index of [1, 2, 3, 4]) await read(index);
    expect(await retained(0)).toBe(1);
    expect(await retained(1)).toBe(0);
    apps[0]!.save('app.html', '<b>${changed}</b>');
    finish.resolve();
    await expect(active).rejects.toBeInstanceOf(ManagedSemanticWorkspaceOperationStaleError);
    // The failed egress is not a newer successful use than roots 2, 3, 4.
    expect(await retained(0)).toBe(0);
    expect(await registry.overview(undefined, {}, value => value.totalSessions)).toBe(3);
  } finally {
    finish.resolve();
    await active.catch(() => {});
    await dispose();
  }
}, 60_000);

test('one multi-project workspace releases cold app graphs only after the last callback exits', async () => {
  const registry = new SemanticRuntimeSessionRegistry();
  const seed = routerReviewApp();
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-recent-'));
  const workspace = { workspaceRoot };
  const start = signal();
  const finish = signal();
  const read = (projectKey: string, cursor?: string) => registry.run(workspace, ({ runtime }) =>
    runtime.answerAppQuery({
      projectKey, kind: 'app-diagnostics', inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
      sourceFile: { filePath: projectKey + '/app.html' }, page: { size: 1, cursor },
    }));
  const cache = () => registry.overview(workspace, { cachedAppLimit: 10 },
    value => value.sessions[0]!.analysisCache!.value);
  try {
    for (const name of ['alpha', 'beta', 'gamma', 'delta']) {
      const dir = path.join(workspaceRoot, name);
      mkdirSync(dir);
      for (const file of ['app.ts', 'tsconfig.json', 'typings.d.ts']) {
        copyFileSync(path.join(seed.root, file), path.join(dir, file));
      }
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, dependencies: { aurelia: '2.0.0-rc.2' } }));
      writeFileSync(path.join(dir, 'app.html'), '<p>${missing} ${notHere}</p>');
    }
    const first = await read('alpha');
    const cold = await read('beta');
    await read('gamma');
    const cursor = first.page!.nextCursor!;
    expect(cursor).toBeTruthy();
    expect(cold.page!.nextCursor).toBeTruthy();
    // A hit, not a new generation, makes alpha recent.
    expect((await read('alpha', cursor)).result).toBe('answered');
    const held = registry.run(workspace, async ({ runtime }) => {
      runtime.summary();
      start.resolve();
      await finish.promise;
    });
    try {
      await Promise.race([start.promise, held]);
      await read('delta');
      expect(await cache()).toMatchObject({ cachedAppCount: 4, typeSystemProjectCount: 4 });
    } finally { finish.resolve(); await held; }
    const remaining = await cache();
    expect(remaining).toMatchObject({ cachedAppCount: 3, typeSystemProjectCount: 3 });
    expect(remaining.cachedApps.map(app => app.projectKey)).toEqual(['alpha', 'delta', 'gamma']);
    expect((await read('alpha', cursor)).result).toBe('answered');
    expect(await read('beta', cold.page!.nextCursor!)).toMatchObject({
      result: 'invalid', page: { returnedRows: 0, cursorProblem: { kind: 'stale' } },
    });
    const restart = await read('beta');
    expect(restart.value).toEqual(cold.value);
    expect((await read('beta', restart.page!.nextCursor!)).result).toBe('answered');
    expect((await read('alpha', cursor)).result).toBe('answered');
  } finally {
    await registry.disposeAll();
    seed.dispose();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);

test('queued readers, cache controls and retirement keep the descriptor requested at submission', async () => {
  const { registry, workspace, read, retained, dispose } = fixture();
  const selector = workspace(0);
  const started = signal(), resume = signal();
  try {
    await read(0);
    await read(1);
    const barrier = registry.clearAnalysisCache(undefined, {}, async () => {
      started.resolve();
      await resume.promise;
    });
    await Promise.race([started.promise, barrier]);
    const operations = Promise.all([
      registry.run(selector, ({ runtime }, descriptor) => {
        runtime.summary();
        return descriptor.workspaceRoot;
      }),
      registry.overview(selector, {}, value => value.sessions[0]?.workspaceDescriptor.workspaceRoot),
      registry.clearAnalysisCache(selector, {}, value => value.sessions[0]?.workspaceDescriptor.workspaceRoot),
      registry.dispose(selector),
    ]);
    // Another request reuses the same mutable object while every call waits.
    selector.workspaceRoot = workspace(1).workspaceRoot;
    resume.resolve();
    await barrier;
    const root = path.normalize(workspace(0).workspaceRoot);
    expect(await operations).toEqual([root, root, root, true]);
    expect(await retained(0)).toBe(0);
    expect(await retained(1)).toBe(1);
  } finally { resume.resolve(); await dispose(); }
}, 60_000);

test('dispose retires only the exact descriptor; an explicit failure does not poison a replacement', async () => {
  const { registry, workspace, read, retained, dispose } = fixture();
  const first = workspace(0);
  const filtered = { ...first, excludedWorkspaceRoots: ['old'] };
  try {
    expect(await registry.dispose(first)).toBe(false);
    await read(0);
    await registry.run(filtered, () => undefined);
    const original = ManagedSemanticWorkspaceSession.prototype.dispose;
    vi.spyOn(ManagedSemanticWorkspaceSession.prototype, 'dispose').mockImplementationOnce(async function (this: ManagedSemanticWorkspaceSession) {
      await original.call(this);
      throw new Error('Rejected explicit retirement');
    });
    await expect(registry.dispose(filtered)).rejects.toThrow('Rejected explicit retirement');
    expect(await registry.dispose(filtered)).toBe(false);
    expect(await retained(0)).toBe(1);
    expect(await registry.run(filtered, () => 'new')).toBe('new');
    expect(await registry.dispose(filtered)).toBe(true);
    expect(await registry.dispose(first)).toBe(true);
    expect(await retained(0)).toBe(0);
  } finally { vi.restoreAllMocks(); await dispose(); }
}, 60_000);

test('a failed idle trim retires the entry, not the answer, and counts one failed session even if cleanup failed too', async () => {
  const { registry, read, retained, dispose } = fixture();
  const prototype = ManagedSemanticWorkspaceSession.prototype;
  const original = prototype.dispose;
  try {
    vi.spyOn(prototype, 'trimIdleAppEpochs').mockImplementationOnce(() => { throw new Error('Partial trim'); });
    const retired = vi.spyOn(prototype, 'dispose').mockImplementationOnce(async function (this: ManagedSemanticWorkspaceSession) {
      await original.call(this);
      throw new Error('Second failure on one session');
    });
    expect(await read(0)).toBe('answered');
    expect(retired).toHaveBeenCalledTimes(1);
    expect(await retained(0)).toBe(0);
    expect(await read(0)).toBe('answered');
    expect(await retained(0)).toBe(1);
    const shutdown = registry.disposeAll();
    expect(registry.disposeAll()).toBe(shutdown);
    await expect(shutdown).rejects.toMatchObject({ errors: [expect.objectContaining({
      message: expect.stringContaining('1 idle semantic workspace session'),
    })] });
    expect(retired).toHaveBeenCalledTimes(2);
    expect(retired.mock.instances[0]).not.toBe(retired.mock.instances[1]);
  } finally { vi.restoreAllMocks(); await dispose().catch(() => {}); }
}, 60_000);

test('shutdown attempts every retirement and stays closed on both immediate and asynchronous failures', async () => {
  const { registry, read, dispose } = fixture();
  const original = ManagedSemanticWorkspaceSession.prototype.dispose;
  const immediate = new Error('Immediate failure');
  const delayed = new Error('Asynchronous failure');
  const sessions: ManagedSemanticWorkspaceSession[] = [];
  try {
    for (const index of [0, 1, 2]) await read(index);
    vi.spyOn(ManagedSemanticWorkspaceSession.prototype, 'dispose').mockImplementation(function (this: ManagedSemanticWorkspaceSession) {
      sessions.push(this);
      if (sessions.length === 1) throw immediate;
      if (sessions.length === 2) return Promise.reject(delayed);
      return original.call(this);
    });
    const shutdown = registry.disposeAll();
    await expect(shutdown).rejects.toMatchObject({ errors: [immediate, delayed] });
    expect(new Set(sessions).size).toBe(3);
    expect(registry.disposeAll()).toBe(shutdown);
    expect(() => read(0)).toThrow(/disposal/);
  } finally {
    vi.restoreAllMocks();
    await Promise.all(sessions.map(session => original.call(session)));
    await dispose().catch(() => {});
  }
}, 60_000);

test('lazy cache projectors remain inside the process gate until their own resolution', async () => {
  const registry = new SemanticRuntimeSessionRegistry();
  // Start, but do not await, the nested writer. Letting it queue behind
  // its own unfinished projection would otherwise deadlock this test.
  let nested: Promise<string>;
  const project = (): PromiseLike<string> => ({
    then(resolve, reject) {
      nested = registry.clearAnalysisCache(undefined, {}, () => 'nested writer');
      return Promise.resolve('outer').then(resolve, reject);
    },
  });
  try {
    for (const operation of ['overview', 'clearAnalysisCache'] as const) {
      expect(await registry[operation](undefined, {}, project)).toBe('outer');
      await expect(nested!).rejects.toMatchObject({ code: 'AURELIA_MCP_SESSION_REGISTRY_REENTRANT_OPERATION' });
    }
    expect(await registry.clearAnalysisCache(undefined, {}, () => 'later')).toBe('later');
  } finally { await registry.disposeAll(); }
});

test('queued readers run together, but a waiting writer is a barrier for the next reader even after rejection', async () => {
  const registry = new SemanticRuntimeSessionRegistry();
  const start = signal(), both = signal(), release = signal(), done = signal();
  const events: string[] = [];
  const writer = registry.clearAnalysisCache(undefined, {}, async () => {
    start.resolve();
    await release.promise;
  });
  const reader = (label: string) => registry.overview(undefined, {}, async () => {
    events.push(label);
    if (events.length === 2) both.resolve();
    await done.promise;
    if (label === 'second') throw new Error('Projection failed');
  });
  try {
    await start.promise;
    const group = Promise.allSettled([reader('first'), reader('second')]);
    const barrier = registry.clearAnalysisCache(undefined, {}, () => events.push('writer'));
    const tail = registry.overview(undefined, {}, () => events.push('tail'));
    expect(events).toEqual([]);
    release.resolve();
    await writer;
    await both.promise;
    expect(events).toEqual(['first', 'second']);
    done.resolve();
    expect(await group).toMatchObject([{ status: 'fulfilled' }, { status: 'rejected', reason: new Error('Projection failed') }]);
    await Promise.all([barrier, tail]);
    expect(events).toEqual(['first', 'second', 'writer', 'tail']);
  } finally { release.resolve(); done.resolve(); await registry.disposeAll(); }
});

test('failed admissions and rejected projections do not displace live sessions or mask cleanup failures', async () => {
  const { registry, workspace, read, retained, dispose } = fixture();
  const original = ManagedSemanticWorkspaceSession.prototype.dispose;
  const failure = new Error('Rejected projection');
  try {
    for (const index of [0, 1, 2]) await read(index);
    await expect(registry.run({ workspaceRoot: path.join(workspace(0).workspaceRoot, 'absent') }, () => 1))
      .rejects.toThrow();
    const retirement = vi.spyOn(ManagedSemanticWorkspaceSession.prototype, 'dispose')
      .mockImplementationOnce(async function (this: ManagedSemanticWorkspaceSession) {
        await original.call(this);
        throw new Error('Retirement failed');
      });
    await expect(registry.run(workspace(3), () => { throw failure; })).rejects.toBe(failure);
    expect(retirement).toHaveBeenCalledTimes(1);
    expect(await retained(0)).toBe(1);
    expect(await retained(3)).toBe(0);
    expect(await registry.overview(undefined, {}, value => value.totalSessions)).toBe(3);
    await expect(registry.disposeAll()).rejects.toBeInstanceOf(AggregateError);
    expect(retirement).toHaveBeenCalledTimes(4);
  } finally {
    vi.restoreAllMocks();
    await dispose().catch(() => {});
  }
}, 60_000);
