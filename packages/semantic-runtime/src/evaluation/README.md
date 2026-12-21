# Static Evaluation Substrate

See [../README.md](../README.md) for the folder-wide rebuild map and Atlas and auLink rule.

Static evaluation is the ECMAScript-shaped substrate between boot admission and Aurelia-specific recognizers/materializers.
It builds module records, imports/exports, environment records, evaluator-local values, completions, and explicit
open seams without executing user code.

The evaluator is intentionally not an Aurelia recognizer. Resource, DI, template, and configuration materializers
consume evaluator results and decide which kernel claims or materialized products are warranted.
Product-specific passes may provide an evaluation policy for expression-statement ownership. The Aurelia configuration
pass uses that hook to suppress source-noise seams for top-level facade setup chains rooted in an imported `Aurelia`
constructor, but the generic evaluator still does not know Aurelia vocabulary. Configuration recognition owns the
actual `new Aurelia(...).register(...).app(...).start()` facts.

It is also not the TypeChecker projection layer. Evaluation interprets source/module/value flow; `../type-system`
projects static type and member surfaces from the checker for template/expression inquiry.

## Responsibilities

- Parse TypeScript source files as ECMAScript modules with imports, exports, and top-level bindings.
- Evaluate local side-effect imports as module execution edges even though they produce no import binding. Decorated
  resources, registry bodies, and other module-level facts in `import './x'` dependencies must enter the shared
  project evaluation result before Aurelia recognizers run.
- Build module environment records with declared, initialized, imported, function, class, and open bindings.
- Evaluate modeled expression shapes such as literals, arrays, object literals, class construction, property access,
  simple operators, `typeof`, conditionals, regular-expression literals, module-namespace property/element reads, selected
  standard intrinsics, optional-chain nullish short-circuiting, simple function returns, evaluator-local function-body
  declarations, and evaluator-local own properties on object/function/class/instance values.
- Keep common ECMAScript collection/string glue in the evaluator substrate, including `Object.keys/values/entries/fromEntries`,
  `Array.from`, array map/filter/find/findIndex/some/every/reduce/flat/flatMap/forEach/includes/indexOf/join/slice/sort,
  non-mutating array copy methods such as toReversed/toSorted/toSpliced/with, array push/pop/shift/unshift/splice/reverse/fill
  mutation, string startsWith/endsWith/includes/indexOf/split/replace/replaceAll/slice/trim/case transforms, and deterministic
  `new Date(...)` value construction for date-only ISO strings, timezone-qualified ISO strings, and numeric epochs.
- Preserve host-environment and external-module carriers as explicit evaluator-local boundary object/value carriers, so
  boundary-dependent expressions propagate without being mislabeled as generic dynamic branches, missing identifiers, or
  object-property fallbacks.
- Source-local ambient value declarations (`declare const`, `declare function`, `declare class`, and `declare enum`) are
  host boundaries because TypeScript erases them and an external runtime supplies their values. Keep that distinct from
  an ordinary uninitialized `let`/`var`, whose JavaScript value is `undefined`.
- Preserve string-shaped expressions with known static text and dynamic boundary holes as `EvaluationStringPatternValue`
  rather than flattening them to unknown or a generic boundary value. Consumers such as router instruction
  materialization can use the static prefix while still treating the holes as runtime supplied.
- Traverse a deliberate statement set with explicit unsupported cases for statements that can affect evaluation,
  including exact `switch` fallthrough when the discriminant and case expressions close statically.
- Materialize ECMAScript binding patterns into environment cells for variable declarations, function and constructor
  parameters, and supported loop declaration initializers. Array/object defaults, rest bindings, known object/array
  sources, and boundary-derived properties should stay evaluator substrate instead of becoming recognizer-local
  destructuring shortcuts.
- Preserve unresolved syntax, dynamic calls, dynamic imports, unknown references, and unsupported effects as open
  seams.
- Provide generic expression/value readers over evaluated module environments so materializers do not instantiate
  private evaluators or duplicate object/string/target projection helpers.
- Provide framework-shaped evaluation handoffs that still belong below Aurelia recognizers when the framework concept is
  an evaluator service or source-level framework utility. `ModuleLoader` models the kernel `IModuleLoader`
  transform-input branches and publishes `AUR0021`; `FrameworkApiIssueMaterializer` models exact source calls for
  EventAggregator falsy channel/type inputs (`AUR0018`/`AUR0019`), `firstDefined(...)` calls with no defined value
  (`AUR0020`), and `Metadata.define(...)` calls with no metadata key through exact raw framework Error authority.
  Resource-definition materialization still belongs to downstream resource/registration lanes.
- Keep generic TypeScript syntax and evaluator-value operations, such as expression unwrapping, modifier checks, and
  value relations, in `ts-syntax.ts`, `values.ts`, and `value-relation.ts` rather than reintroducing local copies inside
  recognizers or intrinsic handlers.
- Provide a project-level evaluation envelope that boot-admitted Aurelia passes can share, so resource recognition,
  configuration recognition, and later DI/template materializers do not each invent their own source-evaluation loop.
- Resolve local TypeScript-authored module specifiers faithfully enough for source analysis, including emitted `.js`
  specifiers that point at `.ts` or `.tsx` source files, local JSON/HTML/CSS asset modules with default exports, plus
  TypeScript-resolved source imports from project `baseUrl`/`paths`/workspace package wiring when they resolve to
  authored TS/JS or supported local asset files.
- Model CommonJS-shaped `exports` and `module.exports` carriers when authored source uses them, and expose their
  evaluator-local named/default exports to the module graph without treating arbitrary package code as executed.
- Emit kernel records only for durable boundary facts such as source spans, evidence, provenance, and open seams.

## Non-Responsibilities

- Recognizing Aurelia resources, DI registrations, template semantics, or framework APIs.
- Treating evaluator-local values as durable kernel products.
- Projecting userland member/property surfaces for template expression completion; that belongs to `../type-system`.
- Replacing TypeScript's standard library, generic inference, overload resolution, or checker-backed declaration model.
- Running arbitrary user code, setters, async bodies, generators, or host/runtime APIs. Constructors and local getters
  are only interpreted through evaluator-known class values under the normal expression/statement guardrails. Async
  function calls return a Promise-shaped evaluator value with an explicit async-execution boundary rather than executing
  the body.
