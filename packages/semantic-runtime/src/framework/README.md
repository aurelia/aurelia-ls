# Framework Products

This area owns semantic-runtime facts that are framework-shaped but not tied to one plugin domain. It is the home for
cross-domain framework capability and source-service API truth.

## Installed packages and active rules

The [editing profiles](../../../../docs/framework-versions.md) use the version at the importing package, not the
highest version in the workspace. `FrameworkPackageGraph` retains the direct import's resolution mode, physical
manifest and candidate JavaScript entry. A single file can both import and require the same package. Follow the
occurrence that supplied `StandardConfiguration`, then resolve the compiler from the selected implementation.
Only identical downstream probes in the same capture can share a result. The detached compiler handoff still
checks the selected compiler packages against its separate build contract.

An application `paths` mapping can make the checker and a second JS lookup agree on the wrong file. Contrast
those candidates with a bare lookup in the same mode, without the application's mapping. A disagreement
(`tsRemap`) leaves the affected installed reading open; neither resolver is assumed to be the bundler. For
Vite `resolve.dedupe`, use the exported command configuration and contrast the importer's target with a
lookup from the admitted root. A link can preserve the file but move the next lookup. For each admitted
Vite command, carry the logical or physical JavaScript importer through the dependency chain, retaining
the importer’s `require` or `import` mode. A different compiler can invalidate a held rename even though
the facade and runtime bytes are unchanged. Conversely, [two links to one runtime](../../test/framework-versions-linked-batch.test.ts)
can create separate observer queues. A provider and the renderer must agree on the runtime instance
before the review can connect the provider's batch to the template's reader. See [resolver tests](../../test/framework-versions-edges.test.ts),
[command controls](../../test/framework-vite-remap.test.ts) and [installer history](../../test/framework-link-history.test.ts).

Convention rules come from the Vite factory admitted for both build and serve and its own conventions dependency.
Follow the admitted import or CommonJS call, including an inline `require(...).default()`. Build and serve may use
different aliases of the same pair; sharing a version does not make different conditional entries the same provider.
The rules apply only to files the transform reaches. An unused plugin import cannot complete or override that pair.

The published census tests the label an importer saw. The historical freeze and subsequent candidate
have separate ledgers. A shared file cannot identify either one. For example, both use the same
template compiler but their runtime-html implementations differ. A spelling-dependent edit needs
the selecting runtime as well as the shared compiler. [These tests](../../test/framework-build-identity.test.ts)
exercise both directions, including changes to only the alternate entry.

An active full preview is checked against its own ledger. With no such active selection, a JS entry
unique to one preview prompts a comparison against it, not activation. A mixed installation can have
differences from **both** references. Restoring an RC.2 declaration may repair agreement with the
published release while breaking agreement with the active preview. A proposed comparison alone changes
neither the installation evidence nor edit authority.

Follow the importing facade's own declaration path even if TypeScript redirects its syntax to a different
package with the same ID. A changed leaf can contradict its unchanged barrel. Shape-aware observations check
the actual declaration at the use site; other type claims stay open on conflicting file evidence. A type-only
import cannot select the runtime. An explicit profile can model the other spelling of a binding without
authorizing a rename: that decision also needs the app's compiler, the compiler's kernel and the selecting
facade/runtime, including alternate entries and real paths. A symlink can change where an unchanged JS file
imports its dependencies. Check the [ordinary edit receipt](../../test/framework-owner-authority.test.ts)
before asking for any version comparison.

Inline `import('…').Type` queries and re-exports retain their own resolution modes. Missing type-only demands
keep coverage open but are counted separately from runtime imports. When comparing equal-version copies,
a checker symbol from one copy cannot stand in for contradictory declaration files in the other.
[Consumer checks](../../test/framework-declaration-consumer.test.ts) locate operations, not just package names:
reads and writes of `PropertyBinding.ast`, exact optional `linkTarget` crossings, public-only `Repeat`
doubles, the `isSymbol` type predicate, low-level route matches and inferred router exports. For libraries,
test emitted declarations in a second project. A successful producer type check is not an emit test,
and `skipLibCheck` can hide errors in the downstream package.

Installed router rules stay open until DI identifies the registration. The project report uses the router's
per-root registration checks and requires a common release across registered roots and their runtimes. Independent
apps can have separate coherent installations. A decorator-only import is not another registration.

