/* global window */
import { Aurelia } from 'aurelia';
import { MyApp } from './my-app.js';
import './tone.css';

const app = Aurelia.app(MyApp);
await app.start();

Object.assign(window, {
  live: {
    get model() { return app.root.controller.viewModel; },
    async stop() { await app.stop(true); app.dispose(); },
  },
});
