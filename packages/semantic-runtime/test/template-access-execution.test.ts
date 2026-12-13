import { expect, test } from 'vitest';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { collectRuntimeTemplateAccessUseDrafts } from '../src/runtime-expression/template-access-use-collector.js';
import { runtimeAcceptedBindingExpressionAstForResult } from '../src/template/expression-parse-projection.js';

function accesses(source: string) {
  const parsed = runtimeAcceptedBindingExpressionAstForResult(new ExpressionParser().parse(source, 'IsProperty'));
  if (parsed == null) throw new Error(`Expected a complete binding expression: ${source}`);
  return collectRuntimeTemplateAccessUseDrafts({ expression: parsed, canUseRuntimeArrayMethod: () => true });
}

function scopeReads(source: string) {
  return accesses(source).flatMap(use =>
    use.expression.$kind === 'AccessScope' ? [{ name: use.expression.name.name, min: use.minimumExecutions,
      conditions: use.executionQualifiers.map(qualifier => qualifier.kind) }] : []);
}

test('ordinary reads visit the receiver and key before guarding the actual member access', () => {
  for (const expression of ['i.message', 'i[key]']) {
    const uses = accesses(expression);
    expect(uses.slice(0, -1).map(use => use.minimumExecutions)).toEqual(
      expression === 'i.message' ? ['one'] : ['one', 'one'],
    );
    expect(uses.at(-1)).toMatchObject({
      minimumExecutions: 'zero',
      maximumExecutions: 'one',
      executionQualifiers: [{ kind: 'runtime-receiver-guard', sourceSpan: { start: 0, end: 1 } }],
    });
  }
  expect(accesses('i?.message').at(-1)?.executionQualifiers.map(q => q.kind)).toEqual(['optional-continuation']);
  expect(accesses('ready && i.message').at(-1)?.executionQualifiers.map(q => q.kind))
    .toEqual(['short-circuit-right-hand-side', 'runtime-receiver-guard']);
  // astAssign can create a receiver; the astEvaluate test must not suppress the write.
  expect(accesses('i.message = value')[1]).toMatchObject({
    role: 'write-target', minimumExecutions: 'one', executionQualifiers: [],
  });
});

test('Aurelia evaluates the key before optional access and the argument only after the callable check', () => {
  expect(scopeReads('table?.[key]')).toContainEqual({ name: 'key', min: 'one', conditions: [] });
  expect(scopeReads('table && table[key]')).toContainEqual({ name: 'key', min: 'zero', conditions: ['short-circuit-right-hand-side'] });
  expect(scopeReads('possible(arg)')).toContainEqual({ name: 'arg', min: 'zero', conditions: ['callable-target'] });
});

test('map invokes the first arrow and cannot call a thisArg arrow through an inline arrow callback', () => {
  const reads = scopeReads('items.map(x => x + first, () => second)');
  expect(reads).toContainEqual({ name: 'first', min: 'zero', conditions: ['synchronous-callback'] });
  expect(reads.map(read => read.name)).not.toContain('second');
});