- Ranking answers for IDE, Atlas, tooling, AI, diagnostics, AOT, or refactoring consumers.

## Intrinsic Boundary

The evaluator should not become a parallel TypeScript standard library. TypeScript owns checker-backed standard
library declarations, generics, overloads, readonly/mutable library surfaces, and userland type inference. The evaluator
owns deterministic ECMAScript-shaped value closure when a semantic-runtime consumer needs source values for app-world
construction, DI/configuration/resource admission, binding-source value reduction, or an explicit open seam.

That boundary is the reason standard intrinsics are modeled selectively. Add an intrinsic only when it closes a
source-value question that the TypeChecker cannot answer as a value and that a product consumer can spend. Keep complex
or host-time behavior explicit as boundary/open values. When a checker-backed expression can answer the static type,
prefer the type-system path; when a synthetic product has no checker carrier, expose the smallest product-owned shape
needed by Aurelia semantics rather than rebuilding the whole library surface.
If an intrinsic pressure item mostly asks about generics, overloads, readonly/mutable library variants, or ordinary
inference, stop in the type-system path instead. Evaluator intrinsics should close deterministic runtime values for
DI/configuration/resource/template/data-flow consumers, not act as a shadow checker.
Date construction follows this boundary: `new Date('YYYY-MM-DD')`, timezone-qualified ISO strings, and numeric epochs
can close as evaluator-local Date values because product consumers may need those source values for app state
construction. `new Date()`, local-time constructor overloads, and arbitrary host parsing remain runtime-open.

## Design Pressure

The evaluator should look close enough to ECMAScript that missing behavior has a named place to land. Unsupported
syntax is not a placeholder; it is an observed seam that later materializers and queries can inspect.

Kernel emission stays narrow. Internal values can keep TypeScript nodes, source files, and mutable maps because
they are current-run evaluator machinery. The kernel receives normalized links and explanation records.

