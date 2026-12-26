import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { SemanticRuntimeAppQueryRequest, SemanticTemplateReferencesResult } from '../src/api/contracts.js';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { AureliaAppWorldProjectComputationService } from '../src/configuration/app-analysis-computation.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';

function board(dormant = false) {
  const { root, save, dispose } = routerReviewApp();
  const names = ['North', 'South', 'West'];
  const file = (name: string) => path.join(root, name);
  const input = new SemanticRuntimeProjectInputAuthority();
  const change = (name: string, value: string) => {
    save(name, value);
    input.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, file(name))]);
  };
  const entry = (members: string[]) => [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    ...members.map(name => `import { ${name} } from './${name.toLowerCase()}';`),
    `@customElement({ name: 'board-app', template, dependencies: [${members.join(',')}] }) export class Board {}`,
    'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();',
  ].join('\n');
  const view = '<p>${title}</p>';
  const owner = (name: string, title = 'title') => [
    "import { customElement } from '@aurelia/runtime-html';",
    `import template from './${name.toLowerCase()}.html';`,
    `@customElement({name:'${name.toLowerCase()}-panel',template}) export class ${name} { ${title} = 'Ready'; }`,
  ].join('\n');
  save('app.ts', entry(names));
  save('app.html', names.map(name => `<${name.toLowerCase()}-panel></${name.toLowerCase()}-panel>`).join(''));
  for (const name of names) {
    save(name.toLowerCase() + '.html', view);
    save(name.toLowerCase() + '.ts', owner(name));
  }
  if (dormant) {
    save('extra.html', '<b>${title}</b>');
    save('extra.ts', [
      "import { customElement } from '@aurelia/runtime-html';",
      "import { North } from './north';",
      "import template from './extra.html';",
      "@customElement({name:'extra-panel',template}) export class Extra extends North {}",
    ].join('\n'));
  }
  const tokens = new Map(names.map(name => [name.toLowerCase() + '.html', {}]));
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: root, projectInputAuthority: input,
    activeTemplateIdentity: absolute => tokens.get(path.basename(absolute)) ?? null,
  });
  const ask = (request: SemanticRuntimeAppQueryRequest) => session.run(({ runtime }) => runtime.answerAppQuery(request));
  const options = { appRetention: 'retain-app', analysisDepth: 'binding-observation',
    includeAuthoringTemplates: true, diagnosticProjection: 'type-projection' } as const;
  const diagnostic = (name: string) => ask({
    ...options, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFilePath: file(name),
    sourceFile: { filePath: file(name) }, page: { size: 200 },
  });
  const references = async () => {
    const filePath = file('north.html');
    const offset = view.indexOf('title') + 1;
    const result = await ask({
      ...options, kind: 'template-references', inquiryProfile: 'lsp-cursor', sourceFilePath: filePath,
      cursor: { filePath, line: 0, character: offset, offset }, page: { size: 200 }, includeDeclaration: true,
    });
    expect(result.result).toBe('answered');
    return (result.value as SemanticTemplateReferencesResult).rows.map(row => row.source?.path).sort();
  };
  return {
    diagnostic, references, tokens,
    cache: () => session.tryAnalysisCacheOverview({}, r => r.value.cachedApps[0]),
    breakLabel: (bad: boolean) => change('north.ts', owner('North', bad ? 'other' : 'title')),
    unmountSouth: () => change('app.ts', entry(['North', 'West'])),
    async close() { await session.dispose(); dispose(); },
  };
}

test('a refresh reconstructs only previously diagnosed active templates, not every open document', async () => {
  const app = board();
  const prepare = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
  try {
    expect((await app.diagnostic('north.html')).value).toMatchObject({ rows: [] });
    expect(app.cache()?.runtimeTemplateFileCount).toBe(1);
    await app.diagnostic('south.html');
    expect(app.cache()?.runtimeTemplateFileCount).toBe(2);
    // Promotion to a complete app keeps the demand history, not the answers.
    expect(await app.references()).toContain('north.html');
    prepare.mockClear();
    app.breakLabel(true);
    expect((await app.diagnostic('north.html')).value).toMatchObject({
      rows: [{ diagnosticKind: 'missing-expression-member', source: { path: 'north.html', start: 5, end: 10 } }],
    });
    expect(app.cache()?.runtimeTemplateFileCount).toBe(2);
    await app.diagnostic('south.html');
    expect(prepare).toHaveBeenCalledOnce();
    // A close and reopen at the same path does not inherit the earlier presentation.
    app.tokens.set('south.html', {});
    app.breakLabel(false);
    expect((await app.diagnostic('north.html')).value).toMatchObject({ rows: [] });
    expect(app.cache()?.runtimeTemplateFileCount).toBe(1);
    await app.diagnostic('south.html');
    app.unmountSouth();
    await app.diagnostic('north.html');
    expect(app.cache()?.runtimeTemplateFileCount).toBe(1);
    expect(app.cache()?.authoringTemplateSourceFileCount).toBe(1);
  } finally { prepare.mockRestore(); await app.close(); }
}, 60_000);

test('a sibling prepared for a refresh but never requested does not keep priming future edits', async () => {
  const app = board();
  try {
    await app.diagnostic('north.html');
    await app.diagnostic('south.html');
    app.breakLabel(true);
    await app.diagnostic('north.html');
    expect(app.cache()?.runtimeTemplateFileCount).toBe(2);
    app.breakLabel(false);
    await app.diagnostic('north.html');
    expect(app.cache()?.runtimeTemplateFileCount).toBe(1);
  } finally { await app.close(); }
}, 60_000);

test.each([false, true])('a script-first refresh can serve references only with a complete compiler selection (dormant: %s)', async dormant => {
  const app = board(dormant);
  const prepare = vi.spyOn(AureliaAppWorldProjectComputationService.prototype, 'prepare');
  try {
    await app.diagnostic('north.html');
    await app.diagnostic('south.html');
    app.breakLabel(true);
    await app.diagnostic('app.ts');
    prepare.mockClear();
    await app.diagnostic('north.html');
    await app.diagnostic('south.html');
    expect(prepare).not.toHaveBeenCalled();
    app.breakLabel(false);
    await app.diagnostic('app.ts');
    prepare.mockClear();
    const paths = await app.references();
    expect(paths).toContain('north.html');
    expect(paths.includes('extra.html')).toBe(dormant);
    expect(prepare).toHaveBeenCalledTimes(dormant ? 1 : 0);
  } finally { prepare.mockRestore(); await app.close(); }
}, 60_000);
