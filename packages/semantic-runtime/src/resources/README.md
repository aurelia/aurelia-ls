# Resource Recognition

See [../README.md](../README.md) for the folder-wide rebuild map and Atlas and auLink rule.

This folder is an Aurelia-semantic materialization layer over boot, kernel, inquiry, and static evaluation.

It recognizes source carriers that the Aurelia runtime turns into resources:

- decorators such as `@customElement(...)`
- static `$au` definitions on classes
- imperative `.define(...)` calls on resource definition kinds
- `AttributePattern.create(...)` syntax-resource carriers

The source-level pass expects an evaluated module environment. The project-level pass starts from boot admissions and
uses the shared `evaluation` project pass before running the same recognizers over each admitted TS/JS
module. Recognition should not grow its own import resolver. Local side-effect imports are still evaluator module
execution edges, so resource files reached through `import './resource'` should be evaluated and recognized even when
no value is imported. When static evaluation links additional local source
modules or assets, the project-level pass threads those linked admissions back into resource recognition so imported
HTML templates can keep precise template-file provenance instead of falling back to the component TypeScript span.

An HTML convention import such as `<import from="@release/card-kit">` may be the only edge to a package.
The convention preprocessor emits an ES namespace dependency (Aurelia's
`packages-tooling/__tests__/src/plugin-conventions/preprocess-html-template.spec.ts`). For an admitted paired
template, use the same evaluator host and package resolver as for script edges, checking the advertised ES runtime
target against the actual admitted source. Directly exported classes from a source-shipped JS entry can then
participate in ordinary resource recognition. A neighboring declaration, barrel, ambiguous condition or custom
registry is not proof of those registrations. This does not make the package an app entrypoint or editable source.
Reading only the default HTML export for an explicit `template` field consumes the markup string, not the
preprocessor's separate `dependencies` export. In that case the component must supply its own registrations.

For `import * as kit` in a script, `dependencies: [kit]` offers an **evaluated module object** to
`Container.register`. It does not import every declaration as a resource. Reuse registration dispatch, including
the precedence of a callable `register` export over recursive enumeration. The component projection spends
closed, reached calls against an isolated evaluator graph. Uncertain registry effects, a class local to the
registry or a mutation of a class's registration keys cannot borrow the declaration's original lookup. Retain the
module operand even when it supplies no keys so a compiler can verify the actual input. An explicit member like
`kit.ReleaseCard` offers the class instead: the module's `register` does not apply, but the class's own one does.

HTML import aliases follow a different path. The convention preprocessor wraps the namespace in
`aliasedResourcesRegistry`, whose `ModuleLoader` inspects metadata **per exported value**. A static `$au` class
without resource metadata retains its own keys and does not consume the main alias; the next metadata-bearing
resource still can. Only complete direct package namespaces carry an external source witness for compilation;
it corroborates the authored specifier, not an instruction to rewrite that specifier to a filesystem path.

In a mounted app the template dependency belongs to the importing component, even when it is the root:
`AppRoot` creates a child container and the controller registers definition dependencies there. Don't place
that template import in the shared parent lookup used by sibling components. Unmounted authoring-only templates
retain their intentionally broader discovery world; availability there is not proof of runtime registration.

