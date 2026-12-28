import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { SemanticRuntimeAppQueryRequest, SemanticTemplateCursorInfoResult, SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationReceipt } from '../src/api/managed-workspace-session.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputGeneration, SemanticRuntimeProjectInputReadKind, semanticRuntimeProjectInputFileReadKey,
} from '../src/kernel/project-input.js';
import * as ownership from '../src/template/runtime-resource-ownership.js';
import { TypeSystemProjectBuilder } from '../src/type-system/project.js';
import { routerReviewApp } from './support/router-review-app.js';

const template = '<p>💸 ${invoice.missing} ${invoice.bogus} ${invoice.valid}</p>';

function fixture(inputs = new SemanticRuntimeProjectInputAuthority()) {
  const app = routerReviewApp();
  const filePath = path.join(app.root, 'app.html');
  const save = (member: 'archive' | 'missing') => {
    app.save('billing.d.ts', `interface Invoice { ${member}: number; valid: number }`);
    utimesSync(path.join(app.root, 'billing.d.ts'), 1_700_000_000, 1_700_000_000);
  };
  save('archive');
  app.save('app.html', template);
  app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'finance-app', template })
    export class App { invoice!: Invoice; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projectInputAuthority: inputs });
  const base = {
    analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    includeAuthoringTemplates: true, sourceFilePath: filePath, appRetention: 'retain-app',
  } as const;
  const diagnostics = {
    ...base, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath },
  } as const;
  const cursor = (word: string) => {
    const offset = template.indexOf(word) + 1;
    return {
      ...base, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor',
      cursor: { filePath, line: 0, character: offset, offset },
    } as const;
  };
  const receipts: ManagedSemanticWorkspaceOperationReceipt[] = [];
  const ask = async (request: SemanticRuntimeAppQueryRequest) => {
    const response = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(request));
    receipts.push(response.receipt);
    expect(response.value.result).toBe('answered');
    expect(session.isCurrentForDelivery(response.receipt)).toBe(true);
    return { value: response.value.value, receipt: response.receipt };
  };
  return {
    session, root: app.root, ask, cursor, diagnostics, save,
    async close() {
      for (const receipt of receipts) receipt.dispose();
      await session.dispose();
      app.dispose();
    },
  };
}

function findings(word: 'missing' | 'bogus') {
  const start = template.indexOf(word);
  const source = { path: 'app.html', start, end: start + word.length };
  return [
    { typeScriptDiagnosticCode: 2339, source, missingInputs: ['typescript:TS2339'] },
    { diagnosticKind: 'missing-expression-member', source, suggestion: { actionTarget: { memberName: word } } },
  ] as const;
}

test('distinct cards and file diagnostics share one scan, never the caller’s mutable diagnostic rows', async () => {
  const { ask, close, cursor, diagnostics, session, save } = fixture();
  // One resource. Count scan work, not the checker build (already independently cached).
  const scan = vi.spyOn(ownership, 'resourceLocalRuntimeCompilerIssues');
  try {
    const a = findings('missing');
    const b = findings('bogus');
    const first = await ask(cursor('missing'));
    expect(first.value).toMatchObject({ diagnostics: a });
    const rows = (first.value as SemanticTemplateCursorInfoResult).diagnostics;
    Reflect.set(rows[0]!.source!, 'start', 999);
    Reflect.set(rows[0]!.missingInputs, 0, 'poisoned');
    Reflect.set(rows[1]!.suggestion!.actionTarget!, 'memberName', 'poisoned');
    const second = await ask(cursor('bogus'));
    expect(second.value).toMatchObject({ diagnostics: b });
    const hit = (second.value as SemanticTemplateCursorInfoResult).diagnostics;
    Reflect.set(hit[0]!.source!, 'path', 'poisoned');
    const file = await ask(diagnostics);
    expect(file.value).toMatchObject({ rows: [a[1], a[0], b[1], b[0]] });
    const raw = await ask({ ...diagnostics, kind: 'template-diagnostics' });
    expect(raw.value).toMatchObject({ rows: [...a, ...b] });
    const direct = (raw.value as SemanticTemplateDiagnosticsResult).rows;
    Reflect.set(direct[1]!.suggestion!.actionTarget!, 'memberName', 'changed');
    expect((await ask(cursor('missing'))).value).toMatchObject({ diagnostics: a });
    expect(scan).toHaveBeenCalledTimes(1);

    // Same size and timestamp, no notification, no change to the requested document.
    save('missing');
    expect(session.isCurrentForDelivery(file.receipt)).toBe(false);
    expect((await ask(cursor('missing'))).value).toMatchObject({
      selectedMember: { name: 'missing', typeDisplay: 'number' }, diagnostics: [],
    });
    expect((await ask(diagnostics)).value).toMatchObject({ rows: [b[1], b[0]] });
    expect(scan).toHaveBeenCalledTimes(2);
    const templateQuery = { ...diagnostics, kind: 'template-diagnostics' } as const;
    expect((await ask({ ...templateQuery, diagnosticProjection: 'available-products' })).value)
      .toMatchObject({ rows: [] });
    expect((await ask({ ...templateQuery, detail: 'handles' })).value).toMatchObject({
      rows: [{ ...b[0], handles: { overlayOriginKey: expect.any(String) } }, b[1]],
    });
  } finally { scan.mockRestore(); await close(); }
}, 60_000);

