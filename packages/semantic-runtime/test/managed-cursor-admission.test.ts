import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationContext } from '../src/api/managed-workspace-session.js';
import { SemanticRuntimeAnalysisReceipt } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticRuntimeAnalysisCurrentnessError } from '../src/kernel/analysis-currentness.js';
import { SemanticRuntimeProjectInputGeneration } from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';
import { deferred } from './support/deferred.js';

function document() {
  const app = routerReviewApp();
  app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'order-app', template }) export class App { count = 2; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  app.save('app.html', '<p>${count}</p>');
  const filePath = path.join(app.root, 'app.html');
  const base = {
    analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    includeAuthoringTemplates: true, sourceFilePath: filePath, appRetention: 'retain-app',
  } as const;
  const diagnostic = {
    ...base, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath },
  } as const;
  const hover = {
    ...base, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor',
    cursor: { filePath, line: 0, character: 6, offset: 6 },
  } as const;
  return { ...app, diagnostic, hover };
}

test('a successful managed cursor read protects its app in the idle project budget', async () => {
  const first = document(), other = document();
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: path.dirname(first.root),
    projects: [{ projectKey: 'one', rootDir: first.root }, { projectKey: 'two', rootDir: other.root }],
  });
  const probe = vi.spyOn(SemanticRuntimeProjectInputGeneration.prototype, 'tryReadExisting');
  try {
    for (const app of [first, other]) await session.run(ctx => ctx.runtime.answerAppQuery(app.diagnostic));
    const result = await session.run(ctx => ctx.runtime.answerAppQuery(first.hover));
    expect(result.result).toBe('answered');
    expect(probe).toHaveBeenCalledOnce();
    expect(probe.mock.results[0]?.value).toBeTruthy();
    session.trimIdleAppEpochs(1);
    expect(session.tryAnalysisCacheOverview({}, r => r.value.cachedApps.map(app => app.projectKey))).toEqual(['one']);
  } finally { probe.mockRestore(); await session.dispose(); first.dispose(); other.dispose(); }
}, 60_000);

test('neither a direct read nor a borrowed facade gets the current callback’s first-read permission', async () => {
  const app = document();
  const direct = await createSemanticRuntime({ workspaceRoot: app.root });
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const start = deferred<ManagedSemanticWorkspaceOperationContext>(), release = deferred<void>();
  const probe = vi.spyOn(SemanticRuntimeProjectInputGeneration.prototype, 'tryReadExisting');
  try {
    await direct.answerAppQuery(app.diagnostic);
    await session.run(ctx => ctx.runtime.answerAppQuery(app.diagnostic));
    const held = session.run(async context => { start.resolve(context); await release.promise; });
    const loan = await start.promise;
    await session.run(async ctx => {
      const expected = (await direct.answerAppQuery(app.hover)).value;
      expect((await loan.runtime.answerAppQuery(app.hover)).value).toEqual(expected);
      expect(probe).not.toHaveBeenCalled();
      expect((await ctx.runtime.answerAppQuery(app.hover)).value).toEqual(expected);
      expect(probe).toHaveBeenCalledOnce();
    });
    release.resolve();
    await held;
  } finally { release.resolve(); probe.mockRestore(); direct.retireWorkspaceIncarnation(); await session.dispose(); app.dispose(); }
}, 60_000);

test('a callback throwing a currentness error or cancellation is never mistaken for a failed input proof', async () => {
  const app = document();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
  const failure = new SemanticRuntimeAnalysisCurrentnessError({
    reason: 'query-answer-lease-changed', message: 'another operation failed', changedReadKeys: ['other'],
  });
  try {
    await session.run(ctx => ctx.runtime.answerAppQuery(app.diagnostic));
    for (const fault of [failure, new Error('cancelled')]) {
      const proof = vi.spyOn(SemanticRuntimeAnalysisReceipt.prototype, 'assertCurrent').mockImplementationOnce(() => {
        throw fault;
      });
      let delivered = 0;
      try {
        const answer = session.run(async ctx => { await ctx.runtime.answerAppQuery(app.hover); delivered++; });
        if (fault === failure) await expect(answer).rejects.toMatchObject({ reason: 'analysis-currentness-changed' });
        else await expect(answer).rejects.toBe(fault);
        expect(proof).toHaveBeenCalledOnce();
        expect(delivered).toBe(0);
      } finally { proof.mockRestore(); }
    }
    expect(await session.run(ctx => ctx.runtime.answerAppQuery(app.hover))).toMatchObject({ result: 'answered' });
  } finally { await session.dispose(); app.dispose(); }
}, 60_000);
