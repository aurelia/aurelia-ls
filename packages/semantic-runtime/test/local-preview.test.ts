import path from 'node:path';
import { expect, test } from 'vitest';
import { previewLocalDeclaration } from '../src/api/local-preview.js';

const file = (name: string) => path.resolve('store', name);
const source = (name: string, text: string) => ({ path: file(name), text });
const view = '<section>🧾\r\n<order-total amount.bind="line.amount"></order-total></section>';
const component = (owner: string, field: string) => `
  import { customElement as element, bindable as input } from 'aurelia';
  @element({ name: 'order-total', template: '' })
  export class ${owner} { ${field} }
`;
const panel = source('panel.ts', `
  import { customElement } from 'aurelia';
  import template from './panel.html';
  import { Total } from './choice';
  @customElement({ name: 'order-panel', dependencies: [Total], template })
  export class Panel { line = { amount: 12 }; }
`);
const card = source('card.ts', component('CardTotal', '@input amount!: string;'));
const cash = source('cash.ts', component('CashTotal', ''));
const choose = (owner: 'Card' | 'Cash') => source('choice.ts',
  `export { ${owner}Total as Total } from './${owner.toLowerCase()}';`);

function read(text: string, token: string, scripts = [panel, card], closing = false) {
  const offset = (closing ? text.lastIndexOf(token) : text.indexOf(token)) + 1;
  return previewLocalDeclaration({ template: source('panel.html', text), scripts, offset });
}

test('tie a name match to the authored occurrence, not to an application registration', () => {
  for (const end of [false, true]) {
    const start = end ? view.lastIndexOf('order-total') : view.indexOf('order-total');
    const decl = card.text.indexOf('CardTotal');
    expect(read(view, 'order-total', [card], end)).toEqual({
      kind: 'element', owner: 'CardTotal', tag: 'order-total', start, end: start + 11,
      declaration: { path: card.path, start: decl, end: decl + 9 },
    });
  }
  expect(read(view, 'amount')).toMatchObject({
    kind: 'bindable', owner: 'CardTotal', property: 'amount', type: 'string',
    start: view.indexOf('amount'), end: view.indexOf('amount') + 6,
  });
  expect(read(view, 'bind')).toBeNull();
  expect(read(view, 'amount', [panel], true)).toMatchObject({
    kind: 'local-member', owner: 'Panel', expression: 'line.amount', type: 'number',
  });
});

test('pick the class first: the wrong declaration cannot win by supplying the requested field', () => {
  for (const files of [[card, cash], [cash, card]]) {
    expect(read(view, 'order-total', files)).toBeNull();
    expect(read(view, 'amount', files)).toBeNull();
    const scripts = [panel, choose('Cash'), ...files];
    expect(read(view, 'order-total', scripts)).toMatchObject({ owner: 'CashTotal' });
    expect(read(view, 'amount', scripts)).toBeNull();
    scripts[1] = choose('Card');
    expect(read(view, 'amount', scripts)).toMatchObject({ owner: 'CardTotal', property: 'amount' });
  }
});

test('an erased dependency cannot break a tie between two local declarations', () => {
  const reexport = choose('Card');
  const erasedOwner = (prefix: string) => source('panel.ts', panel.text.replace('import { Total }', prefix));
  const barrel = (prefix: string) => source('choice.ts', reexport.text.replace('export { CardTotal', prefix));
  for (const [owner, choice] of [
    [erasedOwner('import type { Total }'), reexport],
    [erasedOwner('import { type Total }'), reexport],
    [panel, barrel('export type { CardTotal')],
    [panel, barrel('export { type CardTotal')],
  ] as const) {
    const scripts = [owner, choice, card, cash];
    expect(read(view, 'order-total', scripts)).toBeNull();
    expect(read(view, 'amount', scripts)).toBeNull();
  }
  const live = [panel, reexport, card, cash];
  expect(read(view, 'order-total', live)).toMatchObject({ owner: 'CardTotal' });
  expect(read(view, 'amount', live)).toMatchObject({ owner: 'CardTotal', property: 'amount' });
});

test('respect literal aliases and decorator imports; do not read recovered syntax as a declaration', () => {
  const alias = (field: string) => [source('card.ts', component('CardTotal', field))];
  expect(read(view, 'amount', alias("@input({ attribute: 'amount' }) total?: number;"))).toMatchObject({
    property: 'total', type: 'number | undefined',
  });
  for (const field of ["@input({ attribute: 'other' }) amount = 0;", '@input(options) amount = 0;',
    '@input amount: number |;', 'amount = 0;', '@input static amount = 0;']) {
    expect(read(view, 'amount', alias(field))).toBeNull();
  }
  const attribute = source('amount.ts', `import * as au from '@aurelia/runtime-html';
    @au.customAttribute('amount') export class Currency {}`);
  expect(read(view, 'amount', [attribute])).toMatchObject({ kind: 'attribute', owner: 'Currency' });
  expect(read(view, 'amount', [attribute, card])).toBeNull();
  expect(read(view, 'order-total', [source('foreign.ts', card.text.replace('aurelia', 'other'))])).toBeNull();
  expect(read(view, 'order-total', [source('type.ts', card.text.replace('import {', 'import type {'))])).toBeNull();
});

test('decline unanchored, redirected, foreign and commented markup', () => {
  for (const text of ['<!-- <order-total> -->', '<order-total as-element="other"></order-total>',
    '<p title="<order-total>"></p>', '<svg><order-total /></svg>', '<script>"<order-total>"</script>']) {
    expect(read(text, 'order-total')).toBeNull();
  }
});

test('keep physical CRLF offsets, preview only the input to a converter', () => {
  const text = '<p>\r\n  ${line.amount | price & signal}</p>';
  const start = text.indexOf('amount');
  expect(read(text, 'amount')).toMatchObject({ type: 'number', start, end: start + 6 });
  expect(read(text, 'price')).toBeNull();
  expect(read(text, 'signal')).toBeNull();
});
