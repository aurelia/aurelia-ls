import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, it, onTestFinished } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

const direct = "{name:'delivery-summary', template}";
const meta = "import template from './shipping-note.html'; const meta = {template, name:'delivery-summary'};";

async function templateProject() {
  const root = await mkdtemp(path.resolve(import.meta.dirname, '../.aot-template-use-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const sourcePath = path.join(root, 'main.ts');
  const template = path.join(root, 'shipping-note.html');
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' },
  }));
  await writeFile(template, '<strong>Collection only</strong>');
  await writeFile(path.join(root, 'globals.d.ts'), "declare module '*.html' { const value: string; export default value; }");
  const provider = new SemanticAotArtifactProvider();
  const open = async (code: string) => {
    await writeFile(sourcePath, code);
    return provider.openBuild({ root, mode: 'production', environmentName: 'client', sourcemap: true });
  };
  return { open, sourcePath, template, provider };
}

// The emitted template is a DOM node, even when the checker sees a string.
it.each([
  ['shorthand', "import template from './shipping-note.html';", direct, 'template'],
  ['renamed', "import markup from './shipping-note.html';", "{name:'delivery-summary', template: markup}", 'markup'],
  ['cast', "import view from './shipping-note.html';", "{name:'delivery-summary', template: (view as string)}", 'view'],
  ['second default', "import template, { default as text } from './shipping-note.html';", direct, 'text'],
  ['mixed namespace', "import template, * as html from './shipping-note.html';", direct, 'html.default'],
  ['local alias', "import view from './shipping-note.html'; const template = view;", direct, 'template'],
  ['indirect definition', meta, 'meta', 'template'],
  ['metadata read', meta, 'meta', 'meta.template'],
  ['metadata alias', meta + ' const options = meta; void options.name;', 'options', "options['template']"],
  ['shared value', meta.replace('{template,', '{template, summary: template,'), 'meta', 'meta.summary'],
] as const)('distinguishes a compiled template from independent string reads: %s', async (_label, imports, definition, copy) => {
  const { open, sourcePath, template, provider } = await templateProject();
  const local = /^[a-z]+/u.exec(copy)![0];
  const code = [
    "import { Aurelia, customElement, StandardConfiguration } from '@aurelia/runtime-html';",
    imports,
    `@customElement(${definition})`,
    'export class DeliverySummary {',
    `  attached() { document.body.dataset.copied = ${copy}.replace('Collection only', 'Changed'); }`,
    '}',
    'new Aurelia().register(StandardConfiguration).app(DeliverySummary).start();',
  ].join('\n');
  const start = code.indexOf(`${copy}.replace`);
  await expect(open(code)).rejects.toMatchObject({
    code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath, start, end: start + local.length,
    message: expect.stringMatching(/delivery-summary.*DOM template.*\?raw/u),
  });
  expect(provider.evidence()).toBeNull();

  const repaired = [
    "import raw from './shipping-note.html?raw';",
    code.replace(`${copy}.replace`, 'raw.replace').replace('  attached()', [
      `  copy(${local}: string) { return ${local}.replace('a', 'b'); }`,
      `  other(obj: { ${local}: string }) { return obj.${local}.replace('a', 'b'); }`,
      '  attached()',
    ].join('\n')),
    `type HtmlSource = typeof ${local};`,
  ].join('\n');
  const session = await open(repaired);
  expect((await session.artifactFor({ sourcePath: template })).payload?.definitionName).toBe('delivery-summary');
  expect((await session.transformSource({ sourcePath, code: repaired }))?.code).toContain('raw.replace');
}, 45_000);

it.each([
  ['template', 'export { template };'],
  ['text', 'const text = template; export { text };'],
  ['template', 'export { template as original };'],
] as const)('checks the local binding in a public template export: %s (%s)', async (name, declaration) => {
  const { open, sourcePath, template, provider } = await templateProject();
  const code = [
    "import { Aurelia, customElement, StandardConfiguration } from '@aurelia/runtime-html';",
    "import template from './shipping-note.html';",
    `@customElement(${direct}) export class DeliverySummary {}`,
    'new Aurelia().register(StandardConfiguration).app(DeliverySummary).start();',
    declaration,
  ].join('\n');
  const start = code.indexOf(name, code.lastIndexOf('export {'));
  await expect(open(code)).rejects.toMatchObject({
    code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath, start, end: start + name.length,
    message: expect.stringMatching(/DOM template.*\?raw/u),
  });
  expect(provider.evidence()).toBeNull();

  // Only the export's local value matters, not a type or the public spelling.
  const repaired = code.replace(declaration, [
    "import raw from './shipping-note.html?raw';",
    'export type { template as Original };',
    'export { type template as Markup, raw as template };',
  ].join('\n'));
  const session = await open(repaired);
  expect((await session.artifactFor({ sourcePath: template })).payload?.definitionName).toBe('delivery-summary');
}, 45_000);