`expression-reader.ts` is the materializer-facing read surface for evaluated TypeScript expressions. It may expose
generic object, string, array, and target reads, but it must not learn Aurelia resource, DI, template, or
configuration vocabulary.
Framework-shaped evaluator services are the exception only when the Aurelia runtime concept itself owns evaluation-like
flow. Keep those services in this folder, give them direct `auLink` anchors where there is a mirrored runtime concept,
and publish product issues from a focused materializer instead of making the generic evaluator recognize framework
APIs. The current `ModuleLoader` issue pass reads evaluated source expressions for `aliasedResourcesRegistry(...)` and
`IModuleLoader.load(...)`, applies the kernel transform-input semantics, and records exact
`invalid_module_transform_input` / `AUR0021` diagnostics when the input is statically closed and invalid. The framework
API issue pass is narrower: it recognizes direct TypeChecker/import-grounded calls whose framework guard is source-local,
such as falsy EventAggregator channel/type arguments, `firstDefined()` with no defined argument, and
`Metadata.define(...)` with no metadata key. Because these diagnostics scan boot-admitted project sources, their spans
carry the admitted source-file address into `sourceSpanAddressForSite(...)`; do not re-resolve these issue locations
from filenames.
`EvaluationIssuePublisher` is the evaluation-layer issue product primitive over the shared kernel
`publishIssueProduct(...)` helper. New evaluation diagnostics should publish through it so evidence, provenance,
identity, and materialized-product records do not regrow inside each source scanner.
Follow-up expression reads must reuse the `StaticModuleEvaluationResult` policy and runtime host. Otherwise a
materializer can silently lose product-specific host intrinsics that were present during module evaluation, causing
configuration values to degrade when a recognizer asks a second question about the same expression.
`StaticEvaluationExpressionReader` keeps one evaluator per reader for those follow-up reads, matching the
binding-source evaluation frame's per-source evaluator lifetime so guardrails and seam checkpoints do not reset for
every property or target probe.
The reader does not create an isolation boundary. Production consumers acquire one
`StaticProjectEvaluationGeneration` per project/profile locus. Its admitted evaluator graph is a reusable baseline:
`readBaseline()` is restricted to consumers that only inspect completed facts, while every replaceable or speculative
analysis owner calls generation `forkSession()` once and shares that graph-preserving session across its readers and
evaluator-backed consumers. The fork copies mutable environments, objects, collections, functions, classes,
instances, namespaces, promise fulfillment values, completions, and runtime-host returns while preserving aliases and
cycles, including Promise back-edges and class/instance knots. Runtime hosts transfer any semantic identity they own
outside the generic value graph (for example Aurelia registration and registry-body metadata), and the transfer context
forks mutable child values retained by that metadata. Metadata transfer is cycle-aware because framework metadata can
legitimately point back to its carrier, as with an interface resolver builder used as its own instance value.
Call-frame environments inherit the session realm. Values already proven to belong to that realm are adopted so
host-installed aliases and captured closures stay exact; canonical or foreign values returned by a runtime host are
forked instead of being claimed by the first session that sees them. Session-bound runtime hosts retain their canonical
product host, and one module graph uses one host identity, so a candidate-owned session can itself be forked for an
isolated downstream phase without routing returned values back through the parent session. Forking per reader is incorrect: one authored
configuration/resource value would acquire several unrelated
identities, breaking joins such as two app roots that intentionally share one router configuration. Project-wide
template-runtime analysis inside a complete app-analysis candidate and its downstream post-template binding/router
evaluation each own an explicit forked session, separate from the admitted project-evaluation graph and from one
another, so rejected work cannot mutate the incumbent or leak mutable evaluator state across lifecycle phases. The
shared template-runtime session is why its current lifecycle child spans every runtime dependency SCC; splitting those
SCCs requires an explicit evaluator-realm partition rather than independent forks that only appear isolated.
`StaticCallableTarget` is the candidate-local companion for consumers that must execute an already-retained function
rather than rediscover it from syntax. Durable products retain a `StaticCallableSlot`; the current app-analysis
candidate resolves that slot through `StaticCallableExecutionBindings`, whose owning evaluation generation checks
currentness before exposing the exact closure. A target may retain the exact receiver for a member function; function,
receiver, and arguments enter the same invocation fork so `this` aliases are preserved without mutating the admitted
candidate graph. `evaluateStaticCallableTruthiness(...)` preserves the evaluator policy and runtime host and admits
only closed truthiness reached without audit
pressure or modeled mutation. The fork prevents speculative writes from escaping; the mutation check prevents
independently replayed stateful predicates from being mistaken for Aurelia's ordered runtime state. Evaluator values
never enter durable product comparison. Compiler reads retain the observed policy result, so reuse follows semantic
truthiness while a new candidate always supplies the executable authority.
`StaticEvaluationValueGraph` is the ownership capability for those mutable values and environments. Evaluator-created
values enter through `retainProduced(...)`, including an instance before its field initializers execute so recursive
`this` references keep one identity. A runtime host may mutate an already-owned environment with foreign values;
`reconcileEnvironmentAfterExternal(...)` forks those values into the owning graph after the host returns. Do not merge
these lifecycles or infer graph ownership from a value's environment: produced values and externally inserted values
cross the boundary in opposite directions.
The reusable computation records the profile, compiler/toolchain environment, and exact positive and negative project
and host reads. Consumer-local read scopes share one immutable memoized project-input value view but retain separate
manifests for app and tooling profiles. Project-input event identity is a run-local admission guard rather than a
semantic read: advancing the event generation with exactly equal inputs may reuse the admitted evaluator, while a
candidate prepared against a revoked generation cannot commit. Exact reads decide semantic serviceability. An
unannounced host write therefore makes the private incumbent unavailable to public consumers without deleting it; an
exact revert can make it serviceable again, and a changed candidate can replace it atomically. The outer app generation
still fails closed whenever its captured project-input event is no longer current, even if an upstream evaluator is
semantically reusable.
Event-only reuse rebinds ambient-global and profile evaluator read scopes through the new project-input generation's
shared captured host. It also advances the admitted result's current `ProjectBootFrame`, without rebuilding or mutating
the evaluator value graph. This is a value-recapture operation, not a carried boolean proof: acquisition and final
publication each validate through a fresh `ComputationReadValidationScope`, so a source mutation between them still
rejects the candidate.
Acquisition returns a `StaticProjectEvaluationAccess` bound to the synchronous validation proof that admitted or reused
the generation. Profile, baseline, context, and session-fork reads spend that access instead of reopening the same
project/profile/baseline closure independently. App preparation may share one proof across its app-evaluation,
convention-tooling, and TypeSystem acquisitions because those generations repeat exact leaves; final commit and every
later public currentness check use fresh proofs. The operation-local proof does not replace the evaluator generation's
domain-owned serviceability roots or the lifecycle's broader transition read set. The access is not a retained
generation handle and must not escape the synchronous operation that acquired it.
Ambient value declarations are a separate project/compiler computation shared by all evaluator profiles. It reads the
configured TypeScript libraries and admitted project declaration files once, retains their exact positive and negative
input reads, and is observed transitively by the app and Vite evaluation generations. This is intentionally upstream of
profile-specific module evaluation: app and tooling policies may differ, but `window`, `process`, and project ambient
declarations do not acquire a second meaning merely because another evaluation profile asks the question.
Product runtime hosts may expose framework-shaped intrinsics only at the host boundary. Aurelia's host handles browser
ambient globals such as `document`, `window`, `self`, `customElements`, and `console` as host-environment boundaries so
app admission can preserve host-dependent setup expressions without reporting them as missing identifiers. It also
handles a direct ambient `resolve(ClassKey)` call when the evaluator is already in an activation-like frame with `this`,
and it asks the generic class-instantiation substrate to build that class value. Module/static contexts still fall
through to the normal external-boundary path so DI issue publication can report absent active-container sites.
Registered/interface-key lookup is handled by the binding-source activation context when an active modeled container is
available; keep that DI-world join out of the generic static evaluator.
`StaticEvaluationPolicy` also owns evaluator guardrails. Statement, depth, loop, and intrinsic-callback budgets are
there to prevent runaway interpretation of arbitrary source, not to express user-facing query pagination. Intrinsics
that speculate on a receiver or callback should use the evaluator checkpoint/restore lane so an abandoned attempt
does not leak transient open seams or consumed statement budget into the rest of the module.
`IntrinsicCallbackFrame` is the shared lifetime primitive for callback-bearing intrinsics: it owns the checkpoint,
counts callback invocations against `maxIntrinsicCallbackEvaluations`, and lets the intrinsic decide whether exhausted
precision becomes unknown membership/order, an unknown scalar result, or `undefined`.
`operators.ts` owns primitive operator reduction shared by the static evaluator and binding-source value callbacks.
Relational operators intentionally close the deterministic numeric and string comparison lanes; mixed coercion and
host-object comparison should stay open until a product consumer proves the narrower required subset.
`intrinsics.ts` is the intentional dispatcher and public contract surface for `StaticEvaluator`; implementation lives under
`intrinsics/` by ECMAScript family (`array`, `object`, `string`, `collection`, `promise`, `regexp`, and module-boundary
calls). Keep new standard behavior in that family split so the dispatcher stays a routing table rather than a second
evaluator body. Before extending an intrinsic family, classify the authority: TypeScript owns checker-backed stdlib
typing, evaluator intrinsics own deterministic source-value closure, binding-source array reducers own Aurelia
binding-scope value closure, and observer/controller semantics own dependency or lifecycle facts. If the requested
behavior is a modern web-standard operation missing from Aurelia framework observation, record it as framework update
pressure rather than permanent semantic-runtime divergence.

