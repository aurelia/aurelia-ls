import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { valuesAtPath } from './semantic-conformance-expectations.mjs';
import { authoredSourceSpanForSpec } from './semantic-conformance-source-locus.mjs';

// Evaluate the actual matrix predicates independently of runtime creation, paging
// and cache state. The caller supplies the same source reader used for the query.
export function assertQueryAnswer(answer, expectation, context, label, failures, notes) {
  expectAnswer(answer, expectation.results ?? ['answered'], label, failures);
  if (expectation.coverage != null) {
    expectEqual(answer.coverage, expectation.coverage, `${label} coverage`, failures);
  }
  for (const [pathExpression, expectedValue] of Object.entries(expectation.equals ?? {})) {
    expectEqual(valueAtPath(answer, pathExpression), expectedValue, `${label} ${pathExpression}`, failures);
  }
  for (const rowExpectation of expectation.rows ?? []) {
    assertRowsExpectation(answer, rowExpectation, context, label, failures, notes);
  }
}

function assertRowsExpectation(answer, rowExpectation, context, label, failures, notes) {
  const rows = valuesAtPath(answer, rowExpectation.rowPath ?? 'value.rows');
  const matched = rows.filter((row) => rowMatchesExpectation(row, rowExpectation, context));
  if (rowExpectation.count != null) {
    expectEqual(matched.length, rowExpectation.count, `${label} ${rowExpectation.rowPath ?? 'value.rows'} match count`, failures);
  }
  if (rowExpectation.atLeast != null) {
    expect(
      matched.length >= rowExpectation.atLeast,
      `${label} expected at least ${rowExpectation.atLeast} matching row(s), got ${matched.length}.`,
      failures,
    );
  }
  if (rowExpectation.absent === true) {
    expectEqual(matched.length, 0, `${label} absent row count`, failures);
  }
  if (rowExpectation.count == null && rowExpectation.atLeast == null && rowExpectation.absent !== true) {
    expect(matched.length > 0, `${label} expected a matching row for ${rowExpectationLabel(rowExpectation, context)}.`, failures);
  }
  if (rowExpectation.oldTextMatchesSource === true) {
    for (const row of matched) {
      expectOldTextMatchesSource(row, context, failures);
    }
  }
  if (rowExpectation.sameDefinitionInWorlds) {
    const worlds = compilerWorldLabels(context);
    const witness = `${label} ${rowExpectationLabel(rowExpectation, context)}`;
    expectEqual(matched.map(row => row.compilerWorld).sort(), worlds, `${witness} compiler worlds`, failures);
    for (const [field, count] of [['compilerWorldProductHandle', worlds.length], ['definitionProductHandle', 1]]) {
      const handles = matched.map(row => row.handles?.[field]);
      expect(handles.every(handle => typeof handle === 'string' && handle.length > 0) && new Set(handles).size === count,
        `${witness} expected ${count} distinct ${field} value(s).`, failures);
    }
  }
  if (rowExpectation.note === true && matched.length > 0) {
    notes.push(`${label}: ${matched.length} row(s) matched ${rowExpectationLabel(rowExpectation, context)}`);
  }
}

function rowMatchesExpectation(row, rowExpectation, context) {
  if (row == null) {
    return false;
  }
  for (const [pathExpression, expectedValue] of Object.entries(rowExpectation.fields ?? {})) {
    if (!isDeepStrictEqual(valueAtPath(row, pathExpression), expectedValue)) {
      return false;
    }
  }
  if (rowExpectation.source != null) {
    const sourceField = rowExpectation.sourceField ?? 'source';
    const source = valueAtPath(row, sourceField);
    const span = spanForSpec(context, rowExpectation.source);
    if (!sourceMatches(source, context.fixtureRoot, span)) {
      return false;
    }
  }
  if (rowExpectation.sourceText != null) {
    const sourceField = rowExpectation.sourceField ?? 'source';
    const source = valueAtPath(row, sourceField);
    if (source == null || source.path == null || source.start == null || source.end == null) {
      return false;
    }
    const sourcePath = path.isAbsolute(source.path) ? source.path : path.join(context.fixtureRoot, source.path);
    if (context.sourceTextFor(sourcePath).slice(source.start, source.end) !== rowExpectation.sourceText) {
      return false;
    }
  }
  return true;
}

