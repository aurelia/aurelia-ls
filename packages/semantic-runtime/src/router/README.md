# Router

See [../README.md](../README.md) for the folder-wide rebuild map and Atlas and auLink rule.

Router is now a broad but still non-navigating substrate. Router configuration participates in app-world construction
through registration, DI, resource visibility, lifecycle-task products, and option convergence. Source-backed route
config contributions converge into framework-shaped definition and per-use applied `RouteConfig` facts; routeable component inputs preserve their
string/class/promise/navigation-strategy lane while carrying resolved resource handles when static evaluation can close
them, route-config contexts model parent/root/child topology, router options control recognizer ownership, route-
recognizer paths materialize configurable routes plus primary/residual endpoints, route runtime topology separates
potential `RouteContext` from static `RouteConfigContext` and keys contexts by the framework's
`(ViewportAgent | null, RouteConfigContext)` cache shape, and routed components can seed template compilation so nested `au-viewport` /
`ViewportAgent` topology becomes visible before runtime navigation runs. Static router resource values materialize the
`TypedNavigationInstruction` / `ViewportInstruction` / `ViewportInstructionTree` handoff layer, closed static and
static-prefix interpolated instruction paths now walk the recognizer graph into `RecognizedRoute` products, and the first route-tree layer materializes the
framework's initial synthetic root `RouteTree` / `RouteNode` shape plus context-relative transition-tree products for
non-redirect recognized routes. Recognized route nodes can also materialize the first `ComponentAgent` plus
`routed-custom-element` controller handoff without claiming guard or viewport activation.

## Navigation at the cursor

The [same link in two templates](../../../../docs/routing-context.md) can render the
same URL and still behave differently on click. To explain a specific occurrence,
ask `navigation-context` with a source cursor. For a template hover, `template-cursor-info`
already carries this answer as `navigationContext`. Neither request needs a migration target.

[Selection](navigation-context.ts) keeps the whole operation separate from the token
under the pointer. The latter is a half-open UTF-16 range in the authored file, not
an edit range. Use compiler-selected attributes and resolved receivers. The
[script prefilter](imperative-selection.ts) can admit an unrelated `.load()`; it proves
nothing about the service. In particular, [assignments](imperative-writes.ts) can
defeat an apparent injection.

Read [each placement](../api/navigation-context.ts) independently. In a component
under Account, the injected root router can start in App, the contextual router in
the component, and a parent-relative path in Account. The first table searched
can also differ from the one that supplies an ID. These facts come from
[resolving the instruction](migration-effect.ts), not from counting segments or
looking at a declaration selected for F12. A missing child can be a known failure.
A dynamic destination can leave the origin known. A known component doesn't prove
its parameters, the written URL, a guard's decision or what a copied link opens.

Use the [shared portal](../../../../scripts/application-histories/navigation.mjs)
to check each surface. The [edit history](../../../../scripts/application-histories/navigation-hosts.mjs)
exchanges route owners without changing the address. It deliberately expects different
results in a dirty editor and a saved-file query, then agreement after save.

### From a placement to a parameter read

On a planned navigation, start with the actual endpoint chain from the
[resolver](migration-resolution.ts). It describes the destination, not
the link's containing component. [Parameter projection](navigation-parameters.ts)
uses each selected route config to find the corresponding
[reads](route-context-parameter-read-materialization.ts). At each read the
walk stops at that level: a parent does not acquire a descendant's keys.

