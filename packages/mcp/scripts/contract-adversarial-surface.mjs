import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { withTaskClient } from './contract-task-client.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AureliaMcpSemanticRuntimeAdapter,
  projectDetachedAureliaMcpResponse,
} from '../out/runtime-adapter.js';
import {
  expectedPatternCatalogCount,
  patternReleaseSentinels,
} from './pattern-sentinels.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const serverPath = path.join(repoRoot, 'packages/mcp/out/server.js');
const fixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/app-pattern-state-backed-form');
const openSeamSitesFixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/evaluation-open-seam-sites');
const frameworkCapabilityFixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/unregistered-plugin-resources');
const bindingUncertaintyFixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/select-multiple-binding-order');
const attributeInterpretationFixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/binding-uncertainty-explanation');
const attributeInterpretationOpenFixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/resource-registration-effective-definitions');
const typescriptDiagnosticsFixtureRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/typescript-project-diagnostics');
const projectConfigurationFixtureRoot = path.join(repoRoot, 'packages/mcp/fixtures/project-configuration-valid');
const projectConfigurationDiagnosticsFixtureRoot = path.join(repoRoot, 'packages/mcp/fixtures/project-configuration-diagnostics');

await withTaskClient(verifyDefaultSurface);

// Retain the specialist checks, including the independent raw JSON-RPC
// reader. None of these 19 operations should be registered by default.
const child = spawn(process.execPath, [serverPath, '--expert'], {
  cwd: repoRoot,
  stdio: ['pipe', 'pipe', 'pipe'],
});

let nextId = 1;
let buffer = '';
const pending = new Map();

child.stdout.setEncoding('utf8').on('data', (chunk) => {
  buffer += chunk;
  for (;;) {
    const lineEnd = buffer.indexOf('\n');
    if (lineEnd < 0) {
      return;
    }
    const line = buffer.slice(0, lineEnd).trim();
    buffer = buffer.slice(lineEnd + 1);
    if (line.length === 0) {
      continue;
    }
    const message = JSON.parse(line);
    if (message.id != null && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  }
});

child.stderr.on('data', (chunk) => {
  process.stderr.write(chunk);
});

try {
  const initializeResponse = await initialize();
  verifyServerInstructions(initializeResponse);
  await verifyOrientationResource();
  await verifyToolSurfaceBudget();
  await verifyToolInputSchemaDescriptions();
  await verifyNativeProjectConfigurations();
  await verifyPatternFollowUpHints();
  await verifyBundledDocsTools();
  await verifyStrictTopLevelEnvelope();
  await verifyStrictCuratedSelectors();
  await verifyPageClampAndTextPreview();
  await verifyObservedDependencyLocus();
  await verifyFrameworkCapabilityExplanation();
  await verifyBindingUncertaintyExplanation();
  await verifyAttributeInterpretationExplanation();
  await verifyWorkspaceOverviewContinuations();
  await verifyRoutedContinuationReplay();
  await verifyAnalysisDepthEnvelope();
  await verifyProfileDrivenRetention();
  await verifySourceFilePathUnsupportedPreflight();
  await verifyAnalysisCacheClearVocabulary();
  await verifyCacheWorkspaceDescriptorIdentity();
  await verifyDiagnosticTextPreviewIdentity();
  await verifyOpenSeamSitesPreview();
  await verifyCursorVocabulary();
  await verifyMissingWorkspaceRoot();
  await verifyInvalidProjectKeyRemedy();
  await verifyInvalidQueryKindRemedy();
  await verifyCursorOutOfRangeRemedy();
  await verifyDirectAdapterSourceFileGuard();
  console.log('MCP adversarial surface contract passed (default tasks and explicit expert).');
} finally {
  child.kill();
}

async function verifyDefaultSurface({ client, tools, names, call }) {
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'aurelia_check', 'aurelia_explain', 'aurelia_find_guidance', 'aurelia_framework',
    'aurelia_map', 'aurelia_migration', 'aurelia_read_guidance', 'aurelia_rename',
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations?.openWorldHint, false, tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.deepEqual(missingDescriptions(tool.inputSchema, tool.name), []);
  }
  const instructions = client.getInstructions();
  assert(instructions && !containsLocalPathOrScratchReference(instructions));
  for (const name of instructions.match(/\baurelia_[a-z_]+\b/gu) ?? []) {
    assert(names.has(name), 'Default server instructions point outside the current tool menu: ' + name);
  }

  // Invalid requests must neither silently broaden scope nor switch the
  // server to the old interface. A subsequent valid call must still work.
  const workspaceRoot = fixtureRoot;
  const bad = async (name, args, problem) => {
    const { text } = await call({ name, arguments: args }, { reject: true });
    assert.match(text, problem, name + ': ' + text);
  };
  await bad('aurelia_app_query', { workspaceRoot, queryKind: 'summary' }, /aurelia_app_query/u);
  await bad('aurelia_router_migration', { workspaceRoot }, /aurelia_router_migration/u);
  await bad('aurelia_map', { workspaceRoot: '.' }, /workspaceRoot/u);
  await bad('aurelia_check', { workspaceRoot, queryKind: 'routes' }, /queryKind/u);
  await bad('aurelia_check', { workspaceRoot, page: { pageSize: 1 } }, /pageSize/u);
  await bad('aurelia_explain', { workspaceRoot, filePath: 'src/app.html', line: 0, character: 1, offset: 2 }, /offset/u);
  await bad('aurelia_rename', { workspaceRoot, filePath: 'src/app.html', offset: Number.MAX_SAFE_INTEGER }, /offset/u);
  await bad('aurelia_migration', { workspaceRoot, compareTo: 'next' }, /compareTo/u);
  await bad('aurelia_migration', { workspaceRoot, compareTo: 'redesign-2595', area: 'templates' }, /routing/iu);
  await bad('aurelia_migration', { workspaceRoot, compareTo: 'freeze-5ca34bb1f0', siteId: 'site' }, /view=navigation/u);
  await bad('aurelia_migration', { workspaceRoot, compareTo: 'freeze-5ca34bb1f0', view: 'navigation', area: 'services' }, /routing only/u);
  await bad('aurelia_migration', { workspaceRoot, compareTo: '2.0.0-rc.2', view: 'navigation' }, /navigation/iu);
  await bad('aurelia_read_guidance', { patternId: 'missing-pattern' }, /aurelia_find_guidance/u);
  const { data } = await call({ name: 'aurelia_check', arguments: { workspaceRoot, since: 'not-a-session-baseline' } });
  assert.equal(data.value.comparison, 'unavailable');
  assert.equal(data.value.totals, undefined);
  const current = await call(data.value.checkCall);
  assert.equal(current.data.result, 'answered');
  assert.equal(current.data.value.projectKey, data.value.projectKey);
}

async function initialize() {
  const response = await call('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'adversarial-contract', version: '0' },
  });
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    method: 'notifications/initialized',
    params: {},
  }) + '\n');
  return response;
}

function verifyServerInstructions(response) {
  const instructions = response.result?.instructions;
  expect(typeof instructions === 'string' && instructions.includes('aurelia_workspace_overview'), 'Initialize response should include Aurelia MCP orientation instructions.');
  expect(instructions.includes('aurelia_project_configurations'), 'Initialize response should expose the native project-configuration query when configuration state matters.');
  expect(instructions.includes('aurelia_pattern_menu'), 'Initialize response should mention the Aurelia pattern menu for app-building examples.');
  expect(instructions.includes('support.followUp'), 'Initialize response should mention pattern follow-up hints.');
  expect(instructions.includes('aurelia_docs_search'), 'Initialize response should mention bundled docs search.');
  expect(instructions.includes('aurelia_docs_fetch'), 'Initialize response should mention bundled docs fetch.');
  expect(instructions.includes('no web requests'), 'Initialize response should state that docs grounding is local and offline.');
  expect(!instructions.includes('aurelia_app_builder'), 'Initialize response should not advertise retired app-builder tools.');
  expect(instructions.includes('page.size=0'), 'Server instructions should teach rollup-first page.size=0 usage.');
  expect(instructions.includes('auto-selects') || instructions.includes('auto-satisfies'), 'Server instructions should teach analysis-depth auto-selection.');
  expect(!containsLocalPathOrScratchReference(instructions), 'Server instructions should stay app-agnostic.');
}

