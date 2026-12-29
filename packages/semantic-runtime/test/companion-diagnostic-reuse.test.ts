import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

test('a paired script checks its own issues without promoting the current template to a project inventory', async () => {
  const { root, save, dispose } = routerReviewApp();
  const view = '<p>${total}</p><other-card></other-card>';
  const main = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { observable } from '@aurelia/runtime';
import template from './board.html';
import { fee } from './price';
import { Other } from './other';
@customElement({ name: 'desk-app', template, dependencies: [Other] })
export class Desk {
  amount: number = fee;
  get total() { return this.amount + 1; }
  @observable() badMethod() {}
}
new Aurelia().register(StandardConfiguration).app({ host:document.body, component:Desk }).start();`;
  save('app.ts', main);
  save('board.html', view);
  save('other.ts', `import { customElement } from '@aurelia/runtime-html';
import template from './other.html';
@customElement({ name: 'other-card', template }) export class Other {}`);
  save('other.html', '<p>Ready</p>');
  const price = (value: string) => {
    save('price.ts', 'export const fee = ' + value + ';');
    utimesSync(path.join(root, 'price.ts'), 1700000000, 1700000000);
  };
  price("'x'");
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const authority = runtime.appAnalysisComputations.authorityFor(runtime.workspace.projects[0]!.projectKey);
  const pull = (name: string) => {
    const filePath = path.join(root, name);
    return runtime.answerAppQuery({
      kind: 'app-diagnostics', appRetention: 'retain-app', inquiryProfile: 'lsp-diagnostics',
      sourceFile: { filePath }, sourceFilePath: filePath, diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true, analysisDepth: 'binding-observation', page: { size: 100 },
    });
  };
  const pair = async (typeError: boolean, decoratorError: boolean) => {
    const template = await pull('board.html');
    expect(template.result).toBe('answered');
    const before = authority.current()!;
    expect(before.emission.documentProjection).toBe(true);
    const script = await pull('app.ts');
    expect(script.result).toBe('answered');
    const rows = (script.value as SemanticAppDiagnosticsResult).rows;
    expect(rows.some(row => row.diagnosticKind === 'TS2322')).toBe(typeError);
    expect(rows.some(row => row.frameworkErrorCode === 'AUR0224'
      && row.source?.path === 'app.ts' && row.source.start === main.indexOf('@observable()'))).toBe(decoratorError);
    expect(authority.current() === before).toBe(true);
    expect(receipt(template)?.isCurrent()).toBe(true);
    return script;
  };
  try {
    const first = await pair(true, true);
    price('123');
    expect(receipt(first)?.isCurrent()).toBe(false);
    await pair(false, true);
    save('board.html', view + '<b>${missing}</b>');
    const changed = await pair(false, true);
    expect((await pull('board.html')).value).toMatchObject({
      rows: [{ diagnosticKind: 'missing-expression-member' }],
    });
    save('app.ts', main.replace('@observable() ', ''));
    expect(receipt(changed)?.isCurrent()).toBe(false);
    await pair(false, false);
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation', includeAuthoringTemplates: true, templateAnalysisBreadth: 'resource-local',
    });
    expect(app.emission.documentProjection).toBe(false);
    expect(app.emission.computedObserverSources.readComputedObservers()).toMatchObject([{ memberName: 'total' }]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
