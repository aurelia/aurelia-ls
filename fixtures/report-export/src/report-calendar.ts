import { bindable, BindingMode, customElement } from 'aurelia';

@customElement({
  name: 'date-picker',
  template: '<input aria-label="Date" type="date" value.bind="value">',
})
export class ReportCalendar {
  @bindable({ mode: BindingMode.twoWay }) value = '';
}
