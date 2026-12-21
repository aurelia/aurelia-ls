import { CANDIDATE_PROFILE, FREEZE_PROFILE, LATEST_ROUTER_MIGRATION_TARGET } from '@aurelia-ls/semantic-runtime';
import {
  AURELIA_PATTERN_WORKFLOW_INSTRUCTION,
  AURELIA_PATTERN_WORKFLOW_ORIENTATION_STEP,
  AURELIA_PATTERN_WORKFLOW_PROMPT_TEXT
} from './pattern-instructions.js';

export const AURELIA_MCP_ORIENTATION_RESOURCE_URI = 'aurelia://semantic-runtime/orientation' as const;

const buildProfileGuidance = 'For Vite, call aurelia_project_configurations with projectKey and view=build or view=serve. Inspect status and diagnostics. This reads saved configuration without running it; it does not prove which templates compiled.';
const frameworkGuidance = 'For Aurelia versions, use aurelia_workspace_overview with projectPage.size=10, match the root, then call aurelia_project_configurations with that projectKey and view=framework. '
  + 'Inspect the active policy and use view=packages for the selected JS entries by importer. A match is not proof of execution. '
  + 'For a release review, use view=framework with compareTo from targets, including for routing. Check each placement and follow nextCall. Unknown is not unchanged. After saving, restart without a cursor.';
const migrationGuidance = `Use view=framework with compareTo=${CANDIDATE_PROFILE} for the unreleased 2.0 candidate or ${FREEZE_PROFILE} for the earlier preview. `
  + 'Follow navigationCall to inspect navigation separately with view=router-migration. Do not add the counts. '
  + `Use compareTo=${LATEST_ROUTER_MIGRATION_TARGET} only for that historical pre-merge #2595 snapshot. `
  + 'Start with page.size=0 for totals, then follow nextCall. Keep projectKey, view and compareTo; replace filters and paging with siteId for a read-only review of all placements. A rowId selects one placement. Record the original href and written URL separately. After saving restart without IDs or cursor.';

export const AURELIA_MCP_SERVER_INSTRUCTIONS = [
  'Use aurelia_workspace_overview first for a cheap project/app map.',
  'Check result, selection and coverage before using an answer. A refusal or a partial page of edits is not a rename plan.',
  'Every workspace response returns the normalized semantic-workspace descriptor; preserve its projectRootHints and excludedWorkspaceRoots on related calls. Matching the editor additionally requires seeding the first call with the same host inputs.',
  'When native project configuration matters, use aurelia_project_configurations for exact existing-file application state, accepted version, applied exclusions, and effective finding policy without opening an app world; use view=diagnostics to inspect exact config errors and source spans.',
  AURELIA_PATTERN_WORKFLOW_INSTRUCTION,
  'Use aurelia_docs_search then aurelia_docs_fetch; no web requests. Check source.revision and cautions: guides do not switch with the project or comparison.',
  'Open the selected app with aurelia_app_overview; pass appRetention=retain-app when several app calls will share the session, keep diagnosticPageSize/analysisLimitationPageSize small on first reads, and omit openSeamPageSize unless raw semantic audit is intended.',
  buildProfileGuidance,
  frameworkGuidance,
  migrationGuidance,
  'Use aurelia_app_query_catalog as the authority for queryKind, minimumAnalysisDepth, paging, detail, source-file support, and continuation affordances.',
  'Use configured analysis limitations and diagnostic clusters for normal product pressure; use open-seam summaries/sites before raw seam rows only for explicit semantic audit.',
  'Use page.size=0 on summary queries for rollup-only reads when row payload is not yet needed.',
  'For aurelia_template_cursor_info, cursor position matters: call names identify expression sites; member tokens identify expression-member owner types.',
  'Do not pre-pass analysisDepth for ordinary query calls; semantic-runtime auto-selects the required depth per query and reports the depth used.',
  'Keep applicationEntrypointPolicy at require-single-graph; use aggregate-independent-graphs only when independently booted entrypoints deliberately belong in one analysis.',
  'Check supportsSourceFile in aurelia_app_query_catalog before scoping by sourceFile/sourceFilePath; unsupported selectors return result=unsupported and should not be retried blindly.',
].join(' ');

