import { Aurelia, StandardConfiguration, SVGAnalyzer } from '@aurelia/runtime-html';
import { RuntimeObserverWriteErrorsApp } from './runtime-observer-write-errors-app.js';

void new Aurelia()
  .register(StandardConfiguration, SVGAnalyzer)
  .app({
    host: globalThis.document.body,
    component: RuntimeObserverWriteErrorsApp,
  })
  .start();
