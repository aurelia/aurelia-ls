import { customElement } from '@aurelia/runtime-html';
import { InvoiceCard } from './invoice-card.js';
import { QuoteCard } from './quote-card.js';
import template from './order-desk.html';

@customElement({ name: 'order-desk', template, dependencies: [QuoteCard, InvoiceCard] })
export class OrderDesk {
  visible = true;
  draft = true;
  message = 'alpha';
  hostId = 'first';
  order = { revision: 1 };
  saves: string[] = [];

  advance(): void { this.order = { revision: this.order.revision + 1 }; }
  save(): void { this.saves.push(this.message); }
}
