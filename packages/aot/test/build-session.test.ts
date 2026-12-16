import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

const options = { mode: 'development', environmentName: 'client', sourcemap: true };

describe('repeated semantic AOT builds', () => {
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
