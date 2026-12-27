# `@aurelia-ls/aot-vite`

This private package is the Vite 8 adapter for Aurelia AOT. It owns bundler
ordering and build lifecycle, not semantic analysis or artifact generation.

Start with the [independent npm installation and Vite configuration](PRIVATE-INSTALL.md).
The one-shot control is Aurelia **2.0.0-rc.2**. The adapter checks resolved standard compiler package
entries, including nested installs, for the supported version. The conventions package is selected
from the importing Vite plugin's ESM entry, not an incidental top-level or sibling CJS installation.
Local forks, virtual aliases and unpublished changes cannot be qualified by a version string. For the
paired compiler/parser/runtime and conventions preview at Aurelia `af62886741`, select
`compilerTarget: 'post-rc2-preview'` on `aureliaAot` explicitly. The packages still report RC.2.
This is not automatic branch detection or a claim about a future published 2.0 build.

`candidate-5e3888dfe6` and `freeze-5ca34bb1f0` are **editing and comparison**
profiles, not AOT targets. Both advertise RC.2. The semantic provider and
the Vite adapter reject known preview compiler, runtime and runtime-html entries rather than pairing them
with either older lowering. Shared files such as the umbrella entry cannot identify
the graph. This check is negative evidence, not verification of arbitrary forks,
modified entries or optimized development aliases. Use the official JIT plugin on
either build; do not relabel it as `post-rc2-preview`.

### What happened in this build?

To see why a build kept a particular view or the runtime compiler, add a callback to
the [usual preset](PRIVATE-INSTALL.md). Use one per Vite host. No evidence is requested by default.

```js
import { aureliaAot, formatAotBuildDecision } from '@aurelia-ls/aot-vite';

const plugins = aureliaAot({
  provider,
  receipt: {
    fileName: false,
    onReceipt(graph, decision) {
      console.log(formatAotBuildDecision(decision));
    },
  },
});
```

The first argument is the existing v1 graph. **Use `fileName: false` for private reporting**:
otherwise Vite also emits the graph (default `aurelia-aot-receipt.json`), including local paths.
Do not deploy diagnostics, private logs, or source maps unintentionally.

The second argument describes **this invocation**, not the provider's most recently opened
session. Compare `requested` with `compilation` (null if a custom provider gives no plan).
For example, an unconfined hook in compatible mode can force application-wide JIT and keep
the original configuration even if replacement was requested. `advisories` give the compiler's
reasons and locations. Configuration occurrences describe the plan, not calls observed in a browser.
Framework linking and its independent fallback are recorded in `graph.frameworkLinks`.

Each resource row pairs one semantic variant and its authored site (UTF-16, end exclusive)
with a module in this output. `compile` is a selection, not proof of use. `retained` means the
matching module contributed code to the listed chunks; `not-rendered` means Vite knows the module
but it contributed no code here. `unobserved` means no verified module (e.g. inline JIT, an
unrequested variant, or equivalent worlds sharing one payload). `mismatch` means a claim conflicts
with the provider's evidence. Inspect the variant, carrier and digest before attributing any code.
For runtime HTML, the module is the official loader, not a precompiled payload. A later plugin
can still change or reject the output. Verify the completed files and the browser action separately.

### Production module identity

The version check does not establish a shared runtime instance. Within each output entry and
its static and lazy imports, the adapter checks for multiple retained evaluations of the same
core package or `@aurelia/router`. The router check concerns DI identity, not a router version pin.
For example, a second copy of the exact router JS can make a detail view inject a different
`IRouteContext` from the one the application registered.

Different import spellings can converge on one Vite module ID. Conversely, a query suffix,
an extra `./` or a case change on Windows can leave two IDs for the same file. Resolve
competing imports to one module ID. An erased import, a raw-string asset and two separate
output entries with disjoint dependencies are not evidence of duplicate evaluation.

An otherwise unidentified module, even under an absolute path, counts as a copy only when
its transformed code matches a retained standard entry exactly. This is not a general detector
for repackaged JS, runtime externals or scripts loaded separately by a host page.

### Resource imports and mutable metadata

The semantic provider identifies resource imports and script operands used in selected metadata. For example,
given `import { fields } from './ids'` and `bindables: fields`, the evaluator and Vite must select the same
file. An `ids.js` sibling, package browser map or alias can change that decision. An alias resolving to the
admitted source is fine. One-shot output also rechecks admitted source bytes before publishing, not the
contents of every unrelated script.
Watch mode follows earlier extension candidates for directly resolved relative imports. If a new
`ids.js` would win a clean resolution but Vite still returns a cached `ids.ts`, the watcher refuses
the ambiguous edge. Remove the conflicting file or use the intended explicit extension.

For a linked resource package, replacing the link can leave the original
source file intact. The production watcher also follows the package link
that selected that file. If you switch from one checkout to another and
Vite still resolves the first, the build fails rather than publishing
the first checkout's card or controller. Restart the watcher to use the
new checkout, or restore the original link. This check covers the selected
compiler inputs, not arbitrary dependencies of the application. Restart
after changing Vite resolution settings.

