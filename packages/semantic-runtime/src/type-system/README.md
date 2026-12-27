# Type System Substrate

See [../README.md](../README.md) for the folder-wide rebuild map and Atlas and auLink rule.

The type-system substrate projects TypeScript checker facts and synthetic expression/template shapes into product-owned
handles and hot details. It exists beside static evaluation, not below it: evaluation answers what
source/module/configuration values can be interpreted, while this layer answers what static shape is visible at a
source, value, expression, or template-local slot.

## Responsibilities

- Preserve current TypeChecker type/member surfaces for template and expression inquiry.
- Build one TypeScript Program/checker epoch over the same parsed source files used by static evaluation.
- Read ordinary TypeScript project diagnostics from that same Program/tsconfig epoch, including config read/parse/option
  diagnostics, so API/MCP repair surfaces do not shell out to `tsc` or construct a second checker path.
- Keep ordinary project diagnostics distinct from LanguageService suggestion/code-action diagnostics. The current public
  surface is intentionally `tsc --noEmit`-shaped correctness pressure; quick fixes, suggestion diagnostics, and
  organize-import style actions belong in a future LSP/code-action layer.
- Preserve locus cost: project-wide diagnostic inquiries can spend and cache all project Program diagnostics, but a
  source-file inquiry should read only that Program source or owning config file instead of paying for every app file.
- Remap evaluator/source-discovery AST nodes to their Program-owned counterparts before calling TypeScript checker APIs.
- Use `TypeSystemProject.readProgramTypeAtLocation(...)`, `readProgramTypeFromTypeNode(...)`,
  `readProgramSymbolAtLocation(...)`, `readProgramAliasedSymbolAtLocation(...)`,
  `readProgramRelatedMemberFamilyByHostPath(...)`, or
  `readProgramTypeOfSymbolAtLocation(...)` when a caller needs TypeChecker facts for a node that may have come from
  evaluation, source discovery, or semantic materialization rather than the Program AST.
- Keep the checker epoch project-local: use the booted project root's `tsconfig.json` when present, otherwise fall back
  to Aurelia-app-shaped defaults instead of inheriting the semantic-runtime package's own build config.
- Materialize type-shape product envelopes with identities, provenance, and typed details.
- Keep checker type members as hot details owned by a type-shape/member-surface projection unless a future product
  needs durable member graph semantics.
- Key product-owned synthetic members by the owning type-shape product and semantic member name. Caller-local projection
  seeds may select or hydrate an owner shape, but must not mint duplicate child identities for that same owner.
- Materialize declaration source spans for checker-backed members, including Program files that were not boot-admitted
  as app sources, so definition and explicit explanation/navigation targets can point at TypeScript declaration truth
  instead of only the owning type.
- Allow hot product details to retain `ts.TypeChecker`, `ts.Type`, `ts.Symbol`, and declaration carriers when that
  avoids lossy re-resolution.
- Keep type references cheap enough for scope slots, resource definitions, and future parser frontiers to point at.
- Preserve resource target instance types so custom-element and controller scopes can project userland view-model
  members through the TypeChecker.
- Make member completion after expression frontiers consume checker-projected members rather than guessing from names.
- Resolve completed Aurelia expression AST targets against binding-scope and TypeChecker products when a caller needs
  the owner type for member completion or navigation.
- Synthesize type-shape products for expression/runtime constructs that produce real member surfaces without retaining
  checker-owned objects, such as object literals, array literals, and template locals.
- Preserve call and construct result references on type-shape products so synthetic expression shapes can participate in
  the same call-return path as TypeChecker-backed function and constructor types.
- Project call and construct signatures through a named call projector so overload arity, argument assignability, and
  value-converter `toView(value, ...args)` semantics are not buried in the evaluator switch.
- Treat `CheckerTypeShape.callReturnType` / `constructReturnType` as a synthetic-shape shortcut only when no retained
  checker carrier exists. Checker-backed function and constructor calls must pass through `CheckerExpressionCallProjector`
  so overload arity, argument-sensitive inference, and tagged-template runtime arity stay coherent.
- Use `checker-signature-parameters.ts` when a non-expression Aurelia lifecycle handoff needs checker call semantics
  without constructing a fake expression call. ListenerBinding handler references and au-compose `activate(model)`
  both need runtime-argument overload narrowing, and matcher bindings need their two-value comparison call shape;
  none of these should read `getCallSignatures()[0]` or trust `CheckerTypeShape.callReturnType` for checker-backed
  callable values.
- Use the same signature substrate for non-call-site constructor semantics. `instanceof` narrowing and runtime target
  instance projection should use the union of construct-signature return types, matching TypeScript's narrowing lane,
  while authored `new ...(...)` expressions stay in `CheckerExpressionCallProjector` so argument-sensitive overload
  selection remains call-site-shaped.
- Keep call-argument and callback-parameter context related but distinct. A positional callback parameter receives the
  value at one runtime argument position, while a callback rest parameter receives the array or tuple of remaining
  values; both policies belong in `CheckerExpressionCallProjector`. Cursor/member-owner descent should ask that same
  call projector for callback parameter scopes on checker-backed call and construct arguments, so overloaded callbacks
  such as `Array.prototype.reduce` do not need answer-local completion heuristics.
- Let call-signature projection spend simple direct generic inference from non-callback arguments before projecting
  callback locals. `Array.prototype.reduce(..., initialValue)` is the canary: the accumulator's `U` should come from the
  initial value before cursor, diagnostic, observation, or return-type projection reads the reducer callback.
- Keep native Array method projection split by type source. Checker-backed arrays should use TypeScript's declared call
  signatures; product-owned synthetic arrays and tuples use `CheckerExpressionArrayMethodProjector`; concrete static
  binding-source value reduction uses `RuntimeBindingSourceArrayMethodEvaluator`.
- Keep the standard-library boundary explicit. TypeScript owns declared library member surfaces, generics, overloads,
  readonly/mutable variants, and ordinary checker inference; semantic-runtime should only add product-owned synthetic
  shapes where Aurelia runtime/template products have no checker carrier, and those shapes should be the smallest
  surface needed by downstream Aurelia semantics.
- Represent expression-level control-flow results as synthetic union shapes with only common safe member surfaces rather
  than turning every different-branch expression into an answer-layer policy decision.
- Preserve synthetic array/object literal element surfaces by unioning differing closed element shapes instead of
  degrading them to `Array<mixed>`. Repeat locals, overlays, diagnostics, and cursor inquiries should all see the same
  common member surface for inline literal collections.
- Project repeat-local types through runtime repeat semantics, including synthetic tuple-shaped entries for
  `Map<K, V>` / `ReadonlyMap<K, V>` so `[key, value] of map` can flow into the same binding-pattern machinery as
  arrays and object destructuring.
- Resolve authored DOM host element types through `dom-node-type.ts`, which owns the TypeChecker tag-name-map lookup for
  HTML, SVG, and MathML plus broad element fallbacks. Observer lookup, ref targets, event-scope member refinements, and
  future DOM-aware inquiries should reuse that substrate instead of growing parallel tag heuristics.
- Keep repeatability aligned with Aurelia's default `RepeatableHandlerResolver`, not generic TypeScript iterability.
  Arrays, sets, maps, numbers, and nullish are built-in repeat sources; strings and arbitrary array-like objects are not
  accepted by default. Request-context repeat projection may widen those categories only after the active render
  container resolves a registered `IRepeatableHandler`: `ArrayLikeHandler` spends its numeric-length predicate, and
  app handlers spend the checker-visible upper bound declared by `iterate(value, callback)`. Keep this policy outside
  the cached checker/type relation because registration visibility belongs to the runtime request context.
- Project repeat-local types through TypeChecker-visible nullable iterable unions and finite keyed access, such as
  `Item[] | null` and `Record<'primary' | 'secondary', Item[]>[lane]`, without moving that logic into template-specific
  heuristics.
- Let repeat binding-pattern projection report framework-runtime compatibility pressure while it projects locals.
  `CheckerBindingPatternLocalProjection` carries both local slot types and destructuring-source issues so scope
  construction can publish exact `AUR0112` diagnostics without duplicating TypeChecker member/index access in the API.
- Keep repeat/iterator expression semantics in `CheckerExpressionIterableProjector`. The evaluator should dispatch
  `ForOfStatement` and public repeat-local queries into that projector instead of owning RepeatableHandlerResolver
  compatibility, map-entry tuple synthesis, and binding-pattern local projection inline.
- Keep projected type-shape access reusable. Ordinary expression member reads, cursor member-owner projection, repeat
  binding-pattern destructuring, and observation source-write classification should share the same member/index/reference
  resolver instead of each growing a local TypeChecker access path.
- Route checker index-signature reads through `checkerStringIndexValueType(...)`, `checkerStringIndexInfo(...)`, and
  `checkerNumberIndexValueType(...)`. `checker-related-types.ts` owns the union-aware index-info/type calls so router,
  observation, binding, and template consumers do not reopen feature-local index-access helpers.
- Use `readTypeScriptSourceSyntaxDiagnostics(...)` when a source generator or slot validator needs isolated TypeScript
  syntax diagnostics without constructing a Program. App-builder source-lowering validation should route through that
  helper instead of calling `ts.transpileModule(...)` locally.
- Keep nullish presence and non-nullish projection reusable. `checker-related-types.ts` owns the three-state
  `CheckerTypeNullishPresence` classification, and `CheckerTypeShapeAccess.nonNullishTypeShape(...)` owns the
  non-nullish lane over a projected type shape. Member/keyed/call evaluation should spend those primitives so optional
  or non-strict maybe-nullish reads become the reached value union `undefined`, while strict or unknown strictness stays
  explicit runtime/open pressure. Framework APIs that distinguish `null` from `undefined`, such as the built-in `with`
  controller, must use `checkerTypeNullPresence(...)`; do not infer their policy from the combined nullish projection.
- Keep nullable owner identity separate from the selected member's value surface. Lazy member projection asks the
  checker for the owner's non-nullable value lane while preserving the original union identity and display for cursor
  context. Branch-aware owner projection spends `CheckerExpressionBranchScopeProjector` for short-circuit and
  conditional branches. Diagnostic policy consumes that projected member result directly; it must not reopen union
  constituent walks merely to suppress a false missing-member row.
- Prefer checker-backed unions before synthetic common-member unions when every branch came from the same checker
  epoch. Preserving the real TypeScript union is what keeps `T[] | undefined` collection, member, and call surfaces
  available to downstream repeat, source-value, overlay, and diagnostic consumers.
- Use `checkerTypeHasAnyName(...)` when a feature needs a generic exported/interface-style checker type-name match.
  Feature materializers should not grow local apparent-type/name/display candidate lists unless they are modeling a
  domain-specific runtime rule such as proxy-observation wrapping.
- Runtime object/member admission is stricter than a generic checker object test. The standard-library `Function`,
  `CallableFunction`, and `NewableFunction` interfaces are runtime functions even though TypeScript exposes no concrete
  signatures for them, while the standard-library `Object` interface can still contain primitive values and therefore
  stays open. Match those broad interfaces by default-library declaration provenance rather than display text so
  user-defined names cannot masquerade as runtime categories.
- A non-empty checker-backed union must remain a real checker union. `checkerUnionTypeOrNever(...)` may return `never`
  only for an empty input set; an unavailable union factory is an integration failure, not permission to collapse the
  alternatives to the first constituent or to `never`.
