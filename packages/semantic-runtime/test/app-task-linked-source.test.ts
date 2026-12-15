import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { LATEST_ROUTER_MIGRATION_TARGET } from '../src/framework/versions.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

test('a linked runtime source on another volume does not hide the application AppTask', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  // Keep the package outside the project. On Windows the temp directory and
  // checkout can be on different volumes, with no relative path between them.
  const kit = mkdtempSync(path.join(realpathSync(tmpdir()), 'app-task-card-'));
  try {
    mkdirSync(path.join(kit, 'src'));
    writeFileSync(path.join(kit, 'package.json'), JSON.stringify({
      name: '@example/card', version: '1.0.0', type: 'module',
      exports: { '.': { types: './src/index.d.ts', import: './src/index.js' } },
    }));
    writeFileSync(path.join(kit, 'src/index.d.ts'), 'export declare class Card {}');
    writeFileSync(path.join(kit, 'src/index.js'),
      "export class Card { static $au = { type: 'custom-element', name: 'task-card', template: 'Card' }; }");
    const packages = path.join(root, 'node_modules', '@example');
    mkdirSync(packages, { recursive: true });
    symlinkSync(kit, path.join(packages, 'card'), process.platform === 'win32' ? 'junction' : 'dir');
    save('package.json', JSON.stringify({ type: 'module', dependencies: { '@example/card': '1.0.0' } }));
    const source = `import { AppTask } from '@aurelia/runtime-html';
import { IRouter } from '@aurelia/router';
import * as kit from '@example/card';
` + declarations.replace('StandardConfiguration,RouterConfiguration)', `StandardConfiguration,RouterConfiguration,kit,
  AppTask.creating(IRouter, service => { void service.load('reports'); }))`);
    save('app.ts', source);
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{ rootDir: root, projectKey: 'ops' }] });
    try {
      const app = await runtime.openApp({
        projectKey: 'ops', analysisDepth: 'runtime-topology', telemetry: { inquiryProfile: 'aot' },
      });
      const linked = app.emission.configuration.sources.map(s => path.resolve(root, s.admission.path));
      expect(linked).toContain(path.join(kit, 'src/index.js'));
      const result = runtime.routerMigration({
        projectKey: 'ops', target: LATEST_ROUTER_MIGRATION_TARGET, inquiryProfile: 'lsp-cursor',
        kind: 'imperative', source: { filePath: path.join(root, 'app.ts') }, page: { size: 20 },
      });
      expect(result.value.rows).toMatchObject([{
        source: { start: source.indexOf("'reports'", source.indexOf('service.load(')) },
        status: 'changed',
        before: { destination: { component: 'Archive' } },
        after: { destination: { component: 'Report' } },
      }]);
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally {
    dispose();
    rmSync(kit, { recursive: true, force: true });
  }
}, 90_000);
