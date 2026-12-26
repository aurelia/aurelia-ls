import { unlinkSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticTemplateDocumentOwnershipResult } from '../src/api/app-topology.js';
import type { SemanticRuntimeAppQueryRequest } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { SEMANTIC_RUNTIME_APP_ENTRYPOINT_SELECTION_REQUIRED_ERROR_CODE } from '../src/configuration/application-entrypoint-preflight.js';
import { routerReviewApp } from './support/router-review-app.js';

const ownership = {
  kind: 'template-document-ownership', inquiryProfile: 'lsp-cursor', analysisDepth: 'runtime-topology',
  templateAnalysisBreadth: 'resource-local', includeAuthoringTemplates: false, appRetention: 'retain-app',
} as const;
const entrypoint = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { Badge } from './register';
import template from './app.html';
@customElement({ name:'desk-app', dependencies: [Badge], template }) export class App {}
new Aurelia().register(StandardConfiguration).app({ host:document.body, component:App }).start();`;
const dormant = 'export const installed = false;';

function setup() {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  const register = (view: 'sun' | 'sky', target: 'west' | 'east' = 'west') => {
    save('register.ts', `import { CustomElement } from '@aurelia/runtime-html';
import { Tag as Label } from './${target}';
import template from './${view}.html';
export const Badge = CustomElement.define({ name:'desk-card', aliases:['desk-label'], template }, Label);`);
    // Neither the length nor the timestamp distinguishes the registrations.
    utimesSync(path.join(root, 'register.ts'), 1_000_000_000, 1_000_000_000);
  };
  save('app.ts', entrypoint);
  save('app.html', '<desk-label></desk-label>');
  save('off.ts', dormant);
  for (const model of ['west.ts', 'east.ts']) save(model, "export class Tag { text = 'hello'; }");
  for (const template of ['sun.html', 'sky.html']) save(template, '<p>${text}</p>');
  register('sun');
  const workspace = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const read = (request: SemanticRuntimeAppQueryRequest) => workspace.run(async ({ runtime }) => {
    const answer = await runtime.answerAppQuery(request);
    expect(answer).toMatchObject({ result: 'answered', coverage: 'complete', selection: 'not-applicable' });
    return answer.value as SemanticTemplateDocumentOwnershipResult;
  });
  const hold = () => workspace.runWithReceipt(({ runtime }) => runtime.answerAppQuery({
    ...ownership, sourceFilePath: path.join(root, 'app.html'),
  }));
  return {
    root, read, hold, save, register, workspace,
    async dispose() { await workspace.dispose(); fixture.dispose(); },
  };
}

function check(plain: SemanticTemplateDocumentOwnershipResult, template: string, model: string) {
  expect(plain).not.toHaveProperty('features');
  expect(plain.sources.map(row => row.path)).toEqual(['app.html', template]);
  expect(plain.components.map(c => [
    c.elementName, c.className, c.registrationSource?.path, c.targetDeclarationSource?.path, c.templateSource.path,
  ])).toEqual([
    ['desk-app', 'App', 'app.ts', 'app.ts', 'app.html'],
    ['desk-card', 'Tag', 'register.ts', model, template],
  ]);
  expect(plain.components.some(c => 'handles' in c)).toBe(false);
}

test('compact ownership follows the registration, backing class and template independently across silent edits', async () => {
  const { read, hold, register, workspace, dispose } = setup();
  try {
    const { value: first, receipt } = await hold();
    const cold = first.value as SemanticTemplateDocumentOwnershipResult;
    const compact = { ...ownership, projectKey: cold.projectKey, detail: 'compact' } as const;
    const detailed = { ...compact, detail: 'handles' } as const;
    const reuse = () => workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(receipt));
    try {
      check(cold, 'sun.html', 'west.ts');
      const full = await read(detailed);
      expect(full.sources).toEqual(cold.sources);
      expect(full.components.map(({ handles: _, ...row }) => row)).toEqual(cold.components);
      expect(full.features).toMatchObject([
        { kind: 'root', componentIndex: 0 },
        { kind: 'use', consumerIndex: 0, componentIndex: 1, lookup: 'desk-label', visibility: 'local' },
      ]);
      expect(await reuse()).toBe(true);
      register('sun', 'east');
      expect(await reuse()).toBe(false);
      check(await read(compact), 'sun.html', 'east.ts');
    } finally { receipt.dispose(); }

    register('sky', 'east');
    check(await read(compact), 'sky.html', 'east.ts');
    // A caller can finish its projection after an unobserved dependency change.
    // The sealed operation must refuse the old reply, not replay the callback.
    let projections = 0;
    await expect(workspace.run(async ({ runtime }) => {
      projections++;
      const result = await runtime.answerAppQuery(compact);
      register('sun');
      return result;
    })).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
    expect(projections).toBe(1);
    expect(await read(compact)).toEqual(cold);
    check(cold, 'sun.html', 'west.ts');
  } finally { await dispose(); }
}, 60_000);

test('a missing asset is a negative ownership fact, and unchanged paths do not certify template contents', async () => {
  const { root, read, hold, save, workspace, dispose } = setup();
  const remove = () => unlinkSync(path.join(root, 'sun.html'));
  const restore = () => save('sun.html', '<p>${text}</p>');
  const duringRead = (change: () => void) => workspace.run(async ({ runtime }) => {
    const answer = await runtime.answerAppQuery(ownership);
    change();
    return answer;
  });
  try {
    remove();
    const missing = await hold();
    try {
      expect(missing.value.value).toMatchObject({
        sources: [{ path: 'app.html' }], components: [{ elementName: 'desk-app' }],
      });
      expect((await read({ ...ownership, detail: 'handles' })).features).toMatchObject([
        { kind: 'root', componentIndex: 0 },
        { kind: 'use', lookup: 'desk-label', visibility: 'local', componentIndex: null },
      ]);
      restore();
      expect(await workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(missing.receipt))).toBe(false);
    } finally { missing.receipt.dispose(); }

    const present = await hold();
    try {
      check(present.value.value as SemanticTemplateDocumentOwnershipResult, 'sun.html', 'west.ts');
      save('sky.html', '<p>Unclaimed</p>');
      expect(await workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(present.receipt))).toBe(true);
      await expect(duringRead(() => save('sun.html', '<p>${test}</p>')))
        .rejects.toMatchObject({ reason: 'analysis-basis-changed' });
      expect(await workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(present.receipt))).toBe(false);
      expect(await read(ownership)).toEqual(present.value.value);
    } finally { present.receipt.dispose(); }

    await expect(duringRead(remove)).rejects.toMatchObject({ reason: 'source-world-changed' });
    expect(await read(ownership)).toEqual(missing.value.value);
    restore();
    check(await read(ownership), 'sun.html', 'west.ts');
  } finally { await dispose(); }
}, 60_000);

test('a later disjoint bootstrap invalidates ownership; explicit aggregation never authorizes default admission', async () => {
  const { read, hold, save, workspace, dispose } = setup();
  try {
    const { value, receipt } = await hold();
    const original = value.value as SemanticTemplateDocumentOwnershipResult;
    const strict = { ...ownership, projectKey: original.projectKey } as const;
    try {
      // Same project membership, class, element name and template. Two activation sites.
      save('off.ts', entrypoint);
      expect(await workspace.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(receipt))).toBe(false);
    } finally { receipt.dispose(); }
    const refusal = {
      code: SEMANTIC_RUNTIME_APP_ENTRYPOINT_SELECTION_REQUIRED_ERROR_CODE,
      activationSourceCount: 2, activationSiteCount: 2, entrypointClusterCount: 2,
    };
    await expect(read(strict)).rejects.toMatchObject({
      ...refusal, entrypointEvidenceKind: 'authored-direct', entrypointSelectionReason: 'connectivity-inconclusive',
    });
    const aggregate = { ...strict, applicationEntrypointPolicy: 'aggregate-independent-graphs' } as const;
    const both = await read(aggregate);
    expect(both.sources).toEqual(original.sources);
    expect(both.components.filter(c => c.elementName === 'desk-app').map(c => c.targetDeclarationSource?.path))
      .toEqual(['app.ts', 'off.ts']);
    const full = await read({ ...aggregate, detail: 'handles' });
    expect(full.components.map(({ handles: _, ...row }) => row)).toEqual(both.components);
    expect(full.features?.filter(row => row.kind === 'root').map(row =>
      row.componentIndex == null ? null : full.components[row.componentIndex]?.targetDeclarationSource?.path,
    )).toEqual(['app.ts', 'off.ts']);
    // Explicit aggregation obtained stronger evidence; the admission decision must remain a refusal.
    for (const detail of ['handles', 'compact'] as const) {
      await expect(read({ ...strict, detail })).rejects.toMatchObject({
        ...refusal, entrypointEvidenceKind: 'evaluated-closed', entrypointSelectionReason: 'independent-graphs',
      });
    }
    save('off.ts', dormant);
    expect(await read(strict)).toEqual(original);
  } finally { await dispose(); }
}, 60_000);
