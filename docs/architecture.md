# Architecture

Aurelia language tooling has two product surfaces: the VS Code extension and a
local MCP server. Each uses the shared semantic model through its own host.

This document describes the current contributor architecture. Package-specific
READMEs own lower-level implementation details.

## At a glance

```text
                       shared semantic-runtime contracts
                                  and product model
                             ┌──────────┴──────────┐
                             │                     │
                         VS Code host                 MCP host
                             │                           │
                  workspace + synced docs          workspace files
                             │                           │
                 descriptor + managed session  descriptor + session registry
                             │                           │
                  semantic-runtime answers      semantic-runtime answers
                             │                           │
                      Language Server        MCP adapter <── Patterns/docs
                             │                           │
                     VS Code extension                AI client
```

Each workspace-scoped host path creates its own descriptor-keyed
semantic-runtime session. The semantic runtime owns project meaning; adapters
own host lifecycle and presentation.

## Responsibilities

| Component | Owns |
|---|---|
| `@aurelia-ls/semantic-runtime` | The shared project model, semantic answers, and their currentness/lifetimes |
| `@aurelia-ls/language-server` | Document synchronization and LSP request/diagnostic lifecycle |
| `aurelia-2` | Workspace and process lifecycle, native VS Code presentation, and host-specific edit checks |
| `@aurelia-ls/mcp` | AI transport plus MCP-only prompts, resources, Patterns, and bundled docs |
| `@aurelia-ls/aot` | Target admission and realization of detached semantic compiler handoffs as AOT artifacts |
| `@aurelia-ls/aot-vite` | Vite 8 build, watch and development lifecycle, template modules, maps and graph receipts |
| `@aurelia-ls/aot-assurance` | Compare Vite output to disk and browser responses, then exercise the same behavior in JIT and AOT builds |
| `@aurelia-ls/patterns` | Curated authoring examples and the packaged Aurelia documentation snapshot |
| `@aurelia-ls/atlas` | Internal repository/framework navigation, queryable architecture memory, and maintenance lenses |

The lane harness tests the language server across surfaces. The AOT compiler
consumes semantic-runtime rather than maintaining a parallel model of the app.

To follow a slow hover from the keyboard through the Worker to the visible
card, or see what a template edit rebuilt, use the
[local execution trace](../scripts/trace/README.md).

## From saved configuration to a running build

The editor and MCP can inspect the Vite configuration without running it. That
answers a different question from what a particular build produced. For example,
a failed strict build can leave an earlier JIT build available to Vite preview.

- [The provider](../packages/aot/README.md) consumes a snapshot of the app.
  Compiling a template and replacing the runtime configuration are separate
  decisions. Compiled templates can coexist with a runtime parser.
- [The Vite adapter](../packages/aot-vite/README.md) connects artifacts to the
  bundle. Its graph describes that stage, before later hooks or disk writes can
  fail. A graph callback is not confirmation that the build succeeded.
- [The assurance harness](../packages/aot-assurance/README.md) compares a
  successful build with written files, including separately copied public
  assets, then checks the responses and executing scripts in the same browser
  session as the interactions. Matching JavaScript alone cannot establish
  correct behavior: a missing data file can leave the page empty.

## How semantic rules are grounded

The framework's author-facing behavior is the source of truth. Start with
Aurelia documentation and framework tests. Use compiler and runtime evidence
when a rule needs deeper grounding, then place it with the layer that logically
owns it.

Implementation details and runtime permissiveness do not automatically define
authoring policy. Tooling adopts a stricter rule only when it is well grounded,
actionable, and unlikely to create noise.

This grounding lets the semantic model be more explicit than the runtime. For
example, tooling may need separate records for source identity, edit authority,
provenance, and currentness even when one runtime object participates in all four.

## One source world, several kinds of identity

Long-lived, workspace-scoped adapters normalize their source inputs into a
`semantic-workspace/1` descriptor. It captures the workspace root,
authored-source exclusions, and either discovered project topology with host
root hints or a complete explicit topology. One-shot runtimes can start from
equivalent runtime options, while static MCP tools need no workspace at all.