async function verifyOrientationResource() {
  const listed = await call('resources/list', {});
  const resource = listed.result?.resources?.find((entry) => entry.uri === 'aurelia://semantic-runtime/orientation');
  expect(resource != null, 'Orientation resource should be advertised through resources/list.');
  const read = await call('resources/read', { uri: 'aurelia://semantic-runtime/orientation' });
  const text = read.result?.contents?.[0]?.text;
  expect(typeof text === 'string' && text.includes('## Golden Path'), 'Orientation resource should provide the full golden path.');
  expect(text.includes('aurelia_project_configurations'), 'Orientation resource should expose the native project-configuration query when configuration state matters.');
  expect(text.includes('aurelia_app_query_catalog'), 'Orientation resource should teach catalog-first query selection.');
  expect(text.includes('aurelia_pattern_example'), 'Orientation resource should teach pattern example fetch for source guidance.');
  expect(text.includes('support.followUp'), 'Orientation resource should teach semantic-runtime follow-up hints from pattern examples.');
  expect(text.includes('aurelia_docs_search'), 'Orientation resource should teach docs search before docs fetch.');
  expect(text.includes('no web requests'), 'Orientation resource should describe bundled docs as offline/local.');
  expect(!text.includes('aurelia_app_builder'), 'Orientation resource should not advertise retired app-builder tools.');
  expect(text.includes('sourceFile') && text.includes('result=unsupported'), 'Orientation resource should teach honest source-file selector rejection.');
  expect(!containsLocalPathOrScratchReference(text), 'Orientation resource should stay app-agnostic.');
}

async function verifyToolSurfaceBudget() {
  const response = await call('tools/list', {});
  const text = JSON.stringify(response.result);
  const surfaceBytes = Buffer.byteLength(text, 'utf8');
  const largestTools = [...(response.result?.tools ?? [])]
    .map((tool) => ({ name: tool.name, bytes: Buffer.byteLength(JSON.stringify(tool), 'utf8') }))
    .sort((left, right) => right.bytes - left.bytes)
    .slice(0, 4)
    .map((tool) => `${tool.name}=${tool.bytes}`)
    .join(', ');
  expect(
    surfaceBytes < 70_000,
    `tools/list should stay below the fixed 19-tool schema budget; observed ${surfaceBytes} bytes; largest tools: ${largestTools}.`,
  );
  expect(response.result?.tools?.length === 19, 'tools/list should advertise the expected public tool count.');
  const toolNames = new Set((response.result?.tools ?? []).map((tool) => tool.name));
  expect(toolNames.has('aurelia_pattern_menu'), 'tools/list should advertise aurelia_pattern_menu.');
  expect(toolNames.has('aurelia_pattern_example'), 'tools/list should advertise aurelia_pattern_example.');
  expect(toolNames.has('aurelia_docs_search'), 'tools/list should advertise aurelia_docs_search.');
  expect(toolNames.has('aurelia_docs_fetch'), 'tools/list should advertise aurelia_docs_fetch.');
  expect(toolNames.has('aurelia_project_configurations'), 'tools/list should advertise aurelia_project_configurations.');
  expect(!toolNames.has('aurelia_app_builder_catalog'), 'tools/list should not advertise retired app-builder catalog.');
  expect(!toolNames.has('aurelia_app_builder_query'), 'tools/list should not advertise retired app-builder query.');
  expect(!text.includes('sourceLowering') && !text.includes('targetCatalog') && !text.includes('inputReadiness'), 'tools/list should not expose old app-builder request vocabulary.');
}

async function verifyToolInputSchemaDescriptions() {
  const response = await call('tools/list', {});
  const tools = response.result?.tools ?? [];
  for (const tool of tools) {
    const missing = missingDescriptions(tool.inputSchema, tool.name);
    expect(missing.length === 0, `Tool ${tool.name} has undescribed input schema field(s): ${missing.join(', ')}`);
  }
  const appQuery = tools.find((tool) => tool.name === 'aurelia_app_query');
  const workspaceProperties = appQuery?.inputSchema?.properties ?? {};
  expect('projectRootHints' in workspaceProperties, 'Workspace tools should expose shared semantic project-root hints.');
  expect('excludedWorkspaceRoots' in workspaceProperties, 'Workspace tools should expose shared authored-source exclusions.');
  expect(!('projects' in workspaceProperties), 'Ordinary MCP tools should not repeat synthetic explicit-project boot inputs.');
  expect(!('storeKey' in workspaceProperties), 'Ordinary MCP tools should not expose runtime-only store namespaces.');
  expect(!('projectDiscovery' in workspaceProperties), 'Ordinary MCP tools should use shared project-marker discovery rather than consumer policy switches.');
  expect(JSON.stringify(appQuery?.inputSchema).includes('Check supportsSourceFile'), 'sourceFile schema description should point callers to supportsSourceFile.');
  expect(JSON.stringify(appQuery?.inputSchema).includes('result=unsupported'), 'sourceFilePath schema description should promise honest unsupported answers.');
  expect(JSON.stringify(appQuery?.inputSchema).includes('observedDependencyLocus'), 'Generic app-query schema should expose family-owned observed-dependency loci.');
  expect('frameworkCapability' in workspaceProperties, 'Generic app-query schema should expose the closed framework-capability explanation selector.');
  expect('resourceIdentityKey' in workspaceProperties, 'Generic app-query schema should expose the exact resource-identity explanation selector.');
  expect('templateResourceScopeIdentityKey' in workspaceProperties, 'Generic app-query schema should expose the exact template-resource-scope selector.');
  expect(
    JSON.stringify(workspaceProperties.frameworkCapability).includes('capability-demand rows and diagnostic continuations'),
    'Framework-capability selector should direct callers to engine-owned selector values without duplicating the vocabulary in every tool schema.',
  );
  const openSeamOverview = tools.find((tool) => tool.name === 'aurelia_open_seam_overview');
  expect(openSeamOverview?.description?.includes('unique authored source site'), 'Open-seam overview should describe its authored-site-first projection.');
  expect(!('detail' in (openSeamOverview?.inputSchema?.properties ?? {})), 'Open-seam overview should not advertise unsupported detail.');
  expect('page' in (openSeamOverview?.inputSchema?.properties ?? {}), 'Open-seam overview should retain its supported page selector.');
  const cursorInfo = tools.find((tool) => tool.name === 'aurelia_template_cursor_info');
  expect(!('page' in (cursorInfo?.inputSchema?.properties ?? {})), 'Template cursor info should not advertise unsupported paging.');
  expect('detail' in (cursorInfo?.inputSchema?.properties ?? {}), 'Template cursor info should retain its supported detail selector.');
  const completions = tools.find((tool) => tool.name === 'aurelia_template_completions');
  expect('page' in (completions?.inputSchema?.properties ?? {}), 'Template completions should retain its supported page selector.');
  expect('detail' in (completions?.inputSchema?.properties ?? {}), 'Template completions should retain its supported detail selector.');
  const projectConfigurations = tools.find((tool) => tool.name === 'aurelia_project_configurations');
  const configurationProperties = projectConfigurations?.inputSchema?.properties ?? {};
  expect('projectKey' in configurationProperties, 'Project configurations should expose the exact projectKey selector.');
  expect('sourceFilePaths' in configurationProperties, 'Project configurations should expose exact sourceFilePaths selection.');
  expect(!('sourceFilePath' in configurationProperties), 'Project configurations should not collapse its exact path set into a singular selector.');
  expect('page' in configurationProperties, 'Project configurations should expose runtime paging.');
  const cacheOverview = tools.find((tool) => tool.name === 'aurelia_analysis_cache_overview');
  const cacheProperties = cacheOverview?.inputSchema?.properties ?? {};
  expect('workspace' in cacheProperties, 'Cache overview should expose one exact nested semantic workspace selector.');
  expect(!('workspaceRoot' in cacheProperties) && !('projectRootHints' in cacheProperties), 'Cache overview should not expose a partial top-level workspace selector.');
  const appQueryCatalog = tools.find((tool) => tool.name === 'aurelia_app_query_catalog');
  expect(!('workspaceRoot' in (appQueryCatalog?.inputSchema?.properties ?? {})), 'Static app-query catalog should not open or label a workspace session.');
  expect(!('telemetry' in workspaceProperties), 'Ordinary MCP app queries should not expose runtime profiling controls.');
}

