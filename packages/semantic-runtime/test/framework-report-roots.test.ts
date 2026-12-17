import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import type { SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import { AureliaAppWorldProjectComputationService } from '../src/configuration/app-analysis-computation.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { LetBindingInstruction } from '../src/template/instruction-ir.js';
import { LetBindingScopeEffect } from '../src/template/runtime-binding.js';
import { MetadataFrameworkHost } from './framework-package-fixture.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const compiler = '@aurelia/template-compiler';
const html = '@aurelia/runtime-html';
const one = '2.0.0-rc.1';
const two = '2.0.0-rc.2';
const markup = '<!-- 🌿 -->\r\n<let order_id.bind="value" plain-name.bind="value"></let>'
  + '<p>${order_id} / ${orderId} / ${plainName}</p>';

// These packages supply only resolution metadata. If the analyzer executes a dependency the test must fail.
function manifest(name: string, version: string) {
  return JSON.stringify({
    name, version, type: 'module', exports: { '.': { types: './index.d.ts', default: './index.js' } },
    dependencies: name === html ? { [compiler]: '>=2.0.0-rc.0' } : {},
  });
}

async function fixture(workspace: string, name: string, version: string) {
  const root = path.join(workspace, name);
  const nested = `node_modules/${html}/node_modules/${compiler}`;
  const write = async (file: string, value: string) => {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, value);
  };
  await write('src/app.html', markup);
  await write('src/app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "@customElement({ name: 'same-app', template }) export class App { value = 'label'; }",
    'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();',
  ].join('\n'));
  await write('src/html.d.ts', "declare module '*.html' { const value: string; export default value; }");
  await write('package.json', JSON.stringify({ name, type: 'module', dependencies: { [html]: two } }));
  await write('tsconfig.json', JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true,
  }, include: ['src'] }));
  await write(`node_modules/${html}/package.json`, manifest(html, two));
  await write(`node_modules/${html}/index.d.ts`, [
    'export declare class Aurelia { register(...values: unknown[]): this; app(input: unknown): this; start(): void; }',
    'export declare const StandardConfiguration: unknown;',
    'export declare function customElement(options: unknown): (value: any, context?: any) => void;',
  ].join('\n'));
  await write(`node_modules/${html}/index.js`, "throw Error('must not run');");
  // The app sees a different compiler from its runtime-html importer.
  for (const [dir, selected] of [[nested, version], [`node_modules/${compiler}`, two]] as const) {
    await write(`${dir}/package.json`, manifest(compiler, selected));
    await write(`${dir}/index.d.ts`, 'export {};');
    await write(`${dir}/index.js`, "throw Error('must not run');");
  }
  return { root, manifest: path.join(root, nested, 'package.json') };
}

function expectLowering(app: SemanticApp, target: 'orderId' | 'order_id') {
  const resources = app.emission.templates.resources;
  const file = path.join(app.project.rootDir, 'src/app.html');
  const instructions = resources.flatMap(r => r.compilation.compiledTemplate.instructions)
    .filter(i => i instanceof LetBindingInstruction);
  const effects = resources.flatMap(r => r.runtimeAnalysis.runtimeRendering.scopeEffects)
    .filter(e => e instanceof LetBindingScopeEffect);
  expect(instructions.map(i => i.target)).toEqual([target, 'plainName']);
  expect(effects.map(e => e.target)).toEqual([target, 'plainName']);
  const other = target === 'orderId' ? 'order_id' : 'orderId';
  const diagnostics = (app.ask({
    kind: 'template-diagnostics', sourceFile: { filePath: file }, page: { size: 100 },
  }).value as SemanticTemplateDiagnosticsResult).rows;
  expect(diagnostics.filter(row => row.diagnosticKind === 'missing-expression-member')
    .map(row => row.selectedMemberName)).toEqual([other]);
  const reads = app.runtimeExpressionAccessUses({ size: 100 }).value.rows;
  for (const name of [target, other, 'plainName']) {
    const start = markup.lastIndexOf(name);
    expect(reads.find(row => row.nameSource?.start === start)?.targetResolution)
      .toBe(name === other ? 'missing' : 'exact');
  }
}

