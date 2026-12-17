import { customElement } from 'aurelia';
import { downloadCsv, shipments } from './shipments';
import template from './weekly-report.html';

@customElement({ name: 'weekly-report', template })
export class WeeklyReport {
  weekEnding = '2026-03-05';

  exportWeek() {
    const start = Date.parse(this.weekEnding) - 6 * 86_400_000;
    const week = shipments.filter(s => Date.parse(s.date) >= start && s.date <= this.weekEnding);
    downloadCsv('weekly.csv', ['week_ending', 'shipments'], [[this.weekEnding, String(week.length)]]);
  }
}