export const AURELIA_MCP_ORIENTATION_RESOURCE_TEXT = [
  '# Aurelia MCP Orientation',
  '',
  'This MCP makes no project-file writes. It exposes semantic-runtime analysis for Aurelia apps plus compact Aurelia Patterns and bundled docs surfaces. It is meant to give an AI the same semantic facts an IDE/LSP surface should expose: workspace shape, app topology, diagnostics, configured analysis limitations, template/cursor context, router facts, binding/value-flow facts, explicitly auditable open semantic seams, curated app-building examples, and local docs grounding without runtime web requests. The cache-clear tool can reclaim in-memory analyzer caches and managed-session analysis retention.',
  '',
  '## Golden Path',
  '',
  '1. Call `aurelia_workspace_overview` first. It is cheap and deterministic, and returns discovered project frames plus the default app candidate. When native configuration matters, call `aurelia_project_configurations` for existing-file application state, accepted version, applied exclusions, and effective finding policy; use `view=diagnostics` for exact app-world-free config errors and source spans.',
  '   Preserve the returned `workspaceDescriptor.projectTopology.projectRootHints` (for `kind=discover`) and `workspaceDescriptor.excludedWorkspaceRoots` as the flat `projectRootHints` and `excludedWorkspaceRoots` inputs on every related workspace/app call. Those fields prevent MCP calls from drifting between source worlds. MCP matches an editor session only when the first call was seeded with that editor host\'s same hints and exclusions.',
  '2. Call `aurelia_app_overview` next. Use `appRetention=retain-app` when several follow-up app calls should share one app epoch; otherwise omit it. Keep `diagnosticPageSize` and `analysisLimitationPageSize` small on first reads. Omit `openSeamPageSize` unless the task explicitly needs raw semantic audit evidence.',
  '   ' + buildProfileGuidance + ' The production profile is also in `aurelia_app_overview` at `structuredContent.value.value.buildProfile`. Resolve conflicts at the reported sites and repeat after saving. Unknown is not JIT. For actual compilation or fallback, inspect the matching Vite run.',
  '   ' + frameworkGuidance + ' Compare on the same saved input. A proposal does not change ordinary diagnostics or install a package. A linked checkout can still advertise the last published version; use an explicit pinned profile, not a branch guess. Do not treat router proposals as master or GA.',
  '   ' + migrationGuidance + ' Distinguish a template href from navigation, copied links, old addresses and reloads. Check imperative calls and guard returns separately. Unknowns, gaps and manual checks remain even when a filtered page is empty.',
  '3. Call `aurelia_app_query_catalog` before improvising generic `aurelia_app_query` calls. Catalog rows are the authority for `queryKind`, `minimumAnalysisDepth`, paging, detail, source-file support, and continuation behavior.',
  '4. Use `aurelia_app_query_batch` when several related app summaries belong to one inspection move, especially with `page.size=0` rollup queries.',
  '5. For normal product pressure, use configured `analysis-limitations` and `aurelia_diagnostic_overview`. When derivation-level semantic audit is actually needed, use `open-seam-summary` or `open-seam-sites` before paging raw seam rows. Follow returned continuations when they fit the task.',
  '6. Use `page.size=0` on summary queries when the caller needs counts/clusters without row payload.',
  '7. For `aurelia_template_cursor_info`, position is semantic: cursor on a call name returns expression-site context; cursor on a member token returns expression-member owner type context.',
  '8. Omit `analysisDepth` unless intentionally controlling cache or cost. Query calls auto-select the smallest required app-world depth, and answers report the depth used when an app world is opened.',
  '9. Keep `applicationEntrypointPolicy=require-single-graph`. Use `aggregate-independent-graphs` only when independently booted entrypoints deliberately belong in one analysis.',
  '10. Check `supportsSourceFile` before file-scoping a query with `sourceFile` or `sourceFilePath`. Unsupported selectors return `result=unsupported` with accepted query families; trust that answer instead of retrying blindly.',
  AURELIA_PATTERN_WORKFLOW_ORIENTATION_STEP,
  '12. For docs context behind a pattern or framework concept, call `aurelia_docs_search`, then `aurelia_docs_fetch` with the returned `documentPath` and optional `sectionAnchor`. The docs are bundled; make no web requests for this context.',
  '',
  '## Worked Shape',
  '',
  'A typical repair-oriented flow is: workspace overview -> app overview -> configured analysis limitation or diagnostic summary with `page.size=0` -> focused row page or template cursor. Use open-seam summary/sites only when the task needs derivation-level audit. The final drill-down should name the exact source locus, diagnostic authority, and next query or source span when semantic-runtime has that evidence.',
  '',
  '## Release Guardrails',
  '',
  'Orientation content is app-agnostic. It teaches sequencing and affordances, not expectations about any particular app. If a public claim here stops matching runtime behavior, update the contract or weaken the claim before release.',
  '',
  'Early adopter feedback is useful, but this orientation resource does not transmit reports. If the user wants to share a reproducible MCP finding, ask them before preparing any external issue or report.',
].join('\n');

