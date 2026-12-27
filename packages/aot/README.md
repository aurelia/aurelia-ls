# @aurelia-ls/aot

Bundler-neutral Aurelia AOT artifact projection over `@aurelia-ls/semantic-runtime`.

Semantic-runtime owns reusable Aurelia semantics, effective resource/carrier identity, and the detached compiler-final
handoff. This package turns those values into executable browser template nodes, runtime AST wires, resource-addressed
compiler payloads, carrier-aware TypeScript/JavaScript transforms, source maps, and build evidence. It does not expose
generation-bound semantic-runtime objects.

The current public API is deliberately narrow:

- `SemanticAotArtifactProvider` opens one semantic build session, emits complete convention definition modules,
  transforms compiler-patch-owning source modules, and serves the virtual modules required by compiler-patch routes.
  Its compilation cohort is the application's admitted resources, including visible registrations, resolved routes,
  and recursive declared dependencies. Standalone IDE/MCP authoring templates are not implicitly part of a build.
  Unknown runtime demand still prevents unsafe compiler/configuration removal; this is not whole-program dead-code
  analysis or permission to omit a registered resource merely because no current template names it.
  Ordinary builds request runtime topology. Actual selected built-in AuCompose instructions raise the same runtime to
  binding-observation before detaching artifacts, reusing shared composition facts. Evidence reports both inquiries;
  no authored resource-name scan or AOT-only component evaluator determines that demand.
- `AotCompilerPatchModuleEmitter` emits only compiler-owned fields while retaining generated controller/projection
  definitions. Source-owned local-template forests allocate every generated Type shell first, then wire the exact
  owner/peer/nested dependency graph before attaching compiler-final definitions and appending only direct local Types
  to the authored owner.
- `AotSourceTransformEmitter` attaches those payloads to carrier-owned decorators, static `$au`, and nested/anonymous
  `CustomElement.define(...)` calls without reconstructing authored metadata. Convention resources whose HTML module
  is already the complete definition do not receive a second carrier patch. The transform also replaces exact
  semantic-runtime browser-facade references with the build-specific AOT facade; it never searches source text for an
  `Aurelia` name.
- `AotRuntimeConfigurationModuleEmitter` emits the compile-free parser/compiler services, conservative runtime
  fallbacks or exact semantic-runtime-selected resource/renderer leaves, BrowserPlatform container, and base-runtime
  Aurelia facade used by strict AOT builds. Runtime-configuration protocol v3 addresses expression and spread
  demand independently. A closed application with no captured-spread plans omits the lookup code and private
  definition tags. A direct spread can still require an expression. An empty expression table emits only the
  rejection path. Null-template built-ins and empty captures remain valid; other unplanned calls still throw.
- `AotTemplateModuleEmitter` remains the standalone HTML-resource realization.
- `AotFrameworkLinkEmitter` combines compiler/parser ABI facades with optional framework-published link graphs.
  The current RC2 build-only derivation pins all three core package manifests independently of the original RC2
  package graph. It admits them only after the session's existing compiler/spread/configuration closure checks;
  `readAotFrameworkLinkPackage` verifies the published file contract and captures modules/maps before emission.

Local-template execution has two exact owner-Type realizations. Carrier-owned compiler patches receive the authored
owner Type and its converged dependency prefix; standalone convention DefinitionModules allocate their root Type shell
before local shells, wire the same cyclic graph, then define and register that root Type. Generated local Types retain
only compiler-final definition metadata in this first wire; JIT's separate raw static `$au`/initial dependency surface
remains an explicit introspection/SSR parity cell rather than a hidden approximation.

Paired HTML has two explicit roles from semantic-runtime. A convention view-definition module is the sole
compiler-final namespace/header realization; the official conventions transform attaches that namespace at the final
class location without an AOT-injected pre-conventions class reference. Its template artifact carries resource and
compiler-variant identity directly and does not pretend to own a virtual patch. A template-value import instead
re-exports `template` from the already-validated compiler payload owned by the source transform, avoiding a second
dependency/header realization. The bridge carries its payload identity and digest so bundlers do not depend on
source-before-HTML traversal order. Inline and other carrier-owned templates use the same patch route without an HTML
bridge.
Supported same-file convention peers are attached once by the official conventions transform, not imported
back from their carrier into the generated HTML module. Unresolved dependency composition, registry-valued
dependencies and executable header values remain subject to the complete emitter's fail-closed checks.

