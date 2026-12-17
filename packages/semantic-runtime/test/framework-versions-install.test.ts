import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { metadataInstall } from './framework-package-fixture.js';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { LetBindingInstruction } from '../src/template/instruction-ir.js';
import { LetBindingScopeEffect } from '../src/template/runtime-binding.js';

const compiler = '@aurelia/template-compiler';
const html = '@aurelia/runtime-html';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';

// The TS app resolves a type-only alias to RC.1. The prebuilt runtime does not use consumer
// paths. Swap its compiler in place without touching sources, the request, or the tsconfig.
test('missing → installed → malformed → unsupported → removed → restored follows the implementation importer', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'au-installed-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const runtimeDir = 'node_modules/' + html;
  const nested = runtimeDir + '/node_modules/' + compiler;
  const packageAt = (dir: string, name: string, version: string, declarations = 'export {};') => {
    put(dir + '/package.json', {
      name, version, type: 'module', types: 'index.d.ts', main: 'index.js',
      dependencies: name === html ? { [compiler]: '^' + rc1 } : {},
    });
    put(dir + '/index.d.ts', declarations);
    put(dir + '/index.js', 'throw Error("dependency was executed");');
  };
  put('package.json', {
    name: 'review', type: 'module', dependencies: { [html]: rc2, alias: 'npm:' + compiler + '@' + rc1 },
    devDependencies: { '@aurelia/dialog': 'https://user:secret@example.invalid/dialog.tgz' },
  });
  put('tsconfig.json', { compilerOptions: {
    module: 'ESNext', moduleResolution: 'Bundler', types: [], noLib: true,
    paths: { [compiler]: ['./vendor/index.d.ts'] },
  }, include: ['src'] });
  put('src/main.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import type { Compiler } from '@aurelia/template-compiler';",
    "export type { Alias } from 'alias';",
    "import '@aurelia/dialog';",
    "@customElement({ name: 'version-app', template: '<let order_id.bind=\"value\"></let>' })",
    "class App { value = 'ok'; }",
    'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
  ].join('\n'));
  packageAt(runtimeDir, html, rc2, [
    'export declare class Aurelia { register(...values: unknown[]): this; app(input: object): this; start(): void; }',
    'export declare const StandardConfiguration: unknown;',
    'export declare function customElement(options: object): (value: any, context?: any) => void;',
  ].join('\n'));
  packageAt('vendor', compiler, rc1, 'export type Compiler = string;');
  packageAt('node_modules/alias', compiler, rc1, 'export type Alias = string;');
  const open = () => createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
  const runtime = await open();
  try {
    let previous: ReturnType<typeof semanticRuntimeAnalysisReceiptFor> = null;
    const inspect = async (version: string | null, status: string) => {
      if (previous != null) expect(previous.isCurrent()).toBe(false);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const { projectKey } = app.project;
      const answer = runtime.frameworkReport({ projectKey });
      const selection = answer.value.active;
      previous = semanticRuntimeAnalysisReceiptFor(answer);
      expect(previous?.isCurrent()).toBe(true);
      const edges = selection.packages;
      expect(edges.find(e => e.role === 'compiler' && e.specifier === compiler)).toMatchObject({
        importer: path.join(root, runtimeDir, 'index.js'), requested: '^' + rc1, version, status,
      });
      expect(edges.find(e => e.specifier === 'alias')).toMatchObject({
        name: compiler, version: rc1, kind: 'type', requested: 'npm:' + compiler + '@' + rc1,
      });
      expect(edges.find(e => e.kind === 'type' && e.specifier === compiler)).toMatchObject({
        version: rc1, manifest: path.join(root, 'vendor/package.json'),
      });
      expect(JSON.stringify(answer.value)).not.toContain('secret');
      const known = status === 'resolved';
      const target = version === rc1 ? 'orderId' : 'order_id';
      const resource = app.emission.templates.resources[0]!;
      expect(resource.compilation.compiledTemplate.instructions.find(i => i instanceof LetBindingInstruction)?.target)
        .toBe(target);
      expect(resource.runtimeAnalysis.runtimeRendering.scopeEffects.find(e => e instanceof LetBindingScopeEffect)?.target)
        .toBe(target);
      expect(selection.observations.find(row => row.rule === 'let-underscores')).toMatchObject({
        state: known ? 'known' : 'unknown', value: known ? target : 'unknown',
      });
      const cold = await open();
      try {
        expect(cold.frameworkReport({ projectKey }).value.active).toEqual(selection);
      } finally { cold.retireWorkspaceIncarnation(); }
      return selection;
    };
    const absent = await inspect(null, 'missing');
    packageAt(nested, compiler, rc1);
    const legacy = await inspect(rc1, 'resolved');
    // Unlike the metadata-only simulation, an actual unknown JavaScript
    // implementation at a custom path must not inherit the release claim.
    const real = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    try {
      const projectKey = real.workspace.projects[0]!.projectKey;
      const snapshot = () => real.frameworkReport({ projectKey, compareTo: rc2 });
      const first = snapshot();
      const prior = semanticRuntimeAnalysisReceiptFor(first)!;
      expect(prior.isCurrent()).toBe(true);
      const compilerRow = first.value.active.packages.find(row => row.kind === 'dependency' && row.name === compiler);
      expect(compilerRow?.build).toMatchObject({ state: 'unrecognized', matches: [] });
      expect(first.value.active.rules.find(row => row.id === 'let-underscores')?.state).toBe('unknown');
      expect(first.value.changes.some(row => row.rule === 'let-underscores')).toBe(false);
      put(nested + '/index.js', 'throw Error("different implementation");');
      expect(prior.isCurrent()).toBe(false);
      expect(snapshot().value.active.rules.find(row => row.id === 'let-underscores')?.state).toBe('unknown');
    } finally { real.retireWorkspaceIncarnation(); }
    packageAt(nested, compiler, '2.0.0-rc.01');
    await inspect(null, 'unknown');
    packageAt(nested, compiler, '0.0.0-private.1');
    await inspect('0.0.0-private.1', 'unsupported');
    rmSync(path.join(root, nested), { recursive: true, force: true });
    expect(await inspect(null, 'missing')).toEqual(absent);
    packageAt(nested, compiler, rc1);
    expect(await inspect(rc1, 'resolved')).toEqual(legacy);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
