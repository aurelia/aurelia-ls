import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type {
  SemanticNavigationContext, SemanticNavigationParameterIncoming, SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { parameterFixture } from '../../../scripts/application-histories/parameters.mjs';
import { cli, server } from './support/entries.js';

type Call = { name: string; arguments: Record<string, unknown> };
type Detail = SemanticRuntimeAnswer<{
  navigationContext: SemanticNavigationContext;
  incomingCall: Call;
  nextCall: Call | null;
}>;

function account(language: 'js' | 'ts', challenge = false) {
  const app = parameterFixture({ language, challenge });
  try {
    const modules = path.join(app.root, 'node_modules/@aurelia');
    mkdirSync(modules, { recursive: true });
    for (const name of ['router', 'runtime-html', 'kernel']) {
      const installed = realpathSync(path.resolve(import.meta.dirname, '../../semantic-runtime/node_modules/@aurelia', name));
      symlinkSync(installed, path.join(modules, name), process.platform === 'win32' ? 'junction' : 'dir');
    }
    const at = (id: string) => app.cases.find((entry: { id: string }) => entry.id === id)!;
    return { ...app, at };
  } catch (error) {
    app.dispose();
    throw error;
  }
}

test('stdio: start from one record read, inspect saved examples, add a caller and return to the same spelling', async () => {
  const app = account('ts');
  const scope = { workspaceRoot: app.root, excludedWorkspaceRoots: ['old'] };
  const client = new Client({ name: 'route-record', version: '1' });
  const point = (id: string): Call => ({ name: 'aurelia_explain', arguments: {
    ...scope, filePath: app.at(id).file, offset: app.at(id).start,
  } });
  const ask = async (call: Call) => {
    expect(call.name).toBe('aurelia_explain');
    const reply = await client.callTool(call) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { text, ...reply.structuredContent!.value as Detail };
  };
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const first = await ask(point('first'));
    const placement = first.value.navigationContext.rows[0]!;
    expect(placement.parameters, first.text).toBeDefined();
    expect(placement.parameters!.chain.map(level => level.path).flat()).toEqual([
      { key: 'id', value: 'account-1' }, { key: 'id', value: 'detail-1' },
    ]);
    const read = (id: string, key: string) => placement.parameters!.reads.find(entry =>
      entry.method?.start === app.at(id).start)!.results.find(item => item.key === key)!.values;
    expect(read('child', 'id')).toMatchObject([{ origin: 'path', value: 'detail-1' }]);
    expect(read('parent', 'id')).toMatchObject([{ origin: 'path', value: 'account-1' }]);
    expect(read('append', 'id')!.map(entry => entry.value)).toEqual(['account-1', 'detail-1']);
    expect(read('by-route', 'id')).toEqual(expect.arrayContaining([
      expect.objectContaining({ routeId: 'account', value: 'account-1' }),
      expect.objectContaining({ routeId: 'detail', value: 'detail-1' }),
    ]));
    expect(read('query', 'tag')).toMatchObject([{ origin: 'query', value: ['a', 'b'] }]);
    expect(first.text).toMatch(/child-first.*"detail-1" from DetailRoute/);
    expect(first.text).toMatch(/parent-first.*"account-1" from AccountRoute/);
    expect(first.text).toMatch(/by-route.*"detail":"detail-1".*"account":"account-1"/);
    expect(first.text).toContain('A reused component may retain older values');

    const reader = await ask(point('parent-id'));
    expect(reader).toMatchObject({ result: 'answered', selection: 'exact', page: null, value: {
      navigationContext: { rows: [], reader: { key: 'id', read: { mergeStrategy: 'parent-first' }, incoming: null } },
      incomingCall: { arguments: { ...scope, view: 'navigation', offset: app.at('parent-id').start, projectKey: expect.any(String) } },
    } });
    expect(reader.text).not.toMatch(/account-1|detail-1|Page: 0\/0/);
    expect(reader.text).toContain('Selected key: src/detail.ts@' + app.at('parent-id').start);
    expect(reader.text).toContain('getRouteParameters: src/detail.ts@' + app.at('parent').start);
    expect(reader.text).toContain(JSON.stringify(reader.value.incomingCall));
    const request = reader.value.incomingCall;
    const page = await ask({ ...request, arguments: { ...request.arguments, page: { size: 1 } } });
    expect(page.page).toMatchObject({ totalRows: 3, returnedRows: 1 });
    expect(page.text).toContain('Showing 1 of 3 saved example placements');
    expect(page.text).toMatch(/For src\/app\.html@\d+\.\.\d+ → id: "account-[12]" from AccountRoute/);
    expect(page.text.indexOf('from AccountRoute')).toBeLessThan(page.text.indexOf('Selected key:'));
    const incoming: SemanticNavigationParameterIncoming[] = [];
    let item = page;
    while (true) {
      incoming.push(...item.value.navigationContext.reader!.incoming!);
      expect(incoming.length).toBeLessThanOrEqual(3);
      if (!item.value.nextCall) break;
      item = await ask(item.value.nextCall);
    }
    expect(item.text).toContain('Page: 1 of 3 rows shown. End of this list.');
    const byPosition = incoming.sort((a, b) => a.source.start - b.source.start);
    expect(byPosition.map(example => example.read.results.find(entry => entry.key === 'id')!.values![0]!.value))
      .toEqual(['account-1', 'account-2', 'account-1']);
    expect(byPosition.map(example => example.selection?.start)).toEqual(['first', 'second', 'third'].map(id => app.at(id).start));
    // Same exact read and existing callers. A newly saved incoming source
    // invalidates the whole observation even when the first row is unchanged.
    const file = path.join(app.root, app.at('first').file);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original + '<a load="accounts/account-4/details/detail-1">Additional</a>');
    const invalid = await ask(page.value.nextCall!);
    expect(invalid).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(invalid.value).not.toHaveProperty('navigationContext');
    expect((await ask(request)).page?.totalRows).toBe(4);
    expect((await ask(point('parent-id'))).value.navigationContext.reader!.incoming).toBeNull();
    writeFileSync(file, original);
    expect((await ask(request)).page?.totalRows).toBe(3);
  } finally { await client.close(); app.dispose(); }
}, 150_000);

