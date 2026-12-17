import { customElement } from 'aurelia';
import type { SharedCalendar } from './shared-calendar';
import template from './schedule.html';

@customElement({ name: 'report-schedule', template })
export class Schedule {
  nextRun = '2026-03-05';
  picker!: SharedCalendar;

  apply() {
    this.nextRun = this.picker.value;
  }
}
