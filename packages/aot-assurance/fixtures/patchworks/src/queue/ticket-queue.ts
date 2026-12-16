import { bindable, observable, watch } from 'aurelia';

export class TicketQueue {
  @bindable tickets: any[] = [];
  @observable filter = '';
  includeCustomers = false;
  station = 'West';
  private term = '';
  dropPoint = 'West desk';

  filterChanged(value: string) {
    this.term = value.toLowerCase().trim();
  }

  @watch('station')
  assignDesk(label: string) {
    this.dropPoint = label + ' desk';
  }

  get queue() {
    return this.tickets.filter(job =>
      job.device.toLowerCase().includes(this.term)
      || (this.includeCustomers && job.customer.display.toLowerCase().includes(this.term))
    );
  }
}
