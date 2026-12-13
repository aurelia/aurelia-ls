import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticTypeScriptDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { declarations, renamed, routerReviewApp } from './support/router-review-app.js';

test('a reused Program rechecks replacement libraries across saved edits, installs and removals', async () => {
  const { root, save, dispose } = routerReviewApp();
  const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  // Enabled by default on TS 5.9, opt-in on TS 6. Keep the fixture independent of
  // the ambient machine's node_modules directories when probing negative resolutions.
  Object.assign(config.compilerOptions, { lib: ['es2022', 'dom'], libReplacement: true });
  save('tsconfig.json', JSON.stringify(config));
  const namespace = path.join(root, 'node_modules', '@typescript');
  mkdirSync(namespace, { recursive: true });
  const lib = path.join(namespace, 'lib-dom');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const request = {
    inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
    analysisDepth: 'binding-observation', templateAnalysisBreadth: 'app-aggregate', includeAuthoringTemplates: true,
  } as const;
  const site = async () => {
    const cursor = { filePath: 'app.html', line: 0, character: 10 };
    const query = { ...request, kind: 'template-cursor-info', cursor } as const;
    await runtime.answerAppQuery(query);
    // The first read after a replacement can still see the previous generation's
    // preflight probes. The next retained query must carry its own complete proof.
    return runtime.answerAppQuery({ ...query, routerComparison: 'redesign-2595' });
  };
  const probeErrors = async () => {
    const answer = await runtime.answerAppQuery({ ...request, kind: 'typescript-diagnostics', page: { size: 200 } });
    expect(answer.result).toBe('answered');
    return (answer.value as SemanticTypeScriptDiagnosticsResult).rows
      .filter(row => row.message.includes('__aureliaProbe')).map(row => row.code);
  };
  const script = (text: string) => save('app.ts', text + "\nexport type Probe = Window['__aureliaProbe'];\n");
  try {
    script(declarations);
    const first = await site();
    expect(first.value).toMatchObject({ routerComparison: { status: 'changed' } });
    expect(await probeErrors()).toEqual([2339]);
    script(renamed);
    expect(receipt(first)!.isCurrent()).toBe(false);
    const edit = await site();
    expect(edit.value).toMatchObject({ routerComparison: { status: 'unchanged' } });
    expect(edit.analysisBasis).not.toEqual(first.analysisBasis);
    script(declarations);
    const restored = await site();
    expect(restored.analysisBasis).toEqual(first.analysisBasis);
    expect(restored.value).toEqual(first.value);
    expect(await probeErrors()).toEqual([2339]);

    // No source/config edit, cache clear, or filesystem event notification.
    mkdirSync(lib);
    const manifest = (types: string) => save('node_modules/@typescript/lib-dom/package.json',
      JSON.stringify({ name: '@typescript/lib-dom', version: '1.0.0', types }));
    manifest('index.d.ts');
    save('node_modules/@typescript/lib-dom/index.d.ts', 'interface Window { __aureliaProbe: true }');
    save('node_modules/@typescript/lib-dom/other.d.ts', 'interface Window {}');
    expect(receipt(restored)!.isCurrent()).toBe(false);
    const installed = await site();
    expect(await probeErrors()).toEqual([]);
    // The old positive declaration is still there; only the redirect changes.
    manifest('other.d.ts');
    expect(receipt(installed)!.isCurrent()).toBe(false);
    await site();
    expect(await probeErrors()).toEqual([2339]);
    manifest('index.d.ts');
    const retargeted = await site();
    expect(await probeErrors()).toEqual([]);
    for (const file of ['package.json', 'index.d.ts', 'other.d.ts']) unlinkSync(path.join(lib, file));
    expect(receipt(retargeted)!.isCurrent()).toBe(false);
    await site();
    expect(await probeErrors()).toEqual([2339]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
