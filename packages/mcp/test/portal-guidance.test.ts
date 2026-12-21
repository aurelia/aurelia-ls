import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AureliaDocsFetchResult, AureliaDocsSearchResult } from '@aurelia-ls/patterns';
import { expect, test } from 'vitest';
import { server } from './support/entries.js';

const documentPath = 'getting-to-know-aurelia/portalling-elements.md';
test.each([false, true])('portal examples distinguish markup from the JS override (expert=%s)', async expert => {
  const client = new Client({ name: 'portal-review', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, ...(expert ? ['--expert'] : [])] }));
    async function ask<T>(name: string, args: Record<string, unknown>) {
      const reply = await client.callTool({ name, arguments: args }) as CallToolResult;
      const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
      expect(reply.isError, text).not.toBe(true);
      return { value: reply.structuredContent!.value as T, text };
    }
    const search = await ask<AureliaDocsSearchResult>(expert ? 'aurelia_docs_search' : 'aurelia_find_guidance', {
      query: 'portal callbackContext', documentPathPrefix: documentPath, page: { size: 6 },
    });
    const section = search.value.items.find(row => row.sectionAnchor === 'lifecycle-callbacks');
    expect(section?.documentPath).toBe(documentPath);
    expect(search.text).toContain(JSON.stringify({ documentPath, sectionAnchor: section!.sectionAnchor }));
    const read = (sectionAnchor: string) => ask<AureliaDocsFetchResult>(expert ? 'aurelia_docs_fetch' : 'aurelia_read_guidance', {
      documentPath, sectionAnchor, maxChars: 4000,
    });
    const lifecycle = await read(section!.sectionAnchor);
    const render = await read('render-context');
    const full = await read('with-all-options');
    const bindings = [];
    for (const { value, text } of [render, lifecycle, full]) {
      const html = value.sections[0]!.codeFences.filter(f => f.language === 'html').map(f => f.code);
      expect(html.length).toBeGreaterThan(0);
      for (const fragment of html) {
        expect(fragment).not.toMatch(/(?:render|callback)Context(?:\.bind)?:/u);
        expect(text).toContain(fragment);
        bindings.push(...fragment.match(/(?:render|callback)-context(?:\.bind)?: [\w#.]+/gu) ?? []);
      }
      expect(value.cautions[0]).toContain('Aurelia LS');
      expect(text).toContain(value.cautions[0]);
    }
    expect(bindings).toEqual([
      'render-context: #container2', 'render-context.bind: myContainer',
      'callback-context.bind: analyticsService', 'render-context: #scope', 'callback-context.bind: this',
    ]);
    expect(lifecycle.text).toContain('callbackContext = this;');
    expect(lifecycle.text).toContain('callback-context.two-way');
    expect(lifecycle.text).toContain('5ca34bb1f0');
    expect(lifecycle.text).toContain('5e3888dfe6');
    expect(lifecycle.text).toContain('undefined');
  } finally { await client.close(); }
}, 90_000);
