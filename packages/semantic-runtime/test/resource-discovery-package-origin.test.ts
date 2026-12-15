import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test } from 'vitest';

import {
  createSemanticRuntime,
  SemanticAppQueryKind,
  SemanticResourceInventoryOriginKind,
  SourceFileRole,
  type SemanticResourceInventoryResult,
  type SemanticRuntimeAnswer,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateResourceAvailabilityResult,
} from '../src/index.js';
import { ResolvedEvaluationModuleSourceScope } from '../src/evaluation/package-origin.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe('resource discovery package origin', () => {
  test('a module dependency registers runtime exports in its owner without borrowing a namesake', async () => {
    const { entry, view, sibling, source, setDependency, select, runtime, publish } = await namespaceConsumer(false);
    const expected = { name: 'release-card', targetName: 'ReleaseCard', source: { sourceFileRole: 'external-source' } };
    try {
      expect(await select(view)).toMatchObject(expected);
      expect(await select(sibling)).toBeNull();
      expect(runtime.authoredSourceOwnership({ sourceFilePath: entry }).value.owners).toEqual([]);

      // Top-level writes belong to the imported value; do not reconstruct
      // yesterday's static initializer or silently move the key to a sibling.
      writeText(entry, source + "\nReleaseCard.$au.name = 'other-card';");
      expect(await select(view)).toBeNull();
      expect(await select(view, 'other-card')).toMatchObject({ name: 'other-card', targetName: 'ReleaseCard' });
      expect(await select(sibling, 'other-card')).toBeNull();

      // ESM iteration is lexical, not the order of the class declarations.
      writeText(entry, source.replace('ReleaseCard', 'Zulu') + '\n' + source.replace('ReleaseCard', 'Alpha'));
      expect(await select(view)).toMatchObject({ targetName: 'Alpha' });
      writeText(entry, source.replace('export ', '') + '\nexport { ReleaseCard as PublicCard };');
      expect(await select(view)).toMatchObject(expected);

      // A class in the importing file has the same spelling. A non-resource
      // export, or an import without a runtime source, must not select it.
      writeText(entry, 'export class ReleaseCard {}');
      for (const dependency of ['kit', 'kit.ReleaseCard']) {
        setDependency(dependency, source);
        expect(await select(view)).toBeNull();
      }
      publish('./src/missing.js');
      expect(await select(view)).toBeNull();
      publish('./src/index.js');
      writeText(entry, source);
      expect(await select(view)).toMatchObject(expected);

      // Runtime register wins in both directions. The stale declaration
      // must neither expose a suppressed resource nor suppress a live one.
      setDependency('kit.ReleaseCard');
      writeText(entry, source.replace('static $au', 'static register() {} static $au'));
      expect(await select(view)).toBeNull();
      writeText(path.join(path.dirname(entry), 'index.d.ts'), 'export declare class ReleaseCard { static register(c: unknown): void; }');
      writeText(entry, source + '\nexport function register() {}');
      expect(await select(view)).toMatchObject(expected);
      setDependency('kit');
      expect(await select(view)).toBeNull();
      writeText(entry, source);
      expect(await select(view)).toMatchObject(expected);
      expect(await select(sibling)).toBeNull();
    } finally { runtime.clearAnalysisCache(); }
  }, 90_000);

  test('a possible key change vetoes only the affected namespace member until a definite overwrite', async () => {
    const { entry, view, sibling, source, setDependency, select, runtime } = await namespaceConsumer(false);
    try {
      const peer = source.replace('ReleaseCard', 'OtherCard').replace('release-card', 'other-card');
      const uncertain = source + "\nif (window.document) ReleaseCard.$au.name = 'conditional-card';\n" + peer;
      writeText(entry, uncertain);
      expect(await select(view)).toBeNull();
      expect(await select(view, 'other-card')).toMatchObject({ targetName: 'OtherCard' });
      expect(await select(sibling)).toBeNull();
      setDependency('kit.ReleaseCard');
      expect(await select(view)).toBeNull();
      writeText(entry, uncertain + "\nReleaseCard.$au.name = 'release-card';");
      expect(await select(view)).toMatchObject({ targetName: 'ReleaseCard' });
      setDependency('kit');
      expect(await select(view)).toMatchObject({ targetName: 'ReleaseCard' });
    } finally { runtime.clearAnalysisCache(); }
  }, 90_000);

  test.each([false, true])('module registries take precedence over enumeration (global=%s)', async global => {
    const { entry, view, sibling, source, select, runtime, main, mounted } = await namespaceConsumer(global);
    const expected = { targetName: 'ReleaseCard' };
    const second = source.replace('ReleaseCard', 'OtherCard').replace('release-card', 'other-card');
    const offer = (registry: string) => writeText(entry, source + '\n' + second + '\n' + registry);
    try {
      offer('');
      expect(await select(view)).toMatchObject(expected);
      expect(await select(view, 'other-card')).toMatchObject({ targetName: 'OtherCard' });
      offer('export function register() {}');
      expect(await select(view)).toBeNull();
      expect(await select(sibling)).toBeNull();
      offer('export function register(c) { c.register(ReleaseCard); }');
      expect(await select(view)).toMatchObject(expected);
      expect(await select(view, 'other-card')).toBeNull();
      if (global) expect(await select(sibling)).toMatchObject(expected);
      else expect(await select(sibling)).toBeNull();
      offer('function choose(c) { c.register(ReleaseCard) } export { choose as register };');
      expect(await select(view)).toMatchObject(expected);
      expect(await select(view, 'other-card')).toBeNull();
      offer('export const register = globalThis.somePlugin;');
      expect(await select(view)).toBeNull();
      offer('export function register(c) { class ReleaseCard {} c.register(ReleaseCard); }');
      expect(await select(view)).toBeNull();
      offer('export function register(c) { ReleaseCard.$au.name = "changed"; c.register([ReleaseCard]); }');
      expect(await select(view)).toBeNull();
      writeText(entry, source.replace('export ', '') + '\nexport function register(c) { ReleaseCard.$au.name = "changed"; c.register(ReleaseCard); }');
      expect(await select(view)).toBeNull();
      offer('export function register(c) { ReleaseCard.$au.name = "changed"; c.register(ReleaseCard); }');
      expect(await select(view)).toBeNull();
      offer('export function register(c) { ReleaseCard.$au.aliases = ["other-card"]; c.register(ReleaseCard); }');
      expect(await select(view)).toBeNull();
      expect(await select(view, 'other-card')).toBeNull();
      offer('export function register(c) { c.register(ReleaseCard); }');
      expect(await select(view)).toMatchObject(expected);
      offer('export const plugin = { register: (container) => container.register(ReleaseCard) }; export const register = plugin.register;');
      expect(await select(view)).toMatchObject(expected);
      if (global) {
        writeText(main, "import * as kit from '@release/card-kit';\n"
          + mounted.replace('register(Peer)', 'register(kit.plugin, Peer)'));
        expect(await select(view)).toMatchObject(expected);
        expect(await select(sibling)).toMatchObject(expected);
      }
    } finally { runtime.clearAnalysisCache(); }
  }, 90_000);

  test('a convention template imports a package namespace locally, not through its declaration or the app root', async () => {
    const { app, entry, owner, main, view, sibling, source, mounted, publish } = linkedCardConsumer();
    const markup = '<import from="@release/card-kit"></import>\n<release-card></release-card>';
    const plain = '<release-card></release-card>';
    writeText(path.join(app, 'vite.config.ts'), "import aurelia from '@aurelia/vite-plugin'; export default { plugins: [aurelia()] };");
    writeText(owner, 'export class App {}');
    writeText(path.join(app, 'src/peer.ts'), 'export class Peer {}');
    writeText(view, markup);
    writeText(sibling, plain);
    const runtime = await createSemanticRuntime({
      workspaceRoot: app, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost()),
    });
    const at = (filePath: string, text: string) => {
      const offset = text.lastIndexOf('</') + 3;
      const prefix = text.slice(0, offset).split('\n');
      return { filePath, line: prefix.length - 1, character: prefix.at(-1)!.length, offset };
    };
    const select = async (file: string, text: string) => {
      const result = await runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateCursorInfo, sourceFilePath: file, cursor: at(file, text), appRetention: 'retain-app',
      });
      expect(result.result, result.summary).toBe('answered');
      return (result.value as SemanticTemplateCursorInfoResult).selectedDefinition;
    };
    try {
      const expected = { name: 'release-card', targetName: 'ReleaseCard', source: { sourceFileRole: 'external-source' } };
      expect(await select(view, markup)).toMatchObject(expected);
      expect(await select(sibling, plain)).toBeNull();
      const available = await runtime.answerAppQuery({
        kind: SemanticAppQueryKind.TemplateResourceAvailability, sourceFilePath: view, cursor: at(view, markup),
        appRetention: 'retain-app',
      });
      expect((available.value as SemanticTemplateResourceAvailabilityResult).rows.find(
        row => row.resource.name === 'release-card',
      )).toMatchObject({ visibilityKind: 'local', resource: { origin: { kind: 'package', packageName: '@release/card-kit' } } });
      expect(runtime.authoredSourceOwnership({ sourceFilePath: entry }).value.owners).toEqual([]);
      publish('./src/other.js');
      expect(receipt(available)!.isCurrent()).toBe(false);
      expect(await select(view, markup)).toBeNull();
      publish('./src/index.js');
      expect(await select(view, markup)).toMatchObject(expected);
      writeText(entry, source + '\nexport function register() {}');
      expect(await select(view, markup)).toBeNull();
      writeText(entry, source.replace('static $au', 'static register() {} static $au'));
      expect(await select(view, markup)).toBeNull();
      writeText(entry, source.replace('release-card', 'other-card'));
      expect(await select(view, markup)).toBeNull();
      writeText(entry, source + "\nif (window.document) ReleaseCard.$au.name = 'other-card';");
      expect(await select(view, markup)).toBeNull();
      writeText(entry, source);
      expect(await select(view, markup)).toMatchObject(expected);
      writeText(view, plain);
      expect(await select(view, plain)).toBeNull();
      const aliased = markup.replace('></import>', ' as="local-card"></import>').replaceAll('release-card', 'local-card');
      writeText(view, aliased);
      expect(await select(view, aliased)).toBeNull();
      const staticOriginal = markup.replace('></import>', ' as="local-card"></import>');
      writeText(view, staticOriginal);
      expect(await select(view, staticOriginal)).toMatchObject(expected);
      writeText(entry, source + '\nexport function register() {}');
      expect(await select(view, staticOriginal)).toMatchObject(expected);
      // A raw $au class has no metadata at import time; the next export
      // with metadata still gets the main alias.
      writeText(entry, [
        "import { CustomElement } from 'aurelia';",
        source,
        'export class Z {}',
        "CustomElement.define({ name: 'other-card', template: 'Other' }, Z);",
      ].join('\n'));
      expect(await select(view, staticOriginal)).toMatchObject(expected);
      writeText(view, aliased);
      expect(await select(view, aliased)).toMatchObject({ targetName: 'Z', matchedName: 'local-card' });
      writeText(entry, [
        "import { CustomElement } from 'aurelia';",
        'export class A { static register() {} }',
        "CustomElement.define({ name: 'one-card', template: 'First' }, A);",
        'export class B {}',
        "CustomElement.define({ name: 'two-card', template: 'Second' }, B);",
      ].join('\n'));
      expect(await select(view, aliased)).toMatchObject({ targetName: 'A', matchedName: 'local-card' });
      const second = aliased.replace('local-card></local-card>', 'two-card></two-card>');
      writeText(view, second);
      expect(await select(view, second)).toMatchObject({ targetName: 'B' });
      writeText(entry, source.replace('static $au', 'static register() {} static $au'));
      writeText(view, staticOriginal);
      expect(await select(view, staticOriginal)).toBeNull();
      writeText(entry, source);
      writeText(view, markup);
      expect(await select(view, markup)).toMatchObject(expected);

      // Consuming only the preprocessor's default export supplies the
      // template string, not its separately exported dependencies.
      const valueOnly = [
        "import { customElement } from 'aurelia';",
        "import template from './app.html';",
        "@customElement({ name: 'board-app', template }) export class App {}",
      ].join('\n');
      writeText(owner, valueOnly);
      expect(await select(view, markup)).toBeNull();
      writeText(owner, "import { ReleaseCard } from '@release/card-kit';\n"
        + valueOnly.replace('template })', 'template, dependencies: [ReleaseCard] })'));
      expect(await select(view, markup)).toMatchObject(expected);
      expect(await select(sibling, plain)).toBeNull();
      writeText(owner, "import * as kit from '@release/card-kit';\n"
        + valueOnly.replace('template })', 'template, dependencies: [kit.ReleaseCard] })'));
      expect(await select(view, markup)).toMatchObject(expected);
      expect(await select(sibling, plain)).toBeNull();
      // The app component registers its dependencies in a child container.
      // Only its own template shadows the root DI registration.
      writeText(main, source.replace('ReleaseCard', 'FallbackCard') + '\n'
        + mounted.replace('register(Peer)', 'register(FallbackCard, Peer)'));
      expect(await select(view, markup)).toMatchObject(expected);
      expect(await select(sibling, plain)).toMatchObject({ name: 'release-card', targetName: 'FallbackCard' });
      writeText(main, mounted);
      writeText(owner, valueOnly);
      expect(await select(view, markup)).toBeNull();
      writeText(owner, 'export class App {}');
      expect(await select(view, markup)).toMatchObject(expected);

      // The script-import control no longer needs a template import. A
      // declaration beside yesterday's .js must not stand in for today's
      // advertised runtime implementation once the manifest changes.
      writeText(view, plain);
      writeText(main, [
        "import Aurelia from 'aurelia'; import { App } from './app'; import { Peer } from './peer';",
        "import { ReleaseCard } from '@release/card-kit';",
        'Aurelia.register(ReleaseCard, Peer).app(App).start();',
      ].join('\n'));
      expect(await select(view, plain)).toMatchObject(expected);
      expect(await select(sibling, plain)).toMatchObject(expected);
      publish('./src/withdrawn.js');
      expect(await select(view, plain)).toBeNull();
      expect(await select(sibling, plain)).toBeNull();
      publish('./src/other.js');
      expect(await select(view, plain)).toBeNull();
      expect(await select(sibling, plain)).toBeNull();
      publish('./src/index.js');
      expect(await select(view, plain)).toMatchObject(expected);
      expect(await select(sibling, plain)).toMatchObject(expected);
    } finally { runtime.clearAnalysisCache(); }
  }, 90_000);

  test('keeps graph-linked resources in the current package project-owned without granting edit ownership', async () => {
    const appRoot = temporaryRoot();
    const mainSource = path.join(appRoot, 'src', 'main.ts');
    const selfWidgetSource = path.join(appRoot, 'src', 'self-widget.ts');
    const importWidgetSource = path.join(appRoot, 'src', 'import-widget.ts');

    writeJson(path.join(appRoot, 'package.json'), {
      name: '@acme/workbench-app',
      version: '1.0.0',
      private: true,
      type: 'module',
      dependencies: {
        '@aurelia/runtime-html': '2.0.0',
      },
      imports: {
        '#import-widget': './src/import-widget.ts',
      },
      exports: {
        './self-widget': {
          types: './dist/types/self-widget.d.ts',
          import: './src/self-widget.ts',
        },
      },
    });
    writeJson(path.join(appRoot, 'tsconfig.json'), {
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        experimentalDecorators: true,
        strict: true,
      },
      files: ['src/main.ts'],
    });
    writeText(mainSource, [
      "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
      "import { SelfWidget } from '@acme/workbench-app/self-widget';",
      "import { ImportWidget } from '#import-widget';",
      '',
      '@customElement({',
      "  name: 'workbench-app',",
      "  template: '<self-widget></self-widget><import-widget></import-widget>',",
      '  dependencies: [SelfWidget, ImportWidget],',
      '})',
      'export class WorkbenchApp {}',
      '',
      'new Aurelia()',
      '  .register(StandardConfiguration)',
      '  .app({ host: document.body, component: WorkbenchApp })',
      '  .start();',
      '',
    ].join('\n'));
    writeText(
      path.join(appRoot, 'dist', 'types', 'self-widget.d.ts'),
      'export declare class SelfWidget {}\n',
    );
    writeText(selfWidgetSource, [
      "import { customElement } from '@aurelia/runtime-html';",
      '',
      "@customElement({ name: 'self-widget', template: '<span>self</span>' })",
      'export class SelfWidget {}',
      '',
    ].join('\n'));
    writeText(importWidgetSource, [
      "import { customElement } from '@aurelia/runtime-html';",
      '',
      "@customElement({ name: 'import-widget', template: '<span>import</span>' })",
      'export class ImportWidget {}',
      '',
    ].join('\n'));

    const runtime = await createSemanticRuntime({
      workspaceRoot: appRoot,
      storeKey: `resource-current-package-origin:${path.basename(appRoot)}`,
      projects: [{
        projectKey: 'workbench-app',
        rootDir: appRoot,
        sourceFiles: [{ path: 'src/main.ts', role: SourceFileRole.AppSource }],
      }],
    });
    try {
      const projectKey = runtime.workspace.projects[0]!.projectKey;
      const answer = await runtime.answerAppQuery({
        kind: SemanticAppQueryKind.ResourceInventory,
        projectKey,
        includeAuthoringTemplates: true,
        page: { size: 100 },
      }) as SemanticRuntimeAnswer<SemanticResourceInventoryResult>;
      const selfWidget = answer.value.rows.find((row) => row.name === 'self-widget');
      const importWidget = answer.value.rows.find((row) => row.name === 'import-widget');

      for (const widget of [selfWidget, importWidget]) {
        expect(widget?.origin).toMatchObject({
          kind: SemanticResourceInventoryOriginKind.Project,
          projectKey,
          packageName: null,
          catalogGroup: null,
          catalogOwnerKind: null,
        });
        expect(widget?.sources.implementation?.sourceFileRole).toBe('app-source');
      }

      const app = await runtime.openApp({ projectKey });
      for (const sourceFilePath of [selfWidgetSource, importWidgetSource]) {
        expect(app.emission.evaluation.packageOriginForModuleKey(sourceFilePath)).toMatchObject({
          sourceScope: ResolvedEvaluationModuleSourceScope.AuthoredProject,
          packageInstance: {
            name: '@acme/workbench-app',
            version: '1.0.0',
          },
        });
        expect(runtime.authoredSourceOwnership({ sourceFilePath }).value.owners).toEqual([]);
      }
      expect(runtime.authoredSourceOwnership({ sourceFilePath: mainSource }).value.owners).toHaveLength(1);
    } finally {
      runtime.clearAnalysisCache();
    }
  }, 60_000);

  test.each([false, true])(
    'projects resolver-owned package identity without granting authored ownership (preserveSymlinks=%s)',
    async (preserveSymlinks) => {
      const fixtureRoot = temporaryRoot();
      const appRoot = path.join(fixtureRoot, 'app');
      const physicalPackageRoot = path.join(fixtureRoot, 'packages', 'aurelia-resource-kit');
      const logicalPackageRoot = path.join(appRoot, 'node_modules', '@acme', 'aurelia-resource-kit');
      const packageSource = path.join(physicalPackageRoot, 'src', 'index.ts');

      writeJson(path.join(appRoot, 'package.json'), {
        name: 'package-origin-app',
        private: true,
        dependencies: {
          '@acme/aurelia-resource-kit': '0.0.0',
          '@aurelia/runtime-html': '2.0.0',
        },
      });
      writeJson(path.join(appRoot, 'tsconfig.json'), {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          preserveSymlinks,
          experimentalDecorators: true,
          strict: true,
        },
        include: ['src/**/*.ts'],
      });
      writeText(path.join(appRoot, 'src', 'main.ts'), [
        "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
        "import { PackageWidget } from '@acme/aurelia-resource-kit';",
        '',
        '@customElement({',
        "  name: 'package-origin-app',",
        "  template: '<package-widget></package-widget>',",
        '  dependencies: [PackageWidget],',
        '})',
        'export class PackageOriginApp {}',
        '',
        'new Aurelia()',
        '  .register(StandardConfiguration)',
        '  .app({ host: document.body, component: PackageOriginApp })',
        '  .start();',
        '',
      ].join('\n'));

      writeJson(path.join(physicalPackageRoot, 'package.json'), {
        name: '@acme/aurelia-resource-kit',
        version: '0.0.0',
        type: 'module',
        dependencies: {
          '@aurelia/runtime-html': '2.0.0',
        },
        exports: {
          '.': {
            types: './dist/types/index.d.ts',
            import: './dist/esm/index.js',
          },
        },
      });
      writeText(
        path.join(physicalPackageRoot, 'dist', 'types', 'index.d.ts'),
        'export declare class PackageWidget {}\n',
      );
      writeText(packageSource, [
        "import { customElement } from '@aurelia/runtime-html';",
        '',
        "@customElement({ name: 'package-widget', template: '<span>package</span>' })",
        'export class PackageWidget {}',
        '',
      ].join('\n'));
      linkDirectory(physicalPackageRoot, logicalPackageRoot);

      const runtime = await createSemanticRuntime({
        workspaceRoot: appRoot,
        storeKey: `resource-package-origin:${preserveSymlinks}:${path.basename(fixtureRoot)}`,
      });
      try {
        const answer = await runtime.answerAppQuery({
          kind: SemanticAppQueryKind.ResourceInventory,
          includeAuthoringTemplates: true,
          page: { size: 100 },
        }) as SemanticRuntimeAnswer<SemanticResourceInventoryResult>;
        const app = answer.value.rows.find((row) => row.name === 'package-origin-app');
        const packageWidget = answer.value.rows.find((row) => row.name === 'package-widget');

        expect(app?.origin).toMatchObject({
          kind: SemanticResourceInventoryOriginKind.Project,
          projectKey: 'package-origin-app',
          packageName: null,
          catalogOwnerKind: null,
        });
        expect(packageWidget?.origin).toMatchObject({
          kind: SemanticResourceInventoryOriginKind.Package,
          projectKey: null,
          packageName: '@acme/aurelia-resource-kit',
          catalogGroup: null,
          catalogOwnerKind: null,
        });
        expect(packageWidget?.sources.implementation?.sourceFileRole).toBe('external-source');
        expect(runtime.authoredSourceOwnership({ sourceFilePath: packageSource }).value.owners).toEqual([]);
      } finally {
        runtime.clearAnalysisCache();
      }
    },
    60_000,
  );
});

