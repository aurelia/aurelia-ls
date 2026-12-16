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
