import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

const fixture = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/development');
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function application(decorator = false) {
  const root = await mkdtemp(path.resolve(import.meta.dirname, '../.aot-hot-'));
  roots.push(root);
  await cp(path.join(fixture, 'src'), path.join(root, 'src'), { recursive: true });
  await cp(path.join(fixture, 'ordinary.js'), path.join(root, 'ordinary.js'));
  await cp(path.join(fixture, 'tsconfig.json'), path.join(root, 'tsconfig.json'));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', dependencies: { aurelia: '2.0.0-rc.2' } }));
  const script = path.join(root, 'src/my-app.ts');
  const sourcePath = path.join(root, 'src/my-app.html');
  const source = await readFile(sourcePath, 'utf8');
  if (decorator) {
    await writeFile(script, [
      "import { customElement } from 'aurelia';",
      "import template from './my-app.html';",
      "@customElement({ name: 'my-app', template })",
      await readFile(script, 'utf8'),
    ].join('\n'));
  }
  const provider = new SemanticAotArtifactProvider();
  const open = async (html: string, development = true) => {
    await writeFile(sourcePath, html);
    return provider.openBuild({
      root, mode: 'development', development, environmentName: 'client', sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
      conventionTransformAdmission: {
        providerModuleSpecifier: '@aurelia-ls/aot-vite', patternResolutionBase: root,
        include: ['src/**/*.{ts,js,html}'], exclude: [],
      },
    });
  };
  return { open, script, source, sourcePath };
}

