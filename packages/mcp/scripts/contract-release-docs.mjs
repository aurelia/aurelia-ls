import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SemanticAppQueryKind } from '@aurelia-ls/semantic-runtime';
import { parseInvocation } from '../out/cli.js';
import { createAureliaToolSession } from '../out/surface.js';
import { AURELIA_MCP_SERVER_VERSION } from '../out/tool-contracts.js';

// This is the last published asset, not the version being built. Do not
// promote the link just because packaging produced a new local tarball.
const publishedReleaseVersion = '0.5.0';
const root = fileURLToPath(new URL('../', import.meta.url));
const file = name => path.resolve(root, name);
const read = name => fs.readFile(file(name), 'utf8');
const packageJson = JSON.parse(await read('package.json'));
const workspacePackage = JSON.parse(await read('../../package.json'));
const hostedPath = `mcp-v${publishedReleaseVersion}/aurelia-ls-mcp-${publishedReleaseVersion}.tgz`;
const hostedQueryDefault = publishedReleaseVersion === '0.3.4';
const readme = await read('README.md');
const tasks = await read('docs/task-comparison.md');
const authoring = await read('docs/ai-authoring.md');
const release = await read('RELEASE.md');
const expert = await read('docs/reference-v0.3.0.md');
const providerFiles = ['README', 'claude-code', 'claude-desktop', 'codex', 'cursor', 'vscode']
  .map(name => `docs/providers/${name}.md`);

assert.equal(AURELIA_MCP_SERVER_VERSION, packageJson.version, 'Source package and built server versions differ');
assert.deepEqual(packageJson.bin, { 'au-mcp': './out/server.js' });
const versions = [...readme.matchAll(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?/g)].map(match => match[0]);
assert.ok(versions.includes(packageJson.version), 'Identify the exact source version, including any prerelease suffix');
assert.ok(release.includes(`aurelia-ls-mcp-${packageJson.version}.tgz`), 'Local probe path must match the source build');
assert.ok(readme.includes('docs/task-comparison.md') && readme.includes('docs/ai-authoring.md'));
assert.ok((await read('docs/providers/README.md')).includes('../ai-authoring.md'));
assert.ok(readme.includes(`release-notes/mcp-v${publishedReleaseVersion}.md`));
await fs.access(file(`release-notes/mcp-v${publishedReleaseVersion}.md`));
if (!packageJson.version.includes('-')) {
  const notes = await read(`release-notes/mcp-v${packageJson.version}.md`);
  assert.ok(notes.includes(`aurelia-ls-mcp-${packageJson.version}.tgz`), 'Identify the exact install artifact in release notes');
  if (packageJson.version === '0.4.0') {
    for (const cue of ['--expert', 'aurelia_workspace_overview', 'aurelia_map', 'au-query.js',
      'docs/task-comparison.md', 'docs/providers/README.md']) {
      assert.ok(notes.includes(cue), `Missing release transition cue: ${cue}`);
    }
  }
}

