import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime, SemanticRuntime } from '../src/api/runtime.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { semanticRuntimeAnalysisReceiptFor as proof } from '../src/api/analysis-receipt.js';
import { deferred } from './support/deferred.js';
import type {
  SemanticAppOverviewResult, SemanticRouterOverviewResult, SemanticRuntimeAnswer, SemanticRuntimeAppQueryBatchResult,
} from '../src/api/contracts.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const source = { kind: 'source-files', page: { size: 2 } } as const;
const request = { inquiryProfile: 'mcp-orientation', queries: [source, source] } as const;
type Batch = SemanticRuntimeAnswer<SemanticRuntimeAppQueryBatchResult>;
const children = (answer: Batch) => answer.value.rows.map(row => row.answer);

function receipt(answer: SemanticRuntimeAnswer<unknown>) {
  const carrier = proof(answer);
  expect(carrier?.isCurrent()).toBe(true);
  expect(carrier!.basis).toBe(answer.analysisBasis);
  return carrier!;
}

test('a second reader cannot inherit or revoke caller context through its diagnostic and cursor continuations', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-routed-state-backed-form');
  const a = new ManagedSemanticWorkspaceSession({ workspaceRoot });
  const b = new ManagedSemanticWorkspaceSession({ workspaceRoot });
  const filePath = 'src/components/state-backed-form.html';
  try {
    const previous = await a.run(async ({ runtime }) => {
      const owner = runtime.summary();
      const held = receipt(owner);
      const sourceFile = { filePath, previous: owner };
      const cursor = { ...sourceFile, line: 0, character: 25, offset: 25 };
      const responses = await b.run(async ({ runtime }) => [
        await runtime.answerAppQuery({ kind: 'template-cursor-info', cursor }),
        await runtime.answerAppQuery({ kind: 'app-diagnostics', sourceFile, page: { size: 0 } }),
      ]);
      expect(held.isCurrent()).toBe(true);
      for (const answer of responses) {
        expect(proof(answer)).toBeNull();
        const targets = answer.continuations!.flatMap(c => c.targetQuery?.cursor ?? c.targetQuery?.sourceFile ?? []);
        expect(targets.length).toBeGreaterThan(0);
        for (const target of targets) {
          expect(target.filePath).toBe(filePath);
          expect(target).not.toHaveProperty('previous');
        }
      }
      return owner;
    });
    expect(proof(previous)).toBeNull();
  } finally { await a.dispose(); await b.dispose(); }
}, 60_000);

test('only child loans issued with a batch close with it, even when a projection also references another answer', async () => {
  const a = new ManagedSemanticWorkspaceSession({ workspaceRoot });
  const b = new ManagedSemanticWorkspaceSession({ workspaceRoot });
  const original = SemanticRuntime.prototype.answerAppQueries;
  try {
    const previous = await a.run(async ({ runtime }) => {
      const owner = runtime.summary();
      const held = receipt(owner);
      // Simulate an additive view field. A DTO reference isn't a transfer of proof ownership.
      vi.spyOn(SemanticRuntime.prototype, 'answerAppQueries').mockImplementationOnce(async function (this: SemanticRuntime, input) {
        const answer = await original.call(this, input);
        return { ...answer, value: { ...answer.value, related: owner } };
      });
      const { issued, summary } = await b.run(async context => {
        const batch = await context.runtime.answerAppQueries({
          ...request, queries: [source, { kind: 'app-overview', diagnosticPageSize: 0 }],
        });
        children(batch).forEach(receipt);
        const { summary } = batch.value.rows[1]!.answer.value as SemanticAppOverviewResult;
        receipt(summary);
        expect(() => context.absorb(summary)).toThrow(/auto-composed/);
        return { issued: batch, summary };
      });
      expect(proof(issued)).toBeNull();
      expect(children(issued).every(child => proof(child) == null)).toBe(true);
      expect(proof(summary)).toBeNull();
      expect(proof(owner) === held && held.isCurrent()).toBe(true);
      return owner;
    });
    expect(proof(previous)).toBeNull();
  } finally { vi.restoreAllMocks(); await a.dispose(); await b.dispose(); }
}, 60_000);

