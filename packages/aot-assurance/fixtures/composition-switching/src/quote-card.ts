import { customElement } from '@aurelia/runtime-html';

@customElement({ name: 'card-marker', template: '<strong>Quote</strong>' })
class QuoteMarker {}

@customElement({
  name: 'quote-card',
  bindables: ['message'],
  dependencies: [QuoteMarker],
  template: '<card-marker></card-marker><p>${message}:${revision}/${activations}</p><au-slot></au-slot>',
})
export class QuoteCard {
  message = '';
  revision = 0;
  activations = 0;

  activate(order: { revision: number }): void {
    this.revision = order.revision;
    this.activations++;
  }
}
