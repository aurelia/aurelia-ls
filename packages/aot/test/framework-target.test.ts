import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { createSemanticRuntime } from '@aurelia-ls/semantic-runtime';
import { materializeSemanticAppTemplateCompilerHandoffs } from '@aurelia-ls/semantic-runtime/browser-template';
import { SemanticAotArtifactProvider } from '../src/index.js';

const source = [
  "import { Aurelia, CustomElement, StandardConfiguration } from '@aurelia/runtime-html';",
  'const App = CustomElement.define({ name:"test-app", template:"<textarea>${message}</textarea>" }, class { message = "ok"; });',
  'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
].join('\n');
const temporary: string[] = [];

afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(path.resolve(import.meta.dirname, '../.tmp-aot-target-'));
  temporary.push(root);
  const sourcePath = path.join(root, 'src/index.ts');
  await mkdir(path.dirname(sourcePath));
  await writeFile(sourcePath, source);
  await writeFile(path.join(root, 'package.json'), JSON.stringify({
    type: 'module', dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' },
  }));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' }, include: ['src'],
  }));
  const configure = (frameworkProfile: string) => writeFile(path.join(root, 'aurelia.project.json'),
    JSON.stringify({ version: 2, frameworkProfile }));
  const install = async (parent: string, name: string, version: string, dependencies = {}) => {
    const directory = path.join(parent, 'node_modules', name);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({
      name, version, main: 'index.js', types: 'index.d.ts', dependencies,
    }));
    await writeFile(path.join(directory, 'index.d.ts'), 'export declare const Aurelia: any, StandardConfiguration: any, CustomElement: any;');
    await writeFile(path.join(directory, 'index.js'), 'throw new Error("never execute a package to select the ABI");');
    return directory;
  };
  const runtime = (version: string, parent = root) => install(parent, '@aurelia/runtime-html', version, { '@aurelia/template-compiler': '2.0.0-rc.2' });
  const compiler = (parent: string, version: string) => install(parent, '@aurelia/template-compiler', version);
  const request = { root, mode: 'production', environmentName: 'client', sourcemap: true };
  return { request, sourcePath, configure, runtime, compiler };
}

test('only an explicit build target can select preview lowering, even with an active editor profile', async () => {
  const { request, sourcePath, configure, runtime, compiler } = await fixture();
  await compiler(await runtime('2.0.0-rc.2'), '2.0.0-rc.2');
  // An unrelated declaration import must not replace the runtime's own compiler edge.
  await compiler(request.root, '2.0.0-rc.1');
  await writeFile(path.join(request.root, 'src/types.ts'), "import type * as Compiler from '@aurelia/template-compiler';");
  const dormant = path.join(request.root, 'src/dormant');
  await runtime('2.0.0-rc.1', dormant);
  await writeFile(path.join(dormant, 'other.ts'), "export { CustomElement } from '@aurelia/runtime-html';");
  const provider = new SemanticAotArtifactProvider();
  const payload = async (compilerTarget?: 'rc2' | 'post-rc2-preview') => {
    const session = await provider.openBuild({ ...request, compilerTarget });
    try {
      const patch = await session.transformSource({ sourcePath, code: source });
      const specifier = patch!.resources[0]!.payloadSpecifier;
      return (await session.virtualModuleFor({ specifier }))!.code;
    } finally { session.close(); }
  };
  await configure('master-af62886741');
  const control = await payload();
  expect(control).toContain('"type": 30');
  expect(control).not.toContain('isTextContent');
  await configure('freeze-5ca34bb1f0');
  expect(await payload('rc2')).toBe(control);
  await configure('installed');
  expect(await payload('rc2')).toBe(control);
  expect(await payload('post-rc2-preview')).toContain('"isTextContent": true');
}, 45_000);

test('a direct provider refuses a known incompatible compiler tuple, including a nested replacement', async () => {
  const { request, configure, runtime, compiler } = await fixture();
  const provider = new SemanticAotArtifactProvider();
  const install = await runtime('2.0.0-rc.1');
  await compiler(request.root, '2.0.0-rc.2');
  await expect(provider.openBuild(request)).rejects.toMatchObject({
    code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringContaining('@aurelia/runtime-html@2.0.0-rc.1'),
  });
  await runtime('2.0.0-rc.2');
  await compiler(install, '2.0.0-rc.0');
  await configure('master-af62886741');
  await expect(provider.openBuild({ ...request, compilerTarget: 'post-rc2-preview', compilationMode: 'compatible' }))
    .rejects.toMatchObject({
      code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringContaining('@aurelia/template-compiler@2.0.0-rc.0'),
    });
  expect(provider.evidence()).toBeNull();
  await compiler(install, 'local-build');
  await expect(provider.openBuild(request)).rejects.toMatchObject({
    code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringContaining('Cannot establish the installed compiler package'),
  });
  const nested = await compiler(install, '2.0.0-rc.2');
  await writeFile(path.join(nested, 'package.json'), JSON.stringify({
    name: 'local-impostor', version: '2.0.0-rc.2', main: 'index.js', types: 'index.d.ts',
  }));
  await expect(provider.openBuild(request)).rejects.toMatchObject({
    code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringContaining("Conflicting package owners for '@aurelia/template-compiler'"),
  });
  await compiler(install, '2.0.0-rc.2');
  const restored = await provider.openBuild(request);
  expect(restored.evidence().compilation.fallbackScope).toBe('none');
  restored.close();
}, 45_000);

test.each([
  ['installed', '2.0.0-rc.1', '2.0.0-rc.1'],
  ['master-af62886741', '2.0.0-rc.2', 'editing profile'],
  ['freeze-5ca34bb1f0', '2.0.0-rc.2', 'editing profile'],
])('the raw browser handoff cannot label %s editing results as an RC.2 ABI', async (profile, version, reason) => {
  const { request, configure, runtime, compiler } = await fixture();
  await configure(profile);
  await compiler(await runtime(version), version);
  const session = await createSemanticRuntime({ workspaceRoot: request.root, projectDiscovery: 'single-root' });
  try {
    const app = await session.openApp({ telemetry: { inquiryProfile: 'aot' } });
    expect(() => session.frameworkSupport.selectBuildCompilerTarget('rc2')).toThrow();
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    expect(batch.resources).toMatchObject([{
      state: 'ineligible', value: null, runtimeFallback: null,
      reasons: [{ stage: 'input', reasonKind: 'compiler-target-unsupported', summary: expect.stringContaining(reason) }],
    }]);
    expect(batch.runtimeRegistrationRequirements.resources.selectionKind).toBe('conservative-group');
    const empty = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: ['unmatched.html'] });
    expect(empty.resources).toHaveLength(0);
    expect(empty.runtimeRegistrationRequirements.resources.reasons).toContainEqual(
      expect.objectContaining({ reasonKind: 'compiler-handoff-unavailable', summary: expect.stringContaining(reason) }),
    );
  } finally { session.retireWorkspaceIncarnation(); }
});
