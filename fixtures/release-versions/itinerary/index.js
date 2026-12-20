import template from './shift.html?raw';

export class Shift {
  static $au = { type: 'custom-element', name: 'shift-editor', template };
  expanded = true;
  trips = [{ destination: 'North' }, { destination: 'South' }];
  // Do not keep a second listener on trips[0]: that changes the behavior under test.
  tickets = ['N-08', 'S-09'];
  receipt = '';

  reverse() {
    this.trips.reverse();
    this.tickets.reverse();
  }

  review() {
    this.receipt = JSON.stringify(this.trips.map(trip => trip.destination));
  }
}
