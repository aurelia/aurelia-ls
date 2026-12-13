import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';

const cli = process.env.AURELIA_MCP_REVIEW_CLI ?? fileURLToPath(new URL('../out/query.js', import.meta.url));
const server = process.env.AURELIA_MCP_REVIEW_CLI == null
  ? fileURLToPath(new URL('../out/server.js', import.meta.url))
  : path.join(path.dirname(cli), 'au-mcp.js');
const workspaceRoot = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/', import.meta.url));

function run(args: string[], input?: string, status = 0) {
  const execution = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input, cwd: workspaceRoot });
  expect(execution.status, execution.stderr).toBe(status);
  return execution.stdout.trimEnd();
}

test('direct CLI and stdio share discovery, validation, offline tools and semantic answers', async () => {
  const client = new Client({ name: 'cli-parity', version: '1' });
  const requests = [
    { name: 'aurelia_docs_search', arguments: { query: 'route parameters', page: { size: 2 } } },
    { name: 'aurelia_pattern_example', arguments: { patternId: 'router.route-parameters' } },
    { name: 'aurelia_workspace_overview', arguments: { workspaceRoot, projectPage: { size: 1 } } },
    { name: 'aurelia_app_query', arguments: {
      workspaceRoot, queryKind: 'template-rename-from-typescript', newName: 'headlineText',
      cursor: { filePath: 'src/product-card.ts', line: 9, character: 45 },
    } },
  ];
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: workspaceRoot }));
    const listed = await client.listTools();
    expect(JSON.parse(run(['list', '--json']))).toEqual(listed.tools.map(({ name, description }) => ({
      name, description, command: name.slice('aurelia_'.length).replaceAll('_', '-'),
    })));
    const help = JSON.parse(run(['app-query', '--help', '--json']));
    expect(help.inputSchema.additionalProperties).toBe(false);
    expect(Object.keys(help.inputSchema.properties)).toEqual(Object.keys(
      listed.tools.find(tool => tool.name === 'aurelia_app_query')!.inputSchema.properties!,
    ));
    const lines = requests.map(request => JSON.stringify(request));
    lines.splice(1, 0, '{"name":"pattern-menu","arguments":{"unexpected":true}}');
    const replies = run(['--jsonl'], lines.join('\n'), 1).split('\n').map(line => JSON.parse(line));
    expect(replies.splice(1, 1)[0].error.message).toContain('unexpected');
    expect(replies).toHaveLength(requests.length);
    for (const [index, request] of requests.entries()) {
      const result = await client.callTool(request) as CallToolResult;
      expect(result.isError).not.toBe(true);
      expect(replies[index]).toEqual({ ...result.structuredContent, generatedAt: expect.any(String) });
      const text = result.content.map(part => part.type === 'text' ? part.text : '').join('\n').trimEnd();
      if (request.name === 'aurelia_app_query') {
        expect(run(['app-query', '--workspaceRoot', '.', '--queryKind', 'template-rename-from-typescript',
          '--newName', 'headlineText', '--cursor', 'src/product-card.ts:9:45'])).toBe(text);
      }
      if (request.name === 'aurelia_docs_search') {
        expect(run([request.name, '--input', '-'], JSON.stringify(request.arguments))).toBe(text);
      }
    }
  } finally {
    await client.close();
  }
}, 120_000);
