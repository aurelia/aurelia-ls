import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ResourceCarrierKind,
  SEMANTIC_APP_RUNTIME_REGISTRATION_REQUIREMENTS_VERSION,
  RuntimeRegistrationRequirementGroupKind,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
  TemplateCompilerFrameworkInstructionType,
  type TemplateCompilerCompiledHandoffInstructionValue,
  type TemplateCompilerCompiledHandoffSpreadExpressionEntry,
  type TemplateCompilerCompiledHandoffValue,
  type RuntimeRegistrationRequirementReason,
  type RuntimeRegistrationRequirementSelection,
  type SemanticAppRuntimeRegistrationRequirements,
} from '@aurelia-ls/semantic-runtime/browser-template';
import { JSDOM } from 'jsdom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  AOT_FRAMEWORK_LINK_PROTOCOL,
  AOT_RC2_FRAMEWORK_LINK_EXPECTATIONS,
  AOT_RC2_FRAMEWORK_LINK_GRAPH_FINGERPRINT,
  SemanticAotArtifactProvider,
  type SemanticAotBuildSession,
  type AotPrepareFrameworkLinksRequest,
} from '../src/index.js';
import {
  collapseEquivalentAotResourcePlans,
  collectAotRuntimeLookups,
  frameworkLinkSessionAdmission,
  runtimeCompilerReplacementRefusal,
  runtimeSpreadClosureRefusal,
  validateAotCarrierPatchHandoff,
} from '../src/semantic-artifact-provider.js';
import { AOT_RUNTIME_SPREAD_CAPTURE_PROTOCOL, AOT_RUNTIME_SPREAD_PLAN_PROTOCOL } from '../src/runtime-configuration.js';
import { AOT_COMPILER_PATCH_RUNTIME_MODULE_ID } from '../src/compiler-patch-runtime-module.js';
import type { AotSourceTransformResourcePlan } from '../src/source-transform.js';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');
const fixtureRoot = path.resolve(
  repositoryRoot,
  'packages/semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app',
);
const templatePath = path.resolve(fixtureRoot, 'src/my-app.html');
const componentPath = path.resolve(fixtureRoot, 'src/my-app.ts');
const stateFormRoot = path.resolve(
  repositoryRoot,
  'packages/semantic-runtime/fixtures/pressure/app-pattern-state-backed-form',
);
const stateFormTemplatePath = path.resolve(stateFormRoot, 'src/components/state-backed-form.html');
const repeatViewRoot = path.resolve(
  repositoryRoot,
  'packages/aot-benchmarks/fixtures/repeat/benchmarks/app-repeat-view',
);
const temporaryDirectories: string[] = [];
const provider = new SemanticAotArtifactProvider();
let session: SemanticAotBuildSession;

beforeAll(async () => {
  session = await provider.openBuild({
    root: fixtureRoot,
    mode: 'production',
    environmentName: 'client',
    sourcemap: true,
  });
});

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ));
});

