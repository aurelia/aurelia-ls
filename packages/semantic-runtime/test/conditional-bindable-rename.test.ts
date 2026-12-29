import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';

test('a disputed global picker cannot lend its authoring match to a public bindable rename', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'picker-rename-'));
  const save = (file: string, text: string) => writeFileSync(path.join(root, file), text);
  save('tsconfig.json', JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
      paths: { aurelia: [path.resolve(import.meta.dirname, '../node_modules/aurelia')] },
    },
  }));
  const picker = (name: string, tag: string) => [
    "import { bindable, customElement } from 'aurelia';",
    `@customElement({ name: '${tag}', template: '<input value.bind="value">' })`,
    `export class ${name} { @bindable value = ''; }`,
  ].join('\n');
  const first = picker('First', 'date-picker');
  const markup = '<date-picker value.bind="day"></date-picker>';
  const main = (plugins: string, local = false) => [
    "import Aurelia, { customElement } from 'aurelia';",
    "import { First } from './first';",
    "import { Other } from './other';",
    "import template from './view.html';",
    `@customElement({ name: 'desk', template${local ? ', dependencies: [First]' : ''} })`,
    "class Desk { day = ''; }",
    `const plugins = ${plugins};`,
    'Aurelia.register(...plugins).app(Desk).start();',
  ].join('\n');
  const conditional = 'location.search ? [First] : [Other]';
  save('first.ts', first);
  save('other.ts', picker('Other', 'date-picker'));
  save('view.html', markup);
  save('html.d.ts', "declare module '*.html' { const text: string; export default text; }");
  save('main.ts', main(conditional));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
  const plan = (script = false) => runtime.answerAppQuery({
    inquiryProfile: 'mcp-orientation', appRetention: 'retain-app', includeAuthoringTemplates: true, newName: 'chosen',
    kind: script ? 'template-rename-from-typescript' : 'template-rename',
    cursor: { filePath: path.join(root, script ? 'first.ts' : 'view.html'), line: 0, character: 0,
      offset: (script ? first.indexOf('value =') : markup.indexOf('value.bind')) + 1 },
  });
  const refused = { status: 'not-available', edits: [], displayText: expect.stringContaining('registration spread') };
  const accepted = (declaration: string) => ({ status: 'available', edits: expect.arrayContaining([
    expect.objectContaining({ source: expect.objectContaining({ path: declaration }), oldText: 'value', newText: 'chosen' }),
    expect.objectContaining({ source: expect.objectContaining({ path: 'view.html' }), oldText: 'value', newText: 'chosen' }),
  ]) });
  try {
    expect((await plan()).value).toMatchObject(refused);
    expect((await plan(true)).value).toMatchObject(refused);
    save('main.ts', main('[First]'));
    expect((await plan()).value).toMatchObject(accepted('first.ts'));
    save('main.ts', main('[Other]'));
    expect((await plan()).value).toMatchObject(accepted('other.ts'));
    save('main.ts', main(conditional, true));
    expect((await plan()).value).toMatchObject(accepted('first.ts'));
    save('main.ts', main(conditional));
    expect((await plan()).value).toMatchObject(refused);
    save('other.ts', picker('Other', 'other-picker'));
    expect((await plan()).value).toMatchObject(accepted('first.ts'));
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(root, { recursive: true, force: true }); }
}, 90_000);
