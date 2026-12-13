import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(packageRoot, '../..');
const packageJsonPath = path.join(packageRoot, 'package.json');
const workspacePackageJsonPath = path.join(workspaceRoot, 'package.json');
const packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));
const workspacePackageJson = JSON.parse(await fs.readFile(workspacePackageJsonPath, 'utf8'));
const releaseVersion = process.env.AURELIA_MCP_RELEASE_VERSION ?? packageJson.version;
const releaseRoot = path.resolve(process.env.AURELIA_MCP_RELEASE_DIR ?? path.join(packageRoot, '.release'));
const stageDir = path.join(releaseRoot, 'package');
const bundlePath = path.join(stageDir, 'au-mcp.js');
// Study only. Keep the release's single npm bin (including npx resolution)
// and default contents unchanged. Run the sibling with node au-query.js.
const withTasks = process.argv.includes('--with-tasks');
const withCli = withTasks || process.argv.includes('--with-cli');
const cliPath = path.join(stageDir, 'au-query.js');
const taskPath = path.join(stageDir, 'au-tasks.js');
const patternsSnapshotModulePath = path.join(workspaceRoot, 'packages/patterns/out/corpus/docs-snapshot.js');

ensureDirectoryContains(releaseRoot, stageDir, 'release staging directory');

const serverEntry = path.join(packageRoot, 'out/server.js');
if (!existsSync(serverEntry)) {
  throw new Error(`Build output is missing: ${serverEntry}. Run pnpm --filter @aurelia-ls/mcp build first.`);
}

await fs.rm(stageDir, { recursive: true, force: true });
await fs.mkdir(stageDir, { recursive: true });

const {
  createAureliaUserDocsSnapshot,
  readGitRevisionForPath,
} = await import(pathToFileURL(patternsSnapshotModulePath).href).catch((error) => {
  throw new Error([
    `Failed to load patterns docs snapshot module: ${patternsSnapshotModulePath}`,
    'Run pnpm --filter @aurelia-ls/patterns build before packaging the MCP release.',
    error instanceof Error ? error.message : String(error),
  ].join('\n'));
});

const docsSourceRoot = path.resolve(
  process.env.AURELIA_DOCS_USER_DOCS_ROOT ?? path.join(workspaceRoot, 'aurelia/docs/user-docs'),
);
const docsSourceRevision = process.env.AURELIA_DOCS_SOURCE_REVISION ?? readGitRevisionForPath(docsSourceRoot);
const docsManifest = createAureliaUserDocsSnapshot({
  sourceRootDir: docsSourceRoot,
  outputRootDir: stageDir,
  ...(docsSourceRevision !== undefined ? { sourceRevision: docsSourceRevision } : {}),
});

await esbuild.build({
  entryPoints: {
    'au-mcp': serverEntry,
    ...(withCli ? { 'au-query': path.join(packageRoot, 'out/query.js') } : {}),
    ...(withTasks ? { 'au-tasks': path.join(packageRoot, 'out/task-server.js') } : {}),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outdir: stageDir,
  external: [
    '@modelcontextprotocol/sdk',
    '@modelcontextprotocol/sdk/*',
    'typescript',
    'zod',
  ],
  define: {
    __AURELIA_MCP_SERVER_VERSION__: JSON.stringify(releaseVersion),
  },
  // Bundled CommonJS dependencies can retain dynamic requires for Node builtins.
  // Supply ESM's local require so the standalone tarball can execute them.
  banner: {
    js: "import { createRequire as __aureliaCreateRequire } from 'node:module'; const require = __aureliaCreateRequire(import.meta.url);",
  },
  legalComments: 'none',
});

await ensureExecutableShebang(bundlePath);
if (withCli) await ensureExecutableShebang(cliPath);
if (withTasks) await ensureExecutableShebang(taskPath);

const releasePackageJson = {
  name: packageJson.name,
  version: releaseVersion,
  description: 'Aurelia MCP server (semantic-runtime) distribution via GitHub Releases',
  license: 'MIT',
  type: 'module',
  bin: {
    'au-mcp': './au-mcp.js',
  },
  files: [
    'au-mcp.js',
    ...(withCli ? ['au-query.js'] : []),
    ...(withTasks ? ['au-tasks.js'] : []),
    'docs/',
  ],
  engines: workspacePackageJson.engines ?? { node: '>=22.13 <25' },
  repository: {
    type: 'git',
    url: 'https://github.com/aurelia/aurelia-ls.git',
    directory: 'packages/mcp',
  },
  dependencies: {
    '@modelcontextprotocol/sdk': packageJson.dependencies['@modelcontextprotocol/sdk'],
    zod: packageJson.dependencies.zod,
  },
  peerDependencies: {
    typescript: '>=5.9 <7',
  },
};

await fs.writeFile(
  path.join(stageDir, 'package.json'),
  `${JSON.stringify(releasePackageJson, null, 2)}\n`,
);

await fs.mkdir(releaseRoot, { recursive: true });
const pack = spawnCommand('npm', ['pack', stageDir, '--pack-destination', releaseRoot], {
  cwd: packageRoot,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (pack.status !== 0) {
  throw new Error([
    'npm pack failed.',
    pack.error?.message,
    (pack.stdout ?? '').trim(),
    (pack.stderr ?? '').trim(),
  ].filter(Boolean).join('\n'));
}

const tarballName = pack.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
const tarballPath = tarballName == null ? null : path.join(releaseRoot, tarballName);
console.log(JSON.stringify({
  packageName: releasePackageJson.name,
  version: releasePackageJson.version,
  releaseRoot,
  stageDir,
  bundlePath,
  ...(withCli ? { cliPath } : {}),
  ...(withTasks ? { taskPath } : {}),
  tarballPath,
  peerDependencies: releasePackageJson.peerDependencies,
  docs: {
    sourceRoot: docsSourceRoot,
    sourceRevision: docsManifest.source.sourceRevision,
    rootRelativePath: docsManifest.snapshot.rootRelativePath,
    manifestRelativePath: docsManifest.snapshot.manifestRelativePath,
    fileCount: docsManifest.snapshot.fileCount,
    markdownFileCount: docsManifest.snapshot.markdownFileCount,
    imageFileCount: docsManifest.snapshot.imageFileCount,
    otherFileCount: docsManifest.snapshot.otherFileCount,
    totalBytes: docsManifest.snapshot.totalBytes,
    sha256: docsManifest.snapshot.sha256,
  },
}, null, 2));

async function ensureExecutableShebang(filePath) {
  const text = await fs.readFile(filePath, 'utf8');
  const withShebang = text.startsWith('#!')
    ? text
    : `#!/usr/bin/env node\n${text}`;
  if (withShebang !== text) {
    await fs.writeFile(filePath, withShebang);
  }
  await fs.chmod(filePath, 0o755);
}

function ensureDirectoryContains(parent, child, label) {
  const relative = path.relative(parent, child);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Refusing unsafe ${label}: ${child}`);
  }
}

function spawnCommand(command, args, options) {
  if (process.platform !== 'win32') {
    return spawnSync(command, args, options);
  }
  return spawnSync(process.env.ComSpec ?? 'cmd.exe', [
    '/d',
    '/s',
    '/c',
    [command, ...args.map(quoteWindowsShellArgument)].join(' '),
  ], options);
}

function quoteWindowsShellArgument(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_./:\\@+=,-]+$/.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, '\\"')}"`;
}