`project-evaluation.ts` owns the shared project pass over boot admissions. `StaticProjectEvaluationPass` is the small
public facade; `StaticProjectEvaluationFrame` is the per-run lifetime object that owns the admission index, module source
host, graph evaluation, result publication, linked-source admission, and profile assembly. It is still evaluator
substrate: it admits boot sources whose role is `app-source` and whose language is TS/JS into module graph evaluation,
then emits evaluator open seams. Tests, declarations, package manifests, templates, styles, and known tooling config
files remain admitted source records but do not enter app-world static evaluation. Its profile intentionally splits the
module-graph envelope from source-host work: source-file reads/parses, TypeScript module resolution, evaluator path
probes, declaration-source mapping, and cached file-system probes are visible so performance work can choose between
CPU, memory, and precision instead of adding broad caches blindly.
Graph-discovered physical source locations reuse the project-qualified source-admission authority; they are not outputs
of the replaceable evaluator generation. The evaluator generation owns whether a module is reachable and the exact
text/existence/resolution reads that established that reachability. Keeping those lifetimes separate lets downstream
records retain valid source-address references while a later evaluator generation removes or relocates an import.
NodeNext package conditions are part of that graph identity. Parsed sources retain TypeScript's implied module format,
each import/re-export/dynamic-import/require carrier retains its exact `ResolutionMode`, and graph plus host caches key
an edge by `(from, specifier, mode)`. A CommonJS require therefore cannot overwrite an import edge with the same text;
the shared resolver still decides the target, while evaluator package admission remains a separate policy boundary.
The module-source host reports specifier-shape counters as well as resolution outcomes. Use `querySuffixCalls`,
`assetSpecifierCalls`, `extensionlessRelativeCalls`, and `emittedJavaScriptRelativeCalls` to understand the authored
module graph before changing caches or source-admission policy. Asset/query-shaped relative imports path-probe before
TypeScript resolution because TypeScript may not understand the loader shape; ordinary relative imports ask TypeScript
first, then use the measured post-TypeScript path-probe fallback only to close local authored source or asset modules
that TypeScript did not resolve. Path-probe timing is split before/after TypeScript so the completeness fallback can be
profile-gated if it proves expensive and rarely closes modules. `EvaluationModuleResolutionPolicy` owns that gate so
the CPU/completeness trade-off is code-visible instead of hidden in a helper fallback. `unresolvedRelative` and
`unresolvedBare` split local openings from intentional framework/package external boundaries that also return `null`
from module resolution.
Path probes should avoid filesystem work for impossible candidates. Explicit supported asset/source extensions resolve
as exact candidates and do not expand into `specifier.ext/index.*`; emitted JavaScript extensions can map back to
TypeScript source siblings; extensionless specifiers expand through the supported evaluation-module extensions plus
index files. When TypeScript has already resolved a non-declaration file, do not re-probe file existence before
admitting that evaluation-module path; use resolver/path-probe existence checks only when the host is choosing among
candidate paths. `readSourceFile(...)` reads through the cached filesystem adapter directly and treats an undefined read
as the miss, instead of probing existence and then reading the same path.
The profile also reports evaluated-source composition: evaluated/open counts, project/node_modules/external source
counts, TS/JS versus asset source counts, and source-text characters per bucket. Use that before changing package-source
mapping or root admission policy; a large evaluated-source count only becomes actionable once the source mass is
attributed to app-authored code, source-shipped package code, workspace-external source, or asset modules.
`module-graph.ts` is runtime-shaped, not TypeChecker-shaped. Type-only imports and type-only re-exports are not runtime
edges and must stay out of the evaluator import/export graph. Otherwise ordinary type cycles can become artificial
runtime cycles and turn closed class values into open import bindings during DI/source-value activation. Import entries
retain the exact local binding node, including named import specifiers and aliases, rather than only the enclosing
declaration. Evaluated imported values can therefore carry canonical exported identity and exact local provenance
through shorthand object properties without a consumer-local alias resolver.

`declaration-instantiation.ts` owns ECMAScript declaration-instantiation shape for a source file or interpreted block:
import bindings, function hoists, and top-level class lexical cells. Top-level class declarations are declared before
the module body runs but their static properties are not evaluated until the class declaration statement executes; do
not read static class fields during declaration instantiation just to make class names appear hoisted. Keep this
separate from statement execution so module linkage and hoisting do not drift between `StaticEvaluator` and
`StaticModuleGraphEvaluator`.

`commonjs.ts` owns evaluator-local CommonJS carrier semantics. `StaticEvaluator` materializes authored `exports` and
`module` through it, and `StaticModuleGraphEvaluator` reads local CommonJS exports through the same helpers. Do not add
separate `exports` / `module.exports` readers in graph or recognizer code.

`enumerable-own-properties.ts` owns the evaluator's ECMAScript-shaped enumerable-own-property projection. Object
intrinsics and recursive Aurelia registration carriers consume the same ordered entries for arrays, objects,
instances, functions, boundary objects, and module namespaces. Module namespace projection retains live re-export
identity, excludes ambiguous star exports, and stays open when export membership or order cannot close; recognizers
must not rebuild a syntax-only object-map walker beside it.

`literals.ts` owns array and object literal construction through a small host delegation boundary, similar to
`intrinsics.ts`. Keep literal element/property traversal there, but keep recursion, property-name reading, seam policy,
and unknown/boundary construction on `StaticEvaluator` so the extracted code does not become a second evaluator. Object
spread accepts both boundary objects and boundary values as unresolved spread carriers. Array spread classifies an
unknown iterator source, including boundary values and non-modeled boundary objects, as `dynamic-loop`, never as a
mutation. Literal construction audits that reached runtime work while retaining the same pressure on the resulting
shape; `evaluationValueEvidence(...)` prevents carrier-owned pressure from also qualifying the lexical binding edge.
Known object properties retain per-property final-write state. A later unknown computed key, unresolved spread, or
unsupported member opens every property written before it because the runtime write may replace any key; a later exact
property write closes that property again. Object spread and `Object.assign(...)` preserve the same source order instead
of using object-wide `mayHaveUnknownProperties` as a substitute for effective-value certainty. Property readers must
spend that state: an open retained property is a useful candidate, not a closed runtime value.
Object, function, class, and instance carriers retain property membership and enumerable order independently from
per-property value state. Conditional presence or an unresolved computed name opens membership; different insertion
orders can leave membership exact while opening only order. `enumerable-own-properties.ts` spends those axes directly,
so an uncertain property value does not make `Object.keys(...)` structurally open and an order-dependent result cannot
masquerade as exact. Forks, object spread/rest, `Object.assign(...)`, and `Object.fromEntries(...)` must conserve both
axes.

