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
