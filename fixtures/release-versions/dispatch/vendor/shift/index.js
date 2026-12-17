import { resolve } from '@aurelia/kernel';
import { IObservation } from '@aurelia/runtime';
import template from './shift.html?raw';

export class Shift {
  static $au = { type: 'custom-element', name: 'shift-editor', template };
  /** @readonly */
  observation = resolve(IObservation);
  driver = 'Alex';
  pending = false;
  depot = 'Central';
  trips = [{ destination: 'North' }, { destination: 'South' }];
  receipt = '';

  binding() {
    this.subscription = this.observation.watch(this, 'driver', (value, previous) => {
      if (previous !== undefined && value !== previous) this.pending = true;
    }, { immediate: false });
  }

  unbinding() {
    this.subscription.stop();
  }

  review() {
    this.receipt = JSON.stringify({ driver: this.driver, fallback: this.depot, trips: this.trips });
  }
}
