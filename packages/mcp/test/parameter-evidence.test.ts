import { expect, test } from 'vitest';
import type {
  SemanticNavigationContext, SemanticNavigationContextRow, SemanticNavigationParameterIncoming,
  SemanticNavigationParameterProjection, SemanticNavigationParameterReader, SemanticNavigationParameters,
} from '@aurelia-ls/semantic-runtime';
import { navigationReview } from '../src/navigation-context.js';
import { parameterLines } from '../src/parameter-evidence.js';

const source = { filePath: 'detail.ts', start: 5, end: 70 };
const method = { ...source, start: 18, end: 36 };
const projection: SemanticNavigationParameterProjection = {
  source, method, owner: 'Detail', label: 'billing', mergeStrategy: 'parent-first',
  declaredKeys: ['id', 'missing', 'mode'], ownership: 'direct', reason: null,
  includesQuery: true, includeQueryParams: true, depth: 2,
  results: [
    { key: 'id', values: [{ depth: 1, origin: 'path', routeId: 'account', value: null }], reason: null },
    { key: 'missing', values: [], reason: null },
    { key: 'mode', values: [{ depth: 2, origin: 'query', routeId: null, value: '' }], reason: null },
    { key: 'tag', values: [{ depth: 2, origin: 'query', routeId: null, value: ['a','b'] }], reason: null },
    { key: 'discount', values: null, reason: 'Unresolved option.' },
  ],
};
const parameters: SemanticNavigationParameters = {
  chain: [
    { depth: 1, source, component: 'Account', routeId: 'account', pattern: 'accounts/:id', path: [{ key: 'id', value: null }] },
    { depth: 2, source, component: 'Detail', routeId: 'detail', pattern: 'details/:id', path: [{ key: 'id', value: 'D-52' }] },
  ],
  query: [{ key: 'tag', value: 'a' }, { key: 'tag', value: 'b' }],
  reads: [projection], reason: null,
};
const row: SemanticNavigationContextRow = {
  owner: 'Account', ownerSource: source, placement: 'orders', placementSource: source, activeProfile: '2.0.0-rc.2',
  installedVersion: '2.0.0-rc.2', registration: source, chain: [], receiver: 'template', context: 'owner',
  explicitContext: false, origin: null, start: null, matched: null, ancestor: false,
  mode: 'path', prefix: 'relative', parentSteps: 0, status: 'planned', outcome: {
    disposition: 'planned', href: '/details/D-52', address: '/details/D-52', summary: 'Detail',
    destination: { component: 'Detail', id: 'detail', match: 'path', viewport: null, parameters: {}, declaration: source },
    copied: null, reload: null,
  }, reason: null, failureCode: null, parameters,
};
const operation: SemanticNavigationContext = {
  source, selection: method, kind: 'template', operation: 'load', text: 'details/D-52', rows: [row], reason: null,
};

test('a retained path, an absent parameter, an empty query, a repeated field and an unknown read are five different results', () => {
  const text = parameterLines(parameters).join('\n');
  expect(text).toContain('id: retained value unknown from Account');
  expect(text).toContain('missing: not supplied');
  expect(text).toContain('mode: "" from query');
  expect(text).toContain('tag: ["a","b"] from query');
  expect(text).toContain('discount: not established (Unresolved option.)');
  expect(text).not.toContain('id: "D-52" from Detail');
});

test('one contribution is still an array or a route-keyed record for a grouped strategy', () => {
  const values = [{ depth: 2, origin: 'path' as const, routeId: 'detail', value: 'D-52' }];
  const results = [{ key: 'id', values, reason: null }];
  const text = parameterLines({ ...parameters, reads: [
    { ...projection, mergeStrategy: 'append', results },
    { ...projection, mergeStrategy: 'by-route', results },
  ] }).join('\n');
  expect(text).toContain('id: ["D-52"] from [0] Detail');
  expect(text).toContain('id: {"detail":"D-52"} from "detail" Detail');
});

test('a parent read does not attribute a descendant key to itself or reprint a sensitive example', () => {
  const values = [{ depth: 1, origin: 'path' as const, routeId: 'account', value: 'A-17' }];
  const read = { ...projection, depth: 1, results: [
    { key: 'id', values, reason: null },
    { key: 'key', values, reason: null },
    { key: 'apiKey', values: [{ ...values[0]!, origin: 'query' as const, value: 'demo-value' }], reason: null },
  ] };
  const sensitive: SemanticNavigationParameters = {
    ...parameters, reads: [read], query: [{ key: 'apiKey', value: 'demo-value' }],
    chain: [
      { ...parameters.chain[0]!, path: [{ key: 'id', value: 'A-17' }, { key: 'token', value: 'demo-path' }] },
      parameters.chain[1]!,
    ],
  };
  const visible = parameterLines(sensitive).join('\n');
  expect(visible).toContain('id: "A-17" from Account');
  expect(visible).toContain('key: "A-17" from Account');
  expect(visible).toContain('token=[value hidden]');
  expect(visible).toContain('apiKey: value hidden');
  expect(visible).not.toContain('demo-');
  const input = {
    source, kind: 'template' as const, operation: 'load', text: 'demo-path?apiKey=demo-value',
    row: { ...row, parameters: sensitive }, read,
  };
  const preview = navigationReview({ ...operation, kind: null, operation: 'getRouteParameters', rows: [],
    reader: { read, key: 'id', owners: [], reason: null, incoming: [input] },
  }, undefined);
  const text = preview.lines.join('\n');
  expect(text).toContain('id: "A-17" from Account');
  expect(text).toContain('input value hidden');
  expect(text).not.toMatch(/D-52|demo-/);
  // A text precaution isn't redaction of the semantic evidence.
  expect(preview.context).toMatchObject({ reader: { incoming: [{ text: input.text }] } });
});

