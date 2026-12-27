import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationAttempt } from '../src/configuration/app-analysis-computation.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { routerReviewApp } from './support/router-review-app.js';

const markup = '<p>${order.total}</p>';
const script = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
interface Order { total: number; caption: string; }
@customElement({ name: 'desk-app', template }) export class Desk { order!: Order; }
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();`;

function desk() {
  const app = routerReviewApp();
  app.save('app.html', markup);
  app.save('app.ts', script);
  const filePath = path.join(app.root, 'app.html'), offset = markup.indexOf('total') + 1;
  const cursor = {
    kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation',
    detail: 'handles', appRetention: 'retain-app', includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
    sourceFilePath: filePath, cursor: { filePath, offset, line: 0, character: offset },
  } as const;
  return { ...app, cursor };
}

test.each(['handles', 'compact'] as const)('a %s member read does not block a managed inventory on a different app shape', async detail => {
  const { root, cursor, save, dispose } = desk();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const read = () => session.run(({ runtime }) => runtime.answerAppQuery({ ...cursor, detail }));
  try {
    expect(await read()).toMatchObject({
      result: 'answered', value: { selectedMember: { name: 'total', typeDisplay: 'number', source: { path: 'app.ts' } } },
    });
    const inventory = await session.run(({ runtime }) => runtime.answerAppQuery({
      kind: 'resource-inventory', inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
      analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'app-aggregate', includeAuthoringTemplates: false,
    }));
    expect(inventory).toMatchObject({ result: 'answered', analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'app-aggregate' });
    expect(inventory.value).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ name: 'desk-app' })]) });
    save('app.ts', script.replace('total: number', 'total: string'));
    expect(await read()).toMatchObject({
      result: 'answered', value: { selectedMember: { name: 'total', typeDisplay: 'string', source: { path: 'app.ts' } } },
    });
  } finally { await session.dispose(); dispose(); }
}, 60_000);

test('a member projection stays navigable through a foreign loan and an interrupted replacement, then retires with its app', async () => {
  const { root, cursor, dispose } = desk();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const store = runtime.workspace.store, boot = store.readKernelCountSnapshot();
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const compile = () => runtime.openApp({
    analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'app-aggregate',
    includeCompilerOccurrencePrecedents: true, includeAuthoringTemplates: false, telemetry: { inquiryProfile: 'aot' },
  });
  try {
    const answer = await runtime.answerAppQuery(cursor);
    const held = authority.current()!;
    const handles = (answer.value as SemanticTemplateCursorInfoResult).selectedMember?.handles;
    if (!handles?.ownerProductHandle || !handles.detailHandle || !handles.declarationIdentityHandle) {
      throw new Error('Expected the projected member, its checker owner and a declaration.');
    }
    const { ownerProductHandle, detailHandle, declarationIdentityHandle } = handles;
    const entry = store.hotDetails.readEntry(detailHandle)!;
    const owner = store.productDetails.readEntry(ownerProductHandle)!;
    const declaration = store.read(declarationIdentityHandle);
    expect(entry.detail).toMatchObject({ name: 'total' });
    expect(owner.product).toBe(entry.owner);
    expect(declaration).not.toBeNull();
    const stillLive = () => {
      expect(authority.current() === held).toBe(true);
      expect(receipt(answer)?.isCurrent()).toBe(true);
      expect(store.hotDetails.readEntry(detailHandle) === entry).toBe(true);
      expect(store.productDetails.readEntry(ownerProductHandle) === owner).toBe(true);
      expect(store.read(declarationIdentityHandle)).toBe(declaration);
    };

    // The other answer borrowed only the hot detail. It still needs the
    // product and a declaration the new topology would otherwise withdraw.
    const loan = {};
    store.withAnswerLocalOwner(loan, () => store.hotDetails.addIfAbsent(entry.slot, ownerProductHandle, detailHandle, entry.detail));
    try { await expect(compile()).rejects.toThrow(); } finally { store.disposeAnswerLocalOwner(loan); }
    stillLive();

    const attempt = AureliaAppWorldProjectComputationAttempt.prototype;
    const commit = attempt.commit;
    const replace = store.replaceOwnedPublicationCandidate.bind(store);
    const beforeApply = (run: () => void) => vi.spyOn(attempt, 'commit').mockImplementationOnce(
      function (this: AureliaAppWorldProjectComputationAttempt) {
        const hook = vi.spyOn(store, 'replaceOwnedPublicationCandidate').mockImplementationOnce((next, writer, checks, ...rest) =>
          replace(next, writer, {
            ...checks, validateCurrent() { checks.validateCurrent(); run(); },
          }, ...rest));
        try { return commit.call(this); } finally { hook.mockRestore(); }
      });
    const stop = new Error('interrupted after checking the new compiler');
    const interrupt = beforeApply(() => { throw stop; });
    try { await expect(compile()).rejects.toBe(stop); } finally { interrupt.mockRestore(); }
    stillLive();

    let indexed = false;
    const detach = store.registerSidecarIndex({
      key: 'checker-lookup', summary: 'Last inspected type',
      readEntryCount: () => Number(indexed),
      hasProductDetail: handle => indexed && handle === ownerProductHandle,
      dispose: () => {},
    });
    const inspect = beforeApply(() => { indexed = true; });
    try { await expect(compile().then(() => 'published')).rejects.toThrow(/sidecar-indexed detail/); }
    finally { inspect.mockRestore(); detach(); }
    stillLive();

    const transfer = materializeSemanticAppTemplateCompilerHandoffs({ app: await compile() });
    expect(held.isAdmitted()).toBe(false);
    expect(store.hotDetails.readEntry(detailHandle)).toBeNull();
    expect(store.read(ownerProductHandle)).toBeNull();
    expect(transfer.resources).toMatchObject([{ state: 'exact', value: { resourceName: 'desk-app', source: { markup } } }]);
    runtime.sessionAnalysisCacheClear();
    expect(store.readKernelCountSnapshot()).toEqual(boot);
    expect(materializeSemanticAppTemplateCompilerHandoffs({ app: await compile() })).toEqual(transfer);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
