import { customElement } from 'aurelia';

@customElement({
  name: 'order-badge',
  containerless: true,
  bindables: ['label'],
  template: '<span id="badge">${label}:<au-slot></au-slot></span>',
})
export class OrderBadge {
  label = '';
}
