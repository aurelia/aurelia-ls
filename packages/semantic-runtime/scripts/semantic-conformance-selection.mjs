import { parseArgs } from 'node:util';

const list = { type: 'string', multiple: true, default: [] };

export function parseConformanceArgs(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true, // Legacy positional matrix path.
    options: {
      strict: { type: 'boolean' },
      matrix: list,
      'known-gaps': list,
      'aurelia-domain': list,
      subdomain: list,
      domain: list,
      capability: list,
      intent: list,
      'assertion-kind': list,
      fixture: list,
      id: list,
    },
  });
  const matrix = [...values.matrix, ...positionals];
  if (matrix.length > 1 || values['known-gaps'].length > 1) {
    throw new Error('Specify at most one semantic conformance matrix and one known-gaps file.');
  }
  for (const [option, inputs] of Object.entries({ ...values, matrix })) {
    if (Array.isArray(inputs) && inputs.some(input => !input.trim())) {
      throw new Error(`Expected a non-empty value for --${option}.`);
    }
  }
  return {
    matrix: matrix[0],
    knownGaps: values['known-gaps'][0],
    strict: values.strict === true,
    filters: {
      aureliaDomain: [...values['aurelia-domain'], ...values.subdomain],
      domainAxis: values.domain,
      capability: values.capability,
      coverageIntent: values.intent,
      assertionKind: values['assertion-kind'],
      fixture: values.fixture,
      id: values.id,
    },
  };
}

export function selectAssertions(assertions, filters) {
  const axes = Object.entries(filters).filter(([, values]) => values.length > 0);
  const matches = (assertion, key, value) => key === 'id'
    ? assertion.id.includes(value)
    : assertion[key] === value;
  const selected = assertions.filter(assertion =>
    axes.every(([key, values]) => values.some(value => matches(assertion, key, value))));
  // A nonempty union can hide a misspelling or an option eliminated by another filter.
  for (const [key, values] of axes) {
    for (const value of values) {
      if (!selected.some(assertion => matches(assertion, key, value))) {
        throw new Error(`No selected semantic conformance assertion matches ${key}='${value}'.`);
      }
    }
  }
  if (selected.length === 0) throw new Error('No semantic conformance assertions to run.');
  return selected;
}
