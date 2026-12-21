import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import { CANDIDATE_PROFILE, FREEZE_PROFILE } from '@aurelia-ls/semantic-runtime';
import { nonemptyPath, registerScopedPrompt, request, scopeFields, workspaceRoot } from './prompt-scope.js';

// Keep the published bookmark, not the expert server's workflow or catalog.
const guideUri = 'aurelia://semantic-runtime/orientation';

export const AURELIA_TASK_INSTRUCTIONS = [
  'Aurelia inspects saved files without running or editing the project.',
  'Use only calls available and permitted here. If a suggested tool is missing, report the project, site and unresolved question instead of changing permissions.',
  'Use an absolute workspaceRoot for project tools. Keep any projectRootHints and excludedWorkspaceRoots on related calls.',
  'For a known file, use filePath (absolute or workspace-relative), not a search query.',
  'Use aurelia_map when the project or feature is unclear. If several projects match, confirm the projectKey rather than picking the first.',
  'Positions are zero-based UTF-16. A file check reports that file only. Check scope and omissions before interpreting an empty result.',
  'Check result, selection and coverage. A project chooser, a refusal or a partial page of edits is not a rename plan.',
  'Use aurelia_find_guidance without a workspace. Check the returned docs revision; project settings do not switch guides.',
].join(' ');

const guide = [
  '# Working with saved Aurelia source',
  'Follow only permitted calls. With map and check alone, report ownership and saved findings, not edit safety or upgrade effects.',
  '## Which app owns this file?',
  'Use `aurelia_map` with `filePath` for an exact file. Its `query` filters feature names, routes and source paths, not file contents. '
    + 'For a caption or handler name, locate the text in the source first.',
  'If offered choices, retry the original task with the intended `projectKey`. Selecting a project does not exclude other roots. '
    + 'Follow returned calls in the same session using their `name` and `arguments` together. `nextCall` continues the current list.',
  '## Where does this navigation start?',
  'If available, use `aurelia_explain` on the saved link value or first argument of the router call. '
    + 'Check `navigationContext` for each placement, not just the first. The containing route, origin and first lookup table can differ. '
    + 'An href does not verify a click or reload. These are active rules, not a version comparison.',
  '## Which record does this read?',
  'At a template key, `getRouteParameters` or `loading`/`canLoad` input, inspect the read and possible owners. '
    + 'Use `incomingCall` for saved examples. Compare path contributions and query fields separately for each input and placement. '
    + 'Hook inputs are local to the receiving route. A type doesn’t supply a value; a saved input can’t prove a hook ran or what a reused instance kept.',
  '## Which name am I changing?',
  'In `display-label.bind="aliasLabel"`, the public attribute `display-label` can map to a property called `labelText`. '
    + 'The expression `aliasLabel` is a different token. Ask `aurelia_explain` at the token you mean, or use `view="bindables"` on the component tag to inspect its public attributes. '
    + 'Use a zero-based UTF-16 `offset` or both `line` and `character` in the saved file. Source ranges exclude the end.',
  'Use `aurelia_rename` without `newName` for references. With `newName`, pass `expectedText` to guard the selected spelling. '
    + 'Inspect the declaration, all edits and preserved aliases. `candidateCall` pages unproven locations separately from `nextCall`; candidates are not references or edits. '
    + 'Use `recheckCall` before editing. '
    + 'A successful recheck confirms that the reviewed plan is still current, not that it preserves behavior. It returns only the first page. '
    + 'Discard the plan if the call fails, returns choices or no longer gives an exact, complete, available plan.',
  'For known references after a refusal, keep the same project and saved location. Drop both `newName` and `expectedText`, plus `page` and `view`. '
    + 'If you cannot inspect the compiler, report the unverified importer and disputed spelling. Never replace candidate rows.',
  '## Did my change introduce findings?',
  'For a project check omit `filePath`. A feature search does not limit the check to its matches. '
    + 'Before editing, call `aurelia_check` with `view="baseline"` and no page. After saving, use the returned `compareCall` in the same session and scope. '
    + 'It compares reports with that baseline, not the last check. No differences does not mean no findings.',
  'Check `templateScope` and any omissions. A file can belong to the project without a compiled template in this check. '
    + 'After saving, restart paging and discard old row and site IDs.',
  '## Is this advice for my version?',
  'Call `aurelia_find_guidance` with a query for offline docs or `view="patterns"` to browse examples. '
    + 'Pass a returned `patternId` alone or a `documentPath` and optional `sectionAnchor` to `aurelia_read_guidance`. '
    + 'Read `source.revision` and `cautions` before using guide code. The online page can differ from the offline copy.',
  'Inspect active rules with `aurelia_framework`. A comparison in `aurelia_migration` does not switch them. '
    + 'Use `view="packages"` for importer and build evidence, or `view="rules"` for the active project rules even when no sites were observed. '
    + `The unreleased 2.0 candidate (${CANDIDATE_PROFILE}) and earlier 2.0 preview (${FREEZE_PROFILE}) both advertise RC.2. Verify each importer, not just its label. `
    + 'For either pin, use the default rule review, then follow navigationCall for links, calls and old addresses. The two router-only targets are historical snapshots from before #2595 merged. '
    + 'If an override seems missing, check the exact `aurelia.project.json` with `aurelia_check` for configuration issues and the effective profile.',
  'For Vite, call `aurelia_framework` with `view="build"` or `view="serve"` and no page. This reads configuration, not actual output.',
  'The low-level query catalog is on the separate `--expert` menu. This is a server launch option, not a tool argument.',
].join('\n\n');

