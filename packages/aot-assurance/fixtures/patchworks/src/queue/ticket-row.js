import { resolve, INode } from 'aurelia';

export class TicketRow {
  static bindables = ['record'];
  host = resolve(INode);
  record;

  open() {
    this.host.dispatchEvent(new CustomEvent('pick', {detail: this.record, bubbles: true}));
  }
}
