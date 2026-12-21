import assert from 'node:assert/strict';
import { routingApp } from './routing-app.mjs';

// The same detail is available through two accounts. Keep the synthetic
// records local and observable, independently of any language-tool answer.
export function parameterFixture({ challenge = false, ...options } = {}) {
  const { files, cases, module, html, language, stage } = routingApp('account-desk', 'Account desk', options);
  const ts = language === 'ts';
  const typed = value => ts ? value : '';
  const query = '?mode=compact&tag=a&tag=b#details';
  const links = [
    ['first', 'accounts/account-1/details/detail-1' + query, 'Inspect first request'],
    ['second', 'accounts/account-2/details/detail-1' + query, 'View from partner account'],
    ['third', 'accounts/account-1/details/detail-2', 'Inspect next request'],
  ];
  if (challenge) {
    links.push(['collision', 'accounts/account-2/details/detail-2?id=query-3&tag=b&tag=a', 'Review import']);
    links.push(['standalone', 'requests/detail-3', 'Review unassigned request']);
  }
  files[html('app')] = '<h1 data-page="App">Account desk</h1>\n'
    + links.map(([id, path, label]) => '<a id="' + id + '" load="' + path + '">' + label + '</a>\n').join('')
    + (challenge ? '<a id="dynamic" load.bind="next">Resume</a>\n' : '')
    + '<au-viewport></au-viewport>\n';
  files[module('app')] = `import { customElement } from '@aurelia/runtime-html';
import { route } from '@aurelia/router';
import { AccountRoute } from './account';
` + (challenge ? "import { DetailRoute } from './detail';\n" : '') + `import template from './app.html';

@route({ routes: [
  { id: 'account', path: 'accounts/:id', component: AccountRoute },
` + (challenge ? "  { id: 'direct', path: 'requests/:request', component: DetailRoute },\n" : '') + `] })
@customElement({ name: 'account-desk', template })
export class App {` + (challenge ? " next = 'requests/detail-3'; " : '') + '}\n';

  files[module('account')] = `import { customElement } from '@aurelia/runtime-html';
import { route } from '@aurelia/router';
import { DetailRoute } from './detail';

@route({ routes: [
  { id: 'detail', path: 'details/:id', component: DetailRoute },
] })
@customElement({ name: 'account-route', template: '<h2 data-page="AccountRoute">Account</h2><au-viewport></au-viewport>' })
export class AccountRoute {}
`;

  files[module('detail')] = `import { resolve } from '@aurelia/kernel';
import { customElement } from '@aurelia/runtime-html';
import { IRouteContext } from '@aurelia/router';
import template from './detail.html';

@customElement({ name: 'detail-route', template })
export class DetailRoute {
  current = resolve(IRouteContext).getRouteParameters` + typed('<{ id: string }>') + `();
  billing = resolve(IRouteContext).getRouteParameters` + typed("<{ id: string }, 'parent-first'>") + `({
    mergeStrategy: 'parent-first',
  });
  trail = resolve(IRouteContext).getRouteParameters` + typed("<{ id: string }, 'append'>") + `({
    mergeStrategy: 'append',
  });
  sources = resolve(IRouteContext).getRouteParameters` + typed("<{ id: string }, 'by-route'>") + `({
    mergeStrategy: 'by-route',
  });
  search = resolve(IRouteContext).getRouteParameters` + typed('<{ id: string; mode?: string; tag?: readonly string[] }>') + `({
    includeQueryParams: true,
  });

  record = this.current.id;
  account = this.billing.id;
  history = this.trail.id;
  origins = this.sources.id;
  filters = { id: this.search.id, mode: this.search.mode, tag: this.search.tag };

  show(value` + typed(': unknown') + `) { return JSON.stringify(value); }
  saved = '';
  save() {
    if (!this.record) return;
    this.saved = this.record;
    localStorage.setItem('record:' + this.record, this.saved);
  }
}
`;
  files[html('detail')] = `<h2 data-page="DetailRoute">Request</h2>
<p>Record <output id="child">\${show(record)}</output></p>
<p>Billing account <output id="parent">\${show(account)}</output></p>
<p>History <output id="append">\${show(history)}</output></p>
<p>Sources <output id="by-route">\${show(origins)}</output></p>
<p>Filters <output id="query">\${show(filters)}</output></p>
<button id="save" click.trigger="save()">Mark reviewed</button>
<output id="saved">\${saved}</output>
`;
  function add(id, kind, file, marker, token, selector = '#' + id) {
    const source = files[file];
    const found = source.indexOf(marker);
    assert.ok(found >= 0 && found === source.lastIndexOf(marker) && marker.includes(token), id);
    const start = found + marker.lastIndexOf(token);
    const prefix = source.slice(0, start + 1).split('\n');
    const position = { line: prefix.length - 1, character: prefix.at(-1).length };
    cases.push({ id, kind, file, token, start, end: start + token.length, position, selector });
  }
  for (const [id, path] of links) add(id, 'link', html('app'), 'load="' + path + '"', path);
  if (challenge) add('dynamic', 'link', html('app'), 'load.bind="next"', 'next');
  add('account-path', 'path', module('app'), 'accounts/:id', 'id', null);
  add('detail-path', 'path', module('account'), 'details/:id', 'id', null);
  for (const [id, field] of [['child', 'current'], ['parent', 'billing'], ['append', 'trail'], ['by-route', 'sources'], ['query', 'search']]) {
    const method = 'getRouteParameters';
    add(id, 'reader', module('detail'), field + ' = resolve(IRouteContext).' + method, method);
    add(id + '-id', 'member', module('detail'), 'this.' + field + '.id', 'id', '#' + id);
  }
  for (const key of ['mode', 'tag']) add('query-' + key, 'member', module('detail'), 'this.search.' + key, key, '#query');
  return stage();
}
