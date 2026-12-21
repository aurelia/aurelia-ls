import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape } from 'zod/v4';
import { FREEZE_PROFILE } from '@aurelia-ls/semantic-runtime';
import {
  aureliaPatternExamples,
  getAureliaPatternExample,
  searchAureliaPatternMenuItems,
  searchAureliaDocs,
  type AureliaDocsFetchResult,
  type AureliaDocsSearchResult,
} from '@aurelia-ls/patterns';
import { docsSourceText, fetchMcpDocs, readAureliaDocsForMcp } from './docs-runtime.js';
import { AureliaMcpSemanticRuntimeAdapter } from './runtime-adapter.js';
import { aureliaMcpErrorResult } from './tool-errors.js';
import {
  appDiagnosticsInputSchema,
  appOverviewInputSchema,
  appQueryCatalogInputSchema,
  appQueryBatchInputSchema,
  appQueryInputSchema,
  analysisCacheOverviewInputSchema,
  aureliaMcpResponseOutputSchema,
  clearAnalysisCacheInputSchema,
  diagnosticOverviewInputSchema,
  docsFetchInputSchema,
  docsSearchInputSchema,
  openSeamOverviewInputSchema,
  patternExampleInputSchema,
  patternMenuInputSchema,
  projectConfigurationsInputSchema,
  routerOverviewInputSchema,
  templateCompletionsInputSchema,
  templateCursorInfoInputSchema,
  templateDiagnosticsInputSchema,
  workspaceOverviewInputSchema,
} from './tool-schemas.js';
import {
  aureliaMcpToolNames,
  type AureliaMcpAppQueryBatchInput,
  type AureliaMcpAppQueryInput,
  type AureliaMcpAppQueryCatalogInput,
  type AureliaMcpDocsFetchInput,
  type AureliaMcpDocsSearchInput,
  type AureliaMcpPatternExampleInput,
  type AureliaMcpPatternMenuInput,
  type AureliaMcpResponse,
} from './tool-contracts.js';
import { AURELIA_MCP_ORIENTATION_RESOURCE_URI } from './orientation.js';
import { aureliaMcpResultText, isRecord } from './result-text.js';

const readOnlyClosedWorldToolAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};

const cacheManagementToolAnnotations: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

type ProjectedToolResult = ReturnType<typeof projectAureliaMcpToolResult>;

export interface AureliaToolOperation {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodObject;
  invoke(input: unknown): Promise<ProjectedToolResult>;
  register(server: McpServer): void;
}

export function defineAureliaOperation<Shape extends ZodRawShape>(
  name: string,
  title: string,
  description: string,
  shape: Shape,
  read: (input: z.output<z.ZodObject<Shape>>) => ProjectedToolResult | Promise<ProjectedToolResult>,
  annotations: ToolAnnotations = readOnlyClosedWorldToolAnnotations,
): AureliaToolOperation {
  const inputSchema = z.object(shape).strict();
  return {
    name, description, inputSchema,
    async invoke(input) {
      return read(inputSchema.parse(input));
    },
    register(server) {
      server.registerTool<typeof aureliaMcpResponseOutputSchema, typeof inputSchema>(name,
        { title, description, inputSchema, outputSchema: aureliaMcpResponseOutputSchema, annotations },
        async input => toolResultFrom(() => read(input)));
    },
  };
}

/** The SDK validates wire inputs; direct clients use invoke with the same
 * strict schema. Both project the answer before the managed read completes. */