`class-values.ts` owns static class property materialization, instance property materialization, parameter properties, and
guarded constructor execution over evaluator-local class values. Keep class lifecycle details there while preserving the
owning evaluator's recursion, binding-pattern host, and open-seam stream.

`function-values.ts` owns evaluator-local function invocation: argument binding, `this` binding, async fulfillment
boundaries, block completion handling, and expression-bodied return values. Property accessors and intrinsics should
call this lane through evaluator host methods instead of duplicating call-frame construction.

`EvaluationValueEvidence` is the canonical payload for every value-bearing edge. Lexical bindings, function and
constructor arguments, parameter/rest slots, intrinsic callback inputs/results, array/Set elements, return/throw
completions, ESM imports/re-exports/namespaces, and CommonJS exports/require reads must carry both the best-known value
and the exact pressure qualifying that edge. Container-owned pressure stays on addressable child slots or shape
carriers; it must not be flattened onto unrelated siblings. The
module-wide audit seam stream remains complete evidence of what evaluation encountered, while the causal stream is
consumed into edge carriers and replayed only when that edge is read. A retained candidate may be projected, but it
must not select a branch, invoke a getter/function, perform arithmetic, or otherwise execute as a closed value.
Moving already-audited pressure into an array shape, property, or other child carrier is not another encounter and must
not append a duplicate audit row; reading that carrier later is the point at which causal pressure is replayed.

`value-relation.ts` is the authority for ECMAScript strict equality, SameValue, and SameValueZero over evaluator
carriers. Object identity belongs to one evaluator-local lineage, not to source spelling, paths, or structural shape.
Session forks and repeated module-namespace projections preserve that lineage while retaining independent state and
source-node snapshots. Independent host-boundary objects remain an open identity relation unless the host or session
proves an alias. Consumers must spend the tri-state relation and keep `open` distinct from a confident miss; only
consumers whose contract deliberately retains exact matches may use the boolean views.

`branch-state.ts` owns finite state reconciliation for an unresolved conditional expression. Each arm evaluates in a
separate session fork from one baseline; the join plans environment and aliased value-graph updates transactionally,
then commits only after the complete graph closes. It preserves common lineage, marks branch-created identity
indeterminate, retains conditional property/collection presence, and keeps extent, membership, order, and value
pressure on their owning axes. The selector qualifies an axis only when the sibling evidence differs; a conditional
that returns the same already-open carrier must not relabel inherited pressure as branch-dependent. Runtime hosts with side metadata remain ineligible until they provide an explicit
metadata-join contract; cloning metadata into two lanes is not evidence that divergent metadata can be reconciled.

Array closure is multi-axis. `EvaluationArrayShape` retains runtime extent, exact present-element/hole positions, and
order independently, together with the exact seams that open each axis. Authored elisions are exact holes, so
`[, value]` has length two and one present element at runtime index one. An unresolved spread opens extent and positions
without inventing a reorder; sort can open order without contaminating length. `EvaluationEnumerableOwnEntries` owns
the corresponding membership/order projection for `Object.keys`/`values`/`entries`, so those consumers do not
reconstruct shape from lossy booleans.

Keyed collections retain the same distinction without pretending that keys are array positions.
`EvaluationKeyedCollectionShape` keeps exact size, membership, and iteration order as independent axes.
`EvaluationSetElement` carries value and identity evidence; `EvaluationMapEntry` carries key and value evidence
independently, plus presence state for conditional writes and exact tombstones. The shared keyed-collection operation
algebra owns SameValueZero lookup, overwrite-in-place, insertion order, delete, and clear semantics. Exact later writes
may repair their own key after an open mutation, but must not close unrelated membership. Weak collection capability is
orthogonal to membership precision: weak collections deliberately do not expose size, clear, or iteration.

`iterator-projection.ts` is the authority for modeled built-in iteration. Drained projections serve spread and
constructor-style consumers; live iterators serve loops and callback-bearing consumers whose bodies may mutate the
source. Array holes yield `undefined`, strings advance by Unicode code point, Set/Map iteration follows the append-only
collection row log, and Map pair iteration preserves key and value evidence independently. Do not substitute own-property
enumeration for iterable order or reconstruct live iteration from a precomputed array.

`EvaluationArgumentList` is the evaluator's positional call-phase product. It evaluates authored arguments left-to-right,
expands Array/Set/Map/String spreads with iterator semantics, and separates unclosed arity/order from pressure on one
exact runtime slot. An open spread that may fail stops definite evaluation of later arguments; those later effects need a
future conditional-continuation carrier rather than being published as facts. Local calls, global intrinsics, and array
intrinsics consume this product instead of re-reading `CallExpression.arguments`; a pressured slot may flow into an
unused parameter without contaminating the return, but an unclosed spread prevents speculative callee effects.
Syntax-only recognition such as module-specifier validation may still inspect authored arguments, but it must not
masquerade as value evaluation.

`StaticEvaluationExecutionTopology` is the retained partial order for modeled execution. Each lane owns an ordered
event list; `StaticConditionalExecution` nests mutually exclusive child lanes rather than flattening either arm into
definite effects. Ordinals are local to one lane and must never be compared across siblings. The compatibility
`invocationEvaluations` projection contains only invocation events definitely reached in that exact lane. Consumers
that understand conditional reachability must traverse the topology and preserve the qualifying branch seam.

`StaticInvocationFrame` is the transient dispatch product after one reference evaluation and one argument-list phase.
It carries callee, receiver/`this`, computed property-key, authored-argument, and expanded positional evidence; runtime
hosts and intrinsic families decide applicability from those values without re-evaluating source. Retained preparation
evidence snapshots that completed phase immediately before dispatch; retained normal or abrupt completion evidence is
snapshotted separately after dispatch. Later mutation therefore cannot rewrite either historical stage, while explicit
`StaticInvocationIdentity` and evaluator-value lineage preserve event and runtime identity across those snapshot graphs.
`StaticInvocationOccurrence` means the ECMAScript invocation operation was actually reached and owns its completion.
`StaticInvocationPreparationBoundary` means reference and argument preparation ran but an open argument list prevented
proving that invocation occurred. It is deliberately absent from the derived `invocations` view, while remaining
available to domain recognizers that must project a scoped uncertainty from the evaluated receiver and authored spread.
`StaticModuleEvaluationExpressionReader` spends these immutable edges and completions; it must return an explicit
`evaluation.invocation-source-read` seam when no unique retained edge exists, never replay an invocation AST against a
later lexical environment.