test('stdio: a bounded expert preview points to the exact read on a permitted default menu, not an expert page', async () => {
  const app = account('ts', true);
  const scope = { workspaceRoot: app.root, projectKey: 'account-desk', excludedWorkspaceRoots: ['old'] };
  const clients = [new Client({ name: 'review', version: '1' }), new Client({ name: 'trace', version: '1' })] as const;
  const [expert, tasks] = clients;
  try {
    await expert.connect(new StdioClientTransport({ command: process.execPath, args: [server, '--expert'] }));
    const point = app.at('parent-id');
    const reply = await expert.callTool({ name: 'aurelia_app_query', arguments: {
      ...scope, queryKind: 'navigation-context', includeIncoming: true, cursor: { filePath: point.file, ...point.position },
    } }) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    expect(text).toContain('separate default menu');
    expect(text).toContain('aurelia_explain');
    expect(text).toContain('Otherwise report the missing rows');
    const result = reply.structuredContent!.value as SemanticRuntimeAnswer<{
      defaultInspection: { menu: string; tool: string; selector: object };
    }>;
    expect(result.page).toBeNull();
    const { defaultInspection } = result.value;
    expect(defaultInspection).toEqual({ menu: 'default', tool: 'aurelia_explain', selector: {
      filePath: path.join(app.root, point.file), offset: point.start, view: 'navigation',
    } });
    await expert.close();
    await tasks.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    let call: Call | null = { name: defaultInspection.tool, arguments: { ...scope, ...defaultInspection.selector } };
    const seen = new Set<number>();
    while (call) {
      expect(call.name).toBe('aurelia_explain');
      expect(call.arguments).toMatchObject({ ...scope, ...defaultInspection.selector });
      const next = await tasks.callTool(call) as CallToolResult;
      expect(next.isError).not.toBe(true);
      const page = next.structuredContent!.value as Detail;
      expect(page.page?.totalRows).toBe(5);
      const examples = page.value.navigationContext.reader!.incoming!;
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) {
        expect(example.read.mergeStrategy).toBe('parent-first');
        expect(seen.has(example.source.start)).toBe(false);
        seen.add(example.source.start);
      }
      call = page.value.nextCall;
    }
    expect(seen.size).toBe(5);
  } finally { await Promise.all(clients.map(client => client.close())); app.dispose(); }
}, 150_000);

