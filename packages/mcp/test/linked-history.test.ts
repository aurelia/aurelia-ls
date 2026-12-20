import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { FREEZE_PROFILE } from '@aurelia-ls/semantic-runtime';
import { expect, test } from 'vitest';
import { stageDispatchHistory } from '../../../scripts/application-histories/dispatch.mjs';
import { server } from './support/entries.js';

type Call = { name: string; arguments: Record<string, unknown> };

test('a provider swap invalidates a held migration page even though the old template still exists', async () => {
  const parent = realpathSync(mkdtempSync(path.join(tmpdir(), 'dispatch-mcp-')));
  const client = new Client({ name: 'dispatch', version: '1' });
  async function ask(input: Call) {
    const reply = await client.callTool(input) as CallToolResult;
    const text = reply.content.map(x => x.type === 'text' ? x.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { text, ...reply.structuredContent!.value as {
      result: string; selection: string; value: { nextCall?: Call; rows?: unknown[] };
    } };
  }
  try {
    const modules = path.join(parent, 'node_modules/@aurelia');
    mkdirSync(modules, { recursive: true });
    for (const name of ['runtime-html', 'runtime']) {
      const installed = realpathSync(path.resolve(import.meta.dirname, '../../semantic-runtime/node_modules/@aurelia', name));
      symlinkSync(installed, path.join(modules, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const app = stageDispatchHistory(parent);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: app.root }));
    const filePath = path.join(app.root, 'vendor/shift/shift.html');
    const original = readFileSync(filePath, 'utf8');
    const read = (size = 5) => ask({ name: 'aurelia_migration', arguments: {
      workspaceRoot: app.root, projectKey: 'dispatch-counter', filePath,
      compareTo: FREEZE_PROFILE, view: 'rules', area: 'bindings', page: { size },
    } });
    const first = await read(1);
    expect(first.value.nextCall, first.text).toBeDefined();
    const held = first.value.nextCall!;
    const next = await ask(held);
    const start = original.indexOf('trips[0]');
    expect(start).toBeGreaterThan(0);
    expect(first.value.rows).toMatchObject([
      { rule: 'array-index-resubscribe', source: { filePath, start, end: start + 'trips[0]'.length } },
    ]);
    expect(next.value.rows).toMatchObject([{ rule: 'show-detach-guard', source: { filePath } }]);

    app.apply('night');
    expect(readFileSync(filePath, 'utf8')).toBe(original);
    expect(await read()).toMatchObject({ result: 'answered', selection: 'absent', value: { nextCall: null } });
    const stale = await ask(held);
    expect(stale, stale.text).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.value).not.toHaveProperty('rows');
    expect(stale.text).toContain('without a cursor');

    app.apply('day');
    expect((await read()).value.rows).toEqual([...first.value.rows!, ...next.value.rows!]);
  } finally {
    await client.close();
    rmSync(parent, { recursive: true, force: true });
  }
}, 90_000);
