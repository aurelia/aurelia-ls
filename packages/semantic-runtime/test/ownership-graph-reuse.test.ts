import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticRuntimeAppQueryRequest } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationService } from '../src/configuration/app-analysis-computation.js';
import { routerReviewApp } from './support/router-review-app.js';

const session = { appRetention: 'retain-app', inquiryProfile: 'lsp-cursor', templateAnalysisBreadth: 'resource-local' } as const;
const ownership = {
  ...session, kind: 'template-document-ownership', analysisDepth: 'runtime-topology', includeAuthoringTemplates: false,
} as const;
const diagnostics = (filePath: string) => ({
  ...session, kind: 'app-diagnostics', analysisDepth: 'binding-observation', inquiryProfile: 'lsp-diagnostics',
  sourceFilePath: filePath, sourceFile: { filePath }, includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
} as const);

test('related-file and source ownership reads keep a dormant template warm without leaking its local resources', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/template-compiler-errors');
  const filePath = path.join(workspaceRoot, 'src/local-bindable-probe.html');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  const preparations = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
  const inventory = () => runtime.answerAppQuery({ ...session, kind: 'resource-inventory', includeTypeSurfaces: false });
  try {
    const cold = await runtime.answerAppQuery(ownership);
    const expectedInventory = await inventory();
    expect(preparations).toHaveBeenCalledOnce();
    expect(cold.value).toMatchObject({
      components: expect.arrayContaining([expect.objectContaining({ elementName: 'local-bindable-probe' })]),
    });
    const first = await runtime.answerAppQuery(diagnostics(filePath));
    expect(first.value).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ diagnosticKind: 'template-compiler-error' })]) });
    preparations.mockClear();
    const warm = await runtime.answerAppQuery({ ...ownership, projectKey: runtime.workspace.projects[0]!.projectKey });
    const byPath = await runtime.answerAppQuery({ ...ownership, sourceFilePath: filePath, detail: 'compact' });
    const next = await runtime.answerAppQuery(diagnostics(filePath));
    expect(preparations).not.toHaveBeenCalled();
    for (const result of [warm, byPath]) {
      expect(result).toMatchObject({ result: 'answered', coverage: 'complete', analysisDepth: 'binding-observation' });
      expect(result.value).toEqual(cold.value);
      expect(receipt(result)?.isCurrent()).toBe(true);
    }
    expect(next.value).toEqual(first.value);
    expect(receipt(first)?.isCurrent()).toBe(true);
    expect(runtime.sessionAnalysisCacheOverview().value.cachedAppCount).toBe(1);

    // Inventory includes compiler syntax and visibility from authoring-only
    // worlds. Reusing the same graph here changes completeness even when
    // the returned resource rows look identical.
    expect((await inventory()).value).toEqual(expectedInventory.value);
    expect(preparations).toHaveBeenCalledOnce();
    const again = await runtime.answerAppQuery(ownership);
    expect(again.analysisDepth).toBe('runtime-topology');
    expect(again.value).toEqual(cold.value);
  } finally { preparations.mockRestore(); runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('shared owners retain current receipts, never borrow a truncated cohort, and follow a closed declaration edit', async () => {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import './first'; import './other';
    @customElement({ name: 'desk-app', template }) export class App {}
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  save('app.html', '<p>Ready</p>');
  save('shared.html', '<b>${caption}</b>');
  const declare = (name: string, file: string) => save(file, `import {customElement} from '@aurelia/runtime-html';
    import template from './shared.html';
    @customElement({name:'${name}',template}) export class Card { caption='Ready'; }`);
  declare('first-card', 'first.ts');
  declare('other-card', 'other.ts');
  const workspace = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const ask = (request: SemanticRuntimeAppQueryRequest) =>
    workspace.run(({ runtime }) => runtime.answerAppQuery(request));
  const read = diagnostics(path.join(root, 'shared.html'));
  try {
    expect(await ask({ ...read, authoringTemplateLimit: 1 })).toMatchObject({
      coverage: 'truncated', diagnosticOmissions: ['authoring-template-limit'],
    });
    const cold = await ask(ownership);
    expect(cold.analysisDepth).toBe('runtime-topology');
    await ask(read);
    const { value: warm, receipt: proof } = await workspace.runWithReceipt(({ runtime }) =>
      runtime.answerAppQuery(ownership));
    const absorb = () => workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(proof));
    try {
      expect(warm.analysisDepth).toBe('binding-observation');
      expect(warm.value).toEqual(cold.value);
      expect(warm.value).toMatchObject({
        components: expect.arrayContaining(['first-card', 'other-card'].map(elementName => expect.objectContaining({
          elementName, templateSource: expect.objectContaining({ path: 'shared.html' }),
        }))),
      });
      expect(await absorb()).toBe(true);
      declare('changed-card', 'other.ts');
      expect(await absorb()).toBe(false);
    } finally { proof.dispose(); }
    const changed = await ask(ownership);
    expect(changed.value).toMatchObject({
      components: expect.arrayContaining([expect.objectContaining({ elementName: 'changed-card' })]),
    });
    expect(changed.value).not.toMatchObject({
      components: expect.arrayContaining([expect.objectContaining({ elementName: 'other-card' })]),
    });
    await ask(read);
    expect((await ask({ ...ownership, detail: 'handles' })).analysisDepth).toBe('runtime-topology');
  } finally { await workspace.dispose(); fixture.dispose(); }
}, 60_000);
