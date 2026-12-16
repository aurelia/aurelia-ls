import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import type { SemanticAppDiagnosticsResult, SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('key.bind calls the nearest owner with the row in scope, while contextual.bind runs before row creation', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const script = path.join(workspaceRoot, 'src/app.ts');
  const filePath = path.join(workspaceRoot, 'src/app.html');
  const overlay = new MutableProjectSourceOverlay();
  const model = readFileSync(script, 'utf8').replace("message = 'Hello semantic runtime';", `
    routes: { id: string | null; path: string[] }[] = [];
    pathFor(route: { path: string[] }) { return route.path[0] ?? ''; }
    showTotals() { return true; }
    groups: { choose: (n: number) => string; indices: number[] }[] = [];
    choose(n: string) { return n; }
  `);
  const lines = [
    '<div repeat.for="route of routes; key.bind: route.id ?? pathFor(route); contextual.bind: showTotals()"></div>',
    '<div repeat.for="route of routes; key.bind: $parent.pathFor(route)"></div>',
    '<div repeat.for="{ path } of routes; key.bind: pathFor({ path })"></div>',
    '<div repeat.for="route of routes; key.bind: pathFor(route.id)"></div>',
    '<div repeat.for="route of routes; key.bind: pathFor(route).typo"></div>',
    '<div repeat.for="route of routes; key.bind: typoFor(route)"></div>',
    '<div repeat.for="route of routes; contextual.bind: route.id"></div>',
    '<div repeat.for="group of groups"><i repeat.for="n of group.indices; key.bind: pathFor(n)"></i></div>',
    '<div repeat.for="{ choose, indices } of groups"><i repeat.for="n of indices; key.bind: choose(n)"></i></div>',
    '<div repeat.for="{ choose, indices } of groups"><i repeat.for="n of indices; key.bind: choose(\'bad\')"></i></div>',
  ];
  const html = lines.join('\n');
  overlay.write(script, model);
  overlay.write(filePath, html);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const request = { appRetention: 'retain-app', analysisDepth: 'binding-observation' } as const;
    const diagnostics = await runtime.answerAppQuery({ ...request, kind: 'app-diagnostics', page: { size: 50 } });
    const { rows } = diagnostics.value as SemanticAppDiagnosticsResult;
    const messages = rows.map(row => {
      const { start, end } = row.source!;
      const line = html.slice(0, start).split('\n').length;
      return [line, row.typeScriptDiagnosticCode ?? row.diagnosticKind, html.slice(start, end)] as const;
    });
    const checker = messages.filter(([, code]) => typeof code === 'number').sort(([a], [b]) => a - b);
    expect(checker).toEqual([
      [4, 2345, 'route'],
      [5, 2339, 'typo'],
      [6, 2339, 'typoFor'],
      [8, 2345, 'n'],
      [10, 2345, "'bad'"],
    ]);
    expect(messages).toContainEqual([7, 'missing-expression-member', 'route']);
    expect(messages.filter(([line]) => [1, 2, 3, 9].includes(line))).toEqual([]);

    const offset = html.indexOf('pathFor');
    const cursor = await runtime.answerAppQuery({
      ...request, kind: 'template-cursor-info', cursor: { filePath, line: 0, character: offset },
    });
    const info = cursor.value as SemanticTemplateCursorInfoResult;
    expect(info.selectedMember).toMatchObject({
      name: 'pathFor', source: { path: 'src/app.ts', start: model.indexOf('pathFor') },
    });
    expect(info.diagnostics).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