`executeStaticFunctionEffects(...)` is the shared boundary for domain consumers that intentionally spend one retained
function's side effects. It preserves the caller's policy and guardrails but forces `PathProvenEffects`, so DI registry
execution and bounded AppTask service execution cannot drift into different branch semantics. It is not a lifecycle
scheduler or permission to execute arbitrary callbacks; the caller still owns the exact arguments, runtime-host
operations, candidate-local graph fork, and domain projection of reached invocation evidence.

Statement completion is the authoritative control-flow result. Local functions, constructors, accessors, and runtime
hosts tunnel abrupt completion through the evaluator's value-shaped recursive internals, then restore it at the nearest
statement or direct-read boundary. Direct reads expose a nullable value plus the exact completion; DI, binding, and
resource consumers must carry that completion until their own result boundary instead of replacing it with an unknown
value. Compact kernel seams retain a machine-readable `static-evaluation-abrupt-completion` reason rather than the
potentially large evaluator-local thrown value graph.

`binding-patterns.ts` owns environment-cell materialization for variable declarations, function/constructor parameters,
destructuring defaults, rest bindings, and supported loop declaration initializers. It uses a small host delegation
boundary back into `StaticEvaluator` for expression defaults, computed property names, own-property reads, and seam
publication; keep it as environment-construction substrate rather than a feature-local destructuring helper.

`operators.ts` owns primitive ECMAScript value algebra that does not need evaluator state. Keep pure operator semantics
there instead of adding bottom-of-evaluator helper islands. Binding-source value evaluation can reuse this same pure
operator table after it has resolved Aurelia `Scope` reads; keep boundary-hole string-pattern handling in the
binding-source layer, but keep ordinary equality/comparison/arithmetic closure here. Loose `==` / `!=` equality is
primitive/nullish ECMAScript semantics, not a strict-equality alias: `null == undefined`, boolean-number coercion, and
string-number comparison belong here so source-level guards such as `value == null ? ... : ...` close the same way for
static evaluation and binding-source reads. Strict `===` / `!==` should remain exact evaluator-value equality unless
the ECMAScript value model grows a real object/ToPrimitive lane. `in` and `instanceof` also live here when both sides
can close over evaluator-modeled objects, arrays, namespaces, classes, or admitted host-global constructors. Unary `!`,
numeric `+`/`-`, `typeof`, and `void` share that same table; TypeScript-only `~` also stays there for the static
evaluator while Aurelia parser admission continues to reject it.

`global-intrinsics.ts` owns value-level semantics for ECMAScript globals modeled by static evaluation, such as
`parseInt`, `Math`, `JSON`, `Array`, `Object`, `WeakMap`, `WeakSet`, and `Promise`. Aurelia binding expressions admit the
exact `aureliaExpressionGlobalNames` subset; TypeScript-shaped static evaluation spends the broader
`staticEvaluationGlobalNames` vocabulary. Both sets live in `expression/global-names.ts`, but widening evaluator support
must never silently widen Aurelia parser admission. TypeChecker projection stays in the type-system lane, and
host-dependent globals remain boundary/runtime-open values instead of becoming observed binding dependencies. Intrinsic
dispatch must establish that a callee or receiver path belongs to the relevant modeled set before evaluating arguments.
Probe-time argument evaluation is observable evaluator work and would otherwise duplicate calls, pressure, and abrupt
completion before ordinary local-function dispatch. Host boundary objects retain callable capability explicitly, so
`typeof` spends the value carrier instead of rebuilding constructor/function lists from source spelling. Keyed carriers
likewise retain weak capability explicitly; `instanceof` and host tags must not collapse WeakMap/WeakSet into Map/Set.

`representative-values.ts` owns conservative value summaries for places where semantic-runtime intentionally does not
materialize every possible runtime instance. Repeated template views and speculative conditional branches can keep exact
values only when every lane agrees, collapse string-like lanes to an `EvaluationStringPatternValue`, keep common object
properties, and fall back to a binding-scope boundary for unrelated lanes. This is a shared evaluator primitive, not a
router or template shortcut. Speculative branch evaluation should checkpoint and discard abandoned open seams; keeping
statement-budget cost for a successful representative is intentional because the evaluator did real work to earn that
precision.

`property-access.ts` owns ECMAScript-shaped property and element access over evaluator values, including own-property
read/write, getter invocation through the evaluator host, module namespace lookups, collection/string size and prototype
boundary values, and RegExp instance fields. Keep recursion, policy, and unknown/open-seam construction on
`StaticEvaluator`; keep property receiver/key semantics in this substrate instead of duplicating object access in
recognizers. Array prototype boundary recognition spends `aureliaArrayMethodSemanticsFor(...)`, so the evaluator does
not maintain a second native Array method allow-list beside TypeChecker projection, source-value reduction, and
connectable observation. String prototype boundary recognition spends `staticStringPrototypeBoundaryMethods` from the
string intrinsic lane so property access and call evaluation do not drift on host string methods.
`StaticValueMemberRead` is the shared low-level outcome for those property/keyed reads, and
`foldStaticValueMemberRead(...)` is the handoff that prevents StaticEvaluator and binding-source value consumers from
drifting when a new read outcome is introduced. Consumers may map `Getter` and `Open` differently, but the outcome
algebra itself belongs here.
`EvaluationObjectProperty.node` is nullable because not every evaluator value is born from a TypeScript AST node:
Aurelia binding-source evaluation can produce object values from template expression ASTs. Code that needs a TS-backed
property declaration or initializer must check for a node explicitly instead of treating object values as implicitly
TypeScript-authored.

## Watchpoints

- Import bindings start as evaluator-local unknown values. They should become seams only when a materializer or
  expression actually depends on the imported value and module linking cannot close it.
- Type-only imports and type-only re-exports are erased from the evaluator module graph. If a local class import opens
  through a type-only cycle, inspect `readEvaluationModuleRecord(...)` before weakening DI activation, recipe expected
  effects, or runtime composition closure.
