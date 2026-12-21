import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { SemanticRuntime } from '../src/api/runtime.js';
import { semanticRuntimeAnalysisReceiptFor as proof } from '../src/api/analysis-receipt.js';
import { SemanticSourceWorldInputReceipt } from '../src/boot/source-world.js';
import { hasReceiptRead, NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';
import { deferred } from './support/deferred.js';

function setup() {
  const app = routerReviewApp();
  app.save('app.ts', 'export const start = true;');
  return app;
}

test('receipt membership distinguishes exact input identities that sort together, including negative reads', async () => {
  const fixture = setup();
  const inputs = new SemanticRuntimeProjectInputAuthority();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: fixture.root, projectInputAuthority: inputs });
  const a = path.join(fixture.root, 'caf\u00e9.html');
  const b = path.join(fixture.root, 'cafe\u0301.html');
  const keyA = inputs.fileContentReadKey(a), keyB = inputs.fileContentReadKey(b);
  expect(keyA).not.toBe(keyB);
  expect(keyA.localeCompare(keyB)).toBe(0);
  try {
    const source = new SemanticSourceWorldInputReceipt(inputs, [
      inputs.captureExactFileContentRead(a), inputs.captureExactFileContentRead(b),
    ]);
    expect(hasReceiptRead(source.reads, keyA)).toBe(true);
    expect(hasReceiptRead(source.reads, keyB)).toBe(true);
    const { receipt } = await session.runWithReceipt(ctx => ctx.readSourceText(a));
    expect(receipt.observesProjectInput(keyA)).toBe(true);
    expect(receipt.observesProjectInput(keyB)).toBe(false);
    const combined = await session.runWithReceipt(ctx => {
      ctx.readSourceText(b);
      expect(ctx.tryAbsorbReceipt(receipt)).toBe(true);
    });
    receipt.dispose();
    expect(receipt.observesProjectInput(keyA)).toBe(false);
    expect(combined.receipt.observesProjectInput(keyA)).toBe(true);
    expect(combined.receipt.observesProjectInput(keyB)).toBe(true);
    combined.receipt.dispose();
  } finally { await session.dispose(); fixture.dispose(); }
});

test.each([false, true])('cancellation between open and publication retires the candidate (cleanup fails: %s)', async failCleanup => {
  const fixture = setup();
  const cancellation = new Error('registration cancelled during final world check');
  let armed = false;
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(null, () => {
    if (armed) throw cancellation;
  }));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: fixture.root, projectInputAuthority: inputs });
  const original = SemanticRuntime.openResolvedSourceWorld;
  let candidate: SemanticRuntime | undefined;
  const open = vi.spyOn(SemanticRuntime, 'openResolvedSourceWorld').mockImplementationOnce(async (...args) => {
    candidate = await original(...args);
    armed = true;
    return candidate;
  });
  const retire = vi.spyOn(SemanticRuntime.prototype, 'retireWorkspaceIncarnation');
  const cleanup = new Error('injected cleanup failure');
  const originalClear = SemanticRuntime.prototype.sessionAnalysisCacheClear;
  const clear = vi.spyOn(SemanticRuntime.prototype, 'sessionAnalysisCacheClear');
  if (failCleanup) clear.mockImplementationOnce(function (this: SemanticRuntime) {
    originalClear.call(this);
    throw cleanup;
  });
  const consumer = vi.fn(() => 'accepted');
  try {
    const error = await session.run(consumer).catch((e: unknown) => e);
    armed = false;
    if (failCleanup) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors).toEqual([cancellation, cleanup]);
    } else {
      expect(error === cancellation).toBe(true);
    }
    expect(consumer).not.toHaveBeenCalled();
    expect(candidate != null).toBe(true);
    expect(retire.mock.contexts.filter(row => row === candidate).length).toBe(1);
    expect(clear.mock.contexts.filter(row => row === candidate).length).toBe(1);
    expect(session.tryAnalysisCacheOverview({}, row => row.value.cachedAppCount)).toBeNull();
    expect(await session.run(consumer)).toBe('accepted');
    expect(open).toHaveBeenCalledTimes(2);
    expect(consumer).toHaveBeenCalledTimes(1);
  } finally { armed = false; await session.dispose(); vi.restoreAllMocks(); fixture.dispose(); }
});

test('a writer queued by a host pull closes admission before the reader is pinned', async () => {
  const fixture = setup();
  const order: string[] = [];
  let armed = false;
  const writers: Promise<void>[] = [];
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(null, () => {
    if (!armed) return;
    armed = false;
    writers.push(session.clearAnalysisCache({}, () => { order.push('clear'); }));
  }));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: fixture.root, projectInputAuthority: inputs });
  try {
    await session.run(() => 'ready');
    armed = true;
    await session.run(() => { order.push('read'); });
    await Promise.all(writers);
    expect(order).toEqual(['clear', 'read']);
  } finally { armed = false; await session.dispose(); fixture.dispose(); }
});

test('reader setup failure does not strand a writer behind a lease the callback never received', async () => {
  const fixture = setup();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: fixture.root });
  const failure = new Error('injected receipt setup failure');
  const consumer = vi.fn(() => 'accepted');
  try {
    await session.run(() => 'ready');
    vi.spyOn(SemanticRuntime.prototype, 'createAnalysisReceiptBuilder').mockImplementationOnce(() => { throw failure; });
    const reader = session.run(consumer);
    const writer = session.clearAnalysisCache({}, (_answer, outcome) => outcome.status);
    await expect(reader).rejects.toBe(failure);
    expect(consumer).not.toHaveBeenCalled();
    await expect(writer).resolves.toBe('current');
    expect(await session.run(consumer)).toBe('accepted');
  } finally { await session.dispose(); vi.restoreAllMocks(); fixture.dispose(); }
});

