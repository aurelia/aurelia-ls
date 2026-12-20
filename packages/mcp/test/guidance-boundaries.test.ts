import { expect, test } from 'vitest';
import { listAureliaPatternMenuItems } from '@aurelia-ls/patterns';
import { guidanceTasks } from '../src/tasks/guidance.js';

const [find, read] = guidanceTasks();
type Call = { name: string; arguments: Record<string, unknown> };
interface Result {
  query?: string;
  page: { cursor: string | null; totalRows: number; returnedRows: number; nextCursor: string | null };
  patterns: { patternId: string }[];
  items: { documentPath: string; sectionAnchor: string; title: string }[];
  availableSections: { sectionAnchor: string }[];
  sections: { prose: string; codeFences: { code: string }[] }[];
  patternPage: object | null;
  nextCall: Call | null;
  patternCall: Call | null;
  outlineCall: Call | null;
}
async function request(tool: typeof find, args: object) {
  const reply = await tool!.invoke(args);
  const text = reply.content.flatMap(item => item.type === 'text' ? item.text : []).join('\n');
  expect(reply.structuredContent).toMatchObject({ workspaceRoot: null, workspaceDescriptor: null, tool: tool!.name });
  const result = reply.structuredContent.value as Result;
  for (const call of [result.nextCall, result.patternCall, result.outlineCall]) {
    if (call) expect(text).toContain(JSON.stringify(call));
  }
  return { text, ...result };
}

test('Pattern-only pages preserve order, scope and choices through the last page', async () => {
  const full = listAureliaPatternMenuItems();
  const names: string[] = [];
  let page = await request(find, { view: 'patterns', page: { size: 0 } });
  expect(page.patterns).toEqual([]);
  expect(page.page.totalRows).toBe(full.length);
  const first = page.nextCall!;
  await expect(request(find, { ...first.arguments, query: 'route' })).rejects.toThrow(/cursor/);
  while (page.nextCall) {
    const next = page.nextCall;
    expect(next.name).toBe('aurelia_find_guidance');
    const cursor = page.page.nextCursor;
    page = await request(find, next.arguments);
    expect(page.page.cursor).toBe(cursor);
    expect(page.patterns.length).toBeGreaterThan(0);
    for (const row of page.patterns) {
      expect(page.text).toContain(row.patternId);
      expect(names).not.toContain(row.patternId);
      names.push(row.patternId);
    }
  }
  expect(names).toEqual(full.map(row => row.patternId));
  const route = await request(read, { patternId: 'router.active-navigation' });
  expect(route.text).toContain('aurelia_map');
  expect(route.text).toContain('aurelia_check');
  expect(route.text).not.toContain('aurelia_router_overview');
  const absent = await request(find, { view: 'patterns', query: 'absent-selector-001' });
  expect(absent).toMatchObject({ patterns: [], nextCall: null, page: { totalRows: 0 } });
});

test('scoped docs, global Patterns and section outlines cannot exchange cursors', async () => {
  const query = 'binding';
  const zero = await request(find, { query, page: { size: 0 } });
  expect(zero.items).toEqual([]);
  expect(zero.patterns).toEqual([]);
  const first = await request(find, zero.nextCall!.arguments);
  expect(first.items.length).toBeGreaterThan(0);
  expect(first.patternPage).not.toBeNull();
  const docs = await request(find, first.nextCall!.arguments);
  expect(docs.patternPage).toBeNull();
  for (const item of [...first.items, ...docs.items]) {
    expect(first.text + docs.text).toContain(JSON.stringify({ documentPath: item.documentPath, sectionAnchor: item.sectionAnchor }));
    expect(item.documentPath).not.toBe('AGENTS.md');
  }
  const exact = await request(find, { query, documentPathPrefix: 'templates/', page: { size: 200 } });
  expect(exact.patternPage).toBeNull();
  expect(exact.items).toHaveLength(6);
  expect(exact.items.every(row => row.documentPath.startsWith('templates/'))).toBe(true);
  await expect(request(find, { ...first.nextCall!.arguments, documentPathPrefix: 'templates/' })).rejects.toThrow(/cursor/);
  await expect(request(find, { ...first.nextCall!.arguments, view: 'patterns' })).rejects.toThrow(/cursor/);

  const documentPath = 'developer-guides/cheat-sheet.md';
  const excerpt = await request(read, { documentPath });
  const outline = await request(read, { ...excerpt.outlineCall!.arguments, page: { size: 0 } });
  expect(outline.availableSections).toEqual([]);
  const next = await request(read, outline.nextCall!.arguments);
  expect(next.availableSections).toHaveLength(8);
  expect(next.text).toContain(next.availableSections[7]!.sectionAnchor);
  await expect(request(read, { ...outline.nextCall!.arguments, documentPath: 'templates/forms.md' })).rejects.toThrow(/cursor/);
  await expect(request(read, { ...outline.nextCall!.arguments, page: first.nextCall!.arguments.page })).rejects.toThrow(/cursor/);
  const noHits = await request(find, { query: 'nonexistent_reading_914298', page: { size: 0 } });
  expect(noHits).toMatchObject({ items: [], nextCall: null, page: { totalRows: 0 } });
});

test('a tiny requested excerpt cannot imply delivery of the full section or clip into obsolete install advice', async () => {
  const article = { documentPath: 'templates/forms.md', sectionAnchor: 'real-time-validation-feedback' };
  const brief = await request(read, { ...article, maxChars: 1 });
  expect(brief).toMatchObject({ maxChars: 1, truncated: true });
  const units = brief.sections.reduce((n, section) =>
    n + section.prose.length + section.codeFences.reduce((sum, code) => sum + code.code.length, 0), 0);
  expect(units).toBeLessThanOrEqual(1);
  expect(brief.text).toContain('Truncated');
  const full = await request(read, { ...article, maxChars: 15000 });
  expect(full).toMatchObject({ maxChars: 12000, truncated: false });
  expect(full.text).toContain('validation');
  const quick = { documentPath: 'getting-started/quick-start-guide/bonus.md', sectionAnchor: 'installation' };
  const install = await request(read, quick);
  const prefix = 'code --install-extension AureliaEffect.aurelia';
  const prose = install.sections[0]!.prose;
  expect(prose).toContain(prefix + '-2');
  const cut = await request(read, { ...quick, maxChars: prose.indexOf(prefix) + prefix.length });
  expect(cut).toMatchObject({ truncated: true, sections: [] });
  expect(cut.text).not.toContain(prefix);
  await expect(request(read, { documentPath: 'AGENTS.md' })).rejects.toThrow(/aurelia_find_guidance/);
});

test('invalid guidance requests name only supported paths and do not silently choose another surface', async () => {
  for (const [tool, args, reason] of [
    [find, {}, /Supply query/],
    [find, { view: 'patterns', documentPathPrefix: 'templates/' }, /documentPathPrefix/],
    [read, {}, /patternId or documentPath/],
    [read, { patternId: 'missing-example' }, /aurelia_find_guidance/],
    [read, { patternId: 'x', documentPath: 'router/navigating.md' }, /only patternId/],
    [read, { patternId: 'x', page: { size: 0 } }, /only patternId/],
    [read, { documentPath: 'missing', view: 'outline', maxChars: 1 }, /Omit sectionAnchor/],
    [read, { documentPath: 'missing', page: { size: 0 } }, /view=outline/],
    [read, { documentPath: 'missing' }, /aurelia_find_guidance/],
  ] as const) {
    await expect(request(tool, args)).rejects.toThrow(reason);
  }
});
