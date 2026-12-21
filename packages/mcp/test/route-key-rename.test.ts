import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { expect, test } from 'vitest';
import { lifecycleFixture } from '../../../scripts/application-histories/lifecycle.mjs';
import { linkRoutingFixture } from './support/routing.js';
import { cli, server } from './support/entries.js';
import { aureliaMcpResultText } from '../src/result-text.js';

const root = path.resolve(import.meta.dirname, '../../semantic-runtime/fixtures/pressure/app-pattern-routed-state-backed-form');
const view = 'src/routes/form-route.html';
const script = 'src/routes/form-route.ts';
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const blocked = { status: 'not-available', reason: 'route-parameter-key', editBlocker: 'route-parameter-key', edits: [] };

type Call = { name: string; arguments: Record<string, unknown> };
type Response = SemanticRuntimeAnswer<{
  referencesCall: Call; explainCall: Call; recheckCall: Call; nextCall: Call;
  edits: { source: { path: string; start: number }; oldText: string; newText: string }[];
}>;

test('stdio: the request key belongs to the router; the field that holds its result has a separate edit plan', async () => {
  const client = new Client({ name: 'route-edit', version: '1' });
  const scope = { workspaceRoot: root, excludedWorkspaceRoots: ['old'] };
  const ask = async (call: Call) => {
    const reply = await client.callTool(call) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { text, ...reply.structuredContent!.value as Response };
  };
  const markup = read(view), model = read(script), pathSource = read('src/app.ts');
  expect(pathSource).toContain('form/:requestId');
  const bound = markup.indexOf('requestId"') + 1;
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    for (const [filePath, offset] of [[view, bound], [script, model.indexOf('requestId: string') + 1]] as const) {
      const proposed = await ask({ name: 'aurelia_rename', arguments: {
        ...scope, filePath, offset, expectedText: 'requestId', newName: 'recordId', page: { size: 1 },
      } });
      expect(proposed, proposed.text).toMatchObject({
        result: 'answered', selection: 'exact', value: { ...blocked, editCount: 0, nextCall: null, recheckCall: null },
      });
      expect(proposed.text).toContain('route parameter key');
      expect(proposed.text).not.toMatch(/Proposed edits|Recheck call|Add newName/);
      expect(proposed.value).not.toHaveProperty('packagesCall');
      const refs = await ask(proposed.value.referencesCall);
      expect(refs.value).toMatchObject({ editBlocker: 'route-parameter-key', rows: [
        { source: { path: view, start: markup.indexOf('requestId}') } },
        { source: { path: view, start: bound - 1 } },
      ] });
      expect(refs.text).toContain('route parameter key');
      expect(refs.text).not.toContain('Add newName');
      if (filePath === view) {
        expect(proposed.value.explainCall).toEqual(refs.value.explainCall);
        const info = await ask(proposed.value.explainCall);
        expect(info.value).toMatchObject({ navigationContext: { reader: { key: 'requestId', incoming: null } } });
      }
    }

    const field = await ask({ name: 'aurelia_rename', arguments: {
      ...scope, filePath: view, offset: markup.lastIndexOf('routeParams'), expectedText: 'routeParams', newName: 'snapshot',
    } });
    expect(field.value, field.text).toMatchObject({ status: 'available', editCount: 5 });
    const checked = await ask(field.value.recheckCall);
    expect(checked.value.edits).toEqual(field.value.edits);
    for (const edit of checked.value.edits) {
      expect(edit.oldText).toBe('routeParams');
      expect(edit.newText).toBe('snapshot');
      expect(read(edit.source.path).slice(edit.source.start, edit.source.start + edit.oldText.length)).toBe(edit.oldText);
    }
    expect([read(view), read(script), read('src/app.ts')]).toEqual([markup, model, pathSource]);
  } finally { await client.close(); }
}, 150_000);

test('CLI task and expert paths do not offer ordinary edits on a typed loading parameter', () => {
  const app = linkRoutingFixture(lifecycleFixture());
  try {
    const filePath = app.at('loaded').file;
    const file = path.join(app.root, filePath);
    const model = readFileSync(file, 'utf8').replace('loading(params: Params', 'loading(params: { itemId: string; ref?: string }');
    writeFileSync(file, model);
    const offset = model.indexOf('itemId: string') + 1;
    const cursor = { filePath, offset, line: model.slice(0, offset).split('\n').length - 1,
      character: offset - 1 - model.lastIndexOf('\n', offset) };
    const scope = { workspaceRoot: app.root };
    const request = { name: 'rename', arguments: { ...scope, filePath, offset, newName: 'recordId' } };
    const lines = (expert: boolean, requests: object[]) => execFileSync(process.execPath, [
      cli, ...(expert ? ['--expert'] : []), '--jsonl',
    ], {
      encoding: 'utf8', windowsHide: true, input: requests.map(row => JSON.stringify(row) + '\n').join(''),
    }).trim().split('\n').map(line => JSON.parse(line).value);
    const [task] = lines(false, [request]);
    expect(task.value, task.summary).toMatchObject({ ...blocked, nextCall: null, recheckCall: null });
    const query = { kind: 'template-rename-from-typescript', newName: 'recordId', cursor };
    const [single, batch] = lines(true, [
      { name: 'app-query', arguments: { ...scope, queryKind: query.kind, cursor, newName: query.newName } },
      { name: 'app-query-batch', arguments: { ...scope, queries: [query, { kind: 'template-references', cursor }] } },
    ]);
    expect(single.value, single.summary).toMatchObject(blocked);
    expect(batch.value.rows[0].answer.value).toMatchObject(blocked);
    expect(batch.value.rows[1].answer.value).toMatchObject({ editBlocker: 'route-parameter-key' });
    const text = aureliaMcpResultText({ tool: 'aurelia_app_query_batch', value: batch });
    expect(text).toContain('route parameter key');
    expect(text).not.toMatch(/add newName|Proposed edits/);
    expect(readFileSync(file, 'utf8')).toBe(model);
  } finally { app.dispose(); }
}, 120_000);