describe('semantic AOT artifact provider', () => {
  it('maps each generated child transfer to its actual expression, not a same-spelled sibling', async () => {
    const root = await mkdtemp(path.resolve(import.meta.dirname, '../.tmp-aot-reads-'));
    temporaryDirectories.push(root);
    const entry = path.join(root, 'index.js');
    const code = [
      "import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';",
      "const Row = CustomElement.define({ name:'task-row', bindables:['label','extra'],",
      "  template:'<h2>${label}</h2><i>${extra}</i>' }, class {});",
      "const App = CustomElement.define({ name:'test-app', dependencies:[Row],",
      '  template: `<p>🌊</p><task-row repeat.for="item of items"',
      '    label.bind="item.label" extra.bind="item.label"></task-row>` }, class { items = [] });',
      'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
    ].join('\r\n');
    await writeFile(entry, code);
    await writeFile(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"allowJs":true}}');
    const build = await new SemanticAotArtifactProvider().openBuild({
      root, mode: 'production', environmentName: 'client', sourcemap: true, runtimeConfiguration: 'require-replaceable',
    });
    const transformed = await build.transformSource({ sourcePath: entry, code });
    expect(transformed?.resources).toHaveLength(2);
    for (const resource of transformed!.resources) {
      const payload = (await build.virtualModuleFor({ specifier: resource.payloadSpecifier }))!;
      const evidence = build.evidence().artifacts.find(item => item.payloadSpecifier === resource.payloadSpecifier)!;
      const map = new SourceMap({ ...evidence.map, sourceRoot: '' });
      expect(evidence.bindingReads).toHaveLength(2);
      for (const { start, end, read, targetProperty } of evidence.bindingReads) {
        const wire = JSON.parse(payload.code.slice(start, end));
        const prefix = payload.code.slice(0, start).split('\n');
        const mapped = map.findEntry(prefix.length - 1, prefix.at(-1)!.length);
        const expression = read.member ? 'item.label' : read.scope.name;
        const offset = targetProperty === 'extra' ? code.lastIndexOf(expression)
          : targetProperty === 'label' ? code.indexOf(expression) : code.indexOf('${' + expression) + 2;
        expect(read.source.start).toBe(offset);
        const lines = code.slice(0, offset).split('\r\n');
        expect(mapped).toMatchObject({ originalLine: lines.length - 1, originalColumn: lines.at(-1)!.length });
        if (targetProperty == null) expect(wire).toMatchObject({ type: 30, from: { name: read.scope.name } });
        else expect(wire).toMatchObject({ type: 12, mode: 2, to: targetProperty, from: { name: 'label' } });
      }
      const first = evidence.bindingReads[0]!;
      (first.read.scope as {name: string}).name = 'tampered';
      expect(build.evidence().artifacts.find(item => item.payloadSpecifier === resource.payloadSpecifier)!
        .bindingReads[0]!.read.scope.name).not.toBe('tampered');
    }
    expect(build.evidence().runtimeConfiguration.nodeObserverLocator.state).toBe('no-static-demand');
  });

  it('distinguishes preview variants and declines even a valid RC.2 rewrite without losing AOT', async () => {
    const request = {
      root: fixtureRoot, mode: 'production', environmentName: 'client', sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
    } as const;
    const current = await new SemanticAotArtifactProvider().openBuild(request);
    const preview = await new SemanticAotArtifactProvider().openBuild({ ...request, compilerTarget: 'post-rc2-preview' });
    const before = await current.artifactFor({ sourcePath: templatePath });
    const after = await preview.artifactFor({ sourcePath: templatePath });
    expect(after.resource!.compilerVariantKey).not.toBe(before.resource!.compilerVariantKey);
    const link = await exactFrameworkLinkRequest();
    expect((await current.prepareFrameworkLinks(link)).disposition).toBe('applied');
    expect(await preview.prepareFrameworkLinks(link)).toMatchObject({
      disposition: 'c0-fallback', reason: { summary: expect.stringContaining('framework-link-compiler-target-unsupported') },
    });
    expect(preview.evidence().compilation.fallbackScope).toBe('none');
    expect(preview.evidence().artifacts).toHaveLength(1);
  }, 30_000);
  it('raises composition inquiry only for an admitted built-in use before compiler replacement', async () => {
    const compositionSession = await new SemanticAotArtifactProvider().openBuild({
      root: path.resolve(repositoryRoot, 'packages/semantic-runtime/fixtures/pressure/content-projection-topology'),
      mode: 'production', environmentName: 'client', sourcemap: true, runtimeConfiguration: 'require-replaceable',
    });
    expect(compositionSession.evidence()).toMatchObject({
      analysisCount: 2,
      analysis: { depth: 'binding-observation', templateBreadth: 'app-aggregate' },
      compilation: { fallbackScope: 'none' },
    });
    expect(compositionSession.evidence().runtimeConfiguration.occurrences.some((entry) => entry.disposition === 'replaced')).toBe(true);
  }, 30_000);

  it('detaches a real paired-file compiler handoff and emits one executable template module', async () => {
    const artifact = await session.artifactFor({ sourcePath: templatePath });

    expect(artifact.sourcePath).toBe(templatePath);
    expect(artifact.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(artifact.map.sources).toEqual([templatePath]);
    expect(artifact.map.sourcesContent[0]).toContain('${message}');
    expect(artifact.code).toContain('needsCompile: false');
    expect(artifact.code).toContain('$document.createComment("au")');
    expect(artifact.code).toContain('"$kind": "AccessScope"');
    expect(artifact.payload).toBeNull();
    expect(artifact.resource).toMatchObject({
      carrierSourcePath: componentPath,
      resourceKey: expect.any(String),
      compilerVariantKey: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
      definitionName: 'my-app',
    });

    const outputRoot = await makeTemporaryDirectory('artifact-');
    temporaryDirectories.push(outputRoot);
    const outputPath = path.resolve(outputRoot, 'my-app.aot.mjs');
    await writeFile(outputPath, artifact.code, 'utf8');
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const previousDocument = globalThis.document;
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
    let module: {
      readonly name: string;
      readonly template: HTMLTemplateElement;
      readonly needsCompile: boolean;
      readonly instructions: readonly (readonly { readonly type: number; readonly from: unknown }[])[];
    };
    try {
      module = await import(`${pathToFileURL(outputPath).href}?digest=${artifact.digest}`) as typeof module;
    } finally {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: previousDocument });
      dom.window.close();
    }

    expect(module.name).toBe('my-app');
    expect(module.needsCompile).toBe(false);
    expect(module.template.outerHTML).toBe('<template><main>\n  <h1><!--au--> </h1>\n</main>\n</template>');
    expect(module.instructions).toEqual([[{
      type: 30,
      from: { $kind: 'AccessScope', name: 'message', ancestor: 0 },
    }]]);
    expect(provider.evidence()).toMatchObject({
      analysisCount: 1,
      analysis: {
        depth: 'runtime-topology',
        templateBreadth: 'app-aggregate',
      },
      artifacts: [{
        sourcePath: templatePath,
        definitionName: 'my-app',
        needsCompile: false,
        digest: artifact.digest,
        payloadSpecifier: null,
      }],
    });
  }, 15_000);

  it('fails closed for a template that does not belong to the analyzed project', async () => {
    await expect(session.artifactFor({ sourcePath: path.resolve(fixtureRoot, 'src/missing.html') }))
      .rejects.toMatchObject({ code: 'AOT_ARTIFACT_INVALID_HANDOFF' });
  }, 15_000);

  it('detaches one admitted revision for convention, paired bridge, patch and inline emission in either order', async () => {
    const root = await makeTemporaryDirectory('snapshot-');
    temporaryDirectories.push(root);
    const src = (file: string) => path.join(root, 'src', file);
    const completePath = src('my-app.html');
    const pairedPath = src('paired.html');
    const inlinePath = src('inline.ts');
    const complete = '<p stamp>${message}</p><paired-view></paired-view><inline-view></inline-view>';
    const stamp = "import { customAttribute } from 'aurelia'; @customAttribute('stamp') export class Marker {}";
    const paired = '<main>${message}</main>';
    const pairedRequest = {
      sourcePath: src('paired.ts'),
      code: [
        "import { customElement } from 'aurelia';",
        "import template from './paired.html';",
        "@customElement({ name: 'paired-view', template })",
        "export class Paired { message = 'old'; revised = 'new'; }",
      ].join('\n'),
    };
    const inline = [
      "import { customElement } from 'aurelia';",
      "const template = '<div>${message}</div>';",
      "@customElement({ name: 'inline-view', template })",
      "export class Inline { message = 'old'; revised = 'new'; }",
    ].join('\n');
    const revise = (text: string) => text.replace('${message}', '${revised}');
    await mkdir(src(''));
    await Promise.all([
      writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', dependencies: { aurelia: '2.0.0-rc.2' } })),
      writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', skipLibCheck: true },
        include: ['src'],
      })),
      writeFile(src('main.ts'), [
        "import Aurelia from 'aurelia';",
        "import { MyApp } from './my-app';",
        "import { Paired } from './paired';",
        "import { Inline } from './inline';",
        "import { Marker } from './stamp';",
        'Aurelia.register(Paired, Inline, Marker).app(MyApp).start();',
      ].join('\n')),
      writeFile(src('stamp.ts'), stamp),
      writeFile(src('unrelated.ts'), stamp.replaceAll('stamp', 'unrelated')),
      writeFile(src('my-app.ts'), "export class MyApp { message = 'old'; revised = 'new'; }"),
      writeFile(completePath, complete),
      writeFile(pairedRequest.sourcePath, pairedRequest.code),
      writeFile(pairedPath, paired),
      writeFile(inlinePath, inline),
    ]);
    const snapshots = new SemanticAotArtifactProvider();
    const open = () => snapshots.openBuild({
      root, mode: 'production', environmentName: 'client', sourcemap: true,
      conventionTransformAdmission: {
        providerModuleSpecifier: '@aurelia-ls/aot-vite', patternResolutionBase: root,
        include: ['src/**/*.{ts,js,html}'], exclude: [],
      },
    });
    const consume = async (build: SemanticAotBuildSession, code: string) => {
      const definition = await build.artifactFor({ sourcePath: completePath });
      const bridge = await build.artifactFor({ sourcePath: pairedPath });
      const carrier = await build.transformSource(pairedRequest);
      const owner = await build.transformSource({ sourcePath: inlinePath, code });
      const patch = await build.virtualModuleFor({ specifier: carrier!.resources[0]!.payloadSpecifier });
      const local = await build.virtualModuleFor({ specifier: owner!.resources[0]!.payloadSpecifier });
      if (patch == null || local == null) throw new Error('Missing compiler payload.');
      expect(bridge.payload?.payloadDigest).toBe(patch.digest);
      expect(bridge.map.sourcesContent).toEqual(patch.map?.sourcesContent);
      return { definition, bridge, patch, local };
    };

    const control = await consume(await open(), inline);
    const htmlFirst = await open();
    const sourceFirst = await open();
    // Neither class owns a template. Only the registered resource participates in the lookup table.
    const stampPath = src('stamp.ts');
    await expect(sourceFirst.transformSource({ sourcePath: stampPath, code: stamp })).resolves.toBeNull();
    await expect(sourceFirst.transformSource({ sourcePath: stampPath, code: stamp.replace('stamp', 'stomp') }))
      .rejects.toMatchObject({ code: 'AOT_SOURCE_STALE', sourcePath: stampPath });
    await expect(sourceFirst.transformSource({ sourcePath: src('unrelated.ts'), code: stamp })).resolves.toBeNull();
    await sourceFirst.transformSource(pairedRequest);
    // The publication decision must spend the captured resource import,
    // not merely confirm that the same module specifier still occurs.
    const mainPath = src('main.ts');
    const original = await readFile(mainPath, 'utf8');
    const selection = sourceFirst.packageImportsFor({ sourcePath: mainPath })!;
    expect(selection.imports).toContainEqual(expect.objectContaining({ specifier: './stamp', localName: 'Marker' }));
    expect(selection.matchesScriptBindings(original)).toBe(true);
    expect(selection.matchesScriptBindings(original.replace('{ Marker }', '{ Other as Marker }'))).toBe(false);
    expect(selection.matchesScriptBindings(original.replace('./stamp', './unrelated'))).toBe(false);

    // Check an already-open session after an edit and after exact restoration.
    // The unrelated class isn't a compiler input; the registered attribute and
    // package resolution are. The script transform above does not own this check.
    const manifest = path.join(root, 'package.json');
    const manifestText = await readFile(manifest, 'utf8');
    expect(sourceFirst.staleCompilerInput()).toBeUndefined();
    const unrelated = await readFile(src('unrelated.ts'), 'utf8');
    await writeFile(src('unrelated.ts'), unrelated.replace('unrelated', 'unrelated-other'));
    expect(sourceFirst.staleCompilerInput()).toBeUndefined();
    await writeFile(src('unrelated.ts'), unrelated);
    await writeFile(stampPath, stamp.replace('stamp', 'stomp'));
    expect(path.relative(root, sourceFirst.staleCompilerInput()!)).toBe(path.join('src', 'stamp.ts'));
    await writeFile(stampPath, stamp);
    expect(sourceFirst.staleCompilerInput()).toBeUndefined();
    await writeFile(manifest, manifestText.replace('rc.2', 'rc.1'));
    expect(path.relative(root, sourceFirst.staleCompilerInput()!)).toBe('package.json');
    await writeFile(manifest, manifestText);
    expect(sourceFirst.staleCompilerInput()).toBeUndefined();

    await Promise.all([
      writeFile(completePath, revise(complete)),
      writeFile(pairedPath, revise(paired)),
      writeFile(inlinePath, revise(inline)),
    ]);
    // Same-width edit outside the original decorator and class slices.
    await expect(htmlFirst.transformSource({ sourcePath: inlinePath, code: revise(inline) }))
      .rejects.toMatchObject({ code: 'AOT_SOURCE_STALE', sourcePath: inlinePath });
    expect(await consume(htmlFirst, inline)).toEqual(control);
    // Loaders can normalize a returned map. One consumer must not change another load or the recorded evidence.
    const first = await consume(htmlFirst, inline);
    for (const artifact of Object.values(first)) artifact.map!.sourcesContent[0] = 'mutated by caller';
    const receipt = htmlFirst.evidence();
    receipt.artifacts[0]!.map.sources[0] = 'also mutated';
    expect(await consume(htmlFirst, inline)).toEqual(control);
    expect(htmlFirst.evidence().artifacts[0]!.map.sources[0]).not.toBe('also mutated');
    expect(await consume(sourceFirst, inline)).toEqual(control);
    const changed = await consume(await open(), revise(inline));
    for (const kind of ['definition', 'patch', 'local'] as const) {
      expect(control[kind].code).toContain('"message"');
      expect(changed[kind].code).toContain('"revised"');
      expect(changed[kind].digest).not.toBe(control[kind].digest);
      expect(changed[kind].map?.sourcesContent).toEqual(control[kind].map?.sourcesContent.map(revise));
    }
    expect(changed.bridge.digest).not.toBe(control.bridge.digest);
    await writeFile(completePath, complete);
    const repaired = await consume(await open(), revise(inline));
    expect(repaired.definition.digest).toBe(control.definition.digest);
    expect(repaired.patch.digest).toBe(changed.patch.digest);
    expect(repaired.local.digest).toBe(changed.local.digest);
  }, 60_000);

  it('preserves the entire application and unmodeled template demand only in compatible mode', async () => {
    const root = path.resolve(repositoryRoot, 'packages/aot-assurance/fixtures/compatible-hooks');
    const compatibleProvider = new SemanticAotArtifactProvider();
    const options = {
      root, mode: 'production', environmentName: 'client', sourcemap: false,
      runtimeConfiguration: 'require-replaceable' as const,
    };
    await expect(compatibleProvider.openBuild(options)).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
      message: expect.stringContaining('process-content-unsupported'),
    });
    const compatible = await compatibleProvider.openBuild({ ...options, compilationMode: 'compatible' });
    const sourcePath = path.join(root, 'src/runtime-page.html');
    expect(compatible.templateDispositionFor({ sourcePath })).toBe('runtime');
    await expect(compatible.artifactFor({ sourcePath })).rejects.toMatchObject({ code: 'AOT_ARTIFACT_INVALID_HANDOFF' });
    const carrierPath = path.join(root, 'src/runtime-page.ts');
    expect(await compatible.transformSource({ sourcePath: carrierPath, code: await readFile(carrierPath, 'utf8') }))
      .toBeNull();
    const mainPath = path.join(root, 'src/main.ts');
    const transformed = await compatible.transformSource({ sourcePath: mainPath, code: await readFile(mainPath, 'utf8') });
    expect(transformed).toBeNull();
    expect(compatible.templateDispositionFor({ sourcePath: path.join(root, 'src/standalone-note.html') })).toBe('runtime');
    expect(compatible.templateDispositionFor({ sourcePath: path.join(root, 'src/not-in-analysis.html') })).toBe('runtime');
    expect(await compatible.transformSource({ sourcePath: path.join(root, 'src/not-in-analysis.ts'), code: 'export const value = 1;' }))
      .toBeNull();
    expect(await compatible.virtualModuleFor({ specifier: AOT_COMPILER_PATCH_RUNTIME_MODULE_ID })).toBeNull();
    expect(await compatible.prepareFrameworkLinks(await exactFrameworkLinkRequest())).toMatchObject({
      disposition: 'c0-fallback', reason: { kind: 'unsupported-input' },
    });
    expect(compatible.evidence()).toMatchObject({
      compilation: {
        mode: 'compatible',
        fallbackScope: 'application',
        preserved: expect.arrayContaining([
          expect.objectContaining({ resourceName: 'runtime-page', disposition: 'unsupported-hook' }),
          expect.objectContaining({ resourceName: 'compatible-app', disposition: 'application-fallback' }),
        ]),
      },
      artifacts: [],
      runtimeConfiguration: { mode: 'preserve', modules: [] },
    });
    expect(compatible.advisories).toEqual([expect.objectContaining({
      code: 'AOT_APPLICATION_JIT_FALLBACK',
      message: expect.stringContaining('No AOT source or configuration patches'),
      sourcePath,
    })]);
  }, 45_000);

  it('compiles the built-in-controller app without admitting its standalone authoring examples', async () => {
    const root = path.resolve(repositoryRoot, 'packages/semantic-runtime/fixtures/pressure/template-controller-built-ins');
    const appProvider = new SemanticAotArtifactProvider();
    const appSession = await appProvider.openBuild({
      root, mode: 'production', environmentName: 'client', sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
    });
    const artifact = await appSession.artifactFor({
      sourcePath: path.join(root, 'src/template-controller-built-ins-app.html'),
    });
    expect(artifact.payload?.definitionName).toBe('template-controller-built-ins-app');
    expect(appProvider.evidence()!.artifacts.map(entry => entry.definitionName)).toEqual(['template-controller-built-ins-app']);
    for (const name of ['template-controller-edge-cases-app', 'repeat-diagnostic-shadow-app']) {
      await expect(appSession.artifactFor({ sourcePath: path.join(root, `src/${name}.html`) }))
        .rejects.toMatchObject({ code: 'AOT_ARTIFACT_INVALID_HANDOFF' });
    }
  }, 45_000);

  it('does not hide invalid templates when the application registers their resource or declares a dependency', async () => {
    const root = await makeTemporaryDirectory('app-cohort-');
    temporaryDirectories.push(root);
    const sourceRoot = path.join(root, 'src');
    await mkdir(sourceRoot, { recursive: true });
    await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', allowJs: true, checkJs: false },
      include: ['src'],
    }));
    await writeFile(path.join(sourceRoot, 'unsupported.js'), [
      "import { CustomElement } from '@aurelia/runtime-html';",
      "export const Unsupported = CustomElement.define({ name: 'unsupported-example', template: '<!--au--><div>${message}</div>' }, class { message = 'example'; });",
    ].join('\n'));
    const open = () => new SemanticAotArtifactProvider().openBuild({
      root, mode: 'production', environmentName: 'client', sourcemap: false,
      runtimeConfiguration: 'require-replaceable',
    });
    for (const reachability of ['authoring-only', 'registered', 'dependency'] as const) {
      await writeFile(path.join(sourceRoot, 'main.js'), [
        "import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';",
        ...(reachability === 'authoring-only' ? [] : ["import { Unsupported } from './unsupported.js';"]),
        `const App = CustomElement.define({ name: 'cohort-app', template: '<p>App</p>'${reachability === 'dependency' ? ', dependencies: [Unsupported]' : ''} }, class {});`,
        `new Aurelia().register(StandardConfiguration${reachability === 'registered' ? ', Unsupported' : ''}).app({component: App, host: document.body}).start();`,
      ].join('\n'));
      if (reachability === 'authoring-only') {
        await expect(open()).resolves.toBeDefined();
      } else {
        await expect(open()).rejects.toMatchObject({
          code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
          message: expect.stringMatching(/marker|reserved/i),
        });
      }
    }
  }, 45_000);

  it('keeps framework linking on C0 when the semantic session did not replace its runtime configuration', async () => {
    const result = await session.prepareFrameworkLinks(await exactFrameworkLinkRequest());

    expect(result).toMatchObject({
      disposition: 'c0-fallback',
      reason: { kind: 'unsupported-input' },
    });
  });

  it('admits the exact RC2 ABI recipe only for a compiler-final, exactly registered app session', async () => {
    const exactProvider = new SemanticAotArtifactProvider();
    const exactSession = await exactProvider.openBuild({
      root: repeatViewRoot,
      mode: 'production',
      environmentName: 'client',
      sourcemap: false,
      runtimeConfiguration: 'require-replaceable',
      nominatedEntry: {
        sourceFilePath: path.resolve(repeatViewRoot, 'index.js'),
        callable: { kind: 'export', name: 'start' },
        arguments: [
          { kind: 'host-environment', path: "document.querySelector('#app')" },
          { kind: 'primitive', value: 1_000 },
        ],
      },
    });
    const result = await exactSession.prepareFrameworkLinks(await exactFrameworkLinkRequest());

    expect(result).toMatchObject({
      disposition: 'applied',
      recipeFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
      modules: [
        { packageName: '@aurelia/expression-parser', map: null },
        { packageName: '@aurelia/template-compiler', map: null },
      ],
    });
    const runtimeConfiguration = exactProvider.evidence()!.runtimeConfiguration;
    expect(runtimeConfiguration.occurrences.every((occurrence) => occurrence.disposition === 'replaced')).toBe(true);
    expect(runtimeConfiguration.modules).toHaveLength(1);
  }, 45_000);

  it('carries state-form spread plans while keeping its runtime parser table empty', async () => {
    const stateFormProvider = new SemanticAotArtifactProvider();
    const stateFormSession = await stateFormProvider.openBuild({
      root: stateFormRoot,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
    });
    const artifact = await stateFormSession.artifactFor({ sourcePath: stateFormTemplatePath });
    const payload = artifact.payload == null
      ? artifact
      : await stateFormSession.virtualModuleFor({ specifier: artifact.payload.payloadSpecifier });
    if (payload == null) throw new Error('State-form compiler payload is unavailable.');

    // Emitter tests execute the plan/ordinal metadata; the provider must preserve both protocols in its virtual payload.
    expect(payload.code).toContain(`Symbol.for(${JSON.stringify(AOT_RUNTIME_SPREAD_PLAN_PROTOCOL)})`);
    expect(payload.code).toContain(`Symbol.for(${JSON.stringify(AOT_RUNTIME_SPREAD_CAPTURE_PROTOCOL)})`);
    expect(payload.code).not.toContain('spreadPlan:');
    const configurationEvidence = stateFormProvider.evidence()!.runtimeConfiguration.modules;
    expect(configurationEvidence).toHaveLength(1);
    const configuration = await stateFormSession.virtualModuleFor({
      specifier: configurationEvidence[0]!.moduleSpecifier,
    });
    expect(configurationEvidence[0]).toMatchObject({ expressionCount: 0, spreadLookup: true });
    expect(configuration?.code).not.toContain('const $expressions');
    expect(configuration?.code).not.toContain('request.customerName');
    expect(configuration?.code).not.toContain('request.email');
    expect(await stateFormSession.prepareFrameworkLinks(await exactFrameworkLinkRequest()))
      .toMatchObject({ disposition: 'applied' });
  }, 45_000);

  it.each(['app-pattern-state-store-list', 'app-pattern-localized-state-backed-form'])(
    'compiles %s while refusing removal of its retained attribute parser', async (fixture) => {
      const root = path.resolve(repositoryRoot, 'packages/semantic-runtime/fixtures/pressure', fixture);
      const pluginProvider = new SemanticAotArtifactProvider();
      const pluginSession = await pluginProvider.openBuild({
        root, mode: 'production', environmentName: 'client', sourcemap: false,
        runtimeConfiguration: 'require-replaceable',
      });
      expect(pluginProvider.evidence()?.runtimeConfiguration.occurrences.every((entry) => entry.disposition === 'replaced'))
        .toBe(true);
      expect(await pluginSession.artifactFor({ sourcePath: path.join(root, 'src/app.html') }))
        .toMatchObject({ payload: { definitionName: 'app-root' } });
      expect(await pluginSession.prepareFrameworkLinks(await exactFrameworkLinkRequest())).toMatchObject({
        disposition: 'c0-fallback',
        reason: {
          kind: 'unsupported-input',
          summary: expect.stringContaining('framework-link-retained-compiler-registration'),
        },
      });
    }, 45_000,
  );

  it('preserves nonexact static spread handoffs but refuses generated compiler profiles', () => {
    const inputs = { root: fixtureRoot, host: { readFile: () => 'first\n  attribute' } };
    const handoff = {
      resourceName: 'state-backed-form',
      spreadClosure: {
        state: 'open',
        reasons: [{
          reasonKind: 'spread-compilation-open',
          summary: 'Open binding command.',
          stableKeys: ['open-command'],
          source: { path: templatePath, start: 8, end: 17 },
        }],
      },
    } as unknown as TemplateCompilerCompiledHandoffValue;

    expect(runtimeSpreadClosureRefusal('preserve', [handoff], inputs)).toBeNull();
    for (const mode of ['replace-explicit', 'require-replaceable'] as const) {
      expect(runtimeSpreadClosureRefusal(mode, [handoff], inputs)).toEqual({
        reasonKind: 'runtime-spread-closure-nonexact',
        summary: `Generated AotTemplateCompiler requires exact runtime spread closure; state-backed-form: open (${templatePath}:2:2: Open binding command. [spread-compilation-open]).`,
      });
    }
  });

  it('consumes invocation-scoped convention admission without a checked-in Vite configuration', async () => {
    const root = await makeTemporaryDirectory('provider-conventions-');
    temporaryDirectories.push(root);
    const sourceRoot = path.resolve(root, 'src');
    await mkdir(sourceRoot, { recursive: true });
    await Promise.all([
      writeFile(path.resolve(root, 'package.json'), JSON.stringify({
        name: 'aot-provider-conventions',
        private: true,
        type: 'module',
        dependencies: { aurelia: '2.0.0-rc.2' },
      }), 'utf8'),
      writeFile(path.resolve(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          lib: ['ES2022', 'DOM'],
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        include: ['src'],
      }), 'utf8'),
      writeFile(path.resolve(sourceRoot, 'main.ts'), [
        "import Aurelia from 'aurelia';",
        "import { MyApp } from './my-app';",
        'Aurelia.app(MyApp).start();',
      ].join('\n'), 'utf8'),
      writeFile(path.resolve(sourceRoot, 'my-app.ts'), "export class MyApp { message = 'provider'; }\n", 'utf8'),
      writeFile(path.resolve(sourceRoot, 'my-app.html'), '<main>${message}</main>\n', 'utf8'),
    ]);

    const withoutAdmission = await new SemanticAotArtifactProvider().openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
    });
    await expect(withoutAdmission.artifactFor({ sourcePath: path.resolve(sourceRoot, 'my-app.html') }))
      .rejects.toMatchObject({ code: 'AOT_ARTIFACT_INVALID_HANDOFF' });

    const withAdmission = await new SemanticAotArtifactProvider().openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
      conventionTransformAdmission: {
        providerModuleSpecifier: '@aurelia-ls/aot-vite',
        patternResolutionBase: root,
        include: ['src/**/*.{ts,js,html}'],
        exclude: [],
      },
    });
    const artifact = await withAdmission.artifactFor({
      sourcePath: path.resolve(sourceRoot, 'my-app.html'),
    });
    expect(artifact.code).toContain('name: "my-app"');
    expect(artifact.code).toContain('needsCompile: false');
  }, 30_000);

  it('separates satisfiable spread lookup pressure from general compiler replacement blockers', () => {
    const spreadRequirements = runtimeRequirements([
      runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.RuntimeSpreadCompilationRequired),
    ]);
    expect(runtimeCompilerReplacementRefusal('require-replaceable', spreadRequirements)).toBeNull();

    const compilerRequirements = runtimeRequirements([
      runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable),
      runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.CompilerCohortIncomplete),
      runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.RegistrationPressureOpen),
      runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired),
      runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.ProgrammaticUseOpen),
    ]);
    expect(runtimeCompilerReplacementRefusal('preserve', compilerRequirements)).toBeNull();
    for (const mode of ['replace-explicit', 'require-replaceable'] as const) {
      const refusal = runtimeCompilerReplacementRefusal(mode, compilerRequirements);
      expect(refusal).toMatchObject({ reasonKind: 'runtime-template-compiler-closure-open' });
      for (const kind of [
        RuntimeRegistrationRequirementReasonKind.CompilerHandoffUnavailable,
        RuntimeRegistrationRequirementReasonKind.CompilerCohortIncomplete,
        RuntimeRegistrationRequirementReasonKind.RegistrationPressureOpen,
        RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired,
        RuntimeRegistrationRequirementReasonKind.ProgrammaticUseOpen,
      ]) {
        expect(refusal?.summary).toContain(kind);
      }
    }
  });

  it('admits framework linking only after every runtime-selection and replacement gate closes', () => {
    const requirements = exactRuntimeRequirements();
    const runtimeConfiguration = {
      mode: 'require-replaceable',
      occurrences: [{ disposition: 'replaced' }],
      modules: [{}],
    } as unknown as Parameters<typeof frameworkLinkSessionAdmission>[0]['runtimeConfiguration'];
    const admitted = {
      requirements,
      runtimeConfiguration,
      compilerReplacementRefusal: null,
      spreadClosureRefusal: null,
      retainedCompilerRegistrations: [],
    };

    expect(frameworkLinkSessionAdmission(admitted)).toEqual({ state: 'admitted' });
    expect(frameworkLinkSessionAdmission({
      ...admitted,
      retainedCompilerRegistrations: [
        runtimeRequirementReason(RuntimeRegistrationRequirementReasonKind.RetainedAttributePatternRegistration),
      ],
    })).toMatchObject({
      state: 'c0-fallback',
      reasonKind: 'framework-link-retained-compiler-registration',
    });
    expect(frameworkLinkSessionAdmission({
      ...admitted,
      requirements: runtimeRequirements([]),
    })).toMatchObject({
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-registration-selection-nonexact',
    });
    expect(frameworkLinkSessionAdmission({
      ...admitted,
      compilerReplacementRefusal: { reasonKind: 'open', summary: 'Compiler closure is open.' },
    })).toMatchObject({
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-compiler-closure-open',
    });
    expect(frameworkLinkSessionAdmission({
      ...admitted,
      spreadClosureRefusal: { reasonKind: 'open', summary: 'Spread closure is open.' },
    })).toMatchObject({
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-spread-closure-open',
    });
    expect(frameworkLinkSessionAdmission({
      ...admitted,
      runtimeConfiguration: {
        ...runtimeConfiguration,
        occurrences: [{ disposition: 'preserved' }],
      } as unknown as typeof runtimeConfiguration,
    })).toMatchObject({
      state: 'c0-fallback',
      reasonKind: 'framework-link-runtime-configuration-not-fully-replaced',
    });
  });

  it('coalesces equal residual expression entries and rejects conflicting ASTs', () => {
    const expression = {
      expressionType: 'IsProperty',
      source: 'spreadValues',
      value: { $kind: 'AccessScope', name: 'spreadValues', ancestor: 0 },
    } as const satisfies TemplateCompilerCompiledHandoffSpreadExpressionEntry;
    const equal = { ...expression, value: { ...expression.value } };
    const conflict = {
      ...expression,
      value: { $kind: 'AccessScope' as const, name: 'otherValues', ancestor: 0 },
    };
    const direct = {
      ...spreadExpressionHandoff(expression),
      definitions: [],
      spreadClosure: { state: 'exact', reasons: [], directExpressions: [equal] },
    } as const;

    expect(collectAotRuntimeLookups(fixtureRoot, [
      spreadExpressionHandoff(expression),
      direct,
    ])).toEqual({ expressions: [expression], spreadLookup: true });
    expect(collectAotRuntimeLookups(fixtureRoot, [direct])).toEqual({ expressions: [expression], spreadLookup: false });
    expect(() => collectAotRuntimeLookups(fixtureRoot, [
      spreadExpressionHandoff(expression),
      spreadExpressionHandoff(conflict),
    ])).toThrow(expect.objectContaining({
      code: 'AOT_ARTIFACT_INVALID_HANDOFF',
      message: expect.stringContaining('runtime parser demands disagree'),
    }));
  });

  it('collects i18n interpolation and known-negative demands inside residual spread instructions', () => {
    const literal: TemplateCompilerCompiledHandoffInstructionValue = {
      type: TemplateCompilerFrameworkInstructionType.TranslationBinding,
      from: { value: 'greeting', interpolation: undefined }, to: 't', mode: 2,
    };
    const expression = { $kind: 'AccessScope', name: 'key', ancestor: 0 } as const;
    const interpolation = {
      $kind: 'Interpolation', isMulti: false, firstExpression: expression,
      parts: ['', ''], expressions: [expression],
    } as const;
    const dynamic: TemplateCompilerCompiledHandoffInstructionValue = {
      type: TemplateCompilerFrameworkInstructionType.TranslationBinding,
      from: { value: '${key}', interpolation }, to: 't', mode: 2,
    };
    const residual = { expressionType: 'IsProperty', source: 'key', value: expression } as const;
    const input = spreadExpressionHandoff(residual, [literal, {
      type: TemplateCompilerFrameworkInstructionType.SpreadElementProp,
      instruction: dynamic,
    }]);
    expect(collectAotRuntimeLookups(fixtureRoot, [input, input]).expressions).toEqual([
      { expressionType: 'Interpolation', source: '${key}', value: interpolation },
      { expressionType: 'Interpolation', source: 'greeting', value: undefined },
      residual,
    ]);
    expect(() => collectAotRuntimeLookups(fixtureRoot, [input, spreadExpressionHandoff(residual, [{
      ...literal, from: { value: 'greeting', interpolation },
    }])])).toThrow(/runtime parser demands disagree/);
  });

  it('lets a convention definition module own the compiled resource without a carrier patch', async () => {
    const code = await readFile(componentPath, 'utf8');
    const transformed = await session.transformSource({ sourcePath: componentPath, code });
    expect(transformed).toBeNull();

    const artifact = await session.artifactFor({ sourcePath: templatePath });
    if (artifact.resource == null) throw new Error('Expected a complete convention resource identity.');
    const oldPayloadSpecifier = `virtual:aurelia-aot/payload/${artifact.resource.compilerVariantKey.slice('sha256:'.length)}`;
    expect(await session.virtualModuleFor({ specifier: oldPayloadSpecifier })).toBeNull();
    expect(artifact.code).not.toContain('applyCompiledCustomElement');
  }, 15_000);

  it('bridges paired decorator template imports to their source-owned compiler payloads', async () => {
    const root = path.resolve(repositoryRoot, 'fixtures/hello-world');
    const decoratorProvider = new SemanticAotArtifactProvider();
    const decoratorSession = await decoratorProvider.openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
    });
    const sourcePath = path.resolve(root, 'src/my-app.ts');
    const pairedTemplatePath = path.resolve(root, 'src/my-app.html');
    const bridge = await decoratorSession.artifactFor({ sourcePath: pairedTemplatePath });
    if (bridge.payload == null) throw new Error('Expected an artifact-first compiler payload reference.');
    expect(bridge.resource).toBeNull();
    expect(decoratorProvider.evidence()).toMatchObject({
      analysisCount: 1,
      artifacts: [expect.objectContaining({
        sourcePath: pairedTemplatePath,
        definitionName: 'my-app',
        needsCompile: false,
        digest: bridge.payload.payloadDigest,
      })],
    });

    const transformed = await decoratorSession.transformSource({
      sourcePath,
      code: await readFile(sourcePath, 'utf8'),
    });
    const resource = transformed?.resources[0];
    if (resource == null) throw new Error('Expected the decorated my-app resource transform.');

    expect(bridge.code).toBe(
      `export { template, template as default } from ${JSON.stringify(resource.payloadSpecifier)};\n`,
    );
    expect(bridge.map.sources).toEqual([pairedTemplatePath]);
    expect(bridge.code).not.toContain('dependencies');
    expect(bridge.code).not.toContain('@aurelia/runtime-html');
    expect(bridge.payload).toMatchObject({
      carrierSourcePath: sourcePath,
      resourceKey: resource.resourceKey,
      compilerVariantKey: resource.compilerVariantKey,
      definitionName: 'my-app',
      payloadSpecifier: resource.payloadSpecifier,
      payloadDigest: resource.payloadDigest,
    });
    const payload = await decoratorSession.virtualModuleFor({ specifier: resource.payloadSpecifier });
    expect(payload?.code).toContain('export const template = $definition0.template;');
    expect(payload?.code).toContain('export default $definition0;');
    expect(payload?.code).not.toContain('DisplayHint');
    expect(decoratorProvider.evidence()?.artifacts).toHaveLength(1);
  }, 20_000);

  it('activates an explicitly nominated exported app factory without rewriting its source shape', async () => {
    const root = await makeTemporaryDirectory('nominated-entry-');
    temporaryDirectories.push(root);
    const sourceRoot = path.resolve(root, 'src');
    const sourcePath = path.resolve(sourceRoot, 'index.js');
    await mkdir(sourceRoot, { recursive: true });
    await Promise.all([
      writeFile(path.resolve(root, 'package.json'), JSON.stringify({
        name: 'aot-nominated-entry-fixture',
        private: true,
        type: 'module',
        dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' },
      }), 'utf8'),
      writeFile(path.resolve(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          allowJs: true,
          checkJs: false,
        },
        include: ['src'],
      }), 'utf8'),
      writeFile(sourcePath, [
        "import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';",
        'let requestedCount = 0;',
        'const App = CustomElement.define({',
        "  name: 'benchmark-app',",
        "  template: '<div repeat.for=\"item of items\">${item}</div>',",
        '}, class { items = Array.from({ length: requestedCount }, (_, index) => index); });',
        'export const start = (host, count = 0) => {',
        '  requestedCount = count;',
        '  return new Aurelia().register(StandardConfiguration).app({ component: App, host });',
        '};',
      ].join('\n'), 'utf8'),
    ]);
    const nominatedProvider = new SemanticAotArtifactProvider();
    const request = {
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
      nominatedEntry: {
        sourceFilePath: 'src/index.js',
        callable: { kind: 'export', name: 'start' },
        arguments: [
          { kind: 'host-environment', path: 'benchmark.host' },
          { kind: 'primitive', value: 10 },
        ],
      },
    } as const;
    const nominatedSession = await nominatedProvider.openBuild(request);
    const code = await readFile(sourcePath, 'utf8');
    const transformed = await nominatedSession.transformSource({ sourcePath, code });

    expect(transformed?.resources).toHaveLength(1);
    expect(transformed?.resources[0]).toMatchObject({
      definitionName: 'benchmark-app',
      carrierKind: 'define-call',
    });
    expect(transformed?.configurations).toHaveLength(1);
    expect(transformed?.code).toContain('const App = __auAotApply(CustomElement.define({');
    expect(transformed?.code).toContain('import { AotConfiguration as __auAotConfiguration0 }');
    expect(transformed?.code).toContain('.register(__auAotConfiguration0).app(');

    const configurationSpecifier = transformed!.configurations[0]!.moduleSpecifier;
    const configuration = await nominatedSession.virtualModuleFor({ specifier: configurationSpecifier });
    expect(configuration).toMatchObject({
      specifier: configurationSpecifier,
      digest: transformed!.configurations[0]!.expectedDigest,
      map: null,
    });
    expect(configuration?.code).not.toContain('StandardConfiguration');
    expect(configuration?.code).not.toContain('DefaultBindingLanguage');
    expect(configuration?.code).not.toContain('DefaultBindingSyntax');
    expect(configuration?.code).not.toContain('BrowserPlatform');
    expect(configuration?.code).not.toContain('AotBrowserAurelia');
    expect(configuration?.code).toContain('"enableCoercion": false');
    expect(nominatedProvider.evidence()?.runtimeConfiguration).toMatchObject({
      mode: 'require-replaceable',
      occurrences: [{
        carrierKind: 'explicit-registration-value',
        coverageState: 'closed',
        openSummary: null,
        nestedDiCoverageState: 'partial',
        nestedDiOpenSummary: expect.any(String),
        disposition: 'replaced',
        moduleSpecifier: configurationSpecifier,
      }],
      modules: [{
        moduleSpecifier: configurationSpecifier,
        enableCoercion: false,
        coerceNullish: false,
      }],
    });
    await writeFile(path.join(sourceRoot, 'other.js'), [
      "import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';",
      "const Other = CustomElement.define({ name: 'other-app', template: '<p>Other</p>' }, class {});",
      'new Aurelia().register(StandardConfiguration).app({ component: Other, host: document.body }).start();',
    ].join('\n'));
    await expect(nominatedProvider.openBuild(request)).rejects.toMatchObject({
      code: 'SEMANTIC_RUNTIME_APP_ENTRYPOINT_SELECTION_REQUIRED',
      entrypointEvidenceKind: 'evaluated-closed',
      entrypointClusterCount: 2,
    });
  }, 30_000);

  it('emits a customized configuration for a configuration-only source module', async () => {
    const root = await makeTemporaryDirectory('configuration-only-');
    temporaryDirectories.push(root);
    const sourceRoot = path.resolve(root, 'src');
    const sourcePath = path.resolve(sourceRoot, 'configuration.ts');
    await mkdir(sourceRoot, { recursive: true });
    const code = [
      "import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
      'const configured = new Aurelia().register(StandardConfiguration.customize((options) => {',
      '  options.coercingOptions.enableCoercion = true;',
      '  options.coercingOptions.coerceNullish = true;',
      '}));',
      'declare const dynamicFlag: boolean;',
      'const open = new Aurelia().register(StandardConfiguration.customize((options) => {',
      '  if (dynamicFlag) options.coercingOptions.enableCoercion = true;',
      '}));',
      'void [configured, open];',
    ].join('\n');
    await Promise.all([
      writeFile(path.resolve(root, 'package.json'), JSON.stringify({
        name: 'aot-configuration-only-fixture',
        private: true,
        type: 'module',
      }), 'utf8'),
      writeFile(path.resolve(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
        },
        include: ['src'],
      }), 'utf8'),
      writeFile(sourcePath, code, 'utf8'),
    ]);

    const configurationProvider = new SemanticAotArtifactProvider();
    const configurationSession = await configurationProvider.openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
      runtimeConfiguration: 'replace-explicit',
    });
    const transformed = await configurationSession.transformSource({ sourcePath, code });

    expect(transformed).not.toBeNull();
    expect(transformed?.resources).toEqual([]);
    expect(transformed?.runtimeModuleSpecifier).toBeNull();
    expect(transformed?.configurations).toHaveLength(1);
    expect(transformed?.code).toContain('import { AotConfiguration as __auAotConfiguration0 }');
    expect(transformed?.code).toContain('.register(__auAotConfiguration0);');
    expect(transformed?.code).toContain('.register(StandardConfiguration.customize(');

    const configurationEvidence = configurationProvider.evidence()!.runtimeConfiguration;
    const occurrence = configurationEvidence.occurrences.find((candidate) =>
      candidate.disposition === 'replaced'
    )!;
    const openOccurrence = configurationEvidence.occurrences.find((candidate) =>
      candidate.reasonKind === 'open-coercion'
    )!;
    const moduleEvidence = configurationProvider.evidence()!.runtimeConfiguration.modules[0]!;
    expect(occurrence).toMatchObject({
      carrierKind: 'explicit-registration-value',
      sourcePath,
      disposition: 'replaced',
      moduleSpecifier: moduleEvidence.moduleSpecifier,
    });
    expect(openOccurrence).toMatchObject({
      carrierKind: 'explicit-registration-value',
      coverageState: 'closed',
      openSummary: expect.stringContaining('coercion customization retains open'),
      nestedDiCoverageState: 'partial',
      sourcePath,
      disposition: 'non-replaceable',
      moduleSpecifier: null,
      reasonKind: 'open-coercion',
    });
    expect(moduleEvidence).toMatchObject({
      enableCoercion: true,
      coerceNullish: true,
      digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
    });
    const module = await configurationSession.virtualModuleFor({ specifier: moduleEvidence.moduleSpecifier });
    expect(module).toMatchObject({
      specifier: moduleEvidence.moduleSpecifier,
      digest: moduleEvidence.digest,
      map: null,
    });
    expect(module?.code).toContain('"enableCoercion": true');
    expect(module?.code).toContain('"coerceNullish": true');

    await expect(new SemanticAotArtifactProvider().openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
    })).rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE',
      message: expect.stringContaining('coercion is not statically closed'),
    });
  }, 20_000);

  it('preserves a browser-facade default by default and replaces its exact reference under the strict profile', async () => {
    const root = await makeTemporaryDirectory('browser-facade-');
    temporaryDirectories.push(root);
    const sourceRoot = path.resolve(root, 'src');
    const sourcePath = path.resolve(sourceRoot, 'main.ts');
    await mkdir(sourceRoot, { recursive: true });
    const code = [
      "import Aurelia from 'aurelia';",
      'const app = new Aurelia();',
      'void app;',
    ].join('\n');
    await Promise.all([
      writeFile(path.resolve(root, 'package.json'), JSON.stringify({
        name: 'aot-browser-facade-fixture',
        private: true,
        type: 'module',
      }), 'utf8'),
      writeFile(path.resolve(root, 'tsconfig.json'), JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
        },
        include: ['src'],
      }), 'utf8'),
      writeFile(sourcePath, code, 'utf8'),
    ]);

    const preservingProvider = new SemanticAotArtifactProvider();
    const preservingSession = await preservingProvider.openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
    });
    expect(await preservingSession.transformSource({ sourcePath, code })).toBeNull();
    expect(preservingProvider.evidence()?.runtimeConfiguration).toMatchObject({
      mode: 'preserve',
      occurrences: [{
        carrierKind: 'browser-facade-default',
        disposition: 'preserved',
        reasonKind: null,
      }],
      modules: [],
    });

    const replacingProvider = new SemanticAotArtifactProvider();
    const replacingSession = await replacingProvider.openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
      runtimeConfiguration: 'require-replaceable',
    });
    const transformed = await replacingSession.transformSource({ sourcePath, code });
    expect(transformed?.browserFacades).toEqual([expect.objectContaining({
      referenceStart: code.indexOf('Aurelia', code.indexOf('new Aurelia')),
      referenceEnd: code.indexOf('Aurelia', code.indexOf('new Aurelia')) + 'Aurelia'.length,
      exportName: 'AotBrowserAurelia',
    })]);
    expect(transformed?.code).toContain('new __auAotBrowserFacade0()');
    expect(replacingProvider.evidence()?.runtimeConfiguration).toMatchObject({
      mode: 'require-replaceable',
      occurrences: [{
        carrierKind: 'browser-facade-default',
        disposition: 'replaced',
        reasonKind: null,
        sourcePath,
        start: code.indexOf('new Aurelia()'),
        end: code.indexOf('new Aurelia()') + 'new Aurelia()'.length,
      }],
      modules: [expect.objectContaining({
        moduleSpecifier: transformed?.browserFacades[0]?.moduleSpecifier,
      })],
    });
    const moduleSpecifier = transformed?.browserFacades[0]?.moduleSpecifier;
    expect(moduleSpecifier).toBeDefined();
    const module = await replacingSession.virtualModuleFor({ specifier: moduleSpecifier! });
    expect(module?.code).toContain('export class AotBrowserAurelia extends RuntimeHtmlAurelia');
    expect(module?.code).not.toContain('StandardConfiguration');
  }, 20_000);

  it('collapses byte-identical compiler-world variants and refuses divergent global patches', () => {
    const first = variantPlan('resource', 'variant-b', 'same-digest');
    const second = variantPlan('resource', 'variant-a', 'same-digest');
    const collapsed = collapseEquivalentAotResourcePlans(componentPath, [first, second]);

    expect(collapsed).toEqual([second]);
    expect(() => collapseEquivalentAotResourcePlans(componentPath, [
      first,
      { ...second, payloadDigest: 'different-digest' },
    ])).toThrow(expect.objectContaining({
      code: 'AOT_SOURCE_INVALID_PLAN',
      resourceKey: 'resource',
    }));
  });

  it('collapses one real resource compiled under two equivalent app-root worlds', async () => {
    const root = path.resolve(
      repositoryRoot,
      'packages/semantic-runtime/fixtures/pressure/binding-uncertainty-explanation',
    );
    const multiRootProvider = new SemanticAotArtifactProvider();
    const multiRootSession = await multiRootProvider.openBuild({
      root,
      mode: 'production',
      environmentName: 'client',
      sourcemap: true,
    });
    const sourcePath = path.resolve(root, 'src/shared-app.ts');
    const transformed = await multiRootSession.transformSource({
      sourcePath,
      code: await readFile(sourcePath, 'utf8'),
    });

    expect(transformed?.resources).toHaveLength(1);
    expect(transformed?.resources[0]?.definitionName).toBe('binding-explanation-shared-app');
  }, 20_000);

  it('refuses conventional in-file dependencies before conventions can relocate the target class', () => {
    const handoff = {
      schemaVersion: 'semantic-runtime/template-compiler-compiled-handoff/v1',
      resourceName: 'moving-app',
      rootDefinitionId: 'definition:0',
      address: {
        sourceAttachment: {
          carrierKind: 'convention',
          owningModuleKey: 'src/app.ts',
        },
      },
      source: { source: { path: 'src/app.html' } },
      definitions: [{
        definitionId: 'definition:0',
        header: {
          dependencies: [{ moduleKey: 'src/app.ts', localName: 'LocalCard' }],
        },
      }],
    } as unknown as Parameters<typeof validateAotCarrierPatchHandoff>[0];

    expect(() => validateAotCarrierPatchHandoff(handoff, componentPath)).toThrow(
      expect.objectContaining({
        code: 'AOT_ARTIFACT_UNSUPPORTED_HEADER',
        message: expect.stringContaining("in-file dependency 'LocalCard'"),
      }),
    );
  });
});

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/');
}

