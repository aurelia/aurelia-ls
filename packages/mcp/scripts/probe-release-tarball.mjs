import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeDependencyInstall } from './probe-dependency-install.mjs';
import { inspectInstall, npmInstall, readJson, releaseArchive, verifyDocs } from './probe-install.mjs';
import { probeCli, probeDefault, probeGuidance, withServer } from './probe-public.mjs';
import { probeExpert } from './probe-stdio.mjs';

const archive = releaseArchive(process.argv[2]);
const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), 'au-mcp release ')));
const form = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/app-pattern-state-backed-form/', import.meta.url));

try {
  const manifest = { private: true, type: 'module', dependencies: { '@aurelia-ls/mcp': archive.specifier } };
  await writeFile(path.join(cwd, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  npmInstall(cwd);

  const launch = inspectInstall(cwd, archive);
  const docs = verifyDocs(launch.root);
  const typescriptVersion = readJson(createRequire(launch.entry).resolve('typescript/package.json')).version;
  const primary = await withServer(launch, 'default', async client => {
    const menu = await probeDefault(client, cwd);
    await probeGuidance(client, docs);
    // Keep the original and the new surface attached to the same evolving
    // external application. No server restart between dependency states.
    const dependencyInstall = await withServer(launch, 'expert', expert =>
      probeDependencyInstall(client, expert, launch, typescriptVersion, npmInstall));
    return { menu, dependencyInstall };
  });
  probeCli(launch);
  const expert = await withServer(launch, 'expert', client => probeExpert(client, form));
  console.log('MCP release tarball probe passed.\n' + JSON.stringify({
    tarball: archive.file, tarballSha256: archive.sha256, version: launch.version,
    installed: cwd, node: process.version, scripts: launch.scripts, docs, primary, expert,
  }, null, 2));
} catch (error) {
  console.error('Release tarball probe temp dir: ' + cwd);
  throw error;
}