For a source-shipped package, the component's TypeScript `dependencies: [kit]` remains in its carrier.
The compiler uses the proven registration effects without replacing that expression with a list of exports.
By contrast, a convention HTML `<import from="@demo/cards">` produces a namespace import in the complete
definition module. It needs a proven whole namespace: a partial resource inventory, ambiguous entry or
registry override is insufficient. The emitted import retains the package specifier rather than referring
to a file inside the installation. Importing only the default HTML text does not consume those dependencies.
Build hosts must check the session's package import plans against their [actual graph](../aot-vite/README.md).

The v11 detached handoff carries the selected compiler target in its variant identity. The default is the RC.2
control. The explicit `post-rc2-preview` target creates a fresh semantic runtime with the preview selected
before its first compiler world. This target preserves linked controller continuations, element-bound native
textarea/title interpolation and guarded ancestor access through the same instruction and expression owners.
It never enables the RC.2 framework link recipe. See [the adapter](../aot-vite/README.md) for version and asset policy.

`frameworkProfile` in `aurelia.project.json` selects **editing** behavior. It never opts the build into a
different compiler or link recipe. The provider pins its own target before opening the app. A raw browser handoff
rejects an editing-only override and a known conflicting compiler package (including a nested RC.0 or RC.1
installation). A source-only inquiry can still return compiler products without proving the installed runtime.
The delivery adapter separately validates the package entries the bundler actually selected.

One build session uses the source text admitted by semantic-runtime. Editing a template after `openBuild` cannot
change that session's emitted code, map or digest, even when the carrier and HTML bridge load in opposite orders.
If the bundler supplies different script text for an admitted template, carrier, configuration replacement
or effective resource registration, `transformSource` refuses with `AOT_SOURCE_STALE`; open a new build to
compile the edit. This also covers a separate declaration or imported name literal: a registered attribute
can change a previous **negative** lookup even when its script needs no patch. It does not freeze unrelated
scripts, arbitrary indirect dependencies or the filesystem. A `nominatedEntry`
activates a synchronous factory **in addition to** ordinary module execution. Both must belong to one connected
application graph; nomination does not select a page from a multi-entry project.

For repeated builds, open a fresh session per revision. The server-side `watchFiles` list includes every
selected compiler source, even a resource shipped as JavaScript in `node_modules`. It also includes project
file reads, missing-file probes, declarations and configuration dependencies. `onWatchFile` lets the adapter
register inputs even when compilation is refused. Before publishing, call `session.isCurrent()` to recheck
those files and the package resolution evidence consumed during analysis: manifest reads, real paths,
missing dependency directories and JS entry existence probes. When analysis also checked for a directory
at a missing file path, a directory there is distinct from absence: for example, it can block fallback
to an ancestor's `package.json` or prevent a missing declaration output from resolving to linked
source. One-shot builds can check the narrower
`session.staleCompilerInput()` for a changed compiler source or resolution input. Neither check scans
installed packages or adds directory watches. Restart after changing dependencies or the toolchain.
The adapter still owns new source membership and asset events.
Each `session.evidence()` identifies its own generation;
`provider.evidence()` refers only to the latest requested build, and is null while opening or after refusal.
`session.close()` releases that provider reference without invalidating another build or an in-flight reader.

Development requests can ask for `development: true`. `session.ownsSource({ sourcePath })` distinguishes a
direct compiler input from the broader watch set; it does not prove that a dependency is unrelated.
`session.hotTemplateFor({ sourcePath })` can prove a single external root's ordinary static text fields.
Compare two consecutive signatures and keys before attempting a live change, then require the client's
revision and actual mounted nodes to match. The proof is absent for ordinary builds, multiple roots,
competing DOM writers and uncertain compiler worlds. It does not imply general hot-swappable templates.

With Vite's production `build.sourcemap` enabled, complete modules and compiler patches map DOM creation, static
attribute writes, and instruction construction to their authored operations. Text bindings use the expression span;
an attribute instruction uses its attribute. Simple to-view transfers to a custom element use their own
expression spans when proved; other nested properties retain the enclosing origin. Moved
nodes retain their original location. Generated helpers, marker nodes, and operations without a proven origin have
no mapping. This does **not** locate later errors inside interpreted bindings. After building the packages, run
`node --test packages/aot-assurance/test/generated-maps.mjs` from the repository root to check the minified output.

