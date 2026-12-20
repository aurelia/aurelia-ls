import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { SemanticAppQueryKind, type SemanticDiIssuesResult } from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { frameworkInstallation } from '../src/framework/installation.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';

test('a default compiler and a requested DI key can inhabit separate files in one matched package', async () => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-di-entries-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  function install(name: string, parent = '') {
    const source = path.resolve(import.meta.dirname, '../../../aurelia/packages', name);
    const target = path.join(workspaceRoot, parent, 'node_modules', name === 'aurelia' ? name : '@aurelia/' + name);
    for (const file of ['package.json', 'dist/types', 'dist/esm', 'dist/cjs']) {
      cpSync(path.join(source, file), path.join(target, file), { recursive: true });
    }
  }
  for (const name of ['aurelia', 'kernel', 'runtime', 'runtime-html', 'expression-parser', 'template-compiler',
    'metadata', 'platform', 'platform-browser']) install(name);
  put('package.json', { name: 'token-entries', private: true, type: 'module' });
  const config = (development: boolean) => put('tsconfig.json', {
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [], target: 'ESNext',
      skipLibCheck: true, customConditions: development ? ['development'] : [] }, include: ['src'],
  });
  const file = 'src/main.ts';
  const program = (provider: string) => `
    import Aurelia, { customElement } from 'aurelia';
    import { ITemplateCompiler as Key } from '${provider}';
    @customElement({ name: 'demo-app', template: '<let order_id.bind="id"></let>' })
    class App { id = 'x'; }
    const app = new Aurelia();
    const compiler = app.container.get(Key);
    const unrelated = { container: { get(_: unknown) {} } };
    unrelated.container.get(Key);
    app.app(App).start();
  `;
  config(false);
  put(file, program('aurelia'));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const read = async () => {
      const session = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const issues = session.ask({ kind: SemanticAppQueryKind.DiIssues, page: { size: 20 } }).value as SemanticDiIssuesResult;
      const active = session.emission.framework;
      const installation = frameworkInstallation(active);
      expect(active.rules.find(rule => rule.id === 'let-underscores')?.state).toBe('enabled');
      return { session, installation, entries: active.packages.filter(edge => edge.name === '@aurelia/template-compiler'),
        issues: issues.rows.filter(row => row.issueKind === 'unverified-interface-provider') };
    };
    const shared = await read();
    expect(shared.issues).toEqual([]);
    const compiler = '@aurelia/template-compiler';
    const split = program(compiler + '/development');
    put(file, split);
    const conditional = await read();
    expect(shared.session.isCurrent()).toBe(false);
    expect(conditional.installation.multipleCopies).not.toContain(compiler);
    expect(conditional.entries.every(edge => edge.build?.state === 'matched')).toBe(true);
    expect(new Set(conditional.entries.map(edge => edge.runtimeFile)).size).toBe(2);
    expect(conditional.issues).toMatchObject([{ severity: 'information', frameworkErrorCode: null,
      message: expect.stringContaining('ITemplateCompiler') }]);
    const migration = assessFrameworkMigration(runtime.frameworkReport({
      projectKey: conditional.session.project.projectKey, compareTo: FREEZE_PROFILE,
    })).rows.filter(row => row.rule === 'di-interface-error' && row.source);
    expect(migration).toHaveLength(1);
    expect(migration[0]?.status).toBe('unknown');
    expect(migration[0]?.before).toContain('distinct DI keys');
    expect(split.slice(migration[0]!.source!.start, migration[0]!.source!.end)).toBe('app.container.get(Key)');
    config(true);
    expect((await read()).issues).toEqual([]);
    config(false);
    put(file, program('aurelia'));
    expect((await read()).issues).toEqual([]);
    // A private copy is not part of the template compilation selection;
    // its facade token is nonetheless a separate object at runtime.
    install('template-compiler', 'node_modules/aurelia');
    const twin = await read();
    expect(twin.installation.multipleCopies).toContain(compiler);
    expect(twin.entries.filter(edge => edge.role === 'compiler')).toHaveLength(1);
    expect(twin.issues).toHaveLength(1);
    put(file, program(compiler));
    expect((await read()).issues).toEqual([]);
    // Same condition question for the default parser, not all service keys.
    const parser = '@aurelia/expression-parser';
    put(file, program(parser + '/development').replace('ITemplateCompiler', 'IExpressionParser'));
    expect((await read()).issues).toMatchObject([{ message: expect.stringContaining('IExpressionParser') }]);
    put(file, program(parser).replace('ITemplateCompiler', 'IExpressionParser'));
    expect((await read()).issues).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(workspaceRoot, { recursive: true, force: true }); }
}, 120_000);
