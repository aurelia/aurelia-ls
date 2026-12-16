import { readTickets, saveTicket } from './legacy/intake.js';

export class RepairDesk {
  failures = [];
  jobs = [];
  active = null;
  message = '';

  async binding() {
    try {
      this.jobs = await readTickets();
      this.active = this.jobs[0];
    } catch (e) {
      this.failures.push(e.message);
    }
  }

  update(event) {
    this.active = event.detail;
    saveTicket(this.active);
    this.message = 'Job ' + this.active.code + ' updated';
  }
}
