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
