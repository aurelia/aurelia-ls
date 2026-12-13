// Supplemental scope discriminator, not a timed application.
import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';
export { tasksSettled } from '@aurelia/runtime';

let initial;
const Root = CustomElement.define({
  name: 'scope-control',
  template: `<section repeat.for="i of groups; key: id">
    <p>\${i.message}</p>
    <div repeat.for="child of i.children; key: id">
      <b>\${i.message}</b><small>\${child.message}</small>
    </div>
    <aside repeat.for="i of i.children; key: id">
      <span>\${i.message}</span><em>\${$parent.i.message}</em>
    </aside>
  </section>`,
}, class {
  constructor() {
    this.groups = initial;
    this.i = { message: 'wrong outer scope' };
  }
});

export function start(host, groups) {
  initial = groups;
  const au = new Aurelia().register(StandardConfiguration).app({ component: Root, host });
  au.start();
  return au;
}
