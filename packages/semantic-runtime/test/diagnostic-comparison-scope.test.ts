import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

test('diagnostic totals count raw rows before paging and clustering, in the requested scope', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.html', '<p>${missing}</p>');
  save('other.ts', "export const count: number = 'two'; export const total: number = 'three';");
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const diagnostic = { kind: 'app-diagnostics' } as const;
    const project = app.appDiagnostics(diagnostic).value;
    const totals = project.diagnosticTotals;
    expect(totals.domain).toMatchObject({ typescript: 2, template: 1 });
    expect(Object.values(totals.severity).reduce((a, b) => a + b, 0)).toBe(project.rows.length);
    for (const kind of ['app-diagnostics', 'app-diagnostic-summary'] as const) {
      for (const size of [0, 1]) {
        expect(app.ask({ kind, page: { size } })).toMatchObject({
          page: { returnedRows: size },
          value: { comparisonScopeRevision: project.comparisonScopeRevision, diagnosticTotals: totals },
        });
        const answer = app.ask({ kind, sourceFile: { filePath: 'other.ts' }, page: { size } });
        expect(answer).toMatchObject({
          page: { totalRows: kind === 'app-diagnostics' ? 2 : 1, returnedRows: size },
          value: {
            diagnosticTotals: { severity: { error: 2 }, domain: { typescript: 2 } },
            displayText: expect.stringContaining('Severity (all diagnostic rows): error=2.'),
          },
        });
      }
    }
    expect(app.appDiagnostics({ ...diagnostic, sourceFile: { filePath: 'typings.d.ts' } }).value.diagnosticTotals)
      .toEqual({ severity: {}, domain: {} });
    expect(app.appDiagnostics({ ...diagnostic, diagnosticProjection: 'available-products' }).value.comparisonScopeRevision)
      .not.toBe(project.comparisonScopeRevision);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('changing policy or admitted files can remove findings without changing the template set', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'diagnostic-guard-'));
  const save = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  const main = readFileSync(path.resolve(import.meta.dirname, '../fixtures/pressure/service-root-open-spread-local/src/main.ts'), 'utf8');
  const rule = 'aurelia.analysis.dynamic-registration-spread';
  const policy = { version: 2, findings: { [rule]: 'warning' } };
  const config = { compilerOptions: {
    target: 'ESNext', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
    paths: { '@aurelia/*': [path.resolve(import.meta.dirname, '../node_modules/@aurelia/*/dist/types/index.d.ts').replaceAll('\\', '/')] },
  } };
  const projects = ['a', 'b'].map(projectKey => ({ projectKey, rootDir: path.join(root, projectKey) }));
  for (const { projectKey, rootDir } of projects) {
    mkdirSync(path.join(rootDir, 'extra'), { recursive: true });
    save(projectKey + '/main.ts', main);
    save(projectKey + '/extra/peer.ts', "export const count: number = 'two';");
    save(projectKey + '/tsconfig.json', JSON.stringify(config));
    save(projectKey + '/aurelia.project.json', JSON.stringify(policy));
  }
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root, projects });
  const check = () => session.run(async ({ runtime }) => {
    const answer = await runtime.answerAppQuery({
      projectKey: 'a', kind: 'app-diagnostics', inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
    });
    // The unclosed spread prevents registration and app discovery. Filtering
    // out its finding cannot make the inline template checked.
    expect(answer.coverage).toBe('open');
    expect(answer.diagnosticOmissions).toEqual(['unresolved-registration']);
    return answer.value as SemanticAppDiagnosticsResult;
  });
  try {
    const first = await check();
    const baseline = first.comparisonScopeRevision;
    const start = main.indexOf('...localRegistrations');
    const end = start + '...localRegistrations'.length;
    expect(first.templateScope).toMatchObject({
      appResources: 0, blockedStartup: { path: 'a/main.ts', start, end },
    });
    expect(first.rows.some(row => row.diagnosticKind === rule)).toBe(true);
    expect(first.rows.some(row => row.diagnosticKind === 'TS2322')).toBe(true);
    save('b/another.ts', 'export const unrelated = 1;');
    save('b/aurelia.project.json', JSON.stringify({ ...policy, frameworkProfile: 'master-af62886741' }));
    save('a/main.ts', '\n\n' + main);
    save('a/aurelia.project.json', JSON.stringify(policy, null, 2));
    save('a/tsconfig.json', JSON.stringify(config, null, 2));
    const shifted = await check();
    expect(shifted.comparisonScopeRevision).toBe(baseline);
    expect(shifted.templateScope).toEqual({
      ...first.templateScope, blockedStartup: { path: 'a/main.ts', start: start + 2, end: end + 2 },
    });

    const changed = async () => {
      const current = await check();
      expect(current.templateScope).toEqual(shifted.templateScope);
      expect(current.typeScript).toEqual(first.typeScript);
      expect(current.comparisonScopeRevision).not.toBe(baseline);
      return current.rows;
    };
    save('a/aurelia.project.json', JSON.stringify({ version: 2, findings: { [rule]: 'off' } }));
    expect((await changed()).some(row => row.diagnosticKind === rule)).toBe(false);
    save('a/aurelia.project.json', JSON.stringify({ ...policy, frameworkProfile: 'master-af62886741' }));
    await changed();
    save('a/aurelia.project.json', JSON.stringify({ ...policy, authoredSources: { excludedRoots: ['extra'] } }));
    expect((await changed()).some(row => row.diagnosticKind === 'TS2322')).toBe(false);
    save('a/aurelia.project.json', JSON.stringify(policy));
    save('a/tsconfig.json', JSON.stringify({ ...config, exclude: ['extra'] }));
    expect((await changed()).some(row => row.diagnosticKind === 'TS2322')).toBe(false);
    save('a/tsconfig.json', JSON.stringify({ compilerOptions: { ...config.compilerOptions, strict: false } }));
    await changed();
    save('a/tsconfig.json', JSON.stringify(config));
    save('a/extra/peer.ts', 'export const count = 2;');
    const repaired = await check();
    expect(repaired.rows.some(row => row.diagnosticKind === 'TS2322')).toBe(false);
    expect(repaired.comparisonScopeRevision).toBe(baseline);
    renameSync(path.join(root, 'a/extra/peer.ts'), path.join(root, 'a/extra/renamed.ts'));
    await changed();
  } finally { await session.dispose(); rmSync(root, { force: true, recursive: true }); }
}, 60_000);
