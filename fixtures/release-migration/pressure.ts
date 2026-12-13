// Browser-only controls. Keep invalid registrations, duplicate ids and old URL
// grammar out of the editor fixture so one failed startup cannot hide the rest.
import { resolve } from '@aurelia/kernel';
import { tasksSettled } from '@aurelia/runtime';
import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';
import { IContextRouter, IRouter, IRouterEvents, Route, RouterConfiguration } from '@aurelia/router';
import type { Routeable } from '@aurelia/router';

declare const scenario: string;
declare const compatibility: Parameters<Aurelia['register']>[number] | null;
const page = (name: string) => CustomElement.define({ name, template: name }, class {});
const Home = page('home-page');
const Archive = page('archive-page');
const Report = page('report-page');
const Further = page('further-page');
const Item = CustomElement.define({ name: 'item-page', template: 'Item ${id}' }, class {
  id = '';
  loading(params: { id: string }) { this.id = params.id; }
});
const Gate = CustomElement.define({ name: 'gate-page', template: 'Private' }, class {
  canLoad() { return 'reports'; }
});
const Layout = CustomElement.define({ name: 'branch-layout', template: '<au-viewport></au-viewport>' }, class {});
Route.configure({ routes: [
  { path: 'gate', component: Gate },
  { id: 'reports', path: 'archive', component: Further },
  { id: 'local-list', path: 'reports', component: Further },
] }, Layout);
let calls = 0;
const factory = () => { calls++; return Promise.resolve({ default: Report }); };
const routes: Routeable[] = [
  { id: 'home', path: '', component: Home },
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'report-list', path: 'reports', component: Report },
  { id: 'item', path: 'items/:id', component: Item },
];
let template = '<au-viewport></au-viewport>';
if (scenario === 'named') {
  template = '<a id="suffix" load="items/42@main">Item</a><a id="address" href="items/42@main">Address</a>'
    + '<a id="plain" load="items/42">Plain</a><au-viewport name="main"></au-viewport>';
} else if (scenario === 'chain') {
  routes.push({ id: 'archive', path: 'more', component: Further });
  template = '<a id="explicit" load="route: reports">By id</a><a id="bare" load="reports">Bare</a>' + template;
} else if (scenario === 'duplicate') {
  routes.push({ id: 'reports', path: 'more', component: Further });
} else if (scenario === 'siblings') {
  template = '<au-viewport name="left"></au-viewport><au-viewport name="right" default.bind="null"></au-viewport>';
} else if (scenario === 'native') {
  template = '<a id="raw" href="reports">Address</a><a id="object" href.bind="target">Bound</a>'
    + '<a id="managed" load="reports">Load</a>' + template;
} else if (scenario === 'selection') {
  routes.push({ id: 'editor', path: ['new', 'edit/:id/:tab', 'edit/:id'], component: Further });
  routes.push({ path: 'branch', component: Layout });
  routes.push({ id: 'lazy', path: 'deferred', component: factory });
}
const Shell = CustomElement.define({ name: 'root-shell', template }, class {
  readonly router = resolve(IRouter);
  readonly target = { component: 'reports' };
  readonly contextual = scenario === 'eager-context' ? resolve(IContextRouter) : null;
  bare() { return this.router.load('reports'); }
  explicit() { return this.router.load({ component: 'reports' }); }
  stable() { return this.router.load('more'); }
  namedGenerator() { return this.router.generatePath({ component: 'reports' }); }
  suffix() { return this.router.load('items/42@main'); }
  grammar() { return this.router.load('item(id=42)'); }
  activeSuffix() { return this.router.isActive('items/42@main', this); }
  siblings() { return this.router.load('archive@left+reports@right'); }
  parallel() { return this.router.load([
    { component: 'reports', viewport: 'left' }, { component: 'report-list', viewport: 'right' },
  ]); }
  choose() { return this.router.generatePath({ component: 'editor', params: { id: '7', tab: 'view' } }); }
  loadBest() { return this.router.load({ component: 'editor', params: { id: '7', tab: 'view' } }); }
  guard() { return this.router.load('branch/gate'); }
  lazy() { return this.router.load('deferred'); }
});
const events: string[] = [];
Object.assign(window, { events, tasksSettled, calls: () => calls });
try {
  Route.configure({ routes }, Shell);
  const au = new Aurelia().register(StandardConfiguration,
    scenario === 'native' ? RouterConfiguration.customize({ useHref: false }) : RouterConfiguration);
  if (compatibility) au.register(compatibility);
  const bus = au.container.get(IRouterEvents);
  bus.subscribe('au:router:navigation-start', () => events.push('start'));
  bus.subscribe('au:router:navigation-end', () => events.push('end'));
  bus.subscribe('au:router:navigation-cancel', () => events.push('cancel'));
  bus.subscribe('au:router:navigation-error', () => events.push('error'));
  await au.app({ host: document.body, component: Shell }).start();
  await tasksSettled();
  Object.assign(window, { root: au.root.controller.viewModel });
} catch (error) {
  Object.assign(window, { startup: String(error) });
}
