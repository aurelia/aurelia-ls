import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aureliaPatternExamples } from '@aurelia-ls/patterns';
import {
  createSemanticRuntime,
  SemanticAppQueryKind,
} from '@aurelia-ls/semantic-runtime';
import { withTaskClient } from './contract-task-client.mjs';
import { expectedPatternCatalogCount } from './pattern-sentinels.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const semanticRuntimePackageRoot = path.join(repoRoot, 'packages', 'semantic-runtime');
const aureliaWorkspaceRoot = path.join(repoRoot, 'aurelia');
const fixtureTempRoot = path.join(semanticRuntimePackageRoot, '.temp');
const patternFrameworkPackages = [
  'aurelia',
  '@aurelia/vite-plugin',
  '@aurelia/kernel',
  '@aurelia/runtime-html',
  '@aurelia/router',
  '@aurelia/fetch-client',
  '@aurelia/validation',
  '@aurelia/validation-html',
  '@aurelia/dialog',
  '@aurelia/i18n',
  '@aurelia/ui-virtualization',
];
const aureliaBootstrapWitness = {
  packageName: '@aurelia/platform-browser',
  workspacePackagePath: path.join('packages', 'platform-browser'),
};

// The catalog is the expectation, not the input to the analyzer. Exercise
// discovery, every continuation and the bytes a client can actually fetch.
async function deliveredPatterns({ call, names }) {
  const menu = [];
  let request = { name: 'aurelia_find_guidance', arguments: { view: 'patterns' } };
  do {
    const { data } = await call(request);
    assert.equal(data.page.totalRows, expectedPatternCatalogCount);
    assert(data.patterns.length > 0, 'Pattern continuation did not advance');
    menu.push(...data.patterns.map(item => item.patternId));
    assert(menu.length <= expectedPatternCatalogCount, 'Pattern pages overlapped');
    request = data.nextCall;
  } while (request);
  assert.deepEqual([...menu].sort(), aureliaPatternExamples.map(pattern => pattern.patternId).sort());

  const delivered = [];
  for (const expected of aureliaPatternExamples) {
    const { patternId } = expected;
    const { data } = await call({ name: 'aurelia_read_guidance', arguments: { patternId } });
    assert.equal(data.patternId, patternId);
    assert.deepEqual(data.source, expected.source, 'Different example source for ' + patternId);
    assert(data.support.followUp.some(hint => hint.tool === 'aurelia_check'), 'Missing verification hint for ' + patternId);
    for (const hint of data.support.followUp) assert(names.has(hint.tool), patternId + ' names an unavailable follow-up: ' + hint.tool);
    delivered.push(data);
  }
  return delivered;
}

// Keep synthetic projects under semantic-runtime so TypeScript consumes its
// installed framework links. A fresh directory also keeps concurrent runs apart.
await assertPatternFixtureDependencies();
const patterns = await withTaskClient(deliveredPatterns);
await fs.mkdir(fixtureTempRoot, { recursive: true });
const fixtureRoot = await fs.mkdtemp(path.join(fixtureTempRoot, 'mcp-patterns-'));
try {
  await checkExamples();
} finally {
  await fs.rm(fixtureRoot, { recursive: true, force: true });
}

async function materialize(projectKey, files) {
  const rootDir = safePatternDestination(fixtureRoot, projectKey, projectKey);
  const sourceRoot = path.join(rootDir, 'src');
  await fs.mkdir(sourceRoot, { recursive: true });

  // Many examples are paired HTML + exported classes, not an app entrypoint.
  // Declare the conventions transform explicitly; file adjacency alone proves nothing.
  await fs.writeFile(path.join(rootDir, 'vite.config.ts'),
    "import aurelia from '@aurelia/vite-plugin'; export default { plugins: [aurelia()] };\n");
  for (const file of files) {
    const destination = safePatternDestination(sourceRoot, file.path, projectKey);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, file.contents, 'utf8');
  }
  return {
    projectKey, rootDir,
    sourceFiles: [
      { path: 'vite.config.ts' },
      ...files.map(file => ({ path: 'src/' + file.path.replaceAll('\\', '/') })),
    ],
  };
}