External conventional/imported template text is read through the shared kernel `AuthoredSourceTextCache`, not through
resource-local filesystem helpers. Resource convergence needs decoded template metadata plus the original authored file
length/source address; later template diagnostics, overlays, and cursor inquiries should spend the same authored-text
boundary when they need raw source slices or offset conversion.
`resource-source-address.ts` owns resource convergence source spans and inline-template decoded-to-authored offset
mapping; keep that provenance substrate reusable instead of burying escaped-string coordinate logic inside a specific
definition field reader.
`ResourceRecognitionContextIndex` keeps source-local contexts for those graph-linked modules. Cross-module source nodes,
especially inherited bindable metadata, must be interpreted through the context that owns the node's source file so
imported decorator arguments and exact source spans use the right evaluator environment.
Source-address materialization should use only contexts admitted by this index. If a TypeChecker node is not owned by a
resource-recognition context, leave the source span absent or surface an open seam rather than re-resolving a file name
from the store and risking a span attached to the wrong project/source admission.
Convention-derived resources are transform output, not a consequence of class/file shape alone. The project pass spends
the shared `StaticProjectEvaluationPass` with tooling-config roots and bounded build-tool intrinsics. Source-local ambient declarations encountered there remain host boundaries rather than
collapsing to `undefined`. The resulting static Vite configuration proves `@aurelia/vite-plugin` convention preprocessing
for each matching source. Vite and plugin factory identity enters through the module evaluator's external-value resolver,
so local import/export forwarding does not collapse back to syntax matching. Include/exclude patterns are applied through the same
`@rollup/pluginutils/createFilter` implementation used by the framework plugin. Missing tooling or
`enableConventions: false` does not admit a convention resource. Dynamic plugin lists, options, or filters publish
`resource.open-convention-transform-admission` rather than producing confident definitions. Recognition provenance
retains the tooling transform and paired-template evidence; open admission seams spend evaluator boundary reason kinds,
and only evaluator-executed plugin calls can produce evidence or seams. A derived public name remains non-editable until
an authored name token exists. ESM imports/exports and CommonJS `require(...)`/`module.exports` spend the same evaluator
and admission path.

For webpack, the project reads an evaluated default root configuration or configuration factory, including CommonJS
exports. The `@aurelia/webpack-loader` must reach the component source and its paired HTML through `module.rules`.
Supported predicates include webpack string prefixes, non-stateful regexes, arrays and logical conditions on the
resource path. Parent rules constrain children and `oneOf` stops at its first matching branch. Unknown loader
options, custom loader resolution and conditions that require an issuer or request information cannot prove a match.
The checker can resolve `path.join` and absolute `path.resolve` calls, including CommonJS `__dirname` in a webpack
config. The string request for the default loader uses a CommonJS package edge from the root config, not the
component's TypeScript paths. Follow the loader's own preprocessor. A different root context, custom loader
resolution or custom pairing settings can put the transform outside this proof. When Vite and webpack both
configure the project, inferred conventions require agreement on reach and the class policy. Unverified webpack
policy cannot supply a private peer. Explicit build-provider admissions can establish the active invocation
independently. Custom CLI config paths and the Gulp, Parcel and ts-jest configuration carriers have no dedicated
admission reader.
An active build adapter may additionally declare its exact convention include/exclude reach and pattern-resolution
base for one app-analysis invocation. The materializer merges that addressless external configuration evidence with
authored tooling-config evidence, while app cache and incumbent identity retain the declaration as part of analysis
currentness. This is a provider fact, not inferred source truth: semantic-runtime does not enable conventions merely
because source names and file pairs happen to match.

The paired-element transform can also append classes from the same source to the HTML module's dependencies.
Convergence joins the recognized class targets in source order. The classes are local to that component, not
global registrations or additional imports of its own carrier. An active transform can declare
`exportedClassesOnly` (the paired post-RC preview); the RC.2 plugin also transforms private classes.
An explicit dependency on a private class cannot create skipped convention metadata. Authored decorators
and static definitions remain independent. This distinction belongs to convention admission and its cache identity.

For Vite, spend the selected official factory's import (including a local helper), its own
`@aurelia/plugin-conventions` edge and the shared release rules. A command-specific asset review can show
a build-only effect without publishing an inferred component for every invocation. An explicit development
target can select different rules but cannot supply a missing transform. Dormant calls and uncertain lists
are not evidence for a version-specific site. Global or sticky RegExp filters depend on the plugin's call
order and leave admission open. The adapter's explicit invocation remains independent of the editor profile.