test('conditional hook input, own undefined parameter, absent key and fresh helper retain different meanings', () => {
  const local: SemanticNavigationParameterProjection = {
    ...projection, mergeStrategy: 'local', hook: 'loading', channel: 'params', label: 'input',
    declaredKeys: [], usedKeys: ['id', 'missing'],
    results: [{ key: 'id', values: [], ownUndefined: true, reason: null }, { key: 'missing', values: [], reason: null }],
  };
  const helper = { ...projection, mergeStrategy: 'child-first' as const, label: 'fresh',
    results: [{ key: 'id', values: [{ value: '99', depth: 2, routeId: 'detail', origin: 'query' as const }], reason: null }],
  };
  const text = parameterLines({ ...parameters, reads: [local, helper, {
    ...local, hook: 'canLoad', channel: 'next.params', includesQuery: false,
  }] }).join('\n');
  expect(text).toContain('Hook inputs if called');
  expect(text).toContain('loading · params · own path first · query enabled');
  expect(text).toContain('id: undefined (own path property); missing: not supplied');
  expect(text).toContain('canLoad · next.params · own path only');
  expect(text).toMatch(/fresh · getRouteParameters · child-first.*id: "99" from query/);
  const localReader = navigationReview({ ...operation, rows: [], kind: null, operation: 'loading', reader: {
    read: local, key: 'id', owners: [{ activeProfile: '2.0.0-rc.2', registration: null, chain: parameters.chain,
      includesQuery: true, reason: null }], incoming: null, reason: null,
  } }, undefined).lines.join('\n');
  expect(localReader).toContain('loading · params · id · if called');
  expect(localReader).toContain('Hook input: detail.ts@18..36');
  expect(localReader).toContain('details/:id');
  expect(localReader).not.toContain('accounts/:id');
  expect(localReader).not.toContain('getRouteParameters');
});

test('one known disagreement can lead a review; shared placements and overlong values cannot imply a single record', () => {
  function cueRows(literal: string) {
    const local: SemanticNavigationParameterProjection = {
      ...projection, mergeStrategy: 'local', hook: 'loading', channel: 'params', label: 'input',
      declaredKeys: [], usedKeys: ['id'], results: [{ key: 'id', values: [
        { depth: 2, origin: 'path', value: 'D-52', routeId: 'detail' },
      ], reason: null }],
    };
    const helper: SemanticNavigationParameterProjection = {
      ...projection, mergeStrategy: 'child-first', label: 'current', results: [{ key: 'id', values: [
        { depth: 2, origin: 'query', value: literal, routeId: 'detail' },
      ], reason: null }],
    };
    return { ...row, parameters: { ...parameters, reads: [local, helper], query: [{ key: 'id', value: literal }] } };
  }
  const short = cueRows('Q');
  const label = 'If called · id · loading params → "D-52" · fresh current → "Q"';
  const inspect = (...rows: SemanticNavigationContextRow[]) => navigationReview({ ...operation, rows }, undefined).lines;
  expect(inspect(short).join('\n')).toContain(label);
  expect(inspect(short, short).join('\n')).not.toContain(label);
  expect(inspect({ ...short, status: 'unknown' }).join('\n')).not.toContain(label);
  const secret = short.parameters.reads.map(read => ({
    ...read, usedKeys: ['token'], results: read.results.map(result => ({ ...result, key: 'token' })),
  }));
  const hidden = inspect({ ...short, parameters: { ...short.parameters, reads: secret } }).join('\n');
  expect(hidden).toContain('token: value hidden');
  expect(hidden).not.toContain('If called · token');
  const expanded = inspect(cueRows('z'.repeat(250)));
  expect(expanded.join('\n')).toContain('Hook and fresh helper can read different values');
  expect(expanded.join('\n')).not.toContain('z'.repeat(50));
});

test('read detail limits do not erase the selected navigation or turn an oversized input into a missing caller', () => {
  const oversized = { ...parameters, reads: Array(50).fill(projection) as SemanticNavigationParameterProjection[] };
  const full = { ...row, parameters: oversized };
  const seen = navigationReview({ ...operation, rows: [full] }, undefined);
  expect(seen.lines.join('\n')).toContain('Target Detail');
  expect(seen.lines.join('\n')).toContain('Parameter evidence exceeds');
  expect(seen.context.rows).toMatchObject([{ parametersOmitted: 50 }]);
  const incoming: SemanticNavigationParameterIncoming = {
    source: { filePath: 'caller.html', start: 14, end: 47 }, text: 'details/D-52',
    kind: 'template', operation: 'load', row, read: projection,
  };
  const reader: SemanticNavigationParameterReader = {
    read: projection, key: 'mode', reason: null, owners: [], incoming: [
      { ...incoming, text: 'x'.repeat(50000) }, { ...incoming, row: full }, incoming,
    ],
  };
  const result = navigationReview({ ...operation, kind: null, operation: 'getRouteParameters', rows: [], reader }, undefined);
  const text = result.lines.join('\n');
  expect(text).toContain('caller.html@14..47');
  expect(text).toContain('mode: "" from query');
  expect(text).not.toContain('No matching saved inputs');
  expect(text).not.toContain('missing: not supplied');
  expect(text).toContain('oversized incoming');
  expect(JSON.stringify(result.context)).not.toContain('x'.repeat(100));
  expect(result.context).toMatchObject({
    reader: { incomingCount: 3, incoming: [{ omitted: expect.any(String) }, { selectedReadOnly: true }, {}] },
  });
});
