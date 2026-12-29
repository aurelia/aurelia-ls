# Changelog

## 0.8.0

### Which component does this tag use?

While a template hover is pending, the status bar can now show a
nearby declaration. On short lines you may see it next to the code
too. **Name match** points to a class and file. **Possible** can
show a bindable or a member’s declared type.

Leave the pointer in place for the hover card. The preview hasn’t
checked registration. The card can name a different class if the
app registers one from another folder.

Hover over the **tag** in this example. If the card says **Authoring
match** and **App use unconfirmed**, Aurelia found a matching
declaration but couldn’t confirm the app uses it.

```html
<date-picker value.two-way="day"></date-picker>
```

The explicit `.two-way` sends changes back to the form. One picker
might do that by default, while another only reads `day`. Before
switching to `value.bind`, check which picker the app registers.

**Renaming a bindable?** If Aurelia can’t tell which picker
`Aurelia.register(...plugins)` selects and no local dependency
settles it, the extension can now refuse to rename `value` in the
shared template and just one picker. Check both registrations even
if you get a rename preview.

### Editing a template

- The extension can now accept a hover request on the active template
  earlier in startup, before the folder’s hover provider is ready.
  If you hovered before the extension started and nothing appeared,
  [ask again](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#a-hover-takes-a-long-time-or-never-appears).
- An automatic check could interrupt **Quick Fix** just as you opened
  the menu on a new problem. Your request can now go ahead of those
  checks. When you select a fix, Aurelia rechecks the proposed edit.
- When you change a binding or undo the edit, Aurelia can reuse
  unchanged component declarations. The first hover and subsequent
  checks can still take a long time in a large app.
- An imported name in a component’s `aliases` array could stop
  analysis. Aurelia now continues checking even when it can’t
  resolve the alias list.

## 0.7.3

### A TypeScript rename could leave a blank column

A shipping queue shows either outgoing or reviewed shipments. Only
reviewed shipments have a `tracking` field. Renaming `Reviewed.tracking`
with **F2** could update the TypeScript declaration and the data but
leave `${item.tracking}` in the shared row template. The code still
typechecked, but the tracking numbers disappeared.

Aurelia now refuses that script-only edit when it finds the possible
read in the template. It can also refuse a rename when another app
imports the same component or a binding reads a property on a value
that can be `null`. Check the template and what each caller passes in
before changing the field.

**If you use Aurelia MCP too, update it to 0.5.1.** The extension
can’t check a plan your agent gets from an older server.

### Hover while the workspace opens

You can now hover over a tag or ask for member suggestions in an
interpolation while Aurelia checks the folder. Hover and **F12** can
go ahead of background checks for hidden tabs. In a large app the
first answer can still take a long time.

- **Aurelia hover pending…** Leave the pointer in place. If startup
  finishes and you see neither a card nor a pending hover, move off
  the name and back.
- **Still waiting?** Before reloading, run **Aurelia: Create Support
  Report**. The [report](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#a-hover-takes-a-long-time-or-never-appears)
  can now show where a request waited, even if the server times out
  while the report is being collected.

### Go to Definition

A directory named `quote.ts` could hide a real module later in the
TypeScript search path. Aurelia now skips the directory instead of
losing the type on hover or sending **F12** to the wrong declaration.

## 0.7.2

In `auto` mode, a large workspace could get stuck repeating the same
startup check. The extension now gives the language server more time
to finish when it reports progress.

- In multi-project workspaces, hovering over a binding no longer
  rechecks every file in unrelated packages. If another file changes
  while you wait, you can still get the answer without moving the pointer.
- **Open Related File** can take you from a template to its view model
  even if Aurelia can’t tell how another app in the workspace starts.
- **Aurelia Resources** can list known components while the extension
  is still checking for gaps in its analysis.

## 0.7.1

Opening a TypeScript or JavaScript file no longer starts a second
language server just because Aurelia is still checking the same folder.

In `auto` mode, the folder check now times out if the server doesn’t
respond. While you wait, run **Aurelia: Create Support Report** to see
which startup step is pending.

A connection closed during planned shutdown no longer makes a pending
diagnostic request look like a failed check. The extension also avoids
a spurious **Open Related File** warning on exit. Forced stops are still reported.

## 0.7.0

### Why F2 stops at `disabled.bind`

```html
<button disabled.bind>Approve</button>
```

Here `disabled` names both the button property and the value on your
view model. Renaming the field to `isDisabled` could turn this into
`isDisabled.bind` and leave **Approve** enabled when it shouldn’t be.

**F2** and **Aurelia: Preview Rename** now refuse that edit, even
when you start on the TypeScript field. Write `disabled.bind="disabled"`
first. Press **F2** on the name **inside the quotes** and look for
`disabled.bind="isDisabled"` in the result.

**If you also use Aurelia MCP, update it to 0.5.0.** The extension
can’t stop an older server from proposing the same edit.

- **Check earlier renames.** If the price changed but the total didn’t,
  look for an old property name in `@computed('price')`. A preview of
  `price` → `fare` now includes `@computed('fare')`, even when the
  [template only shows the total](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#when-the-template-only-shows-the-total).
- **Check the reason before pressing Undo.** A refusal now says
  **No edits**. If VS Code also announces success, there’s still
  nothing to undo. Choose **Show Location** when offered to see the
  use that stopped the rename.
- **Check unsaved files.** Preview flags drafts in the files you’re
  about to change. If you did undo a multi-file rename, an early
  **Save All** can miss tabs VS Code is still opening.
  [Check their contents](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#why-is-the-new-name-still-on-disk-after-undo)
  before undoing another edit.
- **Check linked templates.** If a symbolic link now points to a different
  file, a rename can stop rather than edit the old draft. Keep a copy of
  your edits and reopen the linked file before trying again.

### Follow an ID from a link to the button that uses it

In the [delivery example](https://github.com/aurelia/aurelia-ls/blob/main/docs/delivery-review.md),
open `items/42?itemId=99&ref=nav#details`. The heading says **Delivery 99**.
**Mark reviewed** writes to `record:42`.

Put the cursor on `itemId` in the heading’s `${routeParams.itemId}`.
Press **F1** and run **Aurelia: Inspect Routing Context**. Choose the
incoming link and follow **Open parameter read** to `getRouteParameters()`.
Compare that query value with the path value in `loading`. Follow
`params.itemId` into the button handler.

Try the same expression at the bottom of the template. There,
`routeParams` is a repeat local. It’s a different read.

You can also inspect a link or a router call without comparing versions.
Choose a placement to see [where `../reports` starts under each parent](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md#one-link-under-two-parents).

### What does the form write?

Hover over `checked.bind`, then run **Aurelia: Inspect Binding**.
If a checkbox changes an existing array, the setter that marks the
form dirty may never run. Follow the [getter, item and matcher](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#what-changes-when-i-check-the-box)
to see which object changes. The command also covers text inputs,
radio buttons and selects.

If a warning points to `pageSize` on a select, check the option.
In [Five orders per page, eight on page two](https://github.com/aurelia/aurelia-ls/blob/main/packages/vscode/README.md#five-orders-per-page-eight-on-page-two),
the number `5` comes back as the string `"5"`. Change the option to
`model.bind="size"` and keep `value.bind="pageSize"` on the select.
The warning now covers inline lists such as `repeat.for="size of [5, 10, 20]"`.

### Review an upgrade while the app still runs on an RC

- **Aurelia: Review Framework Version** compares the current app,
  including unsaved edits, with another RC or the unreleased
  [2.0 candidate](https://github.com/aurelia/aurelia-ls/blob/main/docs/freeze-upgrades.md)
  at `5e3888dfe6`. The earlier preview at `5ca34bb1f0` is still available.
  Both report RC.2. **Inspect packages by importer** shows which
  JavaScript files the editor found. Choose **Recheck** after a
  package change, even if the version number didn’t change.
- **Aurelia: Review Router Migration to 2.0** checks destinations,
  copied addresses and reloads. One shared link can open different
  pages under different parents. With RC.2 installed and active,
  **Review Change** can [preview one replacement](https://github.com/aurelia/aurelia-ls/blob/main/docs/routing-context.md#can-vs-code-change-the-link-for-me)
  across those uses. **Apply Change** edits the source now. It doesn’t
  install a different router.

### Other fixes

- A corrected exclusion in `aurelia.project.json` can clear a warning
  before you save. **Aurelia: Check Active File** now shows **Not checked**
  and the exclusion. Look for **unsaved settings**.
- A plain `href.bind` or `<img load.trigger="ready = true">` no longer
  prompts you to register the router. A field such as `loaded = ''` on
  a routed page can now trigger a warning where the router expects a method.
- An HTML-only edit could make Resource Discovery lose track of an
  attribute pattern registered in TypeScript.
- A router review could fail if a base class and a subclass both
  declared `#state`.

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
