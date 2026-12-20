import ts from 'typescript';
import { expect, test } from 'vitest';

import { StaticEvaluator } from '../src/evaluation/evaluator.js';
import {
  evaluateStaticGlobalAccess, evaluateStaticGlobalCall, evaluateStaticGlobalConstructor,
  evaluateStaticGlobalMemberCall, readStaticGlobalDataMember,
} from '../src/evaluation/global-intrinsics.js';
import {
  EvaluationArrayValue, EvaluationBigIntValue,
  EvaluationBoundaryKind, EvaluationBoundaryValue, EvaluationNumberValue,
  EvaluationStringValue, EvaluationUndefined, EvaluationUnknownValue,
  type EvaluationValue,
} from '../src/evaluation/values.js';

function evaluate(text: string) {
  const source = ts.createSourceFile('order.ts', text, ts.ScriptTarget.Latest, true);
  const { environment } = new StaticEvaluator().evaluateSourceFile(source);
  return (key: string) => environment.readValue(key);
}

const text = (value: string) => new EvaluationStringValue(value);
const number = (value: number) => new EvaluationNumberValue(value);
const unknown = new EvaluationUnknownValue('form data');
const value = (expected: number | boolean | string) => ({ kind: 'value', value: { kind: typeof expected, value: expected } });
const open = { kind: 'runtime-open' };
const member = (name: string, method: string, ...args: EvaluationValue[]) =>
  evaluateStaticGlobalMemberCall(evaluateStaticGlobalAccess(name)!, method, args);

test('empty controls and explicit undefined are distinct inputs to both global evaluators', () => {
  const read = evaluate(`
    const branch = Number() === 0 ? 'active' : 'archived';
    const caption = String();
    const literal = String(undefined);
    const notSet = Number(undefined);
    const toggle = Boolean();
  `);
  expect(read('branch')).toMatchObject({ value: 'active' });
  expect(read('caption')).toMatchObject({ value: '' });
  expect(read('literal')).toMatchObject({ value: 'undefined' });
  expect(read('notSet')).toMatchObject({ value: NaN });
  expect(read('toggle')).toMatchObject({ value: false });

  for (const [name, empty, explicit] of [
    ['Number', 0, NaN], ['String', '', 'undefined'], ['Boolean', false, false],
  ] as const) {
    expect(evaluateStaticGlobalCall(name, [])).toMatchObject(value(empty));
    expect(evaluateStaticGlobalCall(name, [EvaluationUndefined])).toMatchObject(value(explicit));
    expect(evaluateStaticGlobalCall(name, [unknown])).toMatchObject(open);
  }
});

test('numeric input predicates preserve the difference between type checks and conversion', () => {
  for (const [predicate, input, loose, strict] of [
    ['isNaN', text('abc'), true, false], ['isFinite', text('20'), true, false],
    ['isNaN', number(NaN), true, true], ['isFinite', number(20), true, true],
  ] as const) {
    expect(evaluateStaticGlobalCall(predicate, [input])).toMatchObject(value(loose));
    expect(member('Number', predicate, input)).toMatchObject(value(strict));
    expect(member('Number', predicate, unknown)).toMatchObject(open);
  }
  expect(member('Array', 'isArray', unknown)).toMatchObject(open);
  expect(member('Array', 'isArray', text('[]'))).toMatchObject(value(false));
  expect(member('Array', 'isArray', new EvaluationArrayValue([]))).toMatchObject(value(true));
  for (const [method, args, result] of [
    ['parseInt', [text('11 products'), number(2)], 3],
    ['parseInt', [text('0x20'), EvaluationUndefined], 32],
    ['parseFloat', [text('2.5rem')], 2.5],
  ] as const) {
    expect(evaluateStaticGlobalCall(method, args)).toMatchObject(value(result));
    expect(member('Number', method, ...args)).toMatchObject(value(result));
    expect(member('Number', method, unknown)).toMatchObject(open);
  }
});

