import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
  assert.equal(realpathSync(entry), entry);
  const js = execFileSync('tar', ['-xOf', artifact.file, 'package/au-mcp.js'], { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  assert.equal(sha(entry), digest(js), 'Installed entry differs from supplied tarball');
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

export async function connectMcp(tool, cwd) {
  const local = createRequire(tool.entry);
  const { Client } = local('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = local('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'release-hosts', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [tool.entry], cwd, stderr: 'pipe' });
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
    assert.ok(menu.tools.some(item => item.name === 'aurelia_app_query'));
    return { client, call, answer, close, menu: menu.tools, pid: transport.pid };
  } catch (error) {
    await close();
    throw error;
  }
}
