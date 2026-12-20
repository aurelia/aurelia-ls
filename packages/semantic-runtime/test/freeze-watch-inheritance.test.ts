import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const freeze = 'freeze-5ca34bb1f0';
const rule = 'watch-inheritance';
const config = (frameworkProfile: string) => JSON.stringify({ version: 2, frameworkProfile });
const imports = `import { Aurelia, StandardConfiguration, customElement, customAttribute,
  watch as track } from '@aurelia/runtime-html';
import template from './app.html';`;
const start = 'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();';
const base = `import { watch as monitor } from '@aurelia/runtime-html';
  // 🧭
  const key = 'fromBase';
  @monitor('third', 'onThird')
  export class Base {
    fromBase = 0; second = 0; third = 0;
    @monitor('second') @monitor(key, { flush: 'sync' }) report() {}
    onThird() {}
  }
  export class Middle extends Base {}
`;
const program = `${imports}
  import { Middle } from './base';
  const key = 'fromChild';
  @customElement('left-editor') @track('ownClass', 'report')
  class Left extends Middle {
    fromChild = 1; ownClass = 1;
    @track(key) report() {}
  }
  @customAttribute('right-marker') class Right extends Middle {}
  @customElement({ name: 'watch-app', template, dependencies: [Left, Right] }) class App {}
  ${start}
`;