async function verifyNativeProjectConfigurations() {
  const all = await callTool('aurelia_project_configurations', {
    workspaceRoot: projectConfigurationFixtureRoot,
  });
  const allAnswer = all.result?.structuredContent?.value;
  const rows = allAnswer?.value?.rows;
  expect(allAnswer?.result === 'answered', 'Native project configurations should return an answered semantic-runtime result.');
  expect(Array.isArray(rows) && rows.length === 1, 'Omitted sourceFilePaths should select the fixture native configuration.');
  expect(path.resolve(rows[0]?.filePath ?? '') === path.resolve(projectConfigurationFixtureRoot, 'aurelia.project.json'), 'Native project configurations should preserve the exact runtime-owned config path.');
  expect(rows[0]?.appliedExcludedSourceRootDirs?.some((rootDir) => path.basename(rootDir) === 'golden'), 'Native project configurations should pass through the runtime-owned applied exclusion.');
  expect(rows[0]?.diagnosticCount === 0, 'Native project configurations should pass through the runtime-owned diagnostic count.');

  const exact = await callTool('aurelia_project_configurations', {
    workspaceRoot: projectConfigurationFixtureRoot,
    projectKey: rows[0]?.projectKey,
    sourceFilePaths: ['aurelia.project.json'],
    page: { size: 1_000 },
  });
  expect(exact.result?.structuredContent?.value?.value?.rows?.length === 1, 'Exact project/path selectors should preserve the matching native configuration.');
  expect(exact.result?.structuredContent?.value?.page?.size === 200, 'Project configuration paging should honor the MCP transport clamp.');

  const none = await callTool('aurelia_project_configurations', {
    workspaceRoot: projectConfigurationFixtureRoot,
    sourceFilePaths: [],
  });
  expect(none.result?.structuredContent?.value?.value?.rows?.length === 0, 'An explicit empty sourceFilePaths list should select no configurations.');

  const diagnostics = await callTool('aurelia_project_configurations', {
    workspaceRoot: projectConfigurationDiagnosticsFixtureRoot,
    view: 'diagnostics',
    sourceFilePaths: ['aurelia.project.json'],
    page: { size: 10 },
  });
  const diagnosticAnswer = diagnostics.result?.structuredContent?.value;
  const diagnosticRows = diagnosticAnswer?.value?.rows;
  expect(diagnosticAnswer?.result === 'answered', 'Native configuration diagnostics should remain app-world-free in a config-only workspace.');
  expect(diagnosticRows?.length === 1, 'Diagnostic view should expose the exact native configuration diagnostic row rather than only its count.');
  expect(diagnosticRows?.[0]?.diagnosticKind === 'aurelia-project-config-unknown-property', 'Diagnostic view should preserve semantic-runtime diagnostic vocabulary.');
  expect(diagnosticRows?.[0]?.message?.includes("property 'unexpected'"), 'Diagnostic view should preserve the actionable semantic-runtime message.');
  expect(path.resolve(diagnosticRows?.[0]?.source?.filePath ?? '') === path.resolve(projectConfigurationDiagnosticsFixtureRoot, 'aurelia.project.json'), 'Diagnostic view should preserve the exact config source path.');
  expect(typeof diagnosticRows?.[0]?.source?.start === 'number' && diagnosticRows[0].source.end > diagnosticRows[0].source.start, 'Diagnostic view should preserve the exact repair span.');
  expect(resultText(diagnostics).includes('aurelia-project-config-unknown-property'), 'Diagnostic text preview should make the exact diagnostic kind visible without inspecting raw JSON.');
  expect(!resultText(diagnostics).includes("property 'unexpected'.."), 'Diagnostic text preview should not duplicate terminal punctuation from runtime-owned messages.');

  const noDiagnostics = await callTool('aurelia_project_configurations', {
    workspaceRoot: projectConfigurationDiagnosticsFixtureRoot,
    view: 'diagnostics',
    sourceFilePaths: [],
  });
  expect(noDiagnostics.result?.structuredContent?.value?.value?.rows?.length === 0, 'Diagnostic view should preserve explicit empty path selection.');
}

async function verifyPatternFollowUpHints() {
  const fullMenu = await callTool('aurelia_pattern_menu', {});
  const fullMenuText = resultText(fullMenu);
  const fullMenuItems = structuredToolValue(fullMenu)?.items;
  expect(fullMenuText.includes('Pattern menu returned'), 'Pattern menu text should summarize returned pattern rows.');
  expect(fullMenuText.includes('component.local-collection'), 'Pattern menu text should name representative pattern ids.');
  expect(
    Array.isArray(fullMenuItems) && fullMenuItems.length === expectedPatternCatalogCount,
    `Pattern menu should expose the guarded ${expectedPatternCatalogCount}-pattern catalog.`,
  );
  expect(
    Buffer.byteLength(JSON.stringify(fullMenuItems), 'utf8') < 20_000,
    'Pattern menu should remain compact enough for a first-choice MCP lookup.',
  );
  expect(
    fullMenuItems.every((item) => {
      const keys = Object.keys(item).sort();
      return keys.join(',') === 'patternId,summary,title';
    }),
    'Pattern menu rows should stay compact: patternId, title, summary.',
  );

  const response = await callTool('aurelia_pattern_example', {
    patternId: 'router.route-parameters',
  });
  const exampleText = resultText(response);
  const value = structuredToolValue(response);
  const followUp = value?.support?.followUp;
  expect(exampleText.includes('Pattern router.route-parameters'), 'Pattern example text should name the fetched pattern.');
  expect(exampleText.includes('Follow-up:'), 'Pattern example text should summarize follow-up hints.');
  expect(Array.isArray(followUp) && followUp.length > 0, 'Pattern examples should return semantic-runtime follow-up hints.');
  expect(followUp.length <= 3, 'Pattern follow-up hints should stay compact.');
  expect(followUp.some((row) => row.tool === 'aurelia_router_overview'), 'Router patterns should point to router overview.');
  expect(followUp.some((row) => row.tool === 'aurelia_diagnostic_overview'), 'Pattern follow-up hints should include diagnostic overview when useful.');
  expect(
    followUp.some((row) => row.tool === 'aurelia_app_query' && row.queryKind === 'typescript-diagnostic-summary'),
    'Router patterns should include a compact TypeScript diagnostic follow-up.',
  );
  expect(JSON.stringify(value).includes('aurelia_app_builder') === false, 'Pattern follow-up hints should not reference retired app-builder tools.');

  for (const sentinel of patternReleaseSentinels) {
    const menu = await callTool('aurelia_pattern_menu', {
      query: sentinel.query,
    });
    const menuItems = structuredToolValue(menu)?.items;
    expect(
      Array.isArray(menuItems) && menuItems.some((item) => item.patternId === sentinel.patternId),
      `Pattern menu query "${sentinel.query}" should find ${sentinel.patternId}.`,
    );

    const latestResponse = await callTool('aurelia_pattern_example', {
      patternId: sentinel.patternId,
    });
    const latestValue = structuredToolValue(latestResponse);
    expect(latestValue?.patternId === sentinel.patternId, `Pattern example should return ${sentinel.patternId}.`);
    expectLatestPatternSupport(latestValue, sentinel);
  }
}

async function verifyBundledDocsTools() {
  const docsIndex = await call('resources/read', { uri: 'aurelia://docs/index' });
  const docsIndexText = docsIndex.result?.contents?.[0]?.text;
  const docsIndexValue = typeof docsIndexText === 'string' ? JSON.parse(docsIndexText) : undefined;
  expect(docsIndexValue?.tools?.includes('aurelia_docs_search'), 'Docs index resource should point to docs search.');
  expect(docsIndexValue?.tools?.includes('aurelia_docs_fetch'), 'Docs index resource should point to docs fetch.');
  expect(docsIndexValue?.markdownDocumentCount >= 600, 'Docs index resource should summarize the bundled docs corpus.');

  const search = await callTool('aurelia_docs_search', {
    query: 'route parameters loading',
    page: { size: 5 },
  });
  const searchValue = structuredToolValue(search);
  expect(Array.isArray(searchValue?.items) && searchValue.items.length > 0, 'Docs search should return compact docs rows.');
  expect(searchValue.items.some((item) => item.documentPath === 'router/route-parameters.md'), 'Docs search should find router route parameters.');
  expect(searchValue.items.every((item) => !item.documentPath.startsWith('router-direct/')), 'Docs search should permanently exclude router-direct rows.');
  expect(resultText(search).includes('Docs results for'), 'Docs search text preview should summarize returned docs rows.');

  const first = searchValue.items[0];
  const fetched = await callTool('aurelia_docs_fetch', {
    documentPath: first.documentPath,
    sectionAnchor: first.sectionAnchor,
    maxChars: 4000,
  });
  const fetchedValue = structuredToolValue(fetched);
  expect(fetchedValue?.documentPath === first.documentPath, 'Docs fetch should return the requested document path.');
  expect(Array.isArray(fetchedValue?.sections) && fetchedValue.sections.length >= 1, 'Docs fetch should return bounded section payloads.');
  expect(Array.isArray(fetchedValue?.availableSections) && fetchedValue.availableSections.length >= 1, 'Docs fetch should include available section summaries.');
  expect(resultText(fetched).includes('Fetched'), 'Docs fetch text preview should summarize fetched content.');

  const excluded = await callTool('aurelia_docs_fetch', {
    documentPath: 'router-direct/getting-started.md',
  });
  const excludedValue = structuredToolValue(excluded);
  expect(excludedValue?.cautions?.some((entry) => entry.includes('permanently excluded')), 'Explicit router-direct fetch should carry a permanent-exclusion caution.');
}