The adapter checks the consuming module's resolution, validates the selected source through the ordinary source
transform, then checks the production module graph and retained import bindings. File normalization is for
source ownership only: two live IDs for one compiled package source can supply distinct constructors.
Reachability alone is not enough:
an unrelated or side-effect import may still reach the original file after a plugin redirects the value import.
For a generated HTML definition the complete emitted code must survive unchanged. This check is not a general
equivalence proof for arbitrary plugin rewrites to executable JavaScript.

Use the direct package entry. If an alias, package condition, barrel, external or optimized dependency prevents
verification, align the build and semantic inputs or use JIT. The development adapter skips installed
`node_modules` source transforms and does not claim support for those compiled package entries.

Initialize static `$au` metadata before patch application. AOT requests the definition immediately after the
class; JIT may request it later. Detected module-level writes to the selected header or its arrays after the
class are refused, including writes through a resolved alias. Keep runtime-dependent lists and metadata that
can change through opaque calls on JIT. This check is not a proof of arbitrary JavaScript effects.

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
Do not also consume a compiled template-value bridge as a string from another module. If the consumer
needs the original source text rather than processed loader output, import it separately with `?raw`.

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

For a **hybrid** build, set `compilationMode: 'hybrid'` and
`runtimeTemplates: ['src/runtime-panel.html']`, retaining the original runtime
configuration and no framework links. This selects a file, not a subtree:
the loader resolves nested imports against their own disposition. A selected
convention component can use an executable bindable setter that strict
emission cannot reproduce. The compiler and parser remain in the application;
an idle JIT island doesn't prove they were removed. Reports list the official
loader's `runtimeTemplates` separately from compiled artifacts. Selecting all
external templates can intentionally produce zero AOT artifacts.

Use component-class metadata for compiled callers. In particular don't rely
on the HTML loader adding a bindable, alias, capture, shadow DOM or containerless
setting, or on `conventions.defaultShadowOptions` in a mixed build. A compiled
template-value bridge is neither a registerable HTML definition nor a string.
Import the component class for registration and use a separate `?raw` import
for source text. See [eligibility and refusals](../aot/README.md#choosing-a-runtime-template).

### Watch and development

The same preset supports client production builds, `vite build --watch`,
`vite` and `vite preview` (see the [commands](PRIVATE-INSTALL.md)).
Use a **fresh** `aureliaAot(...)` call per concurrent Vite host. A provider can
be shared, but the official decorator plugin binds its filter to one root.
Close each watcher/server before reusing its preset. SSR, workers, non-client
compilation and development/watch with `frameworkLinks` are not supported.

Watch opens a fresh semantic session and discards the old module and receipt
claims on each build, including after a failure. The production watcher observes
compiler inputs (including selected resource scripts in `node_modules`),
convention companions, selected runtime styles and template assets.
For missing targets not yet observable by Rolldown, it watches the closest
parent and wakes the build via one private temporary file, removed on close.
A directory appearing or disappearing at that exact path also wakes the
build, since it can block a configuration or manifest lookup.

Keep the build's own output out of source discovery. For example, with
`build.outDir: 'shipping'` the next build must not watch the last bundle
and then report a stale input when Vite empties `shipping/`. The preset
identifies dedicated output directories inside the app, including
`rolldownOptions.output.dir` overrides. It doesn't treat a shared directory
(`emptyOutDir: false`) as disposable. Don't author code in a directory Vite
can empty. An explicit import can still make a generated file a dependency.

An error is **not** a new output: the previous files may still exist on disk.
Consume only completed builds. A receipt describes the graph and rendered
output at the preset's output hook; it isn't a transaction over disk writes or
a promise that later plugins will not mutate or reject that output. The preset
retires failed semantic, rendering, guard and receipt-callback evidence.
For one-shot framework linking, even a correctly prepared plan belongs to just
one build: partial use fails that build and withdraws its session.

During development, the compiler runs on the server. No endpoint exposes the
input inventory or calls a compiler API from the page. A changed compiler
input opens a new generation and invalidates generated modules and importers.
An analysis error keeps the previous page visible with a Vite error; fix the
source to reload. Deleting a watched project input identifies that file first
if reanalysis fails. Class, registration and structural template changes use a
page reload. Vite still owns its config restart, ordinary CSS changes and
independent self-accepting scripts. The generated development configuration
retains Aurelia's event-modifier handler even for plain listeners, which the
development runtime checks. Production still uses the proved registration
subset. Preview serves disk output without analysis.

The bounded state-preserving path is **static text** in a single external
root view, e.g. `<h1 id="heading">Hello</h1>` in the
[development fixture](../aot-assurance/fixtures/development). It needs a
unique id, an ordinary top-level native element with one literal text node
and no competing writer, plus an exact app with ordinary bindings. The
provider compares re-emitted code, unchanged source regions and other inputs.
Only when the contract still matches does the browser update both the cached
template and the mounted text nodes. The client checks root, controller, node
identity and previous text first; a stale client reloads instead. This does
not transfer component instances between definitions, replay lifecycle hooks
or promise general template HMR. Vite can also signal a path-specific HTML
refresh; that targets a direct document at that URL, not the application page.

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
