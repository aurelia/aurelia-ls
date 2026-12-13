/* global document, window */
import { Registration } from 'aurelia';
import { Aurelia, ISanitizer, StandardConfiguration } from '@aurelia/runtime-html';
import { OrderApp } from './order-app.js';

// A test marker, not a sanitizer: only the transferred binding should use the root converter.
const rootConversions: string[] = [];
const aurelia = new Aurelia().register(StandardConfiguration, Registration.instance(ISanitizer, {
  sanitize(value: string) {
    rootConversions.push(value);
    return `root:${value}`;
  },
})).app({
  host: document.querySelector('order-app')!,
  component: OrderApp,
});
await aurelia.start();
Object.assign(window, {
  __orderAssurance: {
    app: aurelia.root.controller.viewModel as OrderApp,
    rootConversions,
    async stop() { await aurelia.stop(true); aurelia.dispose(); },
  },
});