async function verifyStrictTopLevelEnvelope() {
  const response = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'source-files',
    pageSize: 3,
  });
  const text = resultText(response);
  expect(response.result?.isError === true, 'Unknown top-level app-query keys should fail SDK input validation.');
  expect(text.includes('pageSize'), 'Strict-envelope validation should name the unknown top-level key.');
}

async function verifyStrictCuratedSelectors() {
  const cursorInfo = await callTool('aurelia_template_cursor_info', {
    workspaceRoot: fixtureRoot,
    cursor: { filePath: 'src/app.html', line: 0, character: 0 },
    page: { size: 1 },
  });
  expect(cursorInfo.result?.isError === true, 'Template cursor info should reject unsupported page input at its curated schema boundary.');
  expect(resultText(cursorInfo).includes('page'), 'Template cursor page rejection should name the unsupported selector.');

  const openSeams = await callTool('aurelia_open_seam_overview', {
    workspaceRoot: openSeamSitesFixtureRoot,
    detail: 'handles',
  });
  expect(openSeams.result?.isError === true, 'Open-seam overview should reject unsupported detail input at its curated schema boundary.');
  expect(resultText(openSeams).includes('detail'), 'Open-seam detail rejection should name the unsupported selector.');
}

async function verifyPageClampAndTextPreview() {
  const response = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'binding-observed-dependencies',
    page: { size: 100000 },
  });
  const page = response.result?.structuredContent?.value?.page;
  expect(page?.size === 200, 'Oversized pages should be clamped to 200 rows.');
  expect(page?.requestedSize === 100000, 'Clamped pages should retain the caller-requested size.');
  expect(page?.clamped === true, 'Clamped pages should report clamped=true.');
  expect(page?.byteClamped === true, 'Dense row families should stop before 200 rows when the public row payload budget is reached.');
  expect(page?.returnedRows < 200, 'Dense row payload budget should reduce returnedRows below the row-count clamp.');
  expect(typeof page?.nextCursor === 'string', 'Byte-clamped dense row pages should still provide a next cursor.');
  expect(page?.estimatedRowsJsonBytes <= page?.maxRowsJsonBytes, 'Byte-clamped page should report an estimated row payload within the public budget.');
  const text = resultText(response);
  expect(text.includes('Clamped requested size 100000 to max 200'), 'Text content should mention page-size clamping.');
  expect(text.includes('Row payload target stopped this page'), 'Text content should mention byte-target pagination.');
  expect(text.includes('Rows:'), 'Text content should include a bounded row preview for row answers.');
}

async function verifyObservedDependencyLocus() {
  const first = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'binding-observed-dependencies',
    page: { size: 1 },
  });
  const firstRow = first.result?.structuredContent?.value?.value?.rows?.[0];
  expect(typeof firstRow?.rowKey === 'string', 'Observed-dependency rows should expose an answer-local row key.');
  if (typeof firstRow?.rowKey !== 'string') {
    return;
  }
  const selected = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'binding-observed-dependencies',
    observedDependencyLocus: {
      kind: 'row',
      rowKey: firstRow.rowKey,
    },
    page: { size: 10 },
  });
  const selectedRows = selected.result?.structuredContent?.value?.value?.rows;
  expect(
    Array.isArray(selectedRows)
      && selectedRows.length === 1
      && selectedRows[0]?.rowKey === firstRow.rowKey,
    'MCP should preserve an observed-dependency row locus through strict schema validation and adapter projection.',
  );
}

async function verifyFrameworkCapabilityExplanation() {
  const input = {
    workspaceRoot: frameworkCapabilityFixtureRoot,
    queryKind: 'framework-capability-explanation',
    cursor: {
      filePath: 'src/unregistered-plugin-resources-app.html',
      line: 0,
      character: 8,
      offset: 8,
    },
    frameworkCapability: 'router.default-resources',
  };
  const response = await callTool('aurelia_app_query', input);
  const answer = response.result?.structuredContent?.value;
  expect(response.result?.isError !== true, 'Generic MCP app-query should admit a valid closed framework-capability selector.');
  expect(answer?.result === 'answered', 'Framework-capability explanation should retain the semantic answer envelope through MCP.');
  expect(answer?.selection === 'exact', 'Framework-capability explanation should retain exact cursor selection through MCP.');
  expect(
    answer?.value?.explanation?.subject?.requiredCapability === 'router.default-resources',
    'MCP should preserve the exact explained capability subject.',
  );
  expect(
    answer?.value?.explanation?.conclusion?.kind === 'not-admitted',
    'MCP should preserve the engine-owned not-admitted conclusion.',
  );
  expect(
    Array.isArray(answer?.value?.explanation?.nextSteps)
      && answer.value.explanation.nextSteps.length <= 3,
    'MCP should preserve the bounded engine-owned explanation actions.',
  );

  const invalid = await callTool('aurelia_app_query', {
    ...input,
    frameworkCapability: 'router.not-a-capability',
  });
  expect(invalid.result?.isError === true, 'MCP should reject unknown framework capabilities at its closed schema boundary.');
  expect(resultText(invalid).includes('frameworkCapability'), 'Unknown capability rejection should name the invalid selector.');
}

async function verifyBindingUncertaintyExplanation() {
  const openQuery = {
    kind: 'binding-uncertainty-explanation',
    cursor: {
      filePath: 'src/select-multiple-binding-order-app.html',
      line: 15,
      character: 20,
      offset: 538,
    },
  };
  const open = await callTool('aurelia_app_query', {
    workspaceRoot: bindingUncertaintyFixtureRoot,
    queryKind: openQuery.kind,
    cursor: openQuery.cursor,
  });
  const openAnswer = open.result?.structuredContent?.value;
  expect(open.result?.isError !== true, 'Generic MCP app-query should admit a cursor-selected binding uncertainty explanation.');
  expect(openAnswer?.result === 'answered', 'Binding uncertainty should retain the semantic answer envelope through MCP.');
  expect(openAnswer?.selection === 'exact', 'Binding uncertainty should retain exact cursor selection through MCP.');
  expect(openAnswer?.value?.explanation?.uncertainty?.state === 'open', 'The nullable multi-select binding should retain its engine-owned open uncertainty.');
  expect(openAnswer?.value?.explanation?.subject?.bindingKind === 'property', 'MCP should preserve the exact PropertyBinding subject.');
  expect(
    Array.isArray(openAnswer?.value?.explanation?.evidence?.lanes)
      && openAnswer.value.explanation.evidence.lanes.length > 0,
    'MCP should preserve the typed binding data-flow evidence lanes.',
  );
  expect(
    Array.isArray(openAnswer?.value?.explanation?.nextSteps)
      && openAnswer.value.explanation.nextSteps.length <= 3,
    'MCP should preserve the bounded engine-owned binding explanation actions.',
  );

  const closedCursor = {
    filePath: 'src/select-multiple-binding-order-app.html',
    line: 0,
    character: 20,
    offset: 20,
  };
  const closed = await callTool('aurelia_app_query', {
    workspaceRoot: bindingUncertaintyFixtureRoot,
    queryKind: 'binding-uncertainty-explanation',
    cursor: closedCursor,
  });
  const closedAnswer = closed.result?.structuredContent?.value;
  expect(closedAnswer?.selection === 'exact', 'A fully proved binding should remain an exact semantic subject.');
  expect(closedAnswer?.value?.explanation?.uncertainty?.state === 'closed', 'A fully proved binding should not manufacture uncertainty.');
  expect(closedAnswer?.value?.explanation?.conclusion?.kind === 'flow-proved', 'A fully proved binding should retain the engine-owned proved conclusion.');

  const absent = await callTool('aurelia_app_query', {
    workspaceRoot: bindingUncertaintyFixtureRoot,
    queryKind: 'binding-uncertainty-explanation',
    cursor: {
      filePath: 'src/select-multiple-binding-order-app.html',
      line: 14,
      character: 0,
    },
  });
  expect(absent.result?.structuredContent?.value?.selection === 'absent', 'A non-binding locus should fail closed as an absent subject.');

  const batch = await callTool('aurelia_app_query_batch', {
    workspaceRoot: bindingUncertaintyFixtureRoot,
    queries: [openQuery, {
      kind: 'binding-uncertainty-explanation',
      cursor: closedCursor,
    }],
  });
  const batchRows = batch.result?.structuredContent?.value?.value?.rows;
  expect(
    Array.isArray(batchRows)
      && batchRows.length === 2
      && batchRows[0]?.answer?.selection === 'exact'
      && batchRows[1]?.answer?.selection === 'exact',
    'Generic MCP batch queries should preserve both open and proved binding explanation envelopes.',
  );

  const unsupportedSelector = await callTool('aurelia_app_query', {
    workspaceRoot: bindingUncertaintyFixtureRoot,
    queryKind: 'binding-uncertainty-explanation',
    cursor: openQuery.cursor,
    frameworkCapability: 'router.default-resources',
  });
  expect(
    unsupportedSelector.result?.structuredContent?.value?.result === 'unsupported',
    'Binding uncertainty should reject an unrelated framework-capability selector instead of silently ignoring it.',
  );
}

