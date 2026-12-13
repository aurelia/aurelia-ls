# `@aurelia-ls/aot-vite`

This private package is the Vite 8 adapter for Aurelia AOT. It owns bundler
ordering and build lifecycle, not semantic analysis or artifact generation.

Start with the [independent npm installation and Vite configuration](PRIVATE-INSTALL.md).
The one-shot control is Aurelia **2.0.0-rc.2**. The adapter checks resolved standard package entries,
including nested installs, for the supported package version and duplicate core instances before delivery.
Local forks, virtual aliases and unpublished changes cannot be qualified by a version string. For the
paired compiler/parser/runtime and conventions preview at Aurelia `af62886741`, select
`compilerTarget: 'post-rc2-preview'` on `aureliaAot` explicitly. The packages still report RC.2.
This is not automatic branch detection or a claim about a future published 2.0 build.

### Static URLs in HTML

The preview processes static template assets by default. Configure `conventions.templateAssets` with
`false` to leave the markup alone, or `{ onMissing: 'error' }` to reject missing assets. The other
policies are `'warn'` (default, preserve the URL with a warning) and `'ignore'` (preserve it silently).
`au-vite-ignore` suppresses processing on its element and is removed when processing is enabled.
The RC.2 official loader predates this option: compiled templates can opt in, but an explicit request
cannot silently pass through the RC.2 compatible JIT fallback.

The adapter supplies Vite URL imports resolved from the original HTML path, including for a template-value
bridge backed by a virtual patch. Vite owns base paths, inlining and final filenames. A fragment does not
identify a separate asset. Dynamic bindings, external/absolute URLs, inline JS templates and hook-generated
lookalikes are not rewritten. If an original asset was consumed as a binding, overwritten, or observed
by source `processContent` before the bundled value was available, use an explicit imported URL and bind it
instead. A custom `transformHtml` is not a second compilation step.

### Build lifecycle

`aureliaAot()` runs the AOT authored-source transform before the official
conventions and standard-decorator transforms. A transformed module may claim
shared runtime support, build-specific configuration/browser-facade modules,
and any number of resource-addressed payload modules;
only exact specifiers returned by that transform are resolved, and every load
must come back through the same build session with matching identity and digest.

The official plugin's HTML import callback remains reserved for
`?aurelia-aot` modules. A complete convention view-definition artifact is the
sole compiler-final resource realization: its identity is recorded against the
path-addressed HTML module, and the owning source module does not claim a
duplicate compiler patch or apply runtime. The official conventions transform
attaches that namespace at the final class location. An exact template-value
bridge instead carries its resource payload claim directly, so the payload
resolves even when the HTML graph is visited before the owning source transform.
A later matching source claim is idempotent and a conflicting digest/variant
fails closed. Neither claimed artifact path falls through to JIT generation.

An explicit `compilationMode: 'compatible'` allows the semantic provider to return a `runtime` template disposition
before module claiming. The adapter routes that original HTML through the official `.$au.ts` production loader,
preserving conventions, metadata and dependency imports. Compiled dispositions retain the normal AOT route.
The provider owns eligibility and runtime-configuration retention; the adapter never classifies hook failures or
catches an artifact-production error to attempt JIT. Strict is the default. The first provider implementation
admits typed unsupported `processContent` invocations with application-wide JIT fallback: no definition or source
configuration is patched, and every authored HTML request uses the official loader, including imports outside the
static resource cohort. An unsupported hook can affect other definitions after the unsupported operation, so the
first refusal is not treated as proof of template confinement. Issue-free open siblings may remain under JIT after
that trigger; generic open analysis does not independently trigger fallback. Abrupt, pending, ineligible and
issue-backed outcomes still block this initial admission policy.

The source plugin renders provider-authored advisories once during build startup. Application fallback reports
`AOT_APPLICATION_JIT_FALLBACK` as a non-fatal Vite warning; ordinary Vite warning filtering can suppress its presentation
without changing compilation behavior. The adapter does not reconstruct reasons or decide fallback scope.

The provider and session types are a narrow structural port. `@aurelia-ls/aot`'s
`SemanticAotArtifactProvider` implements it without making the Vite adapter own
or import semantic-runtime. The private assurance adapter composes both packages.
Each build session also carries the exact convention include/exclude reach and
string-pattern resolution base captured by the active `aureliaAot()` invocation.
That invocation-scoped declaration lets the semantic provider recognize
convention output in programmatic builds without a redundant `vite.config`
source; a missing declaration or explicit disablement never asks semantic-runtime
to infer convention eligibility from class/file shape.

The initial adapter accepts only one-shot client production builds. Serve,
watch, SSR, workers, and non-client environments fail explicitly. Optional
receipts expose resource-addressed artifacts, the input graph, and final
chunk-module rendering without assuming one artifact per source filename.

Optional `frameworkLinks` consumes an exact AOT-prepared framework recipe.
For the RC2 build-only link derivation, normal kernel/runtime/runtime-html
entries forward to their framework-published `dist/link` entries. The provider
verifies the pinned manifests and preloads the complete module/map graphs;
the coordinator arms these together with the compiler/parser facades and serves
the captured modules through ordinary Vite loading. There is no separate package
resolver and no second copy of framework DI or observation state.

Unsupported inputs may retain the original C0 build when explicitly permitted.
Once any replacement is consumed, incomplete package/target consumption or
intervening transforms of the verified inputs fail the build. Individual unused
link modules may still be tree-shaken. The current recipe remains a one-shot,
performance-no-map profile; its adjacent module maps do not imply complete mapped
support for the generated compiler/parser facades.