- Use `checkerArrayOrTupleType(...)` for the low-level checker Array/tuple predicate,
  `checker-collection-types.ts` for checker literal domains, runtime Array/tuple recognition, and collection/map
  element/key/value projection, and `checker-primitive-types.ts` for broad primitive assignability plus callable-return
  primitive checks. Observation value channels, proxy observation, binding-pattern runtime checks, and binding data-flow
  consume these facts from type-system instead of owning parallel collection/primitive-shape helpers.
- Preserve the key kind for projected indexed access. A type can be indexable by number without supporting arbitrary
  dot-member fallback; string-index signature semantics, numeric keyed access, and finite literal-key access must stay
  separate so diagnostics do not invent synthetic members for primitive or array-like owners.
- Spend compiler resource scope when expression semantics need resource lookup. Value-converter projection resolves
  the visible `ValueConverterDefinition`, projects the converter instance type, and reads the `toView` return surface
  without collapsing that lookup into static evaluation.
- Keep binding-behavior lifecycle explicit on `CheckerExpressionTypeEvaluationContext.runtimeContext`. Most rendered
  bindings ask the checker the post-`astBind(...)` question, where source-scope-changing behaviors such as `& state`
  have already affected the source scope. Some framework owners, notably i18n dynamic translation keys, only run
  `astEvaluate(...)`; those contexts must unwrap binding behaviors without applying bind-time side effects.
- Preserve TypeScript literal precision for Aurelia primitive literal AST nodes. `checker-primitive-types.ts` owns the
  split between broad runtime primitive result lanes such as interpolation/arithmetic and literal expression lanes such
  as `'open'`, `42`, and `true`; `contract:expression-primitive-literals` keeps expression evaluation and
  template-controller match typing on the same helper.
- Keep branch-local scope narrowing in `CheckerExpressionScopeNarrower`. Truthy/falsy, nullish/non-nullish, switch
  match domains, `typeof` primitive guards, property-presence `in` guards, `instanceof` constructor guards, and strict
  literal equality such as `item.kind === 'book'` should all publish refined `BindingContextSlot` types there,
  including discriminant-style root-union narrowing when the compared member belongs to a union slot. Overlays may let
  TypeScript narrow copied expressions, but durable
  template-controller scopes, completions, diagnostics, and data-flow need the same branch facts without rediscovering
  them from generated TS.
- Treat rare branch-narrowing forms as canaries, not as the app-builder readiness gate. Common app-building patterns
  need coherent scope replay, binding/data-flow, observer/value-channel, repeat/with/promise/switch basics, and
  diagnostic agreement more than pixel-perfect `in`/`instanceof` completion behavior in every edge case.

## Non-Responsibilities

- Replacing static evaluation, DI world construction, or template lowering.
- Treating checker-owned objects as durable snapshot truth.
- Ranking, filtering, or formatting completions for a particular transport or UI.
- Inferring runtime values that the checker cannot prove.

## Design Pressure

TypeScript APIs are allowed in this product when they are fundamental to the product. The reason raw checker objects
stay out of durable kernel records is technical, not aesthetic: `ts.Type`, `ts.Symbol`, `ts.Node`, and
`ts.TypeChecker` are tied to a Program/language-service epoch, carry object identity, and cannot be serialized into a
long-lived app map without an invalidation authority. They belong in hot product details and projector carriers.

Durable kernel records should carry product handles, identity handles, project-qualified semantic type keys, source addresses, claims, and
provenance. If a checker fact needs to survive across snapshots or drive rename/refactor behavior, promote the
specific fact into an explicit product field, identity field, claim predicate, or source address instead of hiding it
inside the carrier.
Semantic type keys identify the projected static shape inside one logical project, not a TypeChecker object. Declared
generic and library-backed types must include their display/instantiation in the key; `ReadonlyArray<unknown>` and
`ReadonlyArray<string>` share a declaration but are different static surfaces for template analysis.
The current declaration-backed key uses project, source file, declaration span, symbol name, and display. It is stable
across fresh Programs while that declaration locator is stable, but an unrelated insertion before the declaration can
conservatively remint it. Do not replace that fallback with `TypeChecker.getFullyQualifiedName(...)`: local declarations
can share a bare name and anonymous symbols commonly collapse to `__object`. A future declaration reconciler may give
provably module-addressable named declarations a lexical/export-path identity shared with declaration-source records;
local, anonymous, computed, and ambiguous declarations must remain positional until stronger evidence exists.
Type-reference sameness must not treat missing product handles or missing semantic keys as equality. A missing handle is
open identity evidence, not proof that two projected references are the same type; same-reference checks should require
matching product handles, matching semantic keys, or a deliberately synthetic/primitive display match.
Projection convergence uses the ordinary product-detail catalog. A fresh Program generation republishes carrier-bearing
shape/member details at stable project-scoped handles through the same computation owner; a visible projection from a
different checker generation is rejected rather than borrowed. Query-local projections can still be reclaimed through
the kernel lifetime boundary without a store-local type-shape sidecar.
Repeated projection through the exact same checker generation is different: slot-owned shape/member comparison may
retain the incumbent object when semantic fields, declaration identity, carrier object references, and ordered witnesses
are unchanged. A new Program necessarily changes those carrier references and therefore replaces the detail atomically,
even when its semantic key remains stable.

This layer is also the named split between evaluation-backed world construction and checker-backed authoring help.
DI/configuration/resource materializers should prefer evaluation when they are deciding what the app constructed. Template
expression tooling should prefer TypeChecker projection when it needs the static member/property surface of userland
view-model types. Future SSR/SSG or richer abstract interpretation can connect the two through explicit products and
claims rather than collapsing the distinction.

Checker member visibility is not automatically JavaScript runtime presence. `CheckerTypeShapeAccess` owns the shared
three-state projection for `name in value`, non-nullish callback reads, and accessor-descriptor presence. Concrete
class/object methods, initialized fields, accessors, and auto-accessors can prove runtime facts; abstract, interface,
ambient, declaration-only, and structurally open surfaces remain open. Consumers must ask the predicate their framework
operation actually performs rather than turn a TypeScript-visible member into a generic runtime-present boolean.

Fixture and ad hoc app roots are allowed to start without a `tsconfig.json`. The default checker options therefore use
bundler-style module resolution, a small `*.html` module declaration, and an explicit modern web library profile
(`es2024`, `dom`, and `dom.iterable`) so TypeScript does not silently load the full `Latest` library universe just
because semantic-runtime wants current syntax parsing. Bare package imports still require ordinary package-manager
topology or authored compiler configuration; semantic-runtime does not search ancestor workspaces or a nearby Aurelia
checkout and turn them into implicit aliases.
Real app `tsconfig.json` files remain authoritative: when a project supplies config but omits `lib`, semantic-runtime
lets TypeScript choose the normal library set for that config instead of injecting the fallback fixture profile.
The same authority applies to decorator mode. The local Aurelia declarations currently use standard decorator shapes,
so a fixture tsconfig that opts into legacy `experimentalDecorators` can legitimately produce TS1238/TS1240 rows. Fix
the fixture config or keep it as explicit pressure; do not make ordinary diagnostics disappear in semantic-runtime.
Out-of-tree temporary fixtures must carry or install the dependency topology they intend to model. Test adapters may
construct that topology, but production compiler options remain independent of the semantic-runtime repository's own
checkout layout. This keeps the same project resolvable by IDE, MCP, and future AOT without a hidden consumer-local
fallback.

