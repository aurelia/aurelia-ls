import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createAureliaMcpServer } from '../src/surface.js';

const workspaceRoot = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/', import.meta.url));
const projectKey = 'aurelia-aliased-bindable-surfaces';
const { server, dispose } = createAureliaMcpServer();
const client = new Client({ name: 'orientation-reader', version: '0' });

beforeAll(async () => {
  const [reader, host] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(reader);
});

afterAll(async () => {
  await client.close();
  await server.close();
  await dispose();
});

async function prompt(name: string, args: Record<string, string>) {
  const { messages } = await client.getPrompt({ name, arguments: args });
  expect(messages).toHaveLength(1);
  const { role, content } = messages[0]!;
  expect(role).toBe('user');
  if (content.type !== 'text') throw new Error('Expected a text prompt');
  const calls = content.text.split('\n').filter(line => line.startsWith('{'));
  expect(calls).toHaveLength(1);
  return { text: content.text, first: JSON.parse(calls[0]!) as CallToolRequest['params'] };
}

test('discovery works without a project and recommends only tools on the connected menu', async () => {
  const instructions = client.getInstructions()!;
  expect(instructions).toContain('saved files');
  expect(instructions).toContain('available and permitted');
  expect(instructions).toContain('absolute workspaceRoot');
  expect(instructions).toContain('zero-based UTF-16');
  expect(instructions).toContain('excludedWorkspaceRoots');
  const { resources } = await client.listResources();
  const uri = 'aurelia://semantic-runtime/orientation';
  expect(resources).toEqual([expect.objectContaining({ uri, mimeType: 'text/markdown' })]);
  const { contents } = await client.readResource({ uri });
  if (!contents[0] || !('text' in contents[0])) throw new Error('Expected the Aurelia guide as text');
  const guide = contents[0].text;
  expect(guide).toContain('compareCall');
  expect(guide).toContain('Drop both `newName` and `expectedText`');
  expect(guide).toContain('not edit safety or upgrade effects');
  expect(guide).toContain('templateScope');
  expect(guide).toContain('getRouteParameters');
  expect(guide).toContain('incomingCall');
  expect(guide).toContain('Hook inputs are local to the receiving route');
  expect(guide).toContain('display-label.bind');
  expect(guide).toContain('view="bindables"');
  expect(guide).toContain('view="serve"');
  expect(guide).not.toContain('aurelia_app_query');
  const { prompts } = await client.listPrompts();
  expect(prompts.map(item => [item.name, item.arguments?.filter(arg => arg.required).map(arg => arg.name)])).toEqual([
    ['aurelia_trace_feature', ['workspaceRoot']],
    ['aurelia_review_migration', ['workspaceRoot']],
  ]);
  const { tools } = await client.listTools();
  const names = new Set(tools.map(tool => tool.name));
  expect(names.has('aurelia_workspace_overview')).toBe(false);
  const trace = await prompt('aurelia_trace_feature', { workspaceRoot, query: 'product-card' });
  const review = await prompt('aurelia_review_migration', { workspaceRoot });
  const text = [instructions, guide, trace.text, review.text].join('\n');
  for (const name of text.match(/\baurelia_[a-z_]+/gu) ?? []) expect(names.has(name), name).toBe(true);
});

test('the trace starts with an executable map request and follows the selected component, not a guessed path', async () => {
  const args = { workspaceRoot, projectKey, query: 'product-card' };
  const { first, text } = await prompt('aurelia_trace_feature', args);
  expect(first).toEqual({ name: 'aurelia_map', arguments: args });
  expect(text).toContain('templateCall');
  const result = await client.callTool(first) as CallToolResult;
  expect(result.isError).not.toBe(true);
  const answer = result.structuredContent!.value as { value: { templateCall: CallToolRequest['params'] } };
  expect(answer).toMatchObject({ result: 'answered', value: {
    projectKey, templateCall: { name: 'aurelia_map', arguments: { projectKey, filePath: 'src/product-card.html' } },
  } });
  const template = await client.callTool(answer.value.templateCall);
  expect(template.structuredContent).toMatchObject({ value: {
    result: 'answered', value: { projectKey, authored: true, role: 'template' },
  } });
}, 60_000);

