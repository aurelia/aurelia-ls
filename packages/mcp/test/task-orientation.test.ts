import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { SemanticRuntimeSessionRegistry } from '../src/session-registry.js';
import { AURELIA_TASK_INSTRUCTIONS, registerAureliaTaskOrientation } from '../src/task-orientation.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

const workspaceRoot = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/', import.meta.url));
const projectKey = 'aurelia-aliased-bindable-surfaces';
const sessions = new SemanticRuntimeSessionRegistry();
const server = new McpServer({ name: 'orientation-test', version: '0' }, { instructions: AURELIA_TASK_INSTRUCTIONS });
const client = new Client({ name: 'orientation-reader', version: '0' });

beforeAll(async () => {
  registerAureliaTaskOrientation(server);
  for (const task of aureliaTaskOperations(sessions)) task.register(server);
  const [reader, host] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(reader);
});

afterAll(async () => {
  await client.close();
  await server.close();
  await sessions.disposeAll();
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
  expect(instructions).toContain('absolute workspaceRoot');
  expect(instructions).toContain('zero-based UTF-16');
  const { resources } = await client.listResources();
  const uri = 'aurelia://semantic-runtime/orientation';
  expect(resources).toEqual([expect.objectContaining({ uri, mimeType: 'text/markdown' })]);
  const { contents } = await client.readResource({ uri });
  if (!contents[0] || !('text' in contents[0])) throw new Error('Expected the Aurelia guide as text');
  const guide = contents[0].text;
  expect(guide).toContain('compareCall');
  expect(guide).toContain('templateScope');
  expect(guide).toContain('display-label.bind');
  const { prompts } = await client.listPrompts();
  expect(prompts.map(item => [item.name, item.arguments?.filter(arg => arg.required).map(arg => arg.name)])).toEqual([
    ['aurelia_trace_feature', ['workspaceRoot', 'query']],
    ['aurelia_review_migration', ['workspaceRoot']],
  ]);
  const { tools } = await client.listTools();
  const names = new Set(tools.map(tool => tool.name));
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
  const result = await client.callTool(review.first);
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    value: { result: 'answered', value: {
      projectKey, targets: expect.arrayContaining([expect.objectContaining({ profile: compareTo })]),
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
