import { mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticTypeScriptDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { semanticTypeScriptEnvironmentDisplayText } from '../src/api/typescript-environment.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { routerReviewApp } from './support/router-review-app.js';

test('a wrapper manifest is not evidence of which compiler the app runs', () => {
  const packageJsonPath = '/app/node_modules/typescript/package.json';
  const text = semanticTypeScriptEnvironmentDisplayText({
    analyzer: { version: '6.0.3', packageJsonPath },
    workspace: { version: '6.0.2', packageJsonPath },
    versionRelation: 'different-version',
  });
  expect(text).toContain('analyzer=6.0.3; workspace=6.0.2; relation=different-version');
  expect(text).toContain('workspace manifest');
  expect(text).toContain("app's build");
  expect(text).not.toContain('MCP');
});

test('diagnostic scope follows a newly installed, dirty or relinked workspace TypeScript without source edits', async () => {
  const { root, save, dispose } = routerReviewApp();
  const folder = path.join(root, 'node_modules', 'typescript');
  const file = path.join(folder, 'package.json');
  const other = path.join(root, '.alternate');
  const link = (target: string) => symlinkSync(target, folder, process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(path.dirname(folder));
  mkdirSync(other);
  const manifest = (version: string) => JSON.stringify({ name: 'typescript', version });
  save('.alternate/package.json', manifest('5.8.2'));
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const ask = () => runtime.answerAppQuery({
    kind: 'typescript-diagnostics', page: { size: 0 }, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
  });
  const info = (result: Awaited<ReturnType<typeof ask>>) => (result.value as SemanticTypeScriptDiagnosticsResult).typeScript;
  try {
    const initial = await ask();
    link(other);
    expect(receipt(initial)!.isCurrent()).toBe(false);
    const installed = await ask();
    expect(info(installed).workspace).toMatchObject({ version: '5.8.2', packageJsonPath: file });
    save('.alternate/package.json', manifest('5.9.3'));
    expect(receipt(installed)!.isCurrent()).toBe(false);
    const changed = await ask();
    expect(info(changed).workspace?.version).toBe('5.9.3');
    overlay.write(file, manifest('7.1.1-rc'));
    expect(receipt(changed)!.isCurrent()).toBe(false);
    const dirty = await ask();
    expect(info(dirty).workspace?.version).toBe('7.1.1-rc');
    const text = (dirty.value as SemanticTypeScriptDiagnosticsResult).displayText;
    expect(text).toContain('workspace=7.1.1-rc; relation=different-version');
    expect(text).toContain("app's build");
    expect(text).not.toContain('MCP');
    overlay.write(file, manifest('5.9.3'));
    expect(receipt(dirty)!.isCurrent()).toBe(false);
    expect(info(await ask())).toEqual(info(changed));

    // Same visible version and logical locator, different physical package.
    overlay.write(file, manifest(ts.version));
    save('.alternate/package.json', manifest(ts.version));
    const distinct = await ask();
    expect(info(distinct).versionRelation).toBe('same-version-different-package');
    expect((distinct.value as SemanticTypeScriptDiagnosticsResult).displayText).not.toContain('MCP');
    const analyzer = info(distinct).analyzer.packageJsonPath!;
    unlinkSync(folder);
    link(path.dirname(analyzer));
    expect(receipt(distinct)!.isCurrent()).toBe(false);
    const shared = await ask();
    expect(info(shared).versionRelation).toBe('same-package');
    expect((shared.value as SemanticTypeScriptDiagnosticsResult).displayText).not.toContain("app's build");
    // The disk package may be replaced in place while the analyzer is running.
    // Use only an overlay here: this junction points to the real compiler.
    overlay.write(file, manifest('5.8.2'));
    expect(receipt(shared)!.isCurrent()).toBe(false);
    const replaced = await ask();
    expect(info(replaced)).toMatchObject({
      analyzer: { version: ts.version }, workspace: { version: '5.8.2' }, versionRelation: 'different-version',
    });
    overlay.write(file, manifest(ts.version));
    expect(receipt(replaced)!.isCurrent()).toBe(false);
    const restored = await ask();
    expect(info(restored)).toEqual(info(shared));
    unlinkSync(folder);
    link(other);
    expect(receipt(restored)!.isCurrent()).toBe(false);
    expect(info(await ask())).toEqual(info(distinct));
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
