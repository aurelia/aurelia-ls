import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { stageReleaseWorkspace } from '../../../scripts/release-workspace.mjs';
import { inspectInstall, npmInstall, readJson, releaseArchive } from './probe-install.mjs';
import { probeDefault, withServer } from './probe-public.mjs';
import { probePublicWorkspace } from './probe-public-workspace.mjs';
import { probeSavedTemplateDiagnostics } from './probe-saved-template-diagnostics.mjs';
import { probeWorkspaceTopology } from './probe-workspace-topology.mjs';

const archive = releaseArchive(process.argv[2]);
const receiptPath = process.argv[3];
const typescript = process.env.AURELIA_MCP_PROJECT_LOCAL_TYPESCRIPT_VERSION ?? '5.9.3';
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'au-mcp-project-local-probe-'));
const projectRoot = await fs.realpath(tempRoot);
const started = performance.now();

try {
  const roots = stageReleaseWorkspace(projectRoot, { typeScriptVersion: typescript });
  const inlineManifest = readJson(path.join(roots.inlineRoot, 'package.json'));
  const frameworkVersion = inlineManifest.dependencies.aurelia;

  const rootManifestPath = path.join(projectRoot, 'package.json');
  const manifest = readJson(rootManifestPath);
  manifest.devDependencies = { typescript, '@aurelia-ls/mcp': archive.specifier };
  await writeJson(rootManifestPath, manifest);
  npmInstall(projectRoot, { ignoreScripts: false });

  const launch = inspectInstall(projectRoot, archive);
  const require = createRequire(launch.entry);
  const lock = readJson(path.join(projectRoot, 'package-lock.json'));
  assert.equal(lock.packages['node_modules/aurelia'].version, frameworkVersion);
  assert.equal(lock.packages['node_modules/@aurelia/vite-plugin'].version, frameworkVersion);
  const checker = await fs.realpath(path.join(projectRoot, 'node_modules/typescript/package.json'));
  assert.equal(await fs.realpath(require.resolve('typescript/package.json')), checker);
  const primary = await withServer(launch, 'bin', async client => ({
    menu: await probeDefault(client, projectRoot),
    ...await probePublicWorkspace(client, launch, roots, checker),
  }));

  // Retention controls inspect the specialist adapter, not the public task menu.
  const withExpert = operation => withServer(launch, 'expert', operation);
  const result = await withExpert(async client => {
    for (const workspaceRoot of [roots.conventionRoot, roots.inlineRoot]) {
      await checkProjectTypeScript(client, workspaceRoot, checker);
    }
    const topology = await probeWorkspaceTopology(client, projectRoot, roots);
    const saved = await probeSavedTemplateDiagnostics(client, roots, withExpert);
    const caches = await client.callTool({ name: 'aurelia_analysis_cache_overview', arguments: {} }, undefined, { timeout: 120_000 });
    assert(!caches.isError, caches.content?.[0]?.text);
    const { totalSessions, process: { processMemory } } = caches.structuredContent.value;
    return {
      topology, saved,
      afterRestoration: { totalSessions, rssBytes: processMemory.rssBytes, heapUsedBytes: processMemory.heapUsedBytes },
    };
  });
  const receipt = {
    tarball: archive.file,
    tarballSha256: archive.sha256,
    entrySha256: launch.scripts['au-mcp.js'],
    scripts: launch.scripts,
    primary,
    version: launch.version,
    artifactIntegrity: archive.integrity,
    project: projectRoot,
    host: { platform: process.platform, arch: process.arch, node: process.version },
    typescript,
    relation: 'same-package',
    aurelia: frameworkVersion,
    vite: lock.packages['node_modules/vite'].version,
    sdk: lock.packages['node_modules/@modelcontextprotocol/sdk'].version,
    elapsedSeconds: Math.round((performance.now() - started) / 1000),
    ...result,
  };
  if (receiptPath != null) await writeJson(receiptPath, receipt);
  console.log('MCP project-local install probe passed.\n' + JSON.stringify(receipt, null, 2));
} catch (error) {
  console.error(`Project-local install probe retained its workspace at ${projectRoot}`);
  throw error;
}

async function checkProjectTypeScript(client, workspaceRoot, checkerManifest) {
  const result = await client.callTool({
    name: 'aurelia_app_query',
    arguments: { workspaceRoot, queryKind: 'typescript-diagnostic-summary', sourceFilePath: 'src/main.ts', page: { size: 0 } },
  }, undefined, { timeout: 120_000 });
  assert(!result.isError, result.content?.[0]?.text);
  const answer = result.structuredContent?.value;
  assert.equal(answer?.result, 'answered', answer?.summary);
  assert.equal(answer.coverage, 'complete');
  const value = answer.value;
  assert.equal(value.totalDiagnosticRows, 0);
  assert.equal(value.typeScript.versionRelation, 'same-package');
  assert.equal(value.typeScript.analyzer.version, typescript);
  assert.equal(value.typeScript.workspace.version, typescript);
  assert.equal(await fs.realpath(value.typeScript.analyzer.packageJsonPath), await fs.realpath(checkerManifest));
  assert.equal(await fs.realpath(value.typeScript.workspace.packageJsonPath), await fs.realpath(checkerManifest));
  assert(value.displayText.includes('relation=same-package'));
}

async function writeJson(file, data) {
  await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n');
}
