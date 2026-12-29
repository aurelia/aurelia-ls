# Changelog

## VS Code 0.8.0 and MCP 0.5.2

[VS Code changelog](packages/vscode/CHANGELOG.md) · [MCP and CLI changes](packages/mcp/release-notes/mcp-v0.5.2.md) · [Current downloads](README.md)

**Can you replace `value.two-way` with `value.bind`?** Suppose your app
chooses between two `<date-picker>` components at startup. Both write
back to the form with `.two-way`, but only one does by default. Switch
to `.bind` and the other picker can show the new date while the form
saves the old one.

VS Code can now show a temporary **Name match** before the hover card
appears. If the card on `date-picker` says **App use unconfirmed**, the
editor found a declaration but couldn’t tell which picker the app uses.
[Check both registrations](docs/getting-started.md#check-a-binding-in-your-own-app)
before relying on the default.

MCP and the CLI now do less repeated work when you inspect a binding
and compare diagnostics across saves in one session. VS Code sees
unsaved edits; MCP and the CLI read files on disk.

**Renaming a bindable?** If neither `Aurelia.register(...plugins)`
nor local dependencies tell the tools which picker receives `value`,
both tools can now refuse a rename that would change the shared
template but only one picker.

## VS Code 0.7.3 and MCP 0.5.1

[VS Code changelog](packages/vscode/CHANGELOG.md) · [MCP and CLI changes](packages/mcp/release-notes/mcp-v0.5.1.md) · [Current downloads](README.md)

**Use both tools? Update both.** The extension and the MCP server
check renames independently.

A rename in one app could empty a list in another. When two apps shared
a `<shipping-queue>` component, renaming its `shipments` bindable could
update the component and the first app but miss `shipments.bind` in the
second. The array went to the host element instead of the component,
and both apps still passed TypeScript’s checks.

Both tools now refuse that incomplete edit. If you’ve already applied
a rename, check each app’s templates for the old attribute name.

In VS Code, you can now hover over a tag while Aurelia checks the
folder. The first answer can still take a long time in a large app.

## VS Code 0.7.2

Fixed a case where the language server kept restarting during workspace
detection even though it was making progress.

## VS Code 0.7.1

Fixed an unnecessary language server restart that could interrupt
workspace detection. You can now [create a support report](packages/vscode/README.md#troubleshooting)
while Aurelia is still checking the folder.

## VS Code 0.7.0 and MCP 0.5.0

[VS Code changelog](packages/vscode/CHANGELOG.md) · [MCP and CLI changes](packages/mcp/release-notes/mcp-v0.5.0.md) · [Current downloads](README.md)

**Use both tools? Update both.** The extension and the MCP server each
plan renames. Updating one leaves the other’s behavior unchanged. If
you’ve already applied a rename, check the template and any `@computed`
dependencies before relying on the result.

### The heading says Delivery 99. Which record gets updated?

Open `items/42?itemId=99&ref=nav#details` in the
[delivery example](docs/delivery-review.md) on RC.2. Click **Mark reviewed**
and the app writes `record:42` to local storage.

Both numbers come from the same link. With `treatQueryAsParameters: true`
in this app, `getRouteParameters()` gives the heading the query value.
The `loading` hook gets the path value for `params.itemId`. That’s the
one the button uses.

Start on the link or either read. **Aurelia: Inspect Routing Context**
in VS Code and `aurelia_explain` in MCP and the CLI now show which
route or query supplied the value. Follow it into the handler to see
what gets saved. This inspection uses your app’s active rules.

### Renames and form bindings

- **One name can do two jobs.** In `<input disabled.bind>`, renaming
  the field to `locked` could leave the input enabled even when
  `locked` was `true`. Both tools now refuse that edit. Expand the
  binding to `disabled.bind="disabled"` first, then rename the value
  inside the quotes. The result should be `disabled.bind="locked"`.
- **A rename can miss a string.** In a quote for two tickets at 7 each,
  a rename from `price` to `fare` left the total at 14 as the price went
  up. Both tools now include the literal key in `@computed('price')`.
  [Check the preview](packages/vscode/README.md#when-the-template-only-shows-the-total)
  for `@computed('fare')`, then raise the price twice: **14 → 16 → 18**.
- **A checkbox can skip the setter.** In [Delivery alerts](scripts/application-histories/README.md#did-changing-the-selection-call-the-setter),
  checking South changes the list that Save reads. The form still says
  **Up to date** because nothing assigned a new list. Use **Aurelia:
  Inspect Binding** or `aurelia_explain` to distinguish a change to the
  existing array from a write to the property.

### Before changing framework packages

Compare the same app across [RC.0, RC.1 and RC.2](docs/rc-upgrades.md)
or against the [Aurelia 2.0 candidate](docs/freeze-upgrades.md). For
example, a [Print label](docs/freeze-upgrades.md#one-click-two-listeners)
button queues one job on each published RC. The candidate recognizes a
second listener on the button, so the same click queues two jobs.

The candidate (`5e3888dfe6`) and the earlier preview (`5ca34bb1f0`)
are **unreleased**. Both report `2.0.0-rc.2`. Check the
[files each package imports](docs/framework-versions.md#which-version-is-the-app-using)
rather than relying on that label. A comparison doesn’t install
packages or switch the rules used for editing.

### Fixes in both tools

- An HTML-only edit could make the tools lose track of an attribute
  pattern registered in unchanged TypeScript.
- A router review could fail when a base class and a subclass both
  declared a private field named `#state`.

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