Type-system profiles should keep time, item volume, and source-text mass visible. App-level pressure can make TypeScript Program
construction look like undifferentiated semantic-runtime cost, but the useful question is often whether the epoch is
spending on admitted app files, semantic-runtime overlay sources, framework/plugin declaration files, or a downstream inquiry depth
that did not need checker facts at all. Keep phase item counts on the `TypeSystemProject` boundary and propagate them
through pressure scripts before adding caches or narrowing source admission. The profile also carries a compact
compiler-options summary (`target`, `moduleResolution`, configured library count, path mapping counts, and related
booleans) so a large Program can be explained as an intentional app config, a fallback fixture profile, or a path-map
discovery effect before changing source admission.
The profile also distinguishes Program root files from the final Program source-file set. A large root count outside the
project root is not automatically waste: source-linked workspace packages and source-shipped plugins may contain real
Aurelia resources that resource/configuration/template passes must understand. Treat root narrowing as an admission
policy change, not a generic performance cleanup. If most external roots are only type support, design a typed root
admission policy; if they produce resource/configuration semantics, keep them as app-world inputs and optimize the
downstream projections instead.
Root/source Program stats include overlapping source-text buckets beside counts: evaluated, overlay, project,
node_modules, declaration, default-library, and external files can intentionally overlap because the question is both
"what kind of files are present?" and "which bucket explains retained AST/text mass?". Use these rows before assuming a
large Program count is the heap problem. A fixture can have a tiny project root and still retain most Program text in
default libraries or framework declarations, which points at dependency-cache policy rather than app source admission.
The profile also carries non-overlapping Program source-file group rows for the same epoch. Those rows group each
Program file under exactly one owner, such as the project, a semantic-runtime overlay source, TypeScript default
libraries, a node_modules package name, external declarations, or external source. Use the overlapping buckets for
semantic role attribution and the group rows for "which package/source class is carrying the text" attribution before
changing root admission, dependency-cache policy, or inquiry depth.
`TypeSystemProject` roots the TypeScript Program from the union of parsed tsconfig root filenames, evaluated
project-local TS/JS sources, local declaration admissions when no tsconfig was present, and semantic-runtime overlay
sources. These are checker roots for app semantic analysis, not the same thing as ordinary TypeScript diagnostic
eligibility. Source-discovered Aurelia resources can be valid semantic inputs even when the app's tsconfig does not
root them directly, and checker-facing observation/resource passes still need Program-owned nodes for those files.
Ordinary TypeScript diagnostics keep a separate tsconfig-shaped source set: when parsed root filenames exist,
diagnostic reads only iterate those root files; without a parsed tsconfig, diagnostic reads fall back to project-local
Program sources. Local ambient module declarations are checker roots in that fallback mode so app-local declaration
files can satisfy imports without being static-evaluation entrypoints. External static-evaluation dependencies still
enter the source-file indexes and the compiler host can serve their parsed SourceFiles when the Program reaches them
through imports, but external dependency modules are dependencies rather than semantic root files.
`TypeSystemProject.readProgramSourceFileRoleByHostPath(...)` is the shared diagnostic/repair role classifier for Program-owned
sources. It uses boot-admitted source roles for authored project/config files, then falls back to checker-owned Program
source buckets: generated overlays, TypeScript/default-library declarations, external declarations, and non-declaration
external source. Public TypeScript diagnostic rows should call this boundary instead of reimplementing file-name role
heuristics in API code.
Diagnostic roots do not define edit ownership. Related-symbol rename admits every boot-owned `AppSource` present in the
Program, including authored files reached through imports but omitted from the tsconfig root set; generated overlays,
dependencies, declarations, and external source remain non-editable. Keep that distinction at `TypeSystemProject`
rather than reconstructing authorship from diagnostic inclusion in API or LSP code.
`overlay.ts` owns Program-owned virtual TypeScript sources for semantic-runtime framework/app representations. The
first overlay is the `*.html` module declaration; richer overlays should use the same lane for template/controller,
route, i18n, or bindable surfaces when checker participation is valuable. Overlay sources are hidden from ordinary
project diagnostics; use `readTypeSystemOverlayDiagnostics(...)` only when a caller explicitly wants checker diagnostics
from synthetic sources mapped through overlay segments to authored Aurelia spans. `TypeSystemProjectBuilder.build(..., { overlaySources })` appends additional overlays to
the default set through the same Program/compiler-host path, so later semantic passes can create an augmented checker
epoch without inventing local TypeChecker setup. Overlay sources may also declare generated-span segments; use those
segments as the diagnostic/hover/completion bridge back to authored Aurelia source instead of pointing public
answers at `.semantic-runtime/overlays/*` files. Use `TypeSystemOverlaySourceBuilder` for generated overlays whose
segments need exact generated offsets; segment end offsets are exclusive, matching TypeScript/source-span convention.
Generated overlay filenames may compact semantic local keys, but every lossy filename projection must retain a stable
hash of the full key. Punctuation normalization and prefix truncation can otherwise alias distinct overlay roots. The
project builder admits one-to-one overlay path/origin identities and rejects conflicting generated content rather than
making checker diagnostics depend on resource or prior-project order.
Segments should also retain the semantic product handle that produced the generated text when one exists. Authored spans
locate the user's code; product handles let later agreement/conflict checks join checker evidence back to
semantic-runtime facts without relying only on file/span coincidence. Hand-counted offsets are a provenance smell once
the surface grows past a tiny declaration.
`contract:type-system-overlays` includes the current Aurelia proof lane: a generated template overlay imports a real
fixture view-model type, aliases root binding-context slots, replays authored template expressions inside nested
`repeat.for` blocks, `let` declarations, built-in `if`/`else` condition blocks, listener `$event` declarations with
scope-projected `currentTarget`/`target` refinements when available, and
repeat override locals such as `$index`, plus `with.bind`, promise result, state binding scope, importable
value-converter `toView(...)`, missing-converter placeholder, and runtime-assignment slots that mirror `BindingScope`
ancestry. It also proves that projected custom-element content retains the outer authored scope, framework-managed
repeat context slots reject template assignments, interpolation-backed `let` sources use framework-equivalent string
assembly, and recursive child rendering does not make a parent overlay claim child-authored expressions. The contract
asks the checker for repeat-local, let-local, narrowed or non-narrowing branch, listener,
value-scope parent, value-converter, promise, state, and mapped diagnostic expression types. The same contract proves that overlay checker
diagnostics remain hidden from ordinary project diagnostics while
the explicit overlay-diagnostic lane maps copied generated segments back to exact authored template spans when
generated and source lengths match. Broad segment mapping remains the fallback for generated text that does not copy a
source span one-for-one.
`generated-type-expression.ts` owns generated TypeScript type expressions for semantic slot aliases. It should prefer
source-stable importable expressions over display strings, including structural type nodes such as function types whose
parameter or return types need import rewriting and unqualified checker-global declarations such as DOM element
interfaces. This keeps bound-controller overlays from falling back to a child placeholder bindable type merely because
the parent-bound value is a structural function returned by a converter, and keeps listener event overlays from owning
their own display-string type printer for `currentTarget`/`target` refinements.
Scope-slot type spelling spends `targetTypeSourceMemberHandle` when value flow supplied a current type that differs
from the slot declaration. The slot's `targetTypeMemberHandle` reaches the declaration member detail used for
navigation and write policy; durable identity remains in `targetIdentityHandle`. Overlay projection must not overwrite
either merely to obtain an importable indexed-access type. The two member handles encode different causal
relationships, while their owning type-shape products remain separately available from the member details.
Transforming wrappers such as value converters leave the member carrier unset and spell the evaluated return type
directly; matching display text does not make pre-converter member provenance truthful.
`dom-node-type.ts` owns DOM tag-name and event-map vocabulary. `$event` scope construction, listener handler-reference
value channels, and generated overlay event helpers should spend that vocabulary instead of spelling
`GlobalEventHandlersEventMap`/`HTMLElementEventMap` fallback policy locally.
Known DOM events resolve through those event maps. Unknown names use a hidden Program-owned type witness,
`InstanceType<typeof globalThis.CustomEvent>`, so TypeScript itself instantiates the active library declaration as
`CustomEvent<unknown>`. Cursor scope, handler-reference runtime arguments, and generated overlays therefore share one
checker type without leaking a declaration-local `T`, widening the unknown detail payload to `any`, or maintaining an
event-specific type printer. Listener expressions themselves remain runtime-accepted regardless of their result type
because Aurelia invokes the result only when it is callable.
The template overlay path now has an ownership/selector/expression/plan/emitter split:
`runtime-resource-ownership.ts` owns source-local expression/value-site/instruction projection from recursive aggregate
render products; `template-expression-selection.ts` owns expression-parse to runtime-instruction and runtime-scope
lookup where aggregate render context is semantically required; `template-type-system-overlay-expression.ts` owns copied authored expression projection and named
unsupported-Aurelia-expression pressure; semantic product mapping lives in the template overlay builder; and
`template-type-system-overlay-plan.ts` owns the typed overlay layers plus generated text emission. Keep those
boundaries intact so future route/plugin/i18n constructs can add semantic facts before they become TypeScript text.
The contract also includes the synthetic writeback multi-binding canary. That fixture proves inline
custom-attribute segment expressions are parsed against their segment value span, assignable from-view/two-way source
locals are visible while their own binding expression is checked, runtime-assignment locals reuse an already-visible
same-type alias when one exists, and the generated overlay copies `rows`, `$displayData`, `$activeRow`,
`$activeRow.label`, and `row.label` instead of the full authored multi-binding attribute value. A writeback slot
without such a semantic alias now projects the target
bindable member through an importable indexed-access type such as
`SyntheticTableCustomAttribute["activeRow"]`, avoiding lossy display-string type serialization while still preserving
private domain model names through the exported controller surface.
The `template-overlay-scope-aliases` fixture keeps two alias classes separate: repeat override locals are represented
as generated scope-layer declarations so `$index` typechecks as `number`, and binding-behavior value expressions are
unwrapped according to runtime `astEvaluate` while bind-time behavior products retain behavior semantics. `$this` and
single-hop `$parent` are also represented from `BindingScope` replay. Both identifier and destructured repeats synthesize
the runtime binding context object from replayed binding-context slots, matching framework `BindingContext(local, item)`
and destructuring `astAssign(...)` behavior; `$this.item.label`, `$this.key`, and `$this.entry.label` therefore
typecheck without inventing TypeScript-only lookup rules. Nested repeat `$parent` aliases carry the parent chain so
`$parent.item.label` and `$parent.$parent.title` remain source-backed observed dependencies and overlay expressions.
`with.bind` scopes are also represented as binding-context-changing scope layers: current value members such as `label`
come from the value scope, while listener-event expressions inside the value scope can still call the parent view-model
through `$parent.selectById(id)` without confusing the value object with the parent component.
Boundary `this` access is represented by wrapping the generated overlay in a function whose `this` parameter is the
resource view-model type, matching the custom-element boundary for the resource template. The fixture also keeps a
non-narrowing `if.bind`/`else` pair as a branch-creator canary: even when the checker has no slot refinement to publish,
scope construction records the original condition plus polarity so the overlay can replay truthy and falsy branch
guards. Non-replayed binding-pattern
current-context aliases remain explicit pressure until the alias layer can represent them without obscuring Aurelia's
runtime lookup rules.
The `template-overlay-value-converter` fixture proves the first generated Aurelia-expression call surface: when resource
recognition supplies an importable value-converter target with checker-visible `toView`, the overlay emits a direct
converter method call rather than a conditional helper so TypeScript's native overload selection remains authoritative.
Literal `withContext = true` inserts the framework caller-context slot before authored arguments, converter types
without `toView` fall back to the runtime-identity helper, checker-visible dynamic `withContext` emits both runtime
strict-true branches, and TS2345 diagnostics still map to authored converter argument spans when the method exists. The
fixture keeps the dynamic branches return-distinct so the overlay and direct `CheckerExpressionTypeEvaluator` contract
must both infer the same `string | number` union instead of accidentally choosing one arity. The same projection is accepted by overlay scope layers,
so converter calls can participate in `if.bind` conditions and `repeat.for` iterable setup instead of being limited to
standalone expression probes. Built-in converters whose resource metadata lacks an importable module path can derive
their target type from checker carrier declarations. Missing converters use an unknown converter placeholder so
TypeScript can still check the wrapped source expression and converter arguments while semantic diagnostics own the
missing converter.
App-pressure overlay skips are an explicit substrate inventory, not a zero-count success metric. Invalid fixtures may
fail closed, and honest current frontiers include custom lifecycle code that constructs a `Scope` and local templates
without an importable view-model identity. Treat a new or changed skip as a signal to inspect its semantic owner first,
not as a reason to add generated TypeScript fallbacks or manufacture missing scope/type facts.
Do not broaden this lane into a second `from-view`/`two-way` writeback authority. Source assignment is owned by binding
data-flow because it has the binding direction, observer value channel, source write capability, target-to-source
assignability, and framework `astAssign` policy. When a public diagnostic needs a precise user span, it should derive
the assignment target through the shared runtime assignment-target AST helper while keeping the data-flow product as the
semantic fact.
Overlay scope replay must project each replayed owner expression with the `BindingScope` where Aurelia evaluates that
owner expression, not with the final leaf expression scope. Repeat iterable sources, `let` sources, `with.bind` values,
and promise sources are evaluated before the child scope they create, so their overlay projection uses the parent/source
scope's `$this`/`$parent` alias support. Same-level branch and condition creators may read the aggregate synthetic scope
that already replayed earlier same-level `let`, repeat, or runtime-assignment facts, but a scope effect must never read
the local it is creating. The final leaf scope is still used for the expression probe itself. This keeps generated
TypeScript from accidentally accepting an ancestor alias only because a deeper child expression happened to have more
replayed parents, while still letting later branch guards see legitimate same-level facts.
Expression-to-scope selection is plural at the helper boundary: compiled instruction products are definition-level
carriers, while runtime rendering may apply the same instruction under several controller/scope contexts. Overlay
generation uses `bindingScopesForTemplateExpressionParse(...)` and emits probes for each unique materialized scope;
the singular `bindingScopeForTemplateExpressionParse(...)` is intentionally unambiguous-only so cursor-like consumers
can fall back to source-span scope selection instead of silently picking the first render-context row.
`$this`, `$parent`, and boundary `this` expression source tokens are binding-context alias pressure, not ordinary
TypeScript name-resolution failures. The overlay currently emits a typed resource-template function, binds root
`$this` from that function `this`, and adds repeat-scope `$parent`/`$this` aliases from replayed binding-context slots.
Nested repeat parent aliases carry a typed parent chain, so `$parent.$parent` can stay authored source text when the
chain is available. Keep non-replayed binding-pattern current aliases as explicit skips until they can be derived from
BindingScope ancestry without inventing TypeScript-only lookup rules.
Framework parser callback depth and authored template ancestry are independent axes: arrow bodies increment the raw AST
ancestor used for lexical lookup, while preserved `AuthoredScopePath` records whether the author actually wrote
`$this` or `$parent`. Overlay lowering must subtract callback depth only for implicit scope lookup and spend the authored
path directly for explicit qualifiers, including nested arrows.
Template overlay diagnostics are now public only through the type-projection template diagnostic lane. That public
projection is intentionally policy-filtered: the overlay source is generated TypeScript, so syntax/name-resolution and
implicit-any diagnostics are substrate pressure unless the overlay can prove they came from an authored expression
relationship. Public rows currently admit semantic TypeScript codes such as missing member, nullish access,
type/argument mismatch, and readonly assignment, and carry `missingInput: "typescript:TS####"` plus a structured
`inspect-owner-type` action target over the authored expression span. Raw diagnostic answers retain missing-member and
assignment-shaped overlay rows even when semantic template or data-flow diagnostics own the same relationship. The app
presentation projector, not the producer, then keeps the semantic-runtime product diagnostic as the actionable primary
and relates exact TS2339/TS2551 or TS2322/TS2588 agreement as `checker-evidence`. Detailed overlay rows preserve their
semantic phase, semantic product/identity/source handles, origin key, generated file, and segment label so downstream consumers
can choose a different policy without reconstructing or losing the checker fact. The public fixture currently keeps argument mismatch,
arity mismatch, and nullish access
rows as TypeScript-native overlay evidence, preserves TS18046 for unknown repeat locals instead of weakening them to
`any`, and the value-converter fixture adds converter argument mismatch over the same policy. The matching repeat
scope projection must also preserve unknown as an explicit TypeChecker-backed slot, so semantic cursor diagnostics
report `no-members` on a known weak owner instead of `missing-slot-type`. Keep this policy narrow
until ancestor aliases and event target/currentTarget refinements have first-class overlay semantics.
Generated overlay locals follow the same rule: when a materialized scope slot carries a target type, the overlay emits
that type; when no target type exists, it emits `unknown`, not `any`. `contract:type-system-overlays` makes this
contract-visible by checking generated overlay text for accidental `undefined as any` holes.
Template cursor-info participates in that same public projection when a caller opts into
`diagnosticProjection: "type-projection"`. Cursor-info does not run a separate hover checker; it filters mapped overlay
diagnostic rows to the active authored cursor span and reuses the same TypeScript-code admission policy as template
diagnostics. Cursor answers therefore retain the same raw facts as file/app diagnostics; consumers that need one
user-facing issue should spend the app diagnostic presentation instead of depending on producer order. Cheaper
`available-products` cursor reads remain available when TypeChecker overlay diagnostics are not needed.
Checker-facing code should not assume every AST node that reaches semantic-runtime is owned by the TypeScript Program.
Static evaluation, source discovery, and resource convergence can carry parsed nodes with the same file/span but a
different AST identity from the Program epoch. Choose the lookup whose name matches the carrier:
`TypeSystemProject.readProgramSourceFileByHostPath(...)` for absolute host paths,
`readProgramSourceFileByProjectPath(...)` for project-relative admissions and queries,
`readProgramSourceFileForAddress(...)` for stored workspace-relative (or checker-canonical absolute)
`SourceFileAddress` carriers, or
`readProgramSourceFileByModuleKey(...)` for evaluator module keys. The path-specific reads reject the wrong domain rather
than probing multiple roots. Use
`TypeSystemProject.readProgramNode(...)`, `readProgramTypeAtLocation(...)`, `readProgramSymbolAtLocation(...)`,
`readProgramTypeFromTypeNode(...)`, `readProgramAliasedSymbolAtLocation(...)`,
`readProgramRelatedMemberFamilyByHostPath(...)`,
`readProgramTypeOfSymbolAtLocation(...)`, or higher-level helpers such as `readRuntimeTargetType(...)` before asking the
checker about a node that originated outside the Program SourceFile.
The inverse boundary is equally explicit: checker-backed recognition retains Program-owned carriers, while a
candidate-local evaluator consumer must use `readEvaluatedNode(...)` at its owning consumption boundary. Recognition
must not discard a checker-backed fact merely because evaluation is open or absent, and a matching file/span does not
make a Program call node valid as an evaluator invocation key.
Cross-file member references and rename must resolve their public source carrier to an absolute host path, then use
`readProgramRelatedMemberFamilyByHostPath(...)`, not raw symbol equality or a
Program-wide identifier scan. Interface implementations, base/override members, getter/setter pairs, overloads,
contextual object members, and destructuring property intent can be distinct checker symbols while TypeScript treats
them as one authoring relation. `related-member-symbols.ts` delegates that relation to TypeScript's own related-symbol
engine against the existing `TypeSystemProject.program`; it must not create a second LanguageService or Program. The
adapter preserves every declaration site, TypeScript's prefix/suffix rename rewrites, source-file role, and whether each
rename source belongs to the current editable project set. References may expose dependency and standard-library
declarations, but rename is all-or-nothing: TypeScript denial, an unavailable engine, or any non-editable related source
blocks the plan rather than shrinking it. When a destination name is supplied, the owner also checks the family's
member declarations, actual use-site receivers and inheriting project types for an existing member with that name.
Static and instance members have separate destination namespaces. A conflict returns its source location and no edits.