The official preprocessor searches sorted template extensions for a base before trying a `-view` override.
A `.haml` file can therefore beat its `.html` sibling, and even a later extension on the override can
displace the base. These are captured file-existence inputs, not evidence that an unmodeled compiler can
compile those formats. The Vite asset review follows relative HTML imports and requires from selected
templates, once per command, not all admitted HTML. A failed asset transform emits no nested imports.
The command's script transform can still rewrite an explicit HTML import when conventions are disabled.

Two paired-element decisions come from `plugin-conventions/src/preprocess-resource.ts` and its
framework tests in `packages-tooling/__tests__/src/plugin-conventions/preprocess-resource.spec.ts`:

- Before #2450, incidental `$au` text anywhere in the class statement could select the static
  transform without a static property to rewrite. RC.2 checks the actual class member instead.
  Keep the class's own metadata even when convention-only template pairing fails.
- In the pinned master profile (#2455), a private paired component is rejected; a private peer
  is skipped, **not** itself a build error. Local named exports (including aliases) and default
  assignments count. A decorator or static definition survives even when the transform stops
  appending its class to the paired component's dependencies. A version report compares those
  sites at the authored class names; it does not assert global registration or template usage.

For a transformed non-element suffix, distinguish what the plugin sees from what the decorator resolves to.
Its syntax pass recognizes direct decorator names. In the absence of one it prepends a resource decorator,
even over a static `$au` or an aliased import such as `@attr(...)`. The prepended decorator initializes last;
the authored definition stays as superseded evidence. A resource alias itself is read by framework identity,
not inferred from the local import name `alias`.
For a complete compiled HTML definition, the official conventions transform still attaches the classes once.

Generic expression and value reads belong in `evaluation`; resource field readers should only interpret Aurelia
definition fields such as `type`, `name`, `aliases`, `pattern`, and `symbols`.
`resource-definition-source.ts` is the product-free companion for source
generation of Aurelia definition metadata. Source-producing surfaces such as
app-builder should spend it for properties such as `dependencies: [...]`
instead of formatting resource metadata beside template or app-builder code.

Some resource carriers are produced by evaluated factory calls rather than direct module-level class syntax. For
example, a package can export several constants whose initializers call a factory that declares and returns a decorated
class with a resource name supplied by a function parameter. Resource recognition has an evaluated-class-binding lane
for those cases: the source-level class pass does not claim nested factory-local classes as standalone resources, while
the evaluated binding pass reads the returned class value with its captured evaluator environment and uses the exported
binding as the public target. This keeps factory resources visible without inventing plugin-specific recognition rules.

The output is deliberately before scope admission, DI/configuration reachability, inherited metadata merging, and
template/compiler lowering. Recognition observations pair a source carrier with a definition header. Headers are
carrier-level summaries: kind, target, public name, aliases, or syntax patterns. A header does not mean the resource
is available in a container, visible to a template, merged with inherited metadata, or lowered into rendering
instructions. Decorators, static `$au`, and imperative `.define(...)` calls keep separate carrier observations, but
they share the same named-definition field reader for `name`, `aliases`, header creation, and carrier-owned open seams.
Do not reintroduce carrier-local name/alias parsing unless a framework carrier genuinely diverges from the shared
runtime definition shape.
Carrier identity is not declaration identity. When a TypeScript target is provable, target publication resolves the
Program-owned alias-normalized symbol and reuses the canonical declaration-source identity. Distinct decorators,
static metadata, and define calls can therefore retain separate source observations and products while joining on one
declaration. `ResourceDefinitionIndex.lookupByTypeScriptDeclaration(...)` is the shared declaration-to-definition join;
consumers must not fall back to global local-name matching. Checker type-shape identity remains an owned type projection
and must not be used as declaration equality.

Definition models sit beyond headers. Recognition observations are the AST-bearing layer; definition models use
kernel handles, scalar fields, entry-level source handles, and field provenance rather than retaining TypeScript
nodes. `BindableDefinition` and `WatchDefinition` mirror runtime metadata records. Definition contribution records
capture typed field contributions from headers, definition objects, static properties, annotations, metadata, syntax
factories, and conventions.
Convergence preserves the carrier mechanism through the shared resource-kind ontology: decorator carriers become
annotation contributions, static `$au` carriers become type-static-property contributions, define/object carriers
become definition-object contributions, and current convention carriers stay convention contributions. Named resources
share that mapping through `named-resource-kind.ts` / `resource-kind.ts`; attribute patterns keep their own syntax
mapping because `AttributePattern.create(...)` is a parser-pattern factory and should remain a create-call contribution.
Do not collapse these back into generic headers; resource queries and future generation policy need the distinction.
`CustomElementDefinition`, `CustomAttributeDefinition`, `ValueConverterDefinition`, `BindingBehaviorDefinition`,
`BindingCommandDefinition`, and `AttributePatternDefinition` are fully formed metadata definitions before DI admission
or template compilation. Template controllers currently converge through the custom-attribute shape with
`isTemplateController: true`, while retaining distinct author-facing taxonomy and query projection. Framework
registration identity still uses the custom-attribute key space; use `registrationResourceKindFor(...)` for joins
that mirror runtime lookup. Convergence is the operation that turns headers and source metadata into full definitions; it is recorded through
materialization/provenance rather than being baked into the product name.
The project result then selects framework-effective definitions by registration kind, canonical target declaration,
carrier precedence, and execution order. `definitionSelections` retains the superseded carrier definitions beside the
effective definition, while `readDefinitions()` exposes only the active set to configuration, DI, compiler-world, and
query consumers. Do not reconstruct precedence in an answer or discard the losing carrier products; they remain the
source/provenance evidence for why the selected definition won.

Framework-owned built-ins enter the resource layer as resource headers. `built-in-resources.ts` records the runtime-html,
i18n, state, router, and validation-html default resource catalogs as concrete, runtime-linked model classes so compiler worlds can see
built-in template controllers, custom attributes/elements, value converters, and binding behaviors without pretending
they came from user source. The built-in catalog materializer also emits full definition products for built-ins whose
runtime metadata is static enough to model directly. That convergence pressure comes from template compilation:
headers remain admission/lookup facts, while full definitions carry bindables and compiler-consumable metadata.
`built-in-resource-catalog-materializer.ts` owns catalog grouping, catalog products, source records, configured catalog
selections, and the per-resource publication handoff. Its per-resource publisher owns individual header/full-definition
products, declaration/alias/convergence claims, and resource materialization records.
`built-in-resource-definition-materializer.ts` owns framework full-definition construction, including built-in bindable
metadata and resource-definition constructors. Keep those boundaries intact so catalog admission does not absorb
per-resource claim publication or the whole framework metadata model again.
`built-in-resource-bindables.ts` owns the shared framework-owned bindable facts
for built-in resources such as `au-compose`, `au-slot`, router resources, and
validation-html resources. Use that table from framework full-definition
materialization and source-generation support instead of re-declaring bindable
names beside each consumer.
When a current TypeScript program is available, built-in full definitions also project their framework target class
through the app's checker by resolving the owning Aurelia package export. This keeps controller, observer, and
data-flow rows tied to the same type universe as user source. Explicit internal source fallbacks should stay rare and
documented; the current examples are runtime-html `Show` and `AuSlot`, which are registered in framework resource
catalogs but are not reliably exported as value targets from the package entrypoint used by the current checker epoch.
Resource target type projection is lazy over members: the definition keeps the checker carrier and type reference, while
member enumeration is left to expression access, diagnostics, completions, or authoring answers that actually need a
member surface. Do not make resource recognition eager just to satisfy a later answer; that later answer should spend
the relevant inquiry/query-claim budget.
Validation-html catalog admission currently models the default `validate` binding behavior, `validation-errors` custom
attribute, and `validation-container` custom element. The built-in full-definition materializer mirrors
`validation-errors` with `controller` plus two-way default `errors` bindables, and mirrors `validation-container` with
`controller` and `errors` bindables, so validation error presentation lowers through the same controller-view-model
target access, value-channel, and data-flow machinery as user custom attributes/elements. Configuration options that
disable subscriber resources or replace the container template are a later customization frontier; default catalog
admission should stay visibly grounded in `ValidationHtmlConfiguration` rather than a local app heuristic.

Recognizer classes stay kernel-free. The kernel boundary is the emitter: each observation records direct evidence
and provenance, each closed definition header becomes a `resource.definition-header` product, and each observation gets
a materialization record that points at produced products, declaration claims, and open seams. That keeps recognition
cheap to evolve while still giving inquiry a durable graph.
`resource-recognition-kernel-emitter.ts` owns observation framing, source records, header products, materialization
records, product-detail registration, and the batch commit. `resource-recognition-publication.ts` owns target/source
identity handoff, TypeChecker-backed target type projection, resource identities, aliases, attribute-pattern identities,
and recognition open-seam publication. Keep those support records out of carrier recognition and convergence so headers
remain the narrow bridge between AST observations and full definition models.
The emitter stages nested checker declaration projections, observation records, definition-header details, and their
source/provenance records into one strict first-publication closure before touching the store. This is atomic admission,
not an independent resource-generation authority; later same-runtime replacement belongs to the configuration/resource
lifecycle gate rather than a second manifest hidden inside recognition.

Emitter results return typed definition-header handles for downstream materializers. The converger consumes
those handles plus the AST-bearing observations and emits `resource.definition` products with field provenance and
`resource.converges-to-definition` claims. The convergence path closes runtime defaults, resource keys,
aliases, simple static bindables, inherited bindable metadata, template-controller flags, capture/template shape, and
thin resource definitions. Bindable convergence mirrors the framework's `Bindable.getAll(Type)` rule: decorator
metadata walks the class prototype chain from base to derived, while `Type.bindables` behaves like a static property
lookup and therefore uses the nearest static `bindables` member in the constructor chain.

The explicit freeze profile isolates inherited metadata (#2612, #2577). A declared base input is not the same
as an extra input on a shallow copy of that type's definition. For legacy shared metadata, only earlier direct
siblings with a proved declaration order in one module can supply an accidental input. A contribution from such
a sibling is not edit authority. A shared key must not be renamed for just one of several independent declarations.
Controller content observers are keyed by field, not by selector: a derived `@slotted` can replace an inherited
`@children` on the same field. Query validation follows the selected hook back to its declaring source. Watch
decorators are instead additive, and the legacy first-construction dependency remains open.

Other resource fields should
not inherit unless the framework source shows the same exception. Inherited bindable decorators and inherited static
`bindables` entries must use the source-local recognition context for the class or member that declared them, not the
subclass context currently being converged. Bindable definitions preserve exact source addresses for authored metadata
fields (`name`, `attribute`, `callback`, `mode`, and `set`) and separately retain TypeChecker-backed property and callback
targets when the owner type proves them. Metadata provenance explains how a bindable was configured; the property target
names the TypeScript symbol that template expressions and default-derived attributes address. References and rename spend
both surfaces, while go-to-definition prefers the backing property implementation. Do not collapse a static/definition
metadata token into the property source or rediscover that relation in an IDE lane. Member `@bindable(...)` still contributes the
property as bindable when its optional config object stays open; checker-visible `set` properties become open setter
metadata, and the unresolved config fields remain visible as seams instead of erasing the bindable. Known primitive,
nullish, and string member-decorator arguments follow the framework's property-decorator default-config path rather
than becoming open seams; only unknown or object-like values that may carry runtime properties stay open.
Class-level `@bindable(...)` has a separate read epoch because runtime-html treats the overload as a named-property
declaration path: a string or object with a static string `name` can close to a bindable, while bare, nullish, or
name-less configurations produce the framework-backed class-decorator configuration issues instead of creating a
silent open seam. Dependency
convergence first trusts evaluator-closed class/function values, then uses the TypeChecker as a fallback for identifier
dependencies that are checker-visible constructable/callable values. Registry dependencies stay separate from visible
resources: `cssModules(...)`, `shadowCSS(...)`, `@children`, and `@slotted` are modeled as component child-container
registry effects rather than resource-scope entries. `compiler-hook-registry.ts` additionally grounds exact
`TemplateCompilerHooks.define(...)` calls and both `@templateCompilerHooks` decorator forms from their owning
framework symbols, including local-barrel reexports and inherited registrable metadata on a subclass constructor.
Lexically shadowed import names do not acquire framework authority. Those dependencies retain the hook target
independently from the registry key. `cssModules(...)`
remains a distinct built-in compiler-hook producer because its registry installs both `ICssClassMapping` and a
compiling hook; it must not collapse into an ordinary resource or a generic custom hook. Its dependency reference
retains post-spread runtime argument order, exact known string mappings per argument, and independent open
membership/order axes. Local `.module.css` imports deliberately remain open mapping inputs: static evaluation owns the
authored stylesheet string, while the eventual hashed class map belongs to the selected build transform. Component
world construction must fold every ordered `cssModules(...)` registry input into the one shared mapping object captured
by all of that leaf container's generated hooks; attaching one isolated map to each hook would not match the runtime.
Checker-proven values whose
runtime/static side exposes a callable `register` member retain an `opaque-registry` dependency plus an explicit dependency-entry
open seam rather than being guessed as resources or hooks. Registry dependencies preserve authored multiplicity and
order across metadata lanes because repeated registry entries repeat their registration effects; only ordinary
resource references use dependency-key deduplication. Watch convergence now closes class/method
`@watch(...)` decorators, static `watches`, and custom-element definition-object `watches` when their expression,
callback, and flush metadata reduce to static runtime metadata. Custom attributes and template controllers intentionally
ignore definition-object `watches`, matching the current runtime-html creation path that only merges decorator metadata
and `Type.watches` for that resource family. Runtime watcher/controller execution is still observation/lifecycle work;
definition convergence should only model the metadata Aurelia stores on resource definitions.
Class-level resource metadata annotations have their own reader in `resource-metadata-annotations.ts`. It models the
shared `@alias(...)` annotation lane for named resources plus custom-element annotations for `@containerless`,
`@useShadowDOM(...)`, `@capture(...)`, and member-level registry dependencies from `@children` / `@slotted`. These
annotations sit in the same priority position as the framework metadata helpers: annotation metadata comes before
definition-object fields, and static class fields remain own-type
fallbacks unless the framework source names an inheritance exception. If an annotation exists but cannot close to a
static fact, convergence should surface an open seam rather than erasing the decorator or inventing a default.
Function-valued custom-element `capture` metadata preserves three deliberately separated carriers: a durable
source-backed target reference for resource identity/provenance, a stable callable slot in the converged definition,
and a candidate-local `StaticCallableTarget` in resource-recognition execution bindings. Both definition-object and
`@capture(...)` forms use the same boundary. Compiler worlds receive the current binding sidecar under evaluation
generation authority; durable definition comparison spends only the slot, never an evaluator value. This keeps kernel
products serializable and prevents obsolete closure graphs from becoming resource identity.
Custom-element `processContent` uses the same slot/binding separation. Its candidate target retains the resource Type
as `this`, as the compiler calls the hook with `elDef.Type` regardless of whether the function came from definition
metadata, a static member, or a decorator. Evaluator-owned static member lookup preserves inherited methods and static
function properties. Static method annotations precede class decorator initializers; class annotations override them,
and outer class decorators run last. A definition field of `undefined` falls through to the Type hook.
Element-resource reads retain the callable slot as part of the definition fingerprint; they do not execute the hook or
promote a snapshot result into compilation authority. The browser compiler executes the retained callable at its reached
site, with compiler-owned DOM references, closed synchronous effects, and stable captured-input admission. It preserves
the compiler's strict `result !== false` distinction: `undefined`, `null`, and zero permit child compilation.
Unsupported operations or mutable captured inputs produce an explicit unsupported frontier; ordinary exceptions remain
abrupt. Source callable references retain their
admitted declaration address even for ordinary static methods and inline functions without a processContent decorator.
`resource-definition-converger.ts` owns convergence orchestration, product publication, aliases, open seams, and the
custom-element definition assembly path. `CustomElementConvergenceFrame` is the per-definition read epoch for custom
element metadata; it owns the shared local-key prefix, annotation priority, bindable/watch/template/dependency reads,
and issue aggregation before the converger publishes the final definition product. Shared source-field/decorator/open-seam helpers live in
`resource-convergence-support.ts`; bindable metadata policy lives in `bindable-convergence.ts`; watcher metadata policy
lives in `watch-convergence.ts`; resource annotation policy lives in `resource-metadata-annotations.ts`. Keep these
files aligned with runtime-html concepts rather than regrouping them by local call graph convenience.

Custom-element templates separately retain their runtime module role: `template-value` for an exact imported scalar,
`definition-module` for a convention-generated view namespace, `inline-value`, `local-template`, `none`, or `open`.
This is not markup provenance—the template address still owns that—and it must not be inferred later from carrier kind
or the outer definition expression. Selection follows the build/runtime composition shape: a non-undefined authored
definition field wins, a view paired by an evidenced convention transform precedes `Type.template`, explicit null is terminal, and explicit
undefined falls through without reviving an overwritten paired view. Imported-template reads retain evaluator pressure
instead of laundering a known import through an unknown spread. The detached source attachment carries the role so
build consumers can distinguish a full view-definition module from a template-value import.

The broader convention view-definition overlay remains separate work: HTML metadata can also contribute dependencies,
aliases, bindables, capture, containerless, and shadow options, and static `$au` applies field replacement rather than
one generic dependency merge. Do not treat the template module role as proof that those other fields are complete.

Known resource-metadata failures are products too. `ResourceIssue` rows are for cases where the framework source shows
an exact error path and static convergence or registration spending can prove it. Resource convergence currently owns malformed bindable
decorator metadata (`AUR0227`, `AUR0228`, `AUR0229`), malformed `@processContent(...)` hooks (`AUR0766`),
invalid `@children(...)` query selectors (`AUR9989`), non-field `@slotted(...)` usage (`AUR9990`),
`@watch(null, ...)` (`AUR0772`), invalid class-level watch callbacks (`AUR0773`), method-decorator misuse
(`AUR0774`), and controller watcher callback lookup failure (`AUR0506`). The sibling
`children_decorator_invalid_usage` code is dormant in current framework source and remains unclaimed. It also claims the definition-side cause of
`controller_no_shadow_on_containerless` (`AUR0501`) when a custom element is statically both containerless and
shadow/slot-backed; the framework throws during controller hydration, but the author-owned cause is the resource
definition. Keep these as resource issue products with exact framework-code authority rather than open seams or
API-local diagnostics. DI registration spending also publishes resource issues for runtime-html duplicate resource
definition registration warnings: custom elements (`AUR0153`), custom attributes (`AUR0154`), value converters
(`AUR0155`), and binding behaviors (`AUR0156`). Those are resource-registration warnings, not kernel
`resource_already_exists` (`AUR0007`) DI issues; the kernel path is reserved for static `$au` resource registration and
resolver publication conflicts. Direct runtime-html resource API calls are a third resource issue lane:
`CustomElementDefinition.create(...)` with only a string name maps to `element_only_name` (`AUR0761`), and
project-local `getDefinition(...)` calls on classes with no matching recognized resource definition map to
`element_def_not_found` (`AUR0760`), `attribute_def_not_found` (`AUR0759`), `value_converter_def_not_found`
(`AUR0152`), or `binding_behavior_def_not_found` (`AUR0151`). The direct API scanner carries each boot-admitted
source-file address into the issue site and publishes exact call spans through `sourceSpanAddressForSite(...)`; do not
fall back to filename lookup for scanner-owned source diagnostics. By contrast, metadata that is visible but not safely
materialized yet remains an open seam, including dependencies, pre-lowered instructions, surrogates, and watcher values
whose expression/callback/flush shape does not close statically.

`product-details.ts` declares the typed detail slots that hydrate resource definition headers, built-in catalogs,
configured catalog selections, and full definitions from product handles. This keeps resource inquiry and tooling
expansion from treating headers, definitions, or framework catalogs as generic payloads while still letting materializers
consume rich current-run metadata.
`ResourceDefinitionIndex` indexes converged resource definitions by target/product identity, module/local name, primary
resource name, alias names, and dependency references. String routeables, compiler-world resource lookup, and
template/resource completions should ask this index rather than rebuilding name maps in each consumer; ambiguous name
hits stay unresolved until the owning scope model can disambiguate them. For router string routeables, the index exposes
custom-element-only lookup plus dependency-scoped custom-element lookup so a parent component's `dependencies` array can
disambiguate same-named resources without making the router maintain its own resource map.
TypeScript expression lookup remaps evaluator/source AST nodes into the current Program, resolves import aliases to the
declaration, and then spends the declaration source file's module key plus local name. Consumers must not interpret an
imported identifier as though its declaration belonged to the consuming module, or build a second symbol-to-resource map.
Configuration registration enrichment spends this authored-expression lookup before evaluator-derived carrier/value
fallbacks. That ordering is required for values such as `const Card = CustomElement.define(...)`: resource recognition
owns the definition, while the authored `register(Card)` expression supplies the declaration join that an evaluator
object alone cannot honestly reconstruct.

Open seams are part of the product here. A carrier with an open kind, name, alias, pattern, or target should still
produce kernel pressure rather than disappearing or pretending to be complete.

Watchpoints:

- Binding commands are name-addressable syntax resources and still fit ordinary resource identities. Attribute
  patterns are parser-pattern resources and use a dedicated identity that keeps both `pattern` and `symbols`.
  `AttributePatternDefinitionEntry` mirrors the framework pattern record, while `AttributePatternDefinition` models
  the registered target plus its pattern entries.
- `auLink` belongs on definition models rather than stateless recognizer classes or recognition headers.
- Contribution envelopes are provisional. They intentionally keep convergence policy out of recognition, but should
  be tightened once real convergers reveal whether fields want per-origin variants, per-field patches, or
  another shape.
- Resource vocabulary uses explicit kernel slots for claim predicates, seam kinds, and product kinds. Keep new
  entries small and source-grounded; if a name starts representing answer policy, ranking, or consumer usefulness, it
  belongs in inquiry rather than resource vocabulary.
- Built-in resource catalogs and userland recognition now both have a route to full definitions. Do not let consumers
  infer metadata directly from headers; compiler-world visibility should prefer full definitions when convergence
  produced them and treat header-only rows as visibly incomplete.
- Resource open seams carry product-owned `KernelVocabulary.Resource.*` seam keys directly. Do not add a second local
  open-kind enum unless a future materializer needs a genuinely different, non-durable taxonomy.
- Product-level provenance is in place and definition models now expose field-level provenance slots. Convergence
  materializers must populate those slots when a field's source matters for rename, refactor, explanation, or ambiguity
  handling instead of flattening everything to the carrier observation.
