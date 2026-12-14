import { Desk } from './desk';
import { customElement } from 'aurelia';
import { route } from '@aurelia/router';

@customElement({ name: 'home-panel', template: '<h2>Today</h2><p>All crossings are on schedule.</p>' })
export class Home {}

@customElement({ name: 'archive-panel', template: '<h2>Archive</h2><p>Yesterday · 32 completed crossings.</p>' })
export class Archive {}

@customElement({ name: 'report-panel', template: '<h2>Reports</h2><p>Today · 14 completed crossings.</p>' })
export class Report {}

@customElement({ name: 'north-recap', template: '<h3>North archive</h3><p>Yesterday · 22 crossings.</p>' })
export class NorthArchive {}

@customElement({ name: 'north-live', template: '<h3>North reports</h3><p>Today · 9 crossings.</p>' })
export class NorthLive {}

@customElement({ name: 'south-live', template: '<h3>South reports</h3><p>Today · 5 crossings.</p>' })
export class SouthLive {}

@route({ routes: [
  { id: 'home', path: '', component: Home },
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'report-list', path: 'reports', component: Report },
  { path: 'north', component: Desk, routes: [
    { id: 'reports', path: 'summary', component: NorthArchive },
    { id: 'live', path: 'reports', component: NorthLive },
  ] },
  { path: 'south', component: Desk, routes: [
    { id: 'live', path: 'reports', component: SouthLive },
  ] },
] })
export class App {
  selected = 0;
  readonly sailings = [
    { destination: 'Noord', time: '10:25', quay: 'B4' },
    { destination: 'NDSM', time: '10:40', quay: 'A2' },
  ];

  next() {
    this.selected = (this.selected + 1) % this.sailings.length;
  }
}