The descriptor is the shared input boundary, not a complete live editor state.
VS Code also supplies synchronized open-document text through the language
server. MCP normally reads the filesystem. Matching an editor session therefore
requires the first MCP call to receive the same root hints and exclusions. The
client must then carry the returned normalized hints and exclusions on related
workspace/app calls. Live unsaved buffers need a future explicit handoff.

Within the selected roots, semantic-runtime reads the exact-root
`aurelia.project.json` as project semantic input. Both supported versions define
durable source exclusions and finding presentation. Version 2 also supports an
explicit framework profile for development builds. Semantic-runtime's schema
and parser own its meaning. VS Code's separate schema provides editing
assistance only.

Several identity questions must stay separate:

| Question | Authority |
|---|---|
| Which logical source belongs to this project? | Semantic project/source admission |
| Which physical file and TypeScript Program provide its types? | Type-system project and resolved package instance |
| Can the source be read or navigated? | Exact source mapping and readable-source authority |
| Can tooling edit it? | Authored-source ownership plus consumer transaction checks |
| Which framework resource does an authored token mean? | Runtime-normalized resource identity plus the exact authored token |

An excluded or external file may remain readable and navigable without becoming
editable. An authored HTML or SVG token may also preserve its spelling while
the browser-normalized name is used for framework identity. These distinctions
prevent path similarity or parser normalization from granting edit authority.

## A link moves while a template is open

Suppose an import still says `@dispatch/shift`, but a developer switches
the workspace link from the day crew to the night crew. Both packages are
still on disk. A migration tool is halfway through a report about the day
template, and the editor has a draft open through the link.

Which file is current? It depends on the operation.

- **Resolving the import.** The project resolver establishes the package and
  entry. Evaluation may read that source under its own rules; it cannot try
  another package to get past a contradictory manifest. A physical copy with
  the same bytes does not inherit a workspace link's ownership.
- **Following imports in a build.** With preserved links, two paths to one
  physical module can produce distinct dependency-injection keys. The
  [module walk](../packages/semantic-runtime/src/framework/module-instances.ts)
  carries the selected entry into the next lookup for each Vite command.
  A file digest can identify the release bytes, not a live module instance.
- **Checking the draft.** Changing the link does not move the unsaved text
  onto the night template. The language server must still be able to
  account for the original draft before it offers edits on either side.
- **Continuing the report.** A new request may correctly find no matching
  day template. The next page of the old report must instead say that the
  continuation is stale. An empty page would silently truncate the report.
- **Publishing a build.** The [build inputs](../packages/aot/src/build-inputs.ts)
  record what the compiler consumed. Watching a path provides a reason to
  recheck it. A watcher event, or the absence of one, cannot certify a build.

[Replay the example](../scripts/application-histories/README.md) using the
semantic, editor, migration or browser profiles. Compare actual file selection
and rendered values as well as cold and retained answers: two analyses can
agree because they both missed the active component.

## From source to a semantic answer

Semantic-runtime turns a source world into answers in five broad steps.

1. **Admit projects and sources.** Boot discovers or receives project roots,
   applies host hints and exclusions where relevant, reads compiler options,
   and establishes project/source ownership.
2. **Model framework construction.** Static evaluation records configuration and
   registration effects. DI, resources, routing, plugins, and other framework
   domains consume those facts through their owning models.
3. **Analyze templates.** Compiler-world and template materializers parse HTML
   and Aurelia expressions, build scopes, lower bindings, and use the owning
   TypeScript project where type projection is needed.
4. **Publish one app generation.** The kernel keeps separate record families for
   materialized products and, where available, their identity, source address,
   provenance, evidence, claims, and open seams. Publication is atomic:
   consumers see the previous generation or the new generation, never a partial
   mixture.
