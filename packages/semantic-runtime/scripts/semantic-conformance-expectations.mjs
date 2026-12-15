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
  }
}
