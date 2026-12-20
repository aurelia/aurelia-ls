import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { semanticRuntimeAnalysisReceiptFor as proof } from '../src/api/analysis-receipt.js';
import { routerReviewApp } from './support/router-review-app.js';

function appFixture() {
  const app = routerReviewApp();
  app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'desk-app', template }) export class App { title = 'Ready'; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  app.save('app.html', '<p>${title}</p>');
  return app;
}

const session = { appRetention: 'retain-app', inquiryProfile: 'mcp-orientation' } as const;

test('a summary made by a compatible deeper graph cannot outlive that interpretation in routed or batch replay', async () => {
  const fixture = appFixture();
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
  const request = { ...session, analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'app-aggregate' } as const;
  const single = () => runtime.answerAppQuery({ ...request, kind: 'summary' });
  const batch = async () => (await runtime.answerAppQueries({
    ...request, queries: [{ kind: 'summary' }],
  })).value.rows[0]!.answer;
  try {
    for (const analysisDepth of ['binding-observation', 'runtime-topology', 'binding-observation'] as const) {
      // Only the graph changes; project bytes and query identity remain the same.
      await runtime.openApp({ ...request, templateAnalysisBreadth: 'resource-local' });
      const current = await runtime.openApp({ ...request, analysisDepth });
      const expected = current.summary().value;
      expect(expected.analysisDepth).toBe(analysisDepth);
      expect(expected.runtimeBindingObservedDependencies > 0).toBe(analysisDepth === 'binding-observation');
      for (const ask of [single, batch]) {
        const answer = await ask();
        expect(proof(answer)?.isCurrent()).toBe(true);
        expect(answer.analysisDepth).toBe(analysisDepth);
        expect(answer.value).toMatchObject({
          analysisDepth, runtimeBindingObservedDependencies: expected.runtimeBindingObservedDependencies,
        });
        expect((await ask()).value).toBe(answer.value);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 90_000);

test('retained claim disposal honors the project, profile, query kind and graph without retiring the app', async () => {
  const left = appFixture(), right = appFixture();
  const runtime = await createSemanticRuntime({
    workspaceRoot: path.dirname(left.root), projects: [
      { projectKey: 'left', rootDir: left.root }, { projectKey: 'right', rootDir: right.root },
    ],
  });
  const read = (projectKey: string) => runtime.answerAppQuery({ ...session, projectKey, kind: 'summary' });
  const selected = { projectKey: 'left', inquiryProfile: session.inquiryProfile } as const;
  const input = path.join(left.root, 'app.html');
  try {
    const first = await read('left'), peer = await read('right');
    const owner = await runtime.openApp({ projectKey: 'left' });
    const staticAnswer = runtime.appQueryCatalog({ queryKind: 'summary', inquiryProfile: session.inquiryProfile });
    expect(staticAnswer.value.rows).toMatchObject([{ queryKind: 'summary', runtimeBoundary: 'app-world' }]);
    const catalog = runtime.appBuilderQueryCatalog({ inquiryProfile: session.inquiryProfile });
    const builder = runtime.answerAppBuilderQuery({ kind: 'catalog', inquiryProfile: session.inquiryProfile });
    expect(builder.value).toEqual(catalog.value);
    expect(runtime.answerAppBuilderQuery({ kind: 'catalog-integrity' }).result).toBe('answered');
    expect(runtime.disposeQueryClaims({ ...selected, inquiryProfile: 'lsp-cursor' }).value.disposedQueryClaimRecords).toBe(0);
    expect(runtime.disposeQueryClaims({ ...selected, materializationPolicies: ['query-type-projection'] })
      .value.disposedQueryClaimRecords).toBe(0);
    expect(runtime.disposeQueryClaims({ ...selected, scope: 'runtime', queryKinds: ['summary', ' summary '] }).value)
      .toMatchObject({ invalidationKind: 'project-epoch', queryKinds: ['summary'],
        disposedRuntimeQueryClaimRecords: 1, disposedAppQueryClaimRecords: 0 });
    // The remaining app-owned claim is still usable even without the runtime envelope.
    expect((await read('left')).value).toBe(first.value);
    const limited = runtime.disposeQueryClaims({ ...selected, scope: 'cached-apps', sourceFilePath: input });
    expect(limited.value).toMatchObject({ invalidationKind: 'source-epoch', projectKey: 'left',
      disposedRuntimeQueryClaimRecords: 0, disposedAppQueryClaimRecords: 1,
      profileDisposals: [{ scope: 'cached-app', projectKey: 'left' }] });
    const clear = runtime.disposeQueryClaims({ sourceFile: { filePath: input } });
    expect(clear.value).toMatchObject({ scope: 'all', projectKey: 'left', epochKeys: limited.value.epochKeys,
      disposedRuntimeQueryClaimRecords: 1, disposedAppQueryClaimRecords: 0 });
    expect(owner.isCurrent()).toBe(true);
    expect(proof(first)?.isCurrent()).toBe(true);
    expect((await read('left')).value).not.toBe(first.value);
    expect((await read('right')).value).toBe(peer.value);
    expect(runtime.disposeQueryClaims({ queryKinds: ['app-query-catalog'] }).value)
      .toMatchObject({ invalidationKind: 'manual', disposedRuntimeQueryClaimRecords: 1 });
    expect(runtime.disposeQueryClaims().value.disposedQueryClaimRecords).toBeGreaterThan(0);
    expect(runtime.disposeQueryClaims().value.disposedQueryClaimRecords).toBe(0);
  } finally { runtime.retireWorkspaceIncarnation(); left.dispose(); right.dispose(); }
}, 60_000);

test('a foreign file cannot silently turn source invalidation into a purge of the selected project', async () => {
  const left = appFixture(), right = appFixture();
  const runtime = await createSemanticRuntime({
    workspaceRoot: path.dirname(left.root), projects: [
      { projectKey: 'left', rootDir: left.root }, { projectKey: 'right', rootDir: right.root },
    ],
  });
  const read = (projectKey: string) => runtime.answerAppQuery({ ...session, projectKey, kind: 'summary' });
  try {
    const a = await read('left'), b = await read('right');
    expect(() => runtime.disposeQueryClaims({ projectKey: 'left', sourceFilePath: path.join(right.root, 'app.html') }))
      .toThrow(/not owned by selected project/);
    expect(() => runtime.disposeQueryClaims({ projectKey: 'right', sourceFile: { filePath: path.join(left.root, 'app.html') } }))
      .toThrow(/not owned by selected project/);
    expect(() => runtime.disposeQueryClaims({ sourceFilePath: 'app.html' })).toThrow(/multiple projects/);
    expect((await read('left')).value).toBe(a.value);
    expect((await read('right')).value).toBe(b.value);
  } finally { runtime.retireWorkspaceIncarnation(); left.dispose(); right.dispose(); }
}, 60_000);
