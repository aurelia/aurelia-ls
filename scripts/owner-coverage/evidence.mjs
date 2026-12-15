import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Use the reporting provider's own counter semantics, not a second line counter.
const requireV8 = createRequire(createRequire(import.meta.url).resolve('@vitest/coverage-v8/package.json'));
const { createFileCoverage } = requireV8('istanbul-lib-coverage');
const count = n => Number.isSafeInteger(n) && n >= 0;

// Vitest supplies the prefix length from moduleExecutionInfo for code evaluated
// through Vite. External modules and missing entries get zero. Their V8 ranges
// describe native bytes, not the transformed text the Vitest reporter maps.
export function hasViteWrapper({ startOffset, scriptLength }) {
  return count(startOffset) && count(scriptLength) && startOffset > 0 && startOffset < scriptLength;
}

// A test filter, a script in the V8 session and a source after remapping are
// independent facts. None of the three proves one of the others.
export function checkTests(root, selection, report) {
  const { test, name, stdio } = selection;
  assert.equal(report.testResults.length, 1, 'Expected exactly one test file');
  const [file] = report.testResults;
  assert.equal(file.name.replaceAll('\\', '/'), path.resolve(root, test).replaceAll('\\', '/'), 'Wrong test file');
  const rows = file.assertionResults;
  assert(report.success && file.status === 'passed' && report.numFailedTests === 0
    && report.numFailedTestSuites === 0 && report.numPassedTestSuites > 0
    && report.numTotalTestSuites === report.numPassedTestSuites + report.numPendingTestSuites,
  'Vitest did not pass');
  assert(rows.every(row => ['passed', 'skipped', 'todo'].includes(row.status)
    && row.fullName && !row.failureMessages.length), 'Failed, incomplete or unnamed test');
  const passed = rows.filter(row => row.status === 'passed').map(row => row.fullName);
  assert.equal(report.numTotalTests, rows.length, 'Test inventory mismatch');
  assert.equal(report.numPendingTests, rows.filter(row => row.status === 'skipped').length, 'Skipped test mismatch');
  assert.equal(report.numTodoTests, rows.filter(row => row.status === 'todo').length, 'Todo test mismatch');
  assert(passed.length && report.numPassedTests === passed.length, 'No completed tests or inconsistent test count');
  if (name) {
    const matches = rows.filter(row => row.fullName.includes(name));
    assert(matches.length === 1 && passed.length === 1 && matches[0].status === 'passed',
      'Expected one passed test for the literal --name fragment');
  }
  if (stdio) assert.equal(report.numTotalTests, 1, 'Expected only the diagnostic lifecycle');
  return { passed, notRun: report.numTotalTests - passed.length };
}

function checkCounters(source, file, summary, functions) {
  const lines = readFileSync(source, 'utf8').split(/\r?\n/u);
  function range({ start, end }) {
    for (const point of [start, end]) {
      assert(count(point.line) && point.line > 0 && point.line <= lines.length, 'Invalid remapped line');
      // Istanbul serializes an open end column (Infinity) as null.
      if (point === end && point.column === null) continue;
      assert(count(point.column) && point.column <= lines[point.line - 1].length, 'Invalid remapped column');
    }
    assert(start.line < end.line || (start.line === end.line
      && (end.column === null || start.column <= end.column)), 'Reversed remapped range');
    return [start.line, start.column, end.line, end.column].join(':');
  }
  for (const [map, hits] of [[file.statementMap, file.s], [file.fnMap, file.f], [file.branchMap, file.b]]) {
    const seen = new Set();
    assert.deepEqual(Object.keys(map), Object.keys(hits), 'Counter inventory mismatch');
    for (const [id, row] of Object.entries(map)) {
      const location = range(row.loc ?? row);
      assert(!seen.has(location), 'Duplicate remapped range: ' + location);
      seen.add(location);
      if (map === file.fnMap) range(row.decl);
      if (map === file.branchMap) {
        assert(Array.isArray(hits[id]) && hits[id].every(count)
          && hits[id].length === row.locations.length, 'Invalid branch counters');
        for (const arm of row.locations) {
          // A missing else has a counter, but no source coordinates.
          if (row.type === 'if' && !Object.keys(arm.start).length && !Object.keys(arm.end).length) continue;
          range(arm);
        }
      } else assert(count(hits[id]), 'Invalid execution count');
    }
  }
  // Only reconcile unique names shared by both layers. Vite wrappers and many
  // class methods are anonymous after mapping; their raw offsets aren't TS spans.
  const raw = Map.groupBy(functions, f => f.name);
  const mapped = Map.groupBy(Object.keys(file.fnMap), id => file.fnMap[id].name);
  for (const [name, ids] of mapped) {
    const matches = raw.get(name);
    if (ids.length === 1 && matches?.length === 1) {
      assert.equal(file.f[ids[0]], matches[0].count, 'Raw and mapped calls disagree for ' + name);
    }
  }
  const counts = {};
  const measured = createFileCoverage(file).toSummary().toJSON();
  for (const kind of ['lines', 'functions', 'branches', 'statements']) {
    assert.deepEqual(summary[source][kind], measured[kind], 'Summary mismatch: ' + kind);
    assert.deepEqual(summary.total[kind], measured[kind], 'Total mismatch: ' + kind);
    const { covered, total } = measured[kind];
    counts[kind] = { covered, total };
  }
  assert(counts.statements.total > 0, 'Owner unmeasured: no remapped statements');
  return counts;
}

