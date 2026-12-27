# Aurelia MCP 0.3.0 Protocol Reference

This page covers the 19 query tools. With [MCP 0.5.1](../README.md#install-the-published-release),
start the server with `--expert` after the script path. Without it,
you get the [eight default tasks](task-comparison.md), with different
names and selectors.

[0.3.4](../release-notes/mcp-v0.3.4.md) offered the query menu by
default. The version in a section heading marks when that feature
became available. MCP 0.4.0 also uses `--expert`, but doesn't have
the 0.5.0 route inspection or full preview targets. Check the schemas
of the running server and `aurelia_app_query_catalog` before choosing
a query kind.

For the change from 0.2.0, see the
[0.3.0 release notes](../release-notes/mcp-v0.3.0.md).

## Requirements

- Node >=22.13 <25
- TypeScript >=5.9 <7
- An absolute `workspaceRoot` for workspace-scoped MCP calls

Install inside the app for a supported TypeScript peer. For TypeScript 7,
use [separate tools](../README.md#if-the-app-uses-typescript-7).
The `typescript-diagnostic-summary` answer reports the package relationship,
not the compiler invoked by the build or the provider used by an editor:

| Relation | Meaning |
|---|---|
| `same-package` | Analyzer and workspace use the same TypeScript package. |
| `same-version-different-package` | Versions match, but package instances differ. |
| `different-version` | TypeScript versions differ. |
| `workspace-not-found` | The workspace TypeScript installation is unavailable. |

## Tool Index

MCP 0.5.1 retains the 19 tool names from 0.3.0.

| Area | Tools |
|---|---|
| Workspace and configuration | `aurelia_workspace_overview`, `aurelia_project_configurations` |
| Managed analysis state | `aurelia_analysis_cache_overview`, `aurelia_clear_analysis_cache` |
| App query discovery and summaries | `aurelia_app_query_catalog`, `aurelia_app_overview`, `aurelia_router_overview`, `aurelia_open_seam_overview`, `aurelia_diagnostic_overview` |
| App queries | `aurelia_app_query`, `aurelia_app_query_batch`, `aurelia_app_diagnostics` |
| Template queries | `aurelia_template_cursor_info`, `aurelia_template_completions`, `aurelia_template_diagnostics` |
| Authoring and framework grounding | `aurelia_pattern_menu`, `aurelia_pattern_example`, `aurelia_docs_search`, `aurelia_docs_fetch` |

The server also registers four resources:

- `aurelia://semantic-runtime/orientation`
- `aurelia://semantic-runtime/app-queries`
- `aurelia://patterns/menu`
- `aurelia://docs/index`

It also registers three workflow prompts:

- `aurelia_orient_workspace`
- `aurelia_inspect_app_feature`
- `aurelia_build_app_feature`

## Shared Workspace Input

Workspace-scoped tools share this boundary:

```ts
{
  workspaceRoot: string;
  projectRootHints?: string[] | null;
  excludedWorkspaceRoots?: string[] | null;
}
```

`projectRootHints` adds existing project roots known by the caller to
semantic-runtime's project-marker discovery. `excludedWorkspaceRoots` defines
hard authored-source boundaries and takes precedence over hints.

Each workspace response returns the normalized descriptor actually used. For a
discover-mode descriptor, pass
`workspaceDescriptor.projectTopology.projectRootHints` and
`workspaceDescriptor.excludedWorkspaceRoots` back as the flat inputs on related
calls. Descriptor reuse gives MCP-to-MCP source-world continuity. Matching a
live editor also requires the first MCP call to receive the editor host's root
hints and exclusions.

Managed sessions own their store namespace and project-input authority. The
transport therefore has no caller-owned `storeKey`, explicit `projects`, or
`projectDiscovery` inputs.

## Response Envelope

Successful tool calls return short text plus `structuredContent` with this
shared envelope:

```ts
{
  tool: string;
  generatedAt: string;
  workspaceRoot: string | null;
  workspaceDescriptor: SemanticWorkspaceDescriptor | null;
  value: unknown;
}
```

`workspaceDescriptor` is `null` for static tools and all-session cache calls.
Workspace-scoped responses carry the exact normalized source-world input.

Many semantic values use three independent answer axes. They replace the 0.2
`outcome` discriminator:

| Axis | Values | Meaning |
|---|---|---|
| `result` | `answered`, `unsupported`, `invalid`, `failed` | Whether the query ran and produced its declared answer shape |
| `selection` | `not-applicable`, `exact`, `absent`, `ambiguous`, `rerouted` | What semantic locus the query selected |
| `coverage` | `complete`, `open`, `truncated`, `not-applicable` | Whether the requested semantic basis was fully covered |

Clients must evaluate all applicable axes. A rename can return
`result=answered`, `selection=exact` and `coverage=open`. For example,
the server can identify the TypeScript declaration without knowing
that it's safe to change [a template used by two apps](task-comparison.md#why-did-rename-stop-with-no-candidates).
Check the status and reason before interpreting an empty edit list.

Compact text omits the ordinary
`answered`/`exact`-or-`not-applicable`/`complete` state and names exceptional
states. The complete machine contract stays in `structuredContent`.

## Project Configuration

`aurelia_project_configurations` reads native `aurelia.project.json` state
without opening an app world.

```ts
{
  workspaceRoot: string;
  projectRootHints?: string[] | null;
  excludedWorkspaceRoots?: string[] | null;
  view?: "configurations" | "diagnostics" | null;
  projectKey?: string | null;
  sourceFilePaths?: string[] | null;
  page?: { size?: number; cursor?: string | null } | null;
}
```

`view=configurations` is the default. Rows include the accepted configuration
version, application state, normalized exclusions, effective finding policy,
policy authority, and diagnostic count. `view=diagnostics` returns the
runtime-owned diagnostic kind, message, severity, and exact source span.

Omit `sourceFilePaths` to select every existing configuration, pass an empty
array to select none, or pass exact workspace-relative/absolute paths. Projects
using defaults without a native file have no inventory row.

See [project configuration](../../../docs/project-configuration.md)
for file versions, profiles and rollback.

### Review framework versions (0.4.0)

With MCP 0.4.0 or 0.5.x, put `--expert` **after** the script path.
On 0.3.4 the query tools need no flag, but framework review isn't
available.

Check `tools/list` for `view: "framework"`
on `aurelia_project_configurations`.
Unlike the native inventory and Vite settings, a review analyzes an app.
It reads saved files, not editor buffers. It never runs project configuration,
installs packages or writes source.

1. Select the root by path, not by the default app. Call
   `aurelia_workspace_overview`:

   ```json
   { "workspaceRoot": "/work/shop", "projectPage": { "size": 10 } }
   ```

   Match `structuredContent.value.value.projects[].rootDir` or the text
   `Project:` lines. Copy only its `projectKey`. If needed, put
   `structuredContent.value.page.nextCursor` in `projectPage.cursor`.
   Keep the same workspace root, hints and exclusions throughout.

2. Read the current project with `aurelia_project_configurations`:

   ```json
   { "workspaceRoot": "/work/shop", "projectKey": "review-alpha", "view": "framework" }
   ```

   Replace the example key with the exact returned key. No default project
   or `sourceFilePaths` selector is used. Inspect `active.packages`: which
   importer resolved each specifier, package role, requested range, actual
   manifest and version, and status. A range is not an installation. A
   dependency can use a nested compiler, not the one at the workspace root.
   Resolution alone does not establish registration or execution.

   **In MCP 0.5.x**, use `view: "packages"` with the workspace, project
   key and optionally `packageName: "@aurelia/template-compiler"` to
   inspect just the package rows. Omit `compareTo` and `sourceFilePaths`.
   Check the [selected entry](../../../docs/framework-versions.md#when-the-compiler-matches-more-than-one-release)
   under each importer. On 0.4.0 use `view: "framework"` for package
   resolution; there’s no separate package view.

   `active.profile` is the current **interpretation**. Normally it is
   `installed`, using supported published versions. An explicit development
   profile can be active even when the installed manifest still says RC.2.
   Check `active.rules` for states and reasons, `active.observations` for sites
   and `targets[].profile` (text: `compareTo=…`) for supported comparisons.

3. Repeat with **one** `compareTo` from the list:

   ```json
   {
     "workspaceRoot": "/work/shop",
     "projectKey": "review-alpha",
     "view": "framework",
     "compareTo": "2.0.0-rc.2",
     "page": { "size": 10 }
   }
   ```

   On an RC.1 app with `<let review_name.bind="message" review-title.bind="message"></let>`,
   look for a `let-underscores` change from `reviewName` to `review_name`.
   Check the later reads of that local. The hyphenated `review-title` is a
   control: the target remains `reviewTitle`. If camel case is intended
   across both versions, test `review-name.bind` with reads of `reviewName`.
   In another root on RC.2, try `"compareTo": "master-af62886741"` and
   inspect native text binding sites such as `<textarea>Hello ${message}</textarea>`
   and convention-discovered classes. Verify the intended displayed value
   and which classes should be exported before editing.

   Both interpretations read the **same captured sources**. The comparison
   is `proposed`, not a profile change. A target's `revision` identifies the
   modeled framework source, not a fingerprint of installed bytes.
   See [router migration](#review-router-migration-040) for
   the two distinct pins of proposal #2595, **not** master or GA.
   RC.0 is a historical control with limited coverage. No result certifies a
   full upgrade, arbitrary package combinations, build output or AOT support.

4. Read `structuredContent.value` as the answer. Check `result`, `selection`,
   `coverage` and `analysisBasis.revision`. Under its `value`, inspect:

   - `changes` for observed differences, `unchanged` for confirmed equal
     observations, and each side's `observations` for unknowns. A missing
     difference is **not** a match. Site paths are absolute; `start` and
     `end` are zero-based, half-open UTF-16 offsets. Check package ownership
     at the importer when a rule is unknown.
   - `totals` for whole-report counts. Check `activeUnknownRules` and
     `proposedUnknownRules` even if `unknownObservations` is zero. For
     example, an unresolved conventions plugin may leave no active site
     to compare with a class identified under an explicit profile.
   - **One** `answer.page` covers the
     variable arrays: changes, unknown observations, unchanged sites,
     active packages, other observations and proposed-side package evidence.
     The default page has up to ten rows. Both package lists describe
     installed evidence; the proposed view is not a second installation.
     Empty arrays on one page do not imply absence. `page.size: 0` keeps
     counts, profile and rule information without selecting evidence rows.
     For more, send the same selectors with a positive size and the previous
     `nextCursor` as `page.cursor`. A stale, foreign or malformed cursor gives
     `result=invalid` and `page.cursorProblem`, not fresh site advice.

5. After a client edit, **save and restart without the cursor**. Rerun
   `aurelia_diagnostic_overview` with the same workspace and project key;
   diagnostics reflect the active interpretation only. To withdraw a
   comparison omit `compareTo`. To model the historical `af62886741`
   checkout as active, the project owner can set
   `{"version":2,"frameworkProfile":"master-af62886741"}` in
   [`aurelia.project.json`](../../../docs/project-configuration.md),
   preserving other settings. To compare back to a published RC, name it
   explicitly. `"compareTo": "installed"` uses what's on disk now.
   Remove the override or set `"frameworkProfile": "installed"` to restore
   automatic selection. Invalid configuration? Check `view: "diagnostics"`.

### Review router migration (0.4.0)

**MCP 0.5.x:** For the [Aurelia 2.0 candidate](task-comparison.md#compare-with-the-20-preview),
start with `aurelia_project_configurations`, `view: "framework"` and
`compareTo: "candidate-5e3888dfe6"`. Use `freeze-5ca34bb1f0` for
the earlier preview. Both are unreleased. Follow `navigationCall` for
`view: "router-migration"` with the **same** target, or `rulesCall`
to return to the framework review. These are project-wide links, not
filtered continuations. Compare back to an RC with `view: "framework"`.

**Historical comparisons:** MCP 0.4.0 supports only the two pre-merge
router snapshots in this view. Both remain available in 0.5.x.
Use `redesign-2595-a46dfd2565` for revision `a46dfd2565` as in the
example below. The earlier `redesign-2595` still means `1f1641b78b`.
Neither includes the later decision about pages with no child routes.
See [router migration](../../../docs/router-migration.md#which-router-am-i-comparing)
for the scope of each target. A comparison doesn't activate the
proposed profile, run the app or apply edits.

1. Check `tools/list` for `view=router-migration` on
   `aurelia_project_configurations`. Start the server in `--expert` mode.
   Call `aurelia_workspace_overview` with
   `projectPage: {"size": 10}`, match the intended root, and preserve the
   workspace descriptor inputs. For installed package evidence first use
   [`view=framework`](#review-framework-versions-040).
2. Ask `aurelia_project_configurations` for the whole project's counts.
   Replace the example root and key with your own:

   ```json
   {
     "workspaceRoot": "/work/shop",
     "projectKey": "review-beta",
     "view": "router-migration",
     "compareTo": "redesign-2595-a46dfd2565",
     "page": { "size": 0 }
   }
   ```

   Both selectors are required. No `sourceFilePaths`, `queryKind`,
   `routerComparison` or `target` field belongs on this call. To see the
   text with the [installed CLI](../README.md#try-the-cli), substitute
   the actual script path, workspace and project key:

   ```sh
   node /path/to/au-query.js --expert project-configurations --workspaceRoot /work/shop --projectKey review-beta --view router-migration --compareTo redesign-2595-a46dfd2565 --pageSize 0 --text
   ```

3. Check `answer = structuredContent.value` for `result`, `coverage` and
   `page`. In `answer.value`, `totals` covers the project, `selected` counts
   all matches to the filters, and `pageCounts` describes only this page.
   `rows` counts placements; `sites` counts distinct authored operations.
   Several placements at one site can have different outcomes, so
   `sitesByStatus` need not sum to the site count. Repeated identical calls at
   different offsets are separate sites.

   The first page defaults to five rows. Zero selects none without losing
   totals or project-level `manualChecks`. When `nextCall` is non-null, use
   that exact `{name, arguments}` in `tools/call`, also printed as
   `Next call:` in text. It preserves filters and resumes at a positive
   size. The transport caps pages at 200 rows and targets 64 KiB of row JSON,
   not of the entire response. A first oversized row can still be returned.
   Check `omissions` on each row; abbreviated evidence is not complete advice.

4. To narrow the review, start a new page without the old cursor. The
   following optional selectors work together (all must match):

   | Selector | Value |
   |---|---|
   | `kind` | `template`, `imperative` (TS/JS) or `guard` |
   | `status` | `changed`, `unchanged`, `unknown`, `not-ours` or `gap` |
   | `source` | `{"filePath":"/work/shop/apps/beta/src/app.ts","offset":123}`; use the returned absolute path, omit the UTF-16 offset for the file |
   | `owner` | Exact owner label; not a unique placement identifier |
   | `siteId` | Copy a row's `siteId` for all placements of that authored operation |
   | `rowId` | Copy a row's `id` to re-read only that placement |

   For example, add `"kind": "imperative", "status": "changed"` to the
   request above and omit `page`. Then **replace** those filters with
   `"siteId": "<returned siteId>"` to check every context. Use `rowId`
   for details about one owner and placement. If a page shows just one
   site, `siteCall` (printed as **Site call:**) can do the unfiltered
   lookup for you. It's a separate question, **not** the paged `nextCall`.
   Keep the same project and workspace boundaries. Rows include the half-open UTF-16
   source range, and where known, owner, mount, registration and destination
   declaration ranges. Do not select by spelling or by array index.

5. Compare `before` with `after`. For example, an id `reports` at path
   `archive` can compete with another route at path `reports`. A bare
   `<a load="reports">` and root `router.load('reports')` can both switch
   destinations while the anchor still renders `/reports`. An explicit
   `load="route: reports"` can instead keep the destination but change
   the href. Inspect `disposition`, `destination`, `href`, `address`,
   `copied`, `saved` and `reload` separately. An imperative call does not
   render an anchor. A guard may not run. Missing outcomes are not success.
   Where available, `legacy` models `LegacyUrlSyntax`, not a recommendation
   to register it or a way to restore all earlier call syntax.

   The pin matters. With `useHref: false`, base `/app/` and hash routing,
   an ordinary `<a href="reports">` can be rewritten to a URL ending in
   `/app/#/reports` under `1f1641b78b`. Under `a46dfd2565` the attribute
   stays `reports`. Neither intercepts this click. Check the browser request
   and what the server returns. An anchor with `load="reports"` is a
   separate control: disabling `href` handling does not disable `load`.

   Record the active **rendered href and written URL separately before
   editing**. If they differ, `after` and `legacy` distinguish opening
   the active href (`previousHref`) from entering the active written
   address (`previousAddress`). A present null means unresolved. The
   compatibility field `saved` follows the active href when present,
   otherwise the written address. These comparisons use **today's saved
   project**, not an archive of URLs from earlier versions of its files.

   Inspect `reason`, `alternatives[].preserves`, `tradeoff` and
   `manualChecks`. Verify old public URLs and actual activation separately.
   Do not migrate a `not-ours` namesake. An `unknown` or a coverage `gap`,
   an empty selection or an app already using the proposal does **not**
   prove compatibility. Ordinary router samples, [link cursor review](#review-a-router-link-040)
   and active diagnostics remain separate.

6. After saving a source, route, configuration or package change, start
   again without identifiers or a cursor and compare the affected sites
   and their controls. IDs belong to one review revision; a cursor also
   belongs to the exact filters. Do not copy either across target revisions.
   On `result=invalid` inspect
   `answer.page.cursorProblem` or `answer.value.selectionProblem`, discard
   stale evidence and restart. An in-flight edit can instead cause a
   retryable tool error. Run `aurelia_diagnostic_overview` separately for
   the active app.

#### Review one source change without writing

Pass only `siteId` alongside the workspace,
project, view and target. Use a fresh page large enough for every placement.
Check `structuredContent.value.value.editReview`:

- `null`: no change review on a list, filtered request, partial page or
  continuation. A small initial page may offer a larger `siteCall`.
  Once the site exceeds the placement or byte limit, follow `nextCall`
  for manual inspection. The last page does not certify the combined
  rows or send you back to the first page. A row alternative describes
  a possible spelling on the proposal, **not** a verified edit.
- `refused`: inspect `reason` and the unedited placements. A change that
  works under North can still navigate to the wrong page under South.
  The original proposal pin is comparison-only.
- `omitted`: the full decision exceeds the separate 32 KiB JSON budget.
  Don't assemble edits from partial evidence.
- `proposed`: inspect the exact `edit.source`, `oldText`, `newText`,
  `preserves`, `tradeoffs`, and `manualChecks`. Each placement compares the
  original source and the trial (`editedBefore`, `editedAfter`,
  `editedLegacy`: active RC.2, chosen target, target with legacy URL
  entry). MCP 0.4.0 can propose an edit for the corrected #2595 snapshot.
  MCP 0.5.x also supports the candidate and the earlier full preview.
  These are static predictions, not live navigation results.

In the historical example, `load="route: reports"` and `router.load({ component: 'reports' })`
can preserve Archive at `/archive` while a previously copied `/reports`
opens Report under the proposal. A valid route, a component name alone or
an empty changed filter doesn't prove the original intent was preserved.
Compare the destination, parameters, viewport and addresses against the
**pre-edit** record. Keep a repeated call or link as an unchanged control.

MCP never applies a change. Re-read the same site, check the review identity
and exact source text immediately before editing externally, then save and
start a fresh comparison. A second edit needs its own fresh review. Check
real activation, Back, reloads and the previously recorded URLs in the app.

### Inspect Vite build and development settings (0.4.0)

In expert mode, `aurelia_project_configurations` also accepts
two **single-project** Vite views. This is separate from the native
file inventory above. Use `aurelia_workspace_overview` with
`"projectPage": {"size": 10}` to find the intended root and copy its
`projectKey`. Keep the same workspace hints and exclusions. For example:

```json
{
  "workspaceRoot": "/absolute/path/to/workspace",
  "projectKey": "<key from the matching project row>",
  "view": "build"
}
```

Repeat with `"view": "serve"` to check the development server separately.
Both require the exact project key; omit `sourceFilePaths` and `page`.
These calls read the selected project's saved configuration statically,
without running Vite, importing the config into Node or opening an app.
They model Vite's normal production build and development serve commands,
not custom modes, programmatic overrides or a different `--config`.

For an answered query inspect `structuredContent.value.value`. The same
production profile is available on `aurelia_app_overview` and the generic
`app-overview` query at `structuredContent.value.value.buildProfile`.

- Check `projectKey`, `projectRoot`, `command`, `configPath`, `providerModule`,
  `providerImport` and `source` before applying advice. `status: "aot"` or
  `"jit"` means the corresponding plugin was selected, not that it ran.
  `inactive` is not proof of JIT. For `unknown`, identify the unresolved input;
  for `conflict`, inspect both registrations. The AOT preset already includes
  the official plugin.
- Read `diagnostics` even if `result` is `answered` or the provider is known.
  Each entry gives `severity`, `code`, `message` and, when available, a
  `source` with `filePath` and half-open UTF-16 offsets `start` and `end`.
  Save a repair and repeat on the same connection. No cache clear is needed.
- `options` describes requested policy, not admission. Null can mean unknown
  or not applicable. Compilation mode is distinct from runtime-configuration
  replacement and optional framework linking. Compatible mode can preserve
  the whole app on JIT. In hybrid mode compare `runtimeTemplateCount` with
  `runtimeTemplates` (up to eight paths), not a count of compiled templates.
  An explicit compiler preview is not a released framework version.

Use the matching build's receipt or emitted output to establish actual
compilation, replacement, fallback or runtime cost. A static profile is not
an installation check, a live dev-server result or a build receipt. An editor
with unsaved changes can correctly disagree with this disk-based answer.

## App Queries

`aurelia_app_query_catalog` is static, workspace-independent vocabulary. It
accepts optional `group` and `queryKind` filters and reports the available query kinds,
minimum analysis depth, runtime boundary, selector support, paging, detail,
batching, and continuation affordances. It does not accept `workspaceRoot` or
create a managed session.

MCP 0.5.0 and 0.5.1 have 92 query kinds. The addition since 0.4.0 is
[`navigation-context`](#inspect-current-route-context).
The 0.4.0 catalog has 91.

The 18 query kinds added in 0.3.0 are:

- `analysis-limitations`
- `template-document-ownership`
- `resource-inventory`
- `template-resource-availability`
- `framework-capability-explanation`
- `binding-uncertainty-explanation`
- `resource-availability-explanation`
- `attribute-interpretation-explanation`
- `template-references`
- `template-rename`
- `template-rename-from-typescript`
- `template-code-actions`
- `template-semantic-tokens`
- `template-folding-ranges`
- `template-inlay-hints`
- `template-content-projections`
- `value-converter-applications`
- `runtime-expression-access-uses`

Use the catalog before constructing generic `aurelia_app_query` or batch
requests. It defines each query's selectors and other inputs. Unsupported
selectors return `result=unsupported` with the accepted affordance.

`aurelia_app_query_batch` opens one app/query-claim boundary for several
related queries. `includeAppProfile` and `includeAppQueryClaimProfiles` are
profiling fields and are normally omitted.

### Diagnostic coverage and paging (0.4.0)

Read `coverage` on the diagnostic answer itself. For a batch, inspect each
`structuredContent.value.value.rows[i].answer`; a complete batch can contain
incomplete answers. The app overview samples only available products.

An `authoringTemplateLimit` can leave one of several owners of the **same**
HTML file unchecked. A truncated answer can return every observed diagnostic
(even zero) with `presentation.complete: true`. That flag describes the
presentation of the observed rows, not coverage of all eligible owners.
Conversely, `page.size: 0` can return zero of two rows with complete coverage.
Paging changes which results you see, not which owners were checked.

For automated checks, use the affected answer's `diagnosticOmissions`
alongside `coverage`, not the wording in `value.displayText`. The batch
text groups causes even beyond the first eight summaries; each child
keeps its own evidence. Invalid cursors must be retried without the cursor.

| Omission | What to check |
|---|---|
| `authoring-template-limit` | Repeat without the compilation limit or the old cursor. A later limited request may reuse the wider analysis. |
| `source-discovery` | Review discovery limits and the intended project boundary. Removing the compilation cap alone cannot restore undiscovered files. |
| `unresolved-registration` | Check the registration path before assuming the resource is missing. |
| `binding-observation` | Reopen at `analysisDepth: "binding-observation"` if those checks are required. |

More than one cause can apply. The field is optional: its absence is
not proof that an answer is complete.

### Inspect current route context

In MCP 0.5.x, use `aurelia_app_query` with `queryKind: "navigation-context"`
and a `cursor` on a link value or the first argument of a router call.
For example, substitute the actual positions from the [worked
case](task-comparison.md#where-does-this-navigation-start).
Run the [installed CLI](../README.md#try-the-cli) with `--expert`:

```sh
node /path/to/au-query.js --expert app-query --workspaceRoot /work/store --queryKind navigation-context --cursor src/members.ts:12:24
```

The result describes the active placement(s), not the live route.
`origin` is the starting context before path prefixes; `start` is the
first table consulted; `matched` is the table supplying the match when
known. Treat a disagreement between targets, an omitted placement or
an unresolved receiver as a reason to inspect further. Compare
`placementCount` with the rows shown. The expert preview is bounded;
it's not an offset-paged query.

`template-cursor-info` can also include `navigationContext` beside
the original template evidence. `routerComparison` is still an explicit
comparison on a template, not an input to `navigation-context`.

`navigation-context` also selects a `getRouteParameters` call, a
first-level key on its result, a direct template read of a verified
field, or a `canLoad` or `loading` input. For a template token,
`template-cursor-info` can retain the ordinary binding evidence and
include `navigationContext.reader`. Request examples separately with
`navigation-context` at the same position, not with `template-cursor-info`.

At a reader, `reader.incoming: null`
means no reverse search was requested. Add `includeIncoming: true` for
examples at concrete saved inputs. Use it on the **child query** in
a batch. The reader’s selection and each input’s placement are separate:
three links to one reader need not mean three possible readers.

```sh
node /path/to/au-query.js --expert app-query --workspaceRoot /work/store --queryKind navigation-context --cursor src/detail.ts:12:20 --includeIncoming
```

See [Which record does this read?](task-comparison.md#which-record-does-this-read)
for that position. At a link, each `rows[].parameters.reads` item
retains its own result for that input. For a key, `values: null` means
unresolved; `[]` means absent unless `ownUndefined: true`, where the
matched path supplied an own property with value `undefined`. That
property can mask a query value. A contributor with `value: null`
represents a retained value that the instruction alone cannot establish.
A repeated query field can contribute a single array. Use the supplied
order and route IDs, not the order of properties in a type declaration.
A local `hook` input has a `channel` of `params` or `next.params`.
Neither inherits parent path keys. `usedKeys` records static accesses,
not executed lines. Never infer invocation from an available input.
Check `omitted` and counts: expert previews are bounded, not an exhaustive
list of callers.

**Seeing only 2 of 5 example placements?** There is no expert page
cursor for this query. If the **default** menu is available and permitted,
start a fresh [`aurelia_explain` inspection](task-comparison.md#which-record-does-this-read)
at the same position with `view: "navigation"`. When present,
`defaultInspection.selector` supplies the exact file and offset. Add
the same workspace root, project key, hints and exclusions. Confirm
the project and saved sources still match; expert analysis options
don't automatically transfer. Follow the default task's `nextCall`
in that session (CLI: start in `--jsonl`). If the task isn't available,
report the partial result rather than changing permissions.

### Review a router link (0.4.0)

On a saved template, put the cursor **inside the value** of a root link.
For example, for `<a load="reports">Reports</a>` on line 1:

```json
{
  "workspaceRoot": "/absolute/path/to/app",
  "cursor": { "filePath": "src/app.html", "line": 0, "character": 10 },
  "routerComparison": "redesign-2595"
}
```

Pass this to `aurelia_template_cursor_info`, or add
`"queryKind": "template-cursor-info"` for `aurelia_app_query`.
For a batch use `kind`, not `queryKind`, on the child and keep
`workspaceRoot` on the envelope. With no selector you get the **active**
answer (normally installed). A route target can also carry a typed
follow-up for this comparison.

This exact selector compares a supported active registration with the
**original** unpublished #2595 rules at `1f1641b78b`, not a second
compilation. In 0.4.0 use the [inventory](#review-router-migration-040)
for `a46dfd2565`. In 0.5.x choose
`"routerComparison": "candidate-5e3888dfe6"` for the 2.0 candidate,
`"freeze-5ca34bb1f0"` for the earlier preview or `"redesign-2595-a46dfd2565"`
for the corrected historical router snapshot. Verify
`value.routerComparison.target`. For these newer targets read `assessment`
when present, including `before`, `after` and any `legacy` outcome;
the original comparison fields can be null.
Check `installedVersion` separately from `activeProfile`. The legacy
`installed` outcome names the baseline under that profile. For a return
to published RC.2, use `view: "framework", compareTo: "2.0.0-rc.2"`
on `aurelia_project_configurations`.
For the original pin inspect `installed`, `preview` and `withLegacyUrlSyntax`:
compare `href`, `click`
and its written `address`, opening `copiedHref`, opening the original RC href
(`savedAddress`) and `reloadAfterClick`. The two declaration spans can differ
even if the href is identical. A null click for a missing generated href
does not predict a browser click. The alternatives explain trade-offs;
the tool does not write files. Save any intended change and ask again.

This covers a single unambiguous shell placement, simple static loads and
managed hrefs, including a named viewport suffix captured as parameter data.
It assumes a root base and ordinary intercepted clicks before guards. Hooks,
uncertain contexts, changed binding lowering and unsupported installs can give
`status: "unknown"`; absence of a comparison is not migration clearance.
Check historical addresses and actual activation separately. Unsaved editor
buffers may differ from this server's saved inputs.

## Paging And Continuations

Paged queries accept:

```ts
page?: {
  size?: number;
  cursor?: string | null;
} | null
```

`size=0` requests a rollup without raw rows where the query family provides a
summary. Large sizes clamp to the MCP row limit. A page can also stop at the
estimated row-JSON byte target; `page.byteClamped=true` and `nextCursor` identify
that case. Cursors are opaque and must be passed back unchanged.
For a child page in a mixed batch, keep the emitted `templateAnalysisBreadth`
if present: the same query by itself may otherwise request a narrower graph.
Replay before changing project selection or replacing the retained app.

Workspace project rows use `projectPage`. Router overview uses `rowPageSize`
for samples from each router-owned collection. Template cursor info is a single
locus answer and has no `page` input; template completions are paged.

Semantic answers can carry typed `continuations`. A continuation includes a
followable `targetQuery`, intent labels, cost, source requirements, epoch
dependencies, and blockers. `continuationIntents` filters the response envelope
for postures such as `inspect`, `diagnose`, `repair`, `verify`, or `profile`;
it does not change query materialization identity.

Open-seam overview groups derivations by unique authored source site while
preserving raw row counts and causal facets. It supports site paging and
filters, and has no `detail` input. Generic `open-seam-summary`,
`open-seam-sites`, and `open-seams` queries provide the catalog-owned summary,
authored-site, raw-row, and catalog-supported detail views.

## Managed Sessions And Cache Control

Workspace calls use managed semantic sessions keyed by normalized descriptors.
The session reconciles source membership, native project configuration, and
analysis-basis changes before ordinary operations. Descriptor-distinct sessions
retain and dispose their app generations independently.

App calls use query-profile retention by default, except that an explicit
page or overview sample request (including diagnostic overview's default page)
keeps the app for cursor replay. Handle-bearing answers also retain their owning
generation automatically. `dispose-app` is incompatible with `detail=handles`.
An app-world answer that releases its generation with rows remaining reports
`exhausted=false` without a next cursor. Restart with `appRetention: "retain-app"`
to page it. Reuse the same workspace, project and app settings when replaying
`targetQuery`: pass it unchanged in batch `queries`, or rename only `kind`
to `queryKind` for `aurelia_app_query`. If an edit or another query replaces
the app generation, restart instead of reusing a stale cursor.

Cache tools use a nested selector:

```ts
workspace?: {
  workspaceRoot: string;
  projectRootHints?: string[] | null;
  excludedWorkspaceRoots?: string[] | null;
} | null
```

Omit `workspace` to inspect or clear all retained sessions. The selector scopes
session-local retained analysis. The TypeScript dependency `SourceFile` cache is
process-owned: a non-`preserve`
`typeSystemDependencyCacheClearPolicy` applies once to that process-wide cache.

`aurelia_clear_analysis_cache` is retention control, not a required
after-edit correctness step. It mutates analyzer caches and session-local
analysis retention, and never writes project files.

## Errors And Currentness

Handler and runtime failures use MCP `isError=true` and return an
`aurelia_mcp_error` structured envelope whose `value.error` includes `name` and
`message` plus available codes and currentness facts. Input-schema validation
is owned by the MCP SDK and returns the standard `-32602` invalid-params error
without the Aurelia structured envelope.

Stale-operation and analysis-currentness failures can include changed read
keys, facets, semantic fact keys, source-world revisions, and analysis-basis
revision. Retryable currentness errors set:

```json
{
  "retryable": true,
  "retryAction": "reissue-tool"
}
```

Disposed-session and reentrant-operation errors are non-retryable. Other errors
carry the structured facts available from their owning error type.

## Project-Write And Analysis Boundary

The server reads project sources and returns analysis, Patterns, docs, prompts,
and structured next moves. It makes no project-file writes; MCP clients or
coding agents apply edits.

The semantic model covers static, source-resolvable behavior. Live navigation
and guards, arbitrary plugin or state-store execution, scheduling, bundler
callbacks, and general application runtime behavior are outside its boundary.
