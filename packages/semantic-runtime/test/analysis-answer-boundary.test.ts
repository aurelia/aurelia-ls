import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { SemanticAnswerTransaction } from '../src/api/analysis-answer-transaction.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeAnalysisReceipt, semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { SemanticRuntimeInputReadScope } from '../src/kernel/project-input.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { QueryClaimGraph } from '../src/inquiry/query-claim-graph.js';

const profile = 'mcp-orientation';
const selection = { projectKey: 'app', inquiryProfile: profile, appRetention: 'retain-app' } as const;

async function workspace() {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-answer-'));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  writeFileSync(path.join(root, 'tsconfig.json'), '{"include":["*.ts"]}');
  const config = path.join(root, 'aurelia.project.json');
  const initial = '{"version":2}';
  writeFileSync(config, initial);
  writeFileSync(path.join(root, 'main.ts'), 'export const original = 1;');
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{ projectKey: 'app', rootDir: root }] });
  onTestFinished(() => runtime.retireWorkspaceIncarnation());
  return { runtime, config, initial };
}

test('a child savepoint cannot reopen a root that has already proved its answer', async () => {
  const { runtime } = await workspace();
  const transaction = new SemanticAnswerTransaction();
  const savepoint = transaction.savepoint();
  const builder = runtime.createAnalysisReceiptBuilder();
  const boundary = transaction.boundaryFor(builder);
  const proof = builder.seal();
  try {
    boundary.didValidateAnswerLease(proof);
    expect(() => transaction.rollbackTo(savepoint)).toThrow(/proof-validated/);
    expect(() => boundary.assertAnswerAdmissionOpen()).toThrow(/proof-validated/);
    transaction.commit();
  } finally {
    proof.dispose();
  }
});

test('a proof failure cannot replace the original materialization error or leave its transaction active', async () => {
  const { runtime } = await workspace();
  const bodyError = new Error('materialization failed');
  const proofError = new Error('sealing failed');
  const body = vi.spyOn(runtime as unknown as { readSummary(): never }, 'readSummary')
    .mockImplementationOnce(() => { throw bodyError; });
  const seal = vi.spyOn(runtime, 'sealAnalysisReceipt').mockImplementationOnce(() => { throw proofError; });
  let fault: unknown;
  try {
    runtime.summary();
  } catch (error) {
    fault = error;
  } finally {
    seal.mockRestore();
    body.mockRestore();
  }
  expect(fault).toBeInstanceOf(AggregateError);
  expect((fault as AggregateError).errors).toEqual([bodyError, proofError]);
  expect((fault as AggregateError).errors[0]).toBe(bodyError);
  expect(semanticRuntimeAnalysisReceiptFor(runtime.summary())?.isCurrent()).toBe(true);
});

test.each(['none', 'ordinary', 'currentness'])('a conflicting late read unwinds even with a primary failure: %s', async mode => {
  const { runtime, config, initial } = await workspace();
  const authority = runtime.workspace.projectInputAuthority;
  const before = authority.captureExactFileContentRead(config);
  writeFileSync(config, '{"version":2,"exclude":["generated"]}');
  const after = authority.captureExactFileContentRead(config);
  writeFileSync(config, initial);
  expect(after.readKey).toBe(before.readKey);
  expect(after.observedRevision).not.toBe(before.observedRevision);

  // Replay a read from a different instant at the exact lazy-read boundary;
  // do not manufacture a currentness error or alter the immutable generation.
  const scopes = SemanticRuntimeInputReadScope.prototype;
  const read = scopes.readRegisteredInputs;
  let injected = false;
  const spy = vi.spyOn(scopes, 'readRegisteredInputs').mockImplementation(function (this: SemanticRuntimeInputReadScope) {
    const inputs = read.call(this);
    if (injected || !this.key.startsWith('semantic-answer:')) return inputs;
    injected = true;
    return [...inputs, after];
  });
  const primary = mode === 'currentness'
    ? new SemanticRuntimeAnalysisCurrentnessError({ message: 'source moved in the body', reason: 'analysis-lifetime-changed' })
    : new Error('materialization failed');
  const materializer = runtime as unknown as { readSummary(): never };
  const body = mode === 'none' ? null : vi.spyOn(materializer, 'readSummary').mockImplementationOnce(() => { throw primary; });
  let failure: unknown;
  try {
    runtime.summary();
  } catch (error) {
    failure = error;
  } finally {
    body?.mockRestore();
    spy.mockRestore();
  }

  expect(injected).toBe(true);
  const conflict = { reason: 'answer-proof-changed', changedReadKeys: [before.readKey] };
  if (mode === 'currentness') {
    expect(failure).toBe(primary);
  } else if (mode === 'ordinary') {
    expect(failure).toBeInstanceOf(AggregateError);
    const errors = (failure as AggregateError).errors;
    expect(errors[0]).toBe(primary);
    expect(errors[1]).toMatchObject(conflict);
  } else {
    expect(failure).toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
    expect(failure).toMatchObject(conflict);
  }
  expect(() => runtime.trimIdleAppEpochs(1)).not.toThrow();
  const retry = runtime.summary();
  expect(retry.result).toBe('answered');
  expect(semanticRuntimeAnalysisReceiptFor(retry)?.isCurrent()).toBe(true);
  expect((await runtime.answerAppQuery({ ...selection, kind: 'summary' })).result).toBe('answered');
});