On the server, each `session.evidence().artifacts[]` includes `bindingReads`. The half-open UTF-16
`start`/`end` locate an instruction in the matching **unbundled** payload, not in the final minified
chunk. `read.source` identifies the authored expression; `targetProperty` is null for a text hole.
These are positive compiler facts only. An iterator declaration never overrides Aurelia's live
scope lookup. A member can change, alias another read, resolve to a Node or produce an Array.
The ordinary kit preserves the original structural expressions and the framework bindings.

For a class with a paired convention template, the class still owns its watches. AOT does
not copy executable callbacks into HTML or replace Aurelia's controller lifecycle. When
replacing the parser, the provider includes the controller's string watch expressions
(including those on custom attributes) in the same exact lookup table used for other
runtime requests. Open watch demand is not permission to guess a property name. Keep the
original configuration if the parser cannot be replaced safely.

An application replacing only explicit registrations needs neither the generated browser facade
nor its eager global platform initialization. The application registry captures its ordered services once;
live aggregate groups are expanded at registration time. A replaced browser quick-start call still
gets the platform and facade. `runtimeConfiguration.nodeObserverLocator` reports known native
targets and open reasons. Even `no-static-demand` does **not** close source receivers, programmatic
requests or later service overrides. Ordinary replacement always keeps the real locator.

The current emitter is a CSR baseline. It preserves the compiler's exact DOM node graph rather than serializing and
reparsing HTML, because reparsing can merge adjacent text nodes that Aurelia instruction rows address separately.
The handoff carries final carrier/content document affiliation, each element's original native `is` creation input,
parser-inert HTML script state, and a nullable parsed-range initialization description.
The emitter constructs the complete graph in the inert template-contents document, then adopts generated-context
content into the platform document when requested by semantic-runtime. Native custom elements therefore do not
construct during module loading. The original `is` creation value stays distinct from hook-rewritten attributes.
This also preserves JIT Rendering's first-import versus cached-clone upgrade timing; simply keeping all content inert
would change repeated generated-template views. Adjacent text nodes remain separate throughout.
Parser-inert HTML scripts need one additional creation step: an empty script skeleton is parsed before attributes and
child nodes are applied. Creating such a script with createElement would incorrectly make it executable on attachment.
Only the empty skeleton and escaped original `is` value use parsing; authored code/text is still built as DOM nodes.
SVG scripts and explicitly dynamic script creation are not silently made inert. Direct DOM output also permits valid
DOM children under HTML void elements, which HTML serialization alone could not preserve.

Range controls need their parsed initialization, not just final attributes: sequential attribute writes can produce a
different default value, and the compiler can consume native `min`, `type`, or other attributes as Aurelia resources.
Semantic-runtime projects its existing pre-walk attribute snapshot and ordered removals for originally parsed ranges.
The emitter restores consumed native inputs temporarily, recomputes the clean default with a value content-attribute
write, then repeats those removals. It does not assign `.value`, reorder retained attributes, or simulate numeric
sanitization. Dirty-value behavior, reset and runtime cloning remain native. Arbitrary source-hook range histories
retain their separate unsupported boundary; this is not blanket normalization of factory-created controls.
Carrier affiliation is preserved separately: an implicit wrapper is platform-owned, whereas a selected authored
outer template can remain inert. Semantic-runtime supplies these final facts from the same forest that answers
source hooks' temporal ownerDocument reads; AOT does not derive them again from definition kind or final parentage.
A small virtual runtime helper applies compiler fields to carrier-owned Aurelia definitions after resource definition and
before its first `Rendering.compile`; this is the candidate for a later additive framework hook. The generated facade
keeps Aurelia/AppRoot lifecycle while replacing implicit `StandardConfiguration` installation through an exact
old-text-validated source carrier. Runtime-html resources, renderers, and event-modifier support are selected
independently from the detached browser-final requirements; uncertainty retains only the affected aggregate group.
Resource demand includes direct framework lookups such as `BindingBehavior.get`, `ValueConverter.get` and
`IContainer.find` as well as declarative uses. A forwarded behavior can ask its binding for another behavior
even during teardown. A value converter may receive that binding through `withContext`. These open cases
keep the resource group, without forcing general runtime compilation or losing the narrow configuration
for an ordinary converter with no such access. This is not a proof about arbitrary runtime reflection.
For example, RC.2 registers `SpreadValueRenderer` but does not export it independently. A direct
`...$bindables="item"` retains `DefaultRenderers`, not the general expression parser: the renderer's
`IsProperty` request for `item` uses the same lookup table as captured spread expressions. The detached
spread closure must prove that request against the effective attribute and its authored parse.
Static compiler patches remain usable with the authored JIT configuration when runtime spread closure is nonexact;
profiles that replace `StandardConfiguration` require exact spread closure for every admitted resource and refuse
typed general-compiler pressure from incomplete cohorts, open registration/program sources, `AuCompose`, `enhance`, or
other programmatic compiler use before emitting the lookup-only `AotTemplateCompiler`.
Generated binding evaluation/dependency specialization and broader compiler admission remain separate production
boundaries. Full mapped framework-link profiles remain open; SSR and AOT remain independent axes.

