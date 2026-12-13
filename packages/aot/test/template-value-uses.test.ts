import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, it } from 'vitest';
import { SemanticAotArtifactProvider } from '../src/index.js';

it('distinguishes a compiled template import from independent string reads in the same carrier', async () => {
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
    for (const local of ['template', 'markup']) {
      const code = [
        "import { Aurelia, customElement, StandardConfiguration } from '@aurelia/runtime-html';",
        `import ${local} from './shipping-note.html';`,
        `@customElement({ name: 'delivery-summary', ${local === 'template' ? local : 'template: markup'} })`,
        'export class DeliverySummary {',
        `  attached() { document.body.dataset.copied = ${local}.replace('Collection only', 'Changed'); }`,
        '}',
        'new Aurelia().register(StandardConfiguration).app(DeliverySummary).start();',
      ].join('\n');
      const start = code.indexOf(`${local}.replace`);
      await expect(open(code)).rejects.toMatchObject({
        code: 'AOT_ARTIFACT_UNSUPPORTED_VALUE', sourcePath, start, end: start + local.length,
        message: expect.stringMatching(/delivery-summary.*DOM template.*\?raw/u),
      });
      expect(provider.evidence()).toBeNull();

      const repaired = [
        "import raw from './shipping-note.html?raw';",
        code.replace(`${local}.replace`, 'raw.replace').replace('  attached()', [
          `  copy(${local}: string) { return ${local}.replace('a', 'b'); }`,
          `  other(obj: { ${local}: string }) { return obj.${local}.replace('a', 'b'); }`,
          '  attached()',
        ].join('\n')),
        `type HtmlSource = typeof ${local};`,
      ].join('\n');
      const session = await open(repaired);
      expect((await session.artifactFor({ sourcePath: template })).payload?.definitionName).toBe('delivery-summary');
      expect((await session.transformSource({ sourcePath, code: repaired }))?.code).toContain('raw.replace');
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 45_000);