export function aureliaToolOperations(adapter: AureliaMcpSemanticRuntimeAdapter): readonly AureliaToolOperation[] {
  return [
    defineAureliaOperation(aureliaMcpToolNames.workspaceOverview, 'Aurelia Workspace Overview',
      'Boot a workspace through semantic-runtime and summarize discovered projects, app candidates, and paged project rows.',
      workspaceOverviewInputSchema,
      input => adapter.workspaceOverview(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.projectConfigurations, 'Aurelia Project Configurations',
      'Inspect aurelia.project.json, Vite build/serve, importer evidence (view=packages) or release comparisons including routing (view=framework). '
        + `For ${FREEZE_PROFILE}, follow navigationCall to view=router-migration with the same compareTo. The two #2595 snapshots are historical. `
        + 'Keep projectKey, view and compareTo; replace filters with siteId for a change review across mounts. No project execution or writes.',
      projectConfigurationsInputSchema,
      input => adapter.projectConfigurations(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.clearAnalysisCache, 'Aurelia Clear Analysis Cache',
      'Reclaim session-local retained semantic analysis when memory pressure outweighs warm reuse; dependency SourceFile policy is process-global even with a workspace selector, and managed sessions reconcile edits automatically.',
      clearAnalysisCacheInputSchema,
      input => adapter.clearAnalysisCache(input, renderDetachedResult), cacheManagementToolAnnotations),
    defineAureliaOperation(aureliaMcpToolNames.analysisCacheOverview, 'Aurelia Analysis Cache Overview',
      'Summarize managed semantic workspace retention plus process-global dependency-cache and memory telemetry.',
      analysisCacheOverviewInputSchema,
      input => adapter.analysisCacheOverview(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.appQueryCatalog, 'Aurelia App Query Catalog',
      'Return supported semantic-runtime app query kinds and their locus/paging/detail affordances, optionally filtered by group or queryKind.',
      appQueryCatalogInputSchema,
      async input => renderDetachedResult(await adapter.appQueryCatalog(input as AureliaMcpAppQueryCatalogInput))),
    defineAureliaOperation(aureliaMcpToolNames.patternMenu, 'Aurelia Pattern Menu',
      'Search the compact Aurelia Patterns menu for curated examples you can fetch by stable patternId.',
      patternMenuInputSchema,
      input => projectAureliaMcpToolResult(patternMenu(input))),
    defineAureliaOperation(aureliaMcpToolNames.patternExample, 'Aurelia Pattern Example',
      'Fetch one curated Aurelia pattern example by stable patternId, including guidance, source files, assumptions, handoff notes, semantic-runtime follow-up hints, and stable docs refs.',
      patternExampleInputSchema,
      input => projectAureliaMcpToolResult(patternExample(input))),
    defineAureliaOperation(aureliaMcpToolNames.docsSearch, 'Aurelia Docs Search',
      'Search the bundled Aurelia docs corpus with compact section-level results; use aurelia_docs_fetch to fetch a returned documentPath and optional sectionAnchor.',
      docsSearchInputSchema,
      input => projectAureliaMcpToolResult(docsSearch(input))),
    defineAureliaOperation(aureliaMcpToolNames.docsFetch, 'Aurelia Docs Fetch',
      'Fetch a compact bundled Aurelia docs page or section by documentPath and optional sectionAnchor returned from aurelia_docs_search.',
      docsFetchInputSchema,
      input => projectAureliaMcpToolResult(docsFetch(input))),
    defineAureliaOperation(aureliaMcpToolNames.appOverview, 'Aurelia App Overview',
      'Read topology, diagnostics, limitations and static Vite buildProfile for the selected project (AOT/JIT options and conflicts, not a build receipt).',
      appOverviewInputSchema,
      input => adapter.appOverview(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.routerOverview, 'Aurelia Router Overview',
      'Summarize routes, contexts, viewports, route trees, navigation and issues; use rowPageSize for samples. For migration use aurelia_project_configurations with view=router-migration.',
      routerOverviewInputSchema,
      input => adapter.routerOverview(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.appQuery, 'Aurelia App Query',
      'Forward a semantic-runtime app query against an opened Aurelia app. Use navigation-context with a cursor on a link, call, hook input or template parameter read, or typescript-diagnostics after a diagnostic overview cluster.',
      appQueryInputSchema,
      input => adapter.appQuery(input as AureliaMcpAppQueryInput, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.appQueryBatch, 'Aurelia App Query Batch',
      'Forward several semantic-runtime app query kinds through one opened Aurelia app and one query-claim disposal boundary, including diagnostics plus focused TypeScript drill-downs.',
      appQueryBatchInputSchema,
      input => adapter.appQueryBatch(input as AureliaMcpAppQueryBatchInput, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.openSeamOverview, 'Aurelia Open Seam Overview',
      'Group open semantic seams by unique authored source site while preserving raw derivation counts and causal facets. Use generic open-seam-summary or open-seams app queries for causal clusters or raw rows.',
      openSeamOverviewInputSchema,
      input => adapter.openSeamOverview(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.diagnosticOverview, 'Aurelia Diagnostic Overview',
      'Group app diagnostics, including ordinary TypeScript project diagnostics, by domain, kind, authority, severity, framework code, and owning query. Use this after lint, formatter, or autofix tools before declaring an app clean.',
      diagnosticOverviewInputSchema,
      input => adapter.diagnosticOverview(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.appDiagnostics, 'Aurelia App Diagnostics',
      'Read semantic-runtime diagnostics for an app or source file, including ordinary TypeScript project diagnostics unless diagnosticProjection=available-products. Use after source-changing tools when exact rows are needed.',
      appDiagnosticsInputSchema,
      input => adapter.appDiagnostics(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.templateCursorInfo, 'Aurelia Template Cursor Info',
      'Read the semantic template site, selected resource/member, and cursor diagnostics at a source cursor. Place the cursor on the member token when you need expression-member owner type answers.',
      templateCursorInfoInputSchema,
      input => adapter.templateCursorInfo(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.templateCompletions, 'Aurelia Template Completions',
      'Read semantic-runtime template completion candidates at a source cursor.',
      templateCompletionsInputSchema,
      input => adapter.templateCompletions(input, renderDetachedResult)),
    defineAureliaOperation(aureliaMcpToolNames.templateDiagnostics, 'Aurelia Template Diagnostics',
      'Read template diagnostics for a source file or opened app.',
      templateDiagnosticsInputSchema,
      input => adapter.templateDiagnostics(input, renderDetachedResult)),
  ];
}

export function registerAureliaSemanticRuntimeTools(
  server: McpServer,
  adapter = new AureliaMcpSemanticRuntimeAdapter(),
): void {
  for (const tool of aureliaToolOperations(adapter)) tool.register(server);
}

async function toolResultFrom<TResult>(read: () => TResult | Promise<TResult>) {
  try {
    return await read();
  } catch (error) {
    return aureliaMcpErrorResult(error);
  }
}

export function projectAureliaMcpToolResult(value: unknown, text?: string) {
  return renderDetachedResult(jsonDetachedValue(value), text);
}

// Managed adapter callbacks already receive portable, detached answers
// with private continuation fields removed. Keep that boundary inside the
// read; only raw offline and task responses need detachment here.
function renderDetachedResult(detached: unknown, text?: string) {
  return {
    structuredContent: structuredContent(detached),
    content: [
      {
        type: 'text' as const,
        text: text ?? aureliaMcpResultText(detached),
      },
      ...resourceLinksForResult(detached),
    ],
  };
}

function resourceLinksForResult(value: unknown) {
  if (!isRecord(value) || typeof value.tool !== 'string') {
    return [];
  }
  switch (value.tool) {
    case aureliaMcpToolNames.workspaceOverview:
    case aureliaMcpToolNames.appOverview:
      return [
        semanticRuntimeResourceLink('orientation'),
        semanticRuntimeResourceLink('app-queries'),
      ];
    case aureliaMcpToolNames.projectConfigurations:
      return [
        semanticRuntimeResourceLink('orientation'),
      ];
    case aureliaMcpToolNames.appQuery:
      return [
        semanticRuntimeResourceLink('app-queries'),
      ];
    case aureliaMcpToolNames.appQueryCatalog:
      return [
        semanticRuntimeResourceLink('app-queries'),
      ];
    case aureliaMcpToolNames.patternMenu:
    case aureliaMcpToolNames.patternExample:
      return [
        semanticRuntimeResourceLink('patterns'),
      ];
    case aureliaMcpToolNames.docsSearch:
    case aureliaMcpToolNames.docsFetch:
      return [
        semanticRuntimeResourceLink('docs'),
      ];
    default:
      return [];
  }
}

function semanticRuntimeResourceLink(view: 'orientation' | 'app-queries' | 'patterns' | 'docs') {
  if (view === 'orientation') {
    return {
      type: 'resource_link' as const,
      uri: AURELIA_MCP_ORIENTATION_RESOURCE_URI,
      name: 'Aurelia MCP Orientation',
      mimeType: 'text/markdown',
      description: 'Golden-path orientation for fresh Aurelia MCP sessions.',
    };
  }
  const isPatterns = view === 'patterns';
  const isDocs = view === 'docs';
  return {
    type: 'resource_link' as const,
    uri: isPatterns ? 'aurelia://patterns/menu' : isDocs ? 'aurelia://docs/index' : `aurelia://semantic-runtime/${view}`,
    name: isPatterns ? 'Aurelia Pattern Menu' : isDocs ? 'Aurelia Docs Index' : 'Aurelia App Query Catalog',
    mimeType: 'application/json',
    description: isPatterns
      ? 'Curated Aurelia Patterns menu rows fetchable by stable patternId; examples include support.followUp semantic-runtime hints.'
      : isDocs
        ? 'Bundled Aurelia docs corpus summary; search and fetch through aurelia_docs_search and aurelia_docs_fetch.'
      : 'Supported semantic-runtime app query kinds and their locus, paging, detail, and router-product affordances.',
  };
}

function patternMenu(input: AureliaMcpPatternMenuInput): AureliaMcpResponse<{
  readonly items: ReturnType<typeof searchAureliaPatternMenuItems>;
}> {
  const items = searchAureliaPatternMenuItems(input.query);
  return localToolResponse(aureliaMcpToolNames.patternMenu, { items });
}

export function patternExample(input: AureliaMcpPatternExampleInput, menu: string = aureliaMcpToolNames.patternMenu) {
  const pattern = getAureliaPatternExample(input.patternId);
  if (pattern === undefined) {
    const supported = aureliaPatternExamples.map((candidate) => candidate.patternId).join(', ');
    throw new Error(`Unknown Aurelia patternId '${input.patternId}'. Use ${menu} first. Available patternId values: ${supported}`);
  }
  return localToolResponse(aureliaMcpToolNames.patternExample, {
    ...pattern,
    applicability: 'Offline example. Verify the assumptions and installed framework before adapting; no project was checked.',
  });
}

export function docsSearch(input: AureliaMcpDocsSearchInput, names: { docsSearch: string; docsFetch: string } = aureliaMcpToolNames) {
  const { corpus, source } = readAureliaDocsForMcp();
  const result = searchAureliaDocs(corpus, input);
  const { page } = result;
  const nextCall = page.nextCursor == null ? null : {
    name: names.docsSearch,
    arguments: {
      query: result.query,
      documentPathPrefix: input.documentPathPrefix,
      page: { size: page.size || undefined, cursor: page.nextCursor },
    },
  };
  return localToolResponse(aureliaMcpToolNames.docsSearch, {
    ...result, source, nextCall,
    displayText: [docsSearchDisplayText(result, names.docsFetch), docsSourceText(source),
      ...(nextCall ? ['Next call: ' + JSON.stringify(nextCall)] : [])].join('\n'),
  });
}

export function docsFetch(input: AureliaMcpDocsFetchInput, searchTool: string = aureliaMcpToolNames.docsSearch) {
  const { corpus, source } = readAureliaDocsForMcp();
  let result: AureliaDocsFetchResult;
  try {
    result = fetchMcpDocs(corpus, input);
  } catch (error) {
    if (error instanceof Error && searchTool !== aureliaMcpToolNames.docsSearch) {
      throw new Error(error.message.replace('Use aurelia_docs_search first.', `Use ${searchTool} first.`), { cause: error });
    }
    throw error;
  }
  return localToolResponse(aureliaMcpToolNames.docsFetch, {
    ...result, source,
    displayText: docsFetchDisplayText(result) + '\n' + docsSourceText(source),
  });
}

export function localToolResponse<TValue>(tool: string, value: TValue): AureliaMcpResponse<TValue> {
  return {
    tool,
    generatedAt: new Date().toISOString(),
    workspaceRoot: null,
    workspaceDescriptor: null,
    value,
  };
}

function docsSearchDisplayText(result: AureliaDocsSearchResult, fetchTool: string): string {
  if (result.items.length === 0 && result.page.size === 0) {
    return `Docs search for ${JSON.stringify(result.query)}: ${result.page.totalRows} matches, 0 shown (page.size=0). Repeat with a positive size to read results.`;
  }
  if (result.items.length === 0) {
    return `No docs results on this page for ${JSON.stringify(result.query)}.`;
  }
  // Every item advanced over by the cursor must be selectable from text.
  return [
    `Docs results for ${JSON.stringify(result.query)}: ${result.items.length} of ${result.page.totalRows}. Fetch with ${fetchTool}:`,
    ...result.items.map(({ documentPath, sectionAnchor, headingPath, title }) =>
      `${headingPath.join(' / ') || title}: ${JSON.stringify({ documentPath, sectionAnchor })}`),
  ].join('\n');
}

export function docsFetchDisplayText(result: AureliaDocsFetchResult): string {
  const sectionRows = result.sections
    .slice(0, 3)
    .map((section) => section.heading ?? result.title);
  const cautions = result.cautions.length === 0 ? '' : ` Caution: ${result.cautions.join(' ')}`;
  return `Fetched ${result.mode} docs for ${result.documentPath}: ${sectionRows.join(' | ') || result.title}.${result.truncated ? ' Truncated.' : ''}${cautions}`;
}

function structuredContent(value: unknown): Record<string, unknown> {
  if (value != null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { value };
}

function jsonDetachedValue(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError('Aurelia MCP tool results must be JSON-serializable values.');
  }
  return JSON.parse(serialized) as unknown;
}