function linkedCardConsumer() {
  const root = temporaryRoot();
  const app = path.join(root, 'app');
  const kit = path.join(root, 'vendor/card-kit');
  const entry = path.join(kit, 'src/index.js');
  const owner = path.join(app, 'src/app.ts');
  const main = path.join(app, 'src/main.ts');
  const view = path.join(app, 'src/app.html');
  const sibling = path.join(app, 'src/peer.html');
  const source = `export class ReleaseCard {
    static $au = { type: 'custom-element', name: 'release-card', template: 'Package card' };
  }`;
  const mounted = [
    "import Aurelia from 'aurelia'; import { App } from './app'; import { Peer } from './peer';",
    'Aurelia.register(Peer).app(App).start();',
  ].join('\n');
  writeJson(path.join(app, 'package.json'), {
    name: 'card-consumer', type: 'module', dependencies: { aurelia: '2.0.0-rc.2', '@release/card-kit': '1.0.0' },
  });
  writeJson(path.join(app, 'tsconfig.json'), {
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'],
  });
  writeText(main, mounted);
  const publish = (runtimeFile: string) => writeJson(path.join(kit, 'package.json'), {
    name: '@release/card-kit', version: '1.0.0', type: 'module',
    exports: { '.': { types: './src/index.d.ts', import: runtimeFile } },
  });
  publish('./src/index.js');
  writeText(entry, source);
  writeText(path.join(kit, 'src/index.d.ts'), 'export declare class ReleaseCard { static $au: {name: string} }');
  writeText(path.join(kit, 'src/other.js'), 'export class Unrelated {}');
  linkDirectory(kit, path.join(app, 'node_modules/@release/card-kit'));
  return { app, entry, owner, main, view, sibling, source, mounted, publish };
}

