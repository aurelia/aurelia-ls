import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';

const server = process.env.AURELIA_MCP_REVIEW_SERVER ?? fileURLToPath(new URL('../out/server.js', import.meta.url));

test('text exposes exact changes and preserved aliases, including inside mixed batches', async () => {
  const workspaceRoot = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/', import.meta.url));
  const client = new Client({ name: 'rename-text', version: '1' });
  async function ask(input: Record<string, unknown>, batch = false) {
    const reply = await client.callTool({
      name: batch ? 'aurelia_app_query_batch' : 'aurelia_app_query', arguments: { workspaceRoot, ...input },
    }) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return text;
  }
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: workspaceRoot }));
    const cursor = { filePath: 'src/product-card.ts', line: 9, character: 45 };
    const plan = { queryKind: 'template-rename-from-typescript', cursor, newName: 'headlineText' };
    const single = await ask(plan);
    const batch = await ask({ queries: [
      { kind: plan.queryKind, cursor, newName: plan.newName },
      { kind: 'template-references', cursor, page: { size: 1 } },
      { kind: 'routes', sourceFile: { filePath: cursor.filePath } },
    ] }, true);
    for (const text of [single, batch]) {
      expect(text).toContain('src/product-card.ts@247..256 [typescript-reference] "labelText" → "headlineText"');
      expect(text).toContain('src/product-card.html@37..46 [template-usage] "labelText" → "headlineText"');
      expect(text).toContain('Preserve explicit public aliases');
      expect(text).toContain('src/app.html@54..67');
      expect(text).toContain('display-label');
      expect(text).toContain('src/product-card.ts@229..242');
    }
    expect(batch).toContain('#3 routes result=unsupported');
    const selectors = JSON.parse(single.match(/^aurelia_app_query selectors .+?: (\{.+\})$/m)![1]!);
    const first = await ask({ ...selectors, page: { size: 1 } });
    expect(first).toContain('Reference: src/app.html@54..67');
    const next = JSON.parse(first.match(/^aurelia_app_query selectors .+?: (\{.+\})$/m)![1]!);
    expect(await ask(next)).toContain('Reference: src/product-card.html@37..46');
    expect(await ask({ ...plan, newName: 'not an identifier' })).toContain('No edit plan.');
    const invalid = await ask({ queryKind: plan.queryKind });
    expect(invalid).toContain('result=invalid');
    expect(invalid).toContain('cursor: {filePath, line, character}');
    expect(invalid).toContain('Omit sourceFile and sourceFilePath');
    expect(invalid).not.toContain('Proposed edits');
    const kernel = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/kernel-api-errors/', import.meta.url));
    const overview = await ask({ workspaceRoot: kernel, queryKind: 'app-overview', diagnosticPageSize: 1, appRetention: 'retain-app' });
    const diagnosticPage = JSON.parse(overview.match(/^diagnostics: (\{.+\})$/m)![1]!);
    expect(diagnosticPage).toMatchObject({ queryKind: 'app-diagnostic-summary', diagnosticProjection: 'available-products' });
    const followed = await ask({ workspaceRoot: kernel, ...diagnosticPage });
    expect(followed).toContain('Analysis depth used: runtime-topology');
    expect(followed).toContain('Page: returned 1 of 3');
  } finally {
    await client.close();
  }
}, 90_000);