5. **Answer a query.** The API selects an exact locus when possible, projects
   only the requested product shape, applies paging, and returns typed next moves
   where another query can continue the investigation.

The kernel is a normalized in-process record store, not a transport database.
Opaque handles are valid only for the generation that owns them. Portable
answers use serializable source references and semantic fields instead.

`auLink` is narrower still. It links local model declarations to specific
Aurelia framework symbols or facets; it does not replace product vocabulary or
prove whole-class parity. Atlas reads these links and the surrounding source as
maintainer navigation evidence.

## What survives a binding edit?

Suppose a component imports `view` from `./invoice.html` and passes it to
`@customElement({ name: 'invoice-view', template: view })`. Editing
`amount` to `total` changes the markup, its source spans and the binding to
check. It needn't change which components the application registers.

The [evaluator](../packages/semantic-runtime/src/evaluation/project-evaluation.ts)
checks where the imported value went. Passing it directly to the decorator
is different from also reading `view.includes(...)` to choose a registration.
In the second case the text is application data. The old declarations can't
justify the new answer.

Even when the text is only markup, recognizing a declaration can execute
code. The [recognition pass](../packages/semantic-runtime/src/resources/resource-recognition-project-pass.ts)
tracks which sources drove that work, including reads of inherited metadata.
On an eligible edit it repeats those reads in order in the new evaluation.
A possible write through an unresolved branch matters even if the evaluator
never saw a completed assignment.

The [replacement definitions](../packages/semantic-runtime/src/resources/template-renewal.ts)
carry current markup and source locations. The kernel checks the changed
inputs, remaining dependencies and output ownership before publication.
If the checks fail after execution, the runtime discards the attempt rather
than continuing from a partially used evaluator. Application configuration,
activation and downstream checks still run with current evidence.

## Managed sessions and currentness

A bare `SemanticRuntime` represents one resolved source-world snapshot. That is
useful for bounded scripts, contracts, and future build consumers. Long-lived
hosts use `ManagedSemanticWorkspaceSession` so each operation is checked against
the current source world.

An ordinary managed query/read operation follows this lifecycle:

1. Resolve and pin the current source world.
2. Borrow a runtime facade for one callback.
3. Compose every semantic query and exact source read into one analysis receipt.
4. Finish transport or presentation mapping inside that callback.
5. Re-check the source world and analysis basis before publishing the result.

A batch uses one [publication transaction](../packages/semantic-runtime/src/api/analysis-claim.ts)
but keeps separate evidence for each child. Asking for a list of files next
to unresolved imports doesn't make the file list depend on static evaluation.
The batch depends on both. A request with an unsupported selector keeps its
place in the response without choosing a project for its neighbors.

If the proof is stale, the operation fails with a typed currentness error. The
session does not replay a callback whose mapping or side effects may already
have run. The client may reissue the complete request.

Analysis-cache clear is a separate exclusive transition. It is applied once,
then reports `current` or `reconciliation-pending` if topology changed while the
operation drained. It is never replayed or stale-rejected after the mutation has
succeeded.

Applications are also generation-bound. A `SemanticApp` pins one complete app
analysis, and replacement or disposal invalidates its handles and query objects.
This is how the system avoids combining fresh kernel rows with an old object
graph.

Cache ownership follows lifetime ownership:

| Scope | Examples |
|---|---|
| App generation | App products, handle-bearing details, app-owned query claims |
| Managed workspace session | Runtime snapshots, app epochs, TypeScript projects, session query retention |
| Process | Shared TypeScript dependency `SourceFile` cache |
| Language-server session | Synchronized document snapshots and receipt-backed diagnostic results |
| MCP process | Descriptor-to-session registry; semantic retention stays in the selected sessions and process cache |

Disjoint admitted workspace roots do not share session-local state. Several
project roots may live inside one descriptor and managed session; their project
identities and app caches remain qualified within that source world. Two
descriptors for the same filesystem root are also distinct when their hints or
exclusions describe different source worlds.

## Answers preserve uncertainty

A semantic answer separates three independent questions:

