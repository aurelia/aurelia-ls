import { resolve } from '@aurelia/kernel';
import { IRouter, route } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';
import { North, South, LostAndFound } from './branches';
import { Actions } from './calls.js';
import template from './app.html';

@customElement({ name: 'home-page', template: 'Home' })
export class Home {}
@customElement({ name: 'archive-page', template: 'Archive' })
export class Archive {}
@customElement({ name: 'report-page', template: 'Report' })
export class Report {}
@customElement({ name: 'digest-page', template: 'Digest' })
export class Digest {}
@customElement({ name: 'item-page', template: 'Item ${id}' })
export class Item {
  id = '';
  loading(params: { id: string }) { this.id = params.id; }
}
@customElement({ name: 'guard-page', template: 'Private' })
export class Guard {
  canLoad() { return 'reports'; }
}
@customElement({ name: 'denied-page', template: 'Denied' })
export class Denied {
  canLoad() { return false; }
}

@route({ routes: [
  { id: 'home', path: '', component: Home },
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'report-list', path: 'reports', component: Report },
  { id: 'summary', path: ['digest', 'summary'], component: Digest },
  { id: 'item', path: 'items/:id', component: Item },
  { path: 'guard', component: Guard },
  { path: 'denied', component: Denied },
  { path: 'actions', component: Actions },
  { path: 'north', component: North },
  { path: 'south', component: South },
  { path: 'lost', component: LostAndFound },
] })
@customElement({ name: 'route-lab', template })
export class App {
  readonly router = resolve(IRouter);
  destination = 'reports';

  bare() { return this.router.load('reports'); }
  repeat() { return this.router.load('reports'); }
  explicit() { return this.router.load({ component: 'reports' }); }
  stable() { return this.router.load('archive'); }
  alias() { return this.router.load('summary'); }
  item() { return this.router.load({ component: 'item', params: { id: '42', filter: 'mine' } }); }
  missingParam() { return this.router.load({ component: 'item' }); }
  pathAsId() { return this.router.load({ component: 'items/42' }); }
  missingId() { return this.router.load({ component: 'missing' }); }
  missingPath() { return this.router.load('missing'); }
  child() { return this.router.load({ component: 'north', children: ['reports'] }); }
  generator() { return this.router.generatePath('reports'); }
  namedGenerator() { return this.router.generatePath({ component: 'reports' }); }
  invalidGenerator() { return this.router.generatePath({ component: 'missing' }); }
  active() { return this.router.isActive('reports', this); }
  namedActive() { return this.router.isActive({ component: 'reports' }, this); }
  guard() { return this.router.load('guard'); }
  deny() { return this.router.load('denied'); }
  query() { return this.router.load('?filter=mine'); }
  fragment() { return this.router.load('#details'); }
  dynamic(value: string) { return this.router.load(value); }
  ambiguous(client: { load(path: string): unknown }) { return client.load('reports'); }
}
