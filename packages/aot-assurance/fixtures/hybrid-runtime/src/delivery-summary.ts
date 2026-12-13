import { customElement } from '@aurelia/runtime-html';

@customElement({
  name: 'delivery-summary',
  bindables: ['city', 'selection'],
  template: '<output id="summary">Destination [${city}] / ${selection}</output>',
})
export class DeliverySummary {
  city = '';
  selection = '';
}
