import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/index.js';

const model = [
  "import { customElement } from 'aurelia';",
  '@customElement({ name: "my-app", template: "<b>${marker}</b>" })',
  'export class MyApp {}',
].join('\n');

test.each([
  ['Browser', 'declare const plugins: readonly unknown[];', true],
  ['new Browser()', 'declare const plugins: readonly unknown[];', true],
  ['Browser', 'const plugins: readonly unknown[] = [];', false],
  ['Other', 'declare const plugins: readonly unknown[];', false],
] as const)('checking %s.register with %s reports only real startup gaps', async (receiver, setup, blocked) => {
  const root = mkdtempSync(path.join(tmpdir(), 'startup-spread-'));
  const entry = [
    "import Browser from 'aurelia';",
    "import { MyApp } from './app';",
    'const Other = { register(...plugins: readonly unknown[]) { return Browser; } };',
    setup,
    receiver === 'Other' ? 'Browser.app(MyApp).start();' : '',
    `${receiver}.register(...[], ...plugins).app(MyApp).start();`,
  ].join('\n');
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
      paths: { aurelia: [path.resolve(import.meta.dirname, '../node_modules/aurelia')] },
    },
  }));
  writeFileSync(path.join(root, 'aurelia.project.json'),
    JSON.stringify({ version: 1, findings: { 'aurelia.analysis.dynamic-registration-spread': 'off' } }));
  writeFileSync(path.join(root, 'main.ts'), entry);
  writeFileSync(path.join(root, 'app.ts'), model);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const check = app.appDiagnostics({ kind: 'app-diagnostics' });
    const zero = app.appDiagnosticSummary({ kind: 'app-diagnostic-summary', page: { size: 0 } });
    expect(zero.value.templateScope).toEqual(check.value.templateScope);
    expect(zero.coverage).toBe(check.coverage);
    expect(zero.value.rows).toEqual([]);
    if (blocked) {
      const start = entry.lastIndexOf('...plugins');
      expect(check).toMatchObject({
        coverage: 'open',
        diagnosticOmissions: ['unresolved-registration'],
        value: { templateScope: { appResources: 0, blockedStartup: { path: 'main.ts', start, end: start + 10 } } },
      });
      expect(zero.value.displayText).toContain('main.ts');
      expect(zero.value.displayText).toContain('spread');
      expect(app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath: 'main.ts' } }).coverage).toBe('open');
    } else {
      expect(check.value.templateScope.blockedStartup).toBeUndefined();
      expect(check.coverage).toBe('complete');
      if (receiver !== 'Other') {
        expect(check.value.templateScope.appResources).toBe(1);
        expect(check.value.rows.some(row => row.diagnosticKind === 'missing-expression-member')).toBe(true);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(root, { recursive: true, force: true }); }
});
