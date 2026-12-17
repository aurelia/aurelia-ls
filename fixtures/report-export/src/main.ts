import Aurelia from 'aurelia';
import { ReportDesk } from './report-desk';
import { SharedCalendar } from './shared-calendar';
import './style.css';

await Aurelia.register(SharedCalendar)
  .app({ host: document.querySelector('report-desk')!, component: ReportDesk })
  .start();
