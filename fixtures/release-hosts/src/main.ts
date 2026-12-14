import Aurelia from 'aurelia';
import { RouterConfiguration } from '@aurelia/router';
import { App } from './app';

await Aurelia.register(RouterConfiguration)
  .app({ host: document.querySelector('harbor-board')!, component: App })
  .start();
