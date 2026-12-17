import { bindable, customElement } from 'aurelia';
import template from './shared-calendar.html';

@customElement({ name: 'date-picker', template })
export class SharedCalendar {
  @bindable value = '';

  get weekday() {
    if (!this.value) return 'Choose a date';
    return new Date(this.value).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' });
  }

  step(days: number) {
    if (!this.value) return;
    const date = new Date(this.value);
    date.setUTCDate(date.getUTCDate() + days);
    this.value = date.toISOString().slice(0, 10);
  }
}
