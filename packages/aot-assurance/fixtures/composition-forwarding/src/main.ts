/* global document, window */
import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { NameEditor } from './name-editor.js';

const aurelia = new Aurelia().register(StandardConfiguration).app({
  host: document.querySelector('name-editor')!,
  component: NameEditor,
});
await aurelia.start();
Object.assign(window, {
  editor: aurelia.root.controller.viewModel as NameEditor,
  async stopEditor() { await aurelia.stop(true); aurelia.dispose(); },
});
