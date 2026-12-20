import { readFileSync } from 'node:fs';

// The matrix schema owns the spelling of the runner's predicates. Fields, equals,
// catalog and query options remain open maps owned by individual query products.
const { $defs } = JSON.parse(readFileSync(new URL(
  '../semantic-conformance/schema.semantic-conformance-matrix.v1.json',
  import.meta.url,
), 'utf8'));

function checkKeys(object, definition, location) {
  if (object == null || typeof object !== 'object' || Array.isArray(object)) {
    throw new Error(`${location} must be an object.`);
  }
  for (const [key, value] of Object.entries(object)) {
    const properties = $defs[definition].properties;
    if (!Object.hasOwn(properties, key)) {
      throw new Error(`${location}: unknown ${definition} key '${key}'.`);
    }
    const { type, minLength = 0 } = properties[key];
    if (value == null
      || (type === 'boolean' && typeof value !== 'boolean')
      || (type === 'string' && (typeof value !== 'string' || value.length < minLength))
      || (type === 'object' && (typeof value !== 'object' || Array.isArray(value)))
      || (type === 'array' && !Array.isArray(value))) {
      throw new Error(`${location}.${key} has an invalid value.`);
    }
  }
}

export function validateQueryExpectation(expectation, location) {
  checkKeys(expectation, 'queryExpectation', location);
  if (expectation.query != null) {
    checkKeys(expectation.query, 'querySpec', `${location}.query`);
  }
  for (const [index, row] of (expectation.rows ?? []).entries()) {
    const path = `${location}.rows[${index}]`;
    checkKeys(row, 'rowExpectation', path);
    if (row.count != null && (!Number.isSafeInteger(row.count) || row.count < 0)) {
      throw new Error(`${path}.count must be a nonnegative integer.`);
    }
    if (row.atLeast != null && (!Number.isSafeInteger(row.atLeast) || row.atLeast < 1)) {
      throw new Error(`${path}.atLeast must be a positive integer.`);
    }
    if (row.sourceField != null && row.source == null && row.sourceText == null) {
      throw new Error(`${path}.sourceField requires source or sourceText.`);
    }
    if (row.sameDefinitionInWorlds && ((expectation.query?.kind ?? expectation.kind) !== 'resource-visibility'
      || expectation.query?.options?.detail !== 'handles' || expectation.query?.fetchAllPages === false)) {
      throw new Error(`${path}.sameDefinitionInWorlds requires resource-visibility with handles across all pages.`);
    }
  }
}

// A rowPath of "value" selects the answer payload itself. Its fields and
// sourceField are relative to that payload, unlike fields on individual items
// selected by "value.rows" or "value.candidates".
function comparedPaths(expectation) {
  const paths = Object.keys(expectation.equals ?? {});
  for (const row of expectation.rows ?? []) {
    if (row.rowPath !== 'value') continue;
    for (const field of Object.keys(row.fields ?? {})) {
      paths.push(field === '' ? 'value' : `value.${field}`);
    }
    if (row.sourceField != null) paths.push(`value.${row.sourceField}`);
  }
  return paths;
}

const wholeValue = key => key === '' || key === 'value';
const collectionLength = key => key === 'value.rows.length' || key === 'value.candidates.length';

// Exact counts (including zero) and absence need the entire collection unless
// the matrix deliberately scopes the check to a single transport page.
export function needsAllPages(expectation) {
  return expectation.query?.fetchAllPages ?? (
    (expectation.rows ?? []).some(row =>
      row.absent === true || row.count != null || row.sameDefinitionInWorlds || collectionLength(row.rowPath))
    || comparedPaths(expectation).some(key =>
      wholeValue(key) || collectionLength(key) || key === 'value.rows' || key === 'value.candidates')
  );
}

// These are defects in the evidence, not semantic disagreements eligible for the gap ledger.
export class ConformanceEvidenceError extends Error {}

