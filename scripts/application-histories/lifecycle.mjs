import assert from 'node:assert/strict';
import { routingApp } from './routing-app.mjs';

// A label and the record that a button updates need not have the same source.
// Keep both visible, without an observed getter on a router-owned record.
export function lifecycleFixture({ includeQuery = true, nested = false, loaded = 'field', ...options } = {}) {
  assert.ok(['field', 'collision', 'method'].includes(loaded));
  const { files, module, html, language, add, stage } = routingApp('review-queue', 'Review queue', options);
  const ts = text => language === 'ts' ? text : '';
  files[module('main')] = files[module('main')].replace('StandardConfiguration, RouterConfiguration)',
    'StandardConfiguration, RouterConfiguration.customize({ treatQueryAsParameters: ' + includeQuery + ' }))');
  const links = [
    ['first', 'items/42?itemId=99&ref=nav#details', 'Open delivery'],
    ['second', 'items/43?itemId=98&ref=next', 'Next delivery'],
    ['query', 'items/42?itemId=97&ref=change#details', 'Alternate view'],
    ['plain', 'items/44', 'Local delivery'],
    ['repeated', 'items/45?itemId=one&itemId=two', 'From import'],
  ];
  if (nested) links.push(['queue', 'queues/46/open?ref=queue', 'Open queue']);
  files[html('app')] = '<h1 data-page="App">Review queue</h1>\n'
    + links.map(([id, path, label]) => '<a id="' + id + '" load="' + path + '">' + label + '</a>\n').join('')
    + '<au-viewport></au-viewport>\n';
  files[module('app')] = `import { customElement } from '@aurelia/runtime-html';
import { route } from '@aurelia/router';
import { ItemRoute } from './item';
import template from './app.html';

` + (nested ? `@route({ routes: [{ path: 'open', component: ItemRoute }] })
@customElement({ name: 'queue-route', template: '<h2 data-page="QueueRoute">Queue</h2><au-viewport></au-viewport>' })
export class QueueRoute {}

` : '') + `@route({ routes: [
  { id: 'item', path: 'items/:itemId', component: ItemRoute },
` + (nested ? "  { id: 'queue', path: 'queues/:itemId', component: QueueRoute },\n" : '') + `] })
@customElement({ name: 'review-queue', template })
export class App {}
`;
  const script = module('item');
  const template = html('item');
  files[script] = `import { resolve } from '@aurelia/kernel';
import { customElement } from '@aurelia/runtime-html';
import { IRouteContext` + ts(', type Params, type RouteNode') + ` } from '@aurelia/router';
import template from './item.html';

@customElement({ name: 'item-route', template })
export class ItemRoute {
  routeParams = resolve(IRouteContext).getRouteParameters();
  context = resolve(IRouteContext);
  recent = [{ itemId: 'sample' }];
  loadedId = '';
  nextId = '';
  fresh = '';
  ref = '';
  saved = '';
  events = 0;

  loading(params` + ts(': Params') + ', next' + ts(': RouteNode') + `) {
    this.events++;
    this.loadedId = String(params.itemId ?? '');
    this.nextId = String(next.params.itemId ?? '');
    this.ref = String(params.ref ?? '');
    this.fresh = String(this.context.getRouteParameters().itemId ?? '');
  }

  save() {
    if (!this.loadedId) return;
    this.saved = this.loadedId;
    localStorage.setItem('record:' + this.loadedId, this.saved);
  }
}
`;
  files[template] = `<h2 data-page="ItemRoute">Delivery <output id="stored">\${routeParams.itemId}</output></h2>
<p>Record <output id="loaded">\${loadedId}</output></p>
<p>Path <output id="next">\${nextId}</output> · View <output id="fresh">\${fresh}</output></p>
<p>Source <output id="ref">\${ref}</output> · Loads <output id="events">\${events}</output></p>
<button id="save" click.trigger="save()">Mark reviewed</button>
<output id="saved">\${saved}</output>
<p repeat.for="routeParams of recent">Example <output id="shadow">\${routeParams.itemId}</output></p>
`;
  if (loaded === 'collision') {
    files[script] = files[script].replaceAll('loadedId', 'loaded');
    files[template] = files[template].replace('loadedId', 'loaded');
    add('collision', 'member', script, "loaded = ''", 'loaded', '#loaded');
  } else if (loaded === 'method') {
    files[script] = files[script].replace('  save() {', `  ready = false;
  loaded() {
    this.ready = true;
  }

  save() {`);
    files[template] += '<output id="ready">${ready}</output>\n';
    add('method', 'hook', script, 'loaded()', 'loaded', '#ready');
  }
  for (const [id, path] of links) add(id, 'link', html('app'), 'load="' + path + '"', path);
  add('path', 'path', module('app'), 'items/:itemId', 'itemId', null);
  add('hook', 'hook', script, 'loading(params', 'loading', '#loaded');
  add('params', 'hook', script, 'loading(params', 'params', '#loaded');
  add('loaded', 'member', script, 'String(params.itemId', 'itemId');
  add('ref', 'member', script, 'String(params.ref', 'ref');
  add('next', 'member', script, 'next.params.itemId', 'itemId');
  add('fresh', 'reader', script, 'this.context.getRouteParameters', 'getRouteParameters');
  add('reader', 'reader', script, 'resolve(IRouteContext).getRouteParameters', 'getRouteParameters', '#stored');
  for (const id of ['stored', 'shadow']) {
    const marker = 'id="' + id + '">${routeParams.itemId}';
    const kind = id === 'shadow' ? 'negative' : 'template';
    add(id, kind, template, marker, 'itemId');
    add(id + '-receiver', kind, template, marker, 'routeParams', '#' + id);
  }
  return stage();
}
