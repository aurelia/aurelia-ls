import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { routerReviewApp } from './support/router-review-app.js';

function badge(before = '', after = '', names = 'keys', fields = '') {
  return `import { keys } from './names';
    ${before}
    export class Badge {
      static $au = { type: 'custom-element', name: 'demo-badge', template: '<p>\${caption}</p>', bindables: ${names} };
      ${fields}
      caption = 'Default';
    }
    ${after}`;
}

async function handoff(component: string, appSetup = '', producer = "export const keys = ['caption'];") {
  const { root, save, dispose } = routerReviewApp();
  try {
    save('names.ts', producer);
    save('badge.ts', component);
    save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
      import { Badge } from './badge';
      ${appSetup}
      @customElement({ name: 'app-root', dependencies: [Badge], template: '<demo-badge caption.bind="text"></demo-badge>' })
      class App { text = 'App'; }
      new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    runtime.frameworkSupport.selectBuildCompilerTarget('rc2');
    try {
      const app = await runtime.openApp({
        analysisDepth: 'runtime-topology', includeAuthoringTemplates: false,
        includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
      });
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      expect(batch.resources.map(r => r.resourceName).sort()).toEqual(['app-root', 'demo-badge']);
      return batch;
    } finally {
      runtime.sessionAnalysisCacheClear();
      runtime.retireWorkspaceIncarnation();
    }
  } finally { dispose(); }
}

function expectLateWrite(batch: Awaited<ReturnType<typeof handoff>>, file: string) {
  for (const resource of batch.resources) {
    expect(resource.state).toBe('open');
    expect(resource.value).toBeNull();
    expect(resource.reasons).toContainEqual(expect.objectContaining({
      reasonKind: 'resource-input-open',
      summary: expect.stringMatching(new RegExp(`${file}\\.ts:\\d+:\\d+.*Badge\\.\\$au`)),
    }));
  }
}

test('the first definition consumes the static class inputs alongside $au', async () => {
  const clean = await handoff(badge('', 'Badge.unrelated = [1]; Badge.unrelated.push(2);', '[]',
    "static bindables = keys; static shadowOptions = { mode: 'open' };"));
  expect(clean.resources.map(r => r.state)).toEqual(['exact', 'exact']);
  expect(clean.compilerResourceImports).toContainEqual(expect.objectContaining({ specifier: './names', localName: 'keys' }));

  expectLateWrite(await handoff(badge('', "Badge.bindables = ['other'];")), 'badge');
  expectLateWrite(await handoff(badge(), "Badge.shadowOptions = { mode: 'open' };"), 'app');
  expectLateWrite(await handoff(badge('', "keys[0] = 'other';", '[]', 'static bindables = keys;')), 'badge');
}, 60_000);
