import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';

const open = document.querySelector('#open');
const close = document.querySelector('#close');
const panel = document.querySelector('main');
let app;

open.addEventListener('click', async () => {
  open.disabled = true;
  const { Shift } = await import('@dispatch/shift');
  const host = panel.appendChild(document.createElement('section'));
  app = new Aurelia().register(StandardConfiguration).app({ host, component: Shift });
  await app.start();
  close.disabled = false;
});

close.addEventListener('click', async () => {
  close.disabled = true;
  await app.stop(true);
  app.dispose();
  panel.replaceChildren();
  open.disabled = false;
});
