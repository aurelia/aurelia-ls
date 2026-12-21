import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { listAureliaPatternMenuItems, searchAureliaPatternMenuItems } from '@aurelia-ls/patterns';
import { expect, test } from 'vitest';
import { server } from './support/entries.js';

const find = 'aurelia_find_guidance';
const read = 'aurelia_read_guidance';
type Call = { name: string; arguments: Record<string, unknown> };
interface Catalog {
  page: { totalRows: number; returnedRows: number; nextCursor?: string; cursor?: string };
  nextCall: Call | null;
}
interface Patterns extends Catalog { patterns: { patternId: string }[] }
interface Search extends Patterns {
  items: { documentPath: string; sectionAnchor: string }[];
  patternPage: Catalog['page'] | null;
  patternCall: Call | null;
}
interface Outline extends Catalog { availableSections: { sectionAnchor: string }[] }

test('default-server guidance pages documents, patterns and duplicate headings without losing selectors', async () => {
  const client = new Client({ name: 'guidance-pages', version: '1' });
  async function ask<T>(name: string, args: Record<string, unknown>) {
    const reply = await client.callTool({ name, arguments: args }) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    const body = JSON.stringify(reply.structuredContent);
    expect(Buffer.byteLength(body)).toBeLessThan(12_000);
    expect(text + body).not.toMatch(/aurelia_(?:docs_|pattern_|template_|app_query)/u);
    return { text, ...reply.structuredContent!.value as T };
  }
  async function drain<T extends Catalog>(first: T & { text: string }, visit: (page: T & { text: string }) => void, seen = 0) {
    let page = first;
    while (true) {
      visit(page);
      seen += page.page.returnedRows;
      if (!page.nextCall) break;
      expect(page.text).toContain(JSON.stringify(page.nextCall));
      const { name, arguments: args } = page.nextCall;
      const next = await ask<T>(name, args);
      expect(next.page.cursor).toBe(page.page.nextCursor);
      expect(next.page.returnedRows).toBeGreaterThan(0);
      expect(seen).toBeLessThan(first.page.totalRows);
      page = next;
    }
    expect(seen).toBe(first.page.totalRows);
  }
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const navigation = await ask<{ cautions: string[] }>(read, { documentPath: 'router/navigating.md', maxChars: 600 });
    expect(navigation.cautions[0]).toContain('Aurelia 2.0 preview (5ca34bb1f0, unreleased): href strings are paths, not route IDs');
    expect(navigation.cautions[0]).toContain('Aurelia 2.0 candidate (5e3888dfe6, unreleased)');
    expect(navigation.text).toContain(navigation.cautions[0]);
    expect(navigation.text).toContain('Neither compareTo nor frameworkProfile switches these docs.');
    const query = 'aurelia component template form bind if event router list';
    const zero = await ask<Search>(find, { query, page: { size: 0 } });
    expect(zero.items).toEqual([]);
    expect(zero.patterns).toEqual([]);
    expect(zero.patternPage!.totalRows).toBeGreaterThan(10);
    expect(zero.text).toContain(JSON.stringify(zero.nextCall));
    expect(zero.text).toContain(JSON.stringify(zero.patternCall));
    const first = await ask<Search>(find, zero.nextCall!.arguments);
    for (const { documentPath, sectionAnchor } of first.items) {
      expect(first.text).toContain(JSON.stringify({ documentPath, sectionAnchor }));
    }
    const second = await ask<Search>(find, first.nextCall!.arguments);
    expect(second.page.cursor).toBe(first.page.nextCursor);
    expect(second.patterns).toEqual([]);
    const ranked = [...first.patterns];
    for (const pattern of ranked) expect(first.text).toContain(pattern.patternId);
    expect(first.text).toContain(JSON.stringify(first.patternCall));
    await drain(await ask<Patterns>(find, first.patternCall!.arguments), page => ranked.push(...page.patterns), ranked.length);
    expect(ranked).toEqual(searchAureliaPatternMenuItems(query));
    const all: Patterns['patterns'] = [];
    await drain(await ask<Patterns>(find, { view: 'patterns', page: { size: 0 } }), page => all.push(...page.patterns));
    expect(all).toEqual(listAureliaPatternMenuItems());
    const route = await ask<{ source: { files: unknown[] } }>(read, { patternId: 'router.active-navigation' });
    expect(route.text).toContain('aurelia_map');
    expect(route.text).toContain('aurelia_check');
    expect(route.source.files.length).toBeGreaterThan(0);

    const documentPath = 'developer-guides/cheat-sheet.md';
    const excerpt = await ask<{ outlineCall: Call; truncated: boolean; availableSectionCount: number }>(read, { documentPath });
    expect(excerpt.text).toContain(JSON.stringify(excerpt.outlineCall));
    expect(excerpt.truncated).toBe(true);
    const headings: string[] = [];
    const start = await ask<Outline>(read, { ...excerpt.outlineCall.arguments, page: { size: 0 } });
    await drain(start, page => {
      for (const { sectionAnchor } of page.availableSections) {
        expect(page.text).toContain(JSON.stringify({ documentPath, sectionAnchor }));
        headings.push(sectionAnchor);
      }
    });
    expect(new Set(headings).size).toBe(excerpt.availableSectionCount);
    const duplicate = headings.find(anchor => anchor.startsWith('cheat-sheet~') && anchor !== headings[0]);
    expect(duplicate).toBeDefined();
    const section = await ask<{ sections: { sectionAnchor: string }[] }>(read, { documentPath, sectionAnchor: duplicate });
    expect(section.sections.map(row => row.sectionAnchor)).toEqual([duplicate]);
    for (const [name, args] of [
      [find, { ...first.patternCall!.arguments, query: 'other' }],
      [find, { ...first.nextCall!.arguments, view: 'patterns' }],
      [find, { view: 'patterns', documentPathPrefix: 'templates/' }],
      [read, { ...start.nextCall!.arguments, documentPath: 'templates/value-converters.md' }],
      [read, { documentPath, view: 'outline', sectionAnchor: duplicate }],
      [read, { patternId: 'router.active-navigation', page: { size: 0 } }],
    ] as const) {
      expect((await client.callTool({ name, arguments: args })).isError).toBe(true);
    }
  } finally { await client.close(); }
}, 90_000);