async function makeTemporaryDirectory(prefix: string): Promise<string> {
  const temporaryRoot = path.resolve(repositoryRoot, 'packages/aot/out/aot-provider-tests');
  await mkdir(temporaryRoot, { recursive: true });
  return mkdtemp(path.resolve(temporaryRoot, prefix));
}

function variantPlan(
  resourceKey: string,
  compilerVariantKey: string,
  payloadDigest: string,
): AotSourceTransformResourcePlan {
  return {
    resourceKey,
    compilerVariantKey,
    definitionName: 'resource',
    carrierKind: ResourceCarrierKind.DefineCall,
    carrier: { start: 0, end: 1, oldText: 'x' },
    targetLocalName: null,
    targetDeclaration: null,
    payloadSpecifier: `virtual:aurelia-aot/payload/${compilerVariantKey}`,
    payloadDigest,
  };
}

function spreadExpressionHandoff(
  expression: TemplateCompilerCompiledHandoffSpreadExpressionEntry,
  instructions: readonly TemplateCompilerCompiledHandoffInstructionValue[] = [],
): TemplateCompilerCompiledHandoffValue {
  return {
    spreadClosure: { state: 'exact', reasons: [], directExpressions: [] },
    definitions: [{
      rows: [[{
        value: {
          type: TemplateCompilerFrameworkInstructionType.HydrateElement,
          spreadPlan: {
            cases: [{
              residualExpressions: [expression],
              instructions,
            }],
          },
        },
      }]],
      surrogates: [],
    }],
  } as unknown as TemplateCompilerCompiledHandoffValue;
}

