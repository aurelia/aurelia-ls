import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AureliaDocsFetchResult, AureliaDocsSearchResult, AureliaPatternExample, AureliaPatternMenuItem } from '@aurelia-ls/patterns';
import { expect, test } from 'vitest';
import { server } from './support/entries.js';

test.each([
  ['aurelia_find_guidance', 'aurelia_read_guidance', []],
  ['aurelia_docs_search', 'aurelia_docs_fetch', ['--expert']],
] as const)('%s and its reader recommend the Aurelia 2 extension, not the guide’s older one', async (find, read, flags) => {
  const client = new Client({ name: 'extension-guidance', version: '1' });
  async function ask<T>(name: string, args: Record<string, unknown>) {
    const reply = await client.callTool({ name, arguments: args }) as CallToolResult;
    expect(reply.isError).not.toBe(true);
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(text + JSON.stringify(reply.structuredContent)).not.toMatch(/AureliaEffect\.aurelia(?!-2)|smartAutocomplete|Install \*\*"Aurelia"\*\*/u);
    return { text, value: reply.structuredContent!.value as T };
  }
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, ...flags] }));
    const search = await ask<AureliaDocsSearchResult>(find, { query: 'VS Code extension' });
    const { documentPath, sectionAnchor, snippet } = search.value.items[0]!;
    expect(documentPath).toBe('getting-started/quick-start-guide/bonus.md');
    expect(sectionAnchor).toBe('installation');
    expect(search.text).toContain(JSON.stringify({ documentPath, sectionAnchor }));
    const docs = await ask<AureliaDocsFetchResult>(read, { documentPath, sectionAnchor });
    const settings = await ask<AureliaDocsFetchResult>(read, { documentPath, sectionAnchor: 'vs-code-settings-for-aurelia' });
    for (const recommendation of [snippet, docs.text, docs.value.sections[0]!.prose, settings.text]) {
      expect(recommendation).toContain('AureliaEffect.aurelia-2');
      expect(recommendation).toContain('Aurelia LS');
    }
    expect(docs.text).toContain('code --install-extension AureliaEffect.aurelia-2');
    expect(settings.text).toContain('not an Aurelia 2 setting');
    if (flags.length) {
      // The expert document excerpt can reach Installation. End the
      // budget exactly where the corrected ID would lose its "-2".
      const { value: { sections } } = await ask<AureliaDocsFetchResult>(read, { documentPath, maxChars: 12000 });
      const begin = sections.findIndex(section => section.sectionAnchor === sectionAnchor);
      expect(begin).toBeGreaterThan(0);
      const before = sections.slice(0, begin).reduce((sum, section) =>
        sum + section.prose.length + section.codeFences.reduce((n, fence) => n + fence.code.length, 0), 0);
      const maxChars = before + sections[begin]!.prose.indexOf('AureliaEffect.aurelia-2') + 'AureliaEffect.aurelia'.length;
      const partial = await ask<AureliaDocsFetchResult>(read, { documentPath, maxChars });
      expect(partial.value.truncated).toBe(true);
      expect(partial.text).toContain('installation');
    }
    const other = await ask<AureliaDocsFetchResult>(read, { documentPath, sectionAnchor: 'eslint' });
    expect(other.text).toContain('code --install-extension dbaeumer.vscode-eslint');
    expect(other.text).not.toContain('AureliaEffect');
  } finally {
    await client.close();
  }
}, 60_000);

test('offline text traverses every selected result and exposes the actual reference material', async () => {
  const client = new Client({ name: 'guidance', version: '1' });
  async function ask<T>(name: string, args: Record<string, unknown> = {}) {
    const reply = await client.callTool({ name, arguments: args }) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    expect(reply.structuredContent!.workspaceRoot).toBeNull();
    return { value: reply.structuredContent!.value as T, text };
  }
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, '--expert'], cwd: path.dirname(server) }));
    const search = await ask<AureliaDocsSearchResult & { nextCall: unknown }>('aurelia_docs_search', { query: 'route parameters' });
    expect(search.value.items.length).toBeGreaterThan(5);
    for (const { documentPath, sectionAnchor } of search.value.items) {
      expect(search.text).toContain(JSON.stringify({ documentPath, sectionAnchor }));
    }
    const next = JSON.parse(search.text.match(/^Next call: (.+)$/m)![1]!);
    expect(next).toEqual(search.value.nextCall);
    const second = await ask<AureliaDocsSearchResult>(next.name, next.arguments);
    expect(second.value.page.cursor).toBe(search.value.page.nextCursor);
    expect(second.value.items[0]).not.toEqual(search.value.items[0]);
    const zero = await ask<AureliaDocsSearchResult>('aurelia_docs_search', { query: 'route parameters', page: { size: 0 } });
    expect(zero.value.items).toHaveLength(0);
    expect(zero.text).toContain(search.value.page.totalRows + ' matches, 0 shown');
    const wrongQuery = await client.callTool({ name: next.name, arguments: { ...next.arguments, query: 'validation' } });
    expect(wrongQuery.isError).toBe(true);
    const selector = JSON.parse(search.text.match(/: (\{"documentPath".+\})$/m)![1]!);
    const docs = await ask<AureliaDocsFetchResult & { source: { revision: string | null } }>('aurelia_docs_fetch', selector);
    expect(docs.text).toContain('Docs source:');
    expect(docs.text).toContain(docs.value.source.revision ?? 'unknown');
    const section = docs.value.sections[0]!;
    expect(section.codeFences.length).toBeGreaterThan(0);
    expect(docs.text).toContain(section.prose);
    for (const fence of section.codeFences) expect(docs.text).toContain(fence.code);
    const partial = await ask<AureliaDocsFetchResult>('aurelia_docs_fetch', {
      documentPath: selector.documentPath, maxChars: 1000,
    });
    expect(partial.value.truncated).toBe(true);
    expect(partial.text).toContain('Partial excerpt');
    const ambiguous = await ask<AureliaDocsSearchResult>('aurelia_docs_search', {
      query: 'unsaved changes steps', documentPathPrefix: 'router/outcome-recipes.md',
    });
    const match = ambiguous.value.items.find(item => item.heading === 'Steps'
      && item.headingPath.some(heading => heading.includes('unsaved changes')))!;
    const exact = await ask<AureliaDocsFetchResult>('aurelia_docs_fetch', {
      documentPath: match.documentPath, sectionAnchor: match.sectionAnchor,
    });
    expect(exact.value.sections[0]!.headingPath).toEqual(match.headingPath);
    expect(exact.text).toContain('unsaved changes');
    const menu = await ask<{ items: AureliaPatternMenuItem[] }>('aurelia_pattern_menu');
    expect(menu.value.items.length).toBeGreaterThan(8);
    for (const item of menu.value.items) expect(menu.text).toContain(item.patternId);
    const example = await ask<AureliaPatternExample>('aurelia_pattern_example', { patternId: 'router.route-parameters' });
    expect(example.value.source.files.length).toBeGreaterThan(4);
    for (const file of example.value.source.files) {
      expect(example.text).toContain(file.path);
      expect(example.text).toContain(file.contents);
    }
    for (const row of example.value.adaptation.assumptions) expect(example.text).toContain(row.summary);
    for (const row of example.value.support.followUp ?? []) expect(example.text).toContain(row.tool);
    expect(example.text).toContain('no project was checked');
  } finally {
    await client.close();
  }
}, 60_000);