test('watch inheritance follows declared owners across a plain middle class and each concrete resource', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  save('app.ts', program);
  save('watch-provider.ts', "export { watch } from '@aurelia/runtime-html';");
  save('base.ts', base);
  save('app.html', '<left-editor right-marker></left-editor>');
  save('aurelia.project.json', config('installed'));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  async function inspect() {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', projectKey });
    const definitions = app.resourceDefinitions({ size: 100 }).value.rows;
    const watches = app.runtimeWatchers({ size: 100 }).value.rows;
    return {
      app,
      metadata: definitions.find(row => row.name === 'left-editor')!.watches,
      order: (name: string) => watches.filter(row => row.definitionName === name && row.renderingDefinitionName === 'watch-app')
        .map(row => row.expressionPropertyKey),
    };
  }
  try {
    const rc = await inspect();
    expect(rc.order('right-marker')).toEqual([]);
    expect(rc.order('left-editor')).toEqual(['ownClass', 'fromChild']);
    const report = runtime.frameworkReport({ projectKey, compareTo: freeze });
    const sites = assessFrameworkMigration(report).rows.filter(row => row.rule === rule && row.source);
    expect(sites).toHaveLength(6);
    for (const receiver of ['Left', 'Right']) {
      const watches = sites.filter(site => site.placement?.label === receiver);
      expect(watches.map(site => base.slice(site.source!.start, site.source!.end))).toEqual([
        "@monitor('third', 'onThird')", "@monitor('second')", "@monitor(key, { flush: 'sync' })",
      ]);
      for (const { status, source, placement, after } of watches) {
        expect(status).toBe('changed');
        expect(source!.filePath).toBe(path.join(root, 'base.ts'));
        expect(placement!.filePath).toBe(path.join(root, 'app.ts'));
        expect(program.slice(placement!.start, placement!.end)).toBe(receiver);
        expect(after).toContain(`${receiver} inherits`);
      }
      expect(watches[0]?.before).toContain('does not inherit');
      expect(watches[1]?.before).toContain('first instance');
    }
    expect(rc.app.isCurrent()).toBe(true);
    save('aurelia.project.json', config(freeze));
    const preview = await inspect();
    expect(receipt(report)!.isCurrent()).toBe(false);
    const inherited = ['fromBase', 'second', 'third'];
    expect(preview.order('right-marker')).toEqual(inherited);
    expect(preview.order('left-editor')).toEqual([...inherited, 'fromChild', 'ownClass']);
    expect(preview.metadata.find(row => row.expressionPropertyKeyText === 'fromBase')).toMatchObject({
      callbackKind: 'function', flush: 'sync', callbackSource: { path: 'base.ts', start: base.indexOf('report()') },
    });
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', freeze] as const) {
      const reversed = runtime.frameworkReport({ projectKey, compareTo }).value;
      const changes = reversed.changes.filter(row => row.rule === rule);
      expect(changes).toHaveLength(compareTo.startsWith('2.') ? 6 : 0);
      expect(reversed.unchanged.filter(row => row.rule === rule)).toHaveLength(6 - changes.length);
    }
    save('base.ts', base.replace('fromBase', 'nextBase'));
    expect((await inspect()).order('right-marker')).toEqual(['nextBase', 'second', 'third']);
    expect(preview.app.isCurrent()).toBe(false);
    // A real value re-export is safe when there is just one possible
    // implementation. The decorator source remains on the base.
    save('base.ts', base.replace('@aurelia/runtime-html', './watch-provider'));
    expect((await inspect()).order('right-marker')).toEqual(inherited);
    save('base.ts', base);
    expect((await inspect()).metadata).toEqual(preview.metadata);
    save('aurelia.project.json', config('installed'));
    expect((await inspect()).metadata).toEqual(rc.metadata);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a subclass class watch can affect an existing base definition, not an unrelated same-named decorator', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const source = `${imports}
    function watch(_key: string) { return () => {}; }
    @customElement('base-editor') class Base { @watch('foreign') handler() {} }
    @track('child', 'onChange')
    @customElement({name:'watch-app', template})
    class App extends Base { child = ''; onChange() {} }
    ${start}`;
  save('app.ts', source);
  save('app.html', '<p>Ready</p>');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const check = () => runtime.frameworkReport({ projectKey, compareTo: freeze }).value;
    const report = check();
    const sites = report.changes.filter(row => row.rule === rule);
    expect(sites).toMatchObject([{
      before: expect.stringContaining('base definition of Base'), after: expect.stringContaining('not added'),
      placement: { label: 'Base' },
    }]);
    expect(source.slice(sites[0]!.start, sites[0]!.end)).toEqual("@track('child', 'onChange')");
    save('app.ts', source.replace("@customElement('base-editor')", ''));
    expect(check().active.observations.filter(row => row.rule === rule)).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('a base importing its own copy of the same version cannot lend decorator metadata to the app', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const pkg = 'nested/node_modules/@aurelia/runtime-html/';
  mkdirSync(path.join(root, pkg), { recursive: true });
  save(pkg + 'package.json', JSON.stringify({
    name: '@aurelia/runtime-html', version: '2.0.0-rc.2', main: './index.js', types: './index.d.ts',
  }));
  save(pkg + 'index.d.ts', 'export declare function watch(key: string): MethodDecorator;');
  save(pkg + 'index.js', 'throw Error("project code is not an oracle");');
  save('nested/base.ts', `import { watch } from '@aurelia/runtime-html';
    export class Base { @watch('name') update() {} }`);
  save('nested/barrel.ts', "export { watch } from '@aurelia/runtime-html';");
  const source = `${imports}
    import { Base } from './nested/base';
    @customElement({name:'watch-app', template}) class App extends Base { name = ''; }
    ${start}`;
  save('app.ts', source);
  save('app.html', '<p>Ready</p>');
  save('aurelia.project.json', config(freeze));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp();
    const report = runtime.frameworkReport({ projectKey: app.project.projectKey, compareTo: '2.0.0-rc.2' });
    expect(assessFrameworkMigration(report).rows.filter(row => row.rule === rule && row.source))
      .toMatchObject([{ status: 'unknown', placement: { label: 'App' } }]);
    expect(app.resourceDefinitions({ size: 100 }).value.rows.find(row => row.name === 'watch-app')?.watches).toEqual([]);
    // An unrelated direct runtime-html import cannot vouch for a decorator
    // brought into the same file through a private runtime's barrel.
    save('app.ts', source.replace("import { Base } from './nested/base';", `
      import { watch } from './nested/barrel';
      class Base { @watch('name') update() {} }`));
    const barrel = await runtime.openApp();
    expect(barrel.resourceDefinitions({ size: 100 }).value.rows.find(row => row.name === 'watch-app')?.watches).toEqual([]);
    expect(barrel.emission.framework.observations.filter(row => row.rule === rule && row.state === 'known')).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('do not rename a shared inherited watch key for only one subclass', async () => {
  const { root, save, dispose } = linkedRouterReviewApp();
  const source = `${imports}
    class Base { @track('station') apply() {} }
    @customElement('other-app') class Other extends Base { station = 'South'; }
    @customElement({name:'watch-app', template}) class App extends Base { station = 'North'; }
    ${start}`;
  save('app.ts', source);
  save('app.html', '<input value.bind="station">');
  save('aurelia.project.json', config(freeze));
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const plan = async (declaration = false) => (await runtime.answerAppQuery({
      inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation', includeAuthoringTemplates: true, appRetention: 'retain-app',
      kind: declaration ? 'template-rename-from-typescript' : 'template-rename',
      cursor: declaration
        ? { filePath: path.join(root, 'app.ts'), offset: source.indexOf("station = 'North'") + 1, line: 0, character: 0 }
        : { filePath: path.join(root, 'app.html'), offset: 20, line: 0, character: 20 },
      newName: 'depot',
    })).value as SemanticTemplateRenameResult;
    const blocked = await plan();
    expect(blocked, blocked.displayText).toMatchObject({ status: 'not-available', edits: [] });
    expect(blocked.displayText).toMatch(/watch/iu);
    expect(await plan(true)).toMatchObject({ status: 'not-available', edits: [] });
    save('app.ts', source.replace("@track('station') apply() {}", '').replace("station = 'North';", "station = 'North'; @track('station') apply() {}"));
    const owned = await plan();
    expect(owned.status, owned.displayText).toBe('available');
    expect(owned.edits.map(edit => edit.editKind)).toEqual(['template-usage', 'typescript-reference', 'watch-expression']);
    save('app.ts', source);
    expect(await plan()).toMatchObject({ status: 'not-available', edits: [] });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
