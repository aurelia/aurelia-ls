import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import { RouterConfiguration } from '@aurelia/router';
import { App } from './app';

const app = new Aurelia()
  .register(StandardConfiguration, RouterConfiguration)
  .app({ host: document.querySelector('review-app')!, component: App });
await app.start();
