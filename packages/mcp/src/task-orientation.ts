import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v4';
import { oneLine } from './router-migration.js';

// Keep the published bookmark, not the expert server's workflow or catalog.
const guideUri = 'aurelia://semantic-runtime/orientation';

export const AURELIA_TASK_INSTRUCTIONS = [
  'Aurelia inspects saved files without running or editing the project.',
  'Use an absolute workspaceRoot for project tools. filePath can be workspace-relative.',
  'Use aurelia_map when the project or feature is unclear. If several projects match, confirm the projectKey rather than picking the first.',
  'Positions are zero-based UTF-16. A file check reports that file only. Check scope and omissions before interpreting an empty result.',
  'For offline docs or examples, use aurelia_find_guidance without a workspace.',
].join(' ');

const guide = [
  '# Working with saved Aurelia source',
  '## Which app owns this file?',
  'Pass `filePath` relative to `workspaceRoot` to `aurelia_map`. If offered choices, retry the original task with the intended `projectKey`. '
    + 'Follow returned calls in the same session using their `name` and `arguments` together. `nextCall` continues the current list.',
  '## Which name am I changing?',
  'In `display-label.bind="aliasLabel"`, the public attribute `display-label` can map to a property called `labelText`. '
    + 'The expression `aliasLabel` is a different token. Ask `aurelia_explain` at the token you mean. '
    + 'Use a zero-based UTF-16 `offset` or both `line` and `character` in the saved file. Source ranges exclude the end.',
  'Use `aurelia_rename` without `newName` for references. With `newName`, pass `expectedText` to guard the selected spelling. '
    + 'Inspect the declaration, all edits and preserved aliases. Use `recheckCall` before editing. A successful recheck verifies the whole plan but returns only its first page.',
  '## Did my change introduce findings?',
  'For a project check omit `filePath`. A feature search does not limit the check to its matches. '
    + 'Before editing, call `aurelia_check` with `view="baseline"` and no page. After saving, use the returned `compareCall` in the same session and scope. '
    + 'It compares reports with that baseline, not the last check. No differences does not mean no findings.',
  'Check `templateScope` and any omissions. A file can belong to the project without a compiled template in this check. '
    + 'After saving, restart paging and discard old row and site IDs.',
  '## Is this advice for my version?',
  'Call `aurelia_find_guidance` with a query for offline docs or `view="patterns"` to browse examples. '
    + 'Pass a returned `patternId` alone or a `documentPath` and optional `sectionAnchor` to `aurelia_read_guidance`.',
  'Examples are not evidence about the app. Inspect its active rules with `aurelia_framework`; '
    + 'a comparison in `aurelia_migration` does not switch them.',
  'The low-level query catalog is on the separate `--expert` menu. This is a server launch option, not a tool argument.',
].join('\n\n');

const workspaceRoot = z.string().refine(value => path.isAbsolute(value), 'Expected an absolute workspaceRoot.')
  .describe('Absolute path to the saved workspace.');
const projectKey = z.string().min(1).optional().describe('A project key returned for this workspace. Omit if unknown.');

function request(lines: string[]) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: lines.join('\n') } }] };
}

/** Discovery is static. Only the client can choose to issue a suggested call. */
export function registerAureliaTaskOrientation(server: McpServer): void {
  server.registerResource('aurelia_mcp_orientation', guideUri, {
    title: 'Working with saved Aurelia source',
    description: 'Choose a project, distinguish public names from expressions, and compare diagnostics across saves.',
    mimeType: 'text/markdown',
  }, uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: guide }] }));

  server.registerPrompt('aurelia_trace_feature', {
    title: 'Trace an Aurelia feature',
    description: 'Follow a name or route to its template and source. Distinguish same-named components in different scopes.',
    argsSchema: {
      workspaceRoot,
      query: z.string().trim().min(1).max(160).describe('Component name, route ID, path or source fragment (up to 160 characters).'),
      projectKey,
    },
  }, args => request([
    'Trace this feature in saved source without making changes. Start with:',
    oneLine(JSON.stringify({ name: 'aurelia_map', arguments: args })),
    'If several projects match, ask which to use and repeat the query with that projectKey.',
    'If a project has no matches, follow filesCall when offered to check admitted sources rather than assuming the feature is absent.',
    'Follow a returned templateCall when relevant. Distinguish where a component is declared from where it is used.',
    'For competing definitions, use aurelia_explain at the actual template token. Do not select by spelling alone.',
    'Show the source path for each confirmed link and identify any missing link. A route path is not a verified browser URL.',
  ]));

  server.registerPrompt('aurelia_review_migration', {
    title: 'Review an Aurelia migration',
    description: 'Compare active rules with a target and separate observed changes from gaps. No upgrades or edits.',
    argsSchema: {
      workspaceRoot,
      compareTo: z.string().trim().min(1).optional().describe('Exact target profile if known. Omit to see the choices.'),
      projectKey,
    },
  }, ({ compareTo, ...scope }) => request([
    'Review a possible migration without changing packages or source. Identify the active interpretation first:',
    oneLine(JSON.stringify({ name: 'aurelia_framework', arguments: { ...scope, page: { size: 0 } } })),
    'Resolve any project ambiguity first. Distinguish installed versions from the active rules.',
    compareTo
      ? `Requested compareTo: ${oneLine(JSON.stringify(compareTo))}. If it is not listed, show the available targets and ask.`
      : 'Show the available targets and ask which to compare before proceeding.',
    'Once a listed target is confirmed, use aurelia_migration with the selected projectKey, the same workspaceRoot and that exact compareTo.',
    'For a router-only target, separate navigation placements from view="rules". Compare the old copied link and written address independently.',
    'Report changes with source locations, unchanged controls and unresolved evidence separately. Missing observations do not prove compatibility.',
  ]));
}
