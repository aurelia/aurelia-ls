import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { AureliaAppWorldProjectComputationService } from '../src/configuration/app-analysis-computation.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';

test('a current-document preflight and an optional diagnostic hit leave sibling refresh work available', async () => {
  const { root, save, dispose } = routerReviewApp();
  const names = ['North', 'South', 'West'];
  for (const name of names) {
    save(`${name}.ts`, [
      "import { customElement } from '@aurelia/runtime-html';",
      `import template from './${name}.html';`,
      `@customElement({ name: '${name.toLowerCase()}-task', template }) export class ${name} { label = 'A'; }`,
    ].join('\n'));
    save(`${name}.html`, '<p>${label}</p>');
  }
  const owner = [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...names.map(name => `import { ${name} } from './${name}';`),
    `@customElement({ name: 'board-app', template, dependencies: [${names.join(',')}] }) export class App { count = 1; }`,
    'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();',
  ].join('\n');
  save('app.ts', owner);
  save('app.html', '<p>${count}</p><north-task></north-task><south-task></south-task><west-task></west-task>');
  const input = new SemanticRuntimeProjectInputAuthority();
  const presentations = new Map(['app', ...names].map(name => [name.toLowerCase(), {}]));
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: root, projectInputAuthority: input,
    activeTemplateIdentity: file => presentations.get(path.basename(file, '.html').toLowerCase()) ?? null,
  });
  const read = (name: string, preflight = false) => {
    const filePath = path.join(root, name + '.html');
    return session.run(({ runtime }) => runtime.answerAppQuery({
      kind: preflight ? 'template-diagnostics' : 'app-diagnostics',
      inquiryProfile: preflight ? 'lsp-cursor' : 'lsp-diagnostics',
      sourceFile: { filePath }, sourceFilePath: filePath, page: { size: 200 },
      appRetention: 'retain-app', analysisDepth: 'binding-observation',
      includeAuthoringTemplates: true, diagnosticProjection: 'type-projection',
    }));
  };
  const count = () => session.tryAnalysisCacheOverview({}, r => r.value.cachedApps[0]?.runtimeTemplateFileCount);
  const build = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
  try {
    await read('app');
    await read('North');
    await read('South');
    expect(count()).toBe(3);
    for (const hit of [false, true]) {
      save('app.ts', hit ? owner : owner.replace('count = 1', 'other = 1'));
      input.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, path.join(root, 'app.ts'))]);
      // Automatic actions can ask for template diagnostics before the actual Problems pull.
      await read('app', true);
      expect(count()).toBe(1);
      build.mockClear();
      if (hit) {
        expect((await read('app')).value).toMatchObject({ rows: [] });
        expect(build).not.toHaveBeenCalled();
      }
      expect((await read('North')).value).toMatchObject({ rows: [] });
      expect(count(), hit ? 'existing-scope diagnostic hit' : 'template preflight only').toBe(3);
      await read('South');
      const current = await read('app');
      expect(current.value).toMatchObject({ rows: hit ? [] : [{ diagnosticKind: 'missing-expression-member' }] });
      expect(build).toHaveBeenCalledOnce();
    }
  } finally { build.mockRestore(); await session.dispose(); dispose(); }
}, 60_000);