test.each(['cancel', 'revoke'])('a final caller check after validation can %s before publication', async mode => {
  const { runtime } = await workspace();
  const controller = new AbortController();
  const failure = new Error('request cancelled at egress');
  const request = { ...selection, signal: controller.signal };
  const prior = runtime.summary();
  const validate = vi.spyOn(SemanticRuntimeAnalysisReceipt.prototype, 'validate');
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let interrupted = false;
  const signal = vi.spyOn(controller.signal, 'throwIfAborted').mockImplementation(() => {
    if (!interrupted && validate.mock.calls.length > 0) {
      interrupted = true;
      if (mode === 'cancel') controller.abort(failure);
      else runtime.clearAnalysisCache({ typeSystemDependencyCacheClearPolicy: 'preserve' });
    }
    check();
  });

  let error: unknown;
  try {
    runtime.frameworkReport(request);
  } catch (caught) {
    error = caught;
  } finally {
    signal.mockRestore();
    validate.mockRestore();
  }
  expect(interrupted).toBe(true);
  if (mode === 'cancel') {
    expect(error).toBe(failure);
  } else {
    expect(error).toBeInstanceOf(SemanticRuntimeAnalysisCurrentnessError);
    expect(error).toMatchObject({ reason: 'analysis-lifetime-changed' });
  }
  expect(semanticRuntimeAnalysisReceiptFor(prior)?.isCurrent()).toBe(mode === 'cancel');
  const fresh = runtime.frameworkReport({ projectKey: selection.projectKey, inquiryProfile: profile });
  expect(fresh.result).toBe('answered');
  expect(semanticRuntimeAnalysisReceiptFor(fresh)?.isCurrent()).toBe(true);
});

test.each(['runtime', 'app', 'nested'])('withdrawing a partially published %s answer preserves the initiating error', async lane => {
  const { runtime } = await workspace();
  const app = await runtime.openApp(selection);
  const readControl = () => runtime.appQueryCatalog({ queryKind: 'summary', inquiryProfile: profile });
  const control = readControl();
  expect(readControl().value).toBe(control.value);
  const ask = () => lane === 'runtime'
    ? runtime.summary({ inquiryProfile: profile })
    : lane === 'app'
      ? app.ask({ kind: 'summary', inquiryProfile: profile })
      : runtime.answerAppQuery({ ...selection, kind: 'summary' });

  // Let the real graph publish first, including the child in a routed answer.
  // An exception here requires withdrawal, not just discarding pending work.
  const graph = QueryClaimGraph.prototype as unknown as { publishProvisionalNode(node: unknown): void };
  const publish = graph.publishProvisionalNode;
  const fault = new Error('injected failure after graph publication');
  const expected = lane === 'nested' ? 2 : 1;
  let published = 0;
  const spy = vi.spyOn(graph, 'publishProvisionalNode').mockImplementation(function (this: QueryClaimGraph, node) {
    publish.call(this, node);
    if (++published === expected) throw fault;
  });
  let failure: unknown;
  try {
    await ask();
  } catch (error) {
    failure = error;
  } finally { spy.mockRestore(); }

  expect(published).toBe(expected);
  expect.soft(failure).toBe(fault);
  const dispose = () => runtime.disposeQueryClaims({
    queryKinds: [lane === 'runtime' ? 'runtime-summary' : 'summary'],
  }).value.disposedQueryClaimRecords;
  expect(dispose()).toBe(0);
  expect(semanticRuntimeAnalysisReceiptFor(control)?.isCurrent()).toBe(true);
  expect(readControl().value).toBe(control.value);
  const retry = await ask();
  expect(retry.result).toBe('answered');
  expect(semanticRuntimeAnalysisReceiptFor(retry)?.isCurrent()).toBe(true);
  expect((await ask()).value).toBe(retry.value);
  expect(dispose()).toBe(expected);
  expect(() => runtime.trimIdleAppEpochs(1)).not.toThrow();
}, 60_000);