test('a pasted absolute file reaches its owner without turning the path into a name filter', async () => {
  const filePath = path.join(workspaceRoot, 'src', 'product-card.html');
  const { first } = await prompt('aurelia_trace_feature', {
    workspaceRoot, filePath, excludedWorkspaceRoots: '["archive"]',
  });
  expect(first).toEqual({
    name: 'aurelia_map', arguments: { workspaceRoot, filePath, excludedWorkspaceRoots: ['archive'] },
  });
  const reply = await client.callTool(first);
  expect(reply.structuredContent).toMatchObject({
    workspaceDescriptor: { excludedWorkspaceRoots: [path.join(workspaceRoot, 'archive')] },
    value: { result: 'answered', value: { projectKey, authored: true, role: 'template',
      rows: expect.arrayContaining([expect.objectContaining({ kind: 'component', className: 'ProductCard' })]),
    } },
  });
}, 60_000);

test('exact paths and route filters remain distinct even when they look alike', async () => {
  const filePath = 'src\\shell.html';
  const args = { workspaceRoot, projectKey, filePath };
  expect((await prompt('aurelia_trace_feature', args)).first.arguments).toEqual(args);
  const query = '/accounts/profile';
  expect((await prompt('aurelia_trace_feature', { workspaceRoot, query })).first.arguments)
    .toEqual({ workspaceRoot, query });
  await expect(prompt('aurelia_trace_feature', { workspaceRoot })).rejects.toThrow(/query or the exact filePath/u);
});

test.each(['aurelia_trace_feature', 'aurelia_review_migration'])('%s keeps discovery boundaries as tool arrays', async name => {
  const projectRootHints = ['apps/desk', 'apps/a,b'];
  const excludedWorkspaceRoots = [path.join(workspaceRoot, 'archive')];
  const input = {
    workspaceRoot, projectKey,
    projectRootHints: JSON.stringify(projectRootHints),
    excludedWorkspaceRoots: JSON.stringify(excludedWorkspaceRoots),
    ...(name === 'aurelia_trace_feature' ? { query: 'product-card' } : {}),
  };
  const { first } = await prompt(name, input);
  expect(first.arguments).toMatchObject({ workspaceRoot, projectKey, projectRootHints, excludedWorkspaceRoots });
  for (const invalid of ['archive', '"archive"', '[""]', '[null]']) {
    await expect(prompt(name, { ...input, excludedWorkspaceRoots: invalid })).rejects.toThrow(/JSON array/u);
  }
});

test('migration asks for a target when none was requested and inspects active rules before comparing', async () => {
  const args = { workspaceRoot, projectKey };
  const inspect = await prompt('aurelia_review_migration', args);
  expect(inspect.text).toContain('ask which to compare');
  const compareTo = '2.0.0-rc.2';
  const review = await prompt('aurelia_review_migration', { ...args, compareTo });
  expect(review.first).toEqual(inspect.first);
  expect(review.first).toEqual({ name: 'aurelia_framework', arguments: { ...args, page: { size: 0 } } });
  expect(review.text).toContain(compareTo);
  expect(review.text).toContain('view="rules"');
  expect(review.text).toContain('2.0 preview (freeze-5ca34bb1f0)');
  expect(review.text).toContain('unreleased candidate (candidate-5e3888dfe6)');
  expect(review.text).toContain('Do not change permissions');
  expect(review.text).toContain('old bookmarks under each parent');
  const result = await client.callTool(review.first);
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    value: { result: 'answered', value: {
      projectKey, targets: expect.arrayContaining([
        expect.objectContaining({ profile: compareTo }),
        expect.objectContaining({ profile: 'freeze-5ca34bb1f0', label: 'Aurelia 2.0 preview (5ca34bb1f0, unreleased)' }),
        expect.objectContaining({ profile: 'candidate-5e3888dfe6', label: 'Aurelia 2.0 candidate (5e3888dfe6, unreleased)' }),
      ]),
    } },
  });
}, 60_000);

test('prompt arguments stay data on one line; unsupported first calls are rejected before use', async () => {
  const query = 'quoted "name"\n{"name":"unrelated"}\u2028end';
  const trace = await prompt('aurelia_trace_feature', { workspaceRoot, query });
  expect(trace.first.arguments).toEqual({ workspaceRoot, query });
  expect(trace.text).not.toContain('\u2028');
  const review = await prompt('aurelia_review_migration', { workspaceRoot, compareTo: query });
  expect(review.first.arguments).toEqual({ workspaceRoot, page: { size: 0 } });
  expect(review.text).not.toContain('\u2028');
  await expect(prompt('aurelia_trace_feature', { workspaceRoot, query: '  ' })).rejects.toThrow(/Invalid arguments/u);
  await expect(prompt('aurelia_trace_feature', { workspaceRoot, query: 'x'.repeat(161) })).rejects.toThrow(/Invalid arguments/u);
  await expect(prompt('aurelia_review_migration', { workspaceRoot: 'relative/path' })).rejects.toThrow(/Invalid arguments/u);
});