function runtimeRequirementReason(
  reasonKind: RuntimeRegistrationRequirementReasonKind,
): RuntimeRegistrationRequirementReason {
  return { reasonKind, summary: reasonKind, stableKeys: [`key:${reasonKind}`] };
}

function runtimeRequirements(
  reasons: readonly RuntimeRegistrationRequirementReason[],
): SemanticAppRuntimeRegistrationRequirements {
  return {
    schemaVersion: SEMANTIC_APP_RUNTIME_REGISTRATION_REQUIREMENTS_VERSION,
    nodeObserverLocator: { state: 'open', targets: [], reasons: [] },
    resources: runtimeRequirementSelection(
      RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultResources,
      'DefaultResources',
      reasons,
    ),
    renderers: runtimeRequirementSelection(
      RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultRenderers,
      'DefaultRenderers',
      reasons,
    ),
    eventModifier: runtimeRequirementSelection(
      RuntimeRegistrationRequirementGroupKind.EventModifierRegistration,
      'EventModifierRegistration',
      reasons,
    ),
  };
}

function exactRuntimeRequirements(): SemanticAppRuntimeRegistrationRequirements {
  const exactSelection = (
    groupKind: RuntimeRegistrationRequirementGroupKind,
    exportName: string,
  ): RuntimeRegistrationRequirementSelection => ({
    selectionKind: RuntimeRegistrationRequirementSelectionKind.ExactLeaves,
    groupKind,
    conservativeGroup: { moduleSpecifier: '@aurelia/runtime-html', exportName },
    leaves: [],
    reasons: [],
  });
  return {
    schemaVersion: SEMANTIC_APP_RUNTIME_REGISTRATION_REQUIREMENTS_VERSION,
    nodeObserverLocator: { state: 'open', targets: [], reasons: [] },
    resources: exactSelection(
      RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultResources,
      'DefaultResources',
    ),
    renderers: exactSelection(
      RuntimeRegistrationRequirementGroupKind.RuntimeHtmlDefaultRenderers,
      'DefaultRenderers',
    ),
    eventModifier: exactSelection(
      RuntimeRegistrationRequirementGroupKind.EventModifierRegistration,
      'EventModifierRegistration',
    ),
  };
}

