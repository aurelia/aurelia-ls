import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { SemanticAppQueryKind as Kind, type SemanticAppQuery } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';

const pressure = path.resolve(import.meta.dirname, '../fixtures/pressure');
const first = 'resource-bindable-boundary-config';
const second = 'typescript-project-diagnostics';
const workspaceRoot = path.join(pressure, first);
const source = { kind: Kind.SourceFiles, page: { size: 2 } };
const evaluation = { kind: Kind.UnresolvedModules, page: { size: 2 } };
const profile = { inquiryProfile: 'mcp-orientation' } as const;

test('a project page cannot inherit a sibling evaluation, even on retained or standalone reuse', async () => {
  const clean = await createSemanticRuntime({ workspaceRoot, storeKey: 'batch-proof:control' });
  const retained = await createSemanticRuntime({ workspaceRoot, storeKey: 'batch-proof:mixed' });
  try {
    const expected = await clean.answerAppQuery({ ...profile, ...source });
    const evaluated = await clean.answerAppQuery({ ...profile, ...evaluation });
    expect(expected.analysisBasis).toBeDefined();
    expect(expected.analysisBasis).not.toEqual(evaluated.analysisBasis);
    for (const queries of [[evaluation, source, source], [source], [source, evaluation]]) {
      const batch = await retained.answerAppQueries({ ...profile, queries });
      expect(batch.value.appWorldOpened).toBe(false);
      expect(batch.analysisBasis).toEqual(queries.includes(evaluation) ? evaluated.analysisBasis : expected.analysisBasis);
      for (const { index, queryKind, answer } of batch.value.rows) {
        expect(queryKind).toBe(queries[index]!.kind);
        const control = queryKind === Kind.SourceFiles ? expected : evaluated;
        expect(answer.value).toEqual(control.value);
        expect(answer.analysisBasis).toEqual(control.analysisBasis);
        expect(semanticRuntimeAnalysisReceiptFor(answer)?.isCurrent()).toBe(true);
      }
      const standalone = await retained.answerAppQuery({ ...profile, ...source });
      expect(standalone.analysisBasis).toEqual(expected.analysisBasis);
    }
  } finally {
    retained.retireWorkspaceIncarnation();
    clean.retireWorkspaceIncarnation();
  }
});

test('a refusal stays in its own slot without selecting a project, broadening a proof or opening an app', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot: pressure, storeKey: 'batch-proof:selection',
    projects: [{ rootDir: first, projectKey: 'first' }, { rootDir: second, projectKey: 'second' }] });
  try {
    const foreign = { filePath: path.join(pressure, second, 'src/main.ts') };
    const accepted = { kind: Kind.OpenSeamSites, sourceFile: foreign };
    const rejected = { kind: Kind.ResourceDefinitions, sourceFile: foreign };
    const missing = { kind: Kind.TemplateReferences };
    const supported = { ...profile, projectKey: 'first' };
    const expected = await runtime.answerAppQuery({ ...supported, ...source });
    const alone = await runtime.answerAppQuery({ ...profile, ...rejected });
    for (const queries of [[rejected, source, missing], [source, missing, rejected]]) {
      const batch = await runtime.answerAppQueries({ ...supported, queries, appRetention: 'retain-app' });
      expect(batch.value).toMatchObject({ projectKey: 'first', appWorldOpened: false, queryCount: 3 });
      expect(batch.analysisBasis).toEqual(expected.analysisBasis);
      const answer = (query: SemanticAppQuery) => batch.value.rows[queries.findIndex(q => q === query)]!.answer;
      expect(answer(source).value).toEqual(expected.value);
      expect(answer(rejected)).toMatchObject({ result: 'unsupported', value: { unsupportedFields: ['sourceFile'] } });
      expect(answer(missing)).toMatchObject({ result: 'invalid', value: { missingInputs: ['cursor'] } });
      expect(answer(rejected).analysisBasis).toEqual(alone.analysisBasis);
      expect(semanticRuntimeAnalysisReceiptFor(answer(missing))?.projectInputReads).toHaveLength(0);
    }
    expect(runtime.analysisCacheOverview().value.cachedAppCount).toBe(0);
    await expect(runtime.answerAppQueries({ ...supported, queries: [source, accepted] }))
      .rejects.toThrow(/not owned by selected project/);
    const app = await runtime.openApp({ projectKey: 'first' });
    expect(app.ask(rejected)).toMatchObject({ result: 'unsupported', value: { unsupportedFields: ['sourceFile'] } });
    expect(app.ask({ ...source, cursor: { ...foreign, line: 0, character: 0 } })).toMatchObject({
      result: 'unsupported', value: { unsupportedFields: ['cursor'] },
    });
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});

test('the response uses the same ordered selection that determined which rows were admitted', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot, storeKey: 'batch-proof:order' });
  try {
    let reads = 0;
    const invalid = { kind: Kind.Summary, page: { size: 1 } };
    const batch = await runtime.answerAppQueries({
      ...profile,
      get queries() {
        return ++reads === 1 ? [invalid, source] : [source, invalid];
      },
    });
    expect(reads).toBe(1);
    expect(batch.value.rows).toMatchObject([
      { index: 0, queryKind: Kind.Summary, answer: { result: 'unsupported', value: { unsupportedFields: ['page'] } } },
      { index: 1, queryKind: Kind.SourceFiles, answer: { result: 'answered' } },
    ]);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});

test('only an admitted app handle requires retention; an unsupported sibling cannot override disposal', async () => {
  const runtime = await createSemanticRuntime({ workspaceRoot, storeKey: 'batch-proof:handles' });
  try {
    const dispose = { ...profile, appRetention: 'dispose-app' } as const;
    const batch = await runtime.answerAppQueries({ ...dispose,
      queries: [{ kind: Kind.Summary }, { kind: Kind.OpenSeamSummary, detail: 'handles' }] });
    expect(batch.value.appWorldOpened).toBe(true);
    expect(batch.value.rows.map(row => row.answer.result)).toEqual(['answered', 'unsupported']);
    expect(batch.value.rows[1]!.answer.value).toMatchObject({ unsupportedFields: ['detail'] });
    expect(semanticRuntimeAnalysisReceiptFor(batch.value.rows[1]!.answer)?.projectInputReads).toHaveLength(0);
    expect(runtime.analysisCacheOverview().value.cachedAppCount).toBe(0);
    await expect(runtime.answerAppQueries({ ...dispose,
      queries: [source, { kind: Kind.ResourceDefinitions, detail: 'handles' }] })).rejects.toThrow(/handles/);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});
