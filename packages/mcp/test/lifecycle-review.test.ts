import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type {
  SemanticNavigationContext, SemanticNavigationParameterProjection, SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { lifecycleFixture } from '../../../scripts/application-histories/lifecycle.mjs';
import { cli, server } from './support/entries.js';
import { linkRoutingFixture } from './support/routing.js';

type Call = { name: string; arguments: Record<string, unknown> };
type Card = {
  navigationContext: SemanticNavigationContext;
  incomingCall: Call;
  nextCall: Call;
};
const result = (read: SemanticNavigationParameterProjection, name = 'itemId') =>
  read.results.find(row => row.key === name)?.values;

test('stdio: the direct template key keeps its binding and reader; a repeat-local and a replaced field do not inherit it', async () => {
  const app = linkRoutingFixture(lifecycleFixture({ includeQuery: true }));
  const scope = { workspaceRoot: app.root, excludedWorkspaceRoots: ['old'] };
  const client = new Client({ name: 'review-read', version: '1' });
  const point = (id: string): Call => ({ name: 'aurelia_explain', arguments: {
    ...scope, filePath: app.at(id).file, offset: app.at(id).start,
  } });
  const ask = async (call: Call) => {
    expect(call.name).toBe('aurelia_explain');
    const reply = await client.callTool(call) as CallToolResult;
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    return { text, ...reply.structuredContent!.value as SemanticRuntimeAnswer<Card> };
  };
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const link = await ask(point('first'));
    const cue = 'If called · itemId · loading params → "42" · fresh routeParams → "99"';
    expect(link.text).toContain(cue);
    expect(link.text.indexOf(cue)).toBeLessThan(link.text.indexOf('Written address'));
    const plainLink = await ask(point('plain'));
    expect(plainLink.text).not.toContain('If called · itemId');
    const key = await ask(point('stored'));
    expect(key.value, key.text).toMatchObject({
      activeSource: { path: 'src/item.html', start: app.at('stored').start },
      navigationContext: { selection: { start: app.at('stored').start },
        reader: { key: 'itemId', incoming: null, read: { method: { start: app.at('reader').start } } } },
      incomingCall: { arguments: { ...scope, projectKey: 'review-queue', view: 'navigation',
        filePath: path.join(app.root, 'src/item.html'), offset: app.at('stored').start } },
    });
    expect(key.page).toBeNull();
    expect(key.text).toContain('Template cursor');
    expect(key.text).toContain('getRouteParameters: src/item.ts@');
    expect(key.text).not.toMatch(/Page:|items\/42|itemId=99/);
    const receiver = await ask(point('stored-receiver'));
    expect(receiver.value, receiver.text).toMatchObject({
      selectedMember: { name: 'routeParams' }, navigationContext: { reader: { key: null, incoming: null } },
      incomingCall: { arguments: { offset: app.at('stored-receiver').start } },
    });
    for (const id of ['shadow', 'shadow-receiver']) {
      const other = await ask(point(id));
      expect(other.value, other.text).not.toHaveProperty('navigationContext');
      expect(other.value).not.toHaveProperty('incomingCall');
      expect(other.value).toMatchObject({ activeSource: { start: app.at(id).start } });
    }
    const follow = key.value.incomingCall;
    const first = await ask({ ...follow, arguments: { ...follow.arguments, page: { size: 1 } } });
    expect(first.value.nextCall.arguments).toMatchObject({ ...scope, offset: app.at('stored').start });
    const incoming = first.value.navigationContext.reader!.incoming!;
    expect(incoming).toHaveLength(1);
    expect(result(incoming[0]!.read)).toMatchObject([{ origin: 'query', value: '99' }]);

    // Same HTML spelling and a usable component property; no reader.
    const file = path.join(app.root, app.at('reader').file);
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, before.replace('resolve(IRouteContext).getRouteParameters()', "{ itemId: 'demo' }"));
    const stale = await ask(first.value.nextCall);
    expect(stale).toMatchObject({ result: 'invalid', value: { nextCall: null } });
    expect(stale.value).not.toHaveProperty('navigationContext');
    const plain = await ask(point('stored'));
    expect(plain.value).toMatchObject({ activeSource: { start: app.at('stored').start } });
    expect(plain.value).not.toHaveProperty('incomingCall');
    expect(plain.value).not.toHaveProperty('navigationContext');
    writeFileSync(file, before);
    expect((await ask(point('stored'))).value.incomingCall).toEqual(follow);
  } finally { await client.close(); app.dispose(); }
}, 150_000);