async function namespaceConsumer(global: boolean) {
  const files = linkedCardConsumer();
  const { app, main, mounted, owner, view, sibling } = files;
  const namespace = "import * as kit from '@release/card-kit';";
  const setDependency = (dependency: string, extra = '') => writeText(owner, [
    "import { customElement } from 'aurelia';",
    "import template from './app.html';",
    dependency ? namespace : '',
    "@customElement({ name: 'board-app', template, dependencies: [" + dependency + "] }) export class App {}",
    extra,
  ].join('\n'));
  if (global) writeText(main, namespace + '\n' + mounted.replace('register(Peer)', 'register(kit, Peer)'));
  setDependency(global ? '' : 'kit');
  writeText(path.join(app, 'src/peer.ts'), [
    "import { customElement } from 'aurelia'; import template from './peer.html';",
    "@customElement({ name: 'peer-view', template }) export class Peer {}",
  ].join('\n'));
  const markup = '<release-card></release-card><other-card></other-card>';
  writeText(view, markup + '<peer-view></peer-view>');
  writeText(sibling, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: app, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost()),
  });
  const select = async (filePath: string, tag = 'release-card') => {
    const offset = markup.indexOf('<' + tag + '>') + 2;
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateCursorInfo, sourceFilePath: filePath, appRetention: 'retain-app',
      cursor: { filePath, line: 0, character: offset, offset },
    });
    expect(answer.result, answer.summary).toBe('answered');
    const info = answer.value as SemanticTemplateCursorInfoResult;
    return info.selectedDefinition;
  };
  return { ...files, setDependency, select, runtime };
}

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(packageRoot, '.resource-package-origin-'));
  temporaryRoots.push(root);
  return root;
}

function writeText(fileName: string, text: string): void {
  mkdirSync(path.dirname(fileName), { recursive: true });
  writeFileSync(fileName, text, 'utf8');
}

function writeJson(fileName: string, value: unknown): void {
  writeText(fileName, `${JSON.stringify(value, null, 2)}\n`);
}

function linkDirectory(target: string, link: string): void {
  mkdirSync(path.dirname(link), { recursive: true });
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}