/** Discovery is static. Only the client can choose to issue a suggested call. */
export function registerAureliaTaskOrientation(server: McpServer): void {
  server.registerResource('aurelia_mcp_orientation', guideUri, {
    title: 'Working with saved Aurelia source',
    description: 'Choose a project, distinguish public names from expressions, and compare diagnostics across saves.',
    mimeType: 'text/markdown',
  }, uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: guide }] }));

  registerScopedPrompt(server, 'aurelia_trace_feature', {
    title: 'Trace an Aurelia feature',
    description: 'Trace a component or route to its template and source. Give a query or an exact filePath.',
    argsSchema: {
      workspaceRoot,
      filePath: nonemptyPath.optional().describe('Exact saved file, absolute or relative to workspaceRoot.'),
      query: z.string().trim().min(1).max(160).optional().describe('Component name, route or source path fragment, not file contents.'),
      ...scopeFields,
    },
  }, args => {
    if (!args.filePath && !args.query) {
      throw new McpError(ErrorCode.InvalidParams, 'Supply a feature query or the exact filePath to trace.');
    }
    return request([
      'Trace this feature in saved source without making changes. Start with:',
      JSON.stringify({ name: 'aurelia_map', arguments: args }),
      'Keep the same workspace scope. If several projects match, ask which to use and repeat with that projectKey.',
      ...(args.query ? ['For a known file use filePath instead of query. For a caption or handler, locate it in the source first.'] : []),
      'Follow a returned templateCall when relevant. Distinguish where a component is declared from where it is used.',
      'For competing definitions, use aurelia_explain if permitted at the actual template token. For public attributes, use view="bindables" on the component tag. Do not select by spelling alone.',
      'For a link or router call, use aurelia_explain if permitted on its value or first argument. Distinguish the routed owner, lookup start and predicted target for each placement.',
      'When tracing a route parameter, keep each saved input and placement with its projected read. Do not infer the current record from an example.',
      'Show the source path for each confirmed link and identify any missing link. A route path is not a verified browser URL.',
    ]);
  });

  registerScopedPrompt(server, 'aurelia_review_migration', {
    title: 'Review an Aurelia migration',
    description: 'Compare active rules with a target and separate observed changes from gaps. No upgrades or edits.',
    argsSchema: {
      workspaceRoot,
      compareTo: z.string().trim().min(1).optional().describe('Exact target profile if known. Omit to see the choices.'),
      ...scopeFields,
    },
  }, ({ compareTo, ...scope }) => request([
    'Review a possible migration without changing packages or source. If framework or migration tools are unavailable, report the missing check. Do not change permissions.',
    'Identify the active interpretation first:',
    JSON.stringify({ name: 'aurelia_framework', arguments: { ...scope, page: { size: 0 } } }),
    'Resolve any project ambiguity first. Follow packagesCall to inspect actual importers and JS candidates, rulesCall for the full active rule table. Advertised versions, entry matches and active rules are different evidence.',
    compareTo
      ? `Requested compareTo: ${JSON.stringify(compareTo)}. If it is not listed, show the available targets and ask.`
      : 'Show the available targets and ask which to compare before proceeding.',
    'Once a listed target is confirmed, use aurelia_migration with the selected projectKey, the same workspaceRoot, hints and exclusions, and that exact compareTo.',
    'The comparison does not select a matching guide. If using offline docs, check their source revision and cautions separately.',
    'Record the current installation, source and observed app result before changing them. Rechecking compares the latest saved source under two interpretations, not the earlier app. Verify the operation and its saved output on both ends, including rollback.',
    'Review the whole project before filtering by area, file or status. Use area="routing" for release rule sites.',
    `For the unreleased candidate (${CANDIDATE_PROFILE}) or earlier 2.0 preview (${FREEZE_PROFILE}), start with view="rules" and follow navigationCall for the separate inventory. Keep view="navigation" on its site, placement and proof calls. Do not add the two counts.`,
    'Only the two pre-merge #2595 snapshots default to navigation. Use projectCall to remove filters. Compare the copied link, clicked destination, written address, reload and old bookmarks under each parent.',
    'Report changes with source locations, unchanged controls and unresolved evidence separately. Missing observations do not prove compatibility.',
  ]));
}