test('a nested compiler edit and undo change real lowering without disturbing the other root or mutating HTML', async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'sr-framework-roots-'));
  try {
    const alpha = await fixture(workspaceRoot, 'alpha', one);
    const beta = await fixture(workspaceRoot, 'beta', two);
    const overlay = new MutableProjectSourceOverlay();
    const runtime = await createSemanticRuntime({
      workspaceRoot, projects: [{ rootDir: 'alpha' }, { rootDir: 'beta' }],
      projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new MetadataFrameworkHost(overlay)),
    });
    const open = (projectKey: string) => runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const inspect = (projectKey: string) => runtime.frameworkReport({ projectKey, compareTo: two, inquiryProfile: 'mcp-orientation' });
    try {
      const a = await open('alpha');
      const b = await open('beta');
      expectLowering(a, 'orderId');
      expectLowering(b, 'order_id');
      const live = semanticRuntimeAnalysisReceiptFor(a.summary())!;
      const initial = inspect('alpha');
      const sibling = inspect('beta');
      expect(initial.value.active.packages).toContainEqual(expect.objectContaining({
        name: compiler, version: one, manifest: alpha.manifest,
      }));
      expect(sibling.value.active.packages).toContainEqual(expect.objectContaining({
        name: compiler, version: two, manifest: beta.manifest,
      }));
      expect(initial.value.changes.filter(change => change.rule === 'let-underscores')).toMatchObject([{
        filePath: path.join(alpha.root, 'src/app.html'), start: markup.indexOf('order_id'),
        end: markup.indexOf('order_id') + 'order_id'.length,
      }]);
      expect(sibling.value.changes.some(change => change.rule === 'let-underscores')).toBe(false);
      expect(await open('alpha')).toBe(a);
      expectLowering(a, 'orderId');

      // No project event: pull validation of the physical transitive manifest is necessary here.
      overlay.write(alpha.manifest, manifest(compiler, two));
      expect(live.isCurrent()).toBe(false);
      expect(semanticRuntimeAnalysisReceiptFor(initial)?.isCurrent()).toBe(false);
      expect(semanticRuntimeAnalysisReceiptFor(sibling)?.isCurrent()).toBe(true);
      const changed = await open('alpha');
      expectLowering(changed, 'order_id');
      const updated = inspect('alpha');
      expect(updated.value.changes.some(change => change.rule === 'let-underscores')).toBe(false);
      expect(updated.analysisBasis).not.toEqual(initial.analysisBasis);
      expect(await open('beta')).toBe(b);

      overlay.write(alpha.manifest, manifest(compiler, one));
      expect(semanticRuntimeAnalysisReceiptFor(updated)?.isCurrent()).toBe(false);
      const restored = await open('alpha');
      expectLowering(restored, 'orderId');
      expect(inspect('alpha').value).toEqual(initial.value);
      expect(await open('beta')).toBe(b);
      expectLowering(b, 'order_id');
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { await rm(workspaceRoot, { recursive: true, force: true }); }
}, 60_000);

test('a cached active-only managed report still proves the warm checker’s unsuccessful nested package search', async () => {
  const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'sr-framework-proof-'));
  try {
    const alpha = await fixture(workspaceRoot, 'alpha', one);
    const nested = path.dirname(alpha.manifest);
    let installed = false;
    const host = new MetadataFrameworkHost({
      fileExists: file => !installed && path.dirname(path.resolve(file)) === nested ? false : undefined,
      readFile: () => undefined,
    });
    const session = new ManagedSemanticWorkspaceSession({
      workspaceRoot, projects: [{ rootDir: alpha.root }], projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
    });
    const options = {
      projectKey: 'alpha', appRetention: 'retain-app', templateAnalysisBreadth: 'app-aggregate',
      applicationEntrypointPolicy: 'aggregate-independent-graphs', includeAuthoringTemplates: true,
    } as const;
    const spy = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
    try {
      for (const kind of ['app-topology', 'runtime-expression-access-uses'] as const) {
        await session.run(({ runtime }) => runtime.answerAppQuery({ ...options, kind }));
      }
      expect(spy.mock.calls.map(([, request]) => request?.analysisDepth)).toEqual(['runtime-topology', 'binding-observation']);
      spy.mockClear();
      const request = { projectKey: 'alpha', inquiryProfile: 'mcp-orientation' } as const;
      const prior = await session.runWithReceipt(({ runtime }) => runtime.frameworkReport(request).value);
      try {
        // A fresh sibling opening the same modules could accidentally repair this receipt.
        expect(spy).not.toHaveBeenCalled();
        expect(prior.value.active.observations.find(row => row.rule === 'let-underscores')?.value).toBe('order_id');
        installed = true; // no watch notification
        expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(prior.receipt))).toBe(false);
        const fresh = await session.run(({ runtime }) => runtime.frameworkReport(request).value);
        expect(fresh.active.observations.find(row => row.rule === 'let-underscores')?.value).toBe('orderId');
      } finally { prior.receipt.dispose(); }
    } finally {
      spy.mockRestore();
      await session.dispose();
    }
  } finally { await rm(workspaceRoot, { recursive: true, force: true }); }
}, 60_000);
