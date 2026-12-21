import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { aureliaAppProjectEvaluationProfile } from '../src/configuration/aurelia-project-evaluation.js';
import { SourceFileRole } from '../src/kernel/address.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputReadKind,
} from '../src/kernel/project-input.js';
import { ProjectModuleResolver } from '../src/project-analysis/project-module-resolution.js';

const runtimeHtml = '@aurelia/runtime-html';
const compiler = '@aurelia/template-compiler';
const rc1 = '2.0.0-rc.1';
const rc2 = '2.0.0-rc.2';
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('importer-scoped package edges', () => {
  test.each([false, true])('keeps equal package IDs distinct before checker merging (reverse=%s)', async reverse => {
    const root = temporaryRoot();
    const files = ['alpha/barrel.ts', 'beta/barrel.ts'];
    if (reverse) files.reverse();
    write(path.join(root, 'tsconfig.json'), {
      compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', types: [], noLib: true },
      files,
    });
    for (const [app, version] of [['alpha', rc1], ['beta', rc2]] as const) {
      const owner = path.join(root, app);
      write(path.join(owner, 'package.json'), {
        name: app, type: 'module', dependencies: { [runtimeHtml]: '^' + version },
      });
      write(path.join(owner, 'barrel.ts'), "export { Aurelia as Framework } from '@aurelia/runtime-html';");
      const installation = path.join(owner, 'node_modules', runtimeHtml);
      install(installation, runtimeHtml, rc2, { [compiler]: version });
      // Same declaration subpath and version, but intentionally different declaration contents.
      write(path.join(installation, 'index.d.ts'), 'export declare const Aurelia: "' + app + '";');
      install(path.join(installation, 'node_modules', compiler), compiler, version);
    }
    const runtime = await createSemanticRuntime({
      workspaceRoot: root,
      storeKey: 'test:package-edges:' + path.basename(root),
      projects: [{
        projectKey: 'app', rootDir: root,
        sourceFiles: files.map(file => ({ path: file, role: SourceFileRole.AppSource })),
      }],
    });
    try {
      const project = runtime.workspace.projects[0]!;
      const evaluation = runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
      const generation = runtime.typeSystemProjects.acquire(project, evaluation.generation).generation;
      const types = generation.readProject();
      const edges = ['alpha', 'beta'].map(app => {
        const source = types.readProgramSourceFileByProjectPath(app + '/barrel.ts')!;
        const reexport = source.statements[0] as ts.ExportDeclaration;
        const edge = types.readImportPackageEdge(reexport.moduleSpecifier as ts.StringLiteral);
        const importer = path.join(root, app, 'node_modules', runtimeHtml);
        expect(edge).toMatchObject({
          importer: path.join(root, app, 'barrel.ts'), importerManifest: path.join(root, app, 'package.json'),
          mode: 'import', name: runtimeHtml, version: rc2, requested: '^' + (app === 'alpha' ? rc1 : rc2),
          manifest: path.join(importer, 'package.json'), runtimeFile: path.join(importer, 'index.js'),
        });
        const tooling = ts.createSourceFile(path.join(root, app, 'vite.config.ts'),
          "import { Aurelia } from '@aurelia/runtime-html';", ts.ScriptTarget.Latest, true);
        const plugin = (tooling.statements[0] as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral;
        expect(types.readProgramNode(plugin)).toBeNull();
        expect(types.readImportPackageEdge(plugin)).toMatchObject({ mode: 'import', manifest: edge.manifest });
        expect(tooling.impliedNodeFormat).toBeUndefined();
        const nested = types.readImplementationPackageEdge(edge.runtimeFile!, compiler);
        expect(nested).toMatchObject({
          importerManifest: edge.manifest, name: compiler, version: app === 'alpha' ? rc1 : rc2,
          requested: app === 'alpha' ? rc1 : rc2,
          manifest: path.join(importer, 'node_modules', compiler, 'package.json'),
        });
        return { edge, nested };
      });
      expect(edges[0]!.edge.instance!.instanceKey).not.toBe(edges[1]!.edge.instance!.instanceKey);
      expect(generation.isCurrent()).toBe(true);
      // This nested dependency was probed after checker commit, not imported by the declarations.
      write(edges[0]!.nested.manifest!, { name: compiler, version: rc2 });
      expect(generation.isCurrent()).toBe(false);
    } finally {
      runtime.retireWorkspaceIncarnation();
    }
  });

  test('does not let hoisted declarations hide nested JavaScript or silently mix those owners', () => {
    const root = temporaryRoot();
    const app = path.join(root, 'apps', 'one');
    const file = path.join(app, 'main.ts');
    const hoisted = path.join(root, 'node_modules', compiler);
    const local = path.join(app, 'node_modules', compiler);
    install(hoisted, compiler, rc2);
    install(local, compiler, rc1);
    const probe = () => {
      const { resolver } = capture(root);
      // Prime the TS cache with a successful JS fallback at the ancestor first.
      const parent = resolver.resolvePackageEdge(path.join(root, 'main.ts'), compiler, ts.ModuleKind.ESNext);
      expect(parent.runtimeFile).toBe(path.join(hoisted, 'index.js'));
      return resolver.resolvePackageEdge(file, compiler, ts.ModuleKind.ESNext);
    };
    expect(probe()).toMatchObject({
      version: rc1, resolvedFile: path.join(local, 'index.d.ts'), runtimeFile: path.join(local, 'index.js'), opening: null,
    });
    unlinkSync(path.join(local, 'index.d.ts'));
    // TS resolves the hoisted copy. The JS lane resolves the local copy. Neither can speak for both.
    expect(probe()).toMatchObject({
      version: rc2, resolvedFile: path.join(hoisted, 'index.d.ts'), runtimeFile: null, opening: 'runtime-owner-mismatch',
    });
    const source = ts.createSourceFile('main.mts', "import '@aurelia/template-compiler';", ts.ScriptTarget.Latest, true);
    const literal = (source.statements[0] as ts.ImportDeclaration).moduleSpecifier as ts.StringLiteral;
    const { resolver } = capture(app);
    expect(resolver.resolveImportPackageEdge(literal)).toMatchObject({
      importer: path.join(app, 'main.mts'), mode: 'import', opening: 'runtime-owner-mismatch',
      instance: { physicalRootDir: hoisted }, runtimeFile: null, logicalRuntimeFile: null,
    });
  });

  test.each([compiler, 'compiler-alias'])(
    'an explicit ES export vetoes a JS fallback under types without guessing a replacement (%s)',
    specifier => {
      const root = temporaryRoot();
      const pkg = path.join(root, 'node_modules', specifier);
      const file = path.join(root, 'app.mjs');
      const target = path.join(pkg, 'index.js');
      const types = path.join(pkg, 'index.d.ts');
      write(target, 'export const original = true;');
      write(path.join(pkg, 'other.js'), 'export const other = true;');
      const select = (entry: string) => {
        write(path.join(pkg, 'package.json'), {
          name: compiler, version: rc2, type: 'module',
          exports: { '.': { types: './index.d.ts', import: entry } },
        });
        const { resolver, generation } = capture(root);
        const edge = resolver.resolvePackageEdge(file, specifier, ts.ModuleKind.ESNext);
        return { generation, edge };
      };
      const before = select('./index.js');
      expect(before.edge).toMatchObject({ name: compiler, resolvedFile: target, runtimeFile: target, opening: null });
      const moved = select('./other.js');
      expect(before.generation.validateRegisteredInputValues().isCurrent).toBe(false);
      const veto = { name: compiler, runtimeFile: null, logicalRuntimeFile: null, opening: 'runtime-unavailable' };
      expect(moved.edge).toMatchObject({ ...veto, resolvedFile: target });
      write(types, 'export declare const original: true;');
      expect(moved.generation.validateRegisteredInputValues().isCurrent).toBe(false);
      expect(select('./other.js').edge).toMatchObject({ ...veto, resolvedFile: types });
      expect(select('./index.js').edge).toMatchObject({ resolvedFile: types, runtimeFile: target, opening: null });
    },
  );

  test('preserves npm alias, subpath and concrete usage conditions without reading JavaScript', () => {
    const root = temporaryRoot();
    const owner = path.join(root, 'node_modules', 'my-compiler');
    const request = 'npm:' + compiler + '@^' + rc1;
    write(path.join(root, 'package.json'), { type: 'module', devDependencies: { 'my-compiler': request } });
    write(path.join(owner, 'package.json'), {
      name: compiler, version: rc2,
      exports: { './feature': {
        import: { types: './feature.d.mts', default: './feature.mjs' },
        require: { types: './feature.d.cts', default: './feature.cjs' },
      } },
    });
    for (const extension of ['d.mts', 'd.cts', 'mjs', 'cjs']) {
      write(path.join(owner, 'feature.' + extension), "throw Error('must never execute');");
    }
    const { resolver, scope } = capture(root);
    const file = path.join(root, 'main.ts');
    const source = ts.createSourceFile(file, [
      "export * from 'my-compiler/feature';",
      "import c = require('my-compiler/feature');",
    ].join('\n'), { languageVersion: ts.ScriptTarget.Latest, impliedNodeFormat: resolver.getImpliedNodeFormatForFile(file) }, true);
    const reexport = source.statements[0] as ts.ExportDeclaration;
    const required = (source.statements[1] as ts.ImportEqualsDeclaration).moduleReference as ts.ExternalModuleReference;
    for (const [specifier, mode, ext] of [
      [reexport.moduleSpecifier, 'import', 'm'], [required.expression, 'require', 'c'],
    ] as const) {
      const edge = resolver.resolveImportPackageEdge(specifier as ts.StringLiteral);
      expect(edge).toMatchObject({
        specifier: 'my-compiler/feature', name: compiler, requested: request, version: rc2, mode,
        resolvedFile: path.join(owner, 'feature.d.' + ext + 'ts'), runtimeFile: path.join(owner, 'feature.' + ext + 'js'),
      });
    }
    expect(scope.readRegisteredInputs().filter(read =>
      read.descriptor.kind === SemanticRuntimeProjectInputReadKind.FileContent && /\.[cm]js$/.test(read.descriptor.fileName)
    )).toEqual([]);
  });

  test.each([ts.ModuleResolutionKind.Bundler, ts.ModuleResolutionKind.NodeNext])(
    'two paths entries cannot corroborate one another (resolution=%s)', moduleResolution => {
      const root = temporaryRoot();
      const nested = path.join(root, 'src/node_modules', runtimeHtml);
      const mapped = path.join(root, 'node_modules', runtimeHtml);
      install(mapped, runtimeHtml, rc2);
      const importer = path.join(root, 'src/app.ts');
      write(importer, 'export {};');
      const options = {
        moduleResolution,
        module: moduleResolution === ts.ModuleResolutionKind.Bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.NodeNext,
        paths: { [runtimeHtml]: ['index.d.ts', 'index.js'].map(file => path.join(mapped, file)) },
      };
      function contrast() {
        const { resolver, generation } = capture(root, options);
        const edge = resolver.resolvePackageEdge(importer, runtimeHtml, ts.ModuleKind.ESNext);
        expect(edge).toMatchObject({ resolvedFile: path.join(mapped, 'index.d.ts'), runtimeFile: path.join(mapped, 'index.js') });
        return { generation, disagrees: resolver.disagreesWithBareImport(edge) };
      }
      const initial = contrast();
      expect(initial.disagrees).toBe(false);
      install(nested, runtimeHtml, rc1);
      expect(initial.generation.validateRegisteredInputValues().isCurrent).toBe(false);
      const changed = contrast();
      expect(changed.disagrees).toBe(true);
      unlinkSync(path.join(nested, 'index.js'));
      expect(changed.generation.validateRegisteredInputValues().isCurrent).toBe(false);
      expect(contrast().disagrees).toBe(false);
    },
  );

  test('honors a paths target with an unrelated owner instead of retrying the named package', () => {
    const root = temporaryRoot();
    write(path.join(root, 'package.json'), { name: 'project', dependencies: { [runtimeHtml]: rc2 } });
    install(path.join(root, 'node_modules', runtimeHtml), runtimeHtml, rc2);
    const mapped = path.join(root, 'vendor');
    write(path.join(mapped, 'package.json'), { name: 'my-adapter' });
    write(path.join(mapped, 'index.d.ts'), 'export {};');
    const { resolver } = capture(root, { paths: { [runtimeHtml]: [path.join(mapped, 'index.d.ts')] } });
    expect(resolver.resolvePackageEdge(path.join(root, 'main.ts'), runtimeHtml, ts.ModuleKind.ESNext)).toMatchObject({
      name: 'my-adapter', version: null, requested: rc2, runtimeFile: null, manifest: path.join(mapped, 'package.json'),
    });
  });

  test.each([ts.ModuleResolutionKind.Bundler, ts.ModuleResolutionKind.NodeNext])(
    'does not apply an application TS paths alias to prebuilt package dependencies (resolution=%s)', moduleResolution => {
      const root = temporaryRoot();
      const owner = path.join(root, 'node_modules', runtimeHtml);
      const shipped = path.join(root, 'node_modules', compiler);
      const mapped = path.join(root, 'vendor', compiler);
      install(owner, runtimeHtml, rc2, { [compiler]: rc2 });
      install(shipped, compiler, rc2);
      write(path.join(mapped, 'package.json'), { name: compiler, version: rc1 });
      const target = path.join(mapped, 'src/index.ts');
      write(target, 'export {};');
      const importer = path.join(owner, 'dist/esm/index.mjs');
      write(importer, "import '@aurelia/template-compiler';");
      const options = {
        moduleResolution,
        module: moduleResolution === ts.ModuleResolutionKind.Bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.NodeNext,
        paths: { [compiler]: [target] },
      };
      const { resolver, generation } = capture(root, options);
      const checkerEdge = resolver.resolvePackageEdge(importer, compiler, ts.ModuleKind.ESNext);
      expect(checkerEdge).toMatchObject({ name: compiler, requested: rc2, version: rc1, resolvedFile: target });
      const dependency = resolver.resolveImplementationPackageEdge(importer, compiler, ts.ModuleKind.CommonJS);
      expect(dependency).toMatchObject({
        name: compiler, version: rc2, requested: rc2, importer, mode: 'import', opening: null,
        manifest: path.join(shipped, 'package.json'), runtimeFile: path.join(shipped, 'index.js'),
      });
      expect(resolver.resolvePackageEdge(importer, compiler, ts.ModuleKind.ESNext)).toEqual(checkerEdge);
      // TS source builds still consult the source-resolution authority.
      expect(resolver.resolveImplementationPackageEdge(path.join(root, 'src/index.ts'), compiler, ts.ModuleKind.ESNext))
        .toMatchObject({ name: compiler, version: rc1, resolvedFile: target });
      expect(generation.validateRegisteredInputValues().isCurrent).toBe(true);
      unlinkSync(dependency.runtimeFile!);
      expect(generation.validateRegisteredInputValues().isCurrent).toBe(false);
      expect(capture(root, options).resolver.resolveImplementationPackageEdge(importer, compiler)).toMatchObject({
        name: compiler, version: rc2, runtimeFile: null, opening: 'runtime-unavailable',
      });
    },
  );

  test.each([ts.ModuleResolutionKind.Bundler, ts.ModuleResolutionKind.NodeNext])(
    'deduping a shipped dependency moves the lookup, not its format or runtime requirement (resolution=%s)',
    moduleResolution => {
      const root = temporaryRoot();
      const owner = path.join(root, 'node_modules', runtimeHtml);
      const local = path.join(owner, 'node_modules', compiler);
      const deduped = path.join(root, 'node_modules', compiler);
      install(local, compiler, rc1);
      write(path.join(deduped, 'package.json'), {
        name: compiler, version: rc2,
        exports: { '.': {
          import: { types: './index.d.mts', default: './index.mjs' },
          require: { types: './index.d.cts', default: './index.cjs' },
        } },
      });
      for (const extension of ['d.mts', 'd.cts', 'mjs', 'cjs']) {
        write(path.join(deduped, 'index.' + extension), 'export {};');
      }
      const options = {
        moduleResolution,
        module: moduleResolution === ts.ModuleResolutionKind.Bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.NodeNext,
      };
      for (const [mode, extension] of [['import', 'mjs'], ['require', 'cjs']] as const) {
        const importer = path.join(owner, 'caller.' + extension);
        write(importer, mode === 'import' ? "import '@aurelia/template-compiler';" : "require('@aurelia/template-compiler');");
        const { resolver, generation } = capture(root, options);
        const ordinary = resolver.resolveImplementationPackageEdge(importer, compiler);
        expect(ordinary).toMatchObject({ version: rc1, mode, runtimeFile: path.join(local, 'index.js') });
        const runtimeFile = path.join(deduped, 'index.' + extension);
        expect(resolver.resolveImplementationPackageEdge(importer, compiler, undefined, root))
          .toMatchObject({ version: rc2, mode, runtimeFile, opening: null });
        expect(generation.validateRegisteredInputValues().isCurrent).toBe(true);
        unlinkSync(runtimeFile);
        expect(generation.validateRegisteredInputValues().isCurrent).toBe(false);
        const fresh = capture(root, options).resolver;
        expect(fresh.resolveImplementationPackageEdge(importer, compiler, undefined, root))
          .toMatchObject({ version: rc2, mode, runtimeFile: null, opening: 'runtime-unavailable' });
        expect(fresh.resolveImplementationPackageEdge(importer, compiler)).toEqual(ordinary);
      }
    },
  );

  test('captures missing, manifest-less, installed and removed edges independently of the dependency key', () => {
    const root = temporaryRoot();
    const file = path.join(root, 'main.ts');
    const owner = path.join(root, 'node_modules', compiler);
    write(path.join(root, 'package.json'), { name: 'project', version: rc2, optionalDependencies: { [compiler]: '*' } });
    const probe = () => {
      const { resolver, generation } = capture(root);
      const edge = resolver.resolvePackageEdge(file, compiler, ts.ModuleKind.CommonJS);
      expect(edge.requested).toBe('*');
      expect(generation.validateRegisteredInputValues().isCurrent).toBe(true);
      return { edge, generation };
    };
    const missing = probe();
    expect(missing.edge).toMatchObject({ resolution: 'unresolved', name: null, version: null, manifest: null });
    write(path.join(owner, 'index.d.ts'), 'export {};');
    expect(missing.generation.validateRegisteredInputValues().isCurrent).toBe(false);
    const partial = probe();
    expect(partial.edge).toMatchObject({ resolution: 'typescript', opening: 'manifest-unavailable', version: null });
    install(owner, compiler, rc1);
    expect(partial.generation.validateRegisteredInputValues().isCurrent).toBe(false);
    const installed = probe();
    expect(installed.edge).toMatchObject({ name: compiler, version: rc1 });
    rmSync(owner, { recursive: true });
    expect(installed.generation.validateRegisteredInputValues().isCurrent).toBe(false);
    expect(probe().edge).toEqual(missing.edge);
  });

  test.each([false, true])('distinguishes the project alias from its own linked packages (preserveSymlinks=%s)', preserveSymlinks => {
    const root = temporaryRoot();
    const app = path.join(root, 'physical');
    const alias = path.join(root, 'alias');
    const ordinary = path.join(app, 'node_modules', compiler);
    const linked = path.join(app, 'packages', 'local-runtime');
    install(ordinary, compiler, rc2);
    install(linked, runtimeHtml, rc2);
    const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(linked, path.join(app, 'node_modules', runtimeHtml), linkKind);
    symlinkSync(app, alias, linkKind);
    const { resolver } = capture(alias, { preserveSymlinks });
    const file = path.join(alias, 'main.ts');
    expect(resolver.resolvePackageEdge(file, compiler, ts.ModuleKind.ESNext)).toMatchObject({
      locator: path.join(alias, 'node_modules', compiler), manifest: path.join(ordinary, 'package.json'), linked: false,
    });
    expect(resolver.resolvePackageEdge(file, runtimeHtml, ts.ModuleKind.ESNext)).toMatchObject({
      locator: path.join(alias, 'node_modules', runtimeHtml), manifest: path.join(linked, 'package.json'), linked: true,
    });
  });

  test.each([false, true])('tracks linked source, built owner and same-version retarget (preserveSymlinks=%s)', preserveSymlinks => {
    const root = temporaryRoot();
    const app = path.join(root, 'app');
    const file = path.join(app, 'main.ts');
    const locator = path.join(app, 'node_modules', compiler);
    write(path.join(app, 'package.json'), { dependencies: { [compiler]: rc2 } });
    mkdirSync(path.dirname(locator), { recursive: true });
    const probe = (target: string, built: boolean) => {
      const owner = path.join(root, target);
      install(owner, compiler, rc2);
      if (!built) {
        unlinkSync(path.join(owner, 'index.d.ts'));
        unlinkSync(path.join(owner, 'index.js'));
        write(path.join(owner, 'tsconfig.json'), { compilerOptions: { rootDir: './src', declarationDir: '.' } });
        write(path.join(owner, 'src/index.ts'), 'export {};');
      }
      symlinkSync(owner, locator, process.platform === 'win32' ? 'junction' : 'dir');
      const { resolver, generation } = capture(app, { preserveSymlinks });
      const edge = resolver.resolvePackageEdge(file, compiler, ts.ModuleKind.ESNext);
      expect(edge).toMatchObject({
        locator, linked: true, manifest: path.join(owner, 'package.json'), version: rc2,
        resolution: built ? 'typescript' : 'linked-source',
        resolvedFile: path.join(preserveSymlinks ? locator : owner, built ? 'index.d.ts' : 'src/index.ts'),
        instance: { locatorRootDir: preserveSymlinks ? locator : null, physicalRootDir: owner },
      });
      expect(generation.validateRegisteredInputValues().isCurrent).toBe(true);
      return { edge, generation };
    };
    const first = probe('one', true);
    unlinkSync(locator);
    const second = probe('two', true);
    expect(first.generation.validateRegisteredInputValues().isCurrent).toBe(false);
    expect(first.edge.instance!.instanceKey).not.toBe(second.edge.instance!.instanceKey);
    unlinkSync(locator);
    expect(probe('source', false).edge.runtimeFile).toBeNull();
  });
});

function capture(rootDir: string, overrides: ts.CompilerOptions = {}) {
  const generation = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost())
    .capture({ projectKey: 'edge-test', rootDir });
  const scope = generation.createReadScope('package-edges');
  const resolver = new ProjectModuleResolver(rootDir, {
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, ...overrides,
  }, scope.host);
  return { resolver, generation, scope };
}

function temporaryRoot(): string {
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'aurelia-package-edges-')));
  temporaryRoots.push(root);
  return root;
}

function write(fileName: string, value: string | object): void {
  mkdirSync(path.dirname(fileName), { recursive: true });
  writeFileSync(fileName, typeof value === 'string' ? value : JSON.stringify(value));
}

function install(dir: string, name: string, version: string, dependencies: Record<string, string> = {}): void {
  write(path.join(dir, 'package.json'), {
    name, version, type: 'module', dependencies,
    exports: { '.': { types: './index.d.ts', default: './index.js' } },
  });
  write(path.join(dir, 'index.d.ts'), 'export {};');
  write(path.join(dir, 'index.js'), "throw Error('must never execute');");
}
