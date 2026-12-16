import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { IExpressionParser } from '@aurelia/expression-parser';
import { DI } from '@aurelia/kernel';
import { afterEach, expect, it } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

const temporary: string[] = [];

afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true });
});

async function application() {
  const root = await mkdtemp(path.join(tmpdir(), 'aot-controller-'));
  temporary.push(root);
  const script = path.join(root, 'src/ticket-queue.ts');
  const view = path.join(root, 'src/ticket-queue.html');
  await mkdir(path.dirname(script));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
      paths: { '@aurelia/*': [path.resolve(import.meta.dirname, '../node_modules/@aurelia/*/dist/types/index.d.ts')] },
    },
    include: ['src'],
  }));
  await writeFile(path.join(root, 'src/main.ts'), [
    "import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';",
    "import { TicketQueue } from './ticket-queue';",
    'new Aurelia().register(StandardConfiguration).app({ component: TicketQueue, host: document.body }).start();',
  ].join('\n'));
  await writeFile(path.join(root, 'src/template.d.ts'), "declare module '*.html' { const value: string; export default value; }");
  await writeFile(view, '<p>${dropPoint}</p>');
  const provider = new SemanticAotArtifactProvider();
  return async (decorator: string, explicit = false) => {
    const code = [
      "import { watch, customElement } from '@aurelia/runtime-html';",
      ...(explicit ? [
        "import template from './ticket-queue.html';",
        "@customElement({ name: 'ticket-queue', template })",
      ] : []),
      'export class TicketQueue {',
      "  desk = { station: 'West' }; dropPoint = 'West desk';",
      decorator,
      "  assignDesk(label: string) { this.dropPoint = label + ' desk'; }",
      '}',
    ].join('\n');
    await writeFile(script, code);
    const session = await provider.openBuild({
      root, mode: 'production', environmentName: 'client', sourcemap: true, runtimeConfiguration: 'require-replaceable',
      conventionTransformAdmission: {
        providerModuleSpecifier: '@aurelia-ls/aot-vite', patternResolutionBase: root,
        include: ['src/**/*.{ts,js,html}'], exclude: [],
      },
    });
    try {
      const artifact = await session.artifactFor({ sourcePath: view });
      const patch = await session.transformSource({ sourcePath: script, code });
      const { modules } = session.evidence().runtimeConfiguration;
      const configuration = await session.virtualModuleFor({ specifier: modules[0]!.moduleSpecifier });
      return { artifact, patch, configuration: configuration!.code, count: modules[0]!.expressionCount };
    } finally { session.close(); }
  };
}

it.each([false, true])('leaves @watch on the class but precompiles its controller parser input (explicit: %s)', async explicit => {
  const build = await application();
  const watch = "@watch('desk.station')";
  const watched = await build(watch, explicit);
  if (explicit) {
    expect(watched.artifact.payload?.definitionName).toBe('ticket-queue');
    expect(watched.patch?.code.match(/@watch\('desk\.station'\)/gu)).toEqual([watch]);
  } else {
    expect(watched.artifact.resource?.definitionName).toBe('ticket-queue');
    expect(watched.patch).toBeNull();
    const plain = await build('');
    expect(plain.count).toBe(0);
    expect(watched.artifact.code).toBe(plain.artifact.code);
  }
  expect(watched.count).toBe(1);
  // Execute the emitted registry where its bare package imports resolve, not a reconstruction of its table.
  const output = await mkdtemp(path.resolve(import.meta.dirname, '../.tmp-controller-'));
  temporary.push(output);
  const file = path.join(output, 'configuration.mjs');
  await writeFile(file, watched.configuration);
  const { AotConfiguration } = await import(pathToFileURL(file).href);
  const container = DI.createContainer().register(AotConfiguration);
  try {
    const parser = container.get(IExpressionParser);
    expect(parser.parse('desk.station', 'IsProperty')).toMatchObject({
      $kind: 'AccessMember', name: 'station', object: { $kind: 'AccessScope', name: 'desk', ancestor: 0 },
    });
    expect(() => parser.parse('station', 'IsProperty')).toThrow('no precompiled IsProperty');
  } finally { container.dispose(); }
}, 45_000);

it('does not replace the parser with an incomplete lookup for an invalid controller expression', async () => {
  const build = await application();
  await expect(build("@watch('desk.')")).rejects.toMatchObject({
    code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', message: expect.stringMatching(/watch.*desk\./iu),
  });
});
