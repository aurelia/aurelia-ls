import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { SemanticAppQueryKind, type SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { EvaluationUndefined } from '../src/evaluation/values.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { ExpressionParseResultInspector } from '../src/expression/parse-result-inspection.js';
import { frameworkRules } from '../src/framework/release-rules.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { RuntimeBindingSourceValueEvaluationContext } from '../src/observation/binding-source-value-evaluation-context.js';
import { RuntimeBindingSourceValueEvaluator } from '../src/observation/binding-source-value-evaluator.js';
import { astBindThenEvaluateRuntimeContext, CheckerExpressionTypeEvaluationContext } from '../src/type-system/expression-type-context.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test.each(['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const)(
  'array context and constructor boundaries select the native parse on %s', profile => {
    const parser = new ExpressionParser(frameworkRules(profile, []));
    const modern = profile === FREEZE_PROFILE || profile === 'master-af62886741';
    for (const input of [
      '["part of group", label]', '[a.b].join(" of ")', '${[1,2].length} of books',
      '${label} and ${[" of "]}', '📙 ${[true]} of books', '${[1]} and ${label} of cards',
    ]) {
      const result = input.includes('${') ? parser.parseInterpolation(input) : parser.parse(input);
      expect(ExpressionParseResultInspector.isCompleted(result), input).toBe(modern);
      if (!modern) expect('activeHole' in result ? result.activeHole : result).toMatchObject({ frameworkErrorCode: 'AUR0170' });
      const [array] = ExpressionParseResultInspector.parserBoundaries(result);
      expect(input.slice(array!.span.start, array!.span.end)).toMatch(/^\[.+\]$/u);
    }
    for (const input of [
      'book of numbers ${[1,2].length}', '${[label]} of books', '${[1].length} Of books',
      '${["text"]}', '${["of"]}', '${" of " + ["x of y"]}',
    ]) {
      const result = parser.parseInterpolation(input);
      expect(result.kind, input).toBe(ExpressionParseResultKind.InterpolationSuccess);
      expect(ExpressionParseResultInspector.parserBoundaries(result)).toEqual([]);
    }
    for (const text of ['book of numbers', 'escaped \\${[1]} of books']) {
      expect(parser.parseInterpolation(text).kind).toBe(ExpressionParseResultKind.InterpolationAbsent);
    }
    expect(parser.parseIterator('[key] of [["part of group"]]').kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    for (const [source, code] of [
      ['new Entry instanceof Entry', 'AUR0156'], ['new Entry || fallback', 'AUR0156'],
      ['pass(new Entry + 1)', 'AUR0167'], ['pass(new Entry, "x")', 'AUR0167'],
      ['yes ? new Entry : 1', 'AUR0167'],
    ]) {
      const result = parser.parse(source!);
      expect(ExpressionParseResultInspector.isCompleted(result), source).toBe(modern);
      if (!modern) expect(result).toMatchObject({ frameworkErrorCode: code });
    }
    const regrouped = parser.parse('pass(new Entry, -n)');
    expect(regrouped).toMatchObject({
      kind: ExpressionParseResultKind.ExpressionSuccess, ast: { $kind: 'CallScope' },
    });
    if (regrouped.kind === ExpressionParseResultKind.ExpressionSuccess && regrouped.ast.$kind === 'CallScope') {
      expect(regrouped.ast.args).toHaveLength(modern ? 2 : 1);
    }
    expect(ExpressionParseResultInspector.isCompleted(parser.parse('new Entry;'))).toBe(!modern);
    expect(parser.parse('new Entry();')).toMatchObject({ frameworkErrorCode: 'AUR0156' });
    expect(parser.parseIterator('item of new Entry; key: id')).toMatchObject({ kind: ExpressionParseResultKind.IteratorSuccess });
  },
);

test('one capture keeps current errors, models missing scopes and compares exact decoded sites on reversal', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const file = path.join(root, 'src/app.html');
  const entry = path.join(root, 'src/app.ts');
  const config = path.join(root, 'aurelia.project.json');
  const markup = [
    '<div title.bind="[1, 2].join(\' part&#32;of group\')"></div>',
    '<p>📙 ${[1,2].length} of books</p>',
    '<p>${new Entry instanceof Entry}</p>',
    '<p>${pass(new Entry, -n)}</p>',
    '<p>${new Entry;}</p>',
    '<p>${$parent.message}</p>',
    '<p>${$parent?.message}</p>',
    '<p>${$parent?.pass()}</p>',
    '<p repeat.for="item of items">${$parent.message}</p>',
    '<p repeat.for="item of items">${$parent?.typo}</p>',
    '<p repeat.for="item of items">${$parent?.$parent.deeper}</p>',
  ].join('\n');
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  overlay.write(entry, readFileSync(entry, 'utf8').replace('message =', 'items = [1]; n = 1; pass(...args: unknown[]) { return args.length; } Entry = class {}; message ='));
  const runtime = await createSemanticRuntime({ workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)) });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    for (const frameworkProfile of ['installed', FREEZE_PROFILE, 'installed'] as const) {
      const modern = frameworkProfile === FREEZE_PROFILE;
      overlay.write(config, JSON.stringify({ version: 2, frameworkProfile }));
      const app = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
      const { resources, expressionWorld } = app.emission.templates;
      const resource = resources.find(row => row.compilation.definition.name === 'app-root')!;
      const { scopes, expressionAccesses } = resource.runtimeAnalysis;
      const ast = expressionAccesses.accessOccurrences.map(row => row.expression).find(expr =>
        expr.span.start === markup.indexOf('$parent.message') && expr.$kind === 'AccessScope')!;
      expect(ast).toBeDefined();
      const evaluator = RuntimeBindingSourceValueEvaluator.create(
        runtime.workspace.store, expressionWorld.projector, app.emission.evaluation.forkSession(),
      );
      for (const strict of [false, true, null]) {
        const value = evaluator.evaluate(RuntimeBindingSourceValueEvaluationContext.knownScope(ast, scopes.rootScope, null, null, strict));
        const type = expressionWorld.evaluator().evaluate(CheckerExpressionTypeEvaluationContext.knownScope(
          ast, scopes.rootScope, 'parent-' + strict, null, null, astBindThenEvaluateRuntimeContext(true, strict),
        ));
        if (modern && strict === false) {
          expect(value.executableValue).toBe(EvaluationUndefined);
          expect(type).toMatchObject({ kind: 'type', typeShape: { display: 'undefined' } });
        } else {
          expect(value.openReason).toContain('Could not resolve ancestor');
          expect(type).toMatchObject({ kind: 'open', openKind: 'missing-ancestor' });
        }
      }
      const diagnostics = () => (app.ask({ kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: file },
        page: { size: 100 } }).value as SemanticTemplateDiagnosticsResult).rows;
      const missing = diagnostics().filter(row => row.diagnosticKind === 'missing-expression-member');
      expect(missing.map(row => row.selectedMemberName).sort()).toEqual(modern
        ? ['deeper', 'message', 'typo'] : ['deeper', 'message', 'message', 'pass', 'typo']);
      expect(missing.find(row => row.selectedMemberName === 'typo')?.suggestion?.actionKind).toBe('declare-member');
      expect(missing.filter(row => row.selectedMemberName !== 'typo')
        .every(row => row.suggestion?.actionKind === 'rewrite-expression')).toBe(true);
      const errors = () => diagnostics().filter(r =>
          r.frameworkErrorCode === 'AUR0170' || r.frameworkErrorCode === 'AUR0156').map(r => r.frameworkErrorCode).sort();
      const before = errors();
      expect(before).toEqual(modern ? ['AUR0156'] : ['AUR0156', 'AUR0170', 'AUR0170']);
      const review = assessFrameworkMigration(runtime.frameworkReport({
        projectKey, compareTo: modern ? 'installed' : FREEZE_PROFILE,
      }));
      const sites = (id: string) => review.rows.filter(r => r.rule === id && r.source);
      const text = (id: string) => sites(id).map(r => markup.slice(r.source!.start, r.source!.end)).sort();
      expect(text('array-literal-context')).toEqual(['[1, 2]', '[1,2]']);
      expect(text('constructor-terminator')).toEqual(['new Entry', 'new Entry', 'new Entry']);
      expect(text('ancestor-missing-read')).toEqual(['$parent.message']);
      expect(text('optional-ancestor')).toEqual(['$parent?.$parent.deeper', '$parent?.message', '$parent?.pass()', '$parent?.typo']);
      for (const id of ['array-literal-context', 'constructor-terminator', 'ancestor-missing-read', 'optional-ancestor']) {
        expect(sites(id).every(row => row.status === 'changed')).toBe(true);
      }
      expect(errors()).toEqual(before);
      expect(app.isCurrent()).toBe(true);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 120_000);