async function verifyAttributeInterpretationExplanation() {
  const exactQuery = {
    kind: 'attribute-interpretation-explanation',
    cursor: {
      filePath: 'src/exact-app.html',
      line: 9,
      character: 12,
    },
  };
  const exact = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: exactQuery.kind,
    cursor: exactQuery.cursor,
  });
  const exactAnswer = exact.result?.structuredContent?.value;
  expect(exact.result?.isError !== true, 'Generic MCP app-query should admit a cursor-selected attribute interpretation explanation.');
  expect(exactAnswer?.result === 'answered', 'Attribute interpretation should retain the semantic answer envelope through MCP.');
  expect(exactAnswer?.selection === 'exact', 'Attribute interpretation should retain exact attribute-name selection through MCP.');
  expect(exactAnswer?.value?.explanation?.subject?.rawName === 'click.trigger', 'MCP should preserve the exact authored attribute-name subject.');
  expect(exactAnswer?.value?.explanation?.conclusion?.kind !== 'plain-attribute', 'An Aurelia binding command should preserve an Aurelia-shaped engine conclusion.');
  expect(exactAnswer?.value?.explanation?.currentness?.authority === 'answer-analysis-basis', 'MCP should preserve engine-owned answer currentness.');
  expect(
    Array.isArray(exactAnswer?.value?.explanation?.nextSteps)
      && exactAnswer.value.explanation.nextSteps.length <= 3,
    'MCP should preserve the bounded engine-owned attribute explanation actions.',
  );

  const plainCursor = {
    filePath: 'src/exact-app.html',
    line: 3,
    character: 5,
  };
  const plain = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: plainCursor,
  });
  const plainAnswer = plain.result?.structuredContent?.value;
  expect(plainAnswer?.selection === 'exact', 'A plain authored attribute should remain an exact semantic subject rather than disappear.');
  expect(plainAnswer?.value?.explanation?.subject?.rawName === 'href', 'Plain-attribute truth should remain attached to the exact authored name.');
  expect(plainAnswer?.value?.explanation?.conclusion?.kind === 'plain-attribute', 'Generic MCP should preserve the engine-owned plain-attribute conclusion without inventing Aurelia work.');

  const absent = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: {
      filePath: 'src/exact-app.html',
      line: 9,
      character: 27,
    },
  });
  expect(absent.result?.structuredContent?.value?.selection === 'absent', 'A non-attribute-name locus should fail closed as an absent subject.');

  const ambiguous = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: {
      filePath: 'src/shared-app.html',
      line: 0,
      character: 12,
    },
  });
  const ambiguousAnswer = ambiguous.result?.structuredContent?.value;
  expect(ambiguousAnswer?.selection === 'ambiguous', 'Equal minimal compilation contexts should remain ambiguous through generic MCP.');
  expect(
    Array.isArray(ambiguousAnswer?.value?.contenders)
      && ambiguousAnswer.value.contenders.length === 2
      && ambiguousAnswer.value.explanation == null,
    'Generic MCP should preserve both attribute contenders without choosing one.',
  );

  const batch = await callTool('aurelia_app_query_batch', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queries: [exactQuery, {
      kind: 'attribute-interpretation-explanation',
      cursor: plainCursor,
    }],
  });
  const batchRows = batch.result?.structuredContent?.value?.value?.rows;
  expect(
    Array.isArray(batchRows)
      && batchRows.length === 2
      && batchRows[0]?.answer?.selection === 'exact'
      && batchRows[1]?.answer?.selection === 'exact',
    'Generic MCP batch queries should preserve both Aurelia-shaped and plain attribute explanation envelopes.',
  );

  const unsupportedSelector = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: exactQuery.cursor,
    frameworkCapability: 'router.default-resources',
  });
  expect(
    unsupportedSelector.result?.structuredContent?.value?.result === 'unsupported',
    'Attribute interpretation should reject an unrelated framework-capability selector instead of silently ignoring it.',
  );

  const missingCursor = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
  });
  const missingCursorAnswer = missingCursor.result?.structuredContent?.value;
  expect(missingCursor.result?.isError !== true, 'A missing semantic cursor should remain an ordinary fail-closed answer, not a transport failure.');
  expect(
    missingCursorAnswer?.result === 'answered'
      && missingCursorAnswer?.selection === 'absent'
      && missingCursorAnswer?.value?.explanation == null,
    'Attribute interpretation should preserve the engine-owned absent answer when no cursor is supplied.',
  );

  const malformedCursor = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: {
      filePath: 'src/exact-app.html',
      line: -1,
      character: 0,
    },
  });
  expect(malformedCursor.result?.isError === true, 'A malformed attribute cursor should be rejected at the generic MCP schema boundary.');
  expect(resultText(malformedCursor).includes('cursor'), 'Malformed cursor rejection should name the invalid cursor carrier.');

  const open = await callTool('aurelia_app_query', {
    workspaceRoot: attributeInterpretationOpenFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: {
      filePath: 'src/effective-definitions-app.html',
      line: 21,
      character: 15,
    },
  });
  const openAnswer = open.result?.structuredContent?.value;
  expect(openAnswer?.selection === 'exact', 'An executable but unmodeled binding command should remain an exact attribute subject.');
  expect(
    openAnswer?.coverage === 'open'
      && openAnswer?.value?.explanation?.conclusion?.kind === 'open'
      && openAnswer?.value?.explanation?.uncertainty?.state === 'open',
    'Generic MCP should preserve the engine-owned open attribute interpretation envelope.',
  );
  expect(
    openAnswer?.value?.explanation?.uncertainty?.reasons?.includes('binding-command-lowering-open')
      && openAnswer?.value?.explanation?.evidence?.lowerings?.some((row) => row.commandName === 'shared' && row.state === 'open')
      && openAnswer?.value?.explanation?.evidence?.blockers?.some((row) => row.kind === 'open-lowering'),
    'Generic MCP should retain open-lowering evidence without inventing a successful resolution chain.',
  );

  const truncatedAnswer = {
    schemaVersion: '0.2',
    result: 'answered',
    selection: 'exact',
    coverage: 'truncated',
    summary: 'Aurelia compiled this attribute, but source discovery was truncated.',
    analysisBasis: { sourceWorldRevision: 'semantic-source-world:mcp-truncated-contract' },
    value: {
      displayText: 'Aurelia compiled this attribute, but source discovery was truncated.',
      projectKey: 'attribute-interpretation-explanation-truncated',
      explanation: {
        subject: { rawName: 'click.trigger' },
        conclusion: { kind: 'instruction-backed' },
        uncertainty: {
          state: 'truncated',
          reasons: ['source-discovery-truncated'],
          explanation: 'Source discovery was truncated.',
        },
        currentness: { authority: 'answer-analysis-basis' },
        nextSteps: [],
      },
      contenders: [],
    },
    page: null,
  };
  const serializationProbeSessions = {
    run: async (_options, operation) => operation({
      runtime: {
        answerAppQuery: async (query) => {
          expect(query.kind === 'attribute-interpretation-explanation', 'Generic MCP should route the attribute explanation query kind unchanged.');
          return truncatedAnswer;
        },
      },
    }, null),
  };
  const serializationProbe = new AureliaMcpSemanticRuntimeAdapter(serializationProbeSessions);
  const projected = await serializationProbe.appQuery({
    workspaceRoot: attributeInterpretationFixtureRoot,
    queryKind: 'attribute-interpretation-explanation',
    cursor: exactQuery.cursor,
  }, projectDetachedAureliaMcpResponse);
  expect(projected.value?.coverage === 'truncated', 'Generic MCP should preserve a truncated attribute answer envelope.');
  expect(
    projected.value?.value?.explanation?.uncertainty?.state === 'truncated'
      && projected.value?.value?.explanation?.uncertainty?.reasons?.includes('source-discovery-truncated'),
    'Generic MCP detachment should preserve typed truncated uncertainty without weakening it to an inferred success.',
  );
}