| Axis | Question |
|---|---|
| `result` | Did the query run and produce its declared shape? |
| `selection` | Was one exact semantic locus selected, none found, or more than one plausible? |
| `coverage` | Did analysis cover the requested semantic basis completely? |

Paging is a transport fact and currentness is an analysis-basis fact; neither is
folded into those axes. Resource publication also has its own freshness and
failure state. Resource inventory and availability to one selected template are
different questions.

For example, the compiler may establish three uses of a member but not
whether a fourth token in a listener is another use. The
[reference result](../packages/semantic-runtime/src/api/contracts.ts) can
return those three locations with open coverage. Rename still needs to
account for the fourth. The editor and MCP use the
[typed reason](../packages/semantic-runtime/src/api/template-binding-uncertainty.ts),
not the wording of a diagnostic, to explain that distinction.

Diagnostics follow the same rule. Semantic-runtime retains the raw diagnostic
facts and builds an answer-local presentation with a primary finding,
contextual evidence, and explicitly withheld rows. The language server maps that
presentation into LSP. VS Code owns the native Problems and Quick Fix UI.
Ordinary project TypeScript/JavaScript diagnostics remain under their native
authority.

Explanations and continuations project the same facts. Consumers follow their
typed source references and target queries.

## VS Code and language-server flow

VS Code first decides which filesystem roots are candidates for Aurelia tooling.
`auto` uses project evidence and semantic confirmation; `on` explicitly enables
a root; `off` excludes a complete subtree. Every admitted root gets an
independent language client and semantic session.

Worker transport is the desktop default. IPC is a debug/fallback path. The
extension owns start, stop, restart, replacement, and root transitions; the
language server owns requests after the transport is established.

For one editor request:

1. The language server snapshots the synchronized document and request epoch.
2. A managed semantic operation answers the query and reads any additional
   source through the pinned document/filesystem authority.
3. The language server drains transport pages when the LSP feature needs one
   complete result, then maps exact source references into URIs and ranges.
4. The managed egress check authenticates the mapped response.
5. VS Code presents the native feature and rejects stale UI context where the
   product needs an additional host check.

Document-structure features follow the same ownership. Semantic-runtime
supplies source-backed tokens, symbols, highlights, ranges, and hints; the
language server maps them, and VS Code selects and presents the native provider.

While a hover is pending, VS Code can show a temporary name or type from
nearby scripts. A separate [worker](../packages/language-server/src/local-preview-worker.ts)
reads a bounded set of snapshots. For example, it may find a declaration for
`<date-picker>` before the server knows which calendar the app registers.
The [local hint](../packages/vscode/src/core/local-preview.ts) disappears when
the request settles or the context changes. It never supplies a navigation
target, command, diagnostic or edit. Even the final card distinguishes an
authoring match from a known application use.

The server need not render every template to answer one question. The
[runtime scope](../packages/semantic-runtime/src/template/template-runtime-scope.ts)
includes the requested template, its co-owners and the templates that can
write to it. A diagnostic pull for a script in a background tab may use
that scope when the compiler proves the script has one external view. The
script still gets its own diagnostics. An inline view or an ambiguous owner
requires broader analysis. Outline can read the project's declarations
without asking for the other templates' binding results.

Rename has the strongest host-specific boundary. Semantic-runtime produces one
whole-operation plan or refuses it. The language server maps that plan and
reports unresolved candidates. VS Code F2 additionally validates document
version, content digest, URI identity, and real path before handing VS Code
one `WorkspaceEdit`. Generic LSP clients do not automatically receive those
checks.