export function aureliaOrientWorkspacePromptText(input: {
  readonly workspaceRoot: string;
  readonly projectKey?: string | null;
  readonly includeRouter?: string | null;
}): string {
  return [
    `Orient to the Aurelia workspace at ${input.workspaceRoot}.`,
    'Follow the Aurelia MCP golden path: workspace overview first, app overview second, catalog before generic app-query calls, then summary clusters before row pages.',
    'After workspace overview, preserve its returned semantic workspace descriptor boundary by passing the same projectRootHints and excludedWorkspaceRoots on every related call. If editor parity matters, first seed those fields from the same host topology.',
    input.projectKey == null || input.projectKey.length === 0
      ? 'If multiple app candidates are present, select the project from aurelia_workspace_overview before deeper app calls.'
      : `Use projectKey ${input.projectKey} for deeper app calls unless aurelia_workspace_overview disproves it.`,
    'Use aurelia_app_overview with small diagnostic/analysis-limitation budgets. Pass appRetention=retain-app only if several app calls will share this session; omit raw open-seam sampling unless explicit semantic audit is needed.',
    buildProfileGuidance,
    frameworkGuidance,
    'Do not manually deepen analysisDepth for ordinary calls; semantic-runtime auto-selects the required query depth and reports the app-world depth used.',
    'Use page.size=0 on summary queries for rollup-only first reads, then follow continuations or page rows for the chosen cluster.',
    'Use aurelia_app_query_batch when several related summaries belong to one orientation move.',
    input.includeRouter === 'true'
      ? 'Because routing is in scope, call aurelia_router_overview after app overview with a small rowPageSize. ' + migrationGuidance
      : 'Call aurelia_router_overview only if the overview or user task makes route/viewport facts relevant.',
    'Use aurelia_docs_search and aurelia_docs_fetch for local bundled docs context instead of web requests.',
  ].join(' ');
}