async function verifyWorkspaceOverviewContinuations() {
  const response = await callTool('aurelia_workspace_overview', {
    workspaceRoot: fixtureRoot,
  });
  const answer = response.result?.structuredContent?.value;
  expect(Array.isArray(answer?.continuations), 'Workspace overview should expose structured continuations.');
  expect(answer.continuations.some((row) => row.targetQueryKind === 'app-overview'), 'Workspace overview continuations should include app-overview.');
  expect(answer.continuations.some((row) => row.targetQueryKind === 'app-diagnostic-summary'), 'Workspace overview continuations should include diagnostic summary.');
}

async function verifyRoutedContinuationReplay() {
  const workspaceRoot = path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/app-pattern-routed-state-backed-form');
  const callAnswer = async (name, args) => {
    const response = await callTool(name, { workspaceRoot, ...args });
    const answer = response.result?.structuredContent?.value;
    expect(answer?.result === 'answered', `${name} must answer over stdio: ${resultText(response)}`);
    return answer;
  };
  const next = answer => answer.continuations?.find(row => row.kind === 'next-page')?.targetQuery;
  const replay = async (target, check, scope = {}) => {
    expect(target != null && !('inquiryProfile' in target), 'A public target must omit runtime-only policy.');
    const { kind: queryKind, ...selectors } = target;
    const single = await callAnswer('aurelia_app_query', { ...scope, queryKind, ...selectors });
    const batch = await callAnswer('aurelia_app_query_batch', { ...scope, queries: [target] });
    for (const answer of [single, batch.value.rows[0].answer]) {
      expect(answer.result === 'answered', `Child ${queryKind} must also answer: ${answer.summary}`);
      check(answer);
    }
  };

  const routes = { queryKind: 'routes', page: { size: 1 } };
  const first = await callAnswer('aurelia_app_query', routes);
  expect(first.value.rows[0]?.id === 'form', 'The first cold route should be form.');
  const checkSecondRoute = answer => {
    expect(answer.page.cursor === first.page.nextCursor && answer.value.rows[0]?.id === 'summary'
      && answer.value.rows[0]?.source?.path === 'src/app.ts', 'The emitted page must reach the second route declaration.');
  };
  await replay(next(first), checkSecondRoute);
  const overview = await callAnswer('aurelia_router_overview', { rowPageSize: 1 });
  await replay(next(overview.value.routes), checkSecondRoute);
  const nested = await callAnswer('aurelia_app_query_batch', {
    queries: [{ kind: 'router-overview', rowPageSize: 1 }],
  });
  await replay(next(nested.value.rows[0].answer.value.routes), checkSecondRoute);

  const kernel = { workspaceRoot: path.join(repoRoot, 'packages/semantic-runtime/fixtures/pressure/kernel-api-errors') };
  const app = await callAnswer('aurelia_app_overview', { ...kernel, diagnosticPageSize: 1, appRetention: 'retain-app' });
  const diagnosticSample = app.value.diagnostics;
  expect(app.analysisDepth === 'runtime-topology' && diagnosticSample.page.totalRows > 1,
    'The retained app overview must issue a shallow diagnostic cursor.');
  await replay(next(diagnosticSample), answer => {
    expect(answer.analysisDepth === app.analysisDepth && answer.page.cursor === diagnosticSample.page.nextCursor
      && answer.page.totalRows === diagnosticSample.page.totalRows && answer.value.rows.length === 1,
    'The embedded available-products page must retain its issuer, not replace it with a deeper analysis.');
  }, kernel);

  for (const appRetention of ['retain-app', 'dispose-app']) {
    const sourceBatch = await callAnswer('aurelia_app_query_batch', { appRetention, queries: [
      { kind: 'routes', page: { size: 0 } },
      { kind: 'source-files', page: { size: 0 } },
    ] });
    const files = sourceBatch.value.rows[1].answer;
    await replay(next(files), answer => {
      expect(answer.page.cursor === files.page.nextCursor && answer.value.rows.some(row => row.path === 'src/app.ts'),
        'A project-frame child retains a project-frame cursor, independently of app disposal.');
    });
  }

  const mixedBreadth = await callAnswer('aurelia_app_query_batch', { queries: [
    { kind: 'runtime-watchers' },
    { kind: 'template-compilations', page: { size: 0 } },
  ] });
  const sample = mixedBreadth.value.rows[1].answer;
  const target = next(sample);
  expect(target?.templateAnalysisBreadth === 'app-aggregate', 'A mixed-batch page must carry its wider application graph.');
  await replay(target, answer => {
    expect(answer.templateAnalysisBreadth === 'app-aggregate' && answer.value.rows.length > 0
      && answer.page.cursor === sample.page.nextCursor, 'A child replay must reopen the issuing graph, not resource-local.');
  });

  const released = await callAnswer('aurelia_app_query', { ...routes, appRetention: 'dispose-app' });
  expect(released.page.nextCursor == null && !released.page.exhausted && next(released) == null
    && released.summary.includes('retain-app'), 'Disposal must not advertise a dead route cursor.');
  const zero = await callAnswer('aurelia_diagnostic_overview', { page: { size: 0 } });
  expect(zero.value.totalDiagnosticRows === 1 && zero.value.rows.length === 0
    && zero.value.displayText.includes('covering 0 of 1') && zero.value.displayText.includes('warning=1')
    && !zero.value.displayText.includes('Clusters: .'), 'Empty samples must still report the full warning total.');
  const site = 'src/components/state-backed-form.html@25..36';
  await replay(next(zero), answer => {
    expect(answer.value.rows[0]?.sampleSources?.[0]?.label === site, 'The summary target must recover the cited warning.');
  });
  for (const appRetention of ['dispose-app', 'retain-app']) {
    const diagnostics = await callAnswer('aurelia_app_diagnostics', { appRetention });
    const issue = diagnostics.continuations.find(row => row.targetQueryKind === 'observation-issues');
    expect(issue?.evidence.sourceFacts.some(fact => fact.source.label === site), 'The continuation should identify the warning source.');
    await replay(issue.targetQuery, answer => {
      expect(answer.analysisDepth === 'binding-observation' && answer.value.rows.some(row =>
        row.issueKind === 'non-trackable-template-method-call' && row.source?.label === site
      ), 'A fresh or retained observation query must find the warning, not just validate.');
    });
  }
  const mixed = await callTool('aurelia_app_query_batch', {
    workspaceRoot, queries: [{ kind: 'routes' }, { kind: 'routes', sourceFile: { filePath: 'src/app.html' } }],
  });
  expect(resultText(mixed).includes('#2 routes result=unsupported'), 'Batch text must report unsupported children.');
  for (const [tool, args] of [
    ['aurelia_app_query', { ...routes, inquiryProfile: 'mcp-orientation' }],
    ['aurelia_app_query_batch', { queries: [{ kind: 'routes', inquiryProfile: 'mcp-orientation' }] }],
  ]) {
    const rejected = await callTool(tool, { workspaceRoot, ...args });
    expect(rejected.result?.isError === true && resultText(rejected).includes('inquiryProfile'),
      `${tool} must still reject internal fields on input.`);
  }
}

