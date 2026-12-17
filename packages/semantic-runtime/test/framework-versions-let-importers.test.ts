import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { metadataInstall } from './framework-package-fixture.js';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { LetBindingInstruction } from '../src/template/instruction-ir.js';

test('one file can admit separate compiler instances through re-exported and customized registries and browser defaults', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-let-importer-'));
  function write(file: string, value: string | object) {
    const absolute = path.join(root, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, typeof value === 'string' ? value : JSON.stringify(value));
  }
  function install(base: string, name: string, version: string, declarations = 'export {};') {
    const pkg = path.join(base, 'node_modules', name);
    write(path.join(pkg, 'package.json'), { name, version, type: 'module', types: 'index.d.ts', main: 'index.js' });
    write(path.join(pkg, 'index.d.ts'), declarations);
    write(path.join(pkg, 'index.js'), 'throw Error("Project JavaScript must not execute");');
  }
  function runtimeHtml(base: string, version: string) {
    install(base, '@aurelia/runtime-html', version, [
      'export declare class Aurelia { register(...args: unknown[]): this; app(args: object): this; start(): this; }',
      'interface Registry { customize(config: () => void): Registry; }',
      'export declare const StandardConfiguration: Registry;',
      'export declare function customElement(x: object): (...args: unknown[]) => void;',
    ].join('\n'));
    for (const pkg of ['template-compiler', 'expression-parser', 'runtime']) install(base, '@aurelia/' + pkg, version);
  }

  try {
    write('package.json', { name: 'barrel-app', type: 'module', dependencies: { '@aurelia/runtime-html': '*' } });
    write('tsconfig.json', {
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [], target: 'ES2022' }, include: ['src'],
    });
    runtimeHtml('', '2.0.0-rc.2');
    runtimeHtml('src/nested', '2.0.0-rc.1');
    install('src/nested', 'aurelia', '2.0.0-rc.2',
      'export default class Aurelia { static app(x: unknown): Aurelia; app(x: unknown): this; start(): this; }');
    // Both re-exports live in one module, but the browser facade owns another runtime-html instance.
    runtimeHtml('src/nested/node_modules/aurelia', '2.0.0-rc.2');
    write('src/nested/facade.ts', [
      "export { Aurelia as Runtime, StandardConfiguration as Config } from '@aurelia/runtime-html';",
      "export { default as Browser } from 'aurelia';",
    ].join('\n'));
    write('src/main.ts', [
      "import { Runtime, Config, Browser } from './nested/facade';",
      "import { customElement, Aurelia as Local, StandardConfiguration as LocalConfig } from '@aurelia/runtime-html';",
      ...['Direct', 'Static', 'Customized', 'Constructed', 'Control'].map(name =>
        `@customElement({ name: '${name.toLowerCase()}-app', template: '<let order_id.bind="value"></let>' })`
        + ` class ${name} { value = 'Hello'; }`),
      'new Runtime().register(Config).app({ host: document.body, component: Direct }).start();',
      'Browser.app(Static).start();',
      'const custom = Config.customize(() => {});',
      'new Runtime().register(custom.customize(() => {})).app({ host: document.body, component: Customized }).start();',
      'new Browser().app(Constructed).start();',
      'new Local().register(LocalConfig).app({ host: document.body, component: Control }).start();',
    ].join('\n'));
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: metadataInstall() });
    try {
      const app = await runtime.openApp({
        projectKey: runtime.workspace.projects[0]!.projectKey,
        analysisDepth: 'binding-observation', applicationEntrypointPolicy: 'aggregate-independent-graphs',
      });
      const local = path.join(root, 'node_modules/@aurelia/template-compiler/package.json');
      const nested = path.join(root, 'src/nested/node_modules/@aurelia/template-compiler/package.json');
      const browser = path.join(root, 'src/nested/node_modules/aurelia/node_modules/@aurelia/template-compiler/package.json');
      const { configuration, framework } = app.emission.appWorld;
      const results = app.emission.templates.resources.map(({ compilation }) => {
        const rule = compilation.compilerWorld.frameworkRules!.find(row => row.id === 'let-underscores')!;
        const binding = compilation.compiledTemplate.instructions.find(row => row instanceof LetBindingInstruction)!;
        const owner = configuration.appRoots.find(row =>
          row.productHandle === compilation.compilerWorld.world.appRoot!.productHandle)!;
        const selected = framework!.packagesByRoot.get(owner)!.filter(row =>
          row.role === 'compiler' && row.name === '@aurelia/template-compiler');
        return [compilation.definition.name, [rule.state, binding.target, ...selected.map(row => row.manifest)]];
      });
      expect(Object.fromEntries(results)).toEqual({
        'direct-app': ['disabled', 'orderId', nested],
        'customized-app': ['disabled', 'orderId', nested],
        'static-app': ['enabled', 'order_id', browser],
        'constructed-app': ['enabled', 'order_id', browser],
        'control-app': ['enabled', 'order_id', local],
      });
      expect(app.emission.framework.rules.find(row => row.id === 'let-underscores')?.state).toBe('unknown');
      // Inspection must cover all application roots without asking a caller to pick an entry point.
      const review = runtime.frameworkReport({ projectKey: app.project.projectKey, compareTo: '2.0.0-rc.2' });
      expect(review.value.active.observations.filter(row => row.rule === 'let-underscores')).toHaveLength(5);
      // The aggregate rule is unknown but each compiler world has an exact,
      // metadata-only selection. Both changed and matching spellings carry it.
      const changes = review.value.changes.filter(row => row.rule === 'let-underscores');
      const matches = review.value.unchanged.filter(row => row.rule === 'let-underscores');
      expect(changes).toHaveLength(2);
      expect(matches).toHaveLength(3);
      expect([...changes, ...matches].every(row => row.unverifiedTarget)).toBe(true);
      expect(review.value.proposed!.observations.some(row => row.unverifiedTarget)).toBe(false);
    } finally {
      runtime.retireWorkspaceIncarnation();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