test.each(['README.md', 'new.ts'])('revalidates membership changed by %s before the first managed callback', async name => {
  const fixture = setup();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: fixture.root });
  const original = SemanticRuntime.openResolvedSourceWorld;
  const open = vi.spyOn(SemanticRuntime, 'openResolvedSourceWorld').mockImplementationOnce(async (...args) => {
    const candidate = await original(...args);
    fixture.save(name, 'export const afterBoot = true;');
    return candidate;
  });
  const rebind = vi.spyOn(SemanticRuntime.prototype, 'rebindEquivalentSourceWorld');
  const retire = vi.spyOn(SemanticRuntime.prototype, 'retireWorkspaceIncarnation');
  const consumer = vi.fn(() => 'accepted');
  try {
    expect(await session.run(consumer)).toBe('accepted');
    expect(consumer).toHaveBeenCalledTimes(1);
    const changed = name === 'new.ts';
    expect(open).toHaveBeenCalledTimes(changed ? 2 : 1);
    expect(retire).toHaveBeenCalledTimes(changed ? 1 : 0);
    expect(rebind).toHaveBeenCalledTimes(changed ? 0 : 1);
    expect(session.mayDependOnFileContent(path.join(fixture.root, name))).toBe(changed);
  } finally { await session.dispose(); vi.restoreAllMocks(); fixture.dispose(); }
});

test('idle trimming honors use order, never evicts through active loans and does not reopen a closing session', async () => {
  const first = setup(), second = setup();
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: path.dirname(first.root),
    projects: [{ projectKey: 'one', rootDir: first.root }, { projectKey: 'two', rootDir: second.root }],
  });
  const unrelated = path.join(first.root, 'unread.html');
  const cached = () => session.tryAnalysisCacheOverview({}, result => result.value.cachedApps.map(app => app.projectKey));
  const read = (projectKey: string) => session.run(async ({ runtime }) => {
    const answer = await runtime.answerAppQuery({ kind: 'summary', projectKey, appRetention: 'retain-app',
      inquiryProfile: 'mcp-orientation' });
    expect(proof(answer)?.isCurrent()).toBe(true);
    return answer.value;
  });
  const started = deferred<void>(), finish = deferred<void>();
  try {
    expect(session.mayDependOnFileContent(unrelated)).toBe(true);
    await read('one');
    session.trimIdleAppEpochs(1);
    expect(session.mayDependOnFileContent(path.join(first.root, 'app.ts'))).toBe(true);
    expect(session.mayDependOnFileContent(unrelated)).toBe(false);
    expect(() => session.trimIdleAppEpochs(0)).toThrow(/positive limit/);
    await read('two');
    const keep = await read('one');
    expect(cached()).toEqual(['one', 'two']);
    const loan = session.run(async () => { started.resolve(); await finish.promise; });
    await started.promise;
    expect(session.mayDependOnFileContent(unrelated)).toBe(true);
    session.trimIdleAppEpochs(1);
    expect(cached()).toBeNull();
    finish.resolve();
    await loan;
    expect(cached()).toEqual(['one', 'two']);
    session.trimIdleAppEpochs(1);
    expect(cached()).toEqual(['one']);
    expect(await read('one')).toBe(keep);
    expect(session.tryAnalysisCacheOverview({}, result => result.value.typeSystemProjectCount)).toBe(1);
    const clear = session.clearAnalysisCache({}, value => value.value.disposedCachedApps);
    expect(session.mayDependOnFileContent(unrelated)).toBe(true);
    expect(await clear).toBe(1);
    expect(cached()).toEqual([]);
    await session.dispose();
    session.trimIdleAppEpochs(1);
    expect(cached()).toBeNull();
  } finally { finish.resolve(); await session.dispose(); first.dispose(); second.dispose(); }
}, 60_000);

test('a borrowed facade cannot be modified, reflected into a lasting method, or used to absorb an unproved answer', async () => {
  const fixture = setup();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: fixture.root });
  try {
    const { runtime, call } = await session.run(ctx => {
      const facade = ctx.runtime;
      const call = Object.getOwnPropertyDescriptor(facade, 'summary')!.value as typeof facade.summary;
      expect(Reflect.ownKeys(facade)).toContain('summary');
      expect(Object.getPrototypeOf(facade)).toBeNull();
      expect('workspace' in facade).toBe(false);
      expect(() => Reflect.set(facade, 'summary', null)).toThrow(/read-only/);
      expect(() => Reflect.deleteProperty(facade, 'summary')).toThrow(/read-only/);
      expect(() => Reflect.defineProperty(facade, 'other', { value: true })).toThrow(/read-only/);
      const answer = call();
      expect(proof(answer)?.isCurrent()).toBe(true);
      expect(() => ctx.absorb(answer)).toThrow(/auto-composed/);
      expect(() => ctx.absorb(JSON.parse(JSON.stringify(answer)))).toThrow(/does not carry/);
      return { runtime: facade, call };
    });
    expect(() => call()).toThrow(/closed/);
    expect(() => Object.getOwnPropertyDescriptor(runtime, 'summary')).toThrow(/closed/);
    expect(() => Reflect.set(runtime, 'summary', null)).toThrow(/closed/);
  } finally { await session.dispose(); fixture.dispose(); }
});
