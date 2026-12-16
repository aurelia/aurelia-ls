import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const read = file => JSON.parse(readFileSync(file, 'utf8'));
export const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const sha = file => digest(readFileSync(file));

export function archive(file, expected) {
  const resolved = realpathSync(file);
  const bytes = readFileSync(resolved);
  assert.equal(digest(bytes), expected, 'Unexpected MCP archive');
  return {
    file: resolved, specifier: pathToFileURL(resolved).href, sha256: expected,
    integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
  };
}

export function npm(cwd, args) {
  const bin = path.dirname(process.execPath);
  const cli = path.resolve(bin, process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
  assert.ok(existsSync(cli), 'Use a Node distribution with its matching npm');
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 180_000,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, npm_config_update_notifier: 'false' },
  });
  if (result.error) throw result.error;
  return result;
}

export function install(cwd, offline, flags = []) {
  const result = npm(cwd, ['install', '--ignore-scripts', '--no-fund', '--no-audit', '--engine-strict',
    '--fetch-retries=1', offline ? '--offline' : '--prefer-offline', ...flags]);
  assert.equal(result.status, 0, result.stderr);
}

// A launcher may be only a few lines importing a much larger shared chunk.
// Check the complete flat runtime from the reviewed archive, not just its bin.
export function verifyRuntime(pkg, artifact) {
  const tar = (...args) => execFileSync('tar', args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const members = tar('-tf', artifact.file).toString().split(/\r?\n/)
    .filter(name => /^package\/[^/]+\.js$/.test(name)).map(name => name.slice('package/'.length)).sort();
  assert.ok(members.includes('au-mcp.js'));
  assert.deepEqual(readdirSync(pkg).filter(name => name.endsWith('.js')).sort(), members);
  for (const name of ['package.json', ...members]) {
    const file = path.join(pkg, name);
    assert.equal(realpathSync(file), file);
    assert.equal(sha(file), digest(tar('-xOf', artifact.file, 'package/' + name)), 'Installed bytes differ: ' + name);
  }
}

export function inspect(root, artifact) {
  const pkg = path.join(root, 'node_modules/@aurelia-ls/mcp');
  const installed = read(path.join(pkg, 'package.json'));
  const lock = read(path.join(root, 'package-lock.json')).packages['node_modules/@aurelia-ls/mcp'];
  assert.equal(lock.integrity, artifact.integrity);
  assert.equal(installed.name, '@aurelia-ls/mcp');
  assert.equal(installed.version, lock.version);
  assert.equal(installed.bin['au-mcp'], './au-mcp.js');
  assert.equal(installed.peerDependencies.typescript, '>=5.9 <7');
  assert.equal(installed.engines.node, '>=22.13 <25');
  const entry = path.join(pkg, 'au-mcp.js');
  verifyRuntime(pkg, artifact);
  const local = createRequire(entry);
  const analyzer = local('typescript').version;
  const checker = realpathSync(local.resolve('typescript/package.json'));
  assert.equal(checker, realpathSync(path.join(root, 'node_modules/typescript/package.json')));
  const shim = path.join(root, 'node_modules/.bin/au-mcp' + (process.platform === 'win32' ? '.cmd' : ''));
  assert.ok(existsSync(shim));
  return {
    entry, pkg, version: installed.version, sha256: sha(entry), analyzer, checker,
    sdk: read(path.join(root, 'node_modules/@modelcontextprotocol/sdk/package.json')).version,
    engines: installed.engines, peer: installed.peerDependencies.typescript,
  };
}

// The published default predates the tasks. Never infer the interface from
// the package version or retry a failed candidate as a legacy installation.
export const publishedMcp = '5c46e61dc5a84f2e361500d747bb85c03c2cd341c6ac4599640230359b329416';
const taskNames = [
  'aurelia_check', 'aurelia_explain', 'aurelia_find_guidance', 'aurelia_framework',
  'aurelia_map', 'aurelia_migration', 'aurelia_read_guidance', 'aurelia_rename',
];

export function verifyMenu(tools, mode) {
  const names = tools.map(item => item.name).sort();
  if (mode === 'tasks') {
    assert.deepEqual(names, taskNames, 'Unexpected default MCP tools');
  } else {
    assert.ok(mode === 'expert' || mode === 'published');
    assert.ok(names.includes('aurelia_app_query'), 'Missing expert queries');
    assert.ok(!names.some(name => taskNames.includes(name)), 'Mixed MCP menus');
  }
  return names;
}

// A query can finish successfully but return a project picker, an unsupported
// scope or no owner. None of those is evidence of a clean saved file.
export function taskResult(name, args, reply) {
  const text = reply.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  assert.ok(!reply.isError && text.trim(), text || 'Missing MCP text');
  const data = reply.structuredContent;
  assert.equal(data?.tool, name, 'Missing or foreign task result');
  assert.equal(data.workspaceRoot, args.workspaceRoot);
  const answer = data.value;
  assert.equal(answer.result, 'answered', answer.summary);
  const { value } = answer;
  if (args.projectKey != null) assert.equal(value.projectKey, args.projectKey, answer.summary);
  if (name === 'aurelia_check') {
    assert.ok(value.projectKey && value.templateScope && value.typeScript, answer.summary);
    assert.equal(value.filePath, args.filePath && path.resolve(args.workspaceRoot, args.filePath));
  }
  return { text, answer, value };
}

async function connectSurface(tool, cwd, mode) {
  const local = createRequire(tool.entry);
  const { Client } = local('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = local('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'release-hosts', version: '1' });
  const args = mode === 'expert' ? [tool.entry, '--expert'] : [tool.entry];
  const transport = new StdioClientTransport({ command: process.execPath, args, cwd, stderr: 'pipe' });
  transport.stderr?.resume();
  const close = () => client.close();
  const call = (name, args) => client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  async function answer(name, args) {
    const reply = await call(name, args);
    assert.ok(!reply.isError, reply.content[0]?.text);
    assert.ok(reply.structuredContent?.value);
    return reply.structuredContent.value;
  }
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, 'au-mcp');
    assert.equal(client.getServerVersion()?.version, tool.version);
    const menu = await client.listTools();
    const names = verifyMenu(menu.tools, mode);
    const task = async (name, args) => taskResult(name, args, await call(name, args));
    return { client, call, answer, task, close, menu: names, pid: transport.pid };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function connectMcp(tool, cwd, artifact) {
  const published = artifact.sha256 === publishedMcp;
  const tasks = published ? null : await connectSurface(tool, cwd, 'tasks');
  try {
    const expert = await connectSurface(tool, cwd, published ? 'published' : 'expert');
    return {
      tasks, expert, menus: tasks ? { default: tasks.menu, expert: expert.menu } : { published: expert.menu },
      close: () => Promise.all([tasks?.close(), expert.close()]),
    };
  } catch (error) {
    await tasks?.close();
    throw error;
  }
}
