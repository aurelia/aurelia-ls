import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listAureliaPatternMenuItems } from '@aurelia-ls/patterns';
import { expertCatalog } from './query-guidance.js';
import { aureliaDocsIndexResourceValue } from './docs-runtime.js';
import {
  AURELIA_MCP_ORIENTATION_RESOURCE_TEXT,
  AURELIA_MCP_ORIENTATION_RESOURCE_URI,
} from './orientation.js';

export function registerAureliaSemanticRuntimeResources(
  server: McpServer,
): void {
  registerStaticResource(
    server,
    'aurelia_mcp_orientation',
    AURELIA_MCP_ORIENTATION_RESOURCE_URI,
    'Aurelia MCP Orientation',
    'Golden-path orientation for fresh MCP sessions, including query sequencing, source-file scoping, analysis-depth behavior, and cursor-position guidance.',
    AURELIA_MCP_ORIENTATION_RESOURCE_TEXT,
  );
  registerStaticResource(
    server,
    'aurelia_pattern_menu',
    'aurelia://patterns/menu',
    'Aurelia Pattern Menu',
    'Curated Aurelia Patterns menu rows fetchable by stable patternId; fetched examples include support.followUp semantic-runtime hints.',
    () => ({ items: listAureliaPatternMenuItems() }),
  );
  registerStaticResource(
    server,
    'aurelia_docs_index',
    'aurelia://docs/index',
    'Aurelia Docs Index',
    'Bundled Aurelia docs corpus summary; search and fetch through aurelia_docs_search and aurelia_docs_fetch.',
    aureliaDocsIndexResourceValue,
  );
  registerStaticResource(
    server,
    'aurelia_app_query_catalog',
    'aurelia://semantic-runtime/app-queries',
    'Aurelia App Query Catalog',
    'Supported semantic-runtime app query kinds and their locus, paging, detail, and router-product affordances.',
    () => expertCatalog().value,
  );
}

/** Orientation is Markdown. Read structured resources lazily as JSON. */
function registerStaticResource(
  server: McpServer,
  name: string,
  uri: string,
  title: string,
  description: string,
  body: string | (() => unknown),
): void {
  const mimeType = typeof body === 'string' ? 'text/markdown' : 'application/json';
  server.registerResource(
    name,
    uri,
    { title, description, mimeType },
    resourceUri => ({
      contents: [
        {
          uri: resourceUri.href,
          mimeType,
          text: typeof body === 'string' ? body : JSON.stringify(body(), null, 2),
        },
      ],
    }),
  );
}
