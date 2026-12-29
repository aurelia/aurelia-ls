import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import type { RuntimeBindingSourceValueEvaluation } from '../src/configuration/binding-source-value-evaluation.js';
import { EvaluationUndefined } from '../src/evaluation/values.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { RuntimeBindingSourceValueEvaluationContext } from '../src/observation/binding-source-value-evaluation-context.js';
import { RuntimeBindingSourceEvaluationFrame } from '../src/observation/binding-source-evaluation-frame.js';
import { RuntimeBindingSourceValueEvaluator } from '../src/observation/binding-source-value-evaluator.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const source = `import { customElement } from 'aurelia';
import template from './app.html';

class Line {
  constructor(readonly cost: number) {}
}

class Base {
  rows = [{ id: 15, cost: 10, active: true }];
  get firstRow() { return this.rows[0]; }
  first() { return this.rows[0]; }
}

@customElement({ name: 'app-root', template })
export class App extends Base {
  override rows = [{ id: 1, cost: 8, active: true }, { id: 2, cost: 3, active: false }, { id: 3, cost: 7, active: true }];
  picked = this.rows[1];
  selected = [3, -1, 10, 3];
  blank = null;
  tax = 2;
  line = Line;
  tag(parts: string[], value: number) { return parts[0] + value + parts[1]; }
  panel = { empty: null, show(value: number) { return value; } };
  calls = 0;
  next() { return ++this.calls; }
  get copy() { return { id: 1 }; }
  fatal(): never { throw new Error('not available'); }
}`;

let runtime: Awaited<ReturnType<typeof createSemanticRuntime>>;
let read: (text: string, strict?: boolean | null) => RuntimeBindingSourceValueEvaluation;

// Use a real app scope, checker and static evaluation frame. The test owns the
// source expressions separately so each case can choose binding strictness.
beforeAll(async () => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(path.join(root, 'src/app.ts'), source);
  sources.write(path.join(root, 'src/app.html'), '<p>${rows.length}</p>');
  runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
  const { resources, expressionWorld } = app.emission.templates;
  const resource = resources.find(row => row.compilation.definition.name === 'app-root')!;
  const evaluator = RuntimeBindingSourceValueEvaluator.create(
    runtime.workspace.store, expressionWorld.projector, app.emission.evaluation.forkSession(),
  );
  const parser = new ExpressionParser();
  read = (text, strict = true) => {
    const parsed = parser.parse(text);
    if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error('Failed to parse ' + text);
    return evaluator.evaluate(RuntimeBindingSourceValueEvaluationContext.knownScope(
      parsed.ast, resource.runtimeAnalysis.scopes.rootScope, null, resource.compilation.compilerWorld.resourceScope, strict,
    ));
  };
}, 90_000);

afterAll(() => runtime?.retireWorkspaceIncarnation());

function check(expression: string, expected: number | boolean | string | undefined, strict = true) {
  const result = read(expression, strict);
  const reason = expression + ': ' + (result.openReason ?? 'closed');
  if (expected === undefined) expect(result.executableValue, reason).toBe(EvaluationUndefined);
  else expect(result.executableValue, reason).toMatchObject({ kind: typeof expected, value: expected });
}

test('repeated reads use the same record inside a binding, not a fresh object with matching fields', () => {
  check('rows.includes(rows[0])', true);
  check('rows[1] === picked', true);
  check('rows.indexOf(picked)', 1);
  check('rows.lastIndexOf(first())', 0);
  check('firstRow.id', 1);
  check('first().id', 1);
  check('rows.includes(firstRow)', true);
  check('rows.filter(row => row === picked).map(row => row.id).join()', '2');
  check('rows.find(row => row.id === 1) === first()', true);
  check('rows[1] === rows[2]', false);
  check('rows.includes({ id: 1, cost: 8, active: true })', false);
  check('copy === copy', false);
});

test('member arguments are evaluated once, only for a callable, and do not leak to the next binding', () => {
  check('panel.show(next()) + panel.show(next())', 3);
  check('panel.show(next())', 1);
  check('panel.empty?.(fatal()) ?? 42', 42);
  check('blank?.find?.(fatal()) ?? 42', 42);
  expect(read('panel.show(fatal())').abruptCompletion?.kind).toBe('throw');
});

test('explicit receivers use the current component and dynamic keys execute once', () => {
  check("this['tax']", 2);
  check("this['selected'].length", 4);
  check("($this)['panel'].show(4)", 4);
  check('this.next() + ($this).next()', 3);
  check('this.first().id', 1);
  check('this.blank?.(fatal())', undefined);
  check('selected[next()] + calls', 0);
  check("selected[false ? 'indexOf' : 'length']", 4);
  expect(read('this[fatal()]').abruptCompletion?.kind).toBe('throw');
  expect(read('this.missing(fatal())').executableValue).toBeNull();
  expect(read('this[{}]').executableValue).toBeNull();
});

test('constructs, tags and templates retain interrupted and partially known holes', () => {
  check('new line(4).cost', 4);
  check('tag`cost:${tax}!`', 'cost:2!');
  check('`cost:${rows[1].cost}!`', 'cost:3!');
  check("typeof rows[0] === 'object' && 'cost' in rows[0]", true);
  check('false && fatal()', false);
  check('true || fatal()', true);
  check('tax ?? fatal()', 2);
  check('void tax', undefined);
  check('(+tax * 4 - 1) % 3', 1);
  check('tax ** 2 / 4', 1);
  for (const expression of ['new line(fatal())', 'new Map(fatal())', 'tag`cost:${fatal()}`',
    '`cost:${fatal()}`', 'void fatal()', 'fatal() ? 1 : 0', 'false || fatal()', 'blank ?? fatal()']) {
    expect(read(expression).abruptCompletion?.kind, expression).toBe('throw');
  }
  const partial = read('`cost:${missing}!`');
  expect(partial.value).toMatchObject({ kind: 'string-pattern', parts: ['cost:', '!'] });
  expect(partial.executableValue).toBeNull();
  for (const expression of ['new blank(2)', 'new missing(1)', 'missing`cost`', '`cost:${{}}!`',
    'missing ? 1 : 0', 'missing + 1', 'rows | absent']) {
    expect(read(expression).executableValue, expression).toBeNull();
  }
});

test('Aurelia evaluates the key even when the owner is null; optional member access is not optional invocation', () => {
  for (const strict of [true, false]) {
    expect(read('blank?.[fatal()]', strict).abruptCompletion?.kind).toBe('throw');
    check('blank?.[0]', undefined, strict);
    check('blank?.title', undefined, strict);
  }
  expect(read('blank?.find(x => true) ?? 42').executableValue).toBeNull();
  expect(read('blank?.find(x => true) ?? 42', null).openReason).toContain('strictness');
  check('blank?.find(x => true) ?? 42', 42, false);
  check('blank?.find?.(x => true) ?? 42', 42);
  expect(read('blank.find?.(x => true)').executableValue).toBeNull();
  expect(read('blank[0]').executableValue).toBeNull();
  check('blank[0]', undefined, false);
});

test('even unused arguments execute before the first callback or an empty result', () => {
  for (const expression of [
    'selected.at(0, fatal())',
    'selected.filter(x => true, fatal())',
    '[].map(x => x, fatal()).length',
    'selected.toReversed(fatal())',
    'selected.toSorted((a, b) => a - b, fatal())',
    'selected.reduce((sum, x) => sum + x, 0, fatal())',
    'selected.slice(0, 1, fatal())',
    'selected.with(1, 9, fatal())',
  ]) {
    expect(read(expression).abruptCompletion?.kind, expression).toBe('throw');
  }
  check('selected.find(x => x === 3 || fatal())', 3);
  check('selected.filter(x => x === 3, () => fatal()).join()', '3,3');
  check('selected.map(x => next(), next()).join()', '2,3,4,5');
  check('selected.at(next(), next()) + calls', 1);
  expect(read('selected.some(x => true, missing())').executableValue).toBeNull();
});

test('ordered and conditional traversal retain callback scope, sibling arrays, argument positions and the short circuit', () => {
  check('rows.filter(row => row.active).map(row => row.cost * tax).join("/")', '16/14');
  check('selected.map((x, i, all) => x + i + all.length).join(":")', '7:4:16:10');
  check('selected.map((x => x * 2)).join()', '6,-2,20,6');
  check('selected.map((x, ...rest) => x + rest[0] + rest[1].length).join(":")', '7:4:16:10');
  check('rows.map(x => selected.map(y => y + x.cost).join("/")).join(";")', '11/7/18/11;6/2/13/6;10/6/17/10');
  check('rows.flatMap(row => [row.id, -row.id]).join()', '1,-1,2,-2,3,-3');
  check('rows.find(row => row.cost < 8).id', 2);
  check('rows.findLast(row => row.active).id', 3);
  check('rows.findIndex(row => row.active)', 0);
  check('rows.findLastIndex(row => row.active)', 2);
  check('rows.findIndex(row => row.cost < 2)', -1);
  check('rows.findLast(row => row.cost < 2)', undefined);
  check('rows.some(row => row.active || fatal())', true);
  check('rows.every(row => !row.active && fatal())', false);
  check('rows.some(row => !row.id)', false);
  check('rows.every(row => row.cost > 1)', true);
  check('rows.forEach(row => row.id)', undefined);
  check('selected.reduce((sum, x, i, all) => sum + x + all.length, 0)', 31);
  check('selected.reduce((sum, x) => sum + x)', 15);
  check('selected.reduceRight((sum, x, i) => sum + x + i, "x")', 'x33102-1130');
  check('[].reduce((sum, x) => sum + x, 9)', 9);
  check('[].map(x => fatal()).length', 0);
  for (const expression of ['selected.map(x => x < 0 ? fatal() : x)', 'selected.forEach(x => fatal())',
    'selected.reduce((a, x) => fatal())', 'selected.toSorted((a, b) => fatal())']) {
    expect(read(expression).abruptCompletion?.kind, expression).toBe('throw');
  }
});

test('copying, searching and sorting distinguish omitted arguments, bounds and visit direction', () => {
  check('selected.at(-2)', 10);
  check('selected.at(4)', undefined);
  check('selected.indexOf(3, 1)', 3);
  check('selected.lastIndexOf(3)', 3);
  check('selected.lastIndexOf(3, undefined)', 0);
  check('selected.lastIndexOf(3, -8)', -1);
  check('selected.includes(10, -2)', true);
  check('selected.includes(10, -1)', false);
  check('selected.slice(-3, -1).concat([9], 7).join("-")', '-1-10-9-7');
  check('selected.toSorted().join()', '-1,10,3,3');
  check('selected.toSorted(undefined).join()', '-1,10,3,3');
  check('selected.toSorted((a, b) => a - b).join()', '-1,3,3,10');
  check('selected.toReversed().join()', '3,10,-1,3');
  check('selected.toSpliced().join()', '3,-1,10,3');
  check('selected.toSpliced(1).join()', '3');
  check('selected.toSpliced(1, undefined, 7, 9).join()', '3,7,9,-1,10,3');
  check('selected.with(-1, 8).join()', '3,-1,10,8');
  check('selected.with(0).join()', ',-1,10,3');
  check('[[1], [[2]]].flat(2).join()', '1,2');
  check('[null, 1, undefined, 2].join("+")', '+1++2');
  check('selected.toReversed().at(2) + selected[1]', -2);
});

test('uncertain, unmodeled, out-of-range and mutating paths do not grant an executable result', () => {
  for (const expression of [
    'selected.map(x => missing(x)).join()', 'selected.filter(x => missing(x)).length',
    'selected.find(x => missing(x))', 'selected.findIndex(x => missing(x))', 'selected.every(x => missing(x))',
    'selected.reduce((sum, x) => sum + x, missing())', '[].reduce((sum, x) => 0)',
    'selected.toSorted((a, b) => missing(a)).at(0)', 'selected.toSorted(42)', 'selected.with(9, 0)',
    'selected.at({})', 'selected.indexOf(3, {})', 'selected.slice({})', 'selected.flat({})',
    'selected.toSpliced({}, 2)', 'selected.toSpliced(1, {})', 'selected.join({})',
    'rows.join()', 'selected.sort()', 'selected.push(20)', 'selected.splice(2, 1)',
  ]) {
    const result = read(expression);
    expect(result.executableValue, expression).toBeNull();
    expect(result.openReason, expression).toBeTruthy();
  }
  check('selected.length', 4);
});

test('callback iteration distinguishes holes from undefined and stops before unbounded materialization', () => {
  check('Array(2).includes(undefined)', true);
  check('Array(2).indexOf(undefined)', -1);
  check('Array(2).map(x => fatal()).length', 2);
  expect(read('Array(2).find(x => fatal())').abruptCompletion?.kind).toBe('throw');
  check('Array(2).with(0, 3).indexOf(undefined)', 1);
  check('Array(2).flatMap(x => fatal()).length', 0);
  check('Array(2).toReversed().indexOf(undefined)', 0);
  check('Array(2).toSorted((a, b) => fatal()).indexOf(undefined)', 0);
  for (const expression of ['Array(1001).map(x => x)', 'Array(1001).with(1, 2)', 'Array(1001).toReversed()',
    'Array(1001).toSorted()', 'Array(1001).toSpliced()', 'Array(1001).join()']) {
    expect(read(expression).openReason, expression).toContain('budget');
  }
});

test('binding decisions use global values and namespaces without mistaking ordinary calls for intrinsics', () => {
  check("Number() === 0 ? 'active' : 'archived'", 'active');
  check('String()', '');
  check("Array.from('🛒').length", 1);
  check('JSON.stringify(Array(2))', '[null,null]');
  check('Object.keys(rows[0]).join()', 'id,cost,active');
  check('Math.max(selected[0], selected[1])', 3);
  check("parseInt('29', 10)", 29);
  check('Array.from(new Set(selected)).join()', '3,-1,10');
  check('Array.from(new Map([[1, 2], [3, 4]])).flat().join()', '1,2,3,4');
  expect(read('Math.max(fatal())').abruptCompletion?.kind).toBe('throw');
});

test('real let bindings keep the selected record across a model change and undo, without publishing an interrupted value', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const model = path.join(root, 'src/app.ts');
  overlay.write(model, source);
  overlay.write(path.join(root, 'src/app.html'), [
    `<let screen.bind="rows.includes(picked) ? 'edit' : 'add'"></let>`,
    '<let position.bind="rows.indexOf(first())"></let>',
    '<let interrupted.bind="selected.filter(x => true, fatal()).length"></let>',
    '<p>${screen} ${position}</p>',
  ].join('\n'));
  const session = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    for (const [picked, expected] of [['this.rows[1]', 'edit'], ['{ id: 2, cost: 3, active: false }', 'add'], ['this.rows[1]', 'edit']] as const) {
      overlay.write(model, source.replace('picked = this.rows[1]', 'picked = ' + picked));
      const app = await session.openApp({ analysisDepth: 'binding-observation' });
      const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'app-root')!;
      const scopes = resource.runtimeAnalysis.scopes.derivedScopes;
      const last = scopes.find(scope => scope.overrideContext.lookup('interrupted') != null);
      expect(last).toBeDefined();
      const local = (key: string) => last!.overrideContext.lookup(key)?.staticValueEvaluation;
      expect(local('screen')?.executableValue).toMatchObject({ kind: 'string', value: expected });
      expect(local('position')?.executableValue).toMatchObject({ kind: 'number', value: 0 });
      expect(local('interrupted')?.executableValue).toBeNull();
      expect(local('interrupted')?.abruptCompletion?.kind).toBe('throw');
    }
  } finally { session.retireWorkspaceIncarnation(); }
}, 90_000);

test('binding frames for the same file use the values from their own evaluation fork', async () => {
  const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
  const first = app.emission.evaluation.forkSession();
  const next = app.emission.evaluation.forkSession();
  const source = first.readEvaluatedSources().find(s => path.basename(s.sourceFile.fileName) === 'app.ts')!;
  const replacement = next.readEvaluatedSources().find(s => s.moduleKey === source.moduleKey)!;
  const prior = new RuntimeBindingSourceEvaluationFrame(first);
  const later = new RuntimeBindingSourceEvaluationFrame(next);
  expect(source.evaluation.environment).not.toBe(replacement.evaluation.environment);
  expect(prior.sourceForNode(source.sourceFile)).toBe(source);
  expect(later.sourceForNode(source.sourceFile)).toBe(replacement);
  expect(new RuntimeBindingSourceEvaluationFrame(first).sourceForNode(replacement.sourceFile)).toBe(source);
  expect(RuntimeBindingSourceEvaluationFrame.executedIn(first)).toBe(false);
  expect(RuntimeBindingSourceEvaluationFrame.executedIn(next)).toBe(false);
});
