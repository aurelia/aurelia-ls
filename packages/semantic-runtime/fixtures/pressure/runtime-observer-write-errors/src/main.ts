import { Aurelia, StandardConfiguration, SVGAnalyzer } from '@aurelia/runtime-html';
import { RuntimeObserverWriteErrorsApp } from './runtime-observer-write-errors-app';

new Aurelia()
  .register(StandardConfiguration, SVGAnalyzer)
  .app({
    host: document.body,
    component: RuntimeObserverWriteErrorsApp,
  })
  .start();