- Side-effect imports are execution edges, not value bindings. Local side-effect targets should be evaluated for their
  module-level declarations and effects, while unresolved relative targets should remain module-resolution seams and
  external side-effect package imports should stay boundaries rather than synthetic values.
- Evaluator open seams are source-owned. A seam records the source file of the syntax node that produced it, and kernel
  emission resolves/admitts that node-owned source before writing source spans. Cross-module interpretation must not
  project imported function/class body seams onto the caller source file.
- Local JSON imports evaluate as default-exported object/array/primitive values; local HTML/CSS imports evaluate as
  default-exported strings. This models common bundler semantics without making the evaluator execute a bundler.
  JSON asset modules also expose a generated-to-authored span helper for consumers that need exact source addresses
  for object properties materialized out of the generated default export. HTML/CSS asset modules still only provide
  default string values; escaped-string source maps should become a real asset primitive before any consumer claims
  exact interior spans there.
- Supported intrinsic calls are deliberately standard-shaped: current coverage includes direct Aurelia-admitted globals
  such as `parseInt`, `parseFloat`, `isNaN`, `isFinite`, URI encode/decode calls, `Math` numeric methods, `JSON.parse`,
  `JSON.stringify`, `Object.keys`, `Object.values`, `Object.entries`, `Array.isArray`, `Array.of`, and `Array.from`
  through `global-intrinsics.ts`, plus TS-shaped calls such as `Object.freeze`,
  `Object.assign`, `Object.keys`, `Object.values`, `Object.entries`, `Object.fromEntries`, `String(...)`, `Array.of`,
  `Array.from`, `Array.isArray`, `new Array(...)`, `RegExp(...)`, `new RegExp(...)`, `array.concat`, `array.map`,
  `array.flatMap`, `array.filter`, `array.find`, `array.findIndex`, `array.some`, `array.every`, `array.forEach`,
  `array.reduce`, `array.reduceRight`, `array.fill`, `array.flat`, `array.includes`, `array.indexOf`, `array.join`,
  `array.slice`, `array.sort`, `array.toSpliced`, `array.with`, `array.push`, `array.pop`, `array.shift`, `array.unshift`, `array.splice`,
  `array.reverse`, string `slice`, `localeCompare`, `startsWith`, `endsWith`, `includes`, `indexOf`,
  `split`, `replace`, `replaceAll`, `trim`, case transforms, `new Map`, `new WeakMap`, `Map.get`, `Map.set`, `Map.has`,
  `Map.delete`, `Map.clear`, `new Set`, `new WeakSet`, `Set.has`, `Set.add`, `Set.delete`, `Set.clear`, and
  `Promise.resolve` over evaluator-known values. Map and Set operations spend the shared keyed-collection algebra rather
  than maintaining intrinsic-local membership rules.
- Function and class values are callable/constructable carriers plus ordinary JavaScript property carriers. Static
  evaluator-local assignments such as `factory.someKey = value` should update the function/class value instead of
  opening a dynamic-mutation seam. Class construction and local getter reads are guarded static interpretation lanes;
  setters, async/generator work, and unknown host/runtime behavior remain open seams.
- Function declarations inside interpreted module/function/block bodies are instantiated before the surrounding
  statements execute. Class declarations encountered during interpreted function/block execution also publish their
  class value into the current evaluator environment. This is evaluator substrate for authored helper/factory shapes,
  not a reason for product recognizers to duplicate declaration-hoisting or class-materialization logic.
- `switch` statements evaluate the first statically matching case, then execute fallthrough clauses until an unlabeled
  `break` exits the switch. Unknown or boundary case selection remains a dynamic-branch seam rather than speculative
  multi-branch execution.
- `try` statements evaluate closed `try` / `catch` / `finally` completion flow. A caught throw enters the catch block,
  `finally` completion overrides prior completion, and catch bindings are removed after the catch body. Catch bindings
  that would shadow an existing evaluator binding remain an explicit unsupported-binding-pattern seam until nested
  lexical environment records are modeled.
- Binding patterns are part of environment construction. If a resource/configuration/DI recognizer needs values from
  `const { x } = ...`, `const [first] = ...`, or destructured function parameters, improve the evaluator binding path
  rather than reading those AST shapes locally. Unknown and boundary sources should propagate unknown/boundary values
  to the declared names so downstream materializers can decide whether a product-specific seam is needed.
- Optional property access, element access, and optional calls over concrete `null`/`undefined` receivers reduce to
  `undefined`. Optional chains over unknown or boundary receivers still preserve the underlying unknown/boundary lane.
- `EvaluationPromiseValue` owns explicit fulfilled, rejected, or open settlement evidence without claiming when that
  settlement becomes observable. `Promise.resolve(...)`, `Promise.reject(...)`, dynamic imports, and async-function
  boundaries all publish through this vocabulary. Downstream consumers may unwrap only a closed fulfillment; rejection
  and open settlement must not be reinterpreted as a missing or fulfilled value.
- Promise `then`/`catch`/`finally` preserve the incoming settlement when the selected handler is absent or definitely
  non-callable. Callable reactions do not execute in the synchronous module graph and currently leave the resulting
  settlement open. Graph-isolated reaction execution and scheduling belong to the evaluator's future execution-lane
  substrate, not product-level callbacks or recognizer replay.
- `for await...of` does not execute its body synchronously. Until promise outcome and continuation scheduling have an
  explicit evaluator carrier, it returns an open completion after evaluating the iterable expression. Do not recover
  apparent progress by publishing body or post-loop effects as definite facts.
- Boundary objects are not ordinary evaluator objects with a missing-property fallback. Known boundary object properties
  can be read or written inside the current evaluator pass, while unknown boundary property reads produce
  `EvaluationBoundaryValue`. Expression-level operations over boundary values return another boundary value instead of
  opening generic dynamic-branch, dynamic-call, dynamic-mutation, missing-identifier, or unsupported-expression seams.
  Product materializers decide whether that value is an acceptable boundary, a queryable environment/dependency fact, or
  an open product seam.
