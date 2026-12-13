import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
      .replace('createTextNode("Hello")', 'createTextNode("New title")')
      .replace('createTextNode("Ready")', 'createTextNode("Done")'));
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