// The install section owns the changing URL. Each entry point should take
// the reader there, rather than maintaining another copy of the command.
const installAnchor = '#install-the-published-release';
const installSection = readme.split(/^## Install the published release\s*$/im)[1]?.split(/^##+ /m)[0];
const download = 'https://github.com/aurelia/aurelia-ls/releases/download/' + hostedPath;
const installCommand = installSection?.match(/^npm (?:i|install) .+$/m)?.[0];
assert.ok(installCommand?.split(/\s+/).includes(download), 'Missing GitHub download URL in the install command');
const start = '../../docs/getting-started.md';
for (const name of ['../../README.md', start, 'README.md', ...providerFiles]) {
  const text = await read(name);
  for (const [url] of text.matchAll(/https?:\/\/[^\s)"'`]+\/aurelia-ls-mcp-[^\s)"'`]+\.tgz/g)) {
    assert.equal(url, download, `${name}: wrong MCP install URL`);
  }
  const relative = path.relative(path.dirname(file(name)), file('README.md')).split(path.sep).join('/');
  const install = name === 'README.md' ? download : `](${relative}${installAnchor})`;
  const pos = text.indexOf(install);
  assert.notEqual(pos, -1, `${name}: missing link to the published installation`);
  // Only test version labels on links to today's installation, not historical
  // examples or rollback advice elsewhere on the page.
  for (const [, label, target] of text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
    if (target !== relative + installAnchor) continue;
    for (const [version] of label.matchAll(/\d+\.\d+\.\d+(?:-[\w.-]+)?/g)) {
      assert.equal(version, publishedReleaseVersion, `${name}: wrong version on install link`);
    }
  }
  if (packageJson.version !== publishedReleaseVersion) {
    assert.ok(!text.includes(`releases/tag/mcp-v${packageJson.version}`), `${name}: source tag is not published`);
  }
  // The guidance immediately following an install must work with *that*
  // unflagged server. A new menu mentioned above the URL doesn't count.
  if ([start, 'README.md', 'docs/providers/README.md'].includes(name)) {
    const firstCall = text.slice(pos + install.length).match(/`(aurelia_\w+)`/)?.[1];
    const expected = hostedQueryDefault
      ? ['aurelia_app_query', 'aurelia_workspace_overview']
      : ['aurelia_map', 'aurelia_check'];
    assert.ok(expected.includes(firstCall), `${name}: ${firstCall} is not a starting call for hosted MCP ${publishedReleaseVersion}`);
  }
}

// The implementation, not a second hand-maintained list of tool names,
// determines which menus the docs can promise. Compare both selections.
const documentedTasks = [...tasks.matchAll(/^\| `(aurelia_\w+)` \| `([a-z-]+)` \|/gm)]
  .map(([, name, command]) => [name, command]);
const toolIndex = expert.split('## Tool Index')[1]?.split('## ')[0].split('\n').filter(line => line.startsWith('|')).join('\n');
const documentedExpert = [...(toolIndex ?? '').matchAll(/`(aurelia_\w+)`/g)].map(match => match[1]);
const [taskRules, expertRules] = [...authoring.matchAll(/```markdown\r?\n([\s\S]*?)```/g)].map(match => match[1]);
const menu = args => JSON.parse(execFileSync(process.execPath, [file('out/query.js'), ...args, 'list', '--json'], {
  encoding: 'utf8', windowsHide: true,
}));
assert.equal(documentedTasks.length, 8);
assert.equal(documentedExpert.length, 19);
assert.deepEqual(menu([]).map(({ name, command }) => [name, command]).sort(), documentedTasks.sort(),
  'Task table must match both the default tool names and CLI commands');
const expertMenu = menu(['--expert']);
assert.deepEqual(expertMenu.map(({ name }) => name).sort(), documentedExpert.sort(),
  'Expert names must match the versioned reference');
// The linked installation and the separate task example can have different
// defaults. A working launch plus yesterday's allowlist can expose zero tools.
// The guide uses JSON-compatible, single-line arrays for these TOML settings.
const codex = await read('docs/providers/codex.md');
for (const section of codex.split(/^## /m)) {
  for (const [, entry] of section.matchAll(/```toml\r?\n([\s\S]*?)```/g)) {
    const allowed = entry.match(/^enabled_tools\s*=\s*(.+)$/m);
    if (!allowed) continue;
    const args = JSON.parse(entry.match(/^args\s*=\s*(.+)$/m)?.[1] ?? '[]');
    const legacy = hostedQueryDefault && section.includes(installAnchor);
    const expertMode = legacy || args.at(-1) === '--expert';
    const names = expertMode ? documentedExpert : documentedTasks.map(([name]) => name);
    const tools = JSON.parse(allowed[1]);
    assert.ok(Array.isArray(tools) && tools.length, 'Codex: an empty allowlist hides every tool');
    for (const name of tools) {
      assert.ok(names.includes(name), `Codex: ${name} unavailable on the selected menu`);
    }
  }
}
// Both menus are documented using source and installed launchers. Don't let
// switching to an installed path silently drop an example from validation.
const cliLine = /^[ \t]*node (?:packages\/mcp\/out\/(?:dev\/invoke|query)|(?:\/path\/to|\.\/node_modules\/@aurelia-ls\/mcp)\/au-query)\.js (\S+)(?: (.+))?\r?$/gm;
const expertExamples = [...expert.matchAll(cliLine)];
assert.ok(expertExamples.length > 0, 'Missing expert CLI examples');
for (const [, mode, args = ''] of expertExamples) {
  const [command] = args.split(/\s+/);
  assert.equal(mode, '--expert', 'Commands in the query reference require the expert menu');
  assert.ok(expertMenu.some(tool => tool.command === command), `Unknown expert command: ${command}`);
}
for (const [guide, names] of [[taskRules, documentedTasks.map(([name]) => name)], [expertRules, documentedExpert]]) {
  assert.ok(guide?.includes('Aurelia Agent Instructions'), 'Missing copyable agent instructions');
  const mentions = [...guide.matchAll(/`(aurelia_\w+)`/g)].map(match => match[1]);
  assert.ok(mentions.length);
  for (const name of mentions) assert.ok(names.includes(name), `Wrong menu in agent instructions: ${name}`);
}
for (const notice of ['--expert', 'aurelia_map', 'aurelia_workspace_overview']) {
  assert.ok(readme.includes(notice) && tasks.includes(notice), `Missing migration cue: ${notice}`);
}

// Decode the actual single-line task examples, not just a fixture that
// happens to use the same commands. Never execute commands from Markdown.
// This checks field shapes; release probes and tests own relational and behavioral checks.
const session = createAureliaToolSession();
const operations = new Map(session.operations.map(operation => [operation.name, operation]));
const development = await read('../../docs/development.md');
const examples = [readme, tasks, await read('../../docs/agent-workflows.md'), development,
  await read('../../docs/project-configuration.md'), await read('../../docs/rc-upgrades.md'),
  await read('../../docs/freeze-upgrades.md'), await read('../../docs/delivery-review.md')];
const illustrated = new Set();
const migrationExamples = [await read('../../docs/framework-versions.md'), await read('../../docs/router-migration.md')];
let checked = 0;
try {
  assert.deepEqual([...operations.keys()].sort(), documentedTasks.map(([name]) => name));
  for (const text of [...examples, ...migrationExamples]) {
    for (const [, command, tail = ''] of text.matchAll(cliLine)) {
      if (command === 'list' || command === '--help' || (command === '--jsonl' && !tail)) continue;
      const match = documentedTasks.find(([, alias]) => command === alias);
      assert.ok(match, `Unknown default command in example: ${command}`);
      const op = operations.get(match[0]);
      const args = [...tail.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, token]) => quoted ?? token);
      // `--input -` would read the parent process's stdin, not an example.
      assert.ok(!args.some((arg, i) => arg === '-' && args[i - 1] === '--input'), 'Expected inline example data');
      const { input } = parseInvocation(op, args, 'text', true);
      if ('workspaceRoot' in op.inputSchema.shape) input.workspaceRoot = path.resolve(root, input.workspaceRoot ?? '.');
      op.inputSchema.parse(input);
      illustrated.add(op.name);
      checked++;
    }
  }
  assert.deepEqual([...illustrated].sort(), [...operations.keys()].sort(), 'Give a CLI example for each task');
  // A retained CLI takes one complete call per line. Unlike ordinary JSON
  // blocks (which can also be project configuration), JSONL is a request sequence.
  const sessions = [
    ...development.matchAll(/```json\r?\n([\s\S]*?)```/g),
    ...[...examples, ...migrationExamples].flatMap(text => [...text.matchAll(/```jsonl\r?\n([\s\S]*?)```/g)]),
  ];
  for (const [, block] of sessions) {
    for (const row of block.trim().split(/\r?\n/)) {
      const request = JSON.parse(row);
      assert.deepEqual(Object.keys(request).sort(), ['arguments', 'name']);
      const task = documentedTasks.find(([tool, alias]) => [tool, alias].includes(request.name));
      assert.ok(task, 'Unknown task in walkthrough: ' + request.name);
      const op = operations.get(task[0]);
      const { input } = parseInvocation(op, [JSON.stringify(request.arguments)], 'text', true);
      if ('workspaceRoot' in op.inputSchema.shape) input.workspaceRoot = path.resolve(root, input.workspaceRoot ?? '.');
      op.inputSchema.parse(input);
      checked++;
    }
  }
  for (const [, block] of tasks.matchAll(/```json\r?\n([\s\S]*?)```/g)) {
    const example = JSON.parse(block);
    const op = operations.get(example.name ?? 'aurelia_map');
    assert.ok(op, 'Unknown task in JSON example');
    const input = example.arguments ?? example;
    if ('workspaceRoot' in op.inputSchema.shape) input.workspaceRoot ??= root;
    op.inputSchema.parse(input);
    checked++;
  }
  for (const text of migrationExamples) {
    const requests = [...text.matchAll(/```json\r?\n([\s\S]*?)```/g)]
      .map(([, block]) => JSON.parse(block)).filter(value => 'workspaceRoot' in value);
    assert.ok(requests.length, 'Missing MCP migration example');
    for (const request of requests) {
      operations.get('aurelia_migration').inputSchema.parse(request);
      checked++;
    }
  }
} finally {
  await session.dispose();
}

// Expert protocol history is useful to migrating users even after cutover.
const previous = await read('release-notes/mcp-v0.2.0.md');
assert.ok(previous.includes('aurelia-ls-mcp-0.2.0.tgz'));
const expertNotes = await read('release-notes/mcp-v0.3.0.md');
const queryKinds = Object.values(SemanticAppQueryKind);
assert.equal(new Set(queryKinds).size, 92, 'Update the expert catalog documentation if its surface changes');
assert.ok(queryKinds.includes('navigation-context') && expert.includes('`navigation-context`'),
  'Document the active placement query independently of historical router comparisons');
const additions = expertNotes.split('73 to 91 query kinds.')[1]?.split('Use `aurelia_app_query_catalog`')[0];
const previousKinds = [...(additions ?? '').matchAll(/`([a-z-]+)`/g)].map(([, kind]) => kind);
assert.equal(new Set(previousKinds).size, 18, 'The 0.3 migration list is incomplete');
for (const kind of previousKinds) {
  assert.ok(queryKinds.includes(kind), `Missing specialist query: ${kind}`);
  assert.ok(expert.includes(kind), `Missing documented expert query: ${kind}`);
}

// Verify the operational release path, not display names of CI jobs.
assert.equal(workspacePackage.scripts['bootstrap:aurelia'], 'npm --prefix aurelia ci --ignore-scripts && npm --prefix aurelia run build');
const ci = await read('../../.github/workflows/ci.yml');
const commands = new Set(ci.split(/\r?\n/).map(line => line.trim()));
for (const command of ['contract:release-docs', 'contract:adversarial-surface', 'contract:patterns-semantic',
  'contract:continuation-pass-through', 'probe:stdio', 'release:pack', 'probe:release-tarball', 'probe:project-local-install']) {
  assert.ok(packageJson.scripts[command] && commands.has(`run: pnpm --filter @aurelia-ls/mcp ${command}`), `Missing CI check: ${command}`);
  if (!command.startsWith('contract:')) assert.ok(release.includes(command), `Missing release step: ${command}`);
}
assert.ok(release.includes('contract:release') && ci.includes('aurelia-ls-mcp-release'));
console.log(`MCP release docs contract passed: ${checked} examples; ${documentedTasks.length} tasks; ${documentedExpert.length} expert tools.`);