export function aureliaInspectAppFeaturePromptText(input: {
  readonly workspaceRoot: string;
  readonly featureGoal: string;
  readonly includeRouter?: string | null;
  readonly includeDiagnostics?: string | null;
}): string {
  return [
    `Inspect the Aurelia app at ${input.workspaceRoot} for this feature or issue: ${input.featureGoal}.`,
    'Start with aurelia_workspace_overview and aurelia_app_overview. Then use aurelia_app_query_catalog to choose focused query families instead of guessing.',
    'Preserve the workspace overview response descriptor by passing its projectRootHints and excludedWorkspaceRoots on every related call. Matching an editor additionally requires the same initial host-topology inputs.',
    frameworkGuidance,
    input.includeDiagnostics === 'true'
      ? 'Because diagnostics are in scope, use aurelia_diagnostic_overview or aurelia_app_diagnostics early; these include ordinary TypeScript diagnostics as well as modeled Aurelia/template diagnostics.'
      : 'Use diagnostics when the overview, source edits, lint/formatter follow-up, or template work suggests weak typing, invalid commands, binding assignment pressure, or stale TypeScript facts.',
    input.includeRouter === 'true'
      ? 'Because routing is in scope, call aurelia_router_overview and follow route-context or viewport continuations before editing routing code. ' + migrationGuidance
      : 'Call aurelia_router_overview only when the feature goal or app overview makes route/viewport facts relevant.',
    'For binding-heavy work, batch binding-value-channel-summary, binding-data-flow-summary, and binding-observed-dependency-summary; use page.size=0 for rollup-first reads.',
    'Pass continuationIntents such as inspect, diagnose, repair, or verify on focused follow-up calls and prefer returned targetQuery continuations over local tool-order heuristics.',
    'Use aurelia_docs_search and aurelia_docs_fetch when official docs context would clarify the feature; the docs are bundled and require no web requests.',
  ].join(' ');
}

export function aureliaBuildAppFeaturePromptText(input: {
  readonly workspaceRoot?: string | null;
  readonly featureGoal: string;
  readonly focus?: string | null;
  readonly includeRouter?: string | null;
  readonly includeDiagnostics?: string | null;
}): string {
  return [
    `Plan and implement this Aurelia feature: ${input.featureGoal}.`,
    'The MCP tools make no project-file writes. Use them for semantic guidance, then edit files directly in the workspace; cache clear only reclaims analyzer caches and managed-session analysis retention.',
    input.workspaceRoot == null || input.workspaceRoot.length === 0
      ? 'For a new app or fresh feature shape, start with aurelia_pattern_menu and fetch a relevant pattern with aurelia_pattern_example. For an existing app, first obtain the absolute workspaceRoot.'
      : `Use workspaceRoot ${input.workspaceRoot}; start with aurelia_workspace_overview and aurelia_app_overview before editing.`,
    'For an existing workspace, preserve the overview response descriptor by passing its projectRootHints and excludedWorkspaceRoots on every related semantic call.',
    AURELIA_PATTERN_WORKFLOW_PROMPT_TEXT,
    'When you need framework docs context, use aurelia_docs_search and aurelia_docs_fetch; fetched docs are local bundled docs, not runtime web requests.',
    input.focus == null || input.focus.length === 0
      ? 'Use the feature goal as the inspection posture.'
      : `Treat ${input.focus} as the primary inspection posture while checking adjacent facts made relevant by overview, diagnostics, or continuations.`,
    'Use returned continuations as typed next moves, and pass continuationIntents to keep follow-ups aligned with the task.',
    'For forms/control bindings, query the binding summary triad before raw rows. Use page.size=0 for rollup-first reads.',
    input.includeRouter === 'true'
      ? 'Because routing is in scope, inspect router overview before editing route config, route params, links, or viewport layout.'
      : 'Inspect router facts only when the feature or app overview makes routing relevant.',
    input.includeDiagnostics === 'true'
      ? 'Because diagnostics are in scope, run aurelia_diagnostic_overview before and after edits.'
      : 'After source edits or lint/formatter autofixes, rerun diagnostics before declaring the app clean.',
    'For post-edit type safety, call aurelia_app_query with queryKind=typescript-diagnostic-summary or use the unified diagnostic overview before declaring the workspace clean.',
    'Prefer compact idiomatic Aurelia: DI-owned state/domain classes, direct state/domain template reads, source-backed getters for real derived behavior, sparse bindables, and explicit domain boundaries.',
    'Avoid one-hop view-model forwarding getters, callback bindables for non-leaf composition, broad observation disabling, and @computed unless explicit dependency or trackable-method semantics are intended.',
  ].join(' ');
}
