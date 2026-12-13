import { customElement } from 'aurelia';

@customElement({
  name: 'order-summary',
  bindables: ['summary'],
  template: '<output id="summary">${summary}</output>',
})
export class OrderSummary {
  summary = '';
}