export function checkExecution(root, selection, owner, launch, worker, execution, summary, coverageMap) {
  assert(launch.status === 0 && launch.signal === null, 'Vitest exited unsuccessfully');
  assert(Number.isSafeInteger(launch.pid) && launch.pid > 0 && Number.isSafeInteger(worker.pid)
    && worker.pid > 0 && worker.pid !== launch.pid && worker.parent === launch.pid
    && execution.pid === launch.pid, 'Wrong runner / worker identity');
  assert.deepEqual(execution.tests, [selection.test], 'Wrong coverage suite');
  const keys = Object.keys(summary).filter(key => key !== 'total');
  assert(Array.isArray(execution.scripts), 'Missing V8 script inventory');
  if (selection.stdio) {
    assert(!execution.scripts.length && !keys.length && !Object.keys(coverageMap).length,
      'Unexpected Vitest worker coverage in the separate stdio sample');
    for (const field of ['lines', 'functions', 'branches', 'statements']) {
      assert(summary.total[field].covered === 0 && summary.total[field].total === 0, 'Unexpected worker totals');
    }
    return { pid: worker.pid, status: 'not-observed' };
  }

  assert.equal(execution.scripts.length, 1, 'Owner unmeasured: missing or ambiguous V8 scripts');
  const [observed] = execution.scripts;
  const { url, functions } = observed;
  const script = [owner.source, owner.emitted].find(f => pathToFileURL(path.resolve(root, f)).href === url);
  assert(script, 'Wrong coverage script URL');
  assert(hasViteWrapper(observed), 'Owner unmeasured: no valid Vite wrapper offset; native worker loads are unsupported');
  assert(functions.every(f => typeof f.name === 'string' && count(f.count))
    && functions.some(f => f.count > 0), 'No valid executed V8 function');
  const source = path.resolve(root, owner.source);
  assert.deepEqual(keys, [source], 'Missing or extra remapped summary owner');
  assert.deepEqual(Object.keys(coverageMap), [source], 'Missing or extra remapped coverage owner');
  assert.equal(coverageMap[source].path, source, 'Wrong remapped path');
  const counts = checkCounters(source, coverageMap[source], summary, functions);
  // Use V8's own names, not generated method labels or raw offsets into Vite wrappers.
  const witnesses = [];
  for (const [kind, names] of [['hit', selection.hit], ['miss', selection.miss]]) {
    for (const name of names) {
      const matches = functions.filter(f => f.name === name);
      assert.equal(matches.length, 1, 'Missing or ambiguous V8 function: ' + name);
      const [{ count }] = matches;
      assert(kind === 'hit' ? count > 0 : count === 0, 'Expected ' + kind + ' for ' + name + ', saw ' + count);
      witnesses.push({ kind, name, count });
    }
  }
  return { pid: worker.pid, status: 'observed', script, counts, witnesses };
}