test('explicit Number accepts bigint; implicit numeric conversions would throw', () => {
  const amount = new EvaluationBigIntValue('12n');
  expect(evaluateStaticGlobalCall('Number', [amount])).toMatchObject(value(12));
  expect(evaluateStaticGlobalCall('BigInt', [text('12')])).toMatchObject({ kind: 'value', value: { text: '12n' } });
  for (const bad of [number(1.5), text('12 USD'), EvaluationUndefined, unknown]) {
    expect(evaluateStaticGlobalCall('BigInt', [bad])).toMatchObject(open);
  }
  for (const predicate of ['isFinite', 'isNaN']) {
    expect(evaluateStaticGlobalCall(predicate, [amount])).toMatchObject(open);
    expect(member('Number', predicate, amount)).toMatchObject(value(false));
  }
  expect(member('Math', 'max', amount, number(3))).toMatchObject(open);
  expect(member('Number', 'parseInt', text('100'), amount)).toMatchObject(open);
  const read = evaluate('const rate = Math.round(12n); const valid = isFinite(12n); const converted = Number(12n);');
  expect(read('rate')).toMatchObject({ kind: 'unknown' });
  expect(read('valid')).toMatchObject({ kind: 'unknown' });
  expect(read('converted')).toMatchObject({ value: 12 });
});

test('a clock read or invalid date cannot supply a timestamp; ISO years below 100 are literal', () => {
  for (const [input, epoch] of [
    [text('0020-02-29'), Date.parse('0020-02-29')],
    [text('2024-01-03T08:30:00+02:00'), Date.UTC(2024, 0, 3, 6, 30)],
    [number(12.9), 12], [number(-0.2), 0],
  ] as const) {
    expect(evaluateStaticGlobalConstructor('Date', [input])).toMatchObject({ kind: 'value', value: { epochMilliseconds: epoch } });
  }
  for (const args of [
    [], [unknown], [number(2025), number(2)], [text('2023-02-29')], [text('2024-01-01T10:00')],
    [number(8_640_000_000_000_001)], [number(NaN)],
  ]) expect(evaluateStaticGlobalConstructor('Date', args)).toMatchObject(open);
  expect(evaluateStaticGlobalCall('Date', [number(100)])).toMatchObject(open);
});

test('URI encoding distinguishes the full address, an individual parameter and invalid data', () => {
  const raw = 'orders/🌍?page=1';
  const address = 'orders/%F0%9F%8C%8D?page=1';
  const part = 'orders%2F%F0%9F%8C%8D%3Fpage%3D1';
  for (const [name, input, expected] of [
    ['encodeURI', raw, address], ['encodeURIComponent', raw, part],
    ['decodeURI', part, 'orders%2F🌍%3Fpage%3D1'], ['decodeURIComponent', part, raw],
  ] as const) {
    expect(evaluateStaticGlobalCall(name, [text(input)])).toMatchObject(value(expected));
    expect(evaluateStaticGlobalCall(name, [text(name.startsWith('encode') ? '\ud800' : '%2')])).toMatchObject(open);
    expect(evaluateStaticGlobalCall(name, [unknown])).toMatchObject(open);
  }
});

test('Math and native data slots are independent of ambient time, random values and lookalike receivers', () => {
  for (const method of [
    'abs', 'acos', 'asin', 'atan', 'atan2', 'ceil', 'cos', 'exp', 'floor', 'log',
    'max', 'min', 'pow', 'round', 'sin', 'sqrt', 'tan', 'trunc',
  ] as const) {
    expect(member('Math', method, text('0.5'), number(-2)), method).toMatchObject(value(Math[method](0.5, -2)));
  }
  expect(member('Math', 'random')).toMatchObject(open);
  expect(member('Math', 'max', unknown)).toMatchObject(open);
  expect(member('Math', 'notAMethod')).toMatchObject({ kind: 'unsupported' });

  const syntax = ts.factory.createIdentifier('Number');
  const read = (owner: string, key: string) => readStaticGlobalDataMember(evaluateStaticGlobalAccess(owner)!, key, syntax);
  expect(read('Number', 'MAX_SAFE_INTEGER')).toMatchObject({ value: Number.MAX_SAFE_INTEGER });
  expect(read('Math', 'PI')).toMatchObject({ value: Math.PI });
  expect(read('Number', 'parseInt')).toMatchObject({ path: 'Number.parseInt' });
  expect(read('Number', 'prototype')).toBeNull();
  expect(read('Number', 'toString')).toBeNull();
  for (const name of ['Array', 'Object', 'Promise', 'RegExp', 'Date', 'Map', 'Set', 'WeakMap', 'WeakSet', 'String', 'Boolean', 'BigInt']) {
    expect(read(name, 'name'), name).toMatchObject({ value: name });
  }
  expect(evaluateStaticGlobalAccess('orderForm')).toBeNull();
  expect(evaluateStaticGlobalMemberCall(new EvaluationBoundaryValue(EvaluationBoundaryKind.HostEnvironment, 'vendor.Number'),
    'parseInt', [text('42')])).toBeNull();
});
