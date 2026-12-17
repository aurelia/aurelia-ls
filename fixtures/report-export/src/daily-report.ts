import { customElement } from 'aurelia';
import { downloadCsv, shipments } from './shipments';
import template from './daily-report.html';

@customElement({
  name: 'daily-report',
  template,
})
export class DailyReport {
  day = '2026-03-05';

  exportDay() {
    const rows = shipments
      .filter(shipment => shipment.date === this.day)
      .map(shipment => [shipment.date, shipment.id, shipment.city]);
    downloadCsv('daily.csv', ['date', 'shipment', 'city'], rows);
  }
}
