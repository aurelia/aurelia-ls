# Changelog

## Unreleased

### The list changed. Why didn’t the setter run?

Hover `checked.bind` on a checkbox. When the binding changes an existing
array, the hover can now tell you that it skips the setter. Put the text
cursor there and run **Aurelia: Inspect Binding** to follow the getter,
supplied item or matcher.

The same command can help with radio buttons, selects and text inputs.
For a write of the wrong type, the hover can show the type the property
receives instead of repeating the repair advice from **Problems**.

### Which binding should change?

A warning under `pageSize` can mean the fix belongs on the option.
If `size` and `pageSize` are numbers, use `model.bind="size"` on the option
and keep `value.bind="pageSize"` on the select. The warning now also
covers inline lists such as `repeat.for="size of [5, 10, 20]"`.

An ordinary `href.bind` or `<img load.trigger="ready = true">` no
longer prompts you to register the router. On a routed page, check the
script for fields like `loaded = ''` that the router would try to call.

### Start at the number on screen

Put the cursor on `itemId` in `${routeParams.itemId}`. Run
**Aurelia: Inspect Routing Context** to trace a direct template
read back to `getRouteParameters()`. In [the delivery example](https://github.com/aurelia/aurelia-ls/blob/main/docs/delivery-review.md),
compare it with `params.itemId` in `loading`. The heading and the
button use different IDs.

### Does `id` mean the account or the request?

Put the cursor on `id` in `this.billing.id`. Run **Aurelia: Inspect Routing Context**
to compare incoming links. In the [Account desk example](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md#which-id-does-the-page-read),
two links give `current.id` the same request ID but supply different
account IDs to `billing.id`. Check when the page reads them: a field
can still hold an earlier value.

### Where does `../reports` start?

One Dispatch page serves two branches. Hover over `../reports` in
the template or in `this.local.load('../reports')`. Press **F1** and
run **Aurelia: Inspect Routing Context** to see how the same code
reaches NorthReports under North and SouthReports under South.

Choose a placement to see where lookup starts. You can
[trace the link or call](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md#one-link-under-two-parents)
with `aurelia.routerComparison` off.

### Why F2 stops at `disabled.bind`

Here `disabled` names a property on the view model and one on the
button:

```html
<button disabled.bind>Approve</button>
```

Changing `disabled.bind` to `isDisabled.bind` would rename the target
on the button too. **Approve** could stay enabled when it shouldn’t.
Aurelia now stops that edit in **F2** and **Aurelia: Preview Rename**,
even when you start on the property in TypeScript.

Write `disabled.bind="disabled"` first. Press **F2** on the name
**inside the quotes** and enter `isDisabled`. Look for
`disabled.bind="isDisabled"`, then check that the button stays
disabled when `isDisabled` is true.

### Before pressing Undo again

You undid a rename and chose **Save All**, but the build still sees the
new name. Check the files VS Code just opened. If they already show the
old name, save those changes. An early **Save All** can miss them.

**Aurelia: Preview Rename** now flags unsaved changes in the files you're
about to edit. If Aurelia refuses a name you submitted with **F2**, the
warning now says **No edits**. There's no rename to undo in that case,
even if VS Code announces success.

### One slash made the error disappear

In `aurelia.project.json`, the exclusion `src/views/` is invalid.
Remove the trailing slash and the error on `discountCode` in
`src/views/quote.html` can disappear before you even save.

Run **Aurelia: Check Active File** in the template. The result now
shows **Not checked** and the exclusion. Look for **unsaved settings**
beside **Open aurelia.project.json**. If you meant to keep checking
this template, remove the exclusion and recheck the binding.

### When a link starts pointing to a different file

If you opened a template through a symbolic link, your draft may
still belong to the old file. Aurelia can now stop a rename in
another project that uses that draft. Keep a copy of your edits,
reopen the linked file and check which template you’re editing
before you retry.

### Compare an app with the 2.0 preview

In **Inspect Routing Context**, choose **Review for Aurelia 2.0**
to compare that link or call in all its placements. For the whole
app, run **Aurelia: Review Router Migration to 2.0**. With RC.2
installed and active, **Review Change** checks whether the editor
can propose [one change you can preview and apply](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md#can-vs-code-change-the-link-for-me).

**Aurelia: Review Framework Version** covers the full framework.
Its **Review Router Sites** option is read-only.

The default 2.0 comparison now uses the candidate at `5e3888dfe6`.
You can still select the earlier preview at `5ca34bb1f0`. Both report RC.2.
[Check which build your app uses](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#compare-with-the-20-preview)
before choosing an active profile. No command installs either build.

### One link, two places to check

Sales and Support share a template with this link. Each section has
its own `target` route, and there’s another at the app root.

```html
<a load="/target">Open</a>
```

With the app mounted at `/`, that link opens `/sales/target` or
`/support/target` on RC.1. On RC.2 both clicks open `/target`.
In this layout, `load="target"` without the slash keeps both links local.

In the [source build](https://github.com/aurelia/aurelia-ls/blob/main/docs/development.md#try-an-edit-in-vs-code),
run **Aurelia: Review Framework Version** on the RC.1 app and choose
**Compare with Aurelia 2.0.0-rc.2**. You’ll now see two results for
that line, one for each parent.

**Open Source** takes you to the link. **Open Placement**, when available,
takes you to the route that puts it under that parent.

### Reviewing more than one app

- **Choose App…** switches to another app in the workspace.
  **Show active file only** narrows the review to the current file,
  including unsaved edits.
- **Inspect packages by importer** compares the version in the manifest
  with the JavaScript file the editor found. The production ES module for
  `@aurelia/template-compiler` is identical in RC.0 and RC.1. A match to
  both is expected. Finding that file in a package marked RC.2 is a conflict.
- Use **Recheck** after replacing packages, even if the version number
  didn’t change.

### When a property and a local could share a name

A property rename can change what a template reads even when TypeScript
accepts the edit. The editor now checks both the old name and the proposed
one against [locals declared with `<let>`](https://github.com/aurelia/aurelia-ls/blob/main/docs/framework-versions.md#compare-before-you-upgrade).
If the compiler could bind the name two ways, the editor can refuse the
rename instead of changing just the TypeScript.

Also fixed a review failure when a base class and a subclass both declared
a private field with the same name.

## 0.6.0

### F2 now checks for lifecycle hooks

After a boolean property was renamed from `busy` to `loading`, the
component still worked inside another view. Opening it at its own URL
failed with `loading is not a function`.

The router tried to call the property as a lifecycle hook. **F2** now
refuses that rename on a routed component. You can still use `loading`
on a component that’s only embedded, or `isLoading` in both places.

The new **Aurelia: Preview Rename** command shows script and template
edits together. **Apply Rename** rechecks the plan, including route
declarations outside the diff.

- Renaming a property now updates literal watch keys such as
  `@watch('station')` and conventional `@observable` handlers such as
  `stationChanged()`.
- You can rename an explicit bindable alias like `display-label` in its
  TypeScript declaration without renaming the property it exposes.
- If Aurelia refuses a rename, VS Code no longer changes just the script
  or just the HTML.

### When a warning disappears

After a component switches templates, a warning can disappear without a
fix. Run **Aurelia: Check Active File** in the old template to see whether
the check included it and which project owns it. This uses unsaved edits
in other files too. It doesn’t refresh the Problems panel.

### Framework and build reviews

- **Aurelia: Review Framework Version** shows which packages your app
  resolves. Compare versions without changing your editor diagnostics.
- **Aurelia: Review Router Migration to #2595** compares your app with a
  snapshot from before the router redesign merged. Check clicks, copied
  links and old bookmarks separately. On RC.2, look for **Review Change**
  to preview and apply one edit. For comparisons on hover, set
  `aurelia.routerComparison`.
- **Aurelia: Review Build Profile** shows what your Vite configuration
  selects for the default development server and production build
  without running either.

You don’t need to change `aurelia.project.json` to upgrade. Keep version 1
while anyone uses extension 0.5.5 or MCP 0.3.4. Both reject the entire
version 2 file, including your exclusions.

### Other fixes

- A blank first option in a `<select>` no longer hides a warning about
  a later option writing a number to a string property.
- Hover and **Go to Definition** (**F12**) now find custom elements from a
  linked JavaScript package even when the only import is in the HTML template.
- Fixed old diagnostics reappearing after edits to a template or its dependencies.
- **Aurelia: Create Support Report** now summarizes failures instead of
  copying log text. Look in **View → Output** for the original message.

## 0.5.5

### Fixes

- Fixed **Open Related File** (`Alt+R`) sometimes doing nothing after switching editors.
- Fixed Rename and Quick Fixes targeting the wrong component in shared templates. Rename now checks for conflicts with template variables.
- Grouped errors caused by a single misspelled binding and fixed false positives in CSS and JavaScript that contain Aurelia interpolation.
- Fixed template diagnostics getting stuck after a failed request. **Aurelia: Create Support Report** now includes the original failure.
- Improved component discovery in webpack projects and template type checking in projects with TypeScript references.

## 0.5.4

### Fixes

- Fixed resource navigation errors while project files are changing.
- New resource navigation cancels older pending navigation.
- Reduced repeated warnings for unchanged resource analysis results.

## 0.5.3

### Fixes

- Reduced memory use during startup and template analysis, fixing crashes in data-heavy projects.
- Fixed an analysis crash involving TypeScript tuples.
- Scoped automatic Resource Explorer loading to the default app.
- Support reports now retain memory usage and analysis progress from crashed language-server workers.

## 0.5.2

### Fixes

- Improved large-project reliability by reducing repeated child-view analysis and removing eager bindable type projection from the Resource Explorer.
- Kept shared workspace analysis available when individual editor requests are cancelled, and bounded Worker recovery after repeated startup failures.
- Added **Aurelia: Create Support Report**, which opens a local, reviewable report with session, Worker, request, memory, and cache evidence.

## 0.5.1

### Fixes

- Fixed the Outline view and workspace symbol search in projects with collection-based computed getters.

## 0.5.0

Version 0.5 continues the extension and language-server migration to the shared
Aurelia semantic runtime. Its source-backed project model now supplies editor
features, resource discovery, diagnostics, and currentness across workspace
roots.

### Highlights

- Cross-file rename is one authenticated workspace transaction and one native VS Code undo unit.
- **Aurelia Resources** now presents project inventory and selected-template availability with navigation and recovery.
- Hover adds exact context for `$parent`, members, bindables, and calls.
  Completions now carry exact edits.
- Contextual explanations and `aurelia.project.json` V1 expose more of the semantic model when requested.
- Each admitted workspace root uses an isolated Worker-backed language server with restart and multi-root isolation.

### Language intelligence

- Hover selects exact authored loci. Cards cover member, local, and `$this`
  types; authored `$parent` hops; member documentation and deprecation; resource
  identity; bindable modes; selected call signatures; and static route IDs and
  paths.
- Completions carry exact replacement edits and safely compose `.bind` for bindables and `.for` for framework `repeat`.
- Definitions, references, and highlights use source-backed identity across templates, TypeScript related symbols, linked
  declarations, and source-resolvable route ids/`load` paths. Find References reports omitted candidate counts when its
  returned rows are not complete.
- Route-parameter object-key completions use endpoint declarations from source-resolvable route topology.
- Supported resource/member rename extends between TypeScript and templates when the complete edit set is current and
  editable. An unverified candidate or stale target refuses the whole operation.
- Semantic coloring and document-structure features share the same source
  evidence. This includes symbols, ranges, linked editing, folding, highlights,
  and optional binding-mode hints. Resource lookup preserves authored casing and
  SVG/HTML `foreignObject` ownership.

### Diagnostics and safe fixes

- Pull diagnostics preserve semantic/checker context while VS Code's native provider continues to own ordinary
  TypeScript/JavaScript Program diagnostics.
- Edit-backed Quick Fixes re-plan against current source and refuse stale, overlapping, ambiguous, or excluded targets.
  Aurelia recovery Problems cover a bounded set of malformed tags, attributes, comments, declarations, foreign-content
  CDATA, and excessive element nesting.
- Templates use native `html` mode by default. Resource-scoped `aurelia.templateDiagnostics.suppressNative` can move
  proved templates to **Aurelia HTML** mode to remove interpolation false positives. It also suppresses legitimate
  embedded CSS/JavaScript findings and can change icons, `[html]` settings, snippets, formatters, and related behavior.

### Resources, explanations, and configuration

- **Aurelia Resources** lives in Explorer and covers the five runtime resource
  kinds. It separates project inventory from active-template availability and
  reports answer coverage and project state. Resource identity retains aliases,
  bindables, declaration form, ownership, provenance, and source targets.
- Icons carry one information axis at each level: resource kind, resource provenance/locality, alias relationship, or
  declared bindable mode. Text, tooltips, and accessibility labels carry the same information.
- Resource rows provide declaration, implementation, and side navigation. Failed/out-of-date projects provide Retry and
  Output; unsupported projects provide Output.
- **Go to Resource...** searches navigable inventory across active roots. **Go to Resource Available to Active
  Template...** searches the active template's selected compiler scope and prompts when project/scope identity is
  ambiguous.
- Contextual actions include **Explain this Aurelia diagnostic** and **Explain this Aurelia binding**.
  Attribute and resource actions are **Explain how Aurelia uses this attribute** and **Explain Availability in Active Template**.
  They re-check the current document and subject. These source-context actions do not appear in the Command Palette.
- **Review Analysis Limitations** exposes the configured dynamic-registration-spread finding when eligible.
  `aurelia.project.json` V1 can set it to `off`, `information`, `warning`, or `error`. The policy changes presentation;
  `off` suppresses eligible projection and may leave no review row.
- V1 also owns `authoredSources.excludedRoots`. Semantic-runtime owns format acceptance, application state, filesystem
  checks, semantic diagnostics, and effective policy. VS Code provides JSONC feedback plus a bundled offline assistance
  schema; the canonical semantic schema is packaged separately.

### Workspace activation and reliability

- Resource-scoped `aurelia.activationMode` supports `auto`, `on`, and hard-subtree `off`. Automatic mode starts
  provisionally from dependency/source/configuration evidence and then requires semantic project-shape confirmation. An
  excluded parent subtree cannot be re-enabled below.
- Disjoint workspace roots receive independent language-server sessions, resource state, diagnostics, and refreshes.
  Session replacement and Worker restart refresh ownership and current answers. IPC is available for Extension
  Development Host debugging and `AURELIA_LS_FORCE_IPC_TRANSPORT=1` diagnosis.

### Compatibility, changed surface, and removals

- Requires VS Code 1.91 or newer and a filesystem-backed local workspace. Virtual workspaces are unsupported. Remote
  development has no release-test coverage.
- Modeled Repeat, virtualization, routing, and validation behavior is aligned with the Aurelia framework baseline used
  for this release.
- The resource view moved from its dedicated Activity Bar container into Explorer and is now named **Aurelia Resources**.
- `aurelia.findResource` and `aurelia.showAvailableResources` were replaced by `aurelia.goToResource` and
  `aurelia.goToAvailableResource`. The old `Ctrl/Cmd+Alt+A` and `Ctrl/Cmd+Alt+I` bindings were removed. **Open Related
  File** moved from `Alt+O` to the scoped `Alt+R`, which is the only bundled default keybinding.
- Removed approximate CodeLens, ordinary-HTML global snippets, Diagnostics Report and suppressed-diagnostics commands,
  Inspect at Cursor, overlay/mapping/state viewers, status and inline-confidence presentation, public debug/observability
  commands, dead feature toggles, and the experimental AI setting.
- Removed the `aurelia.features.*`, `aurelia.observability.*`, and `aurelia.experimental.ai` settings. The supported 0.5
  settings are `aurelia.activationMode`, `aurelia.inlayHints.bindingMode`, and
  `aurelia.templateDiagnostics.suppressNative`, all scoped per workspace folder.

## 0.4.4

### Fixes

- Fixed false positive for `css` attribute binding ([#21](https://github.com/aurelia/aurelia-ls/issues/21))
- Fixed diagnostic position drift on CRLF line endings
- Fixed false positives for standard HTML attributes and events (`src`, `alt`, `error`, `load`, etc.) ([#23](https://github.com/aurelia/aurelia-ls/issues/23), [#24](https://github.com/aurelia/aurelia-ls/issues/24), [#26](https://github.com/aurelia/aurelia-ls/issues/26))
- Added SVG element attribute support ([#25](https://github.com/aurelia/aurelia-ls/issues/25))

## 0.4.3

### Fixes

- Removed stale overlay link from hover cards

## 0.4.2

### Fixes

- Fixed infinite refresh loop that caused high CPU usage after startup

## 0.4.1

### Fixes

- Fixed language server failing to start in published extension

## 0.4.0

The extension has been rebuilt around a new semantic workspace
architecture. The language server now delegates all analysis to an
independent semantic layer, which means every feature goes through
the same resolution and confidence path.

### Hover

Rich semantic cards for all Aurelia template constructs:

- Custom elements show their bindable interface with types and binding modes
- Template controllers show contextual variables ($index, $first, $even, etc.)
- Expressions show resolved types from TypeScript
- Confidence indicators when the system's knowledge is partial
- Declaration form and source location for provenance

Covers custom elements, custom attributes, template controllers,
bindables, binding commands, value converters, binding behaviors,
expression identifiers, member access chains, let bindings, and
au-slot references.

### Diagnostics

- Unknown element and attribute detection
- Binding target mismatches
- Scope violations
- Confidence-based severity demotion — errors demote to warnings when
  analysis is incomplete, preventing false positives on valid code
- Capture-aware bindable suppression (won't flag a missing bindable
  when the component captures spreads)

### Completions

- Context-aware suggestions for element tags, attribute names, binding
  command suffixes, expression members, and value converter/binding
  behavior names
- Scope-aware filtering — only suggests resources that are registered
  and visible
- Import suggestions for unregistered resources
- Gap markers when the completion list may be incomplete

### Go to Definition

- Jump from template usage to source definition for all resource types
- Works across the HTML/TypeScript boundary
- Local scope variables (let bindings, repeat iterator variables)

### Find References

- Find all usages of a component, attribute, or bindable across templates
- Cross-file reference tracking via TypeScript overlay synchronization

### Rename

- Cross-file rename for custom elements, custom attributes, value
  converters, binding behaviors, and bindable properties
- Confidence-gated safety — denies the rename with a structured
  explanation when it can't guarantee full reference coverage

### Semantic Tokens

- Semantic coloring that distinguishes custom elements from HTML
  elements, bindable attributes from plain attributes, template
  controller attributes, value converters, binding behaviors, binding
  commands, and expression identifiers
- Gap-aware modifiers signal when coverage is partial

### New extension features

- **Resource Explorer** — tree view sidebar showing all Aurelia resources
  with origin (local vs. package) and scope awareness
- **Find Resource** — quick-pick search across all project resources
- **Inspect at Cursor** — reveals the full semantic analysis at the
  current cursor position
- **Binding mode inlay hints** — shows whether `.bind` resolves to
  two-way or to-view
- **CodeLens** — bindable and usage counts on resource classes
- **Open Related File** — toggle between component class and template
  with `Alt+O`
- **Show Available Resources** — scope-aware list of what's usable in
  the current template

### Improvements

- Feature-based extension architecture (per-feature modules)
- Keybindings and context menu integration for Aurelia commands
- Improved status bar with analysis state indicator
- Windows workspace activation fixes
- Workspace change notifications for live updates

## 0.3.1

### Fixes

- Fixed extension crash on startup: TypeScript was not being bundled with the extension, causing "Cannot find module 'typescript'" error

## 0.3.0

### Semantic Tokens

Full syntax highlighting powered by compiler analysis:

- Custom elements highlighted as namespace
- Expressions: variables, property access, method calls, Aurelia built-ins (`$index`, `$parent`, etc.)
- Binding commands: `.bind`, `.trigger`, `.two-way`, shorthand `:` and `@`
- Template controllers: `if.bind`, `repeat.for`, `switch`/`case`
- Value converters and binding behaviors
- Interpolation delimiters

Removes TextMate grammar in favor of semantic tokens for more accurate highlighting.

### Snippets

Added snippets for common Aurelia patterns:
- Template controllers: `au-if`, `au-repeat`, `au-switch`, `au-promise`
- Bindings: `au-bind`, `au-trigger`, `au-two-way`
- Elements: `au-compose`, `au-slot`, `au-viewport`

### Fixes

- Fixed overlay file paths leaking into diagnostics
- Fixed semantic token highlighting for nested content inside template controllers
- Improved language server performance (debouncing, reduced TS service recreation)

## 0.2.0

- Fixed server startup issue
- Fixed URI encoding in document synchronization
- Improved error handling in LSP request handlers
- Reduced unnecessary recompilation with better change detection

## 0.1.0

Initial release with support for:

- Type-aware diagnostics for binding expressions
- Unknown element and attribute detection
- Hover information with types
- Go-to-definition for component properties
- Find references across templates
