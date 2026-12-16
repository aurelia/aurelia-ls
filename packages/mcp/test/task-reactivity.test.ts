import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { SemanticRuntimeAnswer, SemanticTemplateRenameResult } from '@aurelia-ls/semantic-runtime';
import { expect, test } from 'vitest';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { cli, server } from './support/entries.js';

test('default MCP and CLI preserve reactive callbacks and ordinary references when renaming', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'rename-check', version: '1' });
  const html = '<input value.bind="filter"><input value.bind="station"><h1>${title}</h1>';
  const model = `import { observable } from '@aurelia/runtime';
import { Aurelia, StandardConfiguration, customElement, watch } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'queue-panel', template })
export class QueuePanel {
  @observable filter = '';
  station = 'West';
  title = 'Jobs by station';
  filterChanged(value: string) { this.title = value; }
  @watch('station') route(value: string) { this.title = value + ' desk'; }
}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: QueuePanel }).start();`;
  const requests = [
    { filePath: 'app.html', offset: html.indexOf('filter'), newName: 'searchText' },
    { filePath: 'app.ts', offset: model.indexOf('station ='), newName: 'locationName' },
    { filePath: 'app.html', offset: html.indexOf('title'), newName: 'heading' },
  ].map(args => ({ name: 'aurelia_rename', arguments: { workspaceRoot: app.root, ...args } }));
  const expected = [
    {
      'app.html': html.replace('filter', 'searchText'),
      'app.ts': model.replace('filter =', 'searchText =').replace('filterChanged(', 'searchTextChanged('),
    },
    {
      'app.html': html.replace('station', 'locationName'),
      'app.ts': model.replace('station =', 'locationName =').replace("@watch('station')", "@watch('locationName')"),
    },
    { 'app.html': html.replace('title', 'heading'), 'app.ts': model.replaceAll('title', 'heading') },
  ];
  try {
    app.save('app.html', html);
    app.save('app.ts', model);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: app.root }));
    const mcp = [];
    for (const request of requests) {
      const reply = await client.callTool(request) as CallToolResult;
      expect(reply.isError).not.toBe(true);
      mcp.push(reply.structuredContent?.value);
    }
    const batch = spawnSync(process.execPath, [cli, '--jsonl'], {
      cwd: app.root, encoding: 'utf8', input: requests.map(request => JSON.stringify(request)).join('\n'),
    });
    expect(batch.status, batch.stderr).toBe(0);
    const lines = batch.stdout.trimEnd().split('\n').map(line => (JSON.parse(line) as { value: unknown }).value);
    // Apply each proposal independently to the exact original bytes, not to the result of an earlier rename.
    for (const [host, answers] of Object.entries({ mcp, cli: lines })) {
      expect(answers).toHaveLength(requests.length);
      for (const [i, reply] of answers.entries()) {
        expect(reply, host).toMatchObject({ result: 'answered', value: { status: 'available' } });
        const { edits } = (reply as SemanticRuntimeAnswer<SemanticTemplateRenameResult>).value;
        const files: Record<string, string> = { 'app.html': html, 'app.ts': model };
        for (const edit of edits.toSorted((a, b) => b.source!.start! - a.source!.start!)) {
          const { path, start, end } = edit.source!;
          if (!path || start == null || end == null) throw Error('Missing rename location');
          const text = files[path]!;
          expect(text.slice(start, end)).toBe(edit.oldText);
          files[path] = text.slice(0, start) + edit.newText + text.slice(end);
        }
        expect.soft(files, host).toEqual(expected[i]);
      }
    }
  } finally {
    await client.close();
    app.dispose();
  }
}, 90_000);