Multiple physical manifests for one package are worth checking, not proof that the app loads two copies.
Conversely a bundler can emit the same bytes from one manifest as distinct modules with different DI keys.
Only the delivery graph can address that question. Neither equal versions nor equal paths establish runtime identity.
The [compiler key check](../../test/framework-compiler-key.test.ts) follows a direct import or a value re-export
from `aurelia` independently of the compiler registered by `runtime-html`. At a directly owned
`app.container.get(ITemplateCompiler)` or `IExpressionParser` lookup, compare the [candidate module IDs](module-instances.ts)
**within the same command**. With Vite preserving links, two paths to one file can create different interface
objects. With root deduplication, two paths seen by the checker can instead converge. A split is a reason to
check loaded modules and explicit providers, not a confirmed missing provider or a change to compiler selection.

## Service roots and capability demand

`framework.service-root` answers "why can this source receiver or expression be treated as an Aurelia framework service
or container root?" It carries a categorical basis, stable source identity, canonical DI-key identity, proof source,
owner handles, provenance, and post-DI-world claims such as root-to-DI-key, root-to-owning-root, and
`framework.container-root-denotes-container` edges.

`framework.capability-demand` answers "what registered framework capability does this authored use require, and is that
capability admitted in the app world?" Template syntax/resources and source service APIs should share this demand shape
when they have the same authored-use plus admission plus availability relation. Source service API demands use a
four-state admission lattice: `admitted` means a provider was proven on the consulting container chain;
`admitted-chain-unproven` means a provider exists in the world but the demand's consulting container could not be
mapped; `admission-unknown` means same-chain registration-hiding seams or an unmapped consulting container block
accusation without provider proof; and `not-admitted` is the only state that should emit
`framework-capability-not-registered`. Known sibling/off-chain providers are not admission evidence for a mapped
consulting container.

Template syntax/resource demands spend the same consulting-container admission boundary, but can also be
`configured-out`: the owning plugin/configuration is admitted while a closed option excludes the particular alias,
resource, or syntax surface. Keep the evidence planes separate. `admissionSourceAddressHandles` identify exact
registration values visible to the consulting world, `configurationSourceAddressHandles` identify exact option values
that excluded a surface, and `packageEvidence` says only whether an implementation is locally available. None is a
substitute for another. Catalog variants change effective membership while retaining canonical resource/syntax member
identity; do not republish variant-local copies and then join consumers by names. Variant local keys must encode both
configuration state and authored values through the shared local-key vocabulary so open recovery state cannot collide
with a closed value that happens to use the same spelling.
An open configuration is neither admitted membership nor exclusion. Compiler catalogs may retain conservative recovery
members so later analysis remains useful, but `FrameworkCapabilityDemand` must report `admission-unknown`, retain the
configuration contribution's materialization open seams in `blockingOpenSeamHandles`, and withhold accusatory
diagnostics. A default-looking recovery catalog is not proof that the host-dependent option kept the framework default.

Template capability demand identity includes both the resource definition and the
`TemplateResourceCompilationEmission.analysisContextProductHandle`. A component definition may be compiled under
multiple app-root compiler worlds with different admissions; queries and repairs must not collapse those cohorts.
Resource ownership comes from the actual resolver-selected visible definition and its built-in catalog header. Known
plugin names are an unresolved-resource fallback only, never authority over an app-owned resource with the same name.

Attribute-pattern selection must retain both actual and counterfactual framework truth when necessary. An admitted
generic pattern can be the compiler's actual winner while a more-specific known plugin pattern would have won if its
capability were registered or configured in. The demand lane records that missing/configured-out capability without
pretending the plugin command executed. Exact demand-to-application claims let diagnostic presentation group consequent
unresolved-resource rows while preserving every raw diagnostic fact.

Consulting-container proof spends typed producer results rather than reconstructing their generic records: spent AppTask
rows retain the receiving container, activation-backed roots map through current resource/compiler worlds, and
`container.get(...)` roots recurse through their owning container-root product. A direct source container root joins to
the exact `DI.createContainer()` product through service-root enrichment and the corresponding
`framework.container-root-denotes-container` claim; ambiguous source spans prove nothing. Provider visibility comes from
the exact `Container` frames and resolver/resource slots in the current DI/runtime world, never from world-global
presence. Registration-hiding seams retain their admission/container loci; unknown loci remain conservatively
unconstrained. A `DiRegistrationOpenSeamScope` is already typed application evidence and remains registration-hiding
regardless of whether the retained seam kind is owned by DI, registration, or evaluation. Only raw configuration seams
need kind-based filtering before they can block a capability demand.

Keep recognizers pure where possible, but do not let shared positive facts stay as projection-local state. If a fact is
consumed by more than one domain, or justifies a framework-coded positive diagnostic, promote it into a kernel product,
claim, or open seam with source/provenance in the same pass.
