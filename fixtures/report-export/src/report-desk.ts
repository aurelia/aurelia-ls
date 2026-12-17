import { customElement } from 'aurelia';
import { DailyReport } from './daily-report';
import { WeeklyReport } from './weekly-report';
import { Schedule } from './schedule';
import template from './report-desk.html';

@customElement({
  name: 'report-desk',
  template,
  dependencies: [DailyReport, WeeklyReport, Schedule],
})
export class ReportDesk {}
