# Aurelia tasks: MCP and CLI reference

[Aurelia MCP 0.5.2](../README.md#install-the-published-release) offers the
same eight tasks to your coding agent and on the command line.
If your server advertises `aurelia_workspace_overview` instead of
`aurelia_map`, you're on the [query menu](reference-v0.3.0.md):
0.3.4 or `--expert` mode on 0.4.0 or 0.5.x.

[Tool index](#calls) · [Rename](#explain-and-rename-a-token) · [Switching clients](#switching-clients) · [Workspace boundaries](#workspace-boundaries) · [Diagnostic baselines](#compare-saved-checks) · [Migration](#assess-migration)

## Launch

[Install the release](../README.md#install-the-published-release) or
[build locally](../README.md#develop-from-source). The paths in the last column are
relative to the installed package, usually `node_modules/@aurelia-ls/mcp`.
Run the server from an MCP client and the CLI from a terminal.

| Use | From the LS checkout | From the installed package |
|---|---|---|
| MCP | `node packages/mcp/out/server.js` | `node au-mcp.js` |
| CLI | `node packages/mcp/out/query.js` | `node au-query.js` |
| Expert MCP | `node packages/mcp/out/server.js --expert` | `node au-mcp.js --expert` |
| Expert CLI | `node packages/mcp/out/query.js --expert list` | `node au-query.js --expert list` |

For example, point your client at the new server and call `aurelia_map`:

```json
{"workspaceRoot":"/work/shop","view":"projects"}
```

Replace the example path with an absolute workspace path. Inspect the
project key and root in `structuredContent.value.value.choices`, or follow
the corresponding `mapCall`. To try the same operation from the terminal:

```sh
node /path/to/au-query.js map --workspaceRoot /work/shop --view projects
```

## Switching clients

**Coming from 0.5.1, 0.5.0 or 0.4.0?** Keep the same menu. Stop the
old server, replace the package and [check the connection](providers/README.md#upgrade-an-existing-connection).
Refresh tools, schemas, prompts and resources. From 0.4.0, look for
`candidate-5e3888dfe6` in `aurelia_framework` if permitted, or
`navigation-context` in the expert `aurelia_app_query_catalog`.
Both were already present in 0.5.0.

**Start a fresh rename review.** MCP 0.5.0 could confirm a plan
that missed [another caller](#why-did-rename-stop-with-no-candidates).
For edits made with 0.4.0, check [computed dependencies](#when-a-dependency-is-outside-the-proposed-edits)
too. If you use the VS Code extension, update it separately to 0.8.0.
Don't use a proposal from an older tool to get around a refusal.

**Coming from 0.3.4?** Stop the server before replacing the package.
Keep [project configuration](../../../docs/project-configuration.md) at
version 1 while any editor or MCP reader still needs it. MCP 0.3.4
rejects a version-2 file as a whole; even unchanged exclusions can stop
applying.

1. Choose one menu. To keep an existing integration, put `--expert` **after**
   the new server script path. To adopt the eight tasks, omit it. None
   of the 19 previous tool names is a task name.
2. Update [copied project instructions](ai-authoring.md) and review **both**
   allow and deny lists. An old allowlist can hide every task; denying an
   old name does not deny its replacement. Check the [client setup](providers/README.md)
   actually active for this workspace.
3. Reconnect and refresh tools, input schemas, prompts and resources.
   Even `aurelia://semantic-runtime/orientation` has different content on the
   two menus. The earlier three prompts stay on the expert menu; the task
   prompts are `aurelia_trace_feature` and `aurelia_review_migration`.
4. Verify a permitted read through the **connected client**. Use
   `aurelia_map` with `view: "projects"` or, in expert mode,
   `aurelia_workspace_overview`. Confirm the intended root and exclusions.
   A successful launch, a CLI listing or a visible resource alone cannot
   verify client permissions. Restart any paging, baselines and reviews.

| Previous call or goal | Default task to try |
|---|---|
| Workspace, app or router overview | `aurelia_map` for ownership, source paths and feature links |
| Template cursor information | `aurelia_explain` |
| References or rename via an app query | `aurelia_rename` (omit `newName` to list references) |
| App, file or template diagnostics | `aurelia_check` for rows, or `view: "summary"` for groups |
| Installed versions and active compiler rules | `aurelia_framework` |
| Framework comparison or router migration | `aurelia_migration` with an explicit target |
| Pattern menu or docs search | `aurelia_find_guidance` |
| Pattern example or docs fetch | `aurelia_read_guidance` |

These are routes to the same **questions**, not drop-in argument or
response conversions. For example, replace the expert diagnostic selector
`sourceFile: { filePath: "apps/shop/src/app.html" }` with the task's
top-level `filePath: "apps/shop/src/app.html"`. The path is relative to the
workspace, not the selected project. A task may answer with an absent or
ambiguous selection instead of running the check. Even with zero rows,
inspect `templateScope` before saying the template was checked.
For the full query catalog, batches, completions, configuration inventory
or cache controls, launch with `--expert` as the first argument after the
script path. That mode also exposes the earlier prompts and resources.
A failed task does not switch modes.

**Rolling back:** stop the server. Restore the earlier dependency and
lockfile, reinstall, and restore the launch command, permissions,
project instructions and [compatible configuration](../../../docs/project-configuration.md#sharing-a-configuration-and-rolling-back).
Reconnect and repeat the scope check. MCP 0.4.0 has both menus, but
doesn't accept either full 2.0 preview profile. If returning to
[0.3.4](../release-notes/mcp-v0.3.4.md#install-after-publication),
remove `--expert` and use the query menu. There is no separate CLI in
that version.

If you tried the earlier task prototype, replace `au-tasks.js` with
`au-mcp.js` (`out/task-server.js` → `out/server.js` from source). The CLI
no longer requires its old `--tasks` prefix. See [Assess migration](#assess-migration)
for how to move the earlier router-specific call.

## Workspace boundaries

The server does not read a VS Code session. An editor folder switched
off with `aurelia.activationMode` is **not automatically excluded** from
a separately launched server. When several clients must inspect the same
saved scope, supply the same root, project hints and exclusions. For
example, give `aurelia_map` these arguments:

```json
{
  "workspaceRoot": "/work/shop",
  "projectRootHints": ["apps/storefront", "libs/ui"],
  "excludedWorkspaceRoots": ["apps/legacy"],
  "view": "projects"
}
```

MCP **prompts** take strings. When `prompts/list` advertises
`projectRootHints` or `excludedWorkspaceRoots`, pass each as a JSON array
encoded in a string. For example, the text of the `projectRootHints` field
can be `["apps/storefront","libs/ui"]`. The first **tool call** in the
prompt uses real arrays. The published 0.3.4 prompts
can ignore extra arguments without reporting an error. On that version,
give the arrays directly to workspace tools, including the first overview.

A hint adds a known project root to discovery. An exclusion leaves a
subtree out of workspace discovery and authored ownership. These are
analysis boundaries, not a filesystem sandbox or a guarantee of
identical diagnostics. Use absolute paths or paths relative to
`workspaceRoot` inside the arrays. The CLI flags are repeatable:

```sh
node /path/to/au-query.js map --workspaceRoot /work/shop --projectRootHint apps/storefront --projectRootHint libs/ui --excludedWorkspaceRoot apps/legacy --view projects
```

Keep these selectors on subsequent project requests. Reuse each full
returned call, including its workspace arguments. Do not copy offsets
from an unsaved editor buffer.

## Calls

All project tools require an absolute `workspaceRoot` over MCP. The CLI
defaults it to the invoking directory; use `--workspaceRoot` when different.
Use absolute or workspace-relative `filePath`. If multiple projects match,
select an exact returned `projectKey` or narrow to an owned file rather than
assuming the first app. File positions are **zero-based** UTF-16 line and
character. Returned source intervals are half-open UTF-16 offsets. For
`explain` and `rename`, pass `offset` (for example the start of a finding)
**instead of** the line and character pair, on the same saved source.
Keep the original BOM and line endings when computing a position. A
normalized copy can select a different occurrence of the very same word:
a repeat local and a view-model member can both be called `message`. Check
the selected declaration and scope, not just the spelling.

| MCP name | CLI command | Main inputs |
|---|---|---|
| `aurelia_map` | `map` | Optional `projectKey`, `filePath`, feature `query` or `view: projects\|features\|files` |
| `aurelia_explain` | `explain` | Saved `filePath` and `offset` or `line`, `character`. Inspect a template token, `view: "bindables"` for public inputs, or `view: "navigation"` for [links and router calls](#where-does-this-navigation-start) and [parameter reads](#which-record-does-this-read) |
| `aurelia_rename` | `rename` | TypeScript or template position; references unless `newName` requests a plan. Optional `expectedText` with `newName` |
| `aurelia_check` | `check` | Project or file diagnostics; `view: "summary"` or retained baseline comparison. Check `aurelia.project.json` separately. |
| `aurelia_framework` | `framework` | Installed packages, active rules and targets; `view: "packages"` or `"rules"` for details, `"build"` or `"serve"` for Vite settings |
| `aurelia_migration` | `migration` | Required `compareTo`, optional `area`, `status`, `filePath`, `rowId` and target-specific selectors |
| `aurelia_find_guidance` | `find-guidance` | Offline `query`; optional docs `documentPathPrefix`. Use `view: "patterns"` to browse examples. |
| `aurelia_read_guidance` | `read-guidance` | Offline `patternId` or `documentPath` with optional returned `sectionAnchor`; `view: "outline"` for headings |

The CLI accepts both names. Use `list` and `<command> --help` for discovery,
`--help --json` for the MCP **field schema**, `--json` for structured
answers or the default for human text. Read the descriptions too: the
server also checks field combinations, such as a complete position for
`rename` and no `page` on `check` with `view: "baseline"`. The task CLI
defaults an omitted `workspaceRoot` to the current directory; an MCP
project tool needs the absolute path. From your app directory, substitute
the actual script path and saved locations. The source positions below
match the repo's [ProductCard example](../../semantic-runtime/fixtures/pressure/aliased-bindable-surfaces/src/).

```sh
node /path/to/au-query.js map --view projects
node /path/to/au-query.js explain --filePath src/product-card.html --line 2 --character 10
node /path/to/au-query.js explain --filePath src/app.html --line 1 --character 4 --view bindables
node /path/to/au-query.js rename --filePath src/product-card.ts --line 9 --character 45 --expectedText labelText --newName headlineText
node /path/to/au-query.js check --json
node /path/to/au-query.js framework
node /path/to/au-query.js framework --view build
node /path/to/au-query.js framework --view serve
node /path/to/au-query.js migration --compareTo 2.0.0-rc.2 --area templates
node /path/to/au-query.js migration --compareTo redesign-2595-a46dfd2565 --kind imperative --status changed
node /path/to/au-query.js find-guidance --query "custom element"
node /path/to/au-query.js find-guidance --view patterns
node /path/to/au-query.js read-guidance --patternId template.dom-ref
```

To avoid shell quoting, pass a JSON **arguments object** to `--input -` on
stdin. A one-shot command closes its session at exit. For retained queries use
`node /path/to/au-query.js --jsonl`: one complete command per line,
one JSON response per nonblank line, in order. A line can be the returned
`nextCall` object. An invalid command yields an error on that line; later
requests still run and the process reports a nonzero exit. Ordinary semantic
refusals are answers: inspect their status and coverage, not just exit code.

```json
{"name":"aurelia_check","arguments":{"page":{"size":0}}}
```

The optional orientation resource is `aurelia://semantic-runtime/orientation`.
Clients with prompt support can use `aurelia_trace_feature` (pass an exact
`filePath` for a known file or a `query` for a component or route) or
`aurelia_review_migration` (optionally specify `compareTo`). Both take an
absolute `workspaceRoot` and optional `projectKey`. Asking for a prompt
suggests how to begin; it does not analyze the project.

Prompt arguments are strings. To preserve workspace boundaries, encode
`projectRootHints` and `excludedWorkspaceRoots` as JSON arrays inside
strings. For example, a **prompt** takes `"excludedWorkspaceRoots":"[\"archive\"]"`;
the suggested **tool call** uses `"excludedWorkspaceRoots":["archive"]`.
Do not pass the singular CLI flag names to prompts. Look at the first
suggested call before running it: confirm both the selected workspace
and its discovery inputs. Older servers can silently drop misspelled
prompt arguments even when the corresponding tool rejects them.

## Find the right project and file

Start with `map` or `map --view projects`. Follow `nextCall` to see additional
projects; `choices[].mapCall` selects **that** project. Don't infer the
intended app from the first item or a package name. App candidates are a
subset of all project frames. A project chooser returned by another task
means that task has **not** run. Repeat it with the chosen key.

After a package rename, an earlier project key can disappear even when
the app hasn't moved. A fresh check for that key can
return a project chooser instead of a comparison. Confirm the new owner
and take a new baseline. Don't transfer a cursor or a baseline just
because only one project remains.

In one project, use `map --query dispatch` or pass a known `filePath`. The
feature view ties routes, template owners, element uses and registration
evidence to source locations. Paths are not complete navigation URLs.
Inspect both declarations when two scopes select different resources with
the same spelling. A match for one consumer need not apply to a second.
A linked library template can be visible through a named consumer without
being editable or independently checkable there. An empty feature search
doesn't prove absence from source. Use `view: "files"` for admitted files,
or ordinary search for arbitrary text.

## Where does this navigation start?

A user is on **Members**, under **Users**. An Admins link works in the
layout but fails when moved into the page. The address in the browser
hasn't changed. The owner of the link has.

Use `aurelia_explain` on the saved link **value**, or on the **first
argument** of the router call, not on the method name. For example, if
line 12 (zero-based) starts with `return this.local.load('../admins');`,
the first dot inside the string is character 24. Substitute your workspace and actual
position:

```json
{"name":"aurelia_explain","arguments":{"workspaceRoot":"/work/store","filePath":"src/members.ts","line":12,"character":24}}
```

Read `navigationContext` under the **active** rules. On the 2.0 candidate,
given an `IContextRouter` call in Members and an `admins` path registered
by Users:

- **In**: App → Users → Members. This is the routed placement, not the
  browser's current screen.
- **From**: Members. An `IRouter` call without a context starts at the
  app root instead. Check for an explicit context before assuming either.
- **Lookup**: Users. The `../` crosses a routing level, not necessarily
  one URL segment. A bare `admins` from Members doesn't reach its sibling.
- **Match / Target**: the path in Users selects Admins. For a route ID,
  the matching table can differ from the starting table. Neither a static
  target nor a rendered href proves the transition will finish.

Keep each placement separate. The cursor can select one spelling even
when `placementCount` is greater than one. The range in `selection`
identifies the token; `source` covers the operation. Check copied links,
the written address and reload independently. A dynamic instruction
can leave the destination unknown even when the origin is clear.
See [Routing context](../../../docs/routing-context.md) for a shared
route and a layout whose child adds no URL segment.

Use `view: "navigation"` for only this evidence. Follow each `nextCall`
in the same session. After a save, inspect the current position again
without the old page.

This inspection uses the app’s active rules. It doesn’t select a
2.0 preview or trace the live app. To ask **what changes** under another
version, use [migration](#assess-migration). MCP 0.4.0 doesn't include
this inspection.

## Which record does this read?

You’re reviewing a Save button on a detail page. The account route is
`accounts/:id` and the child route is `details/:id`. Both fields are
strings. For `accounts/A-17/details/D-52`, **which ID would Save use?**

Start at the **read**, not the URL. If a method contains
`return this.billing.id;`, point `aurelia_explain` at the final `id`.
You can also select the `getRouteParameters` method name where `billing`
is initialized. For example, if line 12 starts with that return statement,
`id` begins at character 20 (both zero-based):

```json
{"name":"aurelia_explain","arguments":{"workspaceRoot":"/work/store","filePath":"src/detail.ts","line":12,"character":20}}
```

For a direct template read like `${routeParams.itemId}`, select
`itemId` to inspect that key or `routeParams` to inspect the field.
The ordinary answer keeps the template token, binding and diagnostics.
A same-named repeat local, a member of a generic type and an unrelated
object don’t establish a parameter source.

An ordinary read shows the merge strategy and possible route owners.
`navigationContext.reader.incoming: null` means the tool **hasn’t
searched** for saved examples. In a retained session, send the returned
`incomingCall`. This asks the same tool for `view: "navigation"`.
Keep following `nextCall` as issued. From the CLI you can request the
first page directly:

```sh
node /path/to/au-query.js explain --workspaceRoot /work/store --filePath src/detail.ts --line 12 --character 20 --view navigation
```

Each example names a saved input and its placement. Under that exact
path, a child-first read of `id` gets `D-52` from Detail. A parent-first
read gets `A-17` from Account. Change only the account in a second link
and the child ID can stay the same while the billing record changes.
Inspect the link itself to see how other reads handle that input. Use
the saved example’s `selection.filePath` and `selection.start` as
`filePath` and `offset`. To go back from a projected read to its
declaration, use `method.filePath` and `method.start`. Keep the same
workspace, project key and exclusions. If those exact positions are
missing, don’t substitute the start of the entire operation.
`navigationContext.rows[].parameters` keeps the destination route chain,
query entries and reads together; the source owner chain may be different.

Don’t assume `getRouteParameters<{ id: string }>` supplies an ID. Check
the actual route, query inclusion and merge options. An absent key, an
empty string, an unknown result and a value retained from an earlier
navigation are different. No observed incoming example doesn’t mean
there are no callers. Verify the [read and the saved record](../../../docs/routing-context.md#which-id-does-the-page-read)
in the running app, especially if a component is reused. These tools
inspect saved code. They don’t run Save or read browser state.

Some parameter summaries say **value hidden** for names such as
`access_token`. This isn’t redaction. Source snippets, URLs, other
readings and structured results can still contain the original values.
Check them before sharing a report.

### When the hook and helper disagree

An app opens `items/42?itemId=99&ref=nav`. The page shows **99** but
the button saves **42**. Both can come from the same visit.

With `items/:itemId` and `treatQueryAsParameters: true`, compare these
inputs on the saved link and at the actual script reads:

| Read | Fresh result for this link |
|---|---|
| `loading(params, next)` → `params.itemId` | `"42"` · the route’s own path takes priority over query |
| `params.ref` | `"nav"` · no same-named path parameter |
| `next.params.itemId` | `"42"` · this node’s own path, no query |
| `context.getRouteParameters().itemId` | `"99"` · child-first helper with query included |

On the hook side, select the argument or its consumed key. A verified
`canLoad` or `loading` input is local to the node being entered.
An ancestor’s `:itemId` alone doesn’t supply it. A helper **inside**
`loading` still follows the helper’s merge rules.

These are hook inputs **if called**. Changing only the query can leave
an existing instance and its stored fields intact. Check which read
feeds the button, then observe a fresh visit and a change on the
existing page. Verify the record that was actually saved.
[Compare the hook and helper](../../../docs/routing-context.md#what-if-the-page-uses-loadingparams)
or [try both visits on the delivery screen](../../../docs/delivery-review.md#try-two-ways-to-get-to-the-same-address).

### Rename the field or change the route?

In `${routeParams.requestId}`, `routeParams` names a local field.
`requestId` is a key the router supplies. A TypeScript annotation such
as `getRouteParameters<{ requestId: string }>()` describes that key;
changing the annotation and template together won’t change the router.

If you want a clearer local name, select **`routeParams`** for its own
preview. To change the key itself, review the path, query, callers and
hook inputs together. A `route-parameter-key` refusal still allows
reference inspection. Those references are not an edit list. On the
template key, follow `explainCall` when offered to see where the value
could come from. Earlier builds can propose incomplete edits; a
successful recheck only verifies freshness.

## Explain and rename a token

A binding target and its expression can have different diagnostics. In
`aurelia_explain`, “none at this cursor” applies only to that token.
When available, inspect `attributeValueSource` and follow `checkCall`
on the same file.

**Did the form assign a value?** On a checkbox bound to
`checked.bind="selected"`, inspect `selected` in the binding, not another
read of the same name. When available, `formWrite` explains the write.
The [delivery alerts example](../../vscode/README.md#what-changes-when-i-check-the-box)
adds South to an existing array. Save includes South even though the
setter that marks the form dirty never ran. Check what the getter
returns, which item the matcher selects and which collection Save reads.
An absent `formWrite` isn't proof that nothing changed.

For a component, attribute or template controller, follow `bindablesCall`
when offered, or use `view: "bindables"` at the resource name. This view
shows the public inputs of the selected declaration. A public attribute
can differ from its TypeScript property (for example `display-label` →
`labelText`). An unresolved attribute is not a default spelling, a weak
type is not a guarantee, and the declared mode isn't necessarily the
effective mode at a particular use. Check selection and coverage before
interpreting the rows. Matching tag names alone don't identify the owner.

**Which component runs?** The text of an `aurelia_explain` reply can
say `template=authoring` even with `selection=exact` and
`coverage=complete`. That's a match for editing the template, not proof
of registration. Follow `checkCall` if offered, or use `aurelia_check`
on the saved template. If it says **Authoring only**, check the caller's
dependencies and what the app registers at startup. If a setting can
select [a different component under the same tag](../../../docs/getting-started.md#check-a-binding-in-your-own-app),
verify both before renaming a bindable. A recheck doesn't test those
branches.

To list references, call `aurelia_rename` without `newName`. To preview a
rename, add `newName` and optionally `expectedText`, the exact selected
spelling. The latter is not necessarily the property name. Check
`selectedText`, the target, preserved alias uses, any unresolved candidates
and the actual edits. A reference is not necessarily an edit.

**When a rename is refused**, check the stated reason first. Look for
applied exclusions and a `configurationCall` for configuration
problems. If a source exclusion didn't take effect, fix it and check
the scope again. Check receiver ownership before changing a same-name
lookalike. Don't use a reference list as an edit list.

The first reply from `aurelia_rename` can include up to five unproven
locations in `candidateRows`. `candidateCount` counts those locations
across all pages. [Zero doesn't mean it's safe to edit](#why-did-rename-stop-with-no-candidates).
If a `candidateCall` is present, follow it **as issued** in the same
session. Its `nextCall` continues the candidate list. This is separate
from the original `nextCall` for references or edits. A 0/0 edit page can
still have more candidate evidence. For an explicit CLI read, for example:

```sh
node /path/to/au-query.js rename --workspaceRoot "/work/store" --filePath src/app.ts --offset 153 --newName chosen --view candidates --pageSize 5
```

Replace the example position with an actual saved member location. For
multiple pages use `--jsonl` from the start. A candidate read never returns
a plan, even when the name is safe. On an older server without this view,
a short preview may omit locations. If an expert reference query is
already available and permitted, use the same project and saved location.
Don't carry a page cursor across processes. If you can't inspect the
remaining sites, report what's unverified rather than proceeding.

Inspect all pages. Immediately before making changes outside the tool,
follow the returned `recheckCall` when available. It rechecks the plan
and returns its **first page**; it does not lock or edit any files.
Check for an error first. In the answer (`structuredContent.value` for
MCP), require `result: "answered"`, `selection: "exact"`, `coverage:
"complete"` and `value.status: "available"`. Verify all pages against the
reviewed edits and old source slices. A chooser, a missing plan or changed
evidence means stop and start again at the intended location. CLI exit
status alone cannot tell you that the plan is still current.

Freshness doesn't prove behavior. Suppose the field `disabled` is true.
In `<input disabled.bind>`, the name also identifies the property on the
input. An older proposal could leave you with `locked.bind` and an
**enabled** input. To rename just the field, first save
`<input disabled.bind="disabled">`. Request a new preview and check
that only the name inside the quotes changes on that line. After saving,
verify the input is still disabled. Check public keys such as `{ ticket }`
and unchanged callers too.

### Why did rename stop with no candidates?

Two apps import the same queue. Its template reads `${item.bay}`.
If you change `bay` to `dock` in one app and in the template, the other
app still supplies `bay`. Its column goes blank.

MCP 0.5.0 can propose that edit and confirm it on recheck.
Since 0.5.1, MCP can refuse it with `shared-template-targets` and
`candidateCount: 0`. There's no second occurrence of `bay` to point
to in the template. Both apps render the same line.

Check the [workspace root and exclusions](#workspace-boundaries).
Use `aurelia_map` with `view: "projects"` to find the apps. Follow
the imports from each. Do they reach the same file or separate copies?
Check which field each app supplies. Don't exclude a caller to get a
plan. The refusal doesn't give you a rename across apps.

**One app can be enough.** Suppose the queue shows either outgoing
or reviewed shipments. Only reviewed shipments have `tracking`.
Ask to rename `Reviewed.tracking` to `trackKey` at its TypeScript
declaration. MCP 0.5.0 can report `no-aurelia-references` even though
the template reads the field. Since 0.5.1, the selection can be `exact`
with `open` coverage and **one candidate**: `${item.tracking}`.
That's a place to inspect, not an instruction to replace it. A
nullable read such as `${maybe?.label}` can also stop a rename.

If a previous edit changed only the script, try the reviewed list.
A passing TypeScript check won't tell you that the tracking number
disappeared. Check both branches before keeping the change.

### When a dependency is outside the proposed edits

In a quote editor, `price` starts at 7 and a line contains two units.
The total reads `this.price * this.qty`, but `@computed('price')` also
names the field. A rename to `fare` can look right on the first render
even if the total no longer updates.

**MCP 0.4.0 can miss that string, even on a successful recheck.**
Don't apply a proposal that leaves the dependency behind. In 0.5.x,
inspect the declaration, template, method and dependency together.
If the tool can't establish what a dependency observes, inspect the
reported source and the owner of the watched object. To read verified
uses, repeat `aurelia_rename` at the same saved position with **neither**
`newName` nor `expectedText`, and without `view` or `page`. Unproven
locations are not substitutions.

If a computed dependency lives in a shared constant, first verify
which property it names and where else that constant is used. If
appropriate, give this getter its own explicit dependency, save and
request a **new** preview. Inspect the string as well as ordinary
TypeScript and template reads. After editing, increment the price twice:
the rendered total must go **14 → 16 → 18**. Check any other consumer
of the constant too. If you cannot justify the edit, leave the name
alone and report the blocker.

## Compare saved checks

A check without `filePath` covers the selected project. A file check
filters findings to that file; it does not follow all of its consumers.
Follow `projectCheckCall` to recheck the selected project after editing
a script a template uses. Use `view: "summary"` for groups and sample
locations. The totals cover the selected scope, not just this page.
The returned `rowsCall` requests all scoped findings, not only the sample
or the selected group.

Read `templateScope` independently of diagnostic row coverage. Zero rows
with an unrepresented template do **not** certify the bindings. Inspect
`templateScope.unrepresentedExamples` for up to three unmatched candidates.
These are not necessarily errors or intended Aurelia templates.

For example, adding a missing `discountCode` to the view-model and
pointing its template import elsewhere can both produce zero rows for
`quote.html`. In the first case, check that this file still has a
compiled resource in the app. In the second, restore the intended
import before judging the fix. With only authoring resources, check
registration too. Match same-named apps by project root. Compare
[Aurelia: Check Active File](../../vscode/README.md) with the saved
check only after saving the template **and** its companion script.

A file check of [`aurelia.project.json`](../../../docs/project-configuration.md)
reports configuration state and problems only. Follow `configurationCall`
on a project check or framework report if there is a separate configuration
problem. Don't add these counts to app diagnostics. After editing a
configuration, save and check both the file and the project. The configuration
file itself cannot be used for a diagnostic baseline.

To distinguish regressions from existing noise, use one server
connection or start `node /path/to/au-query.js --jsonl` in the
workspace and send:

```json
{"name":"aurelia_check","arguments":{"projectKey":"shop","view":"baseline"}}
```

Substitute a real project key. Save an edit, then send the exact
`value.value.compareCall` from that reply, as one line in the **same**
process. It uses `since` with that fixed baseline, **not** the preceding
call. Repeat after further saves to compare back to the same point. Use
`nextCall` to page the differences on a single save. Take another
baseline if you want to measure a repair from the broken state.

**Did the same component get the value?** A comparison can say
“no reported differences” even when the answer is no. For example,
in `<rate-cell amount.bind="row.cost">`, ask `aurelia_explain` about
`amount` before and after the edit. Compare the **Property** paths,
not just the class names. Two classes called `RateCell` can declare
`amount` in different files. Follow `bindablesCall` when offered to
compare the types. The old binding can pass a number to a numeric
input and the new one can pass text to a string input. Both can be valid.

- The task compares reported messages and locations including duplicate
  counts, not inferred causes. An absent location belongs to the old save;
  a relocated message does not establish that the same code moved.
  Ambiguous duplicate matches are explicitly marked.
- Each task session retains at most eight explicit baselines in memory,
  oldest first to expire. One-shot commands cannot share them. The
  analyzer writes no baseline files.
- The comparison uses the full selected set, not the ordinary eight-row
  page. It declines incomplete or oversized collections (1,024 rows or a
  2 MiB raw row budget; 512 KiB per retained snapshot). A changed checker,
  project scope or represented template set can also prevent comparison.
  `comparison: "unavailable"` is not a zero delta. Inspect a fresh
  ordinary check, narrow the scope or take a new baseline. A stable subset
  of represented files in a project is still only that subset.

## Inspect Vite configuration

`aurelia_framework` without a view shows the active interpretation and
package evidence. To inspect the selected project's saved Vite config,
compare `view: "build"` and `view: "serve"` with the same project key.
Omit paging for these two views. A config can request AOT on build and
JIT on serve. Check unresolved settings and conflicts alongside the
reported status; unknown is not JIT. Neither view runs the config,
verifies emitted assets or describes what `vite preview` is serving.

## Assess migration

`aurelia_migration` replaces the prototype `aurelia_router_migration`.
Use `framework` for current facts and supported targets; move `compareTo`
to `migration`. In expert mode the equivalent detailed views remain on
`aurelia_project_configurations`.

- Compare a supported release, `installed`, or a named development snapshot
  without changing the project's active profile. The default rule view
  groups observations by area. A rule gap without a source is
  **not another affected site**. Use
  `area`, `status`, or `filePath` to narrow the results. A file selects
  an entire project in `framework`, but filters evidence in `migration`.
  Preserve the selected consumer for an imported source. To inspect a rule
  finding, keep the target and project, set `view: "rules"`, and replace
  filters and paging with its `rowId`.
- On the two router-only proposal pins, `migration` defaults to
  `view: "navigation"`. Its inventory covers placements, not every route
  configuration change. Also follow the project-wide `rulesCall`: a lazy
  route factory can change behavior with no navigation sites. The two
  views may overlap; never add their counts. `navigationCall` returns to
  the inventory. These are historical snapshots from before the #2595
  merge, not its final code, the pinned master snapshot or a GA release.
  A preview package can report the same version as a published RC while
  behaving differently. Inspect the requested and resolved packages, and
  read the [version-selection limits](../../../docs/framework-versions.md).

### Compare with the 2.0 preview

In MCP 0.5.x, ask `aurelia_framework` for the targets. If you see the
two #2595 snapshots but neither of the following names, check which
server your client started. MCP 0.4.0 doesn't recognize these builds.

| Selector | Full framework source (unreleased) |
|---|---|
| `candidate-5e3888dfe6` | `5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48` · includes the six changes since the freeze |
| `freeze-5ca34bb1f0` | `5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d` · earlier API freeze |

Both advertise RC.2. Neither means the current branch head,
`master-af62886741`, a #2595 router snapshot or a published release.
The examples below compare against the candidate. Keep the earlier
selector for reproducing an earlier review.

Start a session with the [installed CLI](../README.md#try-the-cli).
Substitute the path to your copy of `au-query.js`. A one-shot command
can show totals, but it exits before you can follow a returned call.

```sh
node /path/to/au-query.js --jsonl
```

Send each request as one line. Replace `/work/store` with the absolute
path of the RC.0, RC.1 or RC.2 workspace. If there are multiple apps,
use `aurelia_map` with `view: "projects"` first and include the intended
consumer's `projectKey` in both requests.

```json
{"name":"aurelia_framework","arguments":{"workspaceRoot":"/work/store","page":{"size":0}}}
```

```json
{"name":"aurelia_migration","arguments":{"workspaceRoot":"/work/store","compareTo":"candidate-5e3888dfe6","page":{"size":0}}}
```

The first request lists supported targets and the active profile. Follow
`packagesCall` to inspect the installed files for each importer.
The second request compares project rules on the saved source without
switching profiles. Send its entire `value.value.nextCall`, when present,
as the next line in **that same process**. Keep following the returned
calls for evidence. `navigationCall` opens a **separate project inventory**.
Don't add the two totals. Keep `view: "navigation"` even when focusing a
`siteId` or asking for proof. A reported `lookup` explains where resolution
started and which route table matched, which can differ from the component
that owns the template.

To inspect just imperative calls, for example:

```json
{"name":"aurelia_migration","arguments":{"workspaceRoot":"/work/store","compareTo":"candidate-5e3888dfe6","view":"navigation","kind":"imperative","page":{"size":1}}}
```

A filter can hide a declarative link or another placement. To remove
it, use `projectCall` when offered, or keep just workspace scope, project
key, target and `view: "navigation"`. `rulesCall` switches to project
rules, **not** to the remaining links.

**What would an edit do?** A change proposal requires installed and
active RC.2 rules at the effective router registration. RC.0 and RC.1
comparisons are still useful for inspection. Follow `siteCall` for a
fresh review. Compare **Saved · active** with **Saved · target** to see
the migration effect. Compare **Saved · target** with **Edited · target**
to see what the proposed spelling would change under the target router.
Check both the old href and the written URL. No change has been applied.

**Already using either snapshot?** Check each importer with `framework
--view packages`. `build.matches` can include several targets. The two
snapshots even share the template compiler. A JS match unique to one
snapshot differs from the advertised release. Neither proves which code
runs or that the whole installation matches. Verify dependencies, aliases and actual build
conditions. `build.variantFiles` lists checked alternatives relative
to the package manifest's directory. `declarationIssues` names missing
or differing type files there, even on a type-only edge. A JS match
doesn't establish the declaration a TypeScript consumer sees. Those
counts compare to **published** files. Also check the named comparison
if reported: `installed.differentFromCandidate` and `candidateDifferences`
on the importer, or `installed.differentFromFreeze` and `freezeDifferences`
for the earlier snapshot. Restoring one published file can reduce the
first count and move the project *away* from the intended snapshot.
An empty list does not certify the install.

To select the candidate explicitly, set `"frameworkProfile":
"candidate-5e3888dfe6"` in the project's version 2 `aurelia.project.json`,
preserving other settings. Save and confirm **Active** in `framework`.
For reverse comparisons, use `--compareTo 2.0.0-rc.0`, `2.0.0-rc.1` or
`2.0.0-rc.2`; narrow to `--area routing` for routing rules. A published
target has no specialized navigation inventory. Comparing a snapshot
to itself tests agreement on observed facts, not compatibility. For
automatic interpretation again, remove the override or set it to
`"installed"`. After any change, restart without prior IDs or cursors.
Offline guidance uses its own documentation revision, not this selector.

Before upgrading, keep the old source, config, manifest, lockfile and
running build together. For each placement, compare the copied link,
clicked destination and written URL, then reload and open an old
bookmark. Check the component **and** its parameters, not just the URL.
Test an unaffected link too. To reverse the upgrade, restore compatible
source, settings and packages from that same point, restart, confirm the
active rules and repeat those checks, including URLs shared during the
upgrade. A reverse rule comparison doesn't perform a rollback.

### Read every page of a CLI comparison

If the [shipping screen](../../../docs/rc-upgrades.md) is still on RC.0,
compare it with RC.2. Look for `let-underscores` **and**
`observation-watch-immediate`. Don't stop at the first page. A size of
20 is a ceiling: a byte limit can end the page sooner. Adding up
filtered results can double-count the same finding.

Start a session in the sample's `store` directory with MCP 0.5.2
installed locally:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js --jsonl
```

Send this as one line:

```json
{"name":"aurelia_migration","arguments":{"compareTo":"2.0.0-rc.2","page":{"size":20}}}
```

Check `value.page.returnedRows` and `value.page.totalRows`. Send the
whole object at `value.value.nextCall` as the next line in **that same
process**, not just the cursor. Repeat until there's no next call.
If you started with a one-shot command, start over here. Its session
ended when it exited.

### Inspect the installation and a shared location

Use these views in MCP 0.5.x. If you're still on 0.4.0, the basic
comparison works but the separate package and rule views of
`aurelia_framework` aren't available.

- **Which package did this import find?** Use `aurelia_framework` with
  `view: "packages"` and optionally `packageName: "@aurelia/template-compiler"`.
  The rows describe imports, not unique installations. Check the
  [matching releases](../../../docs/framework-versions.md#when-the-compiler-matches-more-than-one-release)
  for the selected JavaScript entry. A blank filtered page doesn't prove
  the package is absent.
- **Why a warning on a match?** If `installed.variantIssues` is nonzero,
  look for `build.variantIssues` on the package rows. These paths are
  relative to the package. Check which entry your build actually uses.
  A missing development file doesn't invalidate a match on the production
  entry.
- **Which rules apply?** The initial framework summary can show a sample.
  Follow `rulesCall` when offered or ask for `view: "rules"` to page through
  project rules. An enabled rule doesn't prove that a template uses it.
- **What else uses this line?** In a release comparison with
  `aurelia_migration`, use `view: "rules"` and `area: "routing"` for routing
  results. If a parent changes how a shared link resolves, the same source
  range can have separate rows with a `placement`. Keep the returned
  placement with its result. Don't pair rows by label. A reported
  `impact` summarizes a static comparison at that placement, not a
  successful navigation. To inspect one link on either full snapshot,
  add its `source.filePath` as `filePath` and `source.start` as `offset`
  to the project `navigationCall` arguments. Review all matching placements.
- **Before editing**, compare `selectedCounts` with the project `counts`.
  A row's `rangeCounts`, when present, includes other readings of that
  exact range even if a filter hid them. Follow `rangeCall` when offered,
  or pass `filePath` and an `offset` inside the saved source range without
  area, status or row filters. That finds all rules covering the offset.
  Follow `projectCall` to return to the whole project, `packagesCall` for
  package evidence and `nextCall` for another page of the current selection.

For example, to review the [shipping screen](../../../docs/rc-upgrades.md)
on RC.0, ask the [installed CLI](../README.md#try-the-cli) what would
change on RC.2. Run these from the sample directory and compare the
reported sites with the behavior after correcting the recipient:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js framework --view packages --packageName "@aurelia/template-compiler"
node ./node_modules/@aurelia-ls/mcp/au-query.js migration --compareTo 2.0.0-rc.2 --status changed
```

## Look up offline guidance

`aurelia_find_guidance` with a query searches the bundled docs and
includes a separate preview of matching Patterns on the first page.
Use `nextCall` for further docs and `patternCall` for more examples.
Don't exchange the two cursors. A `documentPathPrefix` restricts the
search to docs. To browse only Patterns, use `view: "patterns"` and
follow `nextCall`. Only this view allows an omitted query.

Use `aurelia_read_guidance` with **either** a returned `patternId`
**or** a `documentPath` and optional `sectionAnchor`. Neither tool needs
your app's workspace. After adapting a Pattern, use `aurelia_check` on
the actual project; `support.followUp` is guidance, not an autofix.

Check **Docs source** and `cautions` before using a snippet. MCP 0.5.2
bundles the [RC.2 guides](../docs-source.json). Neither `frameworkProfile`
nor `compareTo` changes that revision. The linked site may show a
different page. For example, the server can return a guide to
[`@computed` on methods](../../../docs/rc-upgrades.md#can-i-put-computed-on-a-method)
even from an RC.0 app. Inspect the project's packages with
`aurelia_framework` separately.

For a concrete version check, compare your project to the candidate
before copying a portal example. Use `callback-context.bind:
analyticsService` in the portal markup; `callbackContext` is the
JavaScript property. With `callback-context.two-way: receiver`, attaching
on RC.0–RC.2 or the earlier preview can fill an initially empty receiver.
On the candidate it stays undefined until set. Clear an override and reopen
on a different record; check both the callback's `this` and the bound value.
Aurelia LS labels its markup corrections in the reading view. It doesn't
rewrite the archived guide.

## Interpretation and limits

- Tasks use the same saved-source authority, validation, answer projection
  and wording on the CLI and task MCP. The tools do not write files or run
  the app. A successful response is not a successful build or browser test.
- On project calls, read `structuredContent.value` in MCP (the CLI's JSON
  envelope has the same `value`). Check `result`, `selection`, `coverage`,
  `page`, and the focused payload under its `value`. Follow `nextCall`
  with unchanged selectors in the same session. After saving, restart
  without old result IDs or cursors. An explicit check baseline is the
  exception. The server can retire inactive analysis for a workspace
  or one of its projects. A cursor can expire even if the files haven't
  changed. Restart the query instead of stitching older pages to newer
  ones. If an expired `aurelia_check` page offers a `restartCall`, that
  call starts at the beginning with the same selectors. It keeps `since`
  for a comparison; it doesn't replace the baseline. A baseline compares
  reported findings; it doesn't keep an old project or its cursors alive.
- In the [router inventory](../../../docs/router-migration.md), placement
  counts are not site counts. Summary rows are grouped only within a page;
  related placements outside a filter or page are labeled separately and
  do not consume its cursor. Keep the workspace, project, view and target.
  Replace filters and paging with `siteId` to inspect all placements or
  `rowId` for one placement. For an
  imported file, provide the consuming app's `projectKey`; reading a dependency
  does not grant edit scope. Follow `siteCall` when offered to request the
  [read-only change review](reference-v0.3.0.md#review-one-source-change-without-writing).
  It requires the complete site on a fresh page (task limit: eight placements,
  also subject to a byte budget). If the site won't fit, use `nextCall` to
  inspect the remaining placements manually. Joining pages cannot produce
  a verified edit. Use `rowId` to drill into a single summarized placement.
- A focused site review returns the decision first. Match each site's
  placement `id` to `editReview.placements[].rowId` for the six readings
  (before, proposed and legacy, each with and without the edit). A refusal
  can precede any trial; never infer a recommendation from an alternative.
  The compact readings preserve URL roles separately but omit declarations,
  secondary route IDs, empty parameter maps and default viewports. If the
  placement data would exceed 7 KiB, the structured preview labels its
  readings **Direct navigation only**. All mounts remain, but the other
  URL roles require the detailed response. This display allowance is not
  an edit limit or a guarantee about a client's context window. Equal
  component names do **not** establish identity. Follow `proofCall` (same
  fresh, unfiltered site with `detail: "full"`, CLI `--detail full --json`)
  for verbose structured evidence, including declaration locations.
  This rechecks the site; it cannot bypass an omitted or refused review.
  If a result is truncated or the saved source changed, do not act on a
  fragment. Re-read from the saved source and check every placement.
  Before any external change record both the rendered link and written URL.
  A fresh comparison can't recover old bookmarks. Neither proposal pin is GA.
- If a document excerpt is truncated, follow `outlineCall` when available.
  Use `documentPath`, `view: "outline"` and `nextCall` to browse headings,
  then fetch with just the document path and exact `sectionAnchor`.
  Outline pages contain headings, not the document body.
- Offline examples are not checked against the selected app. Documentation
  is labeled by its bundled source revision when known. A returned section
  selector may distinguish repeated headings; pass it unchanged, not as a URL.
