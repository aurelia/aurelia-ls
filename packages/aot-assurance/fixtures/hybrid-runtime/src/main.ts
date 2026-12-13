/* global document, window */
import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { DeliverySummary } from './delivery-summary.js';
import { RuntimePanel } from './runtime-panel.js';

@customElement({
  name: 'delivery-app',
  dependencies: [DeliverySummary, RuntimePanel],
  template: `
    <label>City <input id="city" value.bind="city"></label>
    <button id="options" click.trigger="visible = !visible">Delivery options</button>
    <delivery-summary city.bind="city" selection.bind="selection"></delivery-summary>
    <runtime-panel if.bind="visible" value.bind="city" on-pick.bind="choice => choose(choice)"></runtime-panel>
  `,
})
class DeliveryApp {
  city = '  Milan  ';
  selection = 'none';
  visible = false;
  count = 0;

  choose(choice: string): void {
    this.selection = `${++this.count}:${choice}`;
  }
}

const aurelia = new Aurelia().register(StandardConfiguration)
  .app({ component: DeliveryApp, host: document.querySelector('delivery-app')! });
await aurelia.start();
Object.assign(window, { deliveryApp: aurelia });
