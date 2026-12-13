import { resolve } from '@aurelia/kernel';
import { IContextRouter, IRouteContext, IRouter, route } from '@aurelia/router';
import { customAttribute, customElement } from '@aurelia/runtime-html';
import template from './leaf.html';

@customElement({ name: 'branch-archive', template: 'Branch archive' })
export class BranchArchive {}
@customElement({ name: 'branch-report', template: 'Branch report' })
export class BranchReport {}

@customElement({ name: 'leaf-page', template })
export class Leaf {
  readonly root = resolve(IRouter);
  readonly local = resolve(IContextRouter);
  readonly context = resolve(IRouteContext);
  bare() { return this.local.load('reports'); }
  sibling() { return this.local.load('../reports'); }
  named() { return this.local.load({ component: 'reports' }); }
  rooted() { return this.root.load('reports'); }
  override() { return this.root.load('../reports', { context: this }); }
  reset() { return this.local.load('reports', { context: null }); }
  generated() { return this.local.generatePath('../reports'); }
  relative() { return this.context.generateRelativePath({ component: 'reports' }); }
  absolute() { return this.context.generateRootedPath({ component: 'reports' }); }
  active() { return this.local.isActive('../new'); }
  parent() { return this.local.load('..'); }
}

@customAttribute('load')
export class LocalLoad {
  attached() { document.title = 'Local load'; }
}

@customElement({ name: 'local-page', dependencies: [LocalLoad], template: '<button load="reports">Local</button>' })
export class Local {}

@route({ routes: [
  { path: 'new', component: Leaf },
  { id: 'reports', path: 'archive', component: BranchArchive },
  { id: 'branch-list', path: 'reports', component: BranchReport },
  { path: 'local', component: Local },
] })
@customElement({ name: 'north-layout', template: '<a id="local" load="reports">North</a><au-viewport></au-viewport>' })
export class North {
  readonly local = resolve(IContextRouter);
  bare() { return this.local.load('reports'); }
}

@route({ routes: [
  { path: 'new', component: Leaf },
  { id: 'branch-list', path: 'reports', component: BranchReport },
] })
@customElement({ name: 'south-layout', template: '<a id="local" load="reports">South</a><au-viewport></au-viewport>' })
export class South {}

@route({ fallback: 'reports', routes: [
  { id: 'reports', path: 'archive', component: BranchArchive },
  { id: 'branch-list', path: 'reports', component: BranchReport },
] })
@customElement({ name: 'lost-layout', template: '<au-viewport></au-viewport>' })
export class LostAndFound {
  readonly local = resolve(IContextRouter);
  missing() { return this.local.load('nowhere'); }
  identity() { return this.local.load({ component: 'nowhere' }); }
}
