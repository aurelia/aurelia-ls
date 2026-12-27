import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { createSemanticRuntime } from '@aurelia-ls/semantic-runtime';
import { BuildInputs } from '../src/build-inputs.js';
import { SemanticAotArtifactProvider } from '../src/index.js';

const options = { mode: 'development', environmentName: 'client', sourcemap: true };

describe('repeated semantic AOT builds', () => {
  it('distinguishes a watched absent local manifest from a package-search miss in the reuse proof', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aot-manifest-'));
    const view = path.join(root, 'view.html');
    const local = path.join(root, 'components/package.json');
    const installed = path.join(root, 'node_modules/unused/package.json');
    try {
      await writeFile(view, '<p>Ready</p>');
      const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
      try {
        const project = runtime.workspace.projects[0]!;
        const host = project.inputGeneration.host;
        const first = new BuildInputs(project);
        expect(host.readFile(installed)).toBeUndefined();
        expect(host.fileExists(installed)).toBe(false);
        expect(host.directoryExists(installed)).toBe(false);
        const searched = new BuildInputs(project);
        expect(searched.revisionExceptTextOf(view)).toBe(first.revisionExceptTextOf(view));
        expect(host.fileExists(local)).toBe(false);
        const watched = new BuildInputs(project);
        expect(watched.watchFiles.map(file => path.normalize(file))).toContain(local);
        expect(watched.revisionExceptTextOf(view)).not.toBe(searched.revisionExceptTextOf(view));
        await mkdir(path.dirname(local));
        await writeFile(local, '{}');
        expect(path.normalize(watched.changed('compiler')!)).toBe(local);
      } finally {
        runtime.retireWorkspaceIncarnation();
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it('rechecks the vacant declaration output used for linked-source fallback', async () => {
    const workspace = await mkdtemp(path.resolve(import.meta.dirname, '../.aot-link-'));
    const root = path.join(workspace, 'app');
    const kit = path.join(workspace, 'toolkit');
    const link = path.join(root, 'node_modules/toolkit');
    const declaration = path.join(link, 'dist/types/index.d.ts');
    const source = path.join(kit, 'src/index.ts');
    try {
      await mkdir(path.dirname(link), { recursive: true });
      await mkdir(path.dirname(source), { recursive: true });
      await symlink(kit, link, 'junction');
      await mkdir(path.dirname(declaration), { recursive: true });
      await writeFile(path.join(kit, 'package.json'), JSON.stringify({
        name: 'toolkit', version: '1.0.0', type: 'module',
        exports: { '.': { types: './dist/types/index.d.ts', import: './dist/esm/index.js' } },
      }));
      await writeFile(path.join(kit, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { rootDir: 'src', declarationDir: 'dist/types' },
      }));
      await writeFile(source, "export const message = 'linked';");
      await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'],
      }));
      await mkdir(path.join(root, 'src'));
      await writeFile(path.join(root, 'src/main.ts'), [
        "import Aurelia, { customElement } from 'aurelia';",
        "import { message } from 'toolkit';",
        "@customElement({ name: 'my-app', template: '<p>${caption}</p>' }) class App { caption = message; }",
        "Aurelia.app(App).start();",
      ].join('\n'));
      const provider = new SemanticAotArtifactProvider();
      const missing = await provider.openBuild({ ...options, root });
      expect(missing.watchFiles.map(file => path.normalize(file))).toContain(await realpath(source));
      await mkdir(declaration);
      expect(missing.isCurrent()).toBe(false);
      const occupied = await provider.openBuild({ ...options, root });
      expect(occupied.watchFiles.map(file => path.normalize(file))).not.toContain(await realpath(source));
      await rm(declaration, { recursive: true });
      expect(occupied.isCurrent()).toBe(false);
      expect(path.normalize(occupied.staleCompilerInput()!)).toBe(declaration);
      expect(missing.isCurrent()).toBe(true);
      await writeFile(declaration, 'export declare const message: string;');
      expect(missing.isCurrent()).toBe(false);
      expect(await realpath(missing.staleCompilerInput()!)).toBe(await realpath(declaration));
      missing.close();
      occupied.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 45_000);

  it('keeps installed compiler operands in the watch and reuse boundary, not the whole package', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aot-installed-'));
    const kit = path.join(root, 'node_modules/@release/card-kit');
    const entry = path.join(kit, 'src/index.js');
    const view = path.join(root, 'src/my-app.html');
    const provider = new SemanticAotArtifactProvider();
    const observed: string[] = [];
    const open = () => provider.openBuild({ ...options, root, onWatchFile: file => observed.push(path.normalize(file)) });
    try {
      await cp(path.resolve(import.meta.dirname, '../../../fixtures/release-workspace/vendor/card-kit'), kit, { recursive: true });
      await mkdir(path.dirname(view));
      const framework = path.resolve(import.meta.dirname, '../../../aurelia/packages');
      await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
          paths: { aurelia: [path.join(framework, 'aurelia')] } }, include: ['src'],
      }));
      await writeFile(path.join(root, 'src/main.ts'), [
        "import Aurelia, { customElement } from 'aurelia';",
        "import { ReleaseCard } from '@release/card-kit';",
        "import template from './my-app.html';",
        "@customElement({ name: 'my-app', template, dependencies: [ReleaseCard] }) class App {}",
        "Aurelia.app(App).start();",
      ].join('\n'));
      await writeFile(view, '<release-card></release-card>');
      const before = await readFile(entry, 'utf8');
      await writeFile(entry, before + "\nif (window.document) ReleaseCard.$au.name = 'other-card';\n");
      await expect(open()).rejects.toThrow(/conditional write leaves this dependency.*registration keys open/);
      expect(provider.evidence()).toBeNull();
      expect(observed).toContain(entry);
      await writeFile(entry, before);
      observed.length = 0;
      const first = await open();
      expect(first.ownsSource({ sourcePath: entry })).toBe(true);
      expect(first.isCurrent()).toBe(true);
      await writeFile(path.join(kit, 'src/unused.js'), 'export const ignored = 1;');
      expect(first.isCurrent()).toBe(true);
      const after = before.replace('Package card', 'Another card');
      expect(after).not.toBe(before);
      await writeFile(entry, after);
      expect(path.normalize(first.staleCompilerInput()!)).toBe(entry);
      expect(first.isCurrent()).toBe(false);
      expect(first.watchFiles.map(file => path.normalize(file))).toContain(entry);
      expect(observed).toEqual(first.watchFiles.map(file => path.normalize(file)));
      const second = await open();
      expect(second.sameInputsExceptTextOf(first, { sourcePath: view })).toBe(false);
      expect(second.isCurrent()).toBe(true);
      await writeFile(entry, before);
      expect(first.isCurrent()).toBe(true);
      expect(second.isCurrent()).toBe(false);
      expect((await open()).sameInputsExceptTextOf(first, { sourcePath: view })).toBe(true);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 45_000);

  it('does not watch a previous output as source but still follows an explicit import into that directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aot-output-'));
    const output = path.join(root, 'src', 'generated');
    const helper = path.join(output, 'keys.ts');
    const old = path.join(output, 'old.js');
    const defs = path.join(root, 'src', 'flag.ts');
    const provider = new SemanticAotArtifactProvider();
    const open = () => provider.openBuild({ ...options, root, outputDirectories: [output] });
    try {
      await mkdir(output, { recursive: true });
      const framework = path.resolve(import.meta.dirname, '../../../aurelia/packages');
      await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
          paths: { aurelia: [path.join(framework, 'aurelia')] } }, include: ['src'],
      }));
      await writeFile(path.join(root, 'src', 'main.ts'), [
        "import Aurelia, { customElement } from 'aurelia';",
        "import { Flag } from './flag';",
        "@customElement({ name: 'my-app', template: '<i flag></i>', dependencies: [Flag] }) class App {}",
        "Aurelia.app(App).start();",
      ].join('\n'));
      const definition = "import {customAttribute} from 'aurelia'; @customAttribute(key) export class Flag {}";
      await writeFile(defs, "const key = 'flag'; " + definition);
      await writeFile(helper, "export const key='flag';");
      await writeFile(old, 'export const unused = 1;');
      const first = await open();
      expect(first.watchFiles.map(p => path.normalize(p))).not.toContain(old);
      await rm(old);
      expect(first.isCurrent()).toBe(true);
      first.close();

      await writeFile(defs, "import {key} from './generated/keys'; " + definition);
      const linked = await open();
      expect(linked.watchFiles.map(p => path.normalize(p))).toContain(helper);
      expect(linked.isCurrent()).toBe(true);
      await writeFile(helper, "export const key='edit';");
      expect(linked.isCurrent()).toBe(false);
      expect(linked.staleCompilerInput()).toBeDefined();
      linked.close();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 45_000);

  it('detaches file reads, including absent configuration, without invalidating the old output on edit', async () => {
    const workspace = await mkdtemp(path.resolve(import.meta.dirname, '../.aot-reload-'));
    try {
      const root = path.join(workspace, 'app');
      const file = (name: string) => path.resolve(root, name);
      const template = file('src/my-app.html');
      const missing = file('aurelia.project.json');
      const contents = new Map([
        [file('../base.json'), JSON.stringify({ compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' } })],
        [file('tsconfig.json'), JSON.stringify({ extends: '../base.json', include: ['src'] })],
        [file('package.json'), JSON.stringify({ type: 'module', dependencies: { aurelia: '2.0.0-rc.2' } })],
        [file('src/globals.d.ts'), 'type Caption = string;'],
        [file('src/data.ts'), "export const caption: Caption = 'A';"],
        [file('src/main.ts'), "import Aurelia from 'aurelia'; import { MyApp } from './my-app'; Aurelia.app(MyApp).start();"],
        [file('src/my-app.ts'), "import { caption } from './data'; export class MyApp { message = caption; revised = 'B'; }"],
        [template, '<p>${message}</p>'],
      ]);
      await mkdir(file('src'), { recursive: true });
      await Promise.all([...contents].map(([name, text]) => writeFile(name, text)));
      await writeFile(file('.env'), 'NOT_A_SOURCE=1');
      const provider = new SemanticAotArtifactProvider();
      const observed: string[] = [];
      const open = (runtimeTemplate?: string) => provider.openBuild({
        ...options,
        root,
        ...(runtimeTemplate == null ? {} : { compilationMode: 'hybrid', runtimeTemplates: [runtimeTemplate] }),
        onWatchFile: fileName => observed.push(path.normalize(fileName)),
        conventionTransformAdmission: {
          providerModuleSpecifier: '@aurelia-ls/aot-vite', patternResolutionBase: root,
          include: ['src/**/*.{ts,js,html}'], exclude: [],
        },
      });
      const first = await open();
      const watched = first.watchFiles.map(name => path.normalize(name));
      expect(watched).toEqual(expect.arrayContaining([...contents.keys(), missing]));
      expect(observed).toEqual(expect.arrayContaining([...contents.keys(), missing]));
      expect(watched).not.toContain(file('.env'));
      expect(watched.some(name => name.includes(`${path.sep}node_modules${path.sep}`))).toBe(false);
      expect(Object.isFrozen(first.watchFiles)).toBe(true);
      expect(JSON.stringify(first)).not.toContain('globals.d.ts');
      expect(first.isCurrent()).toBe(true);
      await writeFile(missing, '{}');
      expect(first.isCurrent()).toBe(false);
      await rm(missing);
      for (const [name, text] of contents) {
        await writeFile(name, text + '\n');
        expect(first.isCurrent(), name).toBe(false);
        await writeFile(name, text);
      }
      expect(first.isCurrent()).toBe(true);
      await writeFile(template, '<p>${revised}</p>');
      const next = open();
      expect(provider.evidence()).toBeNull();
      const second = await next;
      expect(second.generation).not.toBe(first.generation);
      expect(second.isCurrent()).toBe(true);
      expect(first.isCurrent()).toBe(false);
      const original = await first.artifactFor({ sourcePath: template });
      const replacement = await second.artifactFor({ sourcePath: template });
      expect(original.code).toContain('"message"');
      expect(replacement.code).toContain('"revised"');
      first.close();
      expect(provider.evidence()?.artifacts.map(entry => entry.digest)).toEqual([replacement.digest]);
      second.close();
      expect(provider.evidence()).toBeNull();
      expect(second.evidence().artifacts[0]?.digest).toBe(replacement.digest);
      // The server may finish handling the first event of a burst after both
      // snapshots closed and the author has already undone the change.
      await writeFile(template, contents.get(template)!);
      expect(second.sameInputsExceptTextOf(first, { sourcePath: template })).toBe(true);
      expect(second.sameInputsExceptTextOf(first, { sourcePath: file('src/data.ts') })).toBe(false);
      expect(first.sameInputsExceptTextOf({}, { sourcePath: template })).toBe(false);
      await writeFile(missing, '{}');
      const withConfiguration = await open();
      expect(withConfiguration.sameInputsExceptTextOf(first, { sourcePath: missing })).toBe(false);
      withConfiguration.close();
      await rm(missing);
      observed.length = 0;
      await expect(open('views/missing.html')).rejects.toMatchObject({
        code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: file('views/missing.html'),
      });
      expect(observed).toContain(file('views/missing.html'));
      observed.length = 0;
      await writeFile(template, '<!--au--><p>Reserved marker</p>');
      await expect(open()).rejects.toMatchObject({ code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE' });
      expect(observed).toEqual(expect.arrayContaining([template, missing]));
      expect(provider.evidence()).toBeNull();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, 45_000);

  it('does not republish a prior session after a newer request fails, including a reentrant open on another root', async () => {
    const root = path.resolve(import.meta.dirname, '../../semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app');
    const provider = new SemanticAotArtifactProvider();
    const observed: string[] = [];
    const invalid = {
      ...options,
      root: path.resolve(import.meta.dirname, '../../../fixtures/hello-world'),
      onWatchFile: (fileName: string) => observed.push(path.normalize(fileName)),
      nominatedEntry: { sourceFilePath: 'src/main.ts', callable: { kind: 'export', name: 'missing' } },
    } as const;
    const refusal = { code: 'SEMANTIC_APP_ENTRY_ACTIVATION_REFUSED' };
    const initial = await provider.openBuild({ root, ...options });
    await expect(provider.openBuild(invalid)).rejects.toMatchObject(refusal);
    expect(observed).toContain(path.join(invalid.root, 'src/main.ts'));
    expect(provider.evidence()).toBeNull();

    let newer: Promise<unknown> | undefined;
    const older = await provider.openBuild({
      root,
      ...options,
      resolveTemplateAssets() {
        newer ??= provider.openBuild(invalid).catch((error: unknown) => error);
        return [];
      },
    });
    expect(await newer).toMatchObject(refusal);
    const sourcePath = path.join(root, 'src/my-app.html');
    expect(await older.artifactFor({ sourcePath })).toEqual(await initial.artifactFor({ sourcePath }));
    expect(provider.evidence()).toBeNull();
  }, 45_000);
});
