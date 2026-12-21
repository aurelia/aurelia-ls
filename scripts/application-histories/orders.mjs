import assert from 'node:assert/strict';
import { routingApp } from './routing-app.mjs';

// Identical list, page arithmetic and controls. Only the string-backed
// preference explicitly converts its value before computing the offsets.
export function ordersFixture({
  options = 'property', binding = 'value', count = 13, router = false, select = 'bind', ...rest
} = {}) {
  assert.ok(['property', 'literal', 'string', 'coerce', 'fixed', 'wrapped'].includes(options));
  const fixed = options === 'fixed';
  assert.ok(['value', 'model'].includes(binding) || (fixed && binding === 'bare'));
  assert.ok(['bind', 'to-view', 'converted'].includes(select));
  assert.ok([10, 13].includes(count));
  assert.ok([false, true, 'disabled'].includes(router));
  const { files, module, html, language, add, stage } = routingApp('order-desk', 'Order desk', { ...rest, router: !!router });
  if (router === 'disabled') {
    files[module('main')] = files[module('main')].replace('StandardConfiguration, RouterConfiguration)',
      'StandardConfiguration, RouterConfiguration.customize({ useHref: false }))');
  }
  const list = options === 'literal' || options === 'wrapped' ? '[5, 10, 20]' : 'sizes';
  const attribute = binding === 'bare' ? 'model' : binding === 'model' ? 'model.bind' : 'value';
  const option = fixed
    ? `<option ${attribute}="5">Five</option>
    <option ${attribute}="10">Ten</option>
    <option ${attribute}="20">Twenty</option>`
    : options === 'wrapped'
      ? `<template repeat.for="size of ${list}"><option ${binding}.bind="size">\${size}</option></template>`
      : `<option repeat.for="size of ${list}" ${binding}.bind="size">\${size}</option>`;
  const string = options === 'string' || options === 'coerce';
  const converted = select === 'converted';
  const preference = converted ? 'value.bind="pageSize | digits"' : `value.${select}="pageSize"`;
  const converter = converted ? `
@valueConverter('digits')
class Digits {
  toView(value${language === 'ts' ? ': number' : ''}) { return String(value); }
  fromView(value${language === 'ts' ? ': string' : ''}) { return Number(value); }
}
` : '';
  const route = router ? `import { route } from '@aurelia/router';

@customElement({ name: 'order-detail', template: '<h2 id="record">Order 42</h2>' })
export class OrderDetail {}

@route({ routes: [{ path: 'orders/42', component: OrderDetail }] })
` : '\n';
  files[module('app')] = `import { customElement${converted ? ', valueConverter' : ''} } from '@aurelia/runtime-html';
import template from './app.html';
${converter}${route}@customElement({ name: 'order-desk', template${converted ? ', dependencies: [Digits]' : ''} })
export class App {
  orders = Array.from({ length: ${count} }, (_, i) => i + 1);
  detailUrl = 'orders/42';
  page = 1;
  pageSize = ${string ? "'5'" : '5'};
  sizes = ${options === 'string' ? "['5', '10', '20']" : '[5, 10, 20]'};

  get visibleOrders() {
    const start = (this.page - 1) * ${string ? 'Number(this.pageSize)' : 'this.pageSize'};
    return this.orders.slice(start, start + ${string ? 'Number(this.pageSize)' : 'this.pageSize'});
  }
}
`;
  files[html('app')] = `<h1>Orders</h1>
<label>Per page
  <select id="per-page" ${preference}>
    ${option}
  </select>
</label>
<button id="next" click.trigger="page = page + 1">Next</button>
<ol><li repeat.for="order of visibleOrders">\${order}</li></ol>
<a id="detail" href.bind="detailUrl">Review order</a>
${router ? '<au-viewport></au-viewport>\n' : ''}`;
  add('select', 'binding', html('app'), preference, 'pageSize', '#per-page');
  if (fixed) {
    add('option', 'source', html('app'), attribute + '="5"', '5', '#per-page option');
  } else {
    add('repeat', 'source', html('app'), 'size of ' + list, list, '#per-page option');
    add('option', 'binding', html('app'), binding + '.bind="size"', 'size', '#per-page option');
  }
  add('detail', 'link', html('app'), 'href.bind="detailUrl"', 'detailUrl');
  add('field', 'member', module('app'), 'pageSize = ', 'pageSize', '#per-page');
  return stage();
}