The related-symbol engine is runtime-exported TypeScript implementation API rather than declared public API. Keep the
semantic-runtime and root TypeScript dependency pinned, keep the runtime shape guard, and run both
`contract:typescript-related-member-closure` and `contract:typescript-5-compat` before changing TypeScript versions.
The adapter's current no-op cancellation token reflects the synchronous semantic-runtime query boundary; request-token
plumbing belongs to the separate cancellation/performance gate. If the engine shape is unavailable, references report
open coverage and rename refuses. Never revive the equal-symbol scanner as a fallback.
Returning unknown/open is better than asking the checker about an alien node and crashing the public API. Do not
manufacture empty SourceFiles as fallback checker locations; a checker location must be a Program-owned source, a
checker-owned declaration, or a missing overlay/source admission signal.
Source-file addresses carry workspace-relative paths, or canonical absolute paths for checker-only sources, while
project admissions carry project-relative paths. Preserve
that distinction through `readProgramSourceFileForAddress(...)` and `readProgramSourceFileByProjectPath(...)`; callers
that already own absolute identity use `readProgramSourceFileByHostPath(...)`. A public `SemanticSourceReference` must
first pass through `semanticSourceReferenceHostPath(...)`. Never restore a lookup that guesses between project and
workspace roots: nested projects can contain both candidate files, and a guess can silently move diagnostics or edits
to the wrong source.
`source-address-expression.ts` owns the shared "source-span address to exact TypeScript expression" read used by
state-store initial-state type projection and binding-source value reduction. Add to that helper instead of copying
local `smallestExpressionForSpan(...)` walks into evaluator, state, router, or template code.
Evaluator-owned AST access is deliberately named `readEvaluatedSourceFileByModuleKey(...)` so call sites do not
accidentally use an evaluation SourceFile with the checker.
Evaluator-only virtual SourceFiles may carry logical names that are not absolute host paths. The internal
SourceFile-to-Program bridge returns no counterpart for those carriers; it must not forward their logical names into
the strict host-path lookup or relax that public lookup into a project/workspace guessing API.
Checker-observed source-file addresses keep their file-role metadata in public `SemanticSourceReference.sourceFileRole`
and owner key in `sourceWorkspaceKey`. Dependency implementation files admitted through `node_modules` classify as
`external-source`, even when the package is source-backed, so unified diagnostics and repair planning do not route
dependency/plugin template overlay errors as editable app source.
`readProgramNode(...)` has small per-epoch counters for request count, cache hits, same-source hits, span remaps, and
misses. Span remaps use a lazy per-Program-source span index, so the correctness guard should not silently become a
repeated DFS hotspot as overlays and source-discovery nodes multiply. Keep those counters in routed app telemetry so
large apps can still reveal unexpected remap volume.
`checker-epoch.ts` gives every TypeChecker object one explicit process-local `TypeSystemProjectEpoch`. That epoch is
carrier identity only: raw TypeScript objects from distinct Programs must never mix, but unchanged semantic type shapes
should not receive new kernel handles merely because a fresh Program was constructed. `CheckerTypeProjector` therefore
derives canonical handles from logical-project-qualified semantic type identity, origin, source, owner, and member
policy. The owning computation replaces shape/member details with fresh carriers at those handles, while unchanged
records and downstream compiler semantics can remain retained. Project qualification prevents equal displays or source
spans in distinct projects from colliding; explicit checker-object guards prevent a foreign old owner from lending a
stale carrier. Do not restore a store-local type-shape sidecar or put the Program epoch back into semantic handles.
TypeScript may receive the previous Program for its own structural reuse only when both type-system generations belong
to the same logical project. Cross-project reuse is rejected before `ts.createProgram(...)`; matching paths or compiler
options are not sufficient ownership evidence.
`TypeSystemProjectComputationService` owns one admitted base Program/checker generation per logical project. An input
event may rebase that generation only when project structure, the evaluated TS/JS source projection, and every exact
positive and negative compiler-host read remain equal. The compiler host keeps one stable facade; rebasing seeds it
with the prior immutable read values, while a previously unseen lazy module-export read enters through the current
project-input generation. Event-only and HTML-only app replacements can therefore retain the exact Program and checker,
whereas TS/JS, compiler-option, module-resolution, or source-set changes build and admit a fresh generation. Template
overlays receive the current app `ProjectBootFrame` separately from the reusable checker so authored HTML is never read
through an older frame merely because its Program remains valid. Explicit app-epoch disposal retires the reusable
checker generation; preserving the separate dependency `SourceFile` cache only warms reconstruction and does not keep
the complete Program alive.
`TypeSystemProjectAccess` carries the operation-local validation proof from acquisition through profile and Program
reads, sharing leaves already proved by evaluator acquisition without weakening the generation's own exact-input
contract. Stable compiler-host rebasing remains a separate value-recapture operation: it binds equivalent reads to the
new project-input generation through that generation's shared captured host and cannot be replaced by a memoized
currentness result. Evaluator and checker acquisitions may share one synchronous proof while retaining independent
consumer manifests; final app commit independently revalidates the resulting generation through a fresh proof.
During synchronous app preparation a newly committed checker goes directly to the unpublished candidate. This
avoids pulling its entire manifest again between checker commit and app construction. Reused checker access still
requires the acquisition proof, and neither handoff licenses a public read or replaces the app's commit checks.
`checker-type-assignability.ts` owns the small shared question "is this projected checker reference assignable to that
one?". Binding data-flow and runtime composition both use it because the CPU/memory trade-off and checker-epoch
fallback policy should not be reimplemented at every feature boundary. It only answers when the retained carriers share
one checker epoch, with an exact display-match fallback for already-equivalent projections; richer runtime/domain
assignability belongs in the caller's value-channel or lifecycle semantics.