test.each([true, false])('shared batch payloads, independently revocable child loans (first closes first: %s)', async first => {
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot });
  const a = deferred<Batch>(), b = deferred<Batch>();
  const gates = [deferred<void>(), deferred<void>()];
  const start = (ready: typeof a, i: number) => session.run(async ({ runtime }) => {
    const answer = await runtime.answerAppQueries(request);
    ready.resolve(answer);
    await gates[i]!.promise;
  }).catch(error => { ready.reject(error); throw error; });
  const runs = [start(a, 0)];
  try {
    const aa = await a.promise;
    runs.push(start(b, 1));
    const bb = await b.promise;
    const batches = [aa, bb];
    const held = batches.map(batch => [batch, ...children(batch)].map(receipt));
    const payload = aa.value.rows[0]!.answer.value;
    for (const batch of batches) for (const answer of children(batch)) expect(answer.value).toBe(payload);
    const closed = first ? 0 : 1, open = 1 - closed;
    gates[closed]!.resolve();
    await runs[closed];
    expect(held[closed]!.every(p => !p.isCurrent())).toBe(true);
    expect(held[open]!.every(p => p.isCurrent())).toBe(true);
    expect(new Set(held.flat()).size).toBe(6);
    expect(children(batches[closed]!).every(answer => proof(answer) == null)).toBe(true);
    children(batches[open]!).forEach(receipt);
    gates[open]!.resolve();
    await runs[open];
    expect(held[open]!.every(p => !p.isCurrent())).toBe(true);
    let failed: Batch | undefined;
    await expect(session.run(async ({ runtime }) => {
      failed = await runtime.answerAppQueries(request);
      children(failed).forEach(receipt);
      throw new Error('consumer rejected answer');
    })).rejects.toThrow('consumer rejected answer');
    expect(children(failed!).every(answer => proof(answer) == null)).toBe(true);
    const completed = await session.runWithReceipt(async ({ runtime }) => {
      const hit = await runtime.answerAppQueries(request);
      children(hit).forEach(receipt);
      return hit;
    });
    expect(children(completed.value).every(answer => proof(answer) == null && answer.analysisBasis != null)).toBe(true);
    expect(await session.run(ctx => ctx.tryAbsorbReceipt(completed.receipt))).toBe(true);
    const hits = await session.analysisCacheOverview({}, result => result.value.runtimeQueryClaimProfiles
      .find(row => row.inquiryProfile === 'mcp-orientation')!.queryClaims.retainedAnswerHits);
    expect(hits).toBeGreaterThanOrEqual(3);
    await session.clearAnalysisCache({}, () => {});
    expect(await session.run(ctx => ctx.tryAbsorbReceipt(completed.receipt))).toBe(false);
    completed.receipt.dispose();
    await session.run(async ({ runtime }) => {
      for (const answer of children(await runtime.answerAppQueries(request))) {
        receipt(answer);
        expect(answer.value).not.toBe(payload);
      }
    });
  } finally {
    gates.forEach(gate => gate.resolve());
    await Promise.allSettled(runs);
    await session.dispose();
  }
}, 60_000);

test('embedded overview proofs are scoped to each issue, not the retained overview or batch', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const overview = { kind: 'app-overview', diagnosticPageSize: 0, analysisLimitationPageSize: 0 } as const;
  const router = { kind: 'router-overview', rowPageSize: 0 } as const;
  const batch = { ...request, appRetention: 'retain-app', queries: [overview, router] } as const;
  const nested = (result: Batch) => {
    const [app, routes] = children(result);
    const { summary, diagnostics, analysisLimitations, openSeams } = app!.value as SemanticAppOverviewResult;
    const { routeContexts, routeNodes, routerIssues } = routes!.value as SemanticRouterOverviewResult;
    return [app!, routes!, summary, diagnostics, analysisLimitations, openSeams, routeContexts, routeNodes, routerIssues];
  };
  try {
    const first = nested(await runtime.answerAppQueries(batch));
    const held = first.map(receipt);
    const second = nested(await runtime.answerAppQueries(batch));
    const current = second.map(receipt);
    for (let i = 0; i < held.length; ++i) {
      expect(current[i] === held[i]).toBe(false);
      expect(current[i]!.basis).toEqual(held[i]!.basis);
      held[i]!.dispose();
      expect(current[i]!.isCurrent()).toBe(true);
    }
    const third = nested(await runtime.answerAppQueries(batch));
    third.forEach(receipt);
    runtime.clearAnalysisCache();
    expect(current.every(p => !p.isCurrent())).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
