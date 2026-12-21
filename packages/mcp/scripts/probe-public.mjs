import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

// A consumer-side contract: don't derive the expected menu from the producer.
const tasks = [
  'aurelia_map', 'aurelia_check', 'aurelia_explain', 'aurelia_rename',
  'aurelia_framework', 'aurelia_migration', 'aurelia_find_guidance', 'aurelia_read_guidance',
];
const orientation = 'aurelia://semantic-runtime/orientation';
const prompts = [
  ['aurelia_trace_feature', { query: 'app' }, 'aurelia_map'],
  ['aurelia_review_migration', {}, 'aurelia_framework'],
];

export async function withServer(launch, mode, operation) {
  const { entry, bin, cwd, version } = launch;
  const require = createRequire(entry);
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'au-mcp-distribution-probe', version: '1' });
  assert(['default', 'bin', 'expert'].includes(mode));
  const failures = [];
  client.onerror = error => failures.push(error.message);
  try {
    await client.connect(new StdioClientTransport({
      command: mode === 'bin' ? bin : process.execPath,
      args: mode === 'bin' ? [] : mode === 'expert' ? [entry, '--expert'] : [entry],
      env: { PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter) },
      cwd,
    }));
    assert.equal(client.getServerVersion()?.name, 'au-mcp');
    assert.equal(client.getServerVersion()?.version, version);
    const result = await operation(client);
    assert.deepEqual(failures, [], 'Unexpected stdio errors: ' + failures.join('; '));
    return result;
  } finally {
    await client.close();
  }
}

export async function invoke(client, name, args) {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  const text = reply.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  assert(!reply.isError, name + ': ' + text);
  assert(text.trim(), name + ' returned no human-readable answer');
  assert.equal(reply.structuredContent?.tool, name);
  return { text, answer: reply.structuredContent.value };
}

export async function task(client, name, args) {
  const { text, answer } = await invoke(client, name, args);
  assert.equal(answer?.result, 'answered', text);
  return answer;
}

export async function probeDefault(client, workspaceRoot) {
  const { tools, nextCursor } = await client.listTools();
  assert.equal(nextCursor, undefined);
  assert.deepEqual(tools.map(t => t.name).sort(), [...tasks].sort(), 'Unexpected default tool surface');
  const instructions = client.getInstructions();
  assert.match(instructions, /\baurelia_map\b/);
  for (const name of instructions.match(/\baurelia_\w+/g)) {
    assert(tasks.includes(name), 'Startup directs the client to an unavailable tool: ' + name);
  }
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    if (!tool.name.endsWith('_guidance')) assert(tool.inputSchema.required.includes('workspaceRoot'), tool.name);
  }

  // Hidden fallback would invalidate both discovery and explicit mode selection.
  const refused = await client.callTool({ name: 'aurelia_pattern_menu', arguments: {} });
  assert.equal(refused.isError, true, 'An expert-only call succeeded in default mode');
  assert.match(refused.content[0].text, /not found|unknown tool/i);

  assert.deepEqual((await client.listResources()).resources.map(r => r.uri), [orientation]);
  const { contents } = await client.readResource({ uri: orientation });
  assert.equal(contents[0].mimeType, 'text/markdown');
  assert.match(contents[0].text, /aurelia_map/);
  const names = (await client.listPrompts()).prompts.map(p => p.name);
  assert.deepEqual(names.sort(), prompts.map(([name]) => name).sort());
  for (const [name, args, tool] of prompts) {
    const prompt = await client.getPrompt({ name, arguments: { workspaceRoot, ...args } });
    assert(prompt.messages.some(m => m.content.type === 'text' && m.content.text.includes(tool)), name);
  }
  return { tools: tools.map(t => t.name), prompts: names, orientation };
}

export async function probeGuidance(client, docs, launch) {
  const find = async query => (await invoke(client, 'aurelia_find_guidance', { query, page: { size: 5 } })).answer;
  const read = async args => (await invoke(client, 'aurelia_read_guidance', args)).answer;
  const result = await find('route parameters loading');
  if (docs) assert.deepEqual(result.source, { kind: 'bundled', revision: docs.revision });
  const item = result.items.find(i => i.documentPath === 'router/route-parameters.md');
  assert(item?.sectionAnchor, 'Expected a usable docs search result');
  const doc = await read({ documentPath: item.documentPath, sectionAnchor: item.sectionAnchor, maxChars: 4000 });
  assert.equal(doc.documentPath, item.documentPath);
  assert.equal(doc.sections[0]?.sectionAnchor, item.sectionAnchor, 'Search result did not reopen its section');
  assert.equal(doc.officialUrl, item.officialUrl, 'Search and read disagree on the docs link');
  assert.deepEqual(doc.source, result.source, 'Search and read used different guide revisions');
  const pattern = (await find('conditional')).patterns.find(p => p.patternId === 'template.conditional-rendering');
  assert(pattern, 'Expected a usable pattern search result');
  const example = await read({ patternId: pattern.patternId });
  assert.equal(example.patternId, pattern.patternId);
  assert(example.source.files.length > 0);
  assert(example.support.followUp.some(row => row.tool === 'aurelia_check'));
  assert(example.support.followUp.every(row => tasks.includes(row.tool)));

  if (!docs?.sample) return;
  const { documentPath, sectionAnchor, contains } = docs.sample;
  const { text, answer: page } = await invoke(client, 'aurelia_read_guidance', {
    documentPath, sectionAnchor, maxChars: 4000,
  });
  assert(text.includes(docs.revision) && text.includes(contains), 'Reviewed guide sample or source missing in server text');
  assert.deepEqual(page.source, { kind: 'bundled', revision: docs.revision });
  assert.equal(page.documentPath, documentPath);
  const section = page.sections.find(row => row.sectionAnchor === sectionAnchor);
  assert(section && [section.prose, ...section.codeFences.map(fence => fence.code)]
    .some(text => text.includes(contains)), 'Installed server did not return the reviewed docs sample');
  const response = cli(launch, ['read-guidance', '--documentPath', documentPath,
    '--sectionAnchor', sectionAnchor, '--maxChars', '4000', '--json']);
  assert.equal(response.tool, 'aurelia_read_guidance');
  assert.deepEqual(response.value, page, 'Installed CLI and MCP disagree about the reviewed page');
  return {
    documentPath: page.documentPath, sectionAnchor: section.sectionAnchor,
    sectionSha256: createHash('sha256').update(JSON.stringify(section)).digest('hex'),
  };
}

function cli({ cli, cwd }, args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

export function probeCli(launch) {
  const menu = cli(launch, ['list', '--json']);
  assert.deepEqual(menu.map(row => row.name).sort(), [...tasks].sort());
  assert.equal(cli(launch, ['check', '--help', '--json']).name, 'aurelia_check');
  assert(cli(launch, ['--expert', 'list', '--json']).some(row => row.name === 'aurelia_app_query'));
  const refused = spawnSync(process.execPath, [launch.cli, 'app-query', '--help'], {
    cwd: launch.cwd, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(refused.status, 1, 'Default CLI must not silently select expert');
  assert.match(refused.stderr, /unknown command/i);
}

export function cliCheck(launch, cwd, filePath) {
  const response = cli({ ...launch, cwd }, ['check', '--filePath', filePath, '--json']);
  assert.equal(response.tool, 'aurelia_check');
  assert.equal(response.value.result, 'answered', response.value.summary);
  return response.value;
}