test('a cached scan still witnesses overlay-only lookups, including a later checker read', async () => {
  let exists = false;
  let lateExists = false;
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
    readFile: () => undefined,
    fileExists: file => path.basename(file) === 'overlay-only.d.ts' ? exists
      : path.basename(file) === 'late-only.d.ts' ? lateExists : undefined,
  }));
  const { root, ask, close, cursor, diagnostics, session } = fixture(inputs);
  const negative = path.join(root, 'overlay-only.d.ts');
  const key = semanticRuntimeProjectInputFileReadKey(SemanticRuntimeProjectInputReadKind.FileExistence, negative);
  const late = path.join(root, 'late-only.d.ts');
  const lateKey = semanticRuntimeProjectInputFileReadKey(SemanticRuntimeProjectInputReadKind.FileExistence, late);
  const scopes = vi.spyOn(SemanticRuntimeProjectInputGeneration.prototype, 'createReadScope');
  const original = TypeSystemProjectBuilder.prototype.build;
  const build = vi.spyOn(TypeSystemProjectBuilder.prototype, 'build').mockImplementation(
    function (this: TypeSystemProjectBuilder, project, evaluation, options) {
      if (options?.overlaySources) expect(project.inputGeneration.host.fileExists(negative)).toBe(false);
      return original.call(this, project, evaluation, options);
    },
  );
  try {
    const cold = await ask(cursor('missing'));
    // Simulate another origin extending only the shared checker's resolution evidence.
    const scope = scopes.mock.results[scopes.mock.calls.findIndex(([key]) => key === 'overlay-checker-diagnostics')];
    if (scope?.type !== 'return') throw new Error('No shared overlay diagnostics scope.');
    expect(scope.value.host.fileExists(late)).toBe(false);
    expect(cold.receipt.observesProjectInput(lateKey)).toBe(false);
    const healthy = await ask(cursor('valid'));
    expect(healthy.value).toMatchObject({ selectedMember: { name: 'valid' }, diagnostics: [] });
    const file = await ask(diagnostics);
    expect(build.mock.calls.filter(([, , options]) => options?.overlaySources)).toHaveLength(1);
    lateExists = true;
    for (const { receipt } of [healthy, file]) {
      expect(receipt.observesProjectInput(lateKey)).toBe(true);
      expect(session.isCurrentForDelivery(receipt)).toBe(false);
    }
    lateExists = false;
    exists = true;
    for (const { receipt } of [cold, healthy, file]) {
      expect(receipt.observesProjectInput(key)).toBe(true);
      expect(session.isCurrentForDelivery(receipt)).toBe(false);
    }
  } finally { scopes.mockRestore(); build.mockRestore(); await close(); }
}, 60_000);