`compilationMode: 'compatible'` permits application-wide JIT fallback when semantic-runtime identifies an unsupported
reached `processContent` invocation. Its effects are not proven template-local: it might change another component's
definition before that component first compiles. Consequently **no** definition, source module or runtime configuration
is patched, including otherwise exact siblings. Every requested HTML module uses ordinary JIT conventions, even when
it was outside the static resource cohort. The real compiler/parser and authored registrations remain available.

The shared typed refusal is the trigger; AOT does not classify error messages or infer scope from a successful prefix
of hook evaluation. Source-attachment gaps do not prevent leaving source untouched. Open sibling analysis may remain
under JIT, but abrupt, pending, ineligible and issue-backed outcomes still block this initial compatible admission.
Those are conservative build boundaries, not a claim that every such application necessarily fails under JIT.
Generic hook-registration/provider uncertainty and unsupported root `compiling` hooks do not independently trigger
fallback yet. Failed artifact production is never converted into JIT.

Evidence reports `fallbackScope: 'application'`, the trigger and preserved cohort. The provider supplies the non-fatal
`AOT_APPLICATION_JIT_FALLBACK` advisory for build adapters; suppressing the warning does not change the fallback.
The effective configuration mode becomes `preserve` even when replacement was requested. Compiler-removing framework
links cannot apply: `allow-c0-fallback` keeps the original graph, while `require-applied` remains an explicit conflict.
Strict remains the default, and compatible builds with no fallback trigger still compile normally.

## Choosing a runtime template

Use `compilationMode: 'hybrid'` with `runtimeTemplates: ['src/runtime-panel.html']` to leave a specific
external HTML definition to Aurelia's ordinary compiler. Omit `runtimeConfiguration` (or use `'preserve'`)
and `frameworkLinks`: removing the real compiler or parser conflicts with this profile. For example, a paired
convention component can keep its executable bindable setter and render trusted, changing markup with
`<au-compose template.bind="markup"></au-compose>`. The surrounding app and other components still compile
ahead of time. This is different from preserving the runtime configuration while compiling **every** template.

Each root-relative path must identify a single admitted external template, either an imported value or a complete
convention module. Select the whole file, not an inline string, generated child, local element or glob. An ambiguous,
unmatched or repeated path is an error. Both lanes must pass semantic analysis before the selection is applied.
When compiled callers coexist with a selected convention component, declare its bindables, aliases, capture,
containerless and shadow settings on the class. The HTML loader can add those settings to the runtime definition
after callers have already been compiled, so this combination refuses HTML-only declarations. Bindables inside
`<template as-custom-element="…">` belong to that local element, not the enclosing component.
Unsupported hooks are not localized. When runtime compilation outside the analyzed templates is required, a
visible application `processContent` hook can run on new inputs and affect compiled siblings; mixed builds
conservatively refuse that combination. Selecting an island never retries a failed AOT artifact under JIT.

The session lists the matched absolute paths in `runtimeTemplates` and exposes each admitted input via
`runtimeTemplateSourceFor({ sourcePath })`. Build adapters should use `templateDispositionFor` before claiming
a module. The provider reports `AOT_TEMPLATE_JIT_PRESERVED` per selected template and records
`fallbackScope: 'template'`, `disposition: 'explicit-runtime'`. Only emitted AOT artifacts count as compiled;
selecting every template explicitly can yield zero. Unlike application-wide fallback, unknown paths still fail.

The compiled template-value bridge exports a DOM template, not the official loader's HTML string. Keep
the default import for the component's template field. To read the file separately as source text in Vite,
use a second `import markup from './card.html?raw'`; that returns the original, unprocessed file.

## Build failures

