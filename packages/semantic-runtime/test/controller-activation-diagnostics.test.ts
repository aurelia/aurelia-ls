import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

test('repeated controller activations retain each resolve site but diagnose each source span once', async () => {
  const { root, save, dispose } = routerReviewApp();
  const probe = [
    "import { customAttribute, IViewFactory } from '@aurelia/runtime-html';",
    "import { resolve } from '@aurelia/kernel';",
    "@customAttribute('probe')",
    'export class Probe {',
    '  first = resolve(IViewFactory);',
    '  second = resolve(IViewFactory);',
    '}',
  ].join('\n');
  save('probe.ts', probe);
  save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "import { Probe } from './probe';",
    "import { Card } from './card';",
    "@customElement({ name: 'desk-app', template, dependencies: [Card] }) export class App {}",
    'new Aurelia().register(StandardConfiguration, Probe).app({ host: document.body, component: App }).start();',
  ].join('\n'));
  save('card.ts', [
    "import { customElement } from '@aurelia/runtime-html';",
    "import template from './card.html';",
    "@customElement({ name: 'desk-card', template }) export class Card {}",
  ].join('\n'));
  save('app.html', '<b probe></b><i probe></i><desk-card></desk-card>');
  save('card.html', '<p probe></p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const issues = app.emission.templates.resources
      .flatMap(resource => resource.runtimeAnalysis.runtimeRendering.controllerIssues)
      .filter(issue => issue.frameworkErrorCode === 'AUR0755');
    // Card can be analyzed both as a separate root and as a child of App.
    const controllers = new Set(issues.map(issue => issue.controllerProductHandle));
    expect(controllers.size).toBeGreaterThanOrEqual(3);
    for (const controller of controllers) {
      expect(issues.filter(issue => issue.controllerProductHandle === controller)).toHaveLength(2);
    }

    const diagnostics = (filePath?: string) => app.appDiagnostics({
      kind: 'app-diagnostics', diagnosticProjection: 'type-projection',
      ...(filePath ? { sourceFile: { filePath } } : {}),
    }).value.rows.filter(row => row.frameworkErrorCode === 'AUR0755').map(row => row.source);
    const call = 'resolve(IViewFactory)';
    const expected = [probe.indexOf(call), probe.lastIndexOf(call)]
      .map(start => ({ path: 'probe.ts', start, end: start + call.length }));
    expect(diagnostics()).toMatchObject(expected);
    expect(diagnostics('probe.ts')).toMatchObject(expected);
    expect(diagnostics('app.html')).toEqual([]);
    expect(diagnostics('card.html')).toEqual([]);
  } finally {
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
}, 60_000);
