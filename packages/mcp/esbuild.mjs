import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
// Keep one npm bin for npx. The adjacent CLI shares the same implementation.
const cliPath = path.join(stageDir, 'au-query.js');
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
const epoch = process.env.SOURCE_DATE_EPOCH;
const timestamp = epoch === undefined ? undefined : new Date(Number(epoch) * 1000);
if (timestamp && (!/^\d+$/u.test(epoch) || !Number.isFinite(timestamp.getTime()))) {
  throw new Error('SOURCE_DATE_EPOCH must be a nonnegative Unix timestamp in seconds within the Date range.');
}
const docsManifest = createAureliaUserDocsSnapshot({
  sourceRootDir: docsSourceRoot,
  outputRootDir: stageDir,
  ...(timestamp ? { generatedAt: timestamp.toISOString() } : {}),
  ...(docsSourceRevision !== undefined ? { sourceRevision: docsSourceRevision } : {}),
});

await esbuild.build({
  entryPoints: {
    'au-mcp': serverEntry,
    'au-query': path.join(packageRoot, 'out/query.js'),
  },
  bundle: true,
  splitting: true,
  // Keep the docs reader beside the bundled snapshot, not under chunks/.
  chunkNames: 'au-core-[hash]',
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
await ensureExecutableShebang(cliPath);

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
    'au-query.js',
    'au-core-*.js',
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

// Keep paths out of the Windows shell command. The package is always an
// immediate child of the destination, including in a custom staging tree.
const command = process.platform === 'win32' ? process.env.ComSpec ?? 'cmd.exe' : 'npm';
const args = process.platform === 'win32'
  ? ['/d', '/c', 'npm pack --ignore-scripts --pack-destination ..']
  : ['pack', '--ignore-scripts', '--pack-destination', '..'];
const pack = spawnSync(command, args, {
  cwd: stageDir, windowsHide: true,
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
if (tarballName !== `aurelia-ls-mcp-${releaseVersion}.tgz`) {
  throw new Error(`Unexpected npm pack result for ${releaseVersion}: ${tarballName}`);
}
const tarballPath = path.join(releaseRoot, tarballName);
const tarballSha256 = createHash('sha256').update(await fs.readFile(tarballPath)).digest('hex');
// Hand both install probes and the artifact step the exact product of this invocation.
if (process.env.GITHUB_OUTPUT) {
  if (/[\r\n]/u.test(tarballPath)) throw new Error('Cannot send a multiline archive path to GitHub Actions.');
  await fs.appendFile(process.env.GITHUB_OUTPUT, `tarball_path=${tarballPath}\ntarball_sha256=${tarballSha256}\n`);
}
console.log(JSON.stringify({
  packageName: releasePackageJson.name,
  version: releasePackageJson.version,
  releaseRoot,
  stageDir,
  bundlePath,
  cliPath,
  tarballPath,
  tarballSha256,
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
