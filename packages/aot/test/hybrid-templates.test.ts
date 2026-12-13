import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SemanticAotArtifactProvider, type SemanticAotBuildRequest } from '../src/index.js';

const temporary: string[] = [];
const options = {
  mode: 'production', environmentName: 'client', sourcemap: true, compilationMode: 'hybrid',
} as const;
const application = [
  "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
  "import template from './panel.html';",
  "@customElement({ name: 'runtime-panel', template }) class Panel { title = 'Panel'; }",
  "@customElement({ name: 'my-app', template: '<h1>${title}</h1><runtime-panel></runtime-panel>', dependencies: [Panel] })",
  "class App { title = 'Application'; }",
  'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
].join('\n');

async function fixture(source = application) {
  const root = await mkdtemp(path.join(tmpdir(), 'aot-hybrid-'));
  temporary.push(root);
  const script = path.join(root, 'main.ts');
  const template = path.join(root, 'panel.html');
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowArbitraryExtensions: true },
    include: ['*.ts', '*.html'],
  }));
  await writeFile(script, source);
  await writeFile(template, '<p>${title}</p>');
  const provider = new SemanticAotArtifactProvider();
  return {
    script, template, provider,
    build: (runtimeTemplates: readonly string[] = ['panel.html']) =>
      provider.openBuild({ ...options, root, runtimeTemplates }),
  };
}

afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('explicit runtime template selection', () => {
  it('rejects invalid JavaScript options before project discovery, rather than silently defaulting', async () => {
    const provider = new SemanticAotArtifactProvider();
    const root = path.join(tmpdir(), 'not-an-admitted-project');
    const invalid: Record<string, unknown[]> = {
      compilationMode: ['jit', null, false],
      runtimeConfiguration: ['preserv', null, 1],
      compilerTarget: ['ga', null, {}],
      sourcemap: ['true', null, 0],
      runtimeTemplates: [null, 'panel.html', { 0: 'panel.html', length: 1 }, [null], ['panel.html', false], new Array(1)],
    };
    for (const [field, values] of Object.entries(invalid)) {
      for (const value of values) {
        const request = { ...options, root, compilationMode: field === 'runtimeTemplates' ? 'hybrid' : 'strict',
          [field]: value } as SemanticAotBuildRequest;
        await expect(provider.openBuild(request)).rejects.toMatchObject({
          code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringContaining(field),
        });
      }
    }
    expect(provider.evidence()).toBeNull();
  });

  it('requires an exact path and the full runtime, without silently changing another profile', async () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const request = { ...options, root, runtimeTemplates: ['panel.html'] };
    const provider = new SemanticAotArtifactProvider();
    const invalid: Partial<SemanticAotBuildRequest>[] = [
      { compilationMode: 'strict' }, { compilationMode: 'compatible' },
      { runtimeConfiguration: 'replace-explicit' }, { runtimeConfiguration: 'require-replaceable' },
      { frameworkLinks: {} as SemanticAotBuildRequest['frameworkLinks'] },
      { runtimeTemplates: undefined }, { runtimeTemplates: [] },
      { runtimeTemplates: ['panel.html', './panel.html'] },
      ...['*.html', '../panel.html', 'panel.ts', path.join(root, 'panel.html'), 'panel.html?raw', 'x#panel.html']
        .map(selector => ({ runtimeTemplates: [selector] })),
    ];
    for (const override of invalid) {
      await expect(provider.openBuild({ ...request, ...override })).rejects.toMatchObject({
        code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringMatching(/runtimeTemplates|runtimeConfiguration/u),
      });
    }
    expect(provider.evidence()).toBeNull();
  });

  it('retains the selected HTML but still patches a sibling in the same authored module', async () => {
    const { script, template, build } = await fixture();
    const runtimeTemplates = ['./panel.html'];
    const opening = build(runtimeTemplates);
    runtimeTemplates[0] = 'other.html'; // caller cannot move the selection after admission
    const session = await opening;
    expect(session.runtimeTemplates).toEqual([template]);
    expect(session.templateDispositionFor({ sourcePath: template })).toBe('runtime');
    expect(session.runtimeTemplateSourceFor({ sourcePath: template })).toBe('<p>${title}</p>');
    expect(session.runtimeTemplateSourceFor({ sourcePath: script })).toBeUndefined();
    expect(() => session.templateDispositionFor({ sourcePath: `${template}.other.html` })).toThrow(/No semantic/);
    await expect(session.artifactFor({ sourcePath: template })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_INVALID_HANDOFF',
    });
    const patch = await session.transformSource({ sourcePath: script, code: application });
    expect(patch?.resources.map(resource => resource.definitionName)).toEqual(['my-app']);
    await session.virtualModuleFor({ specifier: patch!.resources[0]!.payloadSpecifier });
    expect(session.evidence()).toMatchObject({
      compilation: { mode: 'hybrid', fallbackScope: 'template', preserved: [{
        resourceName: 'runtime-panel', source: { path: template }, disposition: 'explicit-runtime',
      }] },
      runtimeConfiguration: { mode: 'preserve', modules: [] },
      artifacts: [{ definitionName: 'my-app', needsCompile: false }],
    });
    expect(session.advisories).toMatchObject([{
      code: 'AOT_TEMPLATE_JIT_PRESERVED', sourcePath: template,
      message: expect.stringMatching(/runtime-panel.*template compiler.*expression parser/u),
    }]);
    await writeFile(template, '<p>${title}!</p>');
    expect(session.runtimeTemplateSourceFor({ sourcePath: template })).toBe('<p>${title}</p>');
    expect(session.isCurrent()).toBe(false);
    expect((await build()).runtimeTemplateSourceFor({ sourcePath: template })).toBe('<p>${title}!</p>');
  });

  it('rejects unmatched and shared files instead of widening a runtime selection', async () => {
    const { build, script } = await fixture();
    await expect(build(['missing.html'])).rejects.toThrow(/missing\.html.*found 0/u);
    await writeFile(script, application.replace("@customElement({ name: 'my-app'", [
      "@customElement({ name: 'second-panel', template }) class SecondPanel {}",
      "@customElement({ name: 'my-app'",
    ].join('\n')).replace('dependencies: [Panel]', 'dependencies: [Panel, SecondPanel]'));
    await expect(build()).rejects.toThrow(/panel\.html.*found 2/u);
  });

  it('keeps parser failures in either lane and opens only after repair', async () => {
    const { build, template, script } = await fixture();
    await writeFile(template, '<input value.bind="title +">');
    await expect(build()).rejects.toMatchObject({ code: 'AOT_ARTIFACT_INVALID_SOURCE', sourcePath: template });
    await writeFile(template, '<input value.bind="title">');
    await writeFile(script, application.replace('<h1>${title}</h1>', '<input value.bind="title +">'));
    await expect(build()).rejects.toMatchObject({ code: 'AOT_ARTIFACT_INVALID_SOURCE', sourcePath: script });
    await writeFile(script, application);
    expect((await build()).runtimeTemplates).toEqual([template]);
  });

  it('never localizes a cross-definition hook that requires application-wide fallback', async () => {
    const root = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/compatible-hooks');
    const provider = new SemanticAotArtifactProvider();
    await expect(provider.openBuild({ ...options, root, runtimeTemplates: ['src/runtime-page.html'] }))
      .rejects.toMatchObject({
        code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
        message: expect.stringMatching(/getBoundingClientRect.*entire application as JIT/u),
      });
    expect(provider.evidence()).toBeNull();
  });

  it('checks dormant processContent on effective registrations, even without a template of its own', async () => {
    const source = application
      .replace("import template from './panel.html';", [
        "import template from './panel.html';",
        "@customElement({ name: 'late-hook', template: null })",
        'class Gate { static processContent(node: HTMLElement) { node.getBoundingClientRect(); } }',
      ].join('\n'))
      .replace("class Panel {", "class Panel { markup = '<late-hook></late-hook>';")
      .replace('register(StandardConfiguration)', 'register(StandardConfiguration, Gate)');
    const { build, script, template } = await fixture(source);
    await writeFile(template, '<au-compose template.bind="markup"></au-compose>');
    await expect(build()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: script, start: source.indexOf('processContent'),
      message: expect.stringMatching(/cannot confine processContent.*late-hook.*AuCompose/u),
    });
    // Merely declaring a namesake in the same file does not register it.
    await writeFile(script, source.replace('StandardConfiguration, Gate)', 'StandardConfiguration)'));
    expect((await build()).runtimeTemplates).toEqual([template]);
    // Conversely, keeping the registration does not imply a call without runtime markup.
    await writeFile(script, source);
    await writeFile(template, '<p>${title}</p>');
    expect((await build()).runtimeTemplates).toEqual([template]);
  });

  it('never calls an explicitly all-runtime selection a successful AOT artifact', async () => {
    const root = path.resolve(import.meta.dirname, '../../semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app');
    const session = await new SemanticAotArtifactProvider().openBuild({
      ...options, root, runtimeTemplates: ['src/my-app.html'],
    });
    expect(session.evidence()).toMatchObject({
      compilation: { mode: 'hybrid', fallbackScope: 'template', preserved: [{ disposition: 'explicit-runtime' }] },
      artifacts: [],
    });
    expect(session.templateDispositionFor({ sourcePath: path.join(root, 'src/my-app.html') })).toBe('runtime');
    expect(() => session.templateDispositionFor({ sourcePath: path.join(root, 'src/unused.html') })).toThrow(/No semantic/);
  });

  it('refuses HTML-only convention metadata that is invisible to compiled callers', async () => {
    const source = application.replace("import template from './panel.html';", "import { RuntimePanel as Panel } from './runtime-panel';")
      .replace("@customElement({ name: 'runtime-panel', template }) class Panel { title = 'Panel'; }", '')
      .replace('<runtime-panel>', '<runtime-panel value.bind="title">');
    const { script, provider } = await fixture(source);
    const root = path.dirname(script);
    const file = path.join(root, 'runtime-panel.html');
    await writeFile(path.join(root, 'runtime-panel.ts'), "export class RuntimePanel { value = ''; }");
    const open = () => provider.openBuild({
      ...options, root, runtimeTemplates: ['runtime-panel.html'],
      conventionTransformAdmission: {
        providerModuleSpecifier: '@aurelia-ls/aot-vite', patternResolutionBase: root,
        include: ['**/*.{js,ts,html}'], exclude: [],
      },
    });
    const prefix = '<!-- header -->\r\n';
    const declaration = '<bindable name="value">';
    await writeFile(file, prefix + declaration + '</bindable><p>${value}</p>');
    await expect(open()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: file, start: prefix.length, end: prefix.length + declaration.length,
      message: expect.stringMatching(/Hybrid compilation.*bindable.*compiled callers/u),
    });
    await writeFile(file, '<template alias="alternate"><p>${value}</p></template>');
    await expect(open()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: file, start: 10,
      message: expect.stringContaining("'alias' metadata"),
    });
    await writeFile(file, '<template use-shadow-dom><slot></slot></template>');
    await expect(open()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath: file, start: 10,
      message: expect.stringContaining("'use-shadow-dom' metadata"),
    });
    await writeFile(file, '<template><slot></slot></template>');
    await expect(open()).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_INVALID_SOURCE', sourcePath: file, message: expect.stringContaining('AUR0717'),
    });
    await writeFile(file, '<!-- <bindable name="value"> --><p>${value}</p>');
    expect((await open()).runtimeTemplates).toEqual([file]);
  });

  it('retains the full JIT definition of a convention class with an executable setter', async () => {
    const root = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/hybrid-runtime');
    const sourcePath = path.join(root, 'src/runtime-panel.html');
    const request = {
      ...options, root,
      conventionTransformAdmission: {
        providerModuleSpecifier: '@aurelia-ls/aot-vite', patternResolutionBase: root,
        include: ['src/**/*.{js,ts,html}'], exclude: [],
      },
    } as const;
    const provider = new SemanticAotArtifactProvider();
    const strict = await provider.openBuild({ ...request, compilationMode: 'strict' });
    await expect(strict.artifactFor({ sourcePath })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_HEADER', message: expect.stringContaining('executable setter'),
    });
    expect(strict.templateDispositionFor({ sourcePath })).toBe('compiled'); // no fallback on failure
    const hybrid = await provider.openBuild({ ...request, runtimeTemplates: ['src/runtime-panel.html'] });
    expect(hybrid.templateDispositionFor({ sourcePath })).toBe('runtime');
    expect(hybrid.runtimeTemplateSourceFor({ sourcePath })).toBe(await readFile(sourcePath, 'utf8'));
    const carrier = path.join(root, 'src/runtime-panel.ts');
    const code = await readFile(carrier, 'utf8');
    expect(await hybrid.transformSource({ sourcePath: carrier, code })).toBeNull();
    await expect(hybrid.transformSource({ sourcePath: carrier, code: code + ' ' })).rejects.toMatchObject({
      code: 'AOT_SOURCE_STALE',
    });
  });
});
