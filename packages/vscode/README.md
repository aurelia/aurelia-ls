# Aurelia 2

Check bindings, follow definitions and rename symbols across templates and scripts.

Open a template or script in your project and press **F1** for the Command Palette.

- **Aurelia: Check Active File** shows whether Aurelia included this file, even when Problems is empty.
- **Aurelia: Preview Rename** lets you review edits across files before applying them.

The extension models component contracts and template-to-TypeScript connections.
It recognizes decorators, conventions, `static $au`, `.define()` calls, package
resources visible to analysis, and Aurelia binding syntax.

Unproven facts stay explicit in semantic evidence. Problems excludes broad or
non-actionable uncertainty. Hover includes typed uncertainty only when it affects
the selected answer; broader resource state appears in **Aurelia Resources**.

## Features

### Hover

Hover selects one supported Aurelia token at its exact authored range. Template
members and locals show the selected type and any proved local role. Bare
`$this` shows the current binding context; each authored `$parent` hop shows the
corresponding ancestor context.

Member cards may include source documentation, visibility, and deprecation.
Exact calls may show the selected overload or instantiated generic signature.
Resource cards show authored identity and Aurelia kind, adding an alias
relationship or implementation when source evidence proves it. Bindable
declarations show their public type and declared default mode. Bindable usages
show the current effective mode and its authority. Static route IDs and paths
show their selected route context.

A card includes at most one presented cursor diagnostic or typed uncertainty
that affects its answer. Broad origin and provenance stay in **Aurelia
Resources**, and resource-tag hover does not enumerate bindables.

### Diagnostics

Source-linked diagnostics cover unknown elements and attributes, expression
errors, and binding mismatches. Errors identify definite correctness or
configuration failures. Warnings identify high-confidence risks that Aurelia may
still tolerate at runtime. Information is reserved for exact, actionable
incomplete-analysis loci. Broad ownership/admission uncertainty and operational
failures stay out of standalone Problems.

Problems refresh when a series of edits settles. An existing squiggle can remain
briefly while you type. If the template or a synchronized dependency changes
during a pull, Aurelia discards the obsolete response and requests current results
instead of publishing the old message or a temporary empty report.

**Did the fix work, or did the file leave analysis?** With the template or
script active, run **Aurelia: Check Active File** from the Command Palette.
The title tells you whether this check included the template, found only
authoring evidence or couldn't establish participation. No owning project
and multiple owning projects both stop a file check; neither is a clean
result. For an unmatched template, check the component's template import,
file naming and registration. For a missing owner, check project roots
and exclusions. An unavailable service is a different problem.

The picker uses current editor inputs. A saved tab can still have an
unsaved neighbor in the same workspace. Select a finding to jump to its
rechecked range, **Recheck** after a change, or press Escape to close.
Up to eight locations are shown. This is a new, file-only Aurelia check,
not a refresh or history of Problems. Native validation and diagnostic
grouping can make counts differ from Problems and saved-source tools.
It doesn't tell you what a build emitted or whether the app works.

For a directory-linked package **inside the same workspace**, a single open
declaration can supply unsaved text to the importing template. Go to Definition
can follow that live editor rather than opening a second copy from disk. This
doesn't grant permission to edit through an alias. Avoid editing both spellings:
if they disagree, the editor at the requested path wins, and Aurelia won't pick
between competing aliases for a third path. If you repoint a link, preserve any
unsaved work separately and reopen the locator to work against the new target.

