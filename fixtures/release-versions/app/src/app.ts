import { route } from '@aurelia/router';
import { customElement } from '@aurelia/runtime-html';

@customElement({ name: 'home-route', template: 'Home' })
export class Home {}

@customElement({ name: 'archive-route', template: 'Archive' })
export class Archive {}

@customElement({ name: 'report-route', template: 'Report' })
export class Report {}

@route({ routes: [
  { id: 'home', path: '', component: Home },
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'report-list', path: 'reports', component: Report },
] })
export class App {
  message = 'start';
  label = 'outer';
  rows = [{ name: 'inner' }];

  change() {
    this.message = 'edited';
    this.rows[0].name = 'updated';
  }
}