async function checkExamples() {
  const projects = [];
  for (const pattern of patterns) projects.push(await materialize(pattern.patternId, pattern.source.files));

  // A represented template with an actual miss must fail under this same
  // check. This rules out a green result from an empty diagnostic projection.
  const source = patterns.find(pattern => pattern.patternId === 'form.native-submit').source.files;
  const controlFiles = source.map(file =>
    file.path === 'native-form-submit.html' ? { ...file, contents: file.contents + '<p>${missingPatternMember}</p>' } : file);
  const controlTemplate = controlFiles.find(file => file.path === 'native-form-submit.html').contents;
  const control = await materialize('missing-member-control', controlFiles);
  const runtime = await createSemanticRuntime({ workspaceRoot: fixtureRoot, projects: [...projects, control] });
  const failures = [];
  let templates = 0;
  for (const project of [...projects, control]) {
    const { projectKey } = project;
    const expected = project.sourceFiles.filter(file => file.path.endsWith('.html')).length;
    const answer = await runtime.answerAppQuery({
      projectKey, kind: SemanticAppQueryKind.AppDiagnostics,
      analysisDepth: 'binding-observation', diagnosticProjection: 'type-projection',
      includeAuthoringTemplates: true, page: { size: 50 }, appRetention: 'dispose-app',
    });
    assert.equal(answer.result, 'answered', projectKey + ': ' + answer.summary);
    assert.equal(answer.coverage, 'complete', projectKey + ': ' + answer.value.displayText);
    const { templateScope, rows } = answer.value;
    assert.equal(templateScope.representedCandidates, expected, projectKey + ': ' + answer.value.displayText);
    assert.equal(templateScope.candidateFiles, expected, projectKey);
    assert.equal(rows.length, answer.page.returnedRows, projectKey);
    if (project === control) {
      assert(rows.some(row => row.diagnosticKind === 'missing-expression-member'
        && row.source?.path === 'missing-member-control/src/native-form-submit.html'
        && controlTemplate.slice(row.source.start, row.source.end) === 'missingPatternMember'),
      'The deliberately missing template member was not diagnosed at its source.');
      continue;
    }
    templates += expected;
    if (answer.page.totalRows !== 0 || rows.length !== 0) {
      failures.push({ patternId: projectKey, diagnostics: rows.map(compactDiagnosticRow) });
    }
  }
  if (failures.length > 0) {
    process.stderr.write(`Pattern semantic diagnostics contract failed for ${failures.length} pattern(s).\n`);
    process.stderr.write(`${JSON.stringify(failures, null, 2)}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`Pattern semantic diagnostics contract passed for ${patterns.length} delivered patterns, ${templates} HTML files and a negative control.\n`);
  }
}

function compactDiagnosticRow(row) {
  return {
    diagnosticKind: row.diagnosticKind ?? null,
    frameworkCode: row.frameworkCode ?? row.frameworkErrorCode ?? row.code ?? null,
    summary: row.summary ?? null,
    source: row.source?.label ?? row.source?.path ?? null,
  };
}

function safePatternDestination(sourceRoot, filePath, patternId) {
  const root = path.resolve(sourceRoot);
  const destination = path.resolve(root, filePath);
  if (!destination.startsWith(root + path.sep)) {
    throw new Error(`${patternId} source file path escapes the pattern fixture root: ${filePath}`);
  }
  return destination;
}

async function assertPatternFixtureDependencies() {
  for (const packageName of patternFrameworkPackages) {
    const manifestPath = path.join(
      semanticRuntimePackageRoot,
      'node_modules',
      ...packageName.split('/'),
      'package.json',
    );
    let manifest;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch (cause) {
      throw new Error(
        `Missing semantic-runtime pattern fixture dependency '${packageName}' at ${manifestPath}. Run pnpm install at the repository root.`,
        { cause },
      );
    }
    if (manifest?.name !== packageName) {
      throw new Error(
        `Semantic-runtime pattern fixture dependency '${packageName}' resolved to manifest name '${String(manifest?.name)}' at ${manifestPath}.`,
      );
    }
  }

  // Exact linked-source resolution follows the direct `aurelia` package link into its physical workspace source.
  // A representative transitive workspace link proves that the Aurelia checkout's own dependency closure was bootstrapped too.
  const witnessManifestPath = path.join(
    aureliaWorkspaceRoot,
    'node_modules',
    ...aureliaBootstrapWitness.packageName.split('/'),
    'package.json',
  );
  const workspaceManifestPath = path.join(
    aureliaWorkspaceRoot,
    aureliaBootstrapWitness.workspacePackagePath,
    'package.json',
  );
  let witnessManifest;
  try {
    witnessManifest = JSON.parse(await fs.readFile(witnessManifestPath, 'utf8'));
  } catch (cause) {
    throw new Error(
      `Missing Aurelia workspace dependency closure witness '${aureliaBootstrapWitness.packageName}' at ${witnessManifestPath}. Run pnpm bootstrap:aurelia at the repository root.`,
      { cause },
    );
  }
  if (witnessManifest?.name !== aureliaBootstrapWitness.packageName) {
    throw new Error(
      `Aurelia workspace dependency closure witness '${aureliaBootstrapWitness.packageName}' resolved to manifest name '${String(witnessManifest?.name)}' at ${witnessManifestPath}. Run pnpm bootstrap:aurelia at the repository root.`,
    );
  }

  let installedManifestRealPath;
  let workspaceManifestRealPath;
  try {
    [installedManifestRealPath, workspaceManifestRealPath] = await Promise.all([
      fs.realpath(witnessManifestPath),
      fs.realpath(workspaceManifestPath),
    ]);
  } catch (cause) {
    throw new Error(
      `Unable to verify the linked Aurelia workspace dependency '${aureliaBootstrapWitness.packageName}'. Run pnpm bootstrap:aurelia at the repository root.`,
      { cause },
    );
  }
  if (path.relative(installedManifestRealPath, workspaceManifestRealPath) !== '') {
    throw new Error(
      `Aurelia workspace dependency '${aureliaBootstrapWitness.packageName}' at ${witnessManifestPath} does not link to ${workspaceManifestPath}. Run pnpm bootstrap:aurelia at the repository root.`,
    );
  }
}
