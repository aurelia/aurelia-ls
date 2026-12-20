import path from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { SemanticAppQueryKind, type SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { EvaluationUndefined } from '../src/evaluation/values.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { ExpressionParseResultInspector } from '../src/expression/parse-result-inspection.js';
import { projectRuntimeExpressionAstValue } from '../src/expression/runtime-ast-value.js';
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
      'book of numbers ${[1,2].length}', '${[1].length} Of books',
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
    const keyed = parser.parseIterator('item of new Entry; key: id');
    expect(ExpressionParseResultInspector.isCompleted(keyed)).toBe(modern);
    if (!modern) expect(keyed).toMatchObject({ frameworkErrorCode: 'AUR0156' });
    expect(parser.parseIterator('item of new Entry(); key: id')).toMatchObject({
      kind: ExpressionParseResultKind.IteratorSuccess, ast: { semiIdx: 19 },
    });
    for (const suffix of ['&& !yes', '|| typeof value', '?? {}', '=== void value', '| name', '& signal']) {
      const bare = parser.parse('new Entry ' + suffix);
      expect(ExpressionParseResultInspector.isCompleted(bare), suffix).toBe(modern);
      if (!modern) expect(bare).toMatchObject({ frameworkErrorCode: 'AUR0156' });
      expect(ExpressionParseResultInspector.isCompleted(parser.parse('new Entry() ' + suffix)), suffix).toBe(true);
    }
    for (const suffix of ['extra', 'other()', ')', '+']) {
      expect(ExpressionParseResultInspector.isCompleted(parser.parse('new Entry ' + suffix)), suffix).toBe(!modern);
    }
    expect(parser.parse('new Entry @')).toMatchObject({ frameworkErrorCode: 'AUR0168' });
    expect(parser.parse('new Entry "unfinished')).toMatchObject({ frameworkErrorCode: 'AUR0165' });
    for (const partial of ['new Entry(', 'new Entry(a, b', '[x,,', '[x,,y].join(" of "']) {
      expect(ExpressionParseResultInspector.isCompleted(parser.parse(partial)), partial).toBe(false);
    }
    expect(parser.parse('new Entry && (fallback)')).toMatchObject({
      ast: { $kind: modern ? 'Binary' : 'CallFunction' },
    });
    const target = modern ? 'post-rc2-preview' : 'rc2';
    const array = parser.parse('[x,,Math,]');
    if (array.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error('ordinary literal');
    expect(projectRuntimeExpressionAstValue(array.ast, target).value).toMatchObject({ $kind: 'ArrayLiteral' });
    const collision = parser.parseInterpolation('${[x,,Math,]} of books');
    if (collision.kind !== ExpressionParseResultKind.InterpolationSuccess) throw new Error('missing array');
    const wire = projectRuntimeExpressionAstValue(collision.ast, target);
    expect(wire.state).toBe('exact');
    expect(wire.value).toMatchObject({ firstExpression: modern ? {
      $kind: 'ArrayLiteral', elements: [{ $kind: 'AccessScope' }, { $kind: 'PrimitiveLiteral' }, { $kind: 'AccessGlobal' }],
    } : {
      $kind: 'ArrayDestructuring', list: ['x', 'Math'].map((name, i) => ({
        target: { $kind: 'AccessMember', object: { $kind: 'AccessThis', ancestor: 0 }, name },
        source: { $kind: 'AccessKeyed', key: { value: i * 2 } },
      })),
    } });
    expect(projectRuntimeExpressionAstValue(collision.ast, modern ? 'rc2' : 'post-rc2-preview').state).toBe('pending');
    // The first whitespace run begins immediately after the opening bracket.
    // Even the older parser doesn't treat the following 'of' as an iterator marker.
    expect(parser.parse('[   of value]')).not.toMatchObject({ frameworkErrorCode: 'AUR0170' });
  },
);

test('the RC wire reads the current context, skips holes, and agrees with real parser and runtime', () => {
  const framework = createRequire(path.resolve(import.meta.dirname, '../../../aurelia/package.json'));
  const { astEvaluate, Scope } = framework('@aurelia/runtime');
  const native = new (framework('@aurelia/expression-parser').ExpressionParser)();
  const parser = new ExpressionParser(frameworkRules('2.0.0-rc.2', []));
  const root = Scope.create({ x: 1, y: 2 }, { count: 2 });
  const inner = Scope.fromParent(root, { item: 'row' }, { $index: 0 });
  for (const [source, scope, expected] of [
    ['[x,,y].join(" of ")', root, '1 of 2'],
    ['[x,y].join(" of ")', inner, ' of '],
    ['[$index,item].join(" of ")', inner, ' of row'],
    ['[count].join(" of ")', root, ''],
    ['[x,,y].join("-")', inner, '1--2'],
  ] as const) {
    const rc = native.parse(source, 'IsProperty');
    const parsed = parser.parse(source);
    if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(source);
    const projection = projectRuntimeExpressionAstValue(parsed.ast);
    expect(projection.state).toBe('exact');
    expect(projection.value).toEqual(rc);
    for (const ast of [rc, projection.value]) expect(astEvaluate(ast, scope, {}, null)).toBe(expected);
  }
});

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
    '<p repeat.for="item of items">${[message,,item].join(" of ")}</p>',
    '<p>${new Entry &amp;&amp; !message}</p>',
    '<span title.bind="new Entry extra"></span>',
    '<p repeat.for="item of new Entry; key: id"></p>',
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
      expect(before).toEqual(modern ? ['AUR0156', 'AUR0156'] : ['AUR0156', 'AUR0156', 'AUR0156', 'AUR0170', 'AUR0170']);
      const review = assessFrameworkMigration(runtime.frameworkReport({
        projectKey, compareTo: modern ? 'installed' : FREEZE_PROFILE,
      }));
      const sites = (id: string) => review.rows.filter(r => r.rule === id && r.source);
      const text = (id: string) => sites(id).map(r => markup.slice(r.source!.start, r.source!.end)).sort();
      expect(text('array-literal-context')).toEqual(['[1, 2]', '[1,2]', '[message,,item]']);
      expect(text('constructor-terminator')).toEqual(Array(6).fill('new Entry'));
      const changedArray = sites('array-literal-context').find(r => r.source!.start === markup.indexOf('[message'));
      expect(changedArray?.source?.filePath).toBe(file);
      expect(modern ? changedArray?.after : changedArray?.before).toContain('binding context');
      expect(modern ? changedArray?.before : changedArray?.after).toContain('array literal');
      for (const [site, legacyFails] of [['new Entry &', true], ['new Entry extra', false], ['new Entry; key', true]] as const) {
        const row = sites('constructor-terminator').find(r => r.source!.start === markup.indexOf(site));
        expect(row?.source?.filePath).toBe(file);
        expect(modern === legacyFails ? row?.after : row?.before).toContain('AUR0156');
        expect(modern === legacyFails ? row?.before : row?.after).not.toContain('AUR0156');
      }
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
