import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const read = file => JSON.parse(readFileSync(file, 'utf8'));
export const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const sha = file => digest(readFileSync(file));

// Use the actual directory, not just the list of expected files: an added
// declaration or a nearer mapped source can change which program was checked.
export function filesUnder(root, skipPackages = false) {
  const files = [];
  function collect(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skipPackages && entry.name === 'node_modules') continue;
      const file = prefix + entry.name;
      if (entry.isDirectory()) collect(path.join(dir, entry.name), file + '/');
      else {
        // A Windows dedup reparse tag can look like a link in a directory
        // listing. Check the entry itself, never the target of an actual link.
        assert.ok(entry.isFile() || (entry.isSymbolicLink() && lstatSync(path.join(dir, entry.name)).isFile()),
          'Unexpected link or non-file: ' + file);
        files.push(file);
      }
    }
  }
  collect(root, '');
  return files.sort();
}

export function fixtureInputs(root) {
  return Object.fromEntries(filesUnder(root, true).map(file => [file, sha(path.join(root, file))]));
}

export function checkerInputs(app, layout) {
  const cli = layout === 'dual' ? 'node_modules/@typescript/native/bin/tsc' : 'node_modules/typescript/bin/tsc';
  const manifest = 'node_modules/typescript/package.json';
  return { ...fixtureInputs(app), [manifest]: sha(path.join(app, manifest)), [cli]: sha(path.join(app, cli)) };
}

export function archive(file, expected) {
  const resolved = realpathSync(file);
  const bytes = readFileSync(resolved);
  assert.equal(digest(bytes), expected, 'Unexpected MCP archive');
  return {
    // npm expects a local path, not a percent-encoded URL, after "file:".
    file: resolved, specifier: 'file:' + resolved.split(path.sep).join('/'), sha256: expected,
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
  assert.equal(sha(artifact.file), artifact.sha256, 'Changed MCP archive');
  const tar = (...args) => execFileSync('tar', args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const members = tar('-tf', artifact.file).toString().split(/\r?\n/)
    .filter(name => /^package\/[^/]+\.js$/.test(name)).map(name => name.slice('package/'.length)).sort();
  assert.ok(members.includes('au-mcp.js'));
  assert.deepEqual(readdirSync(pkg).filter(name => name.endsWith('.js')).sort(), members);
  const runtime = {};
  for (const name of ['package.json', ...members]) {
    const file = path.join(pkg, name);
    assert.equal(realpathSync(file), file);
    runtime[name] = sha(file);
    assert.equal(runtime[name], digest(tar('-xOf', artifact.file, 'package/' + name)), 'Installed bytes differ: ' + name);
  }
  return runtime;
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
  const runtime = verifyRuntime(pkg, artifact);
  const local = createRequire(entry);
  const analyzer = local('typescript').version;
  const checker = realpathSync(local.resolve('typescript/package.json'));
  assert.equal(checker, realpathSync(path.join(root, 'node_modules/typescript/package.json')));
  const shim = path.join(root, 'node_modules/.bin/au-mcp' + (process.platform === 'win32' ? '.cmd' : ''));
  assert.ok(existsSync(shim));
  return {
    entry, pkg, version: installed.version, archive: artifact.sha256, runtime, sha256: runtime['au-mcp.js'], analyzer, checker,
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
    assert.ok(names.includes('aurelia_app_query') && names.includes('aurelia_workspace_overview'), 'Missing expert queries');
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
    if (args.filePath?.endsWith('.html') && !args.view) {
      // These probes select specific known templates. An unrepresented file
      // with zero rows would otherwise pass both the initial and repair checks.
      assert.equal(value.templateScope.request, 'template-file');
      assert.equal(value.templateScope.representation, 'represented');
      assert.equal(value.templateScope.representedFiles, 1);
      assert.equal(answer.coverage, 'complete');
    }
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
  assert.equal(tool.archive, artifact.sha256, 'MCP installation does not match the requested archive');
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
