import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, test } from 'vitest';
import type {
  SemanticRuntimeAnswer,
  SemanticTemplateCursorInfoResult,
  SemanticRuntimeAppQueryBatchResult,
  SemanticRouteNodesResult,
  SemanticRecognizedRoutesResult,
  SemanticRouterIssuesResult,
} from '@aurelia-ls/semantic-runtime';
import { AureliaMcpSemanticRuntimeAdapter, projectDetachedAureliaMcpResponse } from '../src/runtime-adapter.js';
import { chained, declarations, links, parameterLinks, renamed, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { server } from './support/entries.js';

const template = 'app.html';
const cursor = (line: number, character = line === 1 ? 17 : 10) => ({ filePath: template, line, character });
const preview = { routerComparison: 'redesign-2595' } as const;

test('strict stdio: installed and comparison claims remain independent across a saved TS edit and undo', async () => {
  const app = routerReviewApp();
  const client = new Client({ name: 'router-review', version: '1' });
  async function ask<T>(name: string, args: Record<string, unknown>) {
    const reply = await client.callTool({
      name: 'aurelia_' + name, arguments: { workspaceRoot: app.root, appRetention: 'retain-app', ...args },
    }) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    const answer = reply.structuredContent!.value as SemanticRuntimeAnswer<T>;
    expect(answer.result).toBe('answered');
    return { answer, text };
  }
  const query = <T>(queryKind: string) => ask<T>('app_query', { queryKind });
  const site = (line: number, compare = true) => ask<SemanticTemplateCursorInfoResult>(
    'template_cursor_info', { cursor: cursor(line), ...(compare ? preview : {}) });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, '--expert'], cwd: app.root }));
    const revisions: (string | undefined)[] = [];
    for (const source of [declarations, renamed, declarations]) {
      app.save('app.ts', source);
      const collision = source === declarations;
      const before = await site(0, false);
      expect(before.answer.value.selectedRouteTarget).toMatchObject({
        targetKind: collision ? 'route-id' : 'route-path', routeConfigId: collision ? 'reports' : 'report-list',
      });
      expect(before.answer.value.routerComparison).toBeUndefined();
      const target = before.answer.continuations?.find(row => row.targetQuery?.routerComparison != null)?.targetQuery;
      expect(target).toMatchObject({ kind: 'template-cursor-info', routerComparison: 'redesign-2595' });
      expect(before.text).toContain('routerComparison=redesign-2595');
      const bare = await site(0);
      const { kind: queryKind, ...selectors } = target!;
      const replay = await ask<SemanticTemplateCursorInfoResult>('app_query', { queryKind, ...selectors });
      expect(replay.answer.value.routerComparison).toEqual(bare.answer.value.routerComparison);
      const nested = await ask<SemanticRuntimeAppQueryBatchResult>('app_query_batch', { queries: [target] });
      expect(nested.answer.value.rows[0]!.answer.value).toEqual(bare.answer.value);
      revisions.push(bare.answer.analysisBasis?.revision);
      expect(bare.answer.value.routerComparison).toMatchObject({
        status: collision ? 'changed' : 'unchanged',
        installed: { href: '/reports', click: { component: collision ? 'Archive' : 'Report' } },
        preview: { href: '/reports', click: { component: 'Report' } },
      });
      expect(bare.text).toContain('#2595 preview');
      if (collision) expect(bare.text).toContain('route: reports');
      const explicit = await site(1);
      expect(explicit.answer.value.routerComparison?.preview?.href).toBe(collision ? '/archive' : null);
      expect(explicit.text).toContain(collision ? 'href /archive' : 'no href');
      expect((await site(2)).answer.value.routerComparison?.status).toBe('unchanged');
      expect((await site(0, false)).answer.value).toEqual(before.answer.value);
      const expected = collision ? 'archive' : 'reports';
      for (const kind of ['route-nodes', 'recognized-routes']) {
        const { answer } = await query<SemanticRouteNodesResult | SemanticRecognizedRoutesResult>(kind);
        expect(answer.value.rows.map(row => row.path).filter(Boolean).sort()).toEqual([expected, expected, 'archive'].sort());
      }
      expect((await query<SemanticRouterIssuesResult>('router-issues')).answer.value.rows).toHaveLength(0);
      expect(readFileSync(path.join(app.root, template), 'utf8')).toBe(links);
      expect(readFileSync(path.join(app.root, 'app.ts'), 'utf8')).toBe(source);
    }
    expect(revisions[0]).toBeTruthy();
    expect(revisions[0]).not.toBe(revisions[1]);
    expect(revisions[0]).toBe(revisions[2]);

    // Both comparisons describe the same cursor. A text client needs
    // their distinct targets and outcomes, not two identical site labels.
    const queries = ['redesign-2595', 'freeze-5ca34bb1f0'].map(routerComparison => ({
      kind: 'template-cursor-info', cursor: cursor(0), routerComparison,
    }));
    const compared = await ask<SemanticRuntimeAppQueryBatchResult>('app_query_batch', { queries });
    for (const [index, row] of compared.answer.value.rows.entries()) {
      const { routerComparison } = row.answer.value as SemanticTemplateCursorInfoResult;
      expect(routerComparison?.target).toBe(queries[index]!.routerComparison);
      expect(routerComparison?.status).toBe('changed');
      expect(compared.text).toContain(routerComparison!.hoverLines[0]);
    }
    expect(compared.text).toContain('Archive (id) → Report (path)');
    expect(compared.text).not.toContain('#2595 preview 5ca34bb1f0');

    app.save('app.html', parameterLinks);
    const link = { kind: 'template-cursor-info', cursor: cursor(0), ...preview };
    const { answer: batch } = await ask<SemanticRuntimeAppQueryBatchResult>('app_query_batch', { queries: [link] });
    const single = await ask<SemanticTemplateCursorInfoResult>('app_query', { queryKind: link.kind, cursor: link.cursor, ...preview });
    expect(batch.value.rows[0]!.answer.value).toEqual(single.answer.value);
    expect(single.text).toContain('LegacyUrlSyntax');
    expect(single.answer.value.routerComparison?.withLegacyUrlSyntax).toMatchObject({
      click: { parameters: { id: '42@main' }, address: '/items/42%40main' },
      savedAddress: { parameters: { id: '42' } }, reloadAfterClick: { parameters: { id: '42@main' } },
    });
    const invalid = await client.callTool({
      name: 'aurelia_template_cursor_info', arguments: { workspaceRoot: app.root, cursor: cursor(0), routerComparison: 'ga' },
    });
    expect(invalid.isError).toBe(true);
  } finally {
    await client.close();
    app.dispose();
  }
}, 180_000);

test('an external declaration change during final projection vetoes the comparison, not just its template edit', async () => {
  const app = routerReviewApp();
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  const input = { workspaceRoot: app.root, cursor: cursor(1), ...preview };
  try {
    await expect(adapter.templateCursorInfo(input, result => {
      app.save('app.ts', chained);
      return projectDetachedAureliaMcpResponse(result);
    })).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_OPERATION_STALE', reason: 'analysis-basis-changed' });
    const fresh = await adapter.templateCursorInfo(input, projectDetachedAureliaMcpResponse);
    expect(fresh.value).toMatchObject({ value: { routerComparison: {
      installed: { reloadAfterClick: { component: 'Further' } },
      withLegacyUrlSyntax: { copiedHref: { component: 'Further' } },
    } } });
  } finally {
    await adapter.dispose();
    app.dispose();
  }
}, 90_000);