When compilation fails, check `AotArtifactError.code` and the authored location before changing profiles.
`AOT_ARTIFACT_INVALID_SOURCE` cites a reached Aurelia error (for example `AUR0155` for a missing operand).
`AOT_ARTIFACT_UNSUPPORTED_VALUE` can instead mean a requested guarantee cannot be proved: browser recovery
merged separate text runs, a root `<template containerless>` has no host instruction, or a required replacement
cannot remove the runtime compiler. Where known, `start`/`end` are half-open UTF-16 offsets in `sourcePath`;
`loc` and printed locations follow Vite's one-based lines and zero-based columns. A hook diagnostic can identify
the hook declaration in a different file from its consuming template.

## Hook and plugin support

When `processContent` returns `false`, Aurelia still compiles host bindings and the component's own view.
It skips compilation and projection of the remaining children. On a regular host those children can remain
as literal markup. With `containerless` on the definition or its use, they disappear with the host, even
inside `if.bind`. To project them, return `true` or nothing instead.

Shared hook support includes owned document factories, node copying, text edits, contextual innerHTML, structural
selectors, variadic append and generated
binding/controller/projection lowering, including native and Aurelia slots.
Native custom-element construction and unclosed resource effects in the platform document remain explicit unsupported
hook results; native-state and parser-profile boundaries follow the same compatible policy, not a separate
partial-template fallback. The shared template README owns the precise supported DOM envelope.

Compiler-hook registration is retained runtime DI/metadata behavior, not a request to compile a template. The linked
compiler facade preserves `ITemplateCompilerHooks`, `TemplateCompilerHooks` and its decorator while real compilation
APIs remain guarded. The strict hook/CSS Modules browser golden emits seven artifacts with no fallback; its original
compatible counterpart still preserves all source when mutable hook captures lack temporal authority. Registration
preservation does not bypass callable/world closure.

State `.state` and `.dispatch` instructions use semantic-runtime's existing parser/AST authority and this package's
generic leaf emitter. The state plugin, its configuration and action handlers remain native runtime code; default and
literal named stores have a bounded strict browser golden. This does not claim full state-plugin analysis.

I18n `t.bind` and `t-params.bind` likewise consume existing AST projection. Raw `t` preserves the framework's
behavior-bearing `CustomExpression`: both complete modules and carrier patches import its genuine constructor.
Semantic-runtime's i18n parser supplies the interpolation result for the existing runtime lookup table, including
known `undefined` results for static keys. Unknown requests still throw. Instruction traversal is shared by import
selection and parser demand, including nested instructions, surrogates and residual spread cases. No generic Custom
AST support or runtime parser implementation is introduced. The existing localized form is a strict browser golden
for key/parameter/locale updates, multi-target translation and native converter/behavior execution.

Optional compiler-package links are refused when actual retained registrations still mutate the attribute parser.
The shared query uses existing configured catalog/admission/operation identities after exact configuration replacement.
With `allow-c0-fallback`, original framework modules remain while templates stay AOT; with `require-applied`, linking
fails. This optimization fallback is not application-wide JIT fallback. No state-specific parser shim or package-name
allowlist is introduced to force the optimization through.

`src/testing` contains two retained low-level characterization lanes:

- the direct JIT oracle batches compiler worlds in one process and supports filters, shards, repetition, timing, and
  JSON receipts;
- the browser-tree oracle compares browser parsing with semantic-runtime's browser-template model in one Chromium
  session.

These lanes are diagnostic tools. End-to-end correctness belongs to `@aurelia-ls/aot-assurance`, which builds the same
application through JIT and AOT and compares browser-visible outcomes.

## Commands

```powershell
pnpm --filter @aurelia-ls/aot build
pnpm --filter @aurelia-ls/aot typecheck:test
pnpm --filter @aurelia-ls/aot test
pnpm --filter @aurelia-ls/aot oracle:browser
pnpm --filter @aurelia-ls/aot oracle:jit -- --query=property-binding
pnpm --filter @aurelia-ls/aot-vite test
pnpm --filter @aurelia-ls/aot-assurance test
pnpm run assure:aot
```

`oracle:browser` is intentionally outside the default fast Vitest path because it launches Chromium. Machine consumers
can build once and invoke the corresponding scripts directly when they need a single JSON receipt:

```powershell
node packages/aot/scripts/run-browser-tree-oracle.mjs --json
node packages/aot/scripts/run-jit-oracle.mjs --shard=1/4 --json
```
