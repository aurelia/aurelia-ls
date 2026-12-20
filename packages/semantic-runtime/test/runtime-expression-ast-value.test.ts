import { describe, expect, test } from 'vitest';

import {
  AccessScopeExpression,
  ArrayBindingPattern,
  BindingIdentifier,
  BindingPatternHole,
  CallScopeExpression,
  CustomExpression,
  ForOfStatement,
  Identifier,
  ObjectBindingPattern,
  ObjectBindingPatternProperty,
} from '../src/expression/ast.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { ExpressionParseResultInspector } from '../src/expression/parse-result-inspection.js';
import {
  projectRuntimeExpressionAstValue,
  RuntimeExpressionAstProjectionReasonKind,
  RuntimeExpressionAstProjectionState,
} from '../src/expression/runtime-ast-value.js';
import { SourceSpan } from '../src/expression/source-span.js';
import { runtimeAcceptedBindingExpressionAstForResult } from '../src/template/expression-parse-projection.js';

describe('runtime expression AST value projection', () => {
  test.each([
    ['$parent.$parent.label', 2, undefined, false],
    ['$parent?.$parent.label', 2, 1, true],
    ['$parent.$parent?.label', 2, 2, true],
    ['$parent?.$parent?.label', 2, 2, true],
    ['$parent.$parent?.$parent.label', 3, 2, true],
    ['($parent?.$parent).label', 2, undefined, false],
    ['($parent.$parent)?.label', 2, 2, true],
    ['$this?.label', 0, undefined, true],
  ] as const)('projects the effective guard of %s only on the paired preview', (source, ancestor, guard, pending) => {
    const result = new ExpressionParser().parse(source);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(source);
    const expected = {
      $kind: 'AccessScope', name: 'label', ancestor,
      ...(guard == null ? {} : { optionalAncestor: guard }),
    };
    expect(projectRuntimeExpressionAstValue(result.ast, 'post-rc2-preview').value).toStrictEqual(expected);
    const rc2 = projectRuntimeExpressionAstValue(result.ast);
    if (pending) {
      expect(rc2.reasons.map(reason => reason.reasonKind)).toEqual([
        RuntimeExpressionAstProjectionReasonKind.OptionalScopeAccessUnsupported,
      ]);
    } else {
      expect(rc2.value).toStrictEqual(expected);
    }
  });

  test.each([
    ['$parent?.run(argument())', 1, 1, false, true],
    ['$parent.run?.(argument())', 1, undefined, true, false],
    ['$parent?.run?.(argument())', 1, 1, true, true],
    ['$parent?.$parent.run?.(argument())', 2, 1, true, true],
    ['($parent?.run)(argument())', 1, undefined, false, false],
    ['($parent?.run)?.(argument())', 1, 1, true, true],
    ['$this?.run(argument())', 0, undefined, false, true],
  ] as const)('keeps receiver and callee guards independent in %s', (source, ancestor, guard, optional, pending) => {
    const result = new ExpressionParser().parse(source);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(source);
    expect(result.ast).toMatchObject({ $kind: 'CallScope', optionalAccess: pending, optional });
    expect(projectRuntimeExpressionAstValue(result.ast, 'post-rc2-preview').value).toStrictEqual({
      $kind: 'CallScope', name: 'run', ancestor, optional,
      args: [{ $kind: 'CallScope', name: 'argument', args: [], ancestor: 0, optional: false }],
      ...(guard == null ? {} : { optionalAncestor: guard }),
    });
    expect(projectRuntimeExpressionAstValue(result.ast, 'rc2').state).toBe(
      pending ? RuntimeExpressionAstProjectionState.Pending : RuntimeExpressionAstProjectionState.Exact,
    );
  });

  test('retains authored guard and qualifier ranges separately from arrow-adjusted depth', () => {
    const source = 'x => $parent?.$parent?.$parent.run(x)';
    const result = new ExpressionParser().parse(source, { baseOffset: 10 });
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess || result.ast.$kind !== 'ArrowFunction'
      || result.ast.body.$kind !== 'CallScope') throw new Error(source);
    const path = result.ast.body.authoredScopePath!;
    expect(path.optionalAccesses.map(({ qualifierIndex, span }) =>
      [qualifierIndex, source.slice(span.start - 10, span.end - 10)])).toStrictEqual([[0, '?.'], [1, '?.']]);
    expect(path.optionalAccessSpan).toBeNull();
    const second = ExpressionParseResultInspector.bindingContextAccessAtOffset(result, 10 + source.indexOf('$parent', 7));
    expect(second).toMatchObject({ authoredScopeAncestor: 2, scopeLookupAncestor: 3 });
    expect(second?.expression.authoredScopePath?.optionalAccesses).toStrictEqual(path.optionalAccesses.slice(0, 1));
    expect(projectRuntimeExpressionAstValue(result.ast, 'post-rc2-preview').value).toMatchObject({
      body: { $kind: 'CallScope', ancestor: 4, optionalAncestor: 3, name: 'run' },
    });
  });

  test('keeps keyed tails separate and preserves optional-chain assignment errors', () => {
    const result = new ExpressionParser().parse('$parent?.$parent?.[0]');
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error('Expected keyed tail.');
    expect(projectRuntimeExpressionAstValue(result.ast, 'post-rc2-preview').value).toStrictEqual({
      $kind: 'AccessKeyed', object: { $kind: 'AccessThis', ancestor: 2 }, accessGlobal: false,
      key: { $kind: 'PrimitiveLiteral', value: 0 }, optional: true,
    });
    for (const source of ['$parent?.$parent.label = 1', '$parent?.$parent[0] = 2', '($parent?.label) = 1', '$this?.label = 1']) {
      expect(new ExpressionParser().parse(source)).toMatchObject({ frameworkErrorCode: 'AUR0158' });
    }
    expect(new ExpressionParser().parse('$parent?.$parent?.')).toMatchObject({ frameworkErrorCode: 'AUR0155' });
  });

  test.each([
    ['message', 'IsProperty', {
      $kind: 'AccessScope',
      name: 'message',
      ancestor: 0,
    }],
    ['submit()', 'IsFunction', {
      $kind: 'CallScope',
      name: 'submit',
      args: [],
      ancestor: 0,
      optional: false,
    }],
    ['true', 'IsProperty', {
      $kind: 'PrimitiveLiteral',
      value: true,
    }],
    ['${hey}', 'Interpolation', {
      $kind: 'Interpolation',
      isMulti: false,
      firstExpression: { $kind: 'AccessScope', name: 'hey', ancestor: 0 },
      parts: ['', ''],
      expressions: [{ $kind: 'AccessScope', name: 'hey', ancestor: 0 }],
    }],
  ] as const)('projects current compiler wire expression %s', (source, entry, expected) => {
    const result = new ExpressionParser().parse(source, entry);
    const ast = runtimeAcceptedBindingExpressionAstForResult(result);
    if (ast == null) throw new Error(`Expected runtime-accepted AST for '${source}'.`);
    const projection = projectRuntimeExpressionAstValue(ast);

    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Exact);
    expect(projection.value).toEqual(expected);
    expect(JSON.stringify(projection.value)).not.toContain('span');
    expect(JSON.stringify(projection.value)).not.toContain('authoredScopePath');
  });

  test('unwraps parser parentheses while preserving runtime member and call fields', () => {
    const result = new ExpressionParser().parse('(owner?.run(value))', 'IsFunction');
    expect(result.kind).toBe(ExpressionParseResultKind.ExpressionSuccess);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error('Expected expression success.');

    const projection = projectRuntimeExpressionAstValue(result.ast);
    expect(projection).toMatchObject({
      state: RuntimeExpressionAstProjectionState.Exact,
      value: {
        $kind: 'CallMember',
        name: 'run',
        optionalMember: true,
        optionalCall: false,
      },
    });
  });

  test.each([
    ['condition?.5:1', { $kind: 'Conditional', yes: { value: 0.5 } }],
    ['({true:label}).true', { $kind: 'AccessMember', name: 'true', object: { keys: ['true'] } }],
    ['(label) = 1', { $kind: 'Assign', target: { name: 'label' } }],
    ['(x,) => x', { $kind: 'ArrowFunction', args: [{ name: 'x' }] }],
    ['2 ** 3 ** 2', { $kind: 'Binary', left: { operation: '**' }, right: { value: 2 } }],
    ['2 ** (3 ** 2)', { $kind: 'Binary', left: { value: 2 }, right: { operation: '**' } }],
    ['x => `value ${$this.x}`', { body: { expressions: [{ name: 'x', ancestor: 1 }] } }],
    ['new new X()', { $kind: 'New', func: { $kind: 'New', func: { name: 'X' } } }],
    ['x | new', { $kind: 'ValueConverter', name: 'new' }],
    ['x & true', { $kind: 'BindingBehavior', name: 'true' }],
  ] as const)('preserves the framework expression shape for %s', (source, expected) => {
    const result = new ExpressionParser().parse(source, 'IsProperty');
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(`Expected a complete expression for ${source}.`);
    expect(source.slice(result.ast.span.start, result.ast.span.end)).toBe(source);
    expect(projectRuntimeExpressionAstValue(result.ast)).toMatchObject({
      state: RuntimeExpressionAstProjectionState.Exact,
      value: expected,
    });
  });

  test.each([
    ['1e3', 'AUR0156'],
    ['$this.x => x', 'AUR0156'],
    ['(x?.name) = 1', 'AUR0158'],
    ['f(#)', 'AUR0168'],
    ['(a,#)', 'AUR0168'],
    ['x.#', 'AUR0168'],
    ['a?.', 'AUR0155'],
  ])('rejects %s with the framework diagnostic', (source, code) => {
    expect(new ExpressionParser().parse(source, 'IsProperty')).toMatchObject({ frameworkErrorCode: code });
  });

  test.each([
    ['item of #', 'AUR0168'],
    ['item of ...xs', 'AUR0152'],
    ['item of x #', 'AUR0168'],
    ['of xs', 'AUR0151'],
    ['item of xs;', 'AUR0156'],
  ])('retains the framework rejection inside iterator %s', (source, code) => {
    expect(new ExpressionParser().parse(source, 'IsIterator')).toMatchObject({ frameworkErrorCode: code });
  });

  test('retains a pending nested global call through interpolation projection', () => {
    const result = new ExpressionParser().parse('before ${parseInt(label)}', 'Interpolation');
    const ast = runtimeAcceptedBindingExpressionAstForResult(result);
    if (ast == null) throw new Error('Expected a runtime-accepted interpolation.');
    expect(projectRuntimeExpressionAstValue(ast)).toMatchObject({
      state: RuntimeExpressionAstProjectionState.Pending,
      reasons: [{ reasonKind: RuntimeExpressionAstProjectionReasonKind.GlobalCallOptionalIntentUnavailable }],
    });
  });

  test('materializes the current framework tagged-template raw field and preserves explicit raw strings', () => {
    const result = new ExpressionParser().parse('tag`line\\n${value}`', 'IsFunction');
    expect(result.kind).toBe(ExpressionParseResultKind.ExpressionSuccess);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess || result.ast.$kind !== 'TaggedTemplate') {
      throw new Error('Expected tagged-template expression success.');
    }
    expect(result.ast.cooked.raw).toBeUndefined();

    const currentFramework = projectRuntimeExpressionAstValue(result.ast);
    expect(currentFramework.state).toBe(RuntimeExpressionAstProjectionState.Exact);
    expect(currentFramework.value?.$kind).toBe('TaggedTemplate');
    if (currentFramework.value?.$kind !== 'TaggedTemplate') throw new Error('Expected projected tagged template.');
    expect([...currentFramework.value.cooked]).toEqual(['line\n', '']);
    expect(currentFramework.value.cooked.raw).toEqual(['line\n', '']);

    result.ast.cooked.raw = ['line\\n', ''];
    const explicitRaw = projectRuntimeExpressionAstValue(result.ast);
    if (explicitRaw.value?.$kind !== 'TaggedTemplate') throw new Error('Expected explicit-raw tagged template.');
    expect(explicitRaw.value.cooked.raw).toEqual(['line\\n', '']);
  });

  test.each([
    ['(fn)()', { $kind: 'CallScope', name: 'fn', ancestor: 0, optional: false }],
    ['(obj.fn)()', { $kind: 'CallMember', name: 'fn', optionalMember: false, optionalCall: false }],
    ['(obj[key])()', { $kind: 'CallFunction', optional: false, func: { $kind: 'AccessKeyed' } }],
    ['((value) => value)()', { $kind: 'CallFunction', optional: false, func: { $kind: 'ArrowFunction' } }],
    ['(Array)()', { $kind: 'CallGlobal', name: 'Array', args: [] }],
    ['(Array)?.()', { $kind: 'CallFunction', optional: true, func: { $kind: 'AccessGlobal', name: 'Array' } }],
  ] as const)('canonicalizes parenthesized callee %s to RC2 runtime call shape', (source, expected) => {
    const result = new ExpressionParser().parse(source, 'IsFunction');
    expect(result.kind).toBe(ExpressionParseResultKind.ExpressionSuccess);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error('Expected expression success.');

    const projection = projectRuntimeExpressionAstValue(result.ast);
    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Exact);
    expect(projection.value).toMatchObject(expected);
  });

  test.each(['Array()', 'Array?.()'])('keeps direct global call optional intent unresolved for %s', (source) => {
    const result = new ExpressionParser().parse(source, 'IsFunction');
    expect(result.kind).toBe(ExpressionParseResultKind.ExpressionSuccess);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error('Expected expression success.');

    const projection = projectRuntimeExpressionAstValue(result.ast);
    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(projection.reasons.map((reason) => reason.reasonKind)).toEqual([
      RuntimeExpressionAstProjectionReasonKind.GlobalCallOptionalIntentUnavailable,
    ]);
  });

  test('keeps semantic-only optional scope intent and behavior-bearing custom expressions pending', () => {
    const span = new SourceSpan(0, 5);
    const optionalScope = projectRuntimeExpressionAstValue(new AccessScopeExpression(
      span,
      new Identifier(span, 'value'),
      0,
      null,
      true,
    ));
    const custom = projectRuntimeExpressionAstValue(new CustomExpression(span, 'opaque'));

    expect(optionalScope.state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(optionalScope.reasons.map((reason) => reason.reasonKind)).toEqual([
      RuntimeExpressionAstProjectionReasonKind.OptionalScopeAccessUnsupported,
    ]);
    expect(custom.state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(custom.reasons.map((reason) => reason.reasonKind)).toEqual([
      RuntimeExpressionAstProjectionReasonKind.CustomExpressionBehaviorPending,
    ]);
  });

  test.each([
    [
      '[key, product] of productEntries',
      'productEntries',
      [['key', 0], ['product', 1]],
    ],
    [
      '[tripleKey, , tripleProduct] of productTriples',
      'productTriples',
      [['tripleKey', 0], ['tripleProduct', 2]],
    ],
  ] as const)('projects admitted array repeat declaration %s to the RC2 assignment wire', (source, iterable, locals) => {
    const result = new ExpressionParser().parse(source, 'IsIterator');
    expect(result.kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    if (result.kind !== ExpressionParseResultKind.IteratorSuccess) throw new Error('Expected iterator success.');

    const projection = projectRuntimeExpressionAstValue(result.ast);
    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Exact);
    expect(projection.value).toStrictEqual({
      $kind: 'ForOfStatement',
      declaration: {
        $kind: 'ArrayDestructuring',
        list: locals.map(([name, index]) => rc2ArrayDestructuringLeaf(name, index)),
        source: undefined,
        initializer: undefined,
      },
      iterable: { $kind: 'AccessScope', name: iterable, ancestor: 0 },
      semiIdx: -1,
    });
  });

  test('does not silently rewrite an unassigned RC2 ArrayBindingPattern to ArrayDestructuring', () => {
    const result = new ExpressionParser().parse('[compactKey, compactProduct]of productEntries', 'IsIterator');
    if (result.kind !== ExpressionParseResultKind.IteratorSuccess) throw new Error('Expected iterator success.');
    const projection = projectRuntimeExpressionAstValue(result.ast);
    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(projection.reasons[0]?.reasonKind).toBe(RuntimeExpressionAstProjectionReasonKind.BindingPatternRepresentationPending);
  });

  test('projects admitted object repeat aliases and source keys to the RC2 binding-pattern wire', () => {
    const result = new ExpressionParser().parse(
      `{ id, name: label, 'role-name': roleName, 0: first } of items`,
      'IsIterator',
    );
    expect(result.kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    if (result.kind !== ExpressionParseResultKind.IteratorSuccess) throw new Error('Expected iterator success.');

    const projection = projectRuntimeExpressionAstValue(result.ast);
    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Exact);
    expect(projection.reasons).toEqual([]);
    expect(projection.value).toStrictEqual({
      $kind: 'ForOfStatement',
      declaration: {
        $kind: 'ObjectBindingPattern',
        keys: ['id', 'name', 'role-name', 0],
        values: [
          { $kind: 'AccessScope', name: 'id', ancestor: 0 },
          { $kind: 'AccessScope', name: 'label', ancestor: 0 },
          { $kind: 'AccessScope', name: 'roleName', ancestor: 0 },
          { $kind: 'AccessScope', name: 'first', ancestor: 0 },
        ],
      },
      iterable: { $kind: 'AccessScope', name: 'items', ancestor: 0 },
      semiIdx: -1,
    });
  });

  test('keeps binding-pattern nodes pending outside their admitted ForOf wire', () => {
    const result = new ExpressionParser().parse('[item] of items', 'IsIterator');
    expect(result.kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    if (result.kind !== ExpressionParseResultKind.IteratorSuccess) throw new Error('Expected iterator success.');

    const projection = projectRuntimeExpressionAstValue(result.ast.declaration);
    expect(projection.state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(projection.reasons.map((reason) => reason.reasonKind)).toEqual([
      RuntimeExpressionAstProjectionReasonKind.BindingPatternRepresentationPending,
    ]);
  });

  test('keeps richer manually constructed iterator patterns pending at their exact pattern path', () => {
    const span = new SourceSpan(0, 5);
    const item = new BindingIdentifier(span, new Identifier(span, 'item'));
    const iterable = new AccessScopeExpression(span, new Identifier(span, 'items'), 0, null, false);
    const nestedArray = new ForOfStatement(
      span,
      new ArrayBindingPattern(span, [new ArrayBindingPattern(span, [item])]),
      iterable,
      -1,
    );
    const nestedObject = new ForOfStatement(
      span,
      new ObjectBindingPattern(span, [
        new ObjectBindingPatternProperty('value', new ArrayBindingPattern(span, [item]), span),
      ]),
      iterable,
      -1,
    );

    expect(projectRuntimeExpressionAstValue(nestedArray).reasons.map((reason) => [reason.reasonKind, reason.path]))
      .toEqual([[RuntimeExpressionAstProjectionReasonKind.BindingPatternRepresentationPending, ['declaration', 'elements', 0]]]);
    expect(projectRuntimeExpressionAstValue(nestedObject).reasons.map((reason) => [reason.reasonKind, reason.path]))
      .toEqual([[RuntimeExpressionAstProjectionReasonKind.BindingPatternRepresentationPending, ['declaration']]]);
  });

  test('aggregates independent child gaps without retaining a closed array-pattern reason', () => {
    const span = new SourceSpan(0, 5);
    const identifier = new Identifier(span, 'value');
    const call = new CallScopeExpression(
      span,
      identifier,
      [new CustomExpression(span, 'opaque')],
      0,
      false,
      null,
      true,
    );
    const iterator = new ForOfStatement(
      span,
      new ArrayBindingPattern(span, [new BindingPatternHole(span)]),
      new AccessScopeExpression(span, identifier, 0, null, true),
      0,
    );

    expect(projectRuntimeExpressionAstValue(call).reasons.map((reason) => [reason.reasonKind, reason.path])).toEqual([
      [RuntimeExpressionAstProjectionReasonKind.CustomExpressionBehaviorPending, ['args', 0]],
      [RuntimeExpressionAstProjectionReasonKind.OptionalAncestorCallAccessUnsupported, []],
    ]);
    expect(projectRuntimeExpressionAstValue(iterator).reasons.map((reason) => [reason.reasonKind, reason.path])).toEqual([
      [RuntimeExpressionAstProjectionReasonKind.OptionalScopeAccessUnsupported, ['iterable']],
    ]);
  });
});

function rc2ArrayDestructuringLeaf(name: string, index: number): object {
  const bindingContext = { $kind: 'AccessThis', ancestor: 0 };
  return {
    $kind: 'DestructuringAssignmentLeaf',
    target: {
      $kind: 'AccessMember',
      accessGlobal: false,
      object: bindingContext,
      name,
      optional: false,
    },
    source: {
      $kind: 'AccessKeyed',
      accessGlobal: false,
      object: bindingContext,
      key: { $kind: 'PrimitiveLiteral', value: index },
      optional: false,
    },
    initializer: undefined,
  };
}