`compiler-host-source-file-cache.ts` owns a process-local compiler-host source-file cache for dependency/lib files:
`node_modules` sources and declaration files outside the opened project root are cacheable, while evaluated app source
files and project-local overlay stubs stay current-epoch reads. Evaluator asset modules such as HTML/CSS-generated
default exports stay in the evaluation graph and do not become TypeScript Program roots; the checker epoch indexes
TS/JS-shaped roots plus overlay sources. This intentionally trades some session memory for much lower repeated
`ts.createProgram` cost across app epochs, especially when the local Aurelia framework checkout supplies many external
`.d.ts` files. `pressure:app-api` and `profile:app-telemetry` report host source-cache hits, misses, writes, bypasses,
hit/write source-text traffic, cacheable-read lanes, bypass lanes, and Program source-file composition next to
`type-system:program` timing; inspect those numbers before changing source admission, adding a second checker host
path, or widening cacheability to authored source. The traffic counters are the CPU/memory trade-off unit: write text
shows dependency/library text admitted into the warm cache during a cold Program, while hit text shows how much cached
text a later Program reused. Cache identity uses canonical file paths and the TypeScript parse options that affect
`SourceFile` shape (including effective module-detection and JSX module-indicator policy). Each such identity retains
only its newest observed source-text revision: admitting a changed dependency removes the superseded warm entry, while
Programs that already own the old `SourceFile` continue to own it normally. This prevents dependency edit churn from
becoming process-lifetime revision history without weakening current-Program source identity. Duplicate canonical-path
entries are therefore visible as intentional parse-option separation, not hidden revision growth or stale source reuse.
During structural reuse TypeScript can ask for the same dependency in its old-program check and again while
building the new program. Each lookup still goes through the captured host. Its exact file-content revision
already identifies the text and is spent directly; the host need not hash the same source again. A cache hit
is a lookup, not a reparse. The analyzer version describes the loaded module. Nearest workspace TypeScript
package existence, manifest content and physical location belong to the checker receipt, not process globals.
Warm entries are also least-recently-used bounded at 2,048 entries and 32 Mi source-text characters. A carrier larger
than the text budget is still returned to the Program that requested it but is not retained for a later Program. These
fixed process ceilings avoid configuration sprawl while preserving the ordinary dependency-heavy warm-reuse case;
explicit bucket clear policies remain available when a caller needs a lower retained-memory posture.
`runtime.analysisCacheOverview()` exposes the same process-local cache entry count and lifetime counters, plus
source-text density counts split by dependency, declaration, default-library, and external-declaration class. Counts
and text-character mass are both reported because a small number of declaration or default-library files can dominate
retained text/AST pressure. Use those counts to decide whether memory pressure is really coming from reusable
TypeScript dependency/library source files or from app-world products, query-local projections, or kernel detail
payloads. The dependency-cache density snapshot is cached inside the compiler-host cache and invalidated on cache
writes/clear, so repeated `analysisCacheOverview()` calls do not rescan the same retained SourceFiles.
The overview also reports parse-option buckets. Duplicate canonical-path entries can be legitimate when different
projects parse the same dependency/library file with different target/module/JSDoc source-file options; inspect those
buckets before collapsing cache keys or changing fallback compiler options. The duplicate parse-option set rows group
canonical paths that appear under more than one parse-option key, without printing the paths themselves. Use that row to
distinguish a small number of systematic option-family splits from scattered accidental cache-key drift.
The overview also names the dominant retained source-text bucket and a suggested clear policy. This is advisory, not an
automatic eviction decision: callers still choose whether CPU warmth or memory reclamation matters more for their
session.
`analysisCacheOverview({ includeTypeSystemDependencyEntries: true, rowLimit })` can also report the largest retained
dependency SourceFile entries by bucket, canonical path, and source-text size. Keep that detail opt-in: bucket density is
the ordinary cache-policy surface, while entry rows are for explaining a specific memory frontier or validating that a
cache split is aimed at the right files.
The same overview reports the entry/text limits, superseded-revision and capacity eviction totals, lifetime clear
operations, cleared entry counts, cleared source-text characters, cleared default-library/external-declaration bucket
mass, and last clear policy, so automatic churn and explicit reclamation remain distinguishable after the terminal
output from a reclaim call is gone.
`runtime.clearAnalysisCache({ typeSystemDependencyCacheClearPolicy: 'all' })` can drop the retained dependency/lib
source files when a long-lived process needs memory back. Narrower policies can clear only default libraries,
node_modules files, or external declarations when overview density shows one bucket dominating. That clear operation
intentionally does not make authored project source files cacheable and does not reset lifetime counters; it only
removes reusable dependency source-file objects so the next Program open pays the corresponding cold-read cost again.
Routed public answers can apply the same clear policy at the query boundary. If the active inquiry profile is
recompute-friendly and the routed answer disposes its app epoch, the default routed policy clears all dependency/lib
SourceFiles because the caller is choosing low retained memory over warm Program construction. Bounded-retention
diagnostic profiles clear default libraries by default: this sheds the largest common TypeScript bucket while keeping
external declarations warm for follow-up diagnostics. Pass `typeSystemDependencyCacheClearPolicy: 'preserve'` when an
MCP/LSP adapter is running as a warm session rather than a one-off answer. Treat `preserve` as an explicit
CPU-for-memory choice: on larger dependency-heavy apps, retained dependency/lib SourceFiles can dominate live heap after
the app-world kernel and query-local products have already been reclaimed. Use repeat-run telemetry in one process
before choosing that policy. A useful preserve decision should show second-run compiler-host hits and lower
Program/checker timing; if profile-default clearing still misses every dependency file on the second run, that is
expected one-off recomputation rather than a broken cache.
`source-file-path.ts` owns shared TypeSystem path normalization, canonical cache keys, default-library detection, and
project-root containment checks. Keep dependency-cache and Program-composition classification on those helpers instead
of growing parallel path predicates in `project.ts` and `compiler-host-source-file-cache.ts`.

Checker declaration source is the one intentional source-address bridge that may start from a filename. Materializers
that scan boot-admitted app sources should carry the admitted source-file address handle through their site records
instead. During a staged generation, `declaration-source.ts` first reads candidate-aware project admissions and generated
overlays through the active publication view. Boot-admitted app sources and overlays remain project-qualified, so two
logical projects over the same physical files cannot borrow each other's source identity. Physical checker-only
dependency, framework, ambient, and default-library sources are delegated to the workspace
`TypeSystemProgramSourceAuthority`; no app becomes their accidental first owner. Only isolated lower-level contracts
without a workspace support authority use the project-owned fallback publication.
Consumers deciding whether a checker node is authored app source should spend the project admission/site record they
already carry, not infer editability from the presence of a checker-only source address.

For template work, the split begins after compiled-template/render-row assembly. The compiler side can still be modeled
as evaluation-shaped construction because it consumes closed resource metadata, DI/compiler-world products, HTML IR, and
lowered instruction rows. Controller activation, nested template-controller view creation, repeated view instances, and
member completion are different: they depend on runtime values and lifecycle state that should be represented through
speculative checker-backed projections, not by pretending the language server hydrated real views.

