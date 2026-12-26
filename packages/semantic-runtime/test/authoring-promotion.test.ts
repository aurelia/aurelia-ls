import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

test('opening a shared library view promotes only its dormant owners, including after mounting and unmounting one', async () => {
  const { root, save, dispose } = routerReviewApp();
  const declare = (mounted: boolean) => save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import view from './app.html';
    import ticker from './ticker.html';
    @customElement({ name: 'catalog-card', template: view }) export class CatalogCard { caption = 'Catalog'; }
    @customElement({ name: 'backup-card', template: view }) export class BackupCard { ${mounted ? "caption = 'Backup';" : ''} }
    @customElement({ name: 'stock-ticker', template: ticker }) export class StockTicker {}
    ${mounted ? 'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: CatalogCard }).start();' : ''}`);
  save('app.html', '<b>${caption}</b>');
  save('ticker.html', '<i>${other}</i>');
  declare(false);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  const authority = () => runtime.appAnalysisComputations.authorityFor(projectKey);
  const session = { projectKey, appRetention: 'retain-app', templateAnalysisBreadth: 'resource-local' } as const;
  const filePath = path.join(root, 'app.html');
  const boot = runtime.workspace.store.readKernelCountSnapshot();
  try {
    const verify = async (mounted: boolean) => {
      await runtime.answerAppQuery({
        ...session, kind: 'template-document-ownership', inquiryProfile: 'lsp-cursor',
        analysisDepth: 'runtime-topology', includeAuthoringTemplates: false,
      });
      const base = authority().ownership()!.emission.preTemplate;
      const appOnly = base.templatePlan.cohortPlan;
      const admitted = mounted ? ['catalog-card'] : [];
      expect(appOnly.ownerPlans.map(owner => owner.definition.name)).toEqual(admitted);
      expect(appOnly.omittedAuthoringDefinitions).toBe(mounted ? 2 : 3);

      const read = await runtime.answerAppQuery({
        ...session, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', analysisDepth: 'binding-observation',
        sourceFilePath: filePath, sourceFile: { filePath }, includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
      });
      expect(read.result).toBe('answered');
      const missing = { rows: expect.arrayContaining([expect.objectContaining({
        diagnosticKind: 'missing-expression-member', source: expect.objectContaining({ path: 'app.html', start: 5, end: 12 }),
      })]) };
      if (mounted) expect(read.value).not.toMatchObject(missing);
      else expect(read.value).toMatchObject(missing);
      const active = authority().current()!.emission;
      expect(active.resourceIndex === base.resourceIndex).toBe(true);
      expect(active.templates.cohortPlan.omittedAuthoringDefinitions).toBe(1);
      expect(active.templates.authoringResources.map(row => row.compilation.definition.name).sort())
        .toEqual(mounted ? ['backup-card'] : ['backup-card', 'catalog-card']);
      expect(appOnly.ownerPlans.map(owner => owner.definition.name)).toEqual(admitted);
      expect(appOnly.authoringCompilerWorld).toBeNull();
    };
    await verify(false);
    declare(true);
    await verify(true);
    declare(false);
    await verify(false);
    runtime.sessionAnalysisCacheClear();
    expect(runtime.workspace.store.readKernelCountSnapshot()).toEqual(boot);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
