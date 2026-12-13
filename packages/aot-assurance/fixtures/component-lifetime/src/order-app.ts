import { customElement, ISignaler, resolve, valueConverter } from 'aurelia';
import type { ICustomElementController } from '@aurelia/runtime-html';
import { OrderCard } from './order-card.js';
import { OrderSummary } from './order-summary.js';
import template from './order-app.html';

@valueConverter('sanitize')
class LocalConverter {
  toView(value: string): string { return `local:${value}`; }
}

@customElement({ name: 'order-app', template, dependencies: [OrderCard, OrderSummary, LocalConverter] })
export class OrderApp {
  message = 'alpha';
  visible = true;
  tone = 'draft';
  selection = '';
  count = 0;
  card: OrderCard | null = null;
  controller: ICustomElementController | null = null;
  private readonly signaler = resolve(ISignaler);

  pick(tone: string, value: string): void {
    this.selection = `${++this.count}:${tone}:${value}`;
    this.tone = this.tone === 'draft' ? 'confirmed' : 'draft';
  }

  refresh(): void { this.signaler.dispatchSignal('refresh'); }
}
