import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import {
  SemanticAppQueryKind,
  type SemanticTemplateCompletionResult,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateDiagnosticsResult,
} from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultInspector } from '../src/expression/parse-result-inspection.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { runtimeAcceptedBindingExpressionAstForResult } from '../src/template/expression-parse-projection.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test.each([false, true])('nested bare constructor parser support (%s) keeps the precise constructor input', enabled => {
  const parser = new ExpressionParser([{
    id: 'constructor-terminator', state: enabled ? 'enabled' : 'disabled', explanation: 'selected parser',
  }]);
  for (const [source, expected] of [
    ['entries.push(new Entry)', 'new Entry'],
    ['entries.push(new types.Entry)', 'new types.Entry'],
    ['entries.push(new types[key])', 'new types[key]'],
    ['describe([new Map, label])', 'new Map'],
    ['(new Entry)', 'new Entry'],
    ['[new Entry]', 'new Entry'],
    ['${entries.push(new Entry)}', 'new Entry'],
  ] as const) {
    const result = parser.parse(source, source.startsWith('$') ? 'Interpolation' : 'IsFunction');
    expect(ExpressionParseResultInspector.isCompleted(result), source).toBe(enabled);
    const ast = runtimeAcceptedBindingExpressionAstForResult(result);
    expect(ast == null, source).toBe(!enabled);
    const constructors = ExpressionParseResultInspector.nestedBareConstructors(result);
    expect(constructors.map(node => source.slice(node.span.start, node.span.end)), source).toEqual([expected]);
    if (!enabled) {
      expect('activeHole' in result ? result.activeHole : result, source).toMatchObject({ frameworkErrorCode: 'AUR0167' });
    }
  }
  for (const source of ['new Entry', 'new Entry()', 'entries.push(new Entry())', 'entries.push(new Entry, )',
    'entries.push(new Entry(x))', 'new Entry().run()', 'entries.push("new Entry")']) {
    const result = parser.parse(source);
    expect(ExpressionParseResultInspector.isCompleted(result), source).toBe(true);
    expect(ExpressionParseResultInspector.nestedBareConstructors(result)).toHaveLength(0);
  }
});

test.each(['installed', 'master-af62886741'] as const)('constructor syntax reaches %s diagnostics and source review', async profile => {
  const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
  const file = path.join(root, 'src/my-app.html');
  const overlay = new MutableProjectSourceOverlay();
  const markup = [
    '<button click.trigger="entries.push(new Entry)">Add</button>',
    '<button click.trigger="entries.push(new Entry())">Control</button>',
    '<p>${describe([new Map, label])}</p>',
  ].join('\n');
  overlay.write(path.join(root, 'src/my-app.ts'), [
    'class Entry {}',
    'export class MyApp {',
    '  Entry = Entry; entries: Entry[] = []; label = "value";',
    '  describe(values: unknown[]) { return values.length; }',
    '}',
  ].join('\n'));
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: profile }));
  overlay.write(file, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rejected = profile === 'installed';
    const comparison = runtime.frameworkReport({
      projectKey: app.emission.project.projectKey,
      compareTo: rejected ? 'master-af62886741' : 'installed',
    }).value!;
    const changes = comparison.changes.filter(row => row.rule === 'constructor-terminator');
    expect(changes.map(row => [row.kind, markup.slice(row.start, row.end)])).toEqual([
      ['changed', 'new Entry'], ['changed', 'new Map'],
    ]);
    expect(changes.every(row => (rejected ? row.before : row.after)?.includes('AUR0167'))).toBe(true);
    // Neither opening the other parser nor inspecting its errors can replace ordinary Problems.
    const answer = app.ask({ kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: file } });
    const diagnostics = (answer.value as SemanticTemplateDiagnosticsResult).rows;
    expect(diagnostics.filter(row => row.frameworkErrorCode === 'AUR0167').map(row => markup.slice(row.source?.start, row.source?.end)))
      .toEqual(rejected ? ['new Entry', 'new Map'] : []);
    const rows = app.emission.framework.observations.filter(row => row.rule === 'constructor-terminator');
    expect(rows.map(row => markup.slice(row.start, row.end))).toEqual(['new Entry', 'new Map']);
    expect(rows.map(row => row.value)).toEqual(rejected ? ['AUR0167', 'AUR0167'] : ['accepted', 'accepted']);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 30_000);

test('a profile-only edit and reversal replace the retained parser for cursor-focused interpolation', async () => {
  const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
  const filePath = path.join(root, 'src/my-app.html');
  const markup = '<p>🍏 ${describe([new Map, label])}</p>';
  const offset = markup.indexOf('Map') + 1;
  const cursor = { filePath, offset, line: 0, character: offset };
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'),
    'export class MyApp { label = "value"; describe(values: unknown[]) { return values.length; } }');
  overlay.write(filePath, markup);
  const config = path.join(root, 'aurelia.project.json');
  overlay.write(config, '{"version": 2}');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    for (const frameworkProfile of ['installed', 'master-af62886741', 'installed']) {
      overlay.write(config, JSON.stringify({ version: 2, frameworkProfile }));
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const info = app.ask({ kind: SemanticAppQueryKind.TemplateCursorInfo, cursor }).value as SemanticTemplateCursorInfoResult;
      const list = app.ask({ kind: SemanticAppQueryKind.TemplateCompletions, cursor }).value as SemanticTemplateCompletionResult;
      const rejected = frameworkProfile === 'installed';
      expect(info.diagnostics.map(row => row.frameworkErrorCode)).toEqual(rejected ? ['AUR0167'] : []);
      expect(info.expressionFrontier?.expectedContinuationClasses ?? []).toEqual(rejected ? ['open-paren'] : []);
      expect(list.expressionFrontier).toEqual(info.expressionFrontier);
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 45_000);
