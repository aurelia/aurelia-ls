import fs from 'node:fs';
import { expect, test } from 'vitest';
import type { Hover } from 'vscode-languageserver/node';
import {
  changeDocument, createAureliaAppFixture, decodeHover, fileUri, initialize,
  openDocument, positionAt, startServer, waitForExit,
} from './helpers/lsp-harness.js';

test.each([
  ['a missing property', 'missing-expression-member', 'itmes: { label: string }[]'],
  ['a non-repeatable object', 'AUR0777', 'items: { label: string }'],
] as const)('repeat with %s keeps the Problem on the source through repair and Undo', async (_case, code, member) => {
  const view = '<p repeat.for="item of items">${item.label}</p>';
  const owner = [
    "import { customElement } from 'aurelia';",
    "import template from './app.html';",
    "@customElement({ name: 'app-root', template })",
    'export class AppRoot { declare items: { label: string }[]; }',
  ].join('\n');
  const broken = owner.replace('items: { label: string }[]', member);
  const root = createAureliaAppFixture({ 'src/app.ts': broken, 'src/app.html': view });
  const { connection, child, pullDiagnostics, getStderr, dispose } = startServer(root);
  const uri = fileUri(root, 'src/app.html');
  const script = fileUri(root, 'src/app.ts');
  const range = (name: string) => {
    const offset = view.indexOf(name);
    return { start: positionAt(view, offset), end: positionAt(view, offset + name.length) };
  };
  const hover = (name: string) => connection.sendRequest<Hover | null>('textDocument/hover', {
    textDocument: { uri }, position: positionAt(view, view.indexOf(name) + 1),
  });
  try {
    await initialize(connection, child, getStderr, root);
    openDocument(connection, script, 'typescript', broken);
    openDocument(connection, uri, 'html', view);
    const expectBroken = async () => {
      const problems = await pullDiagnostics(uri, 10_000);
      expect(problems).toMatchObject([{
        code, range: range('items'),
        relatedInformation: expect.arrayContaining([expect.objectContaining({
          location: { uri, range: range('label') },
        })]),
      }]);
      const diagnostic = await hover('items');
      expect(diagnostic?.range).toEqual(range('items'));
      expect(decodeHover(diagnostic)).toContain(code);
      expect(await hover('label')).toBeNull();
    };
    await expectBroken();
    changeDocument(connection, script, owner, 2);
    expect(await pullDiagnostics(uri, 10_000)).toEqual([]);
    const repaired = await hover('label');
    expect(repaired?.range).toEqual(range('label'));
    expect(decodeHover(repaired)).toContain('label: string');
    changeDocument(connection, script, broken, 3);
    await expectBroken();
  } finally {
    dispose();
    child.kill('SIGKILL');
    await waitForExit(child);
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
