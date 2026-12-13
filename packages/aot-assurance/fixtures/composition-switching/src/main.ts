/* global document, window */
import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { OrderDesk } from './order-desk.js';

const aurelia = new Aurelia().register(StandardConfiguration).app({
  host: document.querySelector('order-desk')!,
  component: OrderDesk,
});
await aurelia.start();
Object.assign(window, {
  desk: aurelia.root.controller.viewModel as OrderDesk,
  async stopDesk() { await aurelia.stop(true); aurelia.dispose(); },
});