- `binding-scope` is a boundary kind for runtime template locals or view-model slots that are visible to TypeChecker
  but do not carry static values. Template interpolation, template strings, and string concatenation can preserve these
  as string-pattern holes, which lets products such as router recognition close static route prefixes without pretending
  the runtime value is known.
- Class construction over evaluator-known class values may produce an instance carrier with constructor parameter
  properties, instance fields, `this` assignments, and method/getter properties. Getter property reads invoke local
  getter bodies against that evaluator-local instance when the body is available. This is still static source
  interpretation, not runtime object execution: dynamic constructor effects, setters, async work, and unknown
  super/runtime behavior remain open seams.
- `exports` and `module` are materialized lazily only when source actually references those CommonJS carriers. This
  keeps ES-module analysis quiet while allowing local CommonJS-style modules to participate in import/export linking.
- Package imports that TypeScript resolves to declaration-only external libraries remain module graph boundaries.
  Package or path-alias imports that resolve to authored TS/JS source may enter the graph; this is a source-evaluation
  capability, not a claim that external runtime packages are executed. When a package ships source next to declarations,
  the module host may map common declaration layouts such as `dist/types/*.d.ts`, `dist/*.d.ts`, or `types/*.d.ts`
  back to `src/*` so public plugins can expose real registry bodies, resources, and bindables. Framework packages such
  as `aurelia` and `@aurelia/*` stay on the framework-emulation path instead of being pulled from `node_modules` into
  app evaluation. Keep the selected package from `ProjectModuleResolver`, not another search from a resolved file.
  The logical declaration, source and runtime paths in a build link record how the package was reached, even if
  the graph uses physical identities. Package manifests use the shared boot reader. The module source host owns a
  per-pass TypeScript module-resolution cache and
  cached file-system adapter because one large graph can otherwise spend most static-evaluation time re-probing the
  same directories and package files. Direct evaluator path probes are for JSON/HTML/CSS asset imports and
  query-bearing specifiers; ordinary TS/JS relative imports should let TypeScript choose source/declaration semantics,
  and the old post-TypeScript path-probe retry should stay out unless a profile shows it resolves real modules.
- For a linked workspace package, a root-level JS export and its relative template can be real source even when
  neither is under `src/`. App evaluation uses exact boot admissions for those reached files, not a second directory
  scan. An exact workspace export can establish shipped source without an Aurelia peer dependency. The entry must
  agree with the manifest, and relative imports stay in that package instance. A link under a different name can
  establish an exact workspace JS entry but cannot authorize a generated package import. Conversely an alias does
  not exempt a declaration sibling from checking the package's actual ES target. This does not open arbitrary installed
  JS, infer a runtime file beside a declaration, make a dependency editable in the importer, or equate dynamic import
  reachability with activation.
- `ModuleLoader` mirrors the framework's direct-input and promise-fulfillment distinction: direct values must be
  promises or non-null object-like values; promise fulfillments reject only nullish modules and otherwise produce an
  analyzed module, with non-object fulfillments yielding an empty item list. Its item filter follows JavaScript
  `typeof`: every definitely non-null object or function export survives, primitives do not, and evaluator-open values
  keep module-item membership open rather than disappearing from an apparently exact result. An analyzed module retains
  known items, per-item pressure, and separate membership/order pressure; consumers must not infer closure merely because
  known exports survived the handoff. `ModuleItem.definition` is deliberately empty until resource-definition
  convergence owns the handoff from analyzed exports to resource definitions.
- `EvaluationKernelEmitter` currently maps evaluator seam kinds onto general `KernelVocabulary.Evaluation` keys.
  Keep this emitter narrow: it translates evaluator-local seams to product-owned seam vocabulary, but it must not
  learn Aurelia resource, configuration, registration, template, or DI semantics.
- Evaluator guardrails exist only to prevent runaway interpretation of arbitrary source. They are not query
  pagination, ranking, or consumer policy. Large static data flowing through userland collection helpers should degrade
  into imprecise evaluator values, such as unknown array order or membership, before it poisons module evaluation as a
  hard statement-limit seam.
- Collection callback guardrails follow that rule. Callback-bearing array intrinsics use `IntrinsicCallbackFrame` to
  admit the complete worst-case traversal before executing user code; budget exhaustion never relies on rolling back
  evaluator-visible mutations. Native callback methods snapshot the initial `length` but read each future runtime index
  live, including holes filled or elements replaced by earlier callbacks, and never visit appended indices beyond that
  snapshot. Callback arguments and results cross the host boundary as `EvaluationValueEvidence`; map-like results
  localize pressure to output slots, while predicates, reducers, and comparators stop before an open candidate can
  choose control flow or order.
- Mutating array intrinsics update the evaluator-local receiver. `push`, `unshift`, `reverse`, exact `splice`, exact
  `pop`, exact `shift`, `sort`, and `fill` should not return detached arrays that hide receiver effects. When a spread,
  splice range, or non-exact receiver prevents extent/order closure, retain its exact pressure on receiver shape and
  return an evaluator unknown instead of pretending subsequent reads see an exact array. `fill` never changes extent or
  order: an unknown fill range qualifies existing element values instead. Exact inserted/fill values retain pressure on
  their element slots; scalar returns such as `push` length must not inherit pressure they do not use.
- Computed property names are identity decisions. An exact-looking value carrying evaluator pressure may remain useful
  evidence, but it cannot choose an object/class key or destructuring slot. The shared property-name reader refuses the
  candidate and replays its exact seams so every structural consumer observes the same open identity.
- Evaluation and TypeChecker projection will meet at several future boundaries, especially DI, view-model scopes,
  SSR/SSG, and template expression tooling. Keep that handoff explicit through product handles, identities, claims,
  and provenance rather than letting either layer pretend it owns the whole story.
- Template compilation currently uses evaluation-shaped facts until compiled-template/render-row assembly. After that,
  controller activation and template expression member surfaces should cross into the TypeChecker projection lane unless
  a future SSR/SSG materializer explicitly models more runtime value state.
- Expression reads and writes are different products. A `from-view` template-controller value such as `then="note"` is
  a write target that introduces a child-scope slot for later reads; sweeping every parse as a read should continue to
  show that pressure until expression inquiry carries binding direction explicitly.
