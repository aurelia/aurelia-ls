import { customElement } from 'aurelia';
import { OrderBadge } from './order-badge.js';
import template from './order-card.html';

@customElement({
  name: 'order-card', template,
  bindables: ['label', 'tone', 'onPick'],
  dependencies: [OrderBadge],
})
export class OrderCard {
  label = '';
  tone = '';
  onPick!: (value: string) => void;
}
