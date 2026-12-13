import { resolve as inject } from '@aurelia/kernel';
import { IRouter as Navigation } from '@aurelia/router';

const cache = {
  load(value) { return 'cached:' + value; },
  isActive() { return false; },
};

export class Actions {
  static $au = { type: 'custom-element', name: 'action-page', template: 'Actions' };
  router = inject(Navigation);
  bare() { const target = this.router; return target.load('reports'); }
  object() { return this.router.load({ component: 'reports' }); }
  route() { return this.router.load({ route: 'reports' }); }
  path() { return this.router.load({ path: 'reports' }); }
  conflict() { return this.router.load({ route: 'reports', path: 'archive' }); }
  active() { return this.router.isActive('reports', this); }
  generated() { return this.router.generatePath('reports'); }
  cached() { return cache.load('reports'); }
  selected() { return cache.isActive('reports'); }
  maybe(client) { return client.load('reports'); }
  dynamic(value) { return this.router.load(value); }
}