// App diagnostic groups are computed over each page, not returned as a page of
// groups. Joining raw rows does not recreate groups split at a page boundary.
export function checkPresentationScope(answer, expectation) {
  if (expectation.query?.fetchAllPages === false) return;
  const presentation = key => key === 'value.presentation' || key?.startsWith('value.presentation.');
  if (!comparedPaths(expectation).some(key => wholeValue(key) || presentation(key))
    && !(expectation.rows ?? []).some(row => presentation(row.rowPath))) return;
  if (answer.value?.presentation?.complete !== true || answer.page?.exhausted !== true || answer.page.cursor != null) {
    throw new ConformanceEvidenceError(
      'Diagnostic presentation requires all raw rows on one page. Use fetchAllPages: false only for page-local checks.',
    );
  }
}

export function valuesAtPath(answer, pathExpression) {
  let values = [answer];
  for (const rawSegment of pathExpression.split('.')) {
    const flatten = rawSegment.endsWith('[]');
    const segment = flatten ? rawSegment.slice(0, -2) : rawSegment;
    // An empty collection may yield no descendants. A nonempty population
    // with no such field is not evidence that a forbidden row is absent.
    if (values.length > 0 && !values.some(item => item != null && Object.hasOwn(item, segment))) {
      throw new ConformanceEvidenceError(`Unknown rowPath '${pathExpression}' at '${segment}'.`);
    }
    values = values.flatMap(item => {
      const next = item?.[segment];
      if (next == null) return [];
      if (!flatten) return [next];
      if (!Array.isArray(next)) {
        throw new ConformanceEvidenceError(`Expected an array at '${rawSegment}' in '${pathExpression}'.`);
      }
      return next;
    });
  }
  return values.flat();
}

export async function collectAssertionPages(runtime, query, first) {
  const key = query.kind === 'template-completions' ? 'candidates' : 'rows';
  const fail = reason => {
    throw new ConformanceEvidenceError(`${query.kind} cannot establish a query-wide result: ${reason}.`);
  };
  if (query.page?.cursor != null) fail('cannot begin at a continuation cursor');

  // An absent reference target has no selected collection to page. That is
  // distinct from a lost page envelope for a selected collection.
  if (query.kind === 'template-references' && first?.result === 'answered' && first.selection === 'absent'
    && first.page == null && Array.isArray(first.value?.rows) && first.value.rows.length === 0) {
    return first;
  }
  const total = first?.page?.totalRows;
  if (!Number.isSafeInteger(total) || total < 0) fail('missing page or invalid totalRows');
  const seen = new Set();
  const rows = [];
  let cursor = null;
  let answer = first;
  while (true) {
    const page = answer?.page;
    if (answer?.result !== 'answered' || page == null || page.cursorProblem != null) fail('invalid page response');
    if (answer.analysisBasis?.revision !== first.analysisBasis?.revision
      || answer.coverage !== first.coverage || answer.selection !== first.selection) fail('answer basis changed');
    if (page.cursor !== cursor || page.totalRows !== total) fail('cursor or totalRows changed');
    const items = answer.value?.[key];
    if (!Array.isArray(items) || items.some(item => item == null) || items.length !== page.returnedRows
      || !Number.isSafeInteger(page.size) || page.size < items.length) fail(`invalid value.${key} or page size/count`);
    if (typeof page.exhausted !== 'boolean' || rows.length + items.length > total
      || page.exhausted !== (rows.length + items.length === total)) fail('exhaustion disagrees with totalRows');
    if (page.exhausted) {
      if (page.nextCursor !== null) fail('unexpected continuation after exhaustion');
      if (cursor === null) return first;
      // Only the paged collection is a union. Retain the original answer for
      // unpaged siblings and transport observations, never a fabricated final page.
      return { ...first, value: { ...first.value, [key]: rows.concat(items) } };
    }
    if (items.length === 0) fail('no progress');
    cursor = page.nextCursor;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) fail('lost or repeated continuation cursor');
    seen.add(cursor);
    for (const item of items) rows.push(item);
    answer = await runtime.answerAppQuery({ ...query, page: { ...query.page, cursor } });
  }
}