function runtimeRequirementSelection(
  groupKind: RuntimeRegistrationRequirementGroupKind,
  exportName: string,
  reasons: readonly RuntimeRegistrationRequirementReason[],
): RuntimeRegistrationRequirementSelection {
  return {
    selectionKind: RuntimeRegistrationRequirementSelectionKind.ConservativeGroup,
    groupKind,
    conservativeGroup: { moduleSpecifier: '@aurelia/runtime-html', exportName },
    leaves: [],
    reasons,
  };
}

async function exactFrameworkLinkRequest(): Promise<AotPrepareFrameworkLinksRequest> {
  const modules = await Promise.all(AOT_RC2_FRAMEWORK_LINK_EXPECTATIONS.map(async (expectation) => {
    const packageDirectory = expectation.packageName === 'aurelia'
      ? 'aurelia'
      : expectation.packageName.slice('@aurelia/'.length);
    const code = await readFile(
      path.resolve(repositoryRoot, 'aurelia/packages', packageDirectory, expectation.packageRelativePath),
      'utf8',
    );
    const observedSha256 = createHash('sha256').update(code, 'utf8').digest('hex');
    if (observedSha256 !== expectation.expectedSha256) {
      throw new Error(
        `Framework-link test input ${expectation.packageName} drifted from ${expectation.expectedSha256} to ${observedSha256}.`,
      );
    }
    return {
      role: expectation.role,
      packageName: expectation.packageName,
      packageRelativePath: expectation.packageRelativePath,
      resolvedId: path.resolve(
        repositoryRoot,
        '.temp/aot-framework-link-test/node_modules',
        expectation.packageName,
        expectation.packageRelativePath,
      ),
      expectedSha256: expectation.expectedSha256,
      observedSha256,
      code,
    };
  }));
  return {
    protocol: AOT_FRAMEWORK_LINK_PROTOCOL,
    graphFingerprint: AOT_RC2_FRAMEWORK_LINK_GRAPH_FINGERPRINT,
    mapPosture: 'performance-no-map',
    policy: 'allow-c0-fallback',
    modules,
  };
}