async function verifyAnalysisDepthEnvelope() {
  const response = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'binding-data-flow-summary',
    page: { size: 0 },
  });
  const answer = response.result?.structuredContent?.value;
  expect(answer?.analysisDepth === 'binding-observation', `Binding data-flow summary should report binding-observation analysisDepth, observed ${answer?.analysisDepth}.`);
  expect(resultText(response).includes('Analysis depth used: binding-observation'), 'Text preview should expose answer analysis depth.');
}

async function verifyProfileDrivenRetention() {
  const automatic = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'resource-definitions',
    detail: 'handles',
    page: { size: 1 },
  });
  expect(automatic.result?.isError !== true, 'Omitted appRetention should let semantic-runtime select retention for handle-bearing answers.');
  expect(automatic.result?.structuredContent?.value?.result === 'answered', 'Profile-retained handle detail should return an answered semantic result.');

  const automaticBatch = await callTool('aurelia_app_query_batch', {
    workspaceRoot: fixtureRoot,
    queries: [{
      kind: 'resource-definitions',
      detail: 'handles',
      page: { size: 1 },
    }],
  });
  expect(automaticBatch.result?.isError !== true, 'Omitted batch appRetention should also let semantic-runtime select retention for handle-bearing answers.');
  expect(automaticBatch.result?.structuredContent?.value?.result === 'answered', 'Profile-retained handle detail should answer through the batch adapter path.');

  const incompatible = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'resource-definitions',
    detail: 'handles',
    appRetention: 'dispose-app',
    page: { size: 1 },
  });
  expect(incompatible.result?.isError === true, 'Explicit dispose-app should remain incompatible with handle-bearing answers.');
  expect(resultText(incompatible).includes("detail='handles'"), 'Explicit retention incompatibility should explain the handle-detail constraint.');
}

async function verifySourceFilePathUnsupportedPreflight() {
  const response = await callTool('aurelia_app_overview', {
    workspaceRoot: fixtureRoot,
    sourceFilePath: 'src/app.ts',
  });
  const answer = response.result?.structuredContent?.value;
  expect(answer?.result === 'unsupported', 'sourceFilePath on an unsupported query family should return result=unsupported.');
  expect(answer?.value?.unsupportedFields?.includes('sourceFile'), 'Unsupported sourceFilePath should be normalized into the runtime sourceFile selector preflight.');
  expect(resultText(response).includes('does not support sourceFile'), 'Unsupported sourceFilePath text should explain that the query cannot honor file scoping.');
}

async function verifyAnalysisCacheClearVocabulary() {
  await callTool('aurelia_app_overview', {
    workspaceRoot: fixtureRoot,
    appRetention: 'retain-app',
  });
  const overviewBefore = await callTool('aurelia_analysis_cache_overview', {
    workspace: { workspaceRoot: fixtureRoot },
  });
  const beforeValue = overviewBefore.result?.structuredContent?.value;
  const beforeSession = beforeValue?.sessions?.find((session) => session.workspaceDescriptor?.workspaceRoot === fixtureRoot);
  expect(beforeSession?.analysisCache?.value?.cachedAppCount >= 1, 'Retained app overview should create at least one cached app epoch for cache-clear testing.');

  const cleared = await callTool('aurelia_clear_analysis_cache', {
    workspace: { workspaceRoot: fixtureRoot },
  });
  const clearValue = cleared.result?.structuredContent?.value;
  expect(clearValue?.remainingCachedApps === 0, 'Cache clear should report zero remaining app epochs for the selected fixture session.');
  expect(typeof clearValue?.retainedWorkspaceKernelRecords === 'number', 'Cache clear should expose retained workspace kernel records explicitly.');
  const clearText = resultText(cleared);
  expect(clearText.includes('app-epoch kernel record'), 'Cache-clear text should distinguish app-epoch kernel disposal from session kernel retention.');
  expect(clearText.includes('boot/source-discovery'), 'Cache-clear text should explain retained workspace-kernel records.');
  expect(clearText.includes('preserve policy keeps warm TypeScript dependency/lib source files'), 'Cache-clear text should explain the default dependency cache policy.');

  const overviewAfter = await callTool('aurelia_analysis_cache_overview', {
    workspace: { workspaceRoot: fixtureRoot },
  });
  const afterValue = overviewAfter.result?.structuredContent?.value;
  const afterSession = afterValue?.sessions?.find((session) => session.workspaceDescriptor?.workspaceRoot === fixtureRoot);
  expect(afterSession?.analysisCache?.value?.cachedAppCount === 0, 'Analysis-cache overview should agree that selected app epochs were cleared.');
}

async function verifyCacheWorkspaceDescriptorIdentity() {
  const invalidSelector = await callTool('aurelia_analysis_cache_overview', {
    workspace: { projectRootHints: [fixtureRoot] },
  });
  expect(invalidSelector.result?.isError === true, 'A cache boundary selector without workspaceRoot should be rejected rather than interpreted against process cwd.');

  await callTool('aurelia_app_overview', {
    workspaceRoot: fixtureRoot,
    appRetention: 'retain-app',
  });
  const hintedApp = await callTool('aurelia_app_overview', {
    workspaceRoot: fixtureRoot,
    projectRootHints: [fixtureRoot],
    appRetention: 'retain-app',
  });
  const hintedAppDescriptor = hintedApp.result?.structuredContent?.workspaceDescriptor;
  expect(hintedAppDescriptor?.workspaceRoot === fixtureRoot, 'Workspace-scoped responses should return the exact normalized shared descriptor.');
  expect(hintedAppDescriptor?.projectTopology?.kind === 'discover', 'Ordinary MCP responses should identify shared discovery topology.');
  expect(hintedAppDescriptor?.projectTopology?.projectRootHints?.length === 1, 'Workspace responses should preserve root hints so callers can reuse the exact source-world boundary.');

  const allBeforeCatalog = await callTool('aurelia_analysis_cache_overview', {});
  const beforeCatalogValue = allBeforeCatalog.result?.structuredContent?.value;
  const catalog = await callTool('aurelia_app_query_catalog', { group: 'template' });
  expect(catalog.result?.isError !== true, 'Static app-query catalog should answer without a workspace session.');
  expect(catalog.result?.structuredContent?.workspaceRoot == null, 'Static app-query catalog should not claim a workspace label.');
  expect(catalog.result?.structuredContent?.workspaceDescriptor == null, 'Static app-query catalog should not claim a semantic workspace descriptor.');
  const allAfterCatalog = await callTool('aurelia_analysis_cache_overview', {});
  expect(
    allAfterCatalog.result?.structuredContent?.value?.totalSessions === beforeCatalogValue?.totalSessions,
    'Static app-query catalog should not create a hidden default-descriptor runtime session.',
  );

  const defaultOverview = await callTool('aurelia_analysis_cache_overview', {
    workspace: { workspaceRoot: fixtureRoot },
  });
  const defaultValue = defaultOverview.result?.structuredContent?.value;
  expect(defaultOverview.result?.structuredContent?.workspaceDescriptor?.projectTopology?.projectRootHints?.length === 0, 'Exact cache selectors should return their shared descriptor at the response boundary.');
  expect(defaultValue?.matchingSessions === 1, 'Default cache selector should identify one exact semantic workspace descriptor.');
  expect(defaultValue?.sessions?.[0]?.workspaceDescriptor?.projectTopology?.projectRootHints?.length === 0, 'Default cache session summary should expose its empty hint set through the shared descriptor.');

  const hintedOverview = await callTool('aurelia_analysis_cache_overview', {
    workspace: { workspaceRoot: fixtureRoot, projectRootHints: [fixtureRoot] },
  });
  const hintedValue = hintedOverview.result?.structuredContent?.value;
  expect(hintedValue?.matchingSessions === 1, 'Hinted cache selector should identify one exact semantic workspace descriptor.');
  expect(hintedValue?.sessions?.[0]?.workspaceDescriptor?.projectTopology?.projectRootHints?.length === 1, 'Hinted cache session summary should preserve its shared root-hint fact.');

  await callTool('aurelia_clear_analysis_cache', {
    workspace: { workspaceRoot: fixtureRoot },
  });
  const hintedAfterDefaultClear = await callTool('aurelia_analysis_cache_overview', {
    workspace: { workspaceRoot: fixtureRoot, projectRootHints: [fixtureRoot] },
  });
  expect(
    hintedAfterDefaultClear.result?.structuredContent?.value?.sessions?.[0]?.analysisCache?.value?.cachedAppCount >= 1,
    'Clearing one descriptor must not cross-clear a session whose shared root-hint boundary differs.',
  );
}

