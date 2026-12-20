import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { assertQueryAnswer, expectOldTextMatchesSource } from '../scripts/semantic-conformance-assertions.mjs';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';

const fixtureRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
const view = 'src/product-card.html';
const script = 'src/product-card.ts';
const app = 'src/app.html';
const sourceTextFor = (file: string) => readFileSync(file, 'utf8');
const read = (file: string) => sourceTextFor(path.join(fixtureRoot, file));
const context = { fixtureRoot, relativeSourceFile: view, sourceTextFor };

test('only an actual empty source range justifies an empty insertion preimage', () => {
  const end = read(view).length;
  function check(start: number, stop: number) {
    const failures: string[] = [];
    expectOldTextMatchesSource({ oldText: '', source: { path: view, start, end: stop } }, context, failures);
    return failures;
  }
  expect(check(end, end)).toEqual([]);
  for (const [a, b] of [[-1, -1], [1, 0], [1.5, 1.5], [end + 1, end + 1], [0, 1]] as const) {
    expect(check(a, b)).toHaveLength(1);
  }
});

test('the property-rename matrix rejects an open edit family and preserves both neighboring bindings on apply', async () => {
  const matrix = JSON.parse(sourceTextFor(path.resolve(import.meta.dirname, '../semantic-conformance/matrix.json')));
  const set = matrix.assertionSets.find(({ id }: { id: string }) => id === 'aliased-bindable-reference-and-rename');
  const cases = set.cases.filter(({ id }: { id: string }) => id.startsWith('property-rename-'));
  expect(cases.map(({ id }: { id: string }) => id).sort()).toEqual([
    'property-rename-declaration-edit', 'property-rename-does-not-edit-explicit-alias', 'property-rename-template-edit',
  ]);
  const runtime = await createSemanticRuntime({ workspaceRoot: fixtureRoot });
  try {
    const filePath = path.join(fixtureRoot, view);
    const offset = read(view).indexOf('labelText') + 1;
    const before = read(view).slice(0, offset).split(/\r?\n/u);
    const answer = await runtime.answerAppQuery({
      kind: 'template-rename', newName: 'headlineText', sourceFilePath: filePath,
      cursor: { filePath, line: before.length - 1, character: before.at(-1)!.length, offset },
      analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true, appRetention: 'retain-app',
    });
    const plan = answer.value as SemanticTemplateRenameResult;
    const { edits } = plan;
    function failures(changes: object = {}, envelope: object = {}) {
      const actual = { ...answer, ...envelope, value: { ...plan, ...changes } };
      const errors: string[] = [];
      for (const row of cases) {
        for (const expectation of row.expectations) assertQueryAnswer(actual, expectation, context, row.id, errors, []);
      }
      return errors.join('\n');
    }
    expect(failures()).toBe('');
    expect(failures({ edits: [...edits].reverse() })).toBe('');
    const usage = edits.find(e => e.editKind === 'template-usage')!;
    const start = read(app).indexOf('accent-tone');
    const neighbor = {
      ...usage, source: { ...usage.source, path: app, start, end: start + 'accent-tone'.length },
      oldText: 'accent-tone', newText: 'headlineText',
    };
    expect(failures({ edits: [...edits, neighbor] })).toContain('edits.length');
    expect(failures({ edits: [...edits, usage] })).toContain('edits.length');
    expect(failures({ edits: [usage, neighbor] })).toContain('match count');
    for (const edit of edits) {
      const rest = edits.filter(other => other !== edit);
      expect(failures({ edits: [...rest, { ...edit, oldText: null }] })).toContain('oldText');
      expect(failures({ edits: [...rest, { ...edit, oldText: 'title' }] })).toContain('oldText');
      expect(failures({ edits: [...rest, { ...edit, source: { ...edit.source, sourceFileRole: 'other' } }] })).toContain('match count');
    }
    expect(failures({ targetSource: plan.activeSource })).toContain('product-card.ts');
    expect(failures({ preservedAliases: null })).toContain('preservedAliases.total');
    expect(failures({}, { selection: 'ambiguous' })).toContain('selection');
    expect(failures({}, { coverage: 'open' })).toContain('coverage');

    // Apply the original proposal, not a reconstruction from the expected markers.
    const files = new Map([view, script, app].map(file => [file, read(file)]));
    for (const edit of edits) {
      const { path: file, start, end } = edit.source!;
      const text = files.get(file!)!;
      expect(text.slice(start!, end!)).toBe(edit.oldText);
      files.set(file!, text.slice(0, start!) + edit.newText + text.slice(end!));
    }
    expect(files.get(app)).toBe(read(app)); // both display-label sites and accent-tone untouched
    expect(files.get(script)).toBe(read(script).replace("labelText = ''", "headlineText = ''"));
    const updated = ts.createSourceFile(script, files.get(script)!, ts.ScriptTarget.Latest);
    const card = updated.statements.find(ts.isClassDeclaration)!;
    const keys = card.members.filter(ts.isPropertyDeclaration).map(m => m.name.getText(updated));
    expect(keys).toEqual(['title', 'headlineText', 'tone']);
    const framework = createRequire(path.resolve(import.meta.dirname, '../../../aurelia/package.json'));
    const { ExpressionParser } = framework('@aurelia/expression-parser');
    const { Scope, astEvaluate } = framework('@aurelia/runtime');
    const parser = new ExpressionParser();
    const scope = Scope.create({ title: 'Featured', headlineText: 'Roadside Lamp', tone: 'warm' });
    const reads = (markup: string) => parser.parse(markup, 'Interpolation').expressions
      .map((expression: unknown) => astEvaluate(expression, scope, null, null));
    expect(reads(read(view))).toEqual(['Featured', undefined, 'warm']);
    expect(reads(files.get(view)!)).toEqual(['Featured', 'Roadside Lamp', 'warm']);
  } finally { runtime.retireWorkspaceIncarnation(); }
});
