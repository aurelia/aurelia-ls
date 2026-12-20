import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, it } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

const direct = "{name:'delivery-summary', template}";
const meta = "import template from './shipping-note.html'; const meta = {template, name:'delivery-summary'};";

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
  const root = await mkdtemp(path.resolve(import.meta.dirname, '../.aot-template-use-'));
  try {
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
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 45_000);