describe('compiled root hot text', () => {
  it('distinguishes an occupied locator from a missing file even when neither supplies text', async () => {
    const { open, source, sourcePath } = await application();
    const root = path.resolve(path.dirname(sourcePath), '..');
    const config = path.join(root, 'aurelia.project.json');
    const local = path.join(root, 'src/package.json');
    const installed = path.join(root, 'node_modules/typescript/package.json');
    await mkdir(path.dirname(installed), { recursive: true });
    const missing = await open(source);
    const signature = missing.hotTemplateFor({ sourcePath })!.signature;
    const watched = missing.watchFiles.map(file => path.normalize(file));
    expect(watched).toEqual(expect.arrayContaining([config, local]));
    expect(watched).not.toContain(installed);
    for (const locator of [config, local, installed]) {
      await mkdir(locator);
      expect(missing.isCurrent(), locator).toBe(false);
      if (locator !== config) expect(path.normalize(missing.staleCompilerInput()!)).toBe(locator);
      const occupied = await open(source);
      expect(occupied.isCurrent(), locator).toBe(true);
      expect(occupied.sameInputsExceptTextOf(missing, { sourcePath }), locator).toBe(false);
      expect(occupied.hotTemplateFor({ sourcePath })?.signature, locator).not.toBe(signature);
      await rm(locator, { recursive: true });
      expect(occupied.isCurrent(), locator).toBe(false);
      if (locator !== config) expect(path.normalize(occupied.staleCompilerInput()!)).toBe(locator);
      expect(missing.isCurrent(), locator).toBe(true);
      occupied.close();
    }
    missing.close();
  }, 45_000);

  it('distinguishes a first-save optimizer cache from a newly resolved package', async () => {
    const { open, source, sourcePath } = await application();
    const root = path.resolve(path.dirname(sourcePath), '..');
    const widget = path.join(root, 'ordinary.js');
    const first = await open(source);
    await mkdir(path.join(root, 'node_modules/.vite'), { recursive: true });
    // The old negative probe must still force revalidation. A fresh lookup
    // only finds missing children, not a new local copy of the framework.
    expect(first.isCurrent()).toBe(false);
    const cached = await open(source);
    expect(cached.hotTemplateFor({ sourcePath })!.signature).toBe(first.hotTemplateFor({ sourcePath })!.signature);
    await writeFile(widget, (await readFile(widget, 'utf8')).replace('original', 'changed'));
    const edited = await open(source);
    expect(edited.sameInputsExceptTextOf(first, { sourcePath: widget })).toBe(true);
    expect(edited.sameInputsExceptTextOf(first, { sourcePath })).toBe(false);
    for (const session of [first, cached, edited]) session.close();
  }, 45_000);

  it('distinguishes package resolution from watcher subscriptions and unrelated output files', async () => {
    const { open, source, sourcePath } = await application();
    const root = path.resolve(path.dirname(sourcePath), '..');
    const facade = path.join(root, 'node_modules/aurelia');
    const manifest = path.join(facade, 'package.json');
    const entry = path.join(facade, 'index.mjs');
    const text = JSON.stringify({
      name: 'aurelia', version: '2.0.0-rc.2', type: 'module',
      exports: { '.': { types: './index.d.ts', import: './index.mjs' } },
    });
    await mkdir(facade, { recursive: true });
    await writeFile(manifest, text);
    await writeFile(entry, "export * from '@aurelia/runtime-html';");
    await writeFile(path.join(facade, 'index.d.ts'), "export * from '@aurelia/runtime-html';");
    const first = await open(source);
    const hot = first.hotTemplateFor({ sourcePath })!;
    expect(first.watchFiles.map(file => path.normalize(file))).not.toContain(manifest);
    await mkdir(path.join(root, 'node_modules/.vite'));
    await mkdir(path.join(root, 'dist'));
    await writeFile(path.join(root, 'dist/app.js'), 'built');
    expect(first.isCurrent()).toBe(true);

    await writeFile(manifest, text.replace('rc.2', 'rc.1'));
    expect(first.isCurrent()).toBe(false);
    await writeFile(manifest, text);
    expect(first.isCurrent()).toBe(true);
    await rm(entry);
    expect(first.isCurrent()).toBe(false);
    await writeFile(entry, "export * from '@aurelia/runtime-html';");
    expect(first.isCurrent()).toBe(true);
    const nested = path.join(facade, 'node_modules');
    await mkdir(path.join(nested, '@aurelia/runtime-html'), { recursive: true });
    await writeFile(path.join(nested, '@aurelia/runtime-html/package.json'), '{"version":"2.0.0-rc.1"}');
    expect(first.isCurrent()).toBe(false);
    await rm(nested, { recursive: true });
    expect(first.isCurrent()).toBe(true);

    // The same version can select a different module with no change to the app or its template.
    await cp(entry, path.join(facade, 'other.mjs'));
    await writeFile(manifest, text.replace('index.mjs', 'other.mjs'));
    const second = await open(source);
    await writeFile(manifest, text);
    expect(second.isCurrent()).toBe(false);
    expect(first.isCurrent()).toBe(true);
    expect(second.sameInputsExceptTextOf(first, { sourcePath })).toBe(false);
    expect(second.hotTemplateFor({ sourcePath })!.signature).not.toBe(hot.signature);
    first.close();
    second.close();
  }, 45_000);

  it.each([false, true])('attaches only to the actual DOM payload and proves multiple text writes (decorator: %s)', async decorator => {
    const { open, source, sourcePath, script } = await application(decorator);
    const html = source + '<span class="plain" id="status">Ready</span>';
    async function consume(text: string) {
      const session = await open(text);
      expect(session.evidence().runtimeConfiguration.modules[0]?.registrations.eventModifier?.exportName)
        .toBe('EventModifierRegistration');
      expect(session.ownsSource({ sourcePath })).toBe(true);
      expect(session.ownsSource({ sourcePath: script })).toBe(true);
      expect(session.ownsSource({ sourcePath: path.join(path.dirname(script), 'main.ts') })).toBe(true);
      expect(session.ownsSource({ sourcePath: path.resolve(path.dirname(script), '../ordinary.js') })).toBe(false);
      const proof = session.hotTemplateFor({ sourcePath });
      if (proof == null) throw new Error('Expected the development root to be hot.');
      expect(session.evidence().artifacts).toHaveLength(0);
      expect(JSON.stringify(proof)).not.toContain('my-app');
      expect(Object.isFrozen(proof.fields[0])).toBe(true);
      const artifact = await session.artifactFor({ sourcePath });
      expect(artifact.payload != null).toBe(decorator);
      const module = artifact.payload == null ? artifact
        : await session.virtualModuleFor({ specifier: artifact.payload.payloadSpecifier });
      expect(artifact.hotTemplate).toEqual(decorator ? undefined : proof);
      expect(module?.hotTemplate).toEqual(proof);
      return { proof, code: module!.code };
    }
    const original = await consume(html);
    expect(original.proof.fields).toEqual([
      { id: 'heading', tag: 'h1', text: 'Hello' },
      { id: 'status', tag: 'span', text: 'Ready' },
    ]);
    const edited = await consume(html.replace('Hello', 'New title').replace('Ready', 'Done'));
    expect(edited.proof.key).toBe(original.proof.key);
    expect(edited.proof.signature).toBe(original.proof.signature);
    expect(edited.proof.revision).not.toBe(original.proof.revision);
    expect(edited.code).toBe(original.code
      .replace('append("Hello")', 'append("New title")')
      .replace('append("Ready")', 'append("Done")'));
  }, 45_000);

  it('distinguishes other generated operations, sibling text, configuration, and app code from hot fields', async () => {
    const { open, source, sourcePath, script } = await application();
    const cold = await open(source, false);
    expect(cold.evidence().runtimeConfiguration.modules[0]?.registrations.eventModifier).toBeNull();
    expect(cold.hotTemplateFor({ sourcePath })).toBeUndefined();
    expect((await cold.artifactFor({ sourcePath })).hotTemplate).toBeUndefined();
    const shape = async (html: string) => (await open(html)).hotTemplateFor({ sourcePath })?.signature;
    const initial = await shape(source);
    expect(initial).toBeDefined();
    expect(await shape(source.replace('${draft}', '${count}'))).not.toBe(initial);
    expect(await shape(source.replace('Add', 'More'))).not.toBe(initial);
    const config = path.resolve(path.dirname(script), '../tsconfig.json');
    const configText = await readFile(config, 'utf8');
    await writeFile(config, configText + '\n');
    expect(await shape(source)).not.toBe(initial);
    await writeFile(config, configText);
    const original = await readFile(script, 'utf8');
    await writeFile(script, original.replace('first', 'other'));
    expect(await shape(source)).not.toBe(initial);
    await writeFile(script, original);
    expect(await shape(source)).toBe(initial);
  }, 60_000);

  it('declines ambiguous, generated, dynamic, recovered and non-root text', async () => {
    const { open, sourcePath } = await application();
    const heading = '<h1 id="heading">Hello</h1>';
    for (const html of [
      heading + '<p id="heading">Duplicate</p>',
      heading + '<p if.bind="count">Conditional</p>',
      heading + '<span id.bind="draft"></span>',
      '<h1 id="heading">${draft}</h1>',
      '<h1 id="heading" click.trigger="increment()">Hello</h1>',
      '<section>' + heading + '</section>',
      '<table>' + heading + '</table>',
    ]) {
      const session = await open(html);
      expect(session.hotTemplateFor({ sourcePath }), html).toBeUndefined();
      expect((await session.artifactFor({ sourcePath })).hotTemplate, html).toBeUndefined();
    }
  }, 60_000);
});
