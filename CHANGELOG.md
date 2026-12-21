# Changelog

## Unreleased

[Build from source](docs/development.md#build-from-source) · [VS Code changes](packages/vscode/CHANGELOG.md#unreleased) · [MCP and CLI changes](packages/mcp/release-notes/unreleased.md)

### Up to date, with an unsaved change

We checked South in [Delivery alerts](scripts/application-histories/README.md#did-changing-the-selection-call-the-setter).
The list changed, but the setter that marks the form dirty never ran.
The checkbox added South to the existing array.

**Aurelia: Inspect Binding** in VS Code and `aurelia_explain` in MCP and
the CLI now distinguish a change to the collection from a write to the
property. [Follow the binding](packages/vscode/README.md#what-changes-when-i-check-the-box)
to see which object the form is changing.

### Five orders per page, eight on page two

With ten orders, our pager looked right. With thirteen, the third page
repeated the last three orders from page two. The page size had changed
from `5` to `"5"`.

The editor and `aurelia_check` now flag the [write to the numeric field](packages/vscode/README.md#five-orders-per-page-eight-on-page-two)
even when the list of sizes is written directly in the template. The
option itself is allowed to turn a number into text.

### Trace a route parameter from a link to the page

Start on a link, a `loading` or `canLoad` argument, or a template
expression like `${routeParams.itemId}`. **Aurelia: Inspect Routing
Context** and `aurelia_explain` show where the value comes from. See
[which delivery the button updates](docs/delivery-review.md) and why
the number in the heading can differ.

Aurelia also declines a member rename when changing a TypeScript
annotation and its uses would leave the router supplying the old key.
You can still find references and rename the local field.

### Two accounts, one review mark

We marked a request as reviewed in the [Account desk example](docs/routing-context.md#which-id-does-the-page-read),
switched accounts and marked it again. The billing account changed.
The request ID didn’t. Both clicks wrote the same entry in browser
storage.

The account and request routes both capture `id`. **Inspect Routing Context**
in VS Code and `aurelia_explain` in MCP now show which route supplies
each read for a given link. Follow the value into the button handler
to check what gets saved.

### The copied link works. Why doesn’t the click?

In our example on the unreleased 2.0 preview, two links on the same
screen both copy as `/accounts/42/security`. Paste that address and
the sign-in settings open. Click the link in the layout and it works
too. Click the one inside Profile and you stay on Profile.

Use **Aurelia: Inspect Routing Context** or `aurelia_explain` to
[see which route table gets the first look](docs/routing-context.md).
You can inspect a link or a router call without comparing versions.

### The price went up. Why did the total stay at 14?

Two tickets cost 7 each. Here’s how our example calculates the total:

```ts
@computed('price')
get total() { return this.price * this.qty; }
```

After we renamed `price` to `fare`, the quote still looked right.
We clicked **Change** twice. The unit price rose to 8 and then 9,
but the total stayed at 14. The rename changed `this.price` in the
getter but missed the string that tells Aurelia which property to watch.

**Aurelia: Preview Rename** and `aurelia_rename` now include
`@computed('fare')` alongside the declaration, getter, button handler
and template. If you already renamed a property, check the decorator
too. After saving, change the price twice. In this example the total
now goes **14 → 16 → 18**.

### When a new name changes the binding

On RC.2, `<invoice-card caption="panel">` displays **panel**.
We renamed `caption` to `ref` in both the card and its caller.
The card went back to its default caption: `ref="panel"` gives
the caller a reference to the element instead. The tools now
refuse that rename. Choose `heading` and the card still says **panel**.

If the only caller already uses `caption.bind="panel"`, the rename
to `ref` still works here. `ref.bind="panel"` passes the value of
the caller’s `panel` property to the card.

### One click can queue two shipping labels

On every published RC, clicking [Print label](docs/freeze-upgrades.md#one-click-two-listeners)
calls `queueLabel()` once. The 2.0 preview recognizes a second
listener on the button, so the same click queues two jobs.

In a source build, compare your app with `candidate-5e3888dfe6` before
changing packages. The candidate, the earlier `freeze-5ca34bb1f0`
preview and published RC.2 all report `2.0.0-rc.2`.

### A retry limit belongs to the operation

Suppose your HTTP client refreshes a token by returning a new request.
You allow one retry. How many times does the server see your order?
On the earlier preview, replacing the request could reset the allowance.
The candidate keeps the limit. Check the method, address and body of
each attempt as well as the count. A successful response alone doesn’t
show that the retry reached the right endpoint.

### A watch can start firing after an upgrade

Correct the recipient’s name in the [shipping example](docs/rc-upgrades.md).
On Aurelia RC.0 the label updates, but the correction count stays at zero.
On RC.1 both update. On RC.2 the count goes up, but the label shows the
buyer’s name.

The 0.6.0 extension and MCP 0.4.0 already flag the RC.2 change to the
`<let>` binding. The source builds also point to the `IObservation.watch`
call. With `immediate: false`, RC.0 waits for an explicit `run()` before
subscribing. RC.1 and RC.2 subscribe right away and skip just the
initial callback.

Compare RC.0 directly with RC.2 in **Aurelia: Review Framework Version**
or `aurelia_migration` to see both changes. [Compare again after the repair](docs/rc-upgrades.md#why-did-both-findings-disappear).
Planning a rollback? From RC.2, compare your current code with RC.0,
then test the label and the counter on RC.0.

### Other changes in both tools

- **Package checks.** Framework reviews now compare the JavaScript file
  selected for an import with published RC files. A mismatch can leave
  the affected rules unresolved. A match doesn’t tell you which file
  your bundler used.
- **Router links.** One line can now have a separate result for each
  parent route. [A leading slash](docs/router-migration.md#which-page-did-the-slash-select)
  can change the destination even when both pages exist.
- **Collection counts.** A review can now flag a count displayed inside
  an `if.bind` block. In the [cart example](docs/rc-upgrades.md#does-the-cart-count-change-after-you-reopen-it),
  add an item while the count is hidden. Show the count and remove that
  item. On RC.2 the list returns to two rows but the count stays at three.
- **TypeScript.** Reviews now flag changes to declarations such as
  `DialogOpenPromise.whenClosed()`. Run your own type check too. The
  review can miss a test double that implements `IConnectable` but lacks
  `observeExpression`, required from RC.1 onward.
- **Private fields.** Fixed a failure that could stop a router review
  when a base class and a subclass both declared a field named `#state`.

## VS Code 0.6.0 and MCP 0.4.0

[VS Code changelog](packages/vscode/CHANGELOG.md) · [MCP and CLI changes](packages/mcp/release-notes/mcp-v0.4.0.md) · [Earlier MCP releases](packages/mcp/release-notes/)

For current downloads, see the [project README](README.md).

### Which template compiler does this app use?

A workspace can have `@aurelia/template-compiler` RC.2 at the root while
an app’s `@aurelia/runtime-html` imports a nested copy of RC.1. That can
change [which property a template reads](docs/framework-versions.md)
without producing an error.

In VS Code, run **Aurelia: Review Framework Version** and choose
**Inspect active interpretation**. In MCP, call `aurelia_framework`.
[Check which compiler `@aurelia/runtime-html` resolved](docs/framework-versions.md#which-version-is-the-app-using)
and where. Choose **Compare with** in the editor or call
`aurelia_migration` to see which lines an upgrade could affect without
installing the other version.

The [router review](docs/router-migration.md) can flag a link that keeps
its `href` but opens a different page. Its two comparison targets are
snapshots of the router redesign taken before the merge.

### Other changes in VS Code and MCP

- **Component registration.** A custom element in the root component’s
  `dependencies` could hide a global registration of the same name in
  other components’ templates. The tools now keep that override local.
  **Go to Definition** and MCP also find elements from linked JavaScript
  packages imported only through a template’s `<import>` tag.
- **References and rename.** When two components inherit the same property,
  the tools now look for uses in both templates by default, even if the app
  renders only one. [VS Code](packages/vscode/README.md#rename) can preview and
  apply the edits. [MCP and the CLI](packages/mcp/docs/task-comparison.md#explain-and-rename-a-token)
  return a plan without editing files.
- **Template checks.** **Aurelia: Check Active File** shows whether the
  editor included a template. It uses unsaved changes in other files too.
  MCP’s `aurelia_check` reads saved files and can
  [compare diagnostics across saves](packages/mcp/release-notes/mcp-v0.4.0.md#what-did-my-edit-change)
  and show new warnings in templates you didn’t edit.
- **Shared configuration.** Keep [`aurelia.project.json` at version 1](docs/project-configuration.md)
  while anyone uses extension 0.5.5 or MCP 0.3.4. They reject the whole
  version 2 file, including your exclusions. Version 2 lets you set
  `frameworkProfile`; comparisons don’t require it.

## VS Code 0.5.5 and MCP 0.3.4

- Fixed template navigation, unsafe renames, and duplicate Problems in VS Code.
- MCP now includes template binding errors in its default diagnostics and returns consistent results across file and batch queries.

---

## VS Code 0.5.4

- Fixed VS Code request cancellation and resource navigation during concurrent edits, and reduced repeated inventory warnings.

---

## VS Code 0.5.3 and MCP 0.3.3

- Reduced evaluator memory use through shared data snapshots and lazy analysis copies.
- Fixed cache cleanup and tuple analysis; made independent app aggregation explicit.
- Improved VS Code startup and Resource Explorer loading, and retained pre-crash Worker evidence in support reports.

---

## VS Code 0.5.2 and MCP 0.3.2 (2026-08-31)

- Improved large-project semantic analysis by reducing repeated template work and evaluator graph copies.
- Improved VS Code startup, request cancellation, Resource Explorer refreshes, and Worker recovery.
- Added a local support report with bounded client, server, request, memory, and cache evidence.

---

## VS Code 0.5.1 and MCP 0.3.1 (2026-08-26)

- Fixed collection observation in computed getters and tracked methods. This restores editor symbol requests and MCP
  semantic queries in affected projects.

---

## VS Code 0.5.0 and MCP 0.3.0 (2026-08-25)

VS Code 0.5.0 and MCP 0.3.0 are the two product artifacts in this release.
`@aurelia-ls/semantic-runtime` is their shared internal substrate; the language
server is the internal VS Code protocol adapter.

### Retired predecessor packages

- Removed the earlier compiler, semantic-workspace, transform, Vite-plugin,
  SSR, SSG, and integration-harness package line, along with its obsolete
  examples, playgrounds, generated fixtures, and root scripts. Git history
  remains the provenance source for deliberately mined requirements.

### Shared semantic authority and source identity

- Semantic-runtime provides the shared project model used by the language
  server and MCP. Project discovery and configuration happen there, and the same
  model produces diagnostics, explanations, and framework-aware answers with
  explicit coverage and currentness.
- Source identity separates the physical TypeScript file from its evaluator
  and package identity, and separates navigation from edit authority. Linked or
  external declarations can be current and navigable without becoming editable;
  ambiguous edits fail closed.
- Template and application results publish as one coherent generation, so one
  answer cannot mix old and new evidence. Managed workspace sessions reconcile
  source files, configuration, and analysis state before serving a new
  operation.
- Resource answers keep execution result, selection, and coverage separate from
  publication freshness and failure. Inventory and template availability retain
  stable identities, origin, aliases, and bindables.

### Framework and template analysis

- Static analysis covers template scopes, binding semantics, resource
  registration, source-resolvable routing, plugin and state setup, and bounded
  composition.
- Editor and MCP answers retain source links for DI, observation, property
  access, and composition.
- Template query coverage spans authoring, inspection, navigation, safe
  refactoring, diagnostics, and document structure. Edit ranges are exact where
  selection and edit authority are proved.
- Causal explanations are available for capability diagnostics, uncertain
  bindings, resource availability, and attribute interpretation.
- The optional `aurelia.project.json` V1 contract shares source exclusions and
  finding presentation between IDE and MCP consumers.
- Semantic-runtime's canonical V1 schema and parser own configuration meaning.
  VS Code bundles a separate editor-assistance schema for offline JSONC
  annotations and keeps semantic validation in semantic-runtime.
- Router intelligence covers source-resolvable IDs, load paths, parameters, and
  route/viewport topology. The static model stops before live navigation, guard
  execution, scheduling, or arbitrary plugin code.

### Language server and VS Code

- The language server consumes semantic-runtime directly. It manages
  synchronized documents and the LSP request/diagnostic lifecycle. Feature
  authority moved from compiler and semantic-workspace to semantic-runtime.
- VS Code uses one Worker-backed language-server session per admitted root.
  Restarts, client replacement, request mapping, and multi-root transitions now
  have explicit lifecycle handling.
- Resource-scoped activation supports automatic confirmation, explicit enable,
  and hard-subtree disable modes for filesystem-backed workspace folders.
- Authoring, hover inspection, navigation/refactoring, and document-structure
  features now share source-backed answers. Navigation requires an exact source
  mapping and keeps the authored spelling through HTML/SVG normalization; edits
  also require authored authority.
- Rename authenticates every target by content, document version, and real path
  before native F2 applies one workspace edit and creates one undo unit. The
  transaction is refused when any candidate remains unresolved.
- The diagnostic pipeline keeps its raw facts. Problems shows an actionable
  primary finding with contextual evidence, and Quick Fixes re-plan against
  current text. Ordinary project TypeScript/JavaScript diagnostics stay under
  their native authority.
- Native HTML mode is the default. Opt-in native-diagnostic suppression is
  exact-ownership gated and also suppresses legitimate embedded CSS/JavaScript
  findings for admitted Aurelia templates.
- **Aurelia Resources** lives in Explorer. It supports browsing and
  navigation, with search and recovery when needed. Each row explains what the
  resource is, where it came from, and how its aliases and bindables behave.
- Older overlay/virtual UI and duplicate or experimental editor surfaces were
  removed. The [VS Code changelog](packages/vscode/CHANGELOG.md) owns the exact
  command and setting migrations.
- VS Code 0.5.0 targets VS Code 1.91+ and filesystem-backed local workspaces.
  Virtual workspaces are unsupported, and remote development is not part of the
  release-tested host envelope.

### MCP

- MCP source identity advances to 0.3.0 with 19 named tools and 91 semantic app
  query kinds. `aurelia_project_configurations` inspects configuration and its
  exact diagnostics without opening the full app analysis.
- Workspace calls use `projectRootHints` and `excludedWorkspaceRoots` and return
  the normalized `workspaceDescriptor` used for analysis. Semantic answers use
  independent `result`, `selection`, and `coverage` axes.
- `aurelia_app_query_catalog` is static, workspace-independent vocabulary and no
  longer accepts `workspaceRoot`.
- Managed sessions reconcile workspace changes and expose cache ownership.
  Transport contracts cover paging, continuations, open-seam grouping by
  authored source site, and structured handler/runtime errors.
- The MCP server makes no project-file writes. Cache management can reclaim
  in-memory analysis state.
- The tarball includes curated Aurelia Patterns and bundled Aurelia docs, with
  orientation resources and workflow prompts to guide clients. See the
  [MCP 0.3.0 release notes](packages/mcp/release-notes/mcp-v0.3.0.md) for the
  strict-client migration and versioned protocol reference.

### Reliability and package status

- Each confirmed root owns a separate source world and cache, with independent
  delivery and currentness. Operations refuse stale or mismatched evidence
  across sessions and generations.
- Repeat, routing, validation, virtualization, and supporting Patterns align
  with the RC2-era Aurelia framework contract used by this release candidate.
- `@aurelia-ls/compiler` and `@aurelia-ls/semantic-workspace` are retained
  legacy/internal packages. The current language tooling authority is
  semantic-runtime. MCP Patterns are the current public authoring surface;
  app-builder is internal.

---

## 0.3.0

*Semantic workspace: independent semantic layer, full IDE feature suite.*

### New package: @aurelia-ls/semantic-workspace

Independent semantic authority that sits between the compiler and its
consumers. The workspace owns the semantic model, orchestrates both
analysis pipelines, handles incremental invalidation, and provides the
feature query surface.

**Feature query path:**
- CursorEntity resolution — unified position → entity mapping for all features
- Per-feature dispatch (hover, definition, completions, diagnostics, references, rename, semantic tokens)
- Confidence cascade — every entity carries its confidence level through to the response
- `FeatureResponse<T>` — typed result that's either a value, a degradation explanation, or not-applicable

**Workspace engine:**
- Orchestrates project and template pipelines
- Incremental invalidation via DependencyGraph
- Resource fingerprinting for detecting meaningful vs. cosmetic changes
- TypeScript overlay management for cross-boundary type flow

**Semantic authority host:**
- Persistent runtime for interactive querying (`pnpm host:start` / `host:query`)
- Replay and verification commands
- Pressure sweep mode for corpus-level testing

### @aurelia-ls/compiler

**Project pipeline restructure:**

The project analysis subsystem (`project-semantics/`) has been
reorganized around a clear pipeline: scan → identify → characterize →
converge → SemanticModel.

- `SemanticModel` as canonical query authority, replacing scattered snapshot accessors
- `SemanticModelQuery` resolves internal `Sourced<T>` provenance wrappers into consumer-facing `Resolved<T>` values, with `Stub<T>` for gapped fields
- Definition convergence kernel — multiple sources (decorators, conventions, config, third-party, builtins) merge per-resource using 5 field-level operators (locked-identity, known-over-unknown, stable-union, patch-object, first-defined)
- `ResourceView` projection boundary (Sourced → Resolved) as the clean seam between analysis and consumption
- Per-resource gap tracking with structured reasons, propagated through the catalog and exposed via `SemanticsLookup`
- Scope completeness propagation — dynamic registration patterns produce scope gaps that affect downstream confidence

**Template pipeline:**

Pipeline stages renamed for clarity: `20-resolve` → `20-link`.
`PipelineEngine` removed — pipeline stages now query `SemanticModel` directly.

- Link stage resolves elements, attributes, and template controllers against the semantic model with three-way resolution status (resolved / stub / absent)
- Bind stage validates bindings against resource definitions, resolves value converters and binding behaviors in expressions, computes effective binding modes
- Synthetic writeback locals for two-way/from-view bindings targeting `$`-prefixed expressions
- `.class`/`.style` command binding targets preserved through the pipeline
- Gap-aware diagnostics across all link-stage emission sites — confidence qualifies every diagnostic
- Confidence-based severity demotion — errors demote to warnings when analysis is incomplete

**CursorEntity system:**
- Unified cursor position → semantic entity resolution
- Per-position confidence cascade aggregating confidence from all pipeline layers
- Entity types: element tag, attribute name, bindable, binding command, expression identifier, member access, value converter, binding behavior, template controller contextual variable, let binding, au-slot

**Diagnostics infrastructure:**
- Diagnostic catalog with typed codes and structured data
- Policy engine for configurable diagnostic behavior
- Surface routing (compiler → LSP → VS Code problems panel)
- Capture-aware bindable suppression

**Incremental invalidation:**
- `DependencyGraph` tracks input→output relationships across the full pipeline
- `DepRecorder` wired into every pipeline stage
- File-scoped discovery replaces full-project recomputation

**Completions engine:**
- Predictive DFA for attribute state machine completion
- IR walker for context-aware element and attribute suggestions
- Expression scanner for member access and scope-aware completions

**Code actions:**
- Add-import for unregistered elements and attributes
- Multi-form bindable declaration support (decorator, array, object forms)

**Other changes:**
- `DomSchema.base` for HTMLElement global properties inherited by all elements
- Precise spans on DOM nodes and AST identifiers
- Symbol graph for stable cross-file definition and reference tracking
- Referential index for cross-domain provenance traversal
- Import alias handling with conflict detection
- VC/BB name canonicalization to match `@aurelia/kernel` camelCase behavior
- Overlay leakage elimination from all user-facing surfaces
- Policy modules: query policy, resource precedence, rename, refactor, provenance projection, controller dispatch, symbol ID
- Command and attribute pattern recognition streams with uncertainty gap handling
- Builtin alignment with runtime metadata (repeat, portal, promise)
- Path case normalization for Windows compatibility

### @aurelia-ls/language-server

The language server is now a thin LSP protocol adapter. All semantic
knowledge construction has moved to the semantic workspace.

- Handlers translate LSP requests into workspace queries and workspace results into LSP responses
- Diagnostics taxonomy bridged into VS Code via diagnostic data records
- Gap-aware semantic token modifiers forwarded from workspace
- Workspace change notifications (`onDidChangeSemantics`) for live updates
- Parity adapter for verification against the semantic authority host

### @aurelia-ls/vscode

- TS-side rename propagation — renaming a property in TypeScript updates template usages

### @aurelia-ls/transform

- Pipeline terminology alignment (resolve → link)

---

## 0.2.0

*Compiler hardening: config-driven template controllers and Elm-style error handling.*

### @aurelia-ls/compiler

**Config-driven template controllers:**
- Unified `ControllerConfig` type with 6 orthogonal axes (trigger, scope, cardinality, relationship, placement, injection)
- All TC behavior derives from configuration instead of name-based switch statements
- Custom TCs from `@templateController` receive identical treatment to built-ins
- Pattern-based frame origins for type inference (works for custom TCs automatically)
- Consolidated AOT transform: 10 separate functions → single `transformController`

**Elm-style error handling:**
- `Diagnosed<T>` monad for accumulating diagnostics while producing values
- `StubMarker` for marking degraded values from error recovery
- Stub propagation through resolve, bind, and typecheck phases
- Cascade suppression: stubbed inputs don't generate new diagnostics

**New diagnostics:**
- `AU0101`: Binding behavior not found
- `AU0102`: Duplicate binding behavior
- `AU0103`: Value converter not found
- `AU0106`: Assignment to `$host`
- `AU0704`: Invalid `<let>` command
- `AU0810`: `[else]` without preceding `[if]`
- `AU0813`: `[then]/[catch]/[pending]` without parent `[promise]`
- `AU0815`: `[case]/[default-case]` without parent `[switch]`
- `AU0816`: Multiple `[default-case]` in same switch
- `AU1102`: Unknown custom element
- `AU9996`: Conflicting rate-limiters (throttle + debounce)

**Expression utilities:**
- `tryToInterpIR()` for proper interpolation detection
- Unified expression walkers with `forEachExprChild` pattern
- Switch/case branch metadata in IR (symmetric with promise)

### Test Coverage

~2,000 tests passing across all packages, 124 new tests added:
- 15 Elm-style error propagation tests
- 11 typecheck integration tests at LS layer
- 67 typecheck config tests (presets, coercion rules)
- 31 edge case tests across analysis stages

---

## 0.1.0

*Initial release of the Aurelia language services core packages.*

### @aurelia-ls/compiler

AOT template compiler with 4-stage analysis pipeline:

- **10-lower**: HTML parsing to Template IR via parse5
- **20-resolve**: Semantic resolution (custom elements, attributes, binding targets, events)
- **30-bind**: Scope analysis, local variable tracking, expression binding
- **40-typecheck**: TypeScript integration, type diagnostics

Synthesis targets:
- **AOT emit**: Pre-compiled instructions, template HTML with markers, expression tables
- **Overlay emit**: TypeScript `.d.ts` overlays for LSP integration

Expression parser with full Aurelia syntax support:
- Binding behaviors and value converters
- For-of iteration with destructuring
- Arrow functions, optional chaining, nullish coalescing
- All binary/unary operators

### Resolution (merged into @aurelia-ls/compiler)

Resource discovery and dependency analysis:

- All declaration forms: `@customElement`, `@customAttribute`, `@valueConverter`, `@bindingBehavior`, `@bindingCommand`
- Convention-based detection (class name → element/attribute name)
- Bindables extraction from decorators and conventions
- Dependencies extraction from decorator config
- ResourceGraph for scope-aware resource availability
- TypeScript program integration

### @aurelia-ls/transform

AOT code transformation:

- Decorator removal (`@customElement` → `static $au`)
- Bindables injection into class body
- Dependencies array generation
- Entry point transformation (`main.ts` → AOT configuration)
- Source location preservation

### @aurelia-ls/build

SSR rendering and Vite integration:

- Server-side rendering with manifest recording
- Tree-based `ISSRScope` for template controller state
- Client hydration via manifest replay
- Template controller support: `if`, `else`, `repeat`, `with`, `switch`, `case`, `promise`
- Router SSR with `au-viewport` rendering
- Vite plugin for dev server integration

### @aurelia-ls/language-server

LSP server for IDE integration:

- Type-aware diagnostics for binding expressions
- Unknown element/attribute/event detection
- Hover information with types
- Go-to-definition via overlay projection
- Find references across templates
- Semantic tokens for syntax highlighting
- Debounced document synchronization
- Error boundaries on all handlers

### Diagnostics

Compiler diagnostics implemented:
- `AU1101`: Unknown template controller
- `AU1103`: Unknown event
- `AU1104`: Property target not found
- `AU1106`: Unknown repeat option
- `AU1201`: Invalid repeat destructuring
- `AU1202`: Duplicate local name
- `AU1203`: Invalid expression
- `AU1301`: Type mismatch

### Test Coverage

~1,850 tests passing across all packages:
- Vector-based tests for compiler stages
- Integration tests for resolution pipeline
- SSR rendering and hydration tests
- Language server handler tests

---

## Release Lines

The VS Code extension (`aurelia-2`) and MCP server have independent product
versions and release notes. Semantic-runtime is their shared internal substrate;
the language server is the internal VS Code adapter. Neither forms a separately
supported core release line.

Compiler, semantic-workspace, transform, Vite, SSR, and SSG entries above record
their earlier package line. The current extension
migration is maintained in the
[VS Code changelog](packages/vscode/CHANGELOG.md); MCP migrations are maintained
in versioned [MCP release notes](packages/mcp/release-notes/).