`expression-type-world.ts` is the pass-local owner for expression TypeChecker work: it carries the shared
`CheckerTypeProjector`, expression evaluation cache, and resource-scope-specific evaluator instances used by runtime
analysis and inquiry. `expression-type-evaluator.ts` is the runtime-shaped evaluator across the template/runtime split.
It spends parser AST truth, runtime-shaped binding-scope truth, hot checker carriers, and synthetic expression
projections to produce a type-shape handle that inquiry can consume. It is a high-trust emulator of runtime expression
evaluation and is linked to Aurelia's `astEvaluate` even though the product returns a type-system result rather than a
runtime value. Keep the emulator isomorphic to Aurelia expression evaluation and `Scope` lookup where those semantics
determine which member surface is visible, while leaving unsupported expression families explicit as open results.
Offset-based member-owner projection must follow the same wrapper forms as `astEvaluate`: `BindingBehavior` and
`ValueConverter` are not member owners, but their wrapped expression can contain the member access that an LSP hover,
binding observed-dependency row, or repair target needs. Value-converter arguments are source-read expressions because
`astEvaluate(...)` evaluates them with the current connectable; binding-behavior arguments are bind-time inputs and
should not become observed source dependencies merely because they contain member reads. If one expression path unwraps
these forms for data-flow while another path does not, source/member routes become accidentally asymmetric even though
the runtime expression is valid. Interpolation holes are separate runtime expression parts: type and observation
consumers that need per-hole binding-behavior handoffs should project each part instead of relying on the outer
`Interpolation` AST as one scope.
`CheckerExpressionTypeEvaluationContext` is the TypeChecker request envelope for expression evaluation. It carries the
AST, modeled `BindingScope`, semantic local key, source address, contextual target type, and the small runtime mode that
mirrors Aurelia's `astEvaluate` call shape. `connectable` controls the source-to-target dependency-collection guard,
while `strict` controls whether nullish member/keyed/call reads become runtime errors or ordinary `undefined` results.
Unknown strictness stays open so diagnostics do not claim a framework error without a proven runtime evaluator mode.
`++`, `--`, and compound assignment become an explicit open kind when a binding connectable is collecting dependencies
because Aurelia throws `ast_increment_infinite_loop`; listener/event-style evaluations that pass no connectable can
still project a numeric result. Public evaluator entrypoints that ask expression-type or offset/member-owner questions
should enter through a named context factory at the request boundary instead of reassembling expression/scope/source
axes locally. Raw construction is intentionally kept inside the context class; non-rendered exact-scope callers use
`CheckerExpressionTypeEvaluationContext.knownScope(...)`, and rendered runtime bindings use
`checkerContextForRuntimeBindingSourceExpressionProjection(...)`.
The template member-owner inquiry also accepts a non-rendered listener candidate. Its caller supplies the
registered syntax's hypothetical function AST and the owning template Scope (before child hydration). This
is a rename-safety question, not a rendered binding: never fabricate an expression product or reuse a
different listener's projection. Ordinary rendered cursor inquiries retain their binding-source projection.
The runtime binding-source projection is also the lifetime carrier for binding-behavior scope projection: it keeps the
`RuntimeBindingExpressionScopeProjector` that performed the original source handoff, and source-value consumers derive
their evaluation context from that projection rather than passing a second projector beside it. This keeps TypeChecker
expression reads and static source-value reduction on the same proven lifecycle axis for `& state`, i18n evaluate-only
keys, recursive render contexts, bound-controller reads, and composition inputs.
The context is generic over the current Aurelia AST node so feature-specific evaluator calls can require a proven
expression owner without accepting loose scope/local/source/runtime arguments. Value-converter `fromView` writeback is
the canary: it now evaluates each converter method from a `CheckerExpressionTypeEvaluationContext<ValueConverterExpression>`
child of the already-projected binding source context.
Evaluator-adjacent projectors that descend into child expressions, callable arguments, value-converter inputs, or
cursor member-owner paths should receive or derive `CheckerExpressionTypeEvaluationContext` requests rather than adding
parallel parameter-list wrappers for the same axes. `CheckerExpressionCallProjector` receives that context when it is
asked to evaluate call or construct arguments for overload selection, but its narrower contextual-parameter helpers can
stay type-shape based because they answer signature questions rather than evaluating an Aurelia expression request.
`contract:expression-context-usage` is the structural guard for this boundary: direct context construction is allowed
only in the context type itself, contract scripts are scanned for old constructor leaks, documented exact-scope fallback
owners must use `knownScope(...)`, and rendered binding, overlay, diagnostics, i18n, router, and observation consumers
should normally enter through the runtime binding-source projection helper.
Its companion files are part of the same substrate: `expression-type-evaluation.ts` owns result/open/cache vocabulary,
`expression-type-world.ts` owns cache/evaluator lifetime, `expression-type-support.ts` owns shared checker-carrier,
global, primitive, project/open/resolve/union primitives for evaluator-side projectors, `expression-type-synthesis.ts`
owns synthetic expression/template type-shape construction, `expression-call-projector.ts` owns TypeChecker
call/construct signature selection and return projection, `expression-argument-context-projector.ts` owns the bridge
from Aurelia callable AST forms to contextual argument types, and
`checker-type-shape-access.ts` owns reusable member, apparent-member, keyed, finite-keyed, index-signature, member-write,
and keyed-write access over projected type-shape products. `checker-type-union.ts` owns the narrow bridge to TypeScript's
checker-backed union factory when all alternatives come from the same hot checker epoch. Observation maps those
lower-level access results into Aurelia `astAssign` policy instead of reopening checker member lookup beside expression
evaluation.
Mapped types such as `Record<K, V>` can expose finite property symbols without source declarations. Member/write access
should still classify those through the checker carrier and the mapped readonly token: mutable mapped properties are
writable runtime targets, while `Readonly<Record<K, V>>` remains TypeScript-strictness pressure. Do not treat an empty
declaration list on a checker synthetic mapped property as an open source-assignment result by itself.
`expression-access-projector.ts` sits one layer above that lower type-shape access substrate: it owns Aurelia
AccessMember/AccessKeyed/CallMember callee semantics, including owner/key evaluation, optional and non-strict nullish
reads, finite keyed access, and index-signature fallback. Keep runtime expression access policy there instead of
re-growing member/keyed access inside the evaluator, completion, or diagnostics.
`expression-scope-projector.ts` owns runtime `Scope` lookup projection for `$this`, `$parent`/ancestor access,
`AccessBoundary`, `AccessScope`, `$host`, slot lookup, and globals. Keep lookup-kind/open-subject policy there instead
of splitting binding-scope name resolution across evaluator, completion, or diagnostics.
Expression results intentionally carry a value-source address in addition to their reusable type-shape handle. This is
especially important for source-independent shapes such as `any`: the type product should still converge without a
source address, while a cursor diagnostic for `untypedRow.label` can target the `untypedRow: any` type annotation or
member declaration when that value route is known.
When an expression result crosses back into a `CheckerTypeReference`, preserve the value route with
`checkerTypeReferenceWithSource(...)` instead of taking the bare `typeShape.toReference()`. Repeat locals and binding
patterns are a good canary: an `any[]` repeat source should still let weak-owner diagnostics target the iterable owner
or repeat slot type annotation that introduced the local, even though the reused `any` type product remains
source-independent.
`expression-iterable-projector.ts` owns repeat/iterator expression semantics above the same type-shape access substrate:
it evaluates the repeat source, applies Aurelia's built-in repeat source categories, synthesizes `Map`/`ReadonlyMap`
entry tuples, and hands item types to binding-pattern local projection. Use its combined iterator projection when a
caller needs source type, element type, local projection, and repeatability diagnostics from one repeat effect; do not
re-enter the evaluator separately for each piece of repeat scope construction. Keep repeat-local scope work and
diagnostics hooked through this projector instead of adding template-controller-specific repeat type paths.
`expression-resource-projector.ts` owns expression-level resource semantics for value converters and binding behaviors:
compiler resource-scope lookup, converter target hydration, value-converter method projection, and duplicate behavior
checks. `toView` and `fromView` both route through the same checker call projector; if the converter target does not
expose the requested method, the framework `useConverter(...)` fallback leaves the value unchanged. Template overlays
emit direct `toView(...)` method calls whenever the method is checker-visible instead of wrapping overload surfaces in a
generic conditional helper; dynamic `withContext` still emits an explicit runtime-branch expression because the branch
itself is the framework call-shape policy. Keep those resource-expression policies there instead of threading resource lookups through the evaluator switch or
completion-specific helpers. Converter method projection keeps the outer `ValueConverter` expression as the call
context, then hands the converter input, optional caller-context, and authored converter args to the call projector as
child expression arguments so overload selection and generated overlay calls spend the same TypeChecker call semantics.
`value-converter-writeback.ts` is the shared `astAssign` bridge for `fromView`: binding data-flow and runtime-assignment
scope construction both use it, so target-to-source assignment rows and runtime-assignment scope slots cannot drift into
parallel converter-chain loops. Its projection retains every outer-to-inner stage as well as the final type. A closed
stage records its checker input and output; the first unresolved call records an open stage and any partial type; later
stages remain explicit `input-open` facts because their structural presence is known even though no closed input reaches
them. Observation joins those stages to runtime application identity and source provenance; type-system does not grow a
second resource-lifecycle model.
Callers that start from a lazy `CheckerTypeMember.valueType` must materialize the reference before converter
projection; a semantic-key-only reference is fine for display, but `fromView` overload selection needs the current
program's retained checker carrier. Use the shared expression world/projector for that handoff instead of inventing a
feature-local type hydrator.
`expression-member-owner-projector.ts` owns cursor-offset member-owner projection and delegates
value evaluation plus arrow-function scope creation back to the evaluator, so completion and diagnostic code do not
grow separate offset walkers. `expression-branch-scope.ts` owns expression-local truthy/falsy branch Scope projection,
while `speculative-binding-scope.ts` owns the uncommitted same-level Scope overlay used by that projection.
`expression-contextual-type-projector.ts` owns contextual target descent into arrow scopes, array literal elements, and
object literal properties. Both ordinary expression evaluation and cursor/member-owner descent spend that projector, so
callback parameter typing, object-option typing, and nested literal context do not drift into answer-local helpers.

## Watchpoints

- `CheckerTypeReference` is intentionally a reference, not a recursive type graph. Recursive projection should be
  introduced only when an inquiry or materializer needs it.
- Type-shape identities are stable within one logical project and active store; checker carriers are replaced for every
  fresh Program generation.
- Type-shape projection converges within one store by logical project, origin, semantic type key, and the source lane that genuinely belongs
  to the projected shape. Declaration-backed TypeChecker and evaluated-value declared surfaces converge without a
  projection source address because their semantic type identity is the checker surface plus declaration lane; the
  authored expression, binding, diagnostic, or cursor row must carry the user-facing source site that caused the
  projection. Synthetic expression/template shapes keep their projection source because their identity is produced by
  that runtime-shaped expression site.
- Source-less scalar TypeChecker surfaces such as `string`, `number`, `boolean`, `unknown`, `any`, and `never` are the
  simplest case of that rule. Their type-shape products converge with a null projection source because they have no
  meaningful declaration/source navigation of their own; the caller-owned row must carry the user-facing source
  location.
- A projected type shape keeps two source lanes separate: `sourceAddressHandle` is the expression/template/product site
  that is part of the projected shape's identity when the shape is synthetic or site-owned, while
  `declarationSourceAddressHandle` is the best TypeScript declaration span for navigation and owner-type repair
  planning. Do not overwrite either lane just to make a cursor answer look navigable; if the user-facing locus is an
  expression site, keep it on the expression/binding/diagnostic product that asked for the type.
- API repair/action rows may still reject a declaration source as an edit target when the declaration belongs to
  default-library or dependency code. In those cases the type provenance remains useful for navigation, but the
  actionable source is the app expression/member that introduced the projected owner.
- Member value routes add a narrower source lane on top of declaration source: an explicit property/parameter type
  annotation, function/method return type, or setter parameter type can be recorded with `SourceSpanRole.Type` and
  carried on the `CheckerTypeReference` for that value. Weak-owner repair planning should prefer that role when it
  exists, then fall back to declaration/name navigation only when the value-producing type span is absent.
- `CheckerTypeProjectionOrigin` should describe the type surface, not merely the caller. Template scope, observation,
  branch narrowing, and async helpers can ask for checker-returned primitive, event, narrowed, or awaited types; those
  remain `TypeChecker` projections. Use `SyntheticTemplateType` only for shapes the template/runtime substrate actually
  creates, such as unknown fallbacks, literal domains, tuple/map-entry products, or synthetic nullish unions.
- Checker-owned union and intersection keys should be structural over source-independent constituents. A union such as
  `TicketDraft | null` has no declaration of its own, but it can still converge without a projection source because its
  constituents carry declaration or primitive identity. Do not apply that rule to anonymous authored object/function
  shapes whose member declaration spans are the expression site itself.
- Checker declaration source is allowed to admit a Program-only source-file address on demand. This is not a source
  discovery fallback for app semantics; it is a navigation/provenance handoff for TypeScript declaration files reached
  through the active Program, including lib and external package declaration members.
- Member value types are currently stored as references without automatically materializing nested type-shape
  products. If member navigation or deep completion needs those products, add a projector continuation instead of
  stuffing more raw detail into completion answers.
- Runtime scope slots may still need a concrete target type when a binding expression walks through composed state,
  for example a parent binding `state.handleAction` that supplies a child bindable callback. The configuration layer's
  `bindingContextSlotTargetTypeShape(...)` is the shared continuation for that case: it spends the slot's retained
  checker member carrier and `CheckerTypeProjector.ensureProjection(...)`, keeping the member surface lazy while giving
  scope construction, overlays, and future cursor inquiries one grounded way to continue through the slot.
- Statically slot-shaped source expressions should enter that same continuation through
  `bindingContextSlotDraftForExpressionAccess(...)`. It converts `AccessScope`/`AccessThis`/`AccessMember` paths into a
  `BindingContextSlotDraft` by spending the runtime `BindingScope` first and only then asking the TypeChecker member
  surface for deeper members. That keeps child root slots, overlay aliases, and future reference/cursor consumers on one
  source-slot path instead of pairing a TypeChecker member chain with an unrelated Scope lookup.
- Checker type members do not have standalone durable kernel products or identities by default. Their branded
  `detailHandle` is an in-process follow-up key owned by the type-shape product; value-type projections and scope slots
  should use the member declaration identity when one exists, otherwise the owning type-shape identity. Do not invent
  a `MaterializedProduct` or `TypeSystemIdentity` only to parent a member value.
- Synthetic Array member surfaces use the same owner-aware hot-detail publication path as checker-backed members.
  Returning an unadmitted synthetic member is invalid because a scope slot may retain its detail handle for follow-up
  type and observation reads.
- Checker-backed members derive their navigable source span from the `TypeScriptDeclarationIdentity` record. Keep a
  direct `sourceAddressHandle` on `CheckerTypeMember` only for synthetic or non-declaration-backed members.
- `CheckerTypeProjectionRequest.memberProjection` is the explicit eager/lazy member-surface policy. Resource target
  types use lazy projection so app construction can publish the target type and checker carrier without enumerating
  every member up front; expression/member access can still resolve the exact member through `CheckerTypeShapeAccess`,
  and cursor/completion-shaped inquiries should request or materialize the richer member surface when enumeration is
  the product they actually need. Runtime binding-scope construction is also a legitimate enumeration consumer:
  `BindingScopeSlotProjector` may spend `readOrProjectCheckerTypeMembersInProjection(...)` so view-model fields such as
  route class references are visible to Aurelia expression lookup.
- `checkerMemberStrictTrueComparisonKind(...)` is the shared policy for framework branches that literally test
  `member === true`. It keeps absent members separate from dynamic maybe-true values, so products can decide early
  whether a branch is definitely off, definitely on, or must remain represented as both possible runtime branches.
