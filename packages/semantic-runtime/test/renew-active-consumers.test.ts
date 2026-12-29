import { utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { ResourceDefinitionConverger } from '../src/resources/resource-definition-converger.js';
import { ResourceRecognitionProjectPass } from '../src/resources/resource-recognition-project-pass.js';
import { routerReviewApp } from './support/router-review-app.js';

test('run the metadata consumer and its inherited reader on edit, but rebuild on a silent writer change', async () => {
  const { root, save, dispose } = routerReviewApp();
  const write = (name: string, value: string) => {
    save(name, value);
    utimesSync(path.join(root, name), 1700000000, 1700000000);
  };
  write('vendor.d.ts', 'export declare const service:any;');
  write('base.ts', `import { bindable } from '@aurelia/runtime-html';
    function field() { return { set: (x: string) => x }; }
    export class Parent { @bindable(field()) price = 1; }`);
  const writer = `import { customElement } from '@aurelia/runtime-html';
    import { Parent } from './base';
    import { service } from './vendor';
    function tag() { return 'live-card'; }
    @customElement({ name: tag(), detail: service.start().then(service.more()), template: '<b></b>' })
    export class Live extends Parent {}`;
  write('live.ts', writer);
  const markup = '<live-card></live-card><p>${label}</p>';
  const changed = markup.replace('label', 'other');
  write('app.html', markup);
  write('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { Live } from './live';
    import template from './app.html';
    @customElement({ name:'board-app', template, dependencies:[Live] }) export class Board { label = 'Text'; }
    new Aurelia().register(StandardConfiguration).app({ host:document.body, component:Board }).start();`);
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const full = vi.spyOn(ResourceRecognitionProjectPass.prototype, 'recognizeAndEmit');
  const drivers = vi.spyOn(ResourceDefinitionConverger.prototype, 'verifyActiveDefinitions');
  const file = path.join(root, 'app.html');
  const ask = () => runtime.templateHover({
    sourceFilePath: file, kind:'template-cursor-info', appRetention:'retain-app', inquiryProfile:'lsp-cursor',
    cursor: { filePath: file, line:0, character:2, offset:2 }, analysisDepth:'binding-observation',
    diagnosticProjection:'type-projection', includeAuthoringTemplates:true,
  });
  try {
    expect((await ask()).value.selectedDefinition?.name).toBe('live-card');
    write('app.html', changed);
    const held = await ask();
    expect(held.value.selectedDefinition?.name).toBe('live-card');
    expect(full).toHaveBeenCalledTimes(1);
    expect(drivers.mock.calls.map(([context]) => context.moduleKey)).toEqual(['live.ts']);
    write('live.ts', writer.replace('live-card', 'next-card'));
    expect(receipt(held)?.isCurrent()).toBe(false);
    expect((await ask()).value.selectedDefinition).toBeNull();
    expect(full).toHaveBeenCalledTimes(2);
    write('live.ts', writer);
    expect((await ask()).value.selectedDefinition?.name).toBe('live-card');
    expect(full).toHaveBeenCalledTimes(3);
    write('app.html', markup);
    expect((await ask()).value.selectedDefinition?.name).toBe('live-card');
    expect(full).toHaveBeenCalledTimes(3);
    expect(drivers).toHaveBeenCalledTimes(2);
  } finally { full.mockRestore(); drivers.mockRestore(); runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
