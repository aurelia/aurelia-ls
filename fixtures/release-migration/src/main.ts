import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';
import { IRouterEvents, RouterConfiguration } from '@aurelia/router';
import { tasksSettled } from '@aurelia/runtime';
import { App } from './app';

const au = new Aurelia().register(StandardConfiguration, RouterConfiguration);
const events: string[] = [];
const bus = au.container.get(IRouterEvents);
bus.subscribe('au:router:navigation-start', () => events.push('start'));
bus.subscribe('au:router:navigation-end', () => events.push('end'));
bus.subscribe('au:router:navigation-cancel', () => events.push('cancel'));
bus.subscribe('au:router:navigation-error', () => events.push('error'));
au.app({ host: document.body, component: App });
Object.assign(window, {
  events, tasksSettled,
  model: (tag: string) => CustomElement.for(document.querySelector(tag)!).viewModel,
});
try {
  await au.start();
  await tasksSettled();
  Object.assign(window, { root: au.root.controller.viewModel });
} catch (error) {
  Object.assign(window, { startup: String(error) });
}
