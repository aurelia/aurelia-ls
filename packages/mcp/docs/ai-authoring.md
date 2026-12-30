# Aurelia AI authoring guidance

Pick **one** instruction block for the tools the client actually lists.
These examples are optional project rules, not a requirement to use an
analyzer for every edit. Put the relevant lines in a workspace rule file
such as `AGENTS.md` or `CLAUDE.md`. Don't give an agent both sets of tool
names or ask it to configure a second server automatically.

**Upgrading from 0.4.0, 0.5.0 or 0.5.1?** Keep the same menu. Restart the server
and [verify the connected client](providers/README.md#upgrade-an-existing-connection).
If you still use 0.3.4, keep the query block. Replace it if you switch
to tasks: an instruction to start with `aurelia_pattern_menu` won't
switch the server to expert mode.

## Default tasks

Use the relevant parts of this block if the client lists `aurelia_map`. See the [task reference](task-comparison.md).

```markdown
# Aurelia Agent Instructions

- Use only tools listed and permitted in this session, including for
  follow-ups. Don't change permissions or switch interfaces. With only
  `aurelia_map` and `aurelia_check`, identify the project and report
  saved findings, not edit safety or upgrade effects. If a call isn't
  permitted, name the exact file, project, unresolved question and the
  check that would answer it. A missing tool isn't a negative finding.
- For Aurelia questions, pass the absolute workspaceRoot. Use `aurelia_map`
  to locate the app, route or component if ownership is unclear. Match
  projectKey by root; filePath is relative to the workspace, not that app.
  Preserve projectRootHints and excludedWorkspaceRoots when supplied.
  VS Code folder settings and unsaved buffers are not shared automatically.
- Use `aurelia_explain` on a template token. Use `aurelia_rename` for
  references or, with newName, an edit preview. Use exact saved positions
  and check the intended declaration, not just the spelling. Preserve
  public aliases. Never apply a partial or refused plan; follow the
  returned recheckCall before editing. A chooser, no plan or a changed
  reviewed set is not success. The recheck tests freshness, not behavior.
  If a template check says Authoring only, verify the registration in
  each affected setup. Don't use a rechecked plan to settle that question.
  Check which other apps import the component and what each caller
  supplies. A complete list in one project can miss uses in another.
  If candidateCall is offered, follow it separately for unproven sites;
  never treat those as edits. To recover known references after a refusal,
  keep the project and location; omit newName, expectedText, view and page.
- At a direct template key, `getRouteParameters` or a router hook input,
  use `aurelia_explain` if it supports route parameters. Follow
  incomingCall for saved examples.
  Keep each value with its input and placement. Never infer the current
  record or a completed save from a declaration, link or example. A
  hook input needn’t agree with a helper read or prove the hook ran.
- For examples, use `aurelia_find_guidance` then `aurelia_read_guidance`
  with a returned patternId or document selector. Check each guide's
  source revision and cautions against the project's version and
  registration. The comparison target does not select matching docs.
- Use `aurelia_framework` with view=build or view=serve for saved Vite
  settings. Static configuration is not proof of what actually ran.
- For upgrades, inspect `aurelia_framework` first. Compare only the intended
  target with `aurelia_migration`. If navigationCall is offered, inspect
  both navigation sites and rule changes. Preserve view and compareTo.
  Neither an RC.2 label nor one matching file identifies the candidate
  or earlier preview.
  Check all placements before editing
  one shared site. Record current links and addresses before replacing them.
- Use `aurelia_check` on saved files. Check the project after editing code
  that templates use. To compare against existing findings in one session,
  request view=baseline before editing and send compareCall after saving.
- Distinguish tool success, exact selection, coverage and true template
  representation. Follow relevant pages. Restart after changes without
  stale IDs or cursors. Test the actual behavior before claiming a fix.
```

## Published 0.3.4 or explicit expert mode

Use this block if the client lists `aurelia_workspace_overview`. The
[query reference](reference-v0.3.0.md) distinguishes the original menu
from features added in 0.4.0 and 0.5.0. Use only the selectors your
running server offers.

```markdown
# Aurelia Agent Instructions

- Follow only the steps your client permits. Don't switch interfaces
  or change permissions. If only `aurelia_workspace_overview`,
  `aurelia_app_query` and `aurelia_project_configurations` are available,
  use the overview to identify the project, check its active settings
  and request `queryKind: "app-diagnostics"` for that project. Report
  saved scope, omissions and any checks you couldn't make.
- Start with `aurelia_workspace_overview` for the absolute workspaceRoot.
  Supply projectRootHints and excludedWorkspaceRoots on that first call
  when applicable; preserve them on subsequent calls. Match the project root.
  Use `aurelia_app_overview` for context and `aurelia_app_query_catalog`
  before choosing app query kinds.
- Use `aurelia_pattern_menu` and `aurelia_pattern_example` by patternId for
  curated examples; `aurelia_docs_search` and `aurelia_docs_fetch` for
  bundled documentation. Treat `support.followUp` as verification hints
  after adapting the code, not autofixes.
- Check saved changes with `aurelia_diagnostic_overview`, then inspect
  `aurelia_app_diagnostics` for affected files, including consumers.
  Read selection and coverage and follow relevant pages. These results
  cannot establish what ran in a browser.
- If `aurelia_project_configurations` lists view=framework, use it for the
  selected project before comparing an explicit target. For a router-only
  comparison use view=router-migration if available. If checking Vite
  settings, compare the build and serve views when supported. Static
  configuration doesn't establish execution.
```

## Authoring choices for either interface

Apply the conventions of the app you are editing. The following defaults
are useful when there isn't already a project decision:

- Prefer platform HTML/browser semantics and native controls.
- Keep local state on view-models. Put shared or longer-lived feature state and
  commands in injected TypeScript classes through Aurelia DI.
- Use `@bindable` for parent-to-child inputs.
- Prefer injected state/service classes over EventAggregator, callback
  bindables, broad two-way/from-view bindables, or ad hoc cross-component event
  chains for shared feature behavior.
- Do not use callback bindables as the default way to pass commands between
  components; promote shared feature behavior to injected services instead.
- Treat routes as navigation transactions: `canLoad` decides entry, `loading()`
  prepares route-critical data after guards, shell/router events show
  navigation progress, and `promise.bind` is for secondary non-gating async
  content.
- Use `IRouteContext.getRouteParameters()` when nested route and query values
  form the identity for async route data loading.
- Use fetch/data services for HTTP boundaries. Keep cache, interceptor, retry,
  cancellation, and auth policy explicit instead of folding them into generic
  component code.

Supported but narrow choices:

- DOM refs are for small browser APIs such as focus, selection, measurement, or
  scroll calls on elements the component renders.
- `$attrs` transfer is for native wrapper components, not vague component APIs.
- Use validation-plugin patterns when native constraints are not enough; keep
  server validation errors in the same validation-controller display path.
- Use server-query collection patterns when the server owns filtering, sorting,
  pagination, and shareable URL query state.
- Use auth/session route guards for navigation UX, while mirroring every
  authorization decision on the server.
- Use i18n locale-service patterns for stable translation keys and runtime
  locale switching; keep validation localization and lazy namespace policy
  separate.
- Use dialog/modal patterns for blocking confirm/edit flows that return close
  results; keep non-blocking overlays in portal patterns.
- Use virtual-repeat for client-owned large collections with stable row
  geometry; it reduces DOM cost, not API payload size.
- Custom attributes, template controllers, dynamic composition, fetch
  interceptors, fetch cache policy, and portal-backed notification overlays are
  deliberate tools, not default answers.

When examples are not enough:

- Verify against the bundled docs and the app’s actual setup for
  state/store plugins, validation localization, lazy i18n namespaces, external
  auth SDK flows, persistence/offline queues, design-system governance, and
  broad migration/modernization.
- Do not use `@aurelia/router-direct` for new public guidance; prefer the
  standard router patterns surfaced by the MCP.
- Do not ask for the old `app-builder` or `source-lowering` public grammar;
  use Patterns, bundled docs, and semantic-runtime verification instead.
- Do not revive Aurelia 1 `.delegate` or `.call`; semantic-runtime reports
  those removed binding commands as `AUR0713`.