function rowExpectationLabel(rowExpectation, context) {
  const fields = Object.entries(rowExpectation.fields ?? {})
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(', ');
  if (rowExpectation.source == null) {
    return fields || '<any row>';
  }
  const span = spanForSpec(context, rowExpectation.source);
  return [fields, spanLabel(span)].filter(Boolean).join(' at ');
}

// Match the authored scope owners without pinning offsets or opaque product IDs.
export function compilerWorldLabels(context) {
  const entries = Object.entries(context.compilerWorlds ?? {});
  if (entries.length < 2 || Array.isArray(context.compilerWorlds)) {
    throw new Error('sameDefinitionInWorlds requires compilerWorlds with at least two authored scope owners.');
  }
  return entries.map(([kind, spec]) => `${kind} ${spanLabel(spanForSpec(context, spec))}`).sort();
}

export function spanForSpec({ fixtureRoot, relativeSourceFile, sourceTextFor }, spec) {
  const sourceFile = spec.sourceFile ?? relativeSourceFile;
  const sourceText = sourceTextFor(absoluteFixturePath(fixtureRoot, sourceFile));
  return authoredSourceSpanForSpec(sourceFile, sourceText, spec);
}

export function absoluteFixturePath(fixtureRoot, sourceFile) {
  return path.isAbsolute(sourceFile) ? sourceFile : path.join(fixtureRoot, sourceFile);
}

export function expectAnswer(answer, allowedResults, label, failures) {
  expect(allowedResults.includes(answer.result), `${label} result should be ${allowedResults.join('/')} but was ${answer.result}: ${answer.summary}`, failures);
}

export function sourceMatches(source, fixtureRoot, span) {
  if (source == null || source.start !== span.start || source.end !== span.end) {
    return false;
  }
  if (span.path == null) {
    return true;
  }
  return relativeSourcePath(source, fixtureRoot) === span.path;
}

export function relativeSourcePath(source, fixtureRoot) {
  if (source?.path == null) {
    return null;
  }
  const sourcePath = path.isAbsolute(source.path)
    ? source.path
    : path.join(fixtureRoot, source.path);
  return path.relative(fixtureRoot, sourcePath).replace(/\\/g, '/');
}

export function spanLabel(span) {
  return `${span.path ?? '<source>'}@${span.start}..${span.end}`;
}

export function expectOldTextMatchesSource(edit, { fixtureRoot, sourceTextFor }, failures) {
  const source = edit?.source;
  if (typeof source?.path !== 'string' || !source.path || typeof edit.oldText !== 'string') {
    failures.push('Edit requires a source file and oldText, including empty string insertions.');
    return;
  }
  const { start, end } = source;
  const label = `oldText validation for ${relativeSourcePath(source, fixtureRoot)}@${start}..${end}`;
  const text = sourceTextFor(absoluteFixturePath(fixtureRoot, source.path));
  // String.slice silently clamps invalid ranges and accepts negative offsets.
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || end > text.length) {
    failures.push(`${label}: invalid source range.`);
    return;
  }
  expectEqual(text.slice(start, end), edit.oldText, label, failures);
}

export function expectEqual(actual, expected, label, failures) {
  expect(isDeepStrictEqual(actual, expected), `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}.`, failures);
}

export function valueAtPath(value, pathExpression) {
  if (pathExpression == null || pathExpression === '') {
    return value;
  }
  let current = value;
  for (const segment of pathExpression.split('.')) {
    if (current == null) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

export function expect(condition, message, failures) {
  if (!condition) {
    failures.push(message);
  }
}
