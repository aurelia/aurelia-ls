import ts from 'typescript';
import { expect, test } from 'vitest';

import { StaticEvaluator } from '../src/evaluation/evaluator.js';
import { evaluationIteratorProjection } from '../src/evaluation/iterator-projection.js';
import { DefaultStaticEvaluationGuardrails, StaticEvaluationPolicy } from '../src/evaluation/policy.js';
import {
  evaluateStaticGlobalAccess, evaluateStaticGlobalCall, evaluateStaticGlobalConstructor,
  evaluateStaticGlobalMemberCall, readStaticGlobalDataMember,
} from '../src/evaluation/global-intrinsics.js';
import {
  EvaluationArrayElement, EvaluationArrayShape, EvaluationArrayValue, EvaluationBigIntValue,
  EvaluationBoundaryKind, EvaluationBoundaryValue, EvaluationNumberValue,
  EvaluationNullValue, EvaluationObjectProperty, EvaluationObjectPropertyPresence,
  EvaluationObjectPropertyState, EvaluationObjectValue,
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

test('JSON serialization preserves sparse positions, aliases and space without resolving hooks to plain data', () => {
  const read = evaluate(`
    const row = {qty: 1};
    const selected = [row,,row, undefined];
    const printed = JSON.stringify({selected, debug: undefined}, null, 2);
    const roundTrip = JSON.parse(printed);
    const summary = roundTrip.selected.length;
    const archived = JSON.stringify(new Date("2024-01-02"));
    const retained = JSON.stringify([NaN, Infinity, null, false, "=", 1]);
    const excluded = JSON.stringify(undefined);
  `);
  const row = { qty: 1 };
  expect(read('printed')).toMatchObject({ value: JSON.stringify({ selected: [row,,row, undefined] }, null, 2) });
  expect(read('summary')).toMatchObject({ value: 4 });
  expect(read('archived')).toMatchObject({ value: '"2024-01-02T00:00:00.000Z"' });
  expect(read('retained')).toMatchObject({ value: '[null,null,null,false,"=",1]' });
  expect(read('excluded')).toBe(EvaluationUndefined);
  for (const expression of [
    'JSON.stringify({ price: 4 }, (k, v) => k === "price" ? v * 3 : v)',
    'JSON.stringify({ price: 4, qty: 2 }, ["qty"])',
    'JSON.parse(\'{"price":4}\', (k, v) => k === "price" ? v * 3 : v)',
    'JSON.stringify({ toJSON() { return 12; } })',
    'JSON.stringify(1n)',
  ]) {
    expect(evaluate('const pending = ' + expression + ';')('pending'), expression).toMatchObject({ kind: 'unknown' });
  }
});

test('JSON keeps data keys and UTF-16 values, but not conditional, overwritten or cyclic state', () => {
  const payload = '{"2":true,"1":null,"__proto__":"user label","notes":["🛒",2.5]}';
  const parsed = member('JSON', 'parse', text(payload));
  if (parsed?.kind !== 'value') throw new Error('expected a JSON value');
  expect(member('JSON', 'stringify', parsed.value, EvaluationUndefined, text('  ')))
    .toMatchObject(value(JSON.stringify(JSON.parse(payload), null, '  ')));
  expect(member('JSON', 'parse', text('{'))).toMatchObject(open);
  expect(member('JSON', 'parse', unknown)).toMatchObject(open);
  expect(member('JSON', 'stringify', parsed.value, EvaluationUndefined, unknown)).toMatchObject(open);
  const data = new EvaluationObjectValue(new Map(), false);
  for (const property of [
    new EvaluationObjectProperty('label', text('A'), null, EvaluationObjectPropertyState.Open),
    new EvaluationObjectProperty('label', text('A'), null, EvaluationObjectPropertyState.Closed,
      [], EvaluationObjectPropertyPresence.Conditional),
    new EvaluationObjectProperty('label', data, null, EvaluationObjectPropertyState.Closed),
  ]) {
    data.properties.set('label', property);
    expect(member('JSON', 'stringify', data)).toMatchObject(open);
  }
  const sparse = new EvaluationArrayValue([new EvaluationArrayElement(number(7), null, [], 2)], null, EvaluationArrayShape.exact(4));
  expect(member('JSON', 'stringify', sparse)).toMatchObject(value('[null,null,7,null]'));
  sparse.markUnknownExtent([]);
  expect(member('JSON', 'stringify', sparse)).toMatchObject(open);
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

test('RegExp literals, constructors and calls produce comparable sources or an open result', () => {
  const read = evaluate(`
    const postal = new RegExp("a/b", "mi");
    const lookup = postal.source;
    const mode = postal.flags;
    const blank = RegExp("").source;
    const inherit = new RegExp(postal).flags;
    const replace = RegExp(postal, "g").flags;
    const invalid = RegExp("[");
    const invalidMode = new RegExp("a", "ii");
  `);
  expect(read('lookup')).toMatchObject({ value: /a\/b/.source });
  expect(read('mode')).toMatchObject({ value: 'im' });
  expect(read('blank')).toMatchObject({ value: '(?:)' });
  expect(read('inherit')).toMatchObject({ value: 'im' });
  expect(read('replace')).toMatchObject({ value: 'g' });
  expect(read('invalid')).toMatchObject({ kind: 'unknown' });
  expect(read('invalidMode')).toMatchObject({ kind: 'unknown' });
  for (const invoke of [evaluateStaticGlobalCall, evaluateStaticGlobalConstructor]) {
    expect(invoke('RegExp', [text('a/b'), text('mi')])).toMatchObject({
      kind: 'value', value: { pattern: /a\/b/.source, flags: 'im' },
    });
    expect(invoke('RegExp', [])).toMatchObject({ kind: 'value', value: { pattern: '(?:)', flags: '' } });
    for (const args of [[unknown], [text('x'), unknown], [text('x'), text('gg')], [text('[')]]) {
      expect(invoke('RegExp', args)).toMatchObject(open);
    }
  }
});

test('substring, padding, searching and indexing keep method-specific optional-argument semantics', () => {
  const read = evaluate(`
    const address = '/tenant/42';
    const prefix = address.startsWith("tenant", 1);
    const suffix = address.endsWith("tenant", 7);
    const includes = address.includes("tenant", 3);
    const defaultEnd = address.endsWith("42", undefined);
    const key = address.substring(8, undefined);
    const padded = key.padStart(4, undefined);
    const char = key.charAt(-1);
    const code = key.charCodeAt(-1);
    const last = key.at(-1);
    const missing = key.at(3);
    const reversed = key.substring(1, 0);
    const caption = key.padEnd(3, '!');
    const empty = key.repeat();
    const tooMuch = key.repeat(1001);
    const invalid = key.repeat(-1);
  `);
  for (const [name, expected] of Object.entries({
    prefix: true, suffix: true, includes: false, defaultEnd: true, key: '42', padded: '  42',
    char: '', code: NaN, last: '2', reversed: '4', caption: '42!', empty: '',
  })) expect(read(name), name).toMatchObject({ value: expected });
  expect(read('missing')).toMatchObject({ kind: 'undefined' });
  expect(read('tooMuch')).toMatchObject({ kind: 'unknown' });
  expect(read('invalid')).toMatchObject({ kind: 'unknown' });
});

test('locale-sensitive sorting does not fall back to the default order when options are supplied', () => {
  const read = evaluate(`
    const numeric = '9'.localeCompare('10', 'en', { numeric: true });
    const withLocale = 'ä'.localeCompare('z', 'sv');
    const withOptions = 'a'.localeCompare('A', undefined, { sensitivity: 'base' });
    const exact = 'SKU'.localeCompare('SKU');
    const defaults = 'SKU'.localeCompare('SKU', undefined, undefined);
  `);
  for (const name of ['numeric', 'withLocale', 'withOptions']) {
    expect(read(name), name).toMatchObject({ kind: 'unknown', reason: expect.stringContaining('collation') });
  }
  expect(read('exact')).toMatchObject({ value: 0 });
  expect(read('defaults')).toMatchObject({ value: 0 });
});

test('string replacement keeps substitution syntax; splits keep absent captures and unsigned limits', () => {
  const read = evaluate(`
    const all = 'item,part'.replaceAll(',', '[$&]');
    const edges = 'ab'.replaceAll('', '+');
    const regex = 'p1,p2'.replaceAll(/p(\\d)/g, 'q$1');
    const invalid = 'p1,p2'.replaceAll(/p(\\d)/, 'q$1');
    const split = 'a,b|c'.split(/(,)|(\\|)/);
    const end = 'a,b'.split(',', -1);
    const defaultLimit = 'a,b'.split(',', undefined);
    const none = 'a,b'.split(undefined, 0);
  `);
  expect(read('all')).toMatchObject({ value: 'item[,]part' });
  expect(read('edges')).toMatchObject({ value: '+a+b+' });
  expect(read('regex')).toMatchObject({ value: 'q1,q2' });
  expect(read('invalid')).toMatchObject({ kind: 'unknown' });
  for (const [key, expected] of [
    ['end', ['a', 'b']], ['defaultLimit', ['a', 'b']], ['none', []],
    ['split', ['a', ',', undefined, 'b', undefined, '|', 'c']],
  ] as const) {
    const result = read(key);
    if (result?.kind !== 'array') throw new Error('expected ' + key + ' to resolve to an array');
    expect(result.elements.map(element => element.value), key).toMatchObject(
      expected.map(token => token === undefined ? { kind: 'undefined' } : { kind: 'string', value: token }),
    );
  }
});

test('iteration limits apply to logical positions, before holes become undefined elements', () => {
  const sparse = new EvaluationArrayValue([new EvaluationArrayElement(text('end'), null, [], 2)], null,
    EvaluationArrayShape.exact(3));
  const small = evaluationIteratorProjection(sparse, null, 3)!;
  expect(small.shape.hasExactPositions).toBe(true);
  expect(small.elements.map(item => item.value)).toEqual([EvaluationUndefined, EvaluationUndefined, text('end')]);
  const large = evaluationIteratorProjection(sparse, null, 2)!;
  expect(large.elements).toHaveLength(0);
  expect(large.shape.exactLength).toBe(3);
  expect(large.shape.hasExactPositions).toBe(false);
  expect(evaluationIteratorProjection(text('🛒a'), null, 2)?.elements.map(item => item.value))
    .toEqual([text('🛒'), text('a')]);
  expect(evaluationIteratorProjection(text('🛒ab'), null, 2)).toMatchObject({
    elements: [], shape: { exactLength: 3, hasExactElements: false },
  });
  const source = ts.createSourceFile('order.ts', `
    const orders = Array(3);
    const spread = ['before', ...orders, 'after'];
    const passed = Math.max(...orders);
    const copy = Array.from(orders);
    const unique = new Set(orders);
    const lookup = new Map(orders);
    const labels = Object.fromEntries(orders);
    const initials = Array.from('🛒a', (item, i) => item + i);
    const blank = Array.from(Array(2), undefined);
  `, ts.ScriptTarget.Latest, true);
  const limited = new StaticEvaluationPolicy([], { ...DefaultStaticEvaluationGuardrails, maxLoopIterations: 2 });
  const { environment } = new StaticEvaluator(limited).evaluateSourceFile(source);
  const spread = environment.readValue('spread');
  if (spread?.kind !== 'array') throw new Error('expected retained array shape');
  expect(spread.exactLength).toBe(5);
  expect(spread.mayHaveUnknownElements).toBe(true);
  expect(spread.elements).toMatchObject([
    { runtimeIndex: null, value: { value: 'before' } }, { runtimeIndex: null, value: { value: 'after' } },
  ]);
  for (const key of ['passed', 'copy', 'unique', 'lookup', 'labels']) {
    expect(environment.readValue(key), key).toMatchObject({ kind: 'unknown' });
  }
  expect(environment.readValue('initials')).toMatchObject({
    elements: [{ value: { value: '🛒0' } }, { value: { value: 'a1' } }],
  });
  expect(environment.readValue('blank')).toMatchObject({
    elements: [{ value: { kind: 'undefined' } }, { value: { kind: 'undefined' } }],
  });
});

test('binding constructors preserve duplicate-key order, holes, property enumeration and missing entries', () => {
  function known(result: ReturnType<typeof member>) {
    if (result?.kind !== 'value') throw new Error('expected a closed value');
    return result.value;
  }
  const items = (...values: EvaluationValue[]) => known(member('Array', 'of', ...values));
  const pairs = items(items(text('sku'), number(2)), items(text('price')), items(text('sku'), number(5)));
  const lookup = known(evaluateStaticGlobalConstructor('Map', [pairs]));
  const tags = known(evaluateStaticGlobalConstructor('Set', [text('🛒a🛒')]));
  for (const iterable of [lookup, tags]) {
    expect(evaluationIteratorProjection(iterable, null, 1)).toMatchObject({
      elements: [], shape: { exactLength: 2, hasExactElements: false },
    });
  }
  const encode = (input: EvaluationValue) => member('JSON', 'stringify', input);
  expect(encode(known(member('Array', 'from', lookup)))).toMatchObject(value('[["sku",5],["price",null]]'));
  expect(encode(known(member('Array', 'from', tags, EvaluationUndefined)))).toMatchObject(value('["🛒","a"]'));
  expect(evaluateStaticGlobalConstructor('Map', [items(number(3))])).toMatchObject(open);
  for (const name of ['Map', 'Set']) {
    expect(evaluateStaticGlobalConstructor(name, [new EvaluationNullValue()])).toMatchObject({ value: { exactSize: 0 } });
    expect(evaluateStaticGlobalConstructor(name, [unknown])).toMatchObject(open);
  }
  const record = known(member('JSON', 'parse', text('{"label":"L","4":true}')));
  expect(known(evaluateStaticGlobalConstructor('Object', [record]))).toBe(record);
  expect(encode(known(member('Object', 'keys', record)))).toMatchObject(value('["4","label"]'));
  expect(encode(known(member('Object', 'values', record)))).toMatchObject(value('[true,"L"]'));
  expect(encode(known(member('Object', 'entries', record)))).toMatchObject(value('[["4",true],["label","L"]]'));
  const holes = known(evaluateStaticGlobalCall('Array', [number(3)]));
  expect(encode(known(member('Object', 'keys', holes)))).toMatchObject(value('[]'));
  expect(encode(known(member('Array', 'from', holes)))).toMatchObject(value('[null,null,null]'));
  expect(evaluateStaticGlobalConstructor('Array', [number(2.5)])).toMatchObject(open);
  expect(evaluateStaticGlobalConstructor('Array', [unknown])).toMatchObject(open);
  expect(member('Array', 'from', holes, unknown)).toMatchObject(open);
  const over = known(evaluateStaticGlobalCall('Array', [number(DefaultStaticEvaluationGuardrails.maxLoopIterations + 1)]));
  expect(member('Array', 'from', over)).toMatchObject(open);
  for (const name of ['Map', 'Set']) expect(evaluateStaticGlobalConstructor(name, [over])).toMatchObject(open);
});

test('type tags distinguish collections from their input arrays without calling application toString', () => {
  const read = evaluate(`
    const date = new Date(0);
    const row = { toString() { return 'wrong'; } };
    const regular = /id/;
    const fromApi = Promise.resolve(3);
    class Widget {}
    const widget = new Widget();
    const getId = () => 'A';
    const ids = Array("A");
    const cache = new Map();
    const rare = new WeakMap();
    const uniques = new Set(ids);
    const active = new WeakSet();
    const missing = undefined, empty = null, count = 2, price = 3n, name = "A", ready = true;
  `);
  const tagger = new EvaluationBoundaryValue(EvaluationBoundaryKind.HostEnvironment, 'Object.prototype.toString');
  for (const [name, tag] of Object.entries({
    date: 'Date', row: 'Object', regular: 'RegExp', fromApi: 'Promise', Widget: 'Function',
    widget: 'Object', getId: 'Function', ids: 'Array', cache: 'Map', rare: 'WeakMap', uniques: 'Set',
    active: 'WeakSet', missing: 'Undefined', empty: 'Null', count: 'Number', price: 'BigInt', name: 'String', ready: 'Boolean',
  })) {
    const item = read(name);
    if (!item) throw new Error('missing ' + name);
    expect(evaluateStaticGlobalMemberCall(tagger, 'call', [item]), name).toMatchObject(value('[object ' + tag + ']'));
  }
  expect(evaluateStaticGlobalMemberCall(tagger, 'call', [unknown])).toMatchObject(open);
  expect(evaluateStaticGlobalMemberCall(text('Object.prototype.toString'), 'call', [number(3)])).toBeNull();
  expect(evaluateStaticGlobalConstructor('Object', [])).toMatchObject({ kind: 'value', value: { kind: 'object' } });
  expect(evaluateStaticGlobalConstructor('Object', [number(3)])).toMatchObject(open);
  expect(evaluateStaticGlobalConstructor('String', [number(3)])).toMatchObject(open);
  expect(evaluateStaticGlobalCall('Map', [])).toMatchObject(open);
  expect(evaluateStaticGlobalCall('JSON', [])).toMatchObject(open);
  expect(member('Array', 'from', unknown)).toMatchObject(open);
  expect(evaluateStaticGlobalCall('Array', [text('3')])).toMatchObject({ kind: 'value', value: {
    elements: [{ value: { value: '3' } }],
  } });
});