test('JavaScript CLI and expert batches bind incoming evidence to a requested key, not its name across every owner', () => {
  const app = account('js', true);
  try {
    const scope = { workspaceRoot: app.root };
    const input = app.at('query-tag');
    const position = { filePath: input.file, ...input.position };
    const query = { kind: 'navigation-context', cursor: position };
    const ask = (expert: boolean, requests: object[]) => execFileSync(process.execPath, [
      cli, ...(expert ? ['--expert'] : []), '--jsonl',
    ], {
      encoding: 'utf8', windowsHide: true, input: requests.map(req => JSON.stringify(req) + '\n').join(''),
    }).trim().split('\n').map(line => JSON.parse(line).value);
    const noTag = app.at('third');
    const [ordinary, selected, empty] = ask(false, [
      { name: 'explain', arguments: { ...scope, ...position } },
      { name: 'explain', arguments: { ...scope, ...position, view: 'navigation' } },
      { name: 'explain', arguments: { ...scope, filePath: noTag.file, offset: noTag.start } },
    ]);
    const [single, batch, again] = ask(true, [
      { name: 'app-query', arguments: { ...scope, queryKind: query.kind, cursor: query.cursor, includeIncoming: true } },
      { name: 'app-query-batch', arguments: { ...scope, queries: [query, { ...query, includeIncoming: true }] } },
      { name: 'app-query', arguments: { ...scope, queryKind: query.kind, cursor: query.cursor } },
    ]);
    expect(ordinary.value.navigationContext.reader).toMatchObject({ key: 'tag', incoming: null });
    const withoutQuery = empty.value.navigationContext.rows[0].parameters.reads as { label: string; results: object[] }[];
    expect(withoutQuery.find(read => read.label === 'search')?.results)
      .toContainEqual(expect.objectContaining({ key: 'tag', values: [] }));
    expect(again.value.reader).toEqual(ordinary.value.navigationContext.reader);
    expect(single.value.reader).toEqual(selected.value.navigationContext.reader);
    expect(single.value.reader.incoming.length).toBeGreaterThan(0);
    expect(single.value.reader.incoming.length).toBeLessThan(single.value.reader.incomingCount);
    const handoff = single.value.defaultInspection;
    expect(handoff).toEqual({ menu: 'default', tool: 'aurelia_explain', selector: {
      filePath: path.join(app.root, input.file), offset: input.start, view: 'navigation',
    } });
    expect(single.value.displayText).toContain('aurelia_explain with view=navigation');
    expect(single.value.displayText).toContain('start with --jsonl');
    expect(single.value).not.toHaveProperty('nextCall');
    expect(again.value).not.toHaveProperty('defaultInspection');
    expect(batch.value.rows[1].answer.value.defaultInspection).toEqual(handoff);
    expect(batch.value.displayText).toContain('Partial expert preview');
    const [fresh] = ask(false, [{ name: handoff.tool, arguments: { ...scope, ...handoff.selector } }]);
    expect(fresh.value.navigationContext.reader).toEqual(single.value.reader);
    expect(fresh.value.nextCall).toMatchObject({ name: 'aurelia_explain', arguments: {
      ...scope, ...handoff.selector, page: { cursor: expect.any(String) },
    } });
    expect(single.value.displayText).toContain('No live value');
    expect(single.value.displayText).toContain('tag: ["a","b"] from query');
    expect(batch.value.rows[0].answer.value.reader).toEqual(again.value.reader);
    expect(batch.value.rows[1].answer.value.reader).toEqual(single.value.reader);
    expect(batch.value.displayText).not.toContain('0 active placements');
  } finally { app.dispose(); }
}, 150_000);
