import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

test('a scoped route hover retains possible composition hosts outside the selected component tree', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  // Nav has a routed placement and can also be selected by name under
  // a different routed host. Recent has no direct dependency on Nav.
  save('app.ts', `import { route, RouterConfiguration } from '@aurelia/router';
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import menu from './menu.html';
    import recent from './recent.html';
    @customElement({ name: 'reports-view', template: 'Reports' }) class Reports {}
    @customElement({ name: 'account-view', template: 'Account' }) class Account {}
    @customElement({ name: 'status-note', template: 'Ready' }) class Status {}
    @customElement({ name: 'recent-box', template: recent }) class Recent {}
    @route({ routes: [{ path: 'reports', component: Reports }] })
    @customElement({ name: 'shared-nav', template: menu }) class Nav {}
    @route({ routes: [{ path: 'reports', component: Account }] })
    @customElement({ name: 'user-page', dependencies: [Recent],
      template: '<recent-box></recent-box><au-viewport></au-viewport>' }) class Users {}
    @route({ routes: [{ path: 'menu', component: Nav }, { path: 'users', component: Users }] })
    @customElement({ name: 'root-app', template: '<au-viewport></au-viewport>' }) class App {}
    new Aurelia().register(StandardConfiguration, RouterConfiguration, Nav, Status)
      .app({ host: document.body, component: App }).start();`);
  const menu = '<a load="reports">Open</a><au-viewport></au-viewport>';
  save('menu.html', menu);
  const compose = (name: string) => save('recent.html', `<au-compose component="${name}"></au-compose>`);
  compose('status-note');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const filePath = path.join(root, 'menu.html');
  const offset = menu.indexOf('reports') + 1;
  const cursor = { filePath, line: 0, character: offset, offset };
  const editor = {
    sourceFilePath: filePath, includeAuthoringTemplates: true, appRetention: 'retain-app',
    analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
  } as const;

  try {
    for (const otherHost of [false, true, false]) {
      compose(otherHost ? 'shared-nav' : 'status-note');
      const coverage = otherHost ? 'open' : 'complete';
      const rows = otherHost
        ? [{ status: 'unknown', reason: expect.stringContaining('au-compose'), outcome: null }]
        : [{ status: 'planned', placement: 'App /menu', outcome: { href: '/menu/reports' } }];

      expect(await runtime.answerAppQuery({
        ...editor, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath }, page: { size: 200 },
      })).toMatchObject({ result: 'answered', value: { rows: [] } });
      expect(await runtime.answerAppQuery({
        ...editor, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', cursor,
      })).toMatchObject({ result: 'answered', coverage, value: { navigationContext: { rows } } });
      expect(runtime.sessionAnalysisCacheOverview().value.cachedApps).toMatchObject([{ runtimeTemplateFileCount: 1 }]);

      // Opening Inspect Routing Context widens; it must not contradict the hover.
      expect(await runtime.answerAppQuery({
        kind: 'navigation-context', sourceFilePath: filePath, cursor, includeIncoming: true,
        inquiryProfile: 'lsp-cursor', includeAuthoringTemplates: true, appRetention: 'retain-app',
      })).toMatchObject({ result: 'answered', coverage, value: { rows } });
      expect(runtime.sessionAnalysisCacheOverview().value.cachedApps[0]?.runtimeTemplateFileCount).toBeUndefined();
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
}, 90_000);