VS Code groups the text changes for Undo. Saving is separate. Native F2
can save affected files under `files.refactoring.autoSave`, including edits
that predate the rename. **Aurelia: Preview Rename** calls `workspace.applyEdit`
without requesting that save. In either case check the restored buffers
separately from the [files on disk](../packages/vscode/README.md#why-is-the-new-name-still-on-disk-after-undo).

Two open buffers can name the same file. The latest one can answer a read,
but it cannot prove the other buffer has no references. The server checks
for competing buffers in the affected project even when the proposed edits
don't touch that file. Otherwise, hiding the last template use could turn a
cross-language rename into a seemingly safe TypeScript-only one.

Quick Fixes likewise re-plan from the current document before returning an edit.
Native diagnostic suppression is a VS Code presentation choice: exactly owned
templates may move to `aurelia-html`, which also suppresses legitimate embedded
CSS/JavaScript diagnostics.

## MCP flow

MCP is a thin transport adapter over semantic-runtime plus two MCP-only content
surfaces: Aurelia Patterns and bundled Aurelia docs.

For a workspace-scoped tool call:

1. Strict MCP input schemas validate the request.
2. The adapter normalizes the workspace inputs and selects a managed session by
   descriptor identity.
3. The tool runs inside one managed operation and receives a semantic answer.
4. MCP detaches process-private capabilities, returns structured JSON, and
   renders compact text for clients that prefer it.
5. Handler/runtime failures are serialized with their available currentness and
   retry facts; SDK input failures remain ordinary MCP invalid-params errors.

Static tools and resources such as the app-query catalog, Pattern menu, and docs
index do not open a workspace session. Cache tools can mutate analyzer retention
but never write project files. Source edits are made by the AI client or another
host.

MCP and the language server share semantic rules, not a live process or hidden
cache. Descriptor reuse provides MCP-to-MCP continuity. Exact editor parity
requires the same source-world inputs and, for unsaved content, an explicit
editor handoff that does not exist today.

For saved HTML, a feature map can use the complete compiler catalog, while
an explanation or a file check can use the relevant template scope. A
[check](../packages/mcp/src/tasks/check.ts) that needs another page obtains
the ordinary application result before issuing the cursor. A client can
then inspect a different file without losing its place.

## Static-analysis boundary

Semantic-runtime models behavior that can be resolved from source and bounded
framework construction. It does not run the application.

The current model stops before live navigation and guards, arbitrary plugin or
state-store execution, promise and viewport scheduling, bundler callbacks, and
general browser/runtime emulation. When those facts matter, the answer records
the missing evidence and stays open.

This boundary is product behavior. An open answer can still contain useful exact
identity, source, or type facts; consumers should preserve those facts while
showing the specific limitation.

## Retired predecessor packages

The earlier compiler, semantic-workspace, transform, Vite, SSR, SSG, and
integration-harness packages were removed rather than used as the foundation of
the greenfield AOT line. Their history remains available for requirement mining,
but their models, wire formats, snapshots, and build adapters are not current
authority.

App-builder is legacy/internal semantic-runtime substrate for research,
source-lowering experiments, and fixture pressure. The public MCP authoring path
is Aurelia Patterns followed by semantic verification of the adapted project.
See the [app-builder README](../packages/semantic-runtime/src/app-builder/README.md)
for the internal boundary.

The current [Vite adapter](../packages/aot-vite/PRIVATE-INSTALL.md) is a private
integration, not a feature installed by the public VS Code or MCP packages.
Semantic-runtime has no separately supported public core API.

## Working with the architecture

Before adding a carrier, cache, helper, or adapter-specific fallback, find the
semantic product that should own the fact. First restore lost provenance or
reconnect an existing implementation. Add a new derivation only when the model
needs one.

The [semantic-runtime source map](../packages/semantic-runtime/src/README.md) identifies code owners.
[Atlas](../packages/atlas/README.md) supports targeted source, memory and framework queries.
Changelogs record release history.

## Related documentation

- [Getting Started](./getting-started.md)
- [Project Configuration](./project-configuration.md)
- [VS Code extension reference](../packages/vscode/README.md)
- [MCP package and protocol reference](../packages/mcp/README.md)
- [Semantic-runtime source map](../packages/semantic-runtime/src/README.md)
- [Semantic-runtime API](../packages/semantic-runtime/src/api/README.md)