VS Code's native TypeScript/JavaScript provider owns ordinary Program
diagnostics. For invalid Aurelia decorators, the extension checks the native
Problems currently visible in the same document for the related checker code and
range. It shows the Aurelia Problem when native validation is disabled or the
matching TypeScript Problem is absent. When Aurelia's semantic
diagnosis and generated template checker evidence describe the same authored
problem, the semantic diagnosis owns the squiggle and the checker fact appears
as related information. You can change how a supported
[analysis limitation](#analysis-limitations) appears. There is no general
severity override, inline suppression, or blanket strict mode.

An owned HTML template switches to **Aurelia HTML** mode when its compiler identifies an
interpolation in an enabled CSS or JavaScript region. For example, a style value such
as `width: ${value}%` can render valid CSS after binding. Embedded validation uses
the authored regions and interpolation boundaries to report CSS and JavaScript
findings at the original ranges. `html.validate.styles`, `html.validate.scripts` and
the CSS validation settings apply to the template. Embedded JavaScript uses the bundled
TypeScript compiler and browser types. When available, the Worker obtains the installed HTML provider's jQuery declarations
from the editor. Project-specific ambient declarations belong to the project's own script checker. Plain HTML and unaffected
templates keep their ordinary native validators.

Set `aurelia.templateDiagnostics.suppressNative=true` for a workspace folder to
disable embedded CSS and JavaScript findings on all of its proved templates.

Exactly owned templates keep bounded Aurelia recovery Problems for supported
malformed tags, attributes, comments, declarations, and foreign-content CDATA
in either language mode. This coverage is a defined recovery set, not a general
HTML validator.

Aurelia HTML retains HTML language-service participation and completions. As a
separate language mode, it can change file icons, `[html]`-scoped settings,
snippets, formatter selection, and related editor behavior. Unowned HTML stays
native, and global `html.validate.*` settings are unchanged.
When suppression is enabled, cold ownership proof is asynchronous, so native diagnostics can appear briefly before the
mode settles. Withdrawing ownership or disabling suppression restores native `html` mode and validation.

### Review the framework version

Open an app template, script or `aurelia.project.json` and run **Aurelia: Review Framework Version**.
Choose **Inspect active interpretation** to see how the editor reads this app, including
unresolved rules and the package each importer actually resolved. An installed version
is different from the range in `package.json`. Normal installs need no configuration.
The editor uses the published versions it recognizes, not a branch guess or the Vite provider.

Choose **Compare with** to ask about another target on the same captured sources.
For a release, pinned master or the installed packages, the first row separates
changed, unresolved and confirmed unchanged sites from **rule gaps**. Each rule
counts once at a given range, even if several contexts reach it. A gap means
there was no observed site for a rule that differs or needs investigation. It
doesn't add to the number of affected sites. Open the first row for coverage,
limits and counts by area. When confirmed and unresolved evidence coexist,
use the next row to focus on unresolved sites or rule gaps. **Back to all
results** restores the full list.

Search for a file, excerpt or area. Select a row to compare both readings, see
why they matter and what to verify. Use **More** for long explanations, **Open Source**
for an eligible location or **Back** for another row. Try RC.1 → RC.2 on this template:

```html
<let review_name.bind="message" review-title.bind="message"></let>
```

The first local changes from `reviewName` to `review_name`; check which name the
template reads. Look under **Unchanged behavior** for `reviewTitle`. An unresolved
package, a missing observation or a zero change count does not establish compatibility.
Even complete coverage refers only to the reported evidence. RC.0
coverage is limited. The review does not install dependencies, run project code,
change the active interpretation, add preview Problems or apply edits. Escape closes
the picker. Rerun after changing an input; navigation rechecks the reviewed evidence.

**Sharing a project with older tools?** You can compare versions in this
extension without changing the file. If the 0.5.5 extension or 0.3.4 MCP
server also reads it, keep `"version": 1`. Those versions reject a version 2
file in full, including its source exclusions and finding settings. To roll
back, remove `frameworkProfile` and restore `"version": 1` before switching
back to older tools.

**Linked development checkout?** The pinned master build at `af62886741` can still
report RC.2. To use its behavior for ordinary editing, set the following fields in
that app's `aurelia.project.json` (keep existing settings):

```json
{ "version": 2, "frameworkProfile": "master-af62886741" }
```

Save to persist it. The editor also reads unsaved project configuration and source;
discarding the edits restores disk input. With a development profile active, compare
with **Installed packages** to review the reverse direction. Set `frameworkProfile`
to `"installed"` or remove that field to return to automatic selection. This setting
does not switch the runtime, build provider or compiler used by your application.
The router-only interpretations `"redesign-2595"` (at `1f1641b78b`) and
`"redesign-2595-a46dfd2565"` (at `a46dfd2565`) are explicit proposals, not
master or released versions. Choosing either opens the **read-only router review**
at that exact revision. Use **Review Router Rules** there for route configuration
as well as the separate navigation inventory. A framework
comparison may include routing rules, but it does not check all placements.
For the separate single-site preview workflow, use
[Review Router Migration to #2595](#review-a-router-migration).
For the evidence and limits of each profile, see
[Framework versions](https://github.com/aurelia/aurelia-ls/blob/main/docs/framework-versions.md).

### Vite build profile

With a project script or template active, run **Aurelia: Review Build Profile**.
The review shows the statically selected provider for the default Vite production
build and development server separately. It reads unsaved configuration and
rechecks the selected source before opening it. Conflicting providers and invalid
AOT settings with exact locations also appear in Problems on the configuration file.

An unresolved input is not proof that AOT is off. This review does not run the
configuration, check installation, or predict which templates actually compiled.
Save changes and run the project's own Vite command to verify the result. A custom
`--config` path or mode can select a different configuration.

### Quick fixes

Edit-backed diagnostics offer quick fixes for proved source operations, such as
declaring a missing view-model member or registering an available framework
capability. Only diagnostics with a proved plan offer a repair. Selecting a fix
re-plans it against current source; an invalidated plan returns its exact refusal
reason and applies nothing.

### Explanations

Explanations are available when semantic-runtime identifies one exact current
subject:

- On an eligible framework-capability Problem, open Quick Fix and choose **Explain this Aurelia diagnostic**.
- On an eligible binding with material uncertainty, open Quick Fix and choose **Explain this Aurelia binding**. This
  action can be available even when the binding does not produce a Problem.
- Put the cursor in a non-plain, top-level authored HTML attribute name and open Quick Fix to choose
  **Explain how Aurelia uses this attribute**. Attribute values and secondary inline multi-binding parts do not offer the
  action, and the extension does not claim that a missing compiler effect means an attribute was ignored.
  When available, a short excerpt shows the authored value separately from the effects. For example,
  `value.bind="titleText"` shows `titleText`, not its runtime value. **Show attribute** rechecks the explanation
  and selects the attribute name in the template. It does not edit the file or reopen the dialog.
- With an Aurelia-owned HTML template active, open a supported **Aurelia Resources** row's context menu and choose
  **Explain Availability in Active Template**. If more than one current compiler scope is possible, choose the exact scope
  first.

Explanations use VS Code's native picker and modal UI. They can disclose
incomplete or truncated evidence and re-check the document and semantic answer
before opening source. These source-context actions do not appear in the Command
Palette.

### Analysis limitations

Choose **Review Analysis Limitations** from the **Aurelia Resources** view title when there are findings to
review. The picker covers the default apps shown in the view, not necessarily the active editor's project.
Check the project, file and location before choosing a finding. Its level comes from the rule default or
the project's `aurelia.project.json`. **Open Configuration** goes to the exact setting when available.
The editor uses synchronized changes, which can differ from the saved files an agent reads.

Versions 1 and 2 of `aurelia.project.json` support this rule:

```json
{
  "version": 1,
  "findings": {
    "aurelia.analysis.dynamic-registration-spread": "warning"
  }
}
```

The accepted dispositions are `off`, `information`, `warning`, and `error`. They change consumer presentation only.
`off` can suppress the projected finding and its review row; it does not erase the underlying limitation or change
resource coverage in **Aurelia Resources**. A hidden count is for the displayed project, not the current file.
If all findings are hidden, there is nothing to select for that project. See the shared
[Project Configuration](https://github.com/aurelia/aurelia-ls/blob/main/docs/project-configuration.md) contract for
defaults and failure behavior.

### Completions

Suggestions use the resources and members registered and visible in the current
project scope. They cover element tags, bindable attributes, binding commands,
expression members, value converters, and binding behaviors.
Completions carry exact authored replacement ranges and safely compose `.bind` for bindables and `.for` for the
framework `repeat` controller without duplicating an existing command.

### Go to Definition

Navigate from template usage to source definition. This works for custom elements, attributes, template controllers,
bindables, expression identifiers, local scope variables, and source-resolvable router `load` paths and route ids. It
crosses the HTML/TypeScript boundary.

For a template used by multiple components, Go to Definition lists every distinct declaration found at the selected token. A missing-member Problem identifies the component, and its declaration Quick Fix edits that component.

### Find References

Find verified usages of source-backed template members and Aurelia resources
across your project. The result contains verified rows and an omitted count when
candidate sites cannot be verified or mapped into editor locations.

### Rename

Rename covers source-backed template members, bindables and aliases, custom
elements and attributes, template controllers, value converters, and binding
behaviors when declarations are editable and references are verified. Renames
initiated from TypeScript, TSX, JavaScript, or JSX members extend atomically into
admitted templates after the complete current transaction is verified.

For example, given `@bindable({ attribute: 'display-label' }) labelText`:

- Rename **`labelText`** in the class to change the internal member and its template
  expressions. The explicit public binding `display-label.bind` stays as written.
- Rename **`display-label`** at a template usage or on the exact literal in the
  bindable metadata to change the public name, without renaming the internal
  property. Computed or unresolved names need separate review.

Use **F2** for an immediate rename. A refused Aurelia rename shows a warning and
returns no edits rather than falling through to a script-only or tag-only change.
Ordinary TypeScript symbols without Aurelia references still use their TypeScript provider.
If the Aurelia Worker restarts or you change the workspace's activation mode while
the F2 input is open, an already claimed rename can no longer be submitted.
Wait for the project to reopen, then invoke F2 again.
Outside an active Aurelia workspace, or when the Aurelia Worker is unavailable,
an unclaimed native rename cannot promise template propagation. Restore Aurelia
support before renaming a symbol used across files.

**Using the TypeScript 7 native extension?** VS Code can ask that extension
first, even for a member used in a template. When the native extension exposes
its rename middleware, Aurelia asks it to yield those requests to the same
cross-file rename checks. This does not switch Aurelia's template checker to
TypeScript 7. If another provider handles the rename without that cooperation,
use **Aurelia: Preview Rename** to inspect both the script and template edits.
Do not treat a script-only rename as proof that no template uses the symbol.

Shared markup requires the components using an occurrence to agree on its declaration.
Unresolved candidates, capture of another binding and stale targets can block the whole operation.

**For a preview you intend to leave open, use Aurelia: Preview Rename.** Place
the cursor on the symbol, enter the new name and review the proposed replacements.
Select a replacement to inspect that file in a read-only diff. Close the diff tab
to return to the list. Choose **Continue to Confirmation** to review the scope.
Only **Apply Rename** submits the edit. You can also
press Escape to cancel. The command rechecks the full plan, including inputs that
are not themselves edited, before submitting one workspace edit. Undo once to
roll back the rename without losing earlier unsaved changes.

VS Code's own **Refactor Preview** is different. After a provider hands an edit to
VS Code, the extension cannot revalidate it when you later click Apply or prevent
you from deselecting individual changes. If files or dependencies changed, discard
that preview and start again.

### Semantic Tokens

The server emits semantic classifications for Aurelia elements, attributes, bindables, controllers, commands,
converters, behaviors, metadata elements, events, listener modifiers, and interpolation delimiters. The extension
declares native fallback token types, while the active VS Code theme determines their final appearance.

### Native structure and editing

Document and workspace symbols, document highlights, selection ranges, paired-tag linked editing, and folding ranges
stay in VS Code's native UI and use the same source-backed semantic answers as navigation.

### Resource Discovery

**Aurelia Resources** in Explorer shows the current runtime resource inventory,
grouped by kind. It covers custom elements, custom attributes, template
controllers, value converters, and binding behaviors. Compiler syntax such as
binding commands and attribute patterns has separate ownership.

Each definition keeps its aliases, bindables, declaration form, origin, and
exact source targets. Multi-root results include workspace and project identity
when needed for search or disambiguation. Resource rows offer declaration,
implementation, and side-by-side navigation when those targets are proved.

Declaration metadata, selected-template availability, refresh status, and
project failures are reported separately. A rejected refresh keeps the last
coherent tree and marks it out of date. Failed and out-of-date projects offer
**Retry Resource Discovery** and **Open Aurelia Output**. Unsupported projects
offer Output.

Icons carry one meaning at each tree level:

- Projects show their project role.
- Collections show resource kind.
- Resources show local-template, project, package, core-framework,
  official-plugin, external, or unknown provenance/locality.
- Aliases show their relationship to the canonical resource.
- Bindables show their declared default, one-time, to-view, from-view, two-way,
  or unknown mode.

Text, tooltips, and accessibility labels carry the same information. Status
colors identify failed, incomplete or invalid, unsupported, and out-of-date
projects. Pathless, duplicate, and open resources keep neutral styling.

Opaque third-party registries can leave inventory or selected-template
availability open. In that state, an unobserved resource name is not treated as
definitely absent.

Use **Aurelia: Go to Resource...** to search current navigable inventory across
active workspaces. **Aurelia: Go to Resource Available to Active Template...**
uses the exact compiler scope at the template cursor and prompts when project or
template ownership is ambiguous. Quick Picks search resource details, ownership,
source location, and incomplete metadata. Before opening a retried navigation,
the extension repeats the template-availability proof against the current
project snapshot.

### Binding Mode Hints

Optional inline hints show whether `.bind` resolves to two-way or to-view for a
given target. They are disabled by default and can be enabled per workspace folder with
`aurelia.inlayHints.bindingMode`.

### Review a router migration

Open an app's TypeScript, JavaScript, template or `aurelia.project.json` and run
**Aurelia: Review Router Migration to #2595**. This compares the active interpretation
against the [proposal at a46dfd2565](https://github.com/aurelia/aurelia/commit/a46dfd25650105672933a1769d71f0c33fce3a5c).
The inventory and preview do not switch profiles, run the app, add hypothetical
Problems or edit the source. If that proposal is already active, return the
project to `"installed"` to review an upgrade.

With an active Aurelia workspace you can also start without an editor. Choose an
app to open one of its verified source files. To switch apps or compare the older
read-only snapshot (`1f1641b78b`), use **Choose App or Target…**. The first row
opens project options. You can also use the title buttons or type an action's name.

- **Review Router Rules** checks route configuration and rule observations for
  the whole app at the same pin. Check this even with no navigation sites:
  a path-backed factory such as `component: () => import('./forecast')` can
  change when it runs even if no link points to it. Choose a rule for both
  readings and **Open Source** where available, or **Back to navigation sites**
  to return to the filtered inventory. Rules are read-only. Link evidence
  can overlap both views; don't add the counts or infer click behavior from
  an unchanged rule.
- Search the entire list by file, authored text, component or address. Each
  **site** is one authored occurrence, not a string or a single placement.
  The same template can change under North but stay unchanged under South.
  Both outcomes matter, and status totals can overlap.
- Use **Filter Results…** to combine owner, kind, file and status. They must
  match the same placement. Select **Whole project** to clear the filters.
  **Coverage and totals** explains counts and limits. If the index reports
  limited evidence, some names or search terms may not be listed.
- Select a site for **all placements**, including any excluded by a filter.
  Pick a placement to see the reason, installed router, active interpretation
  and **Outcomes**. **More** pages through long explanations. **Open Source**
  selects the occurrence. **Related Sources** can open an owner, registration,
  mount or destination. Use **Back to Project** to resume or Escape to cancel.
- Choose **Open Guide** for a local, read-only guide. Closing it in the foreground
  can resume the review. After navigating to a source, run the command again
  from the app. **Recheck Project** rereads open buffers and closed files. A
  provable last site is shown separately if it no longer matches the filter;
  otherwise choose it again. A nearby occurrence is never an automatic substitute.

**Manual Checks** lists real examples where available, including old copied
links and written addresses. In the project list this checklist covers the app,
not just the filter. Identical URL entry tests show a site count: checking the
URL once doesn't verify every click, guard or placement. Use ↓ to focus the
list, Space to mark a test you ran,
and Enter to keep marks for this review. A new review basis clears the marks.
Recent **At edit** reminders are historical examples, not current conclusions.
They stay only in this editor session for the same app, server, profile and pin.
The list is bounded: keep your own record of published URLs.

For example, consider an id `reports` on path `archive` and a different route on
path `reports`. Compare both `<a load="reports">` and a root router's
`load('reports')`. On RC.2 the id can win; on the proposal the path can win.
An identical rendered href does not mean an identical click. Check the written
address, copied links and direct entry separately.

#### Review one change

1. Select the occurrence you want, then **Review Change**. For the collision
   above, a candidate might replace `load="reports"` with `load="route: reports"`
   to keep opening the archive. A repeated link elsewhere is a different site.
2. Read **Effect and trade-offs**. Select a placement's **On #2595**, **On the
   active router** or **With LegacyUrlSyntax** row to compare both versions of
   the source. A change can preserve the destination but change the rendered
   link. A copied URL and a previously written address are separate ways to
   enter the app. No code change proves that every old bookmark still works.
3. Choose **Preview Change**. Both sides of the diff are read-only. Close the
   foreground diff to return to the original editor. Choose **Apply Change**
   to recheck and submit just that replacement, or cancel to leave it untouched.
   The edit affects the current app now; it does not install a different router.
4. Choose **Open Changed Site** to inspect the result. To reverse it, use **Undo**
   once in that editor. Choose **Recheck** or rerun the command to inspect the
   current project. A corrected site can still be **Changed**: opening the
   archive on both routers need not make their rendered links identical.
   Test the changed app and representative old addresses.

**Review only** means the planner could not prove one change across all
placements, including those hidden by a filter. Use **Compare Placements** when
available to see why. A shared file, an unresolved receiver or another writer
on the same link can rule out an edit. If a route, dependency, open editor or
registration changes while reviewing, discard the preview and recheck. For a
dirty source in an unsynchronized language mode, restore its usual mode, save
or discard those changes first. Check mixed line endings and uncertain file
encodings explicitly; the extension won't normalize a file as part of this edit.

**Unchanged** means positive evidence for that placement. **Unresolved** means a
specific interpretation is uncertain; **Coverage gaps** flag limits such as unproven
receivers. A **Not router-owned** row is not a migration instruction. Absence of a
finding cannot certify compatibility. Check **Manual Checks** and test real
bookmarks, guards and activation in the browser. See the
[router migration guide](https://github.com/aurelia/aurelia-ls/blob/main/docs/router-migration.md).

#### Other LSP clients

`aurelia/routerProjects` with `{}` lists app candidates in that server session.
Use only a fresh, verified `anchor` to open an app. Recheck its project identity,
source and `scopeKey` before switching editors, then start a new review there.
Discovery is not edit authority.

Send `aurelia/routerMigrationSites` with `uri`, `documentVersion`,
`target: "redesign-2595-a46dfd2565"` and optional `page: { size: 25 }`. The older
`"redesign-2595"` target remains independently selectable. Use the returned `reviewKey`
and `page.nextCursor` as `page.cursor` with the same filters; discard stale results
and restart without keys or cursor. Re-read the same page and compare `evidenceKey`
before navigating. Do not mix cursors between apps, filters, pins or methods.
Site pages count authored sites; each site's `matching` and `counts` describe
matching and total placements. Use `aurelia/routerMigration` with the same
origin, target, `reviewKey` and just `siteId` to page through **all** placements.

For the corrected pin only, `aurelia/routerMigrationEdit` accepts the same
open `uri`, `documentVersion` and `target`, the inventory's `revision` and
`reviewKey`, and the selected row's `siteId`. Do not send a project, filter,
path, range or replacement. This request is read-only. For a `proposed` result,
review the complete placement evidence and diff, then repeat the exact request
with its `planKey`. Require the identical proposal, including its `proposalId`,
verify the current editor buffers, target version, physical identity and bytes
against the workspace edit transaction, and reject partial conversions. The
client owns explicit confirmation, application and undo. A `refused`, stale,
unavailable or ambiguous answer never authorizes an edit.

### Review a router link

For an app using `@aurelia/router@2.0.0-rc.2`, set
`"aurelia.routerComparison": "redesign-2595-a46dfd2565"` for its workspace folder.
Hover the value in a root template link such as `<a load="reports">`.
If one route has id `reports` and path `archive` and another has path
`reports`, both versions can render `/reports` but open different pages.
Try hovering `load="route: reports"` too: preserving the click can change the
address a user copies. Change the route declaration and hover again to recheck.

This opt-in hover compares against the same corrected #2595 snapshot as the project review.
Use `"redesign-2595"` for the older `1f1641b78b` interpretation. It compares supported static links, not guard outcomes
or live page state. Check saved URLs separately: `LegacyUrlSyntax` can change
how an address opens without restoring old link syntax. Completions, Problems and Go to
Definition still use the active project interpretation. Set the option to `"off"` to hide
the preview. LSP clients without `workspace/configuration` can pass
`"routerComparison": "redesign-2595-a46dfd2565"` in `initializationOptions`.

## What Aurelia constructs are supported

- Custom elements (decorator, convention, `static $au`, and `.define()` forms)
- Custom attributes
- Template controllers (`if`, `else`, `repeat`, `switch`/`case`/`default-case`, `promise`/`pending`/`then`/`catch`, `with`, `portal`, and custom template controllers)
- Framework template elements (`<au-compose>`, `<au-slot>`, and router `<au-viewport>`)
- Value converters
- Binding behaviors
- All standard binding commands (`.bind`, `.to-view`, `.from-view`, `.two-way`, `.one-time`, `.trigger`, `.capture`, `.attr`, `.class`, `.style`, `.ref`)
- Template expressions (property access, member chains, optional chaining, pipes, behaviors)
- Static router instructions and route-parameter object keys when route topology is source-resolvable
- Third-party package resources

## How uncertainty is represented

Dynamic registration and opaque package code can leave static analysis open.
The extension preserves the exact facts it has proved and records the missing
evidence separately. Problems stays focused on source-linked, actionable
findings. Hover stays with the selected identity and directly owned context,
plus at most one relevant diagnostic or typed uncertainty. **Aurelia Resources**
carries broader inventory, origin, and availability state.

## Requirements

- VS Code 1.91 or newer
- An Aurelia 2 project identifiable from framework dependencies, source evidence, explicit activation, or native
  `aurelia.project.json` configuration
- A workspace filesystem accessible to the VS Code extension host

## Workspace Activation

Automatic activation starts with dependency manifests, an open Aurelia entry
source, or exact `aurelia.project.json` presence. Semantic-runtime then confirms
the project shape. Confirmed sessions can represent an Aurelia app, resource
library authoring, package inspection, or an exact configuration file. Other
HTML and TypeScript workspaces stay inactive.

`aurelia.project.json` opens in VS Code's built-in JSONC mode with bundled,
offline editing assistance. VS Code reports local JSONC syntax and duplicate-key
feedback. Semantic-runtime owns format acceptance, semantic diagnostics,
filesystem checks, normalized exclusions, finding policy, and application state
across consumers. Versions 1 and 2 both support `authoredSources.excludedRoots`
and finding settings. Only version 2 accepts
[`frameworkProfile`](#review-the-framework-version). No public schema URL is currently published,
and semantic configuration diagnostics require an admitted session. See
[Project Configuration](https://github.com/aurelia/aurelia-ls/blob/main/docs/project-configuration.md) for the complete
contract.

Set `aurelia.activationMode` per workspace folder when automatic admission is not appropriate:

- `auto` uses candidate evidence followed by semantic project-shape confirmation;
- `on` keeps tooling active for dynamic, incomplete, or unusual project layouts;
- `off` excludes that folder and its subtree from the extension, not from
  separately launched agents or MCP servers.

`off` is a hard subtree boundary and a nested `on` cannot re-enable it. Normal
imports may still read excluded files as dependencies, while authored document
ownership and diagnostics stay outside the subtree.

Disjoint workspace roots receive independent language-server sessions. Enabled
nested folders become project-root hints; semantic-runtime decides the admitted
project boundaries inside each root. Untitled and out-of-workspace documents
stay unclaimed.

The extension supports local, filesystem-backed workspaces. Virtual workspaces
are unsupported. The release checks do not cover remote development.

## Settings

| Setting | Default | Scope | Purpose |
|---------|---------|-------|---------|
| `aurelia.activationMode` | `auto` | Workspace folder | Use project-shape-confirmed automatic activation, explicit `on`, or hard subtree exclusion with `off` |
| `aurelia.inlayHints.bindingMode` | `false` | Workspace folder | Show the resolved mode of implicit `.bind` bindings |
| `aurelia.routerComparison` | `off` | Workspace folder | [Compare a link with the unpublished router redesign](#review-a-router-link) on hover |
| `aurelia.templateDiagnostics.suppressNative` | `false` | Workspace folder | Disable embedded CSS and JavaScript Problems in proved templates. |

## Getting Started

1. Install this extension
2. Open an Aurelia 2 project
3. Candidate evidence starts a provisional language-server session;
   semantic-runtime then confirms the workspace project shape. The extension
   retains the session after admission.
4. Check **Aurelia LS (Client)** for activation and session status. Each active
   root also has an **Aurelia Language Server (`<workspace-folder-name>`)**
   channel.

## Commands

The extension assigns `Alt+R` to **Open Related File** when the focused script or HTML file has a file-backed
component or template counterpart. The workbench matches the focused file's URI, so switching between known
components does not wait for another ownership request. Find keeps its ordinary shortcuts while the Find widget is
visible. Use the Keyboard Shortcuts editor to replace or remove this default.

| Command | Shortcut | Description |
|---------|----------|-------------|
| Aurelia: Go to Resource... | — | Search current navigable resource inventory across active Aurelia workspace folders |
| Aurelia: Review Build Profile | — | Inspect the active project's Vite build and serve settings and open their source |
| Aurelia: Review Framework Version | — | Inspect installed packages and active behavior, compare a target and open affected sites |
| Aurelia: Check Active File | — | Check project ownership, template participation and Aurelia findings in the current editor |
| Aurelia: Preview Rename | — | Inspect read-only diffs and recheck all changes before applying a symbol rename |
| Aurelia: Review Router Migration to #2595 | — | Review template links, calls and guard returns in the active app against the proposal at a46dfd2565 |
| Aurelia: Open Related File | `Alt+R` | Open a component class or file-backed template, prompting when topology proves multiple counterparts |
| Aurelia: Go to Resource Available to Active Template... | — | Search resources reported for the active template cursor's current compiler scope, prompting when scope is ambiguous |
| Aurelia: Refresh | — | Refresh the Aurelia Resources view |
| Aurelia: Create Support Report | — | Open a local JSON report with extension, workspace, request, and Worker information |

## Troubleshooting

If VS Code shows `Request textDocument/diagnostic failed`, or an Aurelia Problem still names text you changed,
keep the affected file active and run **Aurelia: Create Support Report** from the Command Palette **before reloading
the window**. Reloading starts a new session and clears in-memory evidence.

When a Problem stays on repaired text, check the affected server snapshot's
`requests.firstRepeatedStaleDiagnostic`. It identifies two diagnostic pulls that were invalidated by the
same set of input reads at the same stage, open document version and request epoch. Match its masked
`documentId` to the active document in that report. `fileContentMismatch` identifies a rejected file-content
validation. If possible, include how the component obtains its template when reporting this field.
`nextSuccessfulSequence` records the next successful pull for that document if one occurs.

Use the same command if an Aurelia workspace fails to start. The report records the first startup exception
in this window, the stage that failed, the activation evidence and a recognized error code when available.
The active document identifies its nearest configured workspace folder. Use `workspaceId` to correlate
the failure, configured folder and client session **within the same report**.
If that workspace subsequently starts, `nextSuccessfulStart` records when. For example,
`resolve-server-module` with `AURELIA_SERVER_MODULE_UNAVAILABLE` means the extension could not locate its
server entry point. Check the extension installation and reinstall if the bundle is missing.

For a checker mismatch, a live server's `analysisCache.cachedApps` identifies each retained project by a
masked ID. Its `typeScript` field shows the analyzer and workspace versions and their relationship.
This evidence is available after the server has analyzed a project. Private version labels are omitted.
If a framework version is relevant, include the installed version of `aurelia` or `@aurelia/runtime-html`
for the affected project. The report does not inspect workspace dependencies.

The command opens a local JSON document with extension and VS Code versions, session and Worker status,
and classifications and masked fingerprints of recent log lines. It keeps the first diagnostic request
failure since the extension started, including the error code and any validated server incident ID.
`firstDiagnosticFailure.message` is a description, not a copy of the original error. Its
`nextSuccessfulPull` records the next real response the editor accepted for that file, not a stale
result, cancelled conversion or fallback. Workspace and document identities are masked afresh in
each report. Review the document before attaching it to an issue. The command does not upload it.

For the original error, open **View → Output** and select **Aurelia Language Server (`<workspace-folder-name>`)**
for the affected folder. Look for the request, message, and code around the time of the failure.
**Aurelia LS (Client)** shows extension activation, server starts, and Worker failures. If you report an issue,
include the reviewed report and the action just before the failure, such as opening the folder or editing an
unsaved template. If the report is unavailable, include the relevant Output lines after reviewing them.

After capturing the evidence, check whether Problems updates on your next edit to the same file. If it stays
stale, try **Developer: Reload Window**. If a workspace never activates, check its
[activation settings](#workspace-activation) and whether the project's TypeScript or JavaScript configuration
includes the affected source.

The extension normally runs one language-server Worker per admitted workspace root. To diagnose a Worker-specific
startup or lifecycle problem, launch VS Code with `AURELIA_LS_FORCE_IPC_TRANSPORT=1`; Extension Development Host
debugging selects IPC automatically.

## Feedback

- Report issues: [aurelia/aurelia-ls](https://github.com/aurelia/aurelia-ls/issues)
- Source code: [github.com/aurelia/aurelia-ls](https://github.com/aurelia/aurelia-ls)
