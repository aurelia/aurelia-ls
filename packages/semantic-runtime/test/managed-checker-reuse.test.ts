import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationReceipt } from '../src/api/managed-workspace-session.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputGeneration,
} from '../src/kernel/project-input.js';
import { TypeSystemProjectBuilder } from '../src/type-system/project.js';
import { routerReviewApp } from './support/router-review-app.js';

test('a reused checker keeps fresh cursor proofs after HTML-only repair and Undo', async () => {
  const app = routerReviewApp();
  const filePath = path.join(app.root, 'app.html');
  const save = (name: string, value: string) => {
    app.save(name, value);
    utimesSync(path.join(app.root, name), 1_700_000_000, 1_700_000_000);
  };
  const broken = '<p>💸 ${selectCurrency("USD")} ${total}</p>';
  const repaired = broken.replace('USD', 'EUR');
  save('app.html', broken);
  save('currency.d.ts', 'type Currency = "EUR";');
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'finance-app', template })
    export class App { selectCurrency(key: Currency) { return key; } total = 27; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  const inputs = new SemanticRuntimeProjectInputAuthority();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projectInputAuthority: inputs });
  const base = {
    analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
    includeAuthoringTemplates: true, sourceFilePath: filePath, appRetention: 'retain-app',
  } as const;
  const diagnostic = {
    ...base, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath },
  } as const;
  const cursor = (word: string) => {
    const offset = broken.indexOf(word) + 1;
    return {
      ...base, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor',
      cursor: { filePath, line: 0, character: offset, offset },
    } as const;
  };
  const history = [
    ['cold', broken, false],
    ['repair', repaired, true],
    ['undo', broken, true],
    ['silent repair', repaired, false],
    ['silent undo', broken, false],
  ] as const;
  const build = vi.spyOn(TypeSystemProjectBuilder.prototype, 'build');
  const probe = vi.spyOn(SemanticRuntimeProjectInputGeneration.prototype, 'tryReadExisting');
  let previous: ManagedSemanticWorkspaceOperationReceipt | undefined;
  try {
    for (const [stage, markup, notify] of history) {
      save('app.html', markup);
      if (notify) {
        inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, filePath)]);
      }
      const result = await session.run(({ runtime }) => runtime.answerAppQuery(diagnostic));
      const start = broken.indexOf('"USD"');
      expect(result).toMatchObject({ result: 'answered', value: {
        rows: markup === broken ? [{
          typeScriptDiagnosticCode: 2345,
          source: { path: 'app.html', start, end: start + 5 },
        }] : [],
      } });
      if (previous) {
        expect(session.isCurrentForDelivery(previous)).toBe(false);
        previous.dispose();
      }
      // A new HTML overlay, but not a new base Program. A read from the
      // earlier checker must not displace a newly witnessed input.
      expect(build.mock.calls.filter(([, , options]) => !options?.overlaySources)).toHaveLength(1);
      const built = build.mock.calls.length;
      probe.mockClear();
      const call = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(cursor('selectCurrency')));
      previous = call.receipt;
      expect(call.value).toMatchObject({ result: 'answered', value: {
        selectedCall: { status: markup === broken ? 'open' : 'exact' },
      } });
      expect(session.isCurrentForDelivery(previous)).toBe(true);
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(cursor('total')))).toMatchObject({
        result: 'answered', value: { selectedMember: { name: 'total', typeDisplay: 'number' } },
      });
      expect(build).toHaveBeenCalledTimes(built);
      const hits = probe.mock.results.map(row => row.type === 'return' && row.value != null);
      expect(hits, stage).toEqual([true, true]);
    }
    // A real declaration change still revokes that reused checker's answer.
    save('currency.d.ts', 'type Currency = "USD";');
    expect(await session.run(({ runtime }) => runtime.answerAppQuery(cursor('selectCurrency')))).toMatchObject({
      result: 'answered', value: { selectedCall: { status: 'exact' } },
    });
    expect(session.isCurrentForDelivery(previous!)).toBe(false);
  } finally {
    previous?.dispose();
    probe.mockRestore();
    build.mockRestore();
    await session.dispose();
    app.dispose();
  }
}, 60_000);
