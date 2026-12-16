import { expect, test } from 'vitest';
import {
  createSemanticRuntime,
  type SemanticTemplateDocumentOwnershipResult,
} from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';

test('detailed document ownership joins routes and compiled elements by product, not by component or tag name', async () => {
  const app = routerReviewApp();
  app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import { route, RouterConfiguration } from '@aurelia/router';
import { Pane as Left } from './west';
import { Pane as Right } from './east';
import template from './app.html';
@route({routes:[{id:'one',path:'north',component:Left},{id:'two',path:'south',component:Right}]})
@customElement({ name:'desk-app', template }) export class App {}
new Aurelia().register(StandardConfiguration, RouterConfiguration).app({ host: document.body, component: App }).start();`);
  app.save('app.html', '<au-viewport></au-viewport>');
  app.save('shared.html', '<status-ribbon></status-ribbon>');
  for (const dir of ['west', 'east']) {
    app.save(dir + '.ts', `import { customElement } from '@aurelia/runtime-html';
import template from './shared.html';
@customElement({ name:'status-ribbon', template:'${dir}' }) class Badge {}
@customElement({ name:'pane-${dir}', template, dependencies:[Badge] }) export class Pane {}`);
  }
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const read = async (detail: 'compact' | 'handles') => {
      const result = await runtime.answerAppQuery({ kind: 'template-document-ownership', detail, appRetention: 'retain-app' });
      expect(result.result).toBe('answered');
      return result.value as SemanticTemplateDocumentOwnershipResult;
    };
    const plain = await read('compact');
    const full = await read('handles');
    expect(plain).not.toHaveProperty('features');
    expect(full.components.map(({ handles: _, ...row }) => row)).toEqual(plain.components);
    expect(full.sources).toEqual(plain.sources);
    const target = (index: number | null) => index == null ? null : full.components[index]?.targetDeclarationSource?.path;
    const features = full.features!;
    const roots = features.filter(row => row.kind === 'root');
    expect(roots.map(row => target(row.componentIndex))).toEqual(['app.ts']);
    const routes = features.filter(row => row.kind === 'route');
    expect(routes.map(row => [row.id, row.paths, target(row.componentIndex), row.source?.path]))
      .toEqual([['one', ['north'], 'west.ts', 'app.ts'], ['two', ['south'], 'east.ts', 'app.ts']]);
    const uses = features.filter(row => row.kind === 'use').filter(row => row.lookup === 'status-ribbon');
    expect(uses.map(row => [row.source?.path, target(row.consumerIndex), target(row.componentIndex)]).sort())
      .toEqual([['shared.html', 'east.ts', 'east.ts'], ['shared.html', 'west.ts', 'west.ts']]);
    expect(await read('compact')).toEqual(plain);
  } finally {
    runtime.retireWorkspaceIncarnation();
    app.dispose();
  }
}, 90_000);
