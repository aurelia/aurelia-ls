import { bindable } from 'aurelia';

export class VoyageCard {
  @bindable({ attribute: 'display-label' }) labelText = '';
  @bindable time = '';
  @bindable quay = '';

  readonly notices = ['Bikes welcome', 'Step-free boarding'];
}
