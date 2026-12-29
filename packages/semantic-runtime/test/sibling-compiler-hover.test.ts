import assert from 'node:assert/strict';
import path from 'node:path';
import { utimesSync } from 'node:fs';
import { test } from 'vitest';
import { ManagedSemanticWorkspaceOperationStaleError, ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { presentEditorCursor } from '../src/api/editor-cursor.js';
import { routerReviewApp } from './support/router-review-app.js';

test('a paid sibling tag can be presented without widening; it cannot survive a source or presentation change', async () => {
  const { root, save, dispose } = routerReviewApp();
  const app = path.join(root, 'app.html');
  const sibling = path.join(root, 'peer.html');
  const markup = '<p>🚆</p><fare-card amount.bind="price"></fare-card>';
  save('app.html', '<peer-screen></peer-screen>');
  save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html'; import { Screen } from './peer';",
    "@customElement({ name: 'board-app', template, dependencies: [Screen] }) export class Board {}",
    "new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();",
  ].join('\n'));
  save('peer.html', markup);
  save('peer.ts', [
    "import { customElement } from '@aurelia/runtime-html'; import template from './peer.html';",
    "import { Rail } from './rail';",
    "@customElement({ name: 'peer-screen', template, dependencies: [Rail] }) export class Screen { price = 3; }",
  ].join('\n'));
  const declare = (name: string) => {
    save('rail.ts', `import { bindable, customElement } from '@aurelia/runtime-html';
      @customElement({ name: '${name}', aliases: ['fare-card'], template: '' })
      export class Rail { @bindable amount = 0; }`);
    utimesSync(path.join(root, 'rail.ts'), 1700000000, 1700000000);
  };
  declare('rail-rate');
  let presentation = {};
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root, activeTemplateIdentity: () => presentation });
  const locate = (token: string) => {
    const offset = markup.indexOf(token) + 2;
    return { filePath: sibling, line: 0, offset, character: offset };
  };
  const display = (token: string, beforeDelivery?: () => void) => session[presentEditorCursor](
    'hover', sibling, () => locate(token),
    row => {
      if (row.kind !== 'hover') throw new Error('Expected a tag hover');
      beforeDelivery?.();
      return row.answer.value.selectedDefinition?.name;
    }, () => {},
  )?.value;
  const common = { appRetention: 'retain-app', includeAuthoringTemplates: true, analysisDepth: 'binding-observation',
    diagnosticProjection: 'type-projection' } as const;
  try {
    assert.equal(display('fare-card'), undefined);
    await session.run(({ runtime }) => runtime.answerAppQuery({ ...common, sourceFilePath: app, sourceFile: { filePath: app },
      kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics' }));
    assert.equal(display('fare-card'), 'rail-rate');
    assert.equal(display('/fare-card'), 'rail-rate');
    assert.equal(display('amount'), undefined);
    assert.equal(display('price'), undefined);
    assert.equal(display('fare-card', () => { presentation = {}; }), undefined);
    assert.throws(() => display('fare-card', () => declare('city-rate')), ManagedSemanticWorkspaceOperationStaleError);
    const next = await session.run(({ runtime }) => runtime.templateHover({ ...common, kind: 'template-cursor-info',
      cursor: locate('fare-card'), sourceFilePath: sibling, inquiryProfile: 'lsp-cursor' }));
    assert.equal(next.value.selectedDefinition?.name, 'city-rate');
  } finally { await session.dispose(); dispose(); }
}, 60_000);

test('a different active document does not turn a covered file into a compiler-only sibling', async () => {
  const { root, save, dispose } = routerReviewApp();
  const names = ['North', 'South', 'West'];
  const files = names.map(name => path.join(root, name.toLowerCase() + '.html'));
  const markup = '<fare-card></fare-card>';
  save('rail.ts', "import { customElement } from '@aurelia/runtime-html'; "
    + "@customElement({ name: 'fare-card', template: '' }) export class Rail {}");
  for (const name of names) {
    save(name.toLowerCase() + '.html', markup);
    save(name.toLowerCase() + '.ts', [
      "import { customElement } from '@aurelia/runtime-html'; import { Rail } from './rail';",
      `import template from './${name.toLowerCase()}.html';`,
      `@customElement({ name: '${name.toLowerCase()}-panel', template, dependencies: [Rail] }) export class ${name} {}`,
    ].join('\n'));
  }
  save('app.html', names.map(name => `<${name.toLowerCase()}-panel></${name.toLowerCase()}-panel>`).join(''));
  save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...names.map(name => `import { ${name} } from './${name.toLowerCase()}';`),
    "@customElement({ name: 'board-app', template, dependencies: [North, South, West] }) export class Board {}",
    "new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();",
  ].join('\n'));
  const active = {};
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: root, activeTemplateIdentity: () => active });
  const locate = (filePath: string) => ({ filePath, line: 0, offset: 2, character: 2 });
  const hover = (file: string) => session[presentEditorCursor]('hover', file, () => locate(file), row => {
    if (row.kind !== 'hover') throw new Error('Expected hover');
    return 'kind' in row.answer.value ? row.answer.value.kind : 'ordinary';
  }, () => {})?.value;
  const base = { analysisDepth: 'binding-observation', appRetention: 'retain-app',
    includeAuthoringTemplates: true, diagnosticProjection: 'type-projection' } as const;
  const check = (filePath: string) => session.run(({ runtime }) => runtime.answerAppQuery({
    ...base, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath }, sourceFilePath: filePath,
  }));
  const count = () => session.tryAnalysisCacheOverview({}, ({ value }) => value.cachedApps[0]?.runtimeTemplateFileCount);
  try {
    await check(files[0]!);
    assert.equal(count(), 1);
    assert.equal(hover(files[1]!), 'mounted-resource');
    assert.equal(count(), 1);
    await check(files[1]!);
    assert.equal(count(), 2);
    assert.equal(hover(files[2]!), 'mounted-resource');
    assert.notEqual(hover(files[0]!), 'mounted-resource');
    const full = await session.run(({ runtime }) => runtime.templateHover({ ...base,
      kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', cursor: locate(files[0]!), sourceFilePath: files[0]!,
    }));
    assert.equal(full.value.selectedDefinition?.name, 'fare-card');
  } finally { await session.dispose(); dispose(); }
}, 60_000);