async function verifyDiagnosticTextPreviewIdentity() {
  const response = await callTool('aurelia_app_query', {
    workspaceRoot: typescriptDiagnosticsFixtureRoot,
    queryKind: 'typescript-diagnostics',
    page: { size: 3 },
  });
  const text = resultText(response);
  expect(text.includes('typescript-project-diagnostics-state.ts@49..56'), 'Diagnostic row previews should preserve source filename and span in text.');
  expect(text.includes('Type \'number\' is not assignable to type \'string\'.'), 'Diagnostic row previews should include actionable message text.');
}

async function verifyOpenSeamSitesPreview() {
  const response = await callTool('aurelia_open_seam_overview', {
    workspaceRoot: openSeamSitesFixtureRoot,
    sourceFilePath: 'src/app.ts',
    openSeamKindKey: 'evaluation.unresolved-identifier',
    page: { size: 10 },
  });
  const value = response.result?.structuredContent?.value?.value;
  expect(value?.totalOpenSeamSites === 2, 'Open-seam overview should report unique authored seam sites, not only raw rows.');
  expect(value?.totalOpenSeamRows === 6, 'Open-seam overview should preserve the raw derivation row count.');
  const text = resultText(response);
  expect(text.includes('unique authored site(s)'), 'Open-seam overview text should explain site-level grouping.');
  expect(text.includes('raw=3'), 'Open-seam overview text should show raw rows covered by each site.');
  expect(text.includes('src/app.ts:4:48') && text.includes('src/app.ts:5:48'), 'Open-seam overview text should include authored line/column samples.');
  expect(!text.includes('\0'), 'Open-seam row preview should not leak opaque NUL-delimited keys.');
}

async function verifyCursorVocabulary() {
  const first = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'source-files',
    page: { size: 3 },
  });
  const nextCursor = first.result?.structuredContent?.value?.page?.nextCursor;
  expect(typeof nextCursor === 'string' && nextCursor.length > 0, 'Row pages should expose an opaque continuation cursor.');
  const second = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'source-files',
    page: { size: 3, cursor: nextCursor },
  });
  expect(second.result?.structuredContent?.value?.page?.cursor === nextCursor, 'Next-page calls should echo the opaque cursor they consumed.');
  const legacy = await callTool('aurelia_app_query', {
    workspaceRoot: fixtureRoot,
    queryKind: 'source-files',
    page: { size: 3, cursor: 'offset:2' },
  });
  const legacyAnswer = legacy.result?.structuredContent?.value;
  expect(legacyAnswer?.result === 'invalid', 'Legacy offset cursors should be rejected instead of being replayed against an unscoped result.');
  expect(legacyAnswer?.page?.cursorProblem?.kind === 'malformed', 'Legacy offset rejection should expose a structured cursor problem.');
}

async function verifyMissingWorkspaceRoot() {
  const response = await callTool('aurelia_workspace_overview', {
    workspaceRoot: path.join(repoRoot, '.temp/no-such-mcp-contract-root'),
  });
  expect(response.result?.isError === true, 'Missing workspace roots should fail instead of returning a healthy non-Aurelia project.');
  expect(resultText(response).includes('does not exist or is not a directory'), 'Missing-root errors should name the filesystem problem.');
}

async function verifyInvalidProjectKeyRemedy() {
  const response = await callTool('aurelia_app_overview', {
    workspaceRoot: fixtureRoot,
    projectKey: 'nope-not-here',
  });
  const text = resultText(response);
  expect(response.result?.isError === true, 'Invalid projectKey should fail.');
  expect(text.includes('Valid projectKey values:'), 'Invalid projectKey errors should list valid project keys.');
}

async function verifyInvalidQueryKindRemedy() {
  const response = await callTool('aurelia_app_query_batch', {
    workspaceRoot: fixtureRoot,
    queries: [{ kind: 'not-a-query' }],
  });
  const text = resultText(response);
  expect(response.result?.isError === true, 'Invalid batch child query kind should fail.');
  expect(text.includes('Use the app-query catalog'), 'Invalid query-kind errors should point callers to the catalog.');
}

async function verifyCursorOutOfRangeRemedy() {
  const response = await callTool('aurelia_template_cursor_info', {
    workspaceRoot: fixtureRoot,
    cursor: { filePath: 'src/app.html', line: 9999, character: 0 },
  });
  const value = response.result?.structuredContent?.value?.value;
  expect(value?.missingInputs?.includes('source-line'), 'Out-of-range cursor lines should report source-line as the missing input.');
  expect(resultText(response).includes('line 9999 is outside'), 'Out-of-range cursor lines should name the invalid line.');
}

async function verifyDirectAdapterSourceFileGuard() {
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  try {
    await adapter.templateDiagnostics({
      workspaceRoot: fixtureRoot,
      sourceFile: 'src/app.html',
    }, projectDetachedAureliaMcpResponse);
  } catch (error) {
    expect(error instanceof Error, 'Direct adapter sourceFile guard should throw an Error.');
    expect(error.message.includes('sourceFile must be an object'), 'Direct adapter sourceFile guard should explain the expected object shape.');
    return;
  } finally {
    await adapter.dispose();
  }
  throw new Error('Direct adapter accepted a string sourceFile unexpectedly.');
}

function callTool(name, args) {
  return call('tools/call', {
    name,
    arguments: args,
  });
}

function call(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id,
    method,
    params,
  }) + '\n');
  return new Promise((resolve) => {
    pending.set(id, resolve);
  });
}

function resultText(response) {
  return response.result?.content?.find((entry) => entry.type === 'text')?.text ?? '';
}

function structuredToolValue(response) {
  return response.result?.structuredContent?.value?.value ?? response.result?.structuredContent?.value ?? null;
}

function containsLocalPathOrScratchReference(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const lower = value.toLowerCase();
  return lower.includes('.temp') || /[a-z]:[\\/]/i.test(value);
}

function expectLatestPatternSupport(value, sentinel) {
  const followUp = value?.support?.followUp;
  expect(Array.isArray(followUp) && followUp.length > 0, `${sentinel.patternId} should return support.followUp hints.`);
  expect(followUp.length <= 3, `${sentinel.patternId} support.followUp should stay compact.`);
  for (const tool of sentinel.followUpTools) {
    expect(followUp.some((row) => row.tool === tool), `${sentinel.patternId} should return ${tool} follow-up.`);
  }
  for (const queryKind of sentinel.followUpQueryKinds ?? []) {
    expect(
      followUp.some((row) => row.tool === 'aurelia_app_query' && row.queryKind === queryKind),
      `${sentinel.patternId} should return ${queryKind} follow-up.`,
    );
  }

  const refs = value?.support?.refs ?? [];
  const refUrls = refs.map((ref) => ref.url);
  for (const docsRef of sentinel.docsRefs) {
    expect(refUrls.some((url) => url.includes(docsRef)), `${sentinel.patternId} should return docs ref ${docsRef}.`);
  }
  expect(JSON.stringify(value).includes('aurelia_app_builder') === false, `${sentinel.patternId} should avoid retired app-builder vocabulary.`);
}

function missingDescriptions(schema, path) {
  if (schema == null || typeof schema !== 'object') {
    return [];
  }
  const missing = [];
  visitJsonSchema(schema, path, missing);
  return missing;
}

function visitJsonSchema(schema, path, missing) {
  if (schema == null || typeof schema !== 'object') {
    return;
  }
  if (schema.properties != null && typeof schema.properties === 'object') {
    for (const [key, child] of Object.entries(schema.properties)) {
      const childPath = `${path}.${key}`;
      if (child == null || typeof child !== 'object' || typeof child.description !== 'string' || child.description.length === 0) {
        missing.push(childPath);
      }
      visitJsonSchema(child, childPath, missing);
    }
  }
  for (const key of ['items', 'additionalProperties']) {
    const child = schema[key];
    if (child != null && typeof child === 'object') {
      visitJsonSchema(child, `${path}.${key}`, missing);
    }
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const entries = schema[key];
    if (Array.isArray(entries)) {
      entries.forEach((entry, index) => visitJsonSchema(entry, `${path}.${key}[${index}]`, missing));
    }
  }
}

function expect(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