test('expert CLI: a template binding remains intact beside its reader and the hook keeps its own inputs in a batch', () => {
  const app = linkRoutingFixture(lifecycleFixture({ includeQuery: false }));
  try {
    const at = (id: string) => ({ filePath: app.at(id).file, ...app.at(id).position });
    const scope = { workspaceRoot: app.root };
    const queries = [
      { kind: 'template-cursor-info', cursor: at('stored') },
      { kind: 'navigation-context', cursor: at('stored'), includeIncoming: true },
      { kind: 'navigation-context', cursor: at('loaded'), includeIncoming: true },
      { kind: 'template-cursor-info', cursor: at('shadow') },
    ];
    const requests = [
      { name: 'template-cursor-info', arguments: { ...scope, cursor: at('stored') } },
      { name: 'app-query-batch', arguments: { ...scope, queries } },
    ];
    const [single, batch] = execFileSync(process.execPath, [cli, '--expert', '--jsonl'], {
      encoding: 'utf8', windowsHide: true, input: requests.map(row => JSON.stringify(row) + '\n').join(''),
    }).trim().split('\n').map(line => JSON.parse(line).value);
    expect(single.value).toMatchObject({
      activeSource: { start: app.at('stored').start },
      navigationContext: { reader: { key: 'itemId', incoming: null, read: { label: 'routeParams' } } },
    });
    expect(single.value.displayText).toContain('Template cursor');
    expect(single.value.displayText).toContain('queryKind=navigation-context');
    const [binding, stored, loaded, local] = batch.value.rows;
    expect(binding.answer.value).toEqual(single.value);
    expect(local.answer.value).not.toHaveProperty('navigationContext');
    expect(stored.answer.value.reader.read).toMatchObject({ label: 'routeParams', mergeStrategy: 'child-first' });
    expect(loaded.answer.value.reader.read).toMatchObject({ hook: 'loading', channel: 'params' });
    for (const row of [stored, loaded]) {
      const first = row.answer.value.reader.incoming[0].read;
      expect(first.includesQuery).toBe(false);
      expect(result(first)).toMatchObject([{ origin: 'path', value: '42' }]);
    }
    expect(loaded.answer.value.displayText).toContain('if called');
    expect(loaded.answer.value.displayText).not.toContain('getRouteParameters:');
  } finally { app.dispose(); }
}, 120_000);

test('JavaScript CLI: a hook, next node and fresh helper can disagree at the same link, even inside loading', () => {
  const app = linkRoutingFixture(lifecycleFixture({ language: 'js', nested: true }));
  try {
    const ids = ['first', 'loaded', 'next', 'ref', 'fresh', 'stored', 'queue', 'shadow'];
    const requests = ids.map(id => {
      const { file, position } = app.at(id);
      return { name: 'explain', arguments: { workspaceRoot: app.root, filePath: file, ...position } };
    });
    const replies = execFileSync(process.execPath, [cli, '--jsonl'], {
      encoding: 'utf8', windowsHide: true, input: requests.map(row => JSON.stringify(row) + '\n').join(''),
    }).trim().split('\n').map(line => JSON.parse(line).value as SemanticRuntimeAnswer<Card>);
    const card = (id: string) => replies[ids.indexOf(id)]!.value;
    const first = card('first').navigationContext.rows[0]!.parameters!.reads;
    const params = first.find(row => row.channel === 'params')!;
    const node = first.find(row => row.channel === 'next.params')!;
    expect(params).toMatchObject({ hook: 'loading', mergeStrategy: 'local', includesQuery: true });
    expect(result(params)).toMatchObject([{ origin: 'path', value: '42' }]);
    expect(result(params, 'ref')).toMatchObject([{ origin: 'query', value: 'nav' }]);
    expect(result(node)).toMatchObject([{ origin: 'path', value: '42' }]);
    expect(node.includesQuery).toBe(false);
    for (const id of ['loaded', 'next', 'ref']) {
      const reader = card(id).navigationContext.reader!;
      expect(reader).toMatchObject({ key: id === 'ref' ? 'ref' : 'itemId', incoming: null,
        read: { hook: 'loading', channel: id === 'next' ? 'next.params' : 'params' } });
    }
    for (const id of ['reader', 'fresh']) {
      const helper = first.find(row => row.method?.start === app.at(id).start)!;
      expect(helper).not.toHaveProperty('hook');
      expect(result(helper)).toMatchObject([{ origin: 'query', value: '99' }]);
    }
    expect(card('stored').navigationContext.reader?.read.method?.start).toBe(app.at('reader').start);
    expect(card('shadow')).not.toHaveProperty('navigationContext');
    const queue = card('queue').navigationContext.rows[0]!.parameters!.reads;
    expect(result(queue.find(read => read.channel === 'params')!)).toEqual([]);
    expect(result(queue.find(read => read.method?.start === app.at('fresh').start)!))
      .toMatchObject([{ origin: 'path', value: '46' }]);
  } finally { app.dispose(); }
}, 120_000);