- `value-converter-call-surface.ts` owns the named `toView`/`fromView`/`withContext` surface and the checker-visible
  `withContext === true` policy consumed by expression typing, source-value reduction, and template overlays. Keep that
  arity decision shared; generated overlays, TypeChecker evaluator calls, and source-value reduction should not
  rediscover converter caller-context behavior through local member scans.
- Checker member write access is also a source-routing substrate, not just a boolean writability helper. When
  `CheckerTypeShapeAccess.memberWriteAccess(...)` falls back to a raw checker/apparent-property symbol, it materializes
  the member's value/declaration source before returning. Binding data-flow spends that source as
  `sourceAssignmentTargetSource`, so `from-view`/`two-way` repair targets can navigate to the authored member even when
  the member surface was lazy before the writeability check. String-index member writes are slightly different: the
  type-system access result proves the index-signature write policy, while observation supplies the evaluated
  owner-expression source route when no concrete member declaration exists.
- The expression type evaluator is deliberately member-surface-oriented, not runtime-value-oriented. Value converters
  can close over checker-visible `toView`/`fromView` return types because the compiler resource scope supplies a
  runtime definition; the call projector treats the converter's input value as the first method argument, inserts a
  synthesized caller-context argument for literal `withContext = true`, unions both strict-true runtime branches when
  `withContext` may be true but is not fixed, and then spends converter arguments for overload selection. Missing
  converter methods are identity conversions, matching runtime-html `evaluatorUseConverter(...)`. The selected
  compiler-visible resource header identifies the built-in i18n converters. App converters with the same class names
  use their own checker-backed method types. Missing converter resources remain open. Call/construct projection is intentionally lazy: a single
  arity-compatible signature does not cause argument evaluation just to re-prove the same return type, while overloaded
  surfaces can spend argument assignability to narrow the return lane. Generic inference from synthetic arguments,
  custom expression plugins, and richer collection prototype semantics should stay explicit until binding direction or
  plugin-specific substrate supplies the missing facts. When a converter declares `unknown[]` or another
  broad return surface, repeat locals derived from that converter should surface as weak-type pressure; do not infer
  element preservation unless a TypeChecker-visible signature or explicit converter model says so.
- Value-converter and binding-behavior resource lookup belongs in expression evaluation because Aurelia's runtime
  binding-utils path resolves those resources while evaluating the AST wrapper. Missing converter/behavior resources
  and duplicate authored binding-behavior names should preserve distinct open kinds so diagnostics can map them to the
  runtime-html `AUR0103`, `AUR0101`, and `AUR0102` codes with resource-registration or rewrite guidance.
- Member-owner evaluation can be offset-aware. Cursor completion asks the evaluator for the member owner at the source
  offset inside the full expression so lexical arrow-function scopes are preserved. In listener binding scopes, the
  first non-rest arrow parameter inherits the typed `$event` override-context slot, matching Aurelia's runtime behavior
  where a listener expression result that is a function is invoked with the event argument.
- Optional/nullish reads are evaluator semantics, not only diagnostic policy. Optional member/keyed access and optional
  calls over a definitely nullish owner/callee project `undefined`; non-strict `astEvaluate` mode does the same for
  non-optional nullish member/keyed/call reads. Strict mode keeps the corresponding open kind so data-flow diagnostics
  can spend `AUR0114`, `AUR0115`, or the strict nullish call-target lane without over-reporting non-strict bindings.
  Keyed access checks the nullish owner before literal-key projection, so `foo?.['bar']` and strict
  `foo['bar']` do not degrade into a missing-member result just because the key closed statically.
- Expression evaluation can accept a contextual target type. Arrow-function parameters first spend listener `$event`
  semantics when present, then fall back through `CheckerExpressionCallProjector` to parameter types from the contextual
  callable target, and only synthesize `unknown` when neither runtime nor target-side facts can type the parameter.
  Keeping this in the call projector makes arrow-parameter context share the same arity, overload, and rest-parameter
  policy as call and construct argument context. Contextual target types also descend
  through array literal elements, object literal property values, and conditional branches before reaching nested
  arrows. This keeps binding data-flow and member-completion inference on the TypeChecker substrate instead of in
  answer-specific callback heuristics.
- Cursor member-owner projection also spends contextual call-argument types before entering an argument expression. The
  argument-context projector owns the AST-call-form handoff, the call projector owns the signature/construct parameter
  query, and the offset walker owns only the lexical descent into the argument. That lexical descent carries array
  element, object property, and conditional branch context just like ordinary expression evaluation, so cursor completion
  and value-flow diagnostics agree about nested callback parameters. This lets callbacks inside `CallScope`,
  `CallMember`, `CallFunction`, `CallGlobal`, `New`, and tagged-template substitution sites inherit TypeChecker-visible
  parameter surfaces without completion-specific callback heuristics. Tagged templates must preserve Aurelia's runtime
  call shape, `func(ast.cooked, ...results)`, when choosing overloads; the evaluator materializes a synthetic
  `TemplateStringsArray`-like first argument before handing the call to the shared signature projector.
- When a runtime-analysis phase needs expression types, enter through `CheckerExpressionTypeWorld` so scope
  construction, value-channel projection, data-flow, and future speculative lifecycle contexts share the same cache and
  evaluator lifetime. Creating a bare `CheckerExpressionTypeEvaluator` should be a deliberate inquiry-local choice, not
  the default way to get expression facts.
- One app-analysis generation shares one `CheckerExpressionTypeWorld` across compiler/runtime materializers, selected
  authoring templates, and app-level follow-up that still runs inside the same publication. The retained world records
  that generation's checker/projection authority, but its projector is run-bound when the generation is staged.
  Commit rebinds every retained resource emission to one store-backed world guarded by the committed generation
  authority; replacement or disposal revokes retained evaluators and lazy projections instead of allowing them to read
  a newer kernel world. Overlay, completion, and cursor work that is not retained by a committed generation calls
  `freshInquiryGeneration()` for a separate evaluator/cache over the same generation-bound store publication. That
  factory first proves its source world is current; a revoked world cannot mint a fresh unguarded writer into the
  store. Retaining per-resource run-bound worlds would
  make lazy follow-up projection depend on which object path a query happened to traverse.
- Resource-level timing profiles mark the generation cache before each resource and report deltas, so aggregate
  pressure can stay honest while same-generation materializers still share projection work.
- Routed app profile summaries aggregate those resource-level expression-cache deltas before app disposal. Use that
  compact `templateExpressionTypeCache` row to decide whether a one-off public answer spent real expression-evaluator
  work before adding a new cache, retaining an app epoch, or reopening the app only for profiling.
- The shared expression cache is scope-sensitive. The evaluator salts each cache key with the modeled `BindingScope`,
  visible `TemplateResourceScope`, expression kind/span or source address, runtime evaluation mode, and contextual type
  before reading the world cache. Caller local keys still name the semantic role and projection handles, but callers do
  not need to manually encode every scope dimension to avoid cross-template or cross-resource cache reuse.
- The shared expression cache is product-lifetime-aware. Public query profiles may dispose answer-local TypeShape
  products after shaping diagnostics, completions, or cursor answers; if a cached expression evaluation points at a
  disposed type product, `CheckerExpressionTypeEvaluator` treats that cache entry as stale and re-evaluates through the
  ordinary projector. Do not patch downstream answer helpers to tolerate missing type-shape detail when the correct fix
  is cache/product lifetime coherence.
- Expression projection handles must spend the same expression source-span lane as the cache key. `CheckerTypeProjector`
  can legitimately reuse type shapes by local projection key before deeper TypeChecker identity checks, so
  `CheckerExpressionTypeEvaluator` appends the expression kind/span to the projection local key before evaluating a
  node. Do not move source-span uniqueness into individual expression-kind helpers or the cache and projected product
  identities can split again.
- Unsupported expression-call results should preserve their `CheckerExpressionTypeOpenKind` when crossing into
  observation/data-flow. Diagnostics can map the modeled callable subset to runtime `astEvaluate` framework codes, but
  the evaluator should not collapse every open call/construct expression into a generic weak-owner or assignment
  failure.
- Open expression results may carry a narrower open subject when the repairable semantic surface is not the same as
  the expression span. For example, a missing TypeChecker type on a repeat-local scope slot should carry a `scope-slot`
  subject so diagnostics can target the slot while keeping selected member names as evidence. Do not recover that
  target later by parsing diagnostic summaries or selected member strings.
- `CheckerExpressionTypeSupport` is the shared substrate for turning checker types and synthetic type shapes into
  expression evaluations. Add new expression-side projectors to that support object when they need project/open/resolve
  or union semantics; do not create another local result factory just because the runtime AST control flow lives
  outside `CheckerExpressionTypeEvaluator`.
- `CheckerExpressionAccessProjector` owns expression-level member/keyed access policy. If a feature needs to classify
  missing members, index signatures, finite literal-key unions, or nullish member/keyed reads, route it through this
  projector and `CheckerTypeShapeAccess` instead of adding another local checker/member walk.
- `checkerRuntimeObjectMemberAdmission(...)` and
  `CheckerTypeShapeAccess.runtimeObjectMemberValueAccess(...)` own the distinct runtime relation for reads guarded by
  `typeof value === 'object' && value !== null && key in value`. This is not ordinary TypeScript member access:
  rejected union constituents do not contribute missing-member pressure, optional and string-indexed constituents are
  conditional, and a property absent from a checker object type remains open because TypeScript object types are
  structural lower bounds rather than sealed runtime schemas. Directly synthesized object literals may close that
  absence as impossible. Callable/constructable values are rejected because the framework object guard rejects
  functions. The successful branch carries only the admitted member value union. It also retains a member declaration
  only when every admitted lane proves the same checker symbol; nullable rejected lanes do not erase that source, while
  structurally open or disagreeing lanes do. If the checker cannot construct the value union, the projection must stay
  unknown rather than silently substituting one constituent.
- `checker-node-helpers.ts` owns low-level TypeChecker node/symbol utilities that are intentionally below projected
  type shapes. Use `checkerPropertySymbol(...)` for the recurring declared-type plus apparent-type property lookup and
  `checkerSymbolValueType(...)` for first-declaration value reads; do not reopen that helper pattern in observation,
  composition, diagnostics, resource convergence, router, or shape-access code unless the framework semantics require a
  narrower lookup. Product-architecture checker-call pressure is the canary for this: direct `getPropertyOfType` calls
  should stay inside the type-system substrate unless a new caller has an explicitly documented narrower lookup.
- `contract:checker-value-access` is the executable canary for that ownership rule. It now covers direct value access,
  assignability, collection-shape, and type-argument checker calls. It allows those calls inside `type-system/` and the
  proxy-observation collector's documented local function-body context; any other feature-side checker call should first
  prove that TypeSystemProject, checker helpers, collection helpers, or shape access cannot own it.
- Raw checker assignability is also centralized. Use `checkerRawTypeAssignable(...)`,
  `checkerTypeReferenceAssignable(...)`, or the primitive/string-domain helpers in `checker-primitive-types.ts` instead
  of calling `checker.isTypeAssignableTo(...)` from observation, i18n, template, or expression policy code. The product
  may publish earlier assignability facts than the framework checks at runtime when doing so gives clearer diagnostics
  and authoring guidance; the split point should still live in a shared TypeChecker helper rather than a local AST walk.
