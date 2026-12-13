import { customElement } from '@aurelia/runtime-html';

@customElement({ name: 'card-marker', template: '<strong>Invoice</strong>' })
class InvoiceMarker {}

@customElement({
  name: 'invoice-card',
  bindables: ['message', 'id'],
  dependencies: [InvoiceMarker],
  template: '<card-marker></card-marker><p>${message}:${revision}/${activations}</p><em>${id}</em><au-slot></au-slot>',
})
export class InvoiceCard {
  id = '';
  message = '';
  revision = 0;
  activations = 0;

  activate(order: { revision: number }): void {
    this.revision = order.revision;
    this.activations++;
  }
}
