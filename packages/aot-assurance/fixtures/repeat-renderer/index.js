// Keep this independent of the nested scope app: the renderer itself changes the provider world.
import { Registration } from '@aurelia/kernel';
import { Aurelia, CustomElement, IRenderer, StandardConfiguration, TextBindingRenderer } from '@aurelia/runtime-html';
export { tasksSettled } from '@aurelia/runtime';

const stock = new TextBindingRenderer();
const override = {
  target: stock.target,
  render(controller, target, instruction, ...services) {
    const copy = { ...instruction };
    if (copy.from.name !== 'original') throw new Error('Missing ordinary source');
    copy.from = { ...copy.from, name: 'revised' };
    stock.render(controller, target, copy, ...services);
  },
};

const Root = CustomElement.define({ name: 'renderer-control', template: '<h1>${original}</h1>' }, class {
  original = 'ordinary';
  revised = 'custom';
});

export function start(host) {
  const au = new Aurelia().register(Registration.instance(IRenderer, override), StandardConfiguration)
    .app({ component: Root, host });
  au.start();
  return au;
}