- `TypeSystemProject` owns ordinary Program-node remaps before `getTypeAtLocation(...)`. Feature code that receives
  nodes from evaluation, resource convergence, diagnostics, or template materialization should call
  `readProgramTypeAtLocation(...)` instead of reading directly from `typeSystem.checker`; the only expected non-owner
  direct call is the proxy-observation collector's module-local remap, because it walks dependency-function body nodes
  inside a local type context before asking the checker.
- `symbolForExpression(...)` owns the recurring `getSymbolAtLocation` plus alias-resolution idiom. DI wrapper
  recognition, resource API diagnostics, validation source scanning, and configuration recognition should consume that
  helper when they are already holding checker-owned expressions; Program-remap consumers should use
  `TypeSystemProject.readProgramSymbolAtLocation(...)` instead. Direct `getSymbolAtLocation(...)` rows should stay in
  TypeSystemProject, checker-node helpers, or the proxy-observation local type context.
- `CheckerExpressionScopeProjector` owns expression-level `Scope` lookup and context/slot/global projection. If a
  feature needs `$this`, ancestor lookup, `$host`, boundary lookup, scope-slot open subjects, or global reads, route it
  through this projector instead of duplicating runtime name lookup beside the evaluator.
- `CheckerExpressionCallProjector` owns the distinction between runtime argument context and callback parameter binding
  context. Target rest parameters unwrap to their element type for ordinary arguments and positional callback
  parameters, but arrow rest bindings preserve the target rest array or synthesize a tuple-shaped remaining-argument
  product when the target signature is fixed-arity. Optional callable target parameters and maybe-nullish callable
  targets, such as `Array.prototype.sort(compareFn?)` or `maybeFormatter?.(value => value.member)`, should spend the
  non-nullish callable signature when typing arrow parameters; a union with `null`/`undefined` at the callback value or
  callee boundary must not force callback locals back to `unknown`.
- `checker-signature-parameters.ts` owns overload candidate-basis and runtime-argument-to-parameter projection below
  the expression call projector. Use it when a non-expression product, such as `AuCompose activate(model)`, needs the
  same callable parameter semantics without creating a fake Aurelia expression or choosing the first TypeScript
  signature by accident.
- Direct type-parameter inference in `CheckerExpressionCallProjector` is intentionally narrow: only direct
  type-parameter parameter slots are inferred from non-callback arguments before callback scopes are projected. This is
  not a local TypeScript inference clone; it exists so product-owned Aurelia expressions spend enough call context to
  avoid `Product | U`-style weak owners on common callback APIs without inventing answer-layer repairs.
- The bounding rule is not "model every intrinsic that appears in a template." Checker-backed expressions should stay
  on TypeScript declarations and the call projector. Product-owned synthetic shapes should receive only the members
  that semantic-runtime itself manufactured, such as synthetic arrays/tuples from inline literals or template locals.
  Static source-value reduction should close deterministic values only when a consumer needs them; otherwise keep the
  type/reference answer checker-backed and the value answer open.
- Use the authority test before adding another standard-library case: Program-owned TypeChecker carriers answer types,
  overloads, generics, readonly/mutable library variants, and ordinary inference; semantic-runtime answers only the
  Aurelia-specific crossing, such as synthetic product shapes with no checker carrier, template/control-flow scopes,
  observer/data-flow consequences, or source values that a concrete product consumer spends.
- Overload narrowing must account for TypeScript callback overloads whose parameter surfaces are identical but return
  contracts differ. `Array.prototype.filter` is the important canary: Aurelia template arrows cannot spell a TypeScript
  type-predicate return, so inline arrows should reject the type-guard overload and choose the ordinary predicate
  overload. Contextual callback typing may still use a common callable parameter surface across those overloads so the
  callback-local `product` in `products.filter(product => product.tags.includes(label))` remains `Product` while the
  call return closes as `Product[]`, not `S[] | Product[]`. Keep this policy in the call projector instead of teaching
  diagnostics or observation to special-case array methods.
- Native Array methods on synthetic arrays are not TypeScript overload projection, because no checker carrier exists for
  the synthetic receiver. `CheckerExpressionArrayMethodProjector` owns the product-side method semantics for
  `map`/`filter`/`find`/`flatMap`/`reduce`/`sort`-style calls over synthetic array and tuple shapes, including callback
  scopes that mirror framework `astEvaluate` parameter order. This prevents inline literal arrays from being precise in
  overlays but missing in direct expression, repeat, diagnostic, or cursor projections.
- Synthetic Array callback support stops at the Aurelia crossing. It should prove callback parameter flow, member
  access, and the Array method's product-owned return shape, but it should not reduce arbitrary standard-library calls
  such as `String.prototype.localeCompare` on synthetic primitive values just because they appear inside a callback.
- Result-independent callback methods such as `filter`, `find`, `some`, `every`, `forEach`, `sort`, and `toSorted`
  should validate that the required callback exists and then project the product-owned call result without evaluating
  the callback body for the whole-call type. Cursor/member-owner descent may still enter that same callback body through
  `callbackScopeForArgument(...)` when the inquiry locus is inside the callback.
  Atlas collection-method coverage names this as the `callbackBodyDrivesTypeProjection` axis so predicate/comparator
  methods do not get conflated with `map`/`flatMap`/`reduce` return-shaping callbacks.
- Compact related type references such as `iteratedValueType` may need hydration before another product-owned
  synthetic shape consumes them. `CheckerTypeShapeAccess.iteratedValueType(...)` is the shared handoff: it resolves
  already materialized product references and, when the owner has a checker carrier, projects the checker iterable
  element type lazily. Keep `Array.flat`/`flatMap`, repeat source projection, and future iterator-like products on this
  helper instead of letting compact checker references turn into missing-slot diagnostics downstream.
- Cursor/member-owner descent through inline synthetic Array callbacks must reuse that same callback scope instead of
  inventing a fake checker signature. `callbackScopeForArgument(...)` is the handoff from CallMember argument position
  into the product-owned callback locals used by whole-expression evaluation.
- `contract:contextual-call-argument-completion` keeps the public cursor/completion side honest for TypeChecker-backed
  callback arguments, checker-backed arrays, and synthetic array method callbacks.
- Template completion and file/app diagnostic scans also enter through `CheckerExpressionTypeWorld`. The query object
  stays product-handle-shaped. A caller may share one query-local world across repeated probes, but a query that starts
  from a committed runtime emission must first derive a fresh committed generation; the materialization world's
  run-bound cache is not a session cache.
- Binding direction is part of expression meaning. Promise `then`/`catch` value expressions are from-view write
  targets that seed scoped locals; child interpolations read those locals afterward. Future expression inquiry should
  carry that direction instead of evaluating every parse as an ordinary read.
- Synthetic union shapes preserve only members and secondary type references common to every branch. If a future inquiry
  needs branch-aware completions, add an explicit answer continuation instead of weakening the union product into a bag
  of possible names.
- Synthetic array literals should use the same union machinery for their element/indexed/iterated type when every
  closed element shape is known but the exact element references differ. This keeps inline literal repeat sources such
  as `item of [{ id: 'first' }, { id: 'second' }]` aligned across CheckerExpressionTypeEvaluator,
  CheckerExpressionIterableProjector, template overlays, and eventual diagnostics instead of making overlay-generated
  TypeScript more precise than the product model.
- When all union alternatives still carry hot TypeChecker types from the same checker epoch, use
  `checkerBackedUnionTypeForReferences` before falling back to a synthetic union display. This matters for runtime
  value-channel facts such as `option model.bind="null"` plus `option value.bind="product.id"`: the target value is
  really `string | null`, and target-to-source assignability should compare that checker-owned union rather than hide
  behind the bound source type.
- Template-controller branch narrowing is deliberately explicit and local. The current closed branch profile handles
  scope-name truthiness, loose nullish comparisons, simple boolean negation, truthy `&&`, falsy `||`, `typeof`
  primitive guards, strict literal equality, property-presence `in` guards, `instanceof` constructor guards, and
  adjacent `else` negative narrowing. Broader control-flow analysis should continue to land as named semantic profiles
  rather than as accidental evaluator behavior. Branch narrowing may unwrap binding behaviors through the rendered binding
  source-expression projector, but a scope-changing behavior such as `& state` must not leak its source scope into the
  child synthetic view; the child binding still needs its own source-scope-changing behavior to read store members.
- Template-controller branch replay is not the same as branch narrowing. When no narrowed slot can be published, the
  scope still needs a `TemplateControllerCondition` creator carrying the condition instruction and polarity so overlays,
  diagnostics, and future completion surfaces can reconstruct the child-view guard.
- Expression-local branch narrowing reuses that same profile without publishing template-controller Scope products.
  Conditional branches and short-circuit right operands go through `CheckerExpressionBranchScopeProjector`, which spends
  `CheckerExpressionScopeNarrower` and `speculativeBindingScopeOverlay`; do not recreate branch-local lookup inside
  completion or diagnostic answer code. `??` uses an exact nullish branch lane, not generic falsy narrowing.
- Promise template-controller result slots now cross from runtime activation semantics back into TypeChecker-backed
  expression scopes: `then="value"` receives the awaited `promise.bind` value type, while `catch="reason"` receives
  `unknown` because JavaScript promise rejection is not statically typed by `Promise<T>`.
- `with.bind` and state binding scopes are ordinary binding-context replay lanes for overlays. `with.bind` locals come
  from the value scope's binding context, and listener scopes nested under that value scope must inherit the generated
  parent alias so `$parent` still targets the outer Aurelia scope. State locals come from the modeled
  `StateBindingScope` context member expressions. Do not recover those locals from raw template names in answer code.
- Repeat rest patterns stay open until the product has a precise array/object rest taxonomy. A destructured local gets
  a type when the runtime-shaped path to that local is known.
- Binding-pattern local projection is split from the expression evaluator. The evaluator owns expression execution
  shape; `binding-pattern-locals.ts` owns destructuring local collection and spends `checker-type-shape-access.ts` for
  member/index value-shape resolution.
- Finite keyed access belongs in the expression/type-system bridge. Public plugin and app pressure commonly reaches a
  mapped record through a repeat local before the child repeat reads item members; the checker relation should prove the
  finite key domain and projected value type, while genuinely broad string/number index access remains weak-type
  pressure.
- Keep projected type-shape access in `checker-type-shape-access.ts`. Cursor owner projection, ordinary member reads,
  indexed access, finite keyed access, and binding-pattern destructuring should not regrow separate checker/member
  resolvers inside answer code or expression semantics. Use `memberValueAccess` when the caller needs to distinguish a
  missing member from a checker-visible member whose value type could not be projected; use `memberValueType` only when
  every non-closed access can honestly be treated as absent.
- Missing-member diagnostics on a nullable union use the projected member of its non-nullable value type.
  Keep the original union for a separate diagnostic about the nullable receiver.
- Related checker references on projected shapes are allowed to be handleless until a consumer needs detail. Access
  helpers must not treat a handleless `indexedValueType` or member reference as a terminal result; they should fall
  through to the retained checker carrier and materialize the reached value shape at the current semantic site.
- Do not collapse indexed-value projection into dot-member semantics. `indexedValueType` carries the value reachable by
  a dynamic key together with `indexedAccessKeyKind`; only string-capable index kinds may synthesize an index-signature
  selected member for cursor-info. Number-only indexability is still useful for keyed access and iteration, but a
  missing dot member on that owner should surface as `missing-expression-member` or another explicit weak-owner
  diagnostic instead of pretending the member exists.