A [reader cursor](parameter-target.ts) reverses the question. A method, a key
consumed from a field, and a type member with the same spelling are different
locations. Resolve the receiver and its storage before presenting examples.
The ordinary cursor describes the read and possible owners, without searching
for incoming links. Request `includeIncoming: true` on `navigation-context`
for a bounded sample. A source hit isn't proof that an instance still holds
that value. See the [walkthrough](../../../../docs/routing-context.md#which-id-does-the-page-read)
and [edit history](../../../../scripts/application-histories/navigation-hosts.mjs).

The [contract](../api/navigation-parameters.ts) distinguishes a key missing
from this input (empty list), a value from a retained parent (known source,
unknown value), and an unresolved result (null list with a reason). Repeated
query values stay grouped; append collects the groups in return order.
For by-route, bucket by the effective route ID, not the class name.
These are the rules of `getRouteParameters`, not lifecycle hook arguments.
A developer can still inspect a proven route when one read is unresolved.
Conversely, no set of example values authorizes a migration edit.

## Version-aware navigation

`router-options` separates `installedRouterVersion` at the reached registration's import from
`activeProfile`. Installation alone does not register a router. A configured development interpretation
is not a package version, and a `frameworkReport({ projectKey, compareTo })` proposal does not change
ordinary analysis. Use [the shared release cells](../framework/release-rules.ts) and
[router interpretation](interpretation.ts) rather than testing a semver in a consumer.

| Input | Grounded difference |
|---|---|
| Bare child with no declared path or id | RC.0 and RC.1 expose a conventional path but no id. RC.2 derives the id too. Even when the URL is unchanged, `getRouteParameters` with `mergeStrategy: 'by-route'` can key the child by id instead of its full context path. A child object with an explicit mount path could already derive its id from that path. Static `nav` in the object form is also preserved from RC.2 (#2441). |
| Deployment base plus hash links | RC.0 excludes the deployment base from rendered `load` and managed `href`; RC.1 applies it to managed `href`; RC.2 applies it to both (#2368, #2443). Back to the empty hash under a non-root base can also leave the old page visible before RC.2 (#2396). |
| Rooted string from a child | At base `/`, RC.0/.1 strip the slash from `/target` before selecting the context. A local page can win. RC.2 keeps the root meaning and stops treating `/app` as a prefix of `/apple` (#2443). A generated path or object component bypasses the location-string step. |
| Encoded parameter in a child URL | For `sales/item/foo%20bar`, the item can receive the same parameter on all three releases. RC.0 can truncate the parent incorrectly; RC.1 can repeat the child segment. RC.2's recognizer keeps child residue encoded (#2401). Check previously issued URLs separately. |
| Eager loading | RC.0 lacks the option. RC.1 introduces a shared recognizer and a new `parentRoutePath` argument before `traverseChildren` in `createViewportInstructions` (#2355). An exact child may outrank a dynamic parent in the shared graph. |
| Local context and transition | RC.1 adds `IContextRouter` (#2368). For the same component, path and parameters, an explicit `load` transition plan can start replacing the component or invoking hooks (#2369). This is not a prediction of which guard branch will run. |
| Component host and lifecycle | A custom `load` receiver gets an instruction tree on RC.0, a string from RC.1 (#2391). RC.2 supports the containerless viewport render location (#2413), restores context nodes after cancellation (#2431), and permits writing `RouteNode.title` in TypeScript (#2427, not a new method). |
| Empty path parent with configured children | After local id attempts, RC.0/.1 take fallback on full residue; RC.2 can delegate the whole path to the parent layout's child table (#2418). Fallback strings search local ids, then recognized paths (including ancestor paths), before custom elements. |
| Non-eager, path-backed child component factory | Master at `af62886741` registers parent metadata before invoking the factory (#2556). The factory is deferred until navigation or discovery; its resulting component and hooks may still be unknown. A direct `import()` promise isn't such a factory. |
| Bare and explicit link strings | Historical master `af62886741` keeps the RC priority. The two #2595 overlays and the full `freeze-5ca34bb1f0` profile treat strings as paths and `route:` as identity. A literal id (including punctuation) wins before a deprecated prefix retry. An unresolved identity cannot retry as a path. |
| Relative path on a page | With the 2.0 preview (#2596), a settled page without child routes or an outlet cannot show a fallback. A miss there cancels with AUR3401. Earlier versions can try an inherited fallback and fail to display it. Neither implicitly sends the path to a sibling. `../` climbs a routing context, not a URL directory. |
| Eager and scoped navigation | The 2.0 preview separates traversal and lazy resolution. A parent-only match or cached chain is not a child (#2593). Keep the application’s actual aliases and lazy registration in the check. A per-call transition plan at a child applies to the requested navigation, not a previous one (#2589). |
| Browser entry | Queries alone can retain the displayed page. Downloads and links targeting a new window can hand the click to the browser. Writing a caller's history state and keeping it across reload are separate capabilities: #2595 snapshots have the write but not the 2.0 preview's reload fix. |
| Recovery | Compare [error delivery and queued loads](recovery-observations.ts) separately from a guard veto. In the 2.0 preview (#2605), synchronous error retries wait through recovery; a displaced queued request resolves false without a cancellation event. |

Each side of the [release review](navigation-observations.ts) uses its own materialized tables
and the same placement and dispatch machinery as the inventory. Where the source chain is
proved, the key uses the registration and every authored mount, not the label, observation
order or a generation handle. One shared operation can therefore have separate readings even
when the route labels coincide. A different physical runtime-html instance, an incompatible
recognizer or conflicting entry evidence prevents automatic predictions for that registration.
Prefer explicit uncertainty for a live receiver, guard, dynamic input, alias-dependent address,
or a layout the graph cannot close. The report is not a deployment or bookmark validity check.
The historical overlays interpret literal slots without changing the compiler. The 2.0 preview
also changes the selected built-in `load` definition: `path` is primary and `route` remains
explicit. For example, an unrecognized `path:` segment can stop RC template compilation
with AUR0707 before a link exists. Live values, unresolved inputs and unsupported instruction
trees remain open. This comparison does not install dependencies or change a project's AOT ABI.

## Project migration review

The [read-only inventory](migration.ts) works over the committed application, not a second
installation or a clone with edited sources. Select `freeze-5ca34bb1f0` for independent
compiler worlds over the same source capture. Alternatively select `redesign-2595`
(`1f1641b78b`) or `redesign-2595-a46dfd2565` for historical router-only overlays;
the later one additionally leaves disabled `href` values to the browser. No target is a GA
forecast. See the [migration guide](../../../../docs/router-migration.md) and
[public result](../api/router-migration.ts). The cursor remains a smaller projection: the
historical DTO also requires a single closed root plan, representable declarations and
a concrete saved-address reading. Neither pin runs a second cursor-specific resolver.

- The [template walk](migration-templates.ts) starts with compiled attribute syntax (including
  negatives), selected built-in identity, and occurrence evidence captured before context traversal
  and recognition. A mutable binding's initial value is not proof of its eventual click.
- The [imperative walk](imperative.ts) proves TS/JS receivers, calls and guard return sites without
  executing them. One physical site may occur in multiple [placements](migration-context.ts);
  these are distinct even when owners, friendly labels or source text are identical.
  The optional `lookup` describes which table starts or answers the request. A component
  input can replace an injected router or context. A plausible additional `au-compose`
  host prevents a complete placement claim; runtime-generated markup and arbitrary
  external constructors are not scanned. An optional `impact` line summarizes just one
  known, uniquely paired change; never use that line as a key or as edit authority.
  With a published router or the 2.0 preview, a scalar string `load` may include an explicit
  `queryParams` object of literal strings. The router appends these to any existing query
  (including repeated keys) before the fragment. This is URL evidence, not substitution
  for a route parameter. Dynamic bags, mixed history or fragment options, instruction
  objects or arrays with query options, and query-to-parameter merging stay open.
  A site with query options has no automatic alternative or edit preview, even for an
  empty query object. The source span still identifies the navigation argument.
- [Resolution](migration-resolution.ts) reuses the actual route tables, recognizer, eager generator
  and viewport selection. [Effects](migration-effect.ts) distinguish dispatch, generation and
  browser entry. A one-element instruction array need not behave like its contained scalar.
  Reopening a generated URL is a **new lookup**, not a copy of the destination. Legacy URL
  interpretation applies on entry, not to the authored proposal click. Compare route mounts,
  not just the component name: the same class can serve different pages with different data.
- A host-supplied router, context or container can invalidate the origin, including through inherited
  input metadata. Registration of LegacyUrlSyntax after `app()` is too late for the already-created router.
  Check string component registrations at the router root, not merely the template dependency list.
  A delayed route whose parent did not fix the id can change a previously unambiguous lookup after discovery.
  An empty route id can supply a default child even when its path is not empty. Verify both the parent and child.
- Browser URLs use a configured base, else a static rooted base in the project's `index.html`, else an explicit
  root-deployment assumption. A relative or unproved base requires manual review. History startup, entered
  paths and identity-generated segments use different normalization steps. In particular, reloading can remove
  a second copy of the deployment prefix on the RCs. A successful click is insufficient proof of an edit.
- Compare a literal structured parameter with the value received by the component **and** the cold link.
  The RCs can decode a raw percent a second time; do not mechanically decode data on upgrade. Path generation
  can also mutate a caller's string array on the RCs, or fail on a frozen one. These are review checks, not fixes.
- When the active rendered href and written URL differ, `after` and `legacy` expose
  `previousHref` and `previousAddress` for opening each one. Present null means no
  destination was established; absent keys mean no distinct pair was reported. The
  compatibility field `saved` follows the old href if present, otherwise the old
  written URL. Do not treat a generator's return as a visited page. Capture examples
  before changing files: a new analysis describes the current sources, not earlier saves.
- A planned destination is conditional on successful activation. Guarded, open, composite or
  runtime-dependent cases keep a manual obligation rather than clearing the site. Never infer
  page-relative behavior from an unmerged successor. Review alternatives only after checking
  every placement of that source, before filtering and paging. No edit is applied.

### Site index and placement detail

`runtime.routerMigrationSites` groups by authored source occurrence and operation *before*
paging. `page.totalRows` counts sites. A site matches only if one placement satisfies all
the filters together. Its `matching` counts describe the filter intersection; `counts`,
`differences`, labels and URL checks still cover the whole group. Compact fields may have
explicit `omissions`. Registration observations distinguish no observed registration
(`[]`) from an unresolved version (`[null]`). A previous href and written URL can be
different, including after an edit that preserves the click.

The index shares the inventory revision, input proof and current site ids with
`runtime.routerMigration`, **not** its page cursors. Use the latter with just the app,
target and current `siteId` to read all placement pages. Never use a representative
placement, a matching string, or a remembered location as evidence that another
placement agrees. An oversized inventory may retain only the bounded projection of
a particular selection; detail and edit requests still require the full evidence.

### Single-site edit review

A review alternative compares one spelling under the proposal. It is not a request to
apply that spelling. `runtime.routerMigrationEdit({projectKey, target, revision, siteId})`
accepts the **inventory** revision and site id, not a row number, source path or replacement.
The [planner](migration-edit.ts) restricts eligibility to installed and active RC.2 →
`redesign-2595-a46dfd2565` or `freeze-5ca34bb1f0`. It checks the [registered package entries](router-package.ts)
for each affected placement, including the router's own dependencies. A change to a
conditional entry can invalidate an edit while leaving the static inventory unchanged.
Those extra reads belong to the proposal, not to unrelated editor queries. `packageInputs`
lists files a host can watch during preview. A watcher cannot replace the final recheck.
It rechecks the unfiltered placement group, then analyzes the
exact replacement in a private application with a [one-source overlay](../api/router-migration-edit.ts)
on the same captured inputs. The checker compares project errors for script edits: an
inferred return type can break a caller in a different file.

A proposal includes one exact source span, old and new spelling, all placements and six
outcomes per placement (original and edited, each under active, target and target
with legacy URL reads). Keep both the original rendered href and written URL: they can
enter different routes. A refusal can still explain another mount that vetoed a change.
The proof is not a target installation, a live activation or a server redirect. The runtime
does not write. The host must authenticate the project, URI, bytes and versions, preview
the precise diff, and revalidate the proposal and its dependencies before a user-confirmed edit.

## Responsibilities

- Provide `auLink`-grounded model anchors for the public router runtime shapes.
- Keep value-side DI interface symbols visible as service-token products instead of flattening them into the service
  implementation models. `IRouter`, `IContextRouter`, `ICurrentRoute`, `IRouteContext`, and `IRouterOptions` are
  runtime ingress points for DI world construction.
- Preserve the split between router configuration/options, router services, normalized route config records, route
  contexts, route-tree state, viewport instructions, and router-supplied built-in resources in the resource catalog.
- Keep router registration visible as a configuration/registration pressure source before DI spending.
- Materialize effective `RouterOptions` from concrete DI spending of `RouterConfiguration`, one product per valid
  `AppRoot` registration use. A reused customized registry value retains one definition source while each root keeps
  its own registration source and option product. Unregistered `customize(...)` values remain configuration evidence,
  not effective router state. Option folding follows the framework defaults before route-context topology decides
  recognizer ownership.
- Treat a definitely executed second `RouterConfiguration` registration in one modeled application root as the causal
  `RouteContext.setRoot(...)` failure `rcHasRootContext` / `AUR3168`. Do not select one option set or build topology for
  the conflicted root. Duplicate `au-viewport`, `load`, and `href` registration rows remain raw resource evidence but
  are contextual runtime consequences of the one blocking router diagnostic on IDE surfaces.
- Materialize authored route-config contributions from `@route(...)`, executed or unproven `Route.configure(...)`, class
  static defaults, instance `getRouteConfig` hooks, and child `routes` entries without running navigation. Contributions
  stay source/provenance oriented and preserve separate origin and value-shape dimensions: whether the input came from `@route(...)`,
  `Route.configure(...)`, class static defaults, or a child `routes` property, and whether the read value closed as an
  object literal, path expression, routeable component, class static defaults, or open expression. Authoring taste should
  consume those two dimensions instead of guessing decorator/static/dynamic policy from route presence alone.
  Each retained `Route.configure(...)` occurrence reads its historical evaluator arguments and execution ordinal. A
  source-only unproven site closes only syntax-owned literals; it must not replay against final module state. Declarative
  local and imported component references resolve through `ResourceDefinitionIndex`: local references may use
  module/local identity, while imported references spend the current TypeScript Program's alias-normalized declaration
  and declaration-module identity. Neither path requires an executable expression read or guesses from the authored
  identifier in the route-config carrier's module.
  Multiple normalized route fields can legitimately share one authored source node: for example a string routeable
  component can supply both the fallback `id` and `path` lane. Recognition should group shared fields under one
  combined source record and map each field to that record instead of emitting duplicate kernel records or choosing one
  arbitrary field name as the source identity.
- Converge contributions once through Aurelia's `RouteConfig._create(...)` semantics. A definition `RouteConfig` is owned
  by the target custom-element identity, merges selected explicit and static inputs, applies framework defaults, preserves
  field provenance, and remains field-open when execution order, static values, or a dynamic hook cannot close. Only
  positively executed `Route.configure(...)` calls can become effective winners; cross-module winners without a proven
  global order remain explicitly open.
- Classify callable routed view-model members for IDE completion only when the owner is proved by an effective
  `RouteConfig` or explicit/inherited framework `IRouteViewModel` heritage. Keep `getRouteConfig` in the configuration
  category and `canLoad`, `loading`, `loaded`, `canUnload`, and `unloading` in transition lifecycle. Preserve the route
  or checker product that proved the role in the inquiry answer instead of reducing the fact to a member-name string.
- Materialize one applied `RouteConfig` per parent/use through `_applyChildRouteConfig(...)` semantics. Child overlays win,
  transition plan and fallback can inherit from the parent, bare routeables clone their definition config, and repeated
  uses stay distinct even when they resolve to the same component. Recursive route graphs are bounded at the repeated
  authored use and publish `router-route-config-recursive-application` instead of expanding forever or silently dropping
  descendants.
- Publish route-config validation issues while source-backed route config records are recognized. This mirrors
  `validateRouteConfig(...)` / `validateRedirectRouteConfig(...)` before route-context, recognizer, or route-tree
  materializers consume normalized facts: statically closed invalid property values publish
  `rtInvalidConfigProperty` / `AUR3554` with the framework property path such as `.routes[0].path`, and null route
  config inputs publish `rtInvalidConfig` / `AUR3555` on the null source span. Unknown authored keys publish
  `rtUnknownConfigProperty` / `AUR3556`; redirect route objects use the narrower `path`/`redirectTo` vocabulary and
  publish `rtUnknownRedirectConfigProperty` / `AUR3557` for route-only keys. Open/static-evaluation-boundary values stay
  unclaimed until their value can be proven.
- Publish child-route lazy component path issues while route configs are still source-backed. This mirrors
  `RouteConfigContext._configureChildRoutes(...)`: a child route object with `component: import(...)` must specify
  `path` before the import resolves, so semantic-runtime publishes `rcNoPathLazyImport` / `AUR3173` on the child route
  object instead of treating it as a generic open route.
- Keep field-level provenance on route-config contributions and on effective fields whose winning or merged inputs are
  known. Generated router products such as `RouteConfigContext`, `RouteContext`,
  `ViewportInstruction`, recognizer states/endpoints, recognized routes, route nodes/trees, viewport agents, and
  component agents should rely on product/source/evidence provenance until exact sub-field source ranges are modeled.
  Stamping one router provenance handle onto every generated property creates false edit and rename precision.
- Treat static route metadata as `Route.getConfig` input, not as decorator-only sugar. Classes with route-shaped static
  properties can produce route config facts even when no route decorator has run.
- Treat `RouteableComponent` as its own convergeable framework concept. The source lane remains visible (`class`,
  `promise`, custom-element name, resource definition, navigation strategy, or open), and resolved resource handles
  express the `resolveCustomElementDefinition(...)` / `_resolveLazy(...)` handoff when static module evaluation can close
  it. Authored spelling and resolved custom-element name remain separate; a missing resolved name stays null/open and
  must not fall back to the class or string spelling for viewport matching or planned route-tree construction.
  Lazy-imported routeable modules publish `rcInvalidLazyImport` / `AUR3175` only when the fulfillment lane is definitely
  not a custom-element type, a module with a resource definition, or a partial custom-element-definition-like object.
  If the module exports a class/function but resource recognition cannot prove the definition, the routeable stays
  unresolved rather than guessing.
  String component/fallback values first use the current route context component's converged custom-element
  `dependencies`, matching the first branch of `resolveCustomElementDefinition(...)`. This closes the common
  dependency-scoped case where multiple same-named resources exist but the parent component admits one of them. After
  that scoped pass, string routeables fall back to unique project-visible custom-element names and aliases. The model
  publishes `rtNoComponent` / `AUR3552` only when the authored string resolves to no known custom-element definition at
  all; full root-container/global-registration visibility is still a separate resource-scope frontier.
- Treat string entries in child `routes` arrays as routeable component inputs. When a string routeable resolves to a
  custom-element definition in the current resource index, semantic-runtime can derive the same fallback path lane that
  `RouteConfig.path` derives from the custom-element name and aliases; unresolved strings remain open routeable
  components rather than pretending to be closed route paths.
- String routeable lookup should consume converged custom-element names, aliases, and dependency-scope entries through
  `ResourceDefinitionIndex`. If a routeable string misses while the component source is present, first inspect shared
  static evaluation and resource recognition admission, especially local side-effect imports, before adding
  router-local discovery.
- Materialize `RouteConfigContext` parent/root/config/child-route topology from effective definition and applied
  `RouteConfig` products, using app roots when available and graph roots for library-like analysis. Topology consumes the
  converged child references directly; it does not borrow component metadata or repeat `_applyChildRouteConfig(...)`
  precedence locally.
- Model recognizer ownership from effective router options. In lazy mode each route-config context owns its recognizer;
  with `useEagerLoading: true`, child contexts reuse the root recognizer reference and route-recognizer paths include the
  parent route path prefix.
- Parse closed route config paths into `ConfigurableRoute`, `Parameter`, `StaticSegment`, `DynamicSegment`, and
  `StarSegment` facts, preserving local `path` and optional `parentPath`, then materialize the `Endpoint` products that
  `RouteRecognizer.add(..., true)` creates. Every non-star route gets a primary endpoint plus the framework's residual
  catch-all endpoint. Public route pattern, endpoint, and recognized-route rows preserve the parameter-name groups from
  those facts so authoring and API callers can distinguish required, optional, and star parameters without reparsing
  authored paths.
- Materialize the first `State` graph nodes produced by appending endpoint paths: separator states, static-character
  states, dynamic parameter states, star states, and residual states. State products carry previous and next-state
  references plus segment name/pattern pressure so route-recognizer candidate matching can walk the same forward graph
  shape as the framework instead of reverse-engineering from route config rows.
- Publish source-backed route-recognizer issue products when framework registration would throw, rather than silently
  accepting a valid-looking static graph. Duplicate endpoint paths and ambiguous endpoint assignment are modeled as
  diagnostic-role products tied to the recognizer, endpoint/state references, framework-shaped message, and authored
  source location. Reserved `$$residue` parameter usage and invalid dynamic-parameter regex constraints are registration
  issues too; semantic-runtime should publish the issue and avoid materializing endpoints/state graph rows for a route
  path the framework would reject. API rows expose these as `framework-runtime-behavior` rather than fake
  `framework-error-code` authority because the framework currently throws raw `Error` instances for this package.
  When the framework throw is a source-visible raw Error row, the issue carries a `frameworkRawErrorAuthority` key
  through `RouteRecognizerRawErrorAuthority` so Atlas can close the exact raw framework usage without inventing a
  mapped AUR code. Keep these separate from open seams: an issue means known framework failure semantics, while an open seam means
  semantic-runtime lacks enough authority to close behavior.
- Feed resolved routeable custom elements into template compilation as routeable seeds. This is the current recursive
  rendering bridge: it lets routed component templates, nested route configs, and nested `au-viewport`s be analyzed
  without pretending that viewport activation or route-tree transitions have run.
- Materialize potential `RouteContext` topology after route configs and routed templates are visible. Every row carries
  `realizationStage: potential`; no current producer claims live route-context state. A `RouteContext`
  points at its parent/root route context, its owning `RouteConfigContext`, the modeled child DI container when a
  controller/container boundary is available, and the hosting `ViewportAgent` candidate for non-root contexts. This
  prevents `au-viewport` products from pretending that a configured-route context is already a live route context.
  Follow the cache identity in `Router._getRouteContext(...)`: the same configured route context can produce multiple
  potential route contexts when it is hosted by different viewport-agent candidates, so callers must use plural
  context sets or the explicit `(RouteConfigContext, ViewportAgent candidate | null)` pair. The route-runtime topology frame owns this recursive traversal so
  route-config indexes, parent-child context topology, viewport drafts, and emitted context/viewport products stay in
  one runtime-topology lifetime.
- Materialize potential `ViewportCustomElement` and `ViewportAgent` candidate products against the owning
  `RouteContext`. The viewport row retains `name`, `usedBy`, `default`, and `fallback` as independently sourced fields
  with `defaulted`, `closed`, `referential`, or `open` state. Static and bound values share
  `RuntimeBoundControllerValueTable` plus `RuntimeBindingSourceValueEvaluator`; exact controller-instance reads prevent
  a value bound at one viewport site from leaking through definition fallback into another viewport instance. Bound
  rows also retain the source resource's binding-expression scope projector, so cross-resource source evaluation does
  not borrow a caller's scope lifecycle.
  Potential presence is derived from the existing template-controller child-view cardinality (`single`, `optional`,
  `many`, or `open`). Matching follows the non-availability portion of `ViewportAgent._handles(...)`: non-default
  requests require a closed name match, and `usedBy` narrows by the resolved custom-element name. Candidate resolution
  is `none`, `sole`, `multiple`, or `open`; only `sole` may seed a planned route tree. Multiple candidates, open values,
  and non-single presence publish structured open seams instead of selecting the first static row.
- Materialize static router-resource instruction trees from `load` and internal `href` custom attributes. This mirrors
  the `valueChanged(...) -> createViewportInstructions(...)` handoff: closed string values are parsed as router
  `RouteExpression` input, then become nested/sibling `TypedNavigationInstruction`, `ViewportInstruction`, and
  `ViewportInstructionTree` products with viewport, parameter-count, grouping, query, and fragment shape. Binding-owned
  source-value evaluation can close getter/field-backed string values when the modeled `Scope` and static evaluator can
  prove them; host-dependent values stay open with the evaluator boundary-value reason attached as a typed open-seam
  reason kind. `href` first follows the framework's `_resolveIsExternal(...)` gate: explicit `external` /
  `data-external` attributes and statically external URL strings do not become viewport-instruction products, while a
  dynamic `href` value stays open with `router-href-externality-open` until semantic-runtime can either prove the
  external URL lane or close an internal route string. `RouterOptions.useHref=false`, non-anchor hosts, and a co-located
  `load` custom attribute also carry `router-href-click-interception-disabled`; anchor `target` values other than
  `_self` carry `router-href-click-interception-target-open` because framework `HrefCustomAttribute` disables
  interception for those targets unless the literal target equals runtime `IWindow.name`. Semantic-runtime keeps that
  window-name comparison open instead of converting `_blank` or named targets into unconditional disabled-interception
  facts. Both reason kinds mirror the framework constructor/binding click-interception gates without pretending URL
  generation is disabled. Dynamic `href` seams should anchor to the binding value source span when that
  span is known; the route context is the runtime seam owner, but the binding value is the source a user or future
  repair plan needs to inspect. Interpolation, template strings, string concatenation, and
  evaluator-local view-model method calls can preserve authored static route prefixes as string-pattern values with
  runtime holes, allowing recognizer matching to continue for static path/query shape without pretending the concrete
  parameter values are known. Root and relative string prefixes are normalized through the owning `RouteContext` before
  the instruction tree is materialized, matching `RouteContext.createViewportInstructions(...)`. Closed primitive
  router-resource values that cannot be a route string, routeable component, or viewport instruction publish
  `instrInvalid` / `AUR3400`; routeable classes/functions/promises that are not yet modeled stay open so this
  diagnostic does not mask missing routeable-instruction support.
  `route-instruction-source.ts` is the product-free source companion for this
  lane. It serializes simple `load="route"` / `href="route"` attributes and the
  richer `load` inline multi-binding form with `params.bind`, `context.bind`,
  `active.bind`, and `attribute` segments; app-builder should spend that helper
  instead of formatting router resource strings locally.
  Inline `load` route plus object-shaped `params` mirrors
  `LoadCustomAttribute.valueChanged(...)`: a `route` segment without params
  remains `RouteExpression` input, while `route` plus params becomes eager
  component+params instruction input before re-entering the route-expression
  lane. Binding-scope parameter values may use dynamic placeholders so static
  route shape can close, but the route id itself must never be reused as a
  parameter value. A `context.bind` segment is an owning route-context override
  boundary and stays open until semantic-runtime models the replacement context.
  `viewport-source.ts` is the matching product-free source companion for
  `<au-viewport>`. It owns the router resource name and bindable attributes so
  app-builder and future edit surfaces do not grow router-viewport string
  formatters beside the potential topology model.
  Router-resource instruction products are emitted only for render contexts with an owning `RouteContext`. A child
  component's standalone definition render is a potential reuse surface; if the same `load`/`href` closes when that
  component is recursively rendered inside a routed parent, the standalone definition should not publish an app-level
  `router-instruction-needs-route-context` seam.
- Keep router issue ownership in router products even when the source span is a template value. API template diagnostics
  and cursor-info may project template-locus copies of router failures for LSP surfaces, but the owning rows remain
  `RouterIssues` / router-domain `AppDiagnostics`. The API's shared router diagnostic policy derives guided instruction
  repair from the owning issue plus template source role, so both projections spend one repair decision while
  TypeScript route-configuration issues remain suggestion-free. Route-instruction issue provenance should prefer the
  narrowest expression or HTML attribute-value source address; the full custom-attribute carrier is fallback evidence,
  not the edit locus, once a value span is available.
- Materialize object navigation instructions as the eager path-generation handoff owned by
  `RouteConfigContext._generateViewportInstruction(...)`. When a `load.bind`/internal `href.bind` object closes to a
  routeable component plus `params`, semantic-runtime asks the route-config context and recognizer endpoint graph to
  produce the path before lowering back into the ordinary RouteExpression instruction-tree lane. RouteConfig/class
  components that cannot satisfy endpoint requirements publish `RouterIssue` products with exact
  `rcEagerPathGenerationFailed` / `AUR3166` authority; string route ids still follow the framework's non-throwing
  branch and stay open/not-eager when they cannot close. Closed object instruction `children` recurse through the
  generated component's `RouteConfigContext`, merge child query params, preserve viewport suffixes, and then re-enter
  the ordinary static instruction-tree lane. The closed object can be a syntactic object literal or an equivalent
  binding-source value, so app code may keep navigation intent objects in state/getters and bind them with ordinary
  member/keyed expressions without duplicating route trees in template markup. Inline array/object expressions that
  reduce to the same value shape follow that binding-source value path too, rather than requiring a router-local
  expression evaluator. The same source-value path accepts the framework context forms `$this.member`,
  `$parent.member`, and boundary `this.member` when the modeled `BindingScope` can resolve the member slot. It also
  consumes evaluator-local class instances, receiver-aware object-method calls, and tagged-template/function results
  when those reduce to the same object or route-string shape, instead of requiring route-instruction materialization to
  learn those AST forms.
- Keep endpoint selection separate from parameter substitution inside that same eager path-generation index. Router
  instruction materialization evaluates each `load` route value once, selects candidate endpoints before missing params
  can prevent path generation, and retains a plan keyed by the exact authored HTML-attribute product. Template
  parameter-key completion consumes those endpoint products; it must not reparse the sibling `route` segment, repeat
  binding-source evaluation, or pool parameter names from unrelated route configs. Literal, statically reduced,
  aliased, optional, and star routes therefore share one closure path, while a dynamic route keeps completion open.
  The expression parser's object-key context is the admission boundary: params variables and property-value positions
  remain ordinary expression completion sites, and completed keys are not suggested again at a later key slot.
- Resolve the owning router-resource `RouteContext` through modeled controller/container ancestry before falling back to
  route-config component-definition matching. `load` and `href` resolve `IContextRouter` / `IRouteContext` from the
  custom-attribute controller's container chain; ordinary child components inside a routed component can therefore
  inherit the route context even when their own definition is not a routeable component. Root route contexts also publish
  a root-container fallback, mirroring the framework's extra root `IContextRouter` registration.
- Publish `RouteConfig` and route-recognizer `Endpoint` typed product details after committing their products. Inquiry
  surfaces such as template completion should consume these details by product handle when they need route-authoring
  domains; they should not rescan source files for route-like strings or reach through API row projections.
- Walk static string instruction paths through the owning `RouteConfigContext` recognizer after instruction-tree
  creation. `RecognizedRoute` products are emitted from the same candidate-chain rules as
  `RouteRecognizer.recognize(...)`: state traversal uses the forward `State.nextStates` graph, candidate selection
  compares segment ranks, optional-state skips are preserved, and endpoint grouping compares the route-config handler
  identity rather than the configurable-route row so multi-path and residual endpoints stay attached to one route
  handler. Closed static redirects are re-recognized as additional `RecognizedRoute` facts with `redirectDepth` and
  `redirectSourceRouteConfig` so route-tree compilation can consume the exact redirect target instead of pretending the
  redirect route has a `RouteNode`. When a residual endpoint consumes only a parent route prefix, recognition follows
  the residual child `ViewportInstruction` through the resolved child `RouteConfigContext` before route-tree
  materialization. This mirrors `RouteTree.createAndAppendNodes(...)`: the parent `RouteNode` still sees residual child
  instructions, but nested route configs also publish their own `RecognizedRoute`, `RouteNode`, and `ComponentAgent`
  products instead of disappearing behind the parent residual parameter.
  RC.2 tries to generate a direct child by id for a childless string before walking paths, and retries
  a first-segment id on a miss or full residue. A generated endpoint is not another authored id.
  The winning endpoint and target kind are retained on the occurrence. Applied configs distinguish written
  component and mount ids from path-derived ids and conventions; use their exact token sources, not the
  first source-grouped inventory row with the same id.
  A closed static instruction path that reaches the recognizer, matches no configured route, and has no fallback on the
  owning route config or eligible viewport publishes `instrNoFallback` / `AUR3401` as a route-recognition issue. Dynamic/open instructions
  and contexts without a materialized recognizer remain open seams instead of spending this framework code.
  If a recognized redirect route migrates to a closed target path and that target does not match the owning recognizer,
  semantic-runtime publishes `instrUnknownRedirect` / `AUR3402` against the redirect route config. The framework throws
  this from `RouteTree.createConfiguredNode(...)`; the product pass records it during redirect expansion because the
  recognizer miss is already closed there.
- Materialize the initial synthetic `RouteTree` root that `Router.routeTree` creates before navigation transition
  compilation. These products carry `realizationStage: potential` and connect the root `RouteContext`, root
  `RouteConfig`, and effective `RouterOptions` without claiming an active route-node tree.
- Materialize context-relative transition `RouteTree` / `RouteNode` products once a static `ViewportInstructionTree`
  has closed, recognizer matching has produced non-redirect `RecognizedRoute` facts, and every request has one sole
  static viewport-agent candidate. These products carry `realizationStage: planned`: they are stronger than potential
  topology and weaker than live navigation. Route nodes now carry the
  framework-shaped handoff fields from `RouteNode.create(...)`: instruction/original-instruction references,
  recognized route, params/query/fragment counts, viewport name, residue count, parent/child node references, component,
  title, path, and final path. Transition materialization preserves the lowered `ViewportInstructionTree` shape:
  recognized routes from the same viewport instruction stay chained for scoped route contexts, while sibling viewport
  instructions remain sibling route nodes under the update root or the nearest seeded parent instruction. A transition
  tree emits only when every `ViewportRequest` has one sole static candidate and the resulting context pair is
  materialized. The candidate is retained on the route node and component-agent handoff; it is not called selected or
  live. A closed request with no compatible viewport candidate
  publishes `rcNoAvailableVpa` / `AUR3174` as an exact router issue without also recording a router open seam; missing
  request pieces, multiple/open candidates, and missing route-context pairs stay as open seams instead of publishing
  partial route trees as if they had closed. Initial root, transition root, and transition child nodes all publish through the same route-node
  materialization primitive so route-node handles and config references stay aligned as the router tree substrate grows.
- Carry closed static query parameters from `RouteExpression` parsing through `ViewportInstructionTree`, `RouteTree`,
  and every transition `RouteNode`, matching the framework's shared `URLSearchParams` handoff. API rows preserve
  duplicate query keys as repeated query-param rows, while child-first / parent-first route-node aggregates expose the
  `IRouteContext.getRouteParameters({ includeQueryParams: true })` flat strategy shape with multi-value query entries
  represented as arrays.
- Expose the static `IRouteContext.getRouteParameters(...)` strategy family on `RouteNode` rows. Child-first and
  parent-first rows project flat nearest/parent overwrite semantics; append rows preserve parent-to-child arrays; and
  by-route rows group values by the framework route identifier. Include-query variants intentionally repeat shared
  query values per active route node because the framework writes the same `ViewportInstructionTree.queryParams` onto
  every node before `RouteContext.getRouteParameters(...)` walks the context chain.
- Materialize source-backed `RouteContext.getRouteParameters(...)` read products. These rows use the TypeChecker to
  identify the framework method declaration, read the call's declared parameter shape, then resolve the enclosing
  class through its module-local custom-element definition and join effective route configs by resource target
  identity. Class names remain presentation facts rather than ownership keys, so same-named routeables in different
  modules cannot lend each other route paths or parameter keys. For inherited reads, the existing TypeSystem prototype
  chain is inverted over routed custom-element identities and one read row is retained per known concrete owner;
  `ownershipKind` and `knownOwnerCount` make that cardinality explicit. A base call inherited by multiple routed
  components publishes one `shared-base-route-context-parameter-read` authoring warning with each concrete route use as
  related information. A uniquely owned inherited read remains correlated without a blanket inheritance warning. This
  keeps route-param authoring honest: a view-model can declare query values, but the API separately reports which keys
  are backed by `:path` segments.
- Preserve the framework RouteExpression tree shape, not only flattened viewport instructions. On the released RCs
  redirect parameter migration accepts only segment chains; sibling composites and groups can produce
  `exprUnexpectedKind` / `AUR3502`. The split router instead redirects by **pattern segments** (#2595), even with
  LegacyUrlSyntax: substitute by name at positions dynamic in both patterns, dropping empty values and preserving
  literal punctuation elsewhere. The retired AUR3502 must not mask a genuine target miss (AUR3402).
  Redirect route configs should only produce `router-redirect-target-open` when redirect expansion genuinely did not
  close and no exact framework issue was published.
- Materialize the first `ComponentAgent` handoff for recognized route nodes with resolved custom-element components.
  The framework creates a child container with inherited parent resources before `Controller.$el(...)`; semantic-runtime
  mirrors that as a `ComponentAgent` product and a `RuntimeControllerCreationKind.RoutedCustomElement` controller row
  in `created` readiness. This is the pre-activation handoff, not proof that viewport activation or component lifecycle
  scheduling completed.

## Non-Responsibilities

- Running navigation, history, URL parsing, guard lifecycles, or viewport activation.
- Computing `NavigationRoute.isActive` menu state from the live route tree. `NavigationRoute._setIsActive` /
  `AUR3450` belongs to active navigation state, while semantic-runtime currently exposes recognizer endpoints and
  pre-activation route-tree facts.
- Executing routed view-model `getRouteConfig(...)` hooks or detecting repeated hook application. The hook declaration
  opens the effective fields it may override while retaining pre-hook facts; `RouteConfig._applyFromConfigurationHook` /
  `AUR3550` remains a runtime view-model configuration-hook guard.
- Resolving `NavigationStrategy` components outside a concrete viewport instruction. `RouteConfig.component` /
  `AUR3558` stays unclaimed because navigation-strategy routeables remain referential/open until navigation supplies
  the instruction context.
- Emulating dynamic `IRouteContext.getRouteParameters(...)` values beyond static path/query facts. Static route rows
  expose parameter names and decoded values from closed recognizer endpoints, `RouteNode` rows expose child-first,
  parent-first, append, and by-route aggregates over the materialized transition node chain, and
  `RouteContextParameterRead` rows align authored read shapes with route path parameters. Runtime query-merge mutations,
  custom route-param object construction, and live active-navigation state remain route-context/runtime frontier work.
- Resolving string or lazy-import routeables through a full `RouteConfigContext` dependency/resource scope. The current
  model handles dependency-array custom-element names for child route contexts and can claim the closed string miss
  where no component is known (`rtNoComponent` / `AUR3552`). Literal `import(...)` routeables reuse the evaluator's
  retained module link, the shared `ModuleLoader` item/pressure product, and canonical resource identity; direct imports
  and provably pure `.then(module => module.Export)` selectors follow the router's raw/first-non-default/default selection
  order without executing arbitrary metadata callbacks. Root-container registration visibility, imported view resources,
  inline templates, and `resolveCustomElementDefinition(...)` guards such as `AUR3551` and `AUR3553` stay unclaimed until
  semantic-runtime has a fuller scope-specific routeable resolver product.
- Emulating arbitrary runtime inputs to path-generation calls such as `generateRootedPath(...)` /
  `generateRelativePath(...)`; `createEagerInstructions(...)` / `AUR3404` belongs to that public API surface, while
  router-resource object values are modeled through `RouteConfigContext._generateViewportInstruction(...)`.
- Exposing arbitrary `TypedNavigationInstruction.toUrlComponent(...)` calls. `instrInvalidUrlComponentOperation` /
  `AUR3403` is a framework internal-bug guard for asking non-URL instruction kinds to render as URL components.
- Executing `RouteContext.setRoot(...)` or `RouteContext.resolve(...)` against arbitrary mutable runtime containers or
  caller-provided context objects. The statically provable duplicate-configuration branch of `AUR3168` is modeled from
  DI registration spending; the other `AUR3167` through `AUR3170` startup/context guards stay outside the static
  app-world product surface.
- Claiming exact `rcNoContextStringComponent` / `AUR3178` from generic route-context absence. Router-resource
  no-context cases stay as open seams until relative string normalization can distinguish an exact framework throw from
  an unresolved context handoff.
- Emulating imperative `Router` API calls against pre-root lifecycle/container state. `Router._ctx` / `AUR3272`
  belongs to using the router singleton before `RouteContext.setRoot` has registered `IRouteContext`; router-resource
  route-context seams are not proof of that lifecycle failure.
- Emulating guard/lifecycle scheduling, viewport-agent activation, route-node/controller activation, redirect loop
  diagnostics, or every redirect parameter edge case. Recognized-route and transition-tree products are pre-activation
  handoff facts, not proof that navigation completed. ViewportAgent unexpected-state guards such as `AUR3350` through
  `AUR3353` stay unclaimed until semantic-runtime admits a transition/activation state-machine product.
- Claiming that every potential `RouteContext` has an active `RouteNode`. The current `RouteContext` products are
  potential contexts rooted in framework-shaped controller/container and viewport boundaries, while
  `RouteContext.node` / `AUR3171` is an active-navigation pointer assigned by root setup or route-tree construction.
- Claiming that every `RouteContext` has a selected or live `ViewportAgent`. Root contexts deliberately have no hosting
  candidate, unresolved child
  hosting stays as a viewport-resolution seam, and `RouteContext.vpa` / `AUR3172` belongs to runtime activation reads
  rather than static route-context topology.
- Claiming that `RouteConfigContext` and `RouteContext` have one-to-one cardinality. Configured topology remains visible
  even when a child route has no currently modeled hosting viewport; potential child contexts require a statically
  compatible viewport-agent candidate, and live contexts remain unmodeled.
- Publishing partial transition `RouteTree` products for a recognized instruction chain whose nested viewport resolution
  stays open. Add a first-class partial tree product before exposing those prefixes as products.

## Watchpoints

- App admission retains evaluator identity for implicit roots, explicit `createContainer()` roots, and authored
  `createChild()` topology. RouterOptions and registration spending therefore follow the exact container attached to
  each `AppRoot`; do not add a router-local source scanner or infer ancestry from receiver names. Runtime rejection of
  multiple Aurelia facades on the same or ancestor container remains execution-order-sensitive and belongs to the
  configuration lifecycle lane, not router topology.
- Router route configs can name components by strings, imported resource definitions, view-model classes, promises,
  navigation strategies, and nested viewport instructions. Keep those forms referential until a materializer has enough
  evaluated source facts to converge them.
  Dynamic `import(...)` route components belong to the promise routeable lane because `TypedNavigationInstruction.create`
  treats promises as lazy module instructions, even when `_resolveLazy(...)` can already point at the fulfilled custom
  element definition.
- Route-config validation should not become a broad TypeScript type checker. Spend `AUR3554` / `AUR3555` only for
  statically closed values matching the router's runtime validation branches; leave weak/external route config values as
  open semantic pressure so the authoring layer can ask for intent or stronger typing.
- Follow-up expression readers must preserve the `StaticModuleEvaluationResult` policy/runtime host. Re-reading route
  component expressions through a fresh evaluator amputates dynamic-import and framework intrinsics that the module graph
  already resolved.
- Project evaluation publishes one result per module. A dependency placeholder with no evaluation must be replaced when
  that module is later admitted as a static-evaluation root, while retaining both dependency and root origin provenance;
  map presence alone is not proof that the module's evaluated exports reached resource recognition.
- Dynamic route values that call view-model methods should consume the binding-source evaluator's activation facts.
  Direct `resolve(ClassKey)` state reads can close through the shared Aurelia evaluator host, and registered/interface
  keys can close through `RuntimeBindingSourceActivationContext` when the router-resource render site carries an active
  modeled controller/container ancestry. Router-resource binding scope lookup must use the same render-context-aware
  instruction scope lookup as observation and overlay consumers: custom-attribute controllers are created from an
  instruction, but the expression scope belongs to the controller that rendered that instruction sequence, often a
  parent renderer or synthetic template-controller view. Summarized repeat-local string-pattern arguments remain honest
  source-value pressure rather than router-local special cases; when the shared representative-value substrate can keep
  the static route prefix, router materialization should consume it, and when a later lookup needs exact per-item
  correlation it should stay as value-flow pressure rather than inventing href-local matching.
- Router resources (`au-viewport`, `load`, `href`) are ordinary Aurelia resources supplied by router configuration.
  They flow through the same resource/registration/DI/compiler-world machinery as framework resources, not through a
  router-only shortcut.
- Router-owned source serializers live beside the router substrate. `route-instruction-source.ts` owns authored
  `load`/`href` attributes, and `route-configuration-source.ts` owns generated route-decorator object literals. Keep
  internal source producers on those helpers so generated route source, route products, diagnostics, and future
  edit loci do not split into separate string templates.
- Authoring value completion for router resources should mirror that same shape. `load` and internal `href` values can
  offer modeled route-config ids/paths as candidates, but `href` remains open-ended because the framework intentionally
  allows external URLs and only turns non-external values into viewport instructions.
- A dynamic `href` flowing through a weakly typed callback, external-link-like field, or bare external module should
  remain open. A non-current-window `target` makes external/native-link intent more likely for authoring repair, but it
  does not close the value because `HrefCustomAttribute.valueChanged(...)` still rewrites non-external strings.
  String-pattern closure is for values where the evaluator can see a static internal route prefix; it is not a license
  to classify arbitrary dynamic strings as internal router instructions.
- Static `href` and `load` strings are not single opaque component names. The framework sends them through
  `RouteExpression.parse(...)` before route-tree transition compilation, so semantic-runtime should preserve nested
  children, sibling `+` segments, viewport suffixes, root-only expressions, query params, and fragments before any
  recognizer matching is attempted. The parser substrate now exposes both the framework-shaped expression tree and
  source-backed parser failures: `exprUnexpectedSegment` / `AUR3500` and `exprNotDone` / `AUR3501` are router issue
  products for closed malformed strings, not open seams. Use the expression tree when a framework algorithm branches on
  expression kind, such as redirect migration.
- Object-form `load.bind`/`href.bind` values are not RouteExpression strings. They belong to the
  `RouteConfigContext._generateViewportInstruction(...)` substrate, whose output re-enters the string route-expression
  lane only after endpoint path generation succeeds. Keep failures as router issue products when the framework would
  throw, not as recognizer misses.
- Relative router-resource strings must normalize against `RouteContext.createViewportInstructions(...)` before
  recognizer matching. The prefix reader consumes every leading `../`; materialization then climbs once per prefix while
  a parent exists and clamps excess traversal at the root. Re-reading the raw value in the context-aware lane can leave
  excess prefixes for `RouteExpression.parse(...)` or recognize against the wrong `RouteConfigContext`.
- `@aurelia/route-recognizer` is a lower-level route matching engine. Do not model it as app semantics until router
  materializers actually need recognizer-level route matching facts. State and endpoint products are now parser-like
  substrate; candidate and recognized-route products should follow the same framework-grounded path rather than becoming
  a small extension of route config rows.
  Start from Atlas `framework.router` recognizer rows so the semantic-runtime model follows Aurelia's actual
  segment/state/candidate machinery.
