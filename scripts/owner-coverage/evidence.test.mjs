import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkExecution, checkTests } from './evidence.mjs';
import { optionsFor } from './run.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const owner = {
  source: 'packages/language-server/src/handlers/diagnostics.ts',
  emitted: 'packages/language-server/out/handlers/diagnostics.js',
};
const suite = 'packages/language-server/test/unit/diagnostics.test.ts';
const args = ['--test', suite, '--owner', owner.source, '--hit', 'called', '--miss', 'untouched'];
const { selection } = optionsFor(args);

test('one owner and suite or one bounded stdio sample, never a partial selector list', () => {
  for (const extra of [['--test', 'missing'], ['--owner', 'other'], ['--out', ' '],
    ['--name', ''], ['--stdio'], ['--miss', 'called'], ['--verify', 'somewhere'], ['--unknown']]) {
    assert.throws(() => optionsFor([...args, ...extra]));
  }
  assert.throws(() => optionsFor(['--test', suite]));
  assert.throws(() => optionsFor([]));
  assert.deepEqual(optionsFor(['--', ...args]), optionsFor(args));
  assert.deepEqual(optionsFor([...args, '--hit', 'other']).selection.hit, ['called', 'other']);
  assert.equal(optionsFor(['--stdio']).selection.owner, owner.source);
});

test('reconciles file, title and actual passed, skipped and failed tests', () => {
  const file = {
    name: path.resolve(root, suite), status: 'passed',
    assertionResults: [
      { fullName: 'case [1]', status: 'passed', failureMessages: [] },
      { fullName: 'case [2]', status: 'skipped', failureMessages: [] },
    ],
  };
  const report = {
    testResults: [file], success: true, numTotalTestSuites: 1, numFailedTestSuites: 0,
    numPassedTestSuites: 1, numPendingTestSuites: 0, numTotalTests: 2, numPassedTests: 1,
    numFailedTests: 0, numPendingTests: 1, numTodoTests: 0,
  };
  const check = (name, overrides) => checkTests(root, { ...selection, name }, { ...report, ...overrides });
  assert.deepEqual(check('[1]'), { passed: ['case [1]'], notRun: 1 });
  for (const name of ['missing', '[2]', 'case']) assert.throws(() => check(name), /literal/);
  assert.throws(() => check(null, { testResults: [file, file] }), /one test file/);
  assert.throws(() => check(null, { numPendingTests: 0 }), /Skipped/);
  assert.throws(() => check(null, { numFailedTestSuites: 1 }), /did not pass/);
  file.assertionResults[0].status = 'failed';
  assert.throws(() => check(null), /Failed/);
});

// Synthetic counters, deliberately two distinct functions on a single source line.
const range = n => ({ start: { line: 1, column: n }, end: { line: 1, column: n + 1 } });
const tally = (covered, total) => ({ covered, total, skipped: 0, pct: total ? covered * 100 / total : 100 });
function sample() {
  const file = {
    path: path.resolve(root, owner.source),
    statementMap: { 0: range(0), 1: range(1) }, s: { 0: 1, 1: 0 },
    fnMap: { 0: { name: 'called', decl: range(0), loc: range(0) },
      1: { name: 'untouched', decl: range(1), loc: range(1) } },
    f: { 0: 1, 1: 0 }, branchMap: {}, b: {},
  };
  const counts = { lines: tally(1, 1), functions: tally(1, 2), statements: tally(1, 2), branches: tally(0, 0) };
  const summary = { total: structuredClone(counts), [file.path]: counts };
  const script = { url: pathToFileURL(file.path).href, startOffset: 27, scriptLength: 300,
    functions: [{ name: 'called', count: 1 }, { name: 'untouched', count: 0 }] };
  const execution = { tests: [suite], pid: 3, scripts: [script] };
  const check = () => checkExecution(root, selection, owner, { status: 0, signal: null, pid: 3 },
    { pid: 7, parent: 3 }, execution, summary, { [file.path]: file });
  return { check, execution, file, script, summary };
}

test('credits only one executed module before remapping; distinguishes a true zero from missing data', () => {
  const { check, execution, script } = sample();
  assert.equal(check().script, owner.source);
  script.url = pathToFileURL(path.resolve(root, owner.emitted)).href;
  assert.equal(check().script, owner.emitted);
  assert.equal(check().witnesses[1].count, 0);
  for (const scripts of [[], [script, { ...script, url: pathToFileURL(path.resolve(root, owner.source)).href }]]) {
    execution.scripts = scripts;
    assert.throws(check, /missing or ambiguous V8 scripts/);
  }
  execution.scripts = [script];
  const missing = script.functions.pop();
  assert.throws(check, /Missing or ambiguous V8 function/);
  script.functions.push(missing, missing);
  assert.throws(check, /ambiguous V8 function/);
});

test('rejects forged counters and remap entries before sealing', () => {
  for (const [mutate, error] of [
    [s => s.execution.pid++, /identity/],
    [s => s.execution.tests.push('second'), /suite/],
    [s => s.script.url += '?copy', /script URL/],
    [s => delete s.script.startOffset, /Vite wrapper/],
    [s => s.script.startOffset = 0, /Vite wrapper/],
    [s => s.script.startOffset = 1.5, /Vite wrapper/],
    [s => s.script.startOffset = s.script.scriptLength, /Vite wrapper/],
    [s => s.script.functions[0].count++, /calls disagree/],
    [s => s.summary.other = {}, /summary owner/],
    [s => delete s.file.s[0], /Counter inventory/],
    [s => s.file.f[0] = -1, /execution count/],
    [s => s.file.s[0] = 0, /Summary mismatch/],
    [s => s.file.fnMap[1].loc = range(0), /Duplicate remapped/],
    [s => s.file.statementMap[0].start.line = 99999, /Invalid remapped line/],
    [s => s.summary.total.lines.covered++, /Total mismatch/],
  ]) {
    const current = sample();
    mutate(current);
    assert.throws(current.check, error);
  }
});
