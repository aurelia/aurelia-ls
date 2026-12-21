# Framework selection and compatibility evidence

Use [Review framework versions](../../docs/framework-versions.md) for editor, MCP and configuration instructions.
This note describes which claims the runtime can make. It is not a minimum-version declaration for a workspace.

## Following a decision

1. **Capture the actual edge.** [Project module resolution](src/project-analysis/README.md) records the importer,
   its mode, the selected package owner and a separate JS candidate before declaration merging. The request
   can be a range or an npm alias. A matching request, lockfile, type-only edge or JS candidate is not an
   admitted registration. Specifiers are not identity. A linked checkout's package version is still its
   advertised version, not evidence that its code matches a development revision.
   A manifest request for a `pkg.pr.new` build is retained as a flag, not a URL. Its version
   can still resolve to RC.2, but automatic rules using that edge stay open. This signal is
   not a revision detector. [Build identity](src/framework/build-identity.ts) compares the selected
   implementation entry against the release catalog. A conflict or unrecognized build prevents
   automatic release claims for that operation. Unavailable evidence can leave a metadata-only
   reading. A match can support **several** releases and says nothing about an unobserved bundler
   replacement, the rest of the package or what the browser actually loaded.
   The [installation summary](src/framework/installation.ts) distinguishes a shared entry
   (a file matching several releases) from multiple copies (separate installations). A divergent
   alternate entry or export condition calls for checking both serve and build. It doesn't
   automatically change which implementation the analyzer selected.
   The build state is relative to the **advertised release**. Matching only the 2.0 preview is
   evidence against an advertised RC.2 implementation, not evidence that the file is broken.
   `freezeDifferences` and `candidateDifferences` review files against **separate references**. Replacing just one file
   with its published counterpart can improve agreement with RC.2 while breaking agreement
   with the preview. Neither result selects an active preview.
2. **Select the owner.** [Installed packages](src/framework/installed-packages.ts) reads ordinary imports
   and re-exports from the captured app and tooling graphs. The registrar can live in another package.
   [StandardConfiguration provenance](src/framework/standard-configuration.ts) follows admitted values,
   including customized registries and browser defaults. For example, when a facade re-exports a nested
   runtime, an unrelated decorator in the entry module must not select the compiler. Follow
   `aurelia → runtime-html → template-compiler`, including the runtime's own parser and evaluator dependencies;
   don't probe all three from the entry module. A shipped JS importer does not inherit TypeScript
   `paths` from its consumer. The application checker still uses its own paths. These are static
   resolutions under captured conditions, not simulations of arbitrary bundler plugins. If a
   captured Vite remap can redirect a relevant owner, the affected automatic reading stays open.
   A [partly understood alias pattern](src/resources/vite-resolution.ts) can instead leave
   a particular import in doubt. The analyzer never runs a project-supplied regular expression
   to resolve it. A known spelling can still be useful for comparison while the binding is
   unverified for rename. That qualification follows the affected declaration and app, not all
   `<let>` sites. Opaque plugins and dynamically constructed aliases still need a build check.
   **Declarations are separate.** A type entry can re-export a different leaf through an
   identical index. TypeScript can also redirect a second package with the same package ID
   to an earlier syntax tree. Check the physical declaration edge and the declaration selected
   at the site; `declarationIssues` refers to the package's advertised release. A declaration
   disagreement need not invalidate an unrelated JS rule (or vice versa). Type-only imports
   never prove registration. Source comparisons cannot recover a previously shipped bundle.
3. **Choose rules, not a global era.** [Release cells](src/framework/release-rules.ts) require evidence for
   each operation's owners. A change to the compiler's own kernel implementation can affect let names
   even when the compiler entry did not change. A root gets its own [compiler context](src/framework/app-framework.ts); the project
   summary can be mixed when two roots have individually known answers. Router selection additionally
   checks the registered router's recognizer and shared runtime instance. No installed profile is
   selected by scanning JS for fixes. A development override records a pinned interpretation, not a
   second installation. The router proposal overlays the active non-router interpretation.
4. **Use and revalidate.** The app's pre-template computation observes resolution reads. The compiler
   family checks the context before carrying instructions forward. Parser equality, scope analysis and
   cursor reparsing use the selected service. A changed package, lost file or retargeted link may matter
   even when no template or project file changed. [Framework reports](src/api/framework-report.ts)
   compare site values on one captured source world, not instruction handles, English text or a new disk
   snapshot. For a shared router site with verified placements, the authored placement is also part
   of the comparison key. A proposal alone cannot replace live diagnostics. Rechecking after an
   upgrade compares two interpretations of the **current** source, not a stored earlier installation.
   Unchanged means agreement on that observation, not proof the upgrade is safe or that a prior
   failure was fixed. Keep unknown sites distinct from changes.

A plain version outside the verified set is unsupported. An invalid version or inconclusive implementation
is unknown. A missing edge is not a failed registration. Conflicting package identities are mismatches.
Editor recovery can still use the baseline model for incomplete inputs; it is not evidence that the site
behaves like RC.2. The checker, tooling protocol, [build target](../aot/README.md) and optional release-specific
link recipes have separate compatibility boundaries. The detached compiler wire remains v11; in particular
an editor profile does not make an RC.0 or RC.1 application a supported AOT input.

## Verified changes

These are **behavior boundaries for the tested releases**, not open-ended semver ranges. The published
controls are 2.0.0-rc.0, .1 and .2. In the table, **development** denotes the historical
`master-af62886741` pin. The full **freeze** (`freeze-5ca34bb1f0`) is a separate, unreleased
interpretation. Both include the non-router development behaviors in this table. See the exact
[revision catalog](src/framework/versions.ts), [native fixtures](../../fixtures/release-versions/README.md)
and [router rules](src/router/README.md). The development snapshot predates the
[#2595 merge](https://github.com/aurelia/aurelia/pull/2595). The two router snapshots
(`1f1641b78b`, then `a46dfd2565`) are earlier PR revisions, not the merged result.
The latter changes how a disabled `href` handler writes attributes (`00469d984e`).
Neither router pin changes non-router behavior. The freeze includes subsequent integration and
other non-router changes; it is not either proposal applied over the installed packages.

Read each line as a specific operation, **not** a verdict that the application changed. A comparison
evaluates the same source twice. It neither installs a second set of declarations nor executes a
different build. Type review identifies calls or declaration uses worth checking, not the complete
set of TypeScript diagnostics on the proposed packages.

| Boundary | Author-visible behavior and proof |
| --- | --- |
| RC.0 → .1 | [Composition](test/framework-versions-compose.test.ts) (#2376): `flush-mode="async"` can reach the composed target as a captured attribute on .0. The host consumes the bindable on .1/.2, can batch model updates and rejects an invalid mode with AUR0809. Check both the inner value and activation count. Explicit `.attr` is a separate control. |
| RC.0 → .1 | [Self-reference](src/observation/rc-compose.ts) (#2361): direct hydration of the definition itself can warn in a **development** compiler. A nested conditional definition is different; `show.bind` alone does not defer creation. This isn't a production error or proof of nontermination. |
| RC.0 → .1 | [Method and getter observation](test/framework-rc-observation.test.ts) (#2382, #2374): `@computed('v')` on a method throws AUR0228 on .0; bare use need not have that code. `@astTrack` is absent. On .1/.2 a tracked template call can observe the body. An explicit `deps: []` on a getter no longer follows the same automatic reads. Test a write after first render, not just the initial value. |
| RC.0 → .1 | [Watch delivery](src/observation/rc-observation-sites.ts) (#2377): for an admitted `IObservation.watch` with `immediate: false`, .0 waits for `run()`; .1/.2 subscribe on creation without delivering the initial callback. Check the first subsequent mutation. A spread overriding the option stays open. |
| RC.0 → .1 | [Validation](test/framework-versions-plugins.test.ts) (#2389): stronger concrete rule property and callback types can expose type errors. Not a change to which values pass. |
| RC.0 → .1 → .2 | [Decorator types](test/framework-versions-decorator-types.test.ts): computed factory result getter-only → `any` → typed getters and methods (#2382, #2412). The compatibility `computedFrom` decorator result goes `void` → `any` → `void` with identical compatibility JS. **Direct .0 → .2 is not a union of adjacent reports.** Check explicit type arguments and typed factory wrappers. |
| RC.0 → .1 → .2 | [Vite](test/framework-versions-vite.test.ts) (#2386, #2417, #2419): explicit default HTML imports start using the template hook in .1. Mode, not command, selects virtual paths until .2. With Vite 7, staging builds and production-mode serve can disagree. Development conditions can affect unrelated packages before .2, including a build without explicit mode. Verify emitted module IDs in both commands. |
| RC.0 → .1 | [Vite hot replacement](src/resources/vite-version-observations.ts) (#2378): when the preset generates a hot hook for a paired component, older code can lose controllers after the first edit. Enter a draft and exercise **two** consecutive updates. One successful edit is not evidence that the draft survives. |
| RC.0/.1 → RC.2 | [Windows Vite filters](test/framework-versions-vite.test.ts) (#2420): a module ID differing only in drive case can be included or excluded differently. The review needs an applicable filter and a same-drive witness. It cannot determine which IDs the running host supplied. |
| RC.0/.1 → RC.2 | [Vite decorators](src/resources/vite-version-observations.ts) (#2449): the .2 plugin declares Vite `^7.0.2 \|\| ^8.0.0` as a peer and can transform decorators before Oxc. Even an undecorated class can acquire `@customElement` through conventions. Check `pre: false`, explicit opt-out and decorator-specific filters independently of convention reach. Installing successfully does not prove the generated module runs. |
| RC.0/.1 → RC.2 | [Kernel DI](test/framework-versions-di.test.ts) (#2438, #2440): an interface lookup with no provider changes from AUR0009 to AUR0012; a fresh request could throw TypeError before AUR0017 depending on earlier fresh activations. Before .2, reading base dependencies first can defeat a subclass's own static inject list. Standard decorator writes can modify inherited annotations. Compare both lookup orders in clean containers; a declaration is not proof of actual activation order. |
| RC.0/.1 → RC.2 | [Virtual repeat](src/observation/rc-plugins.ts) (#2409, #2410): a registered virtual repeater can account for a static gap and refresh after an inner collection mutation through a converter. Check scroll position and mutate without replacing the collection. A renderer change alone does not prove a visual change. |
| RC.0/.1 → RC.2 | [Service declarations](test/framework-versions-plugins.test.ts) (#2387, #2412): `PropertyRule.email()` is deprecated and can warn in development, not a new pattern. Dialog `whenClosed()` overloads can preserve a declared result type. A generic argument does not check the value passed to close: test the actual success and cancellation payloads with the selected renderer. Watch callback typing also changed; a named callback accepted by the checker need not expect the correct runtime value. |
| RC.0/.1 → RC.2 | [Custom element types](src/observation/rc-compose-types.ts) (#2444): the obsolete `define` member disappears from the interface. It was not invoked as a lifecycle hook in any of these releases. |
| RC.0/.1 → RC.2 | [Update behavior](src/observation/rc-observation-sites.ts) (#2442, #2421): cyclic graphs can overflow older deep observation. Pending visibility writes can run during detachment. Check updates during an actual detach. Queue configuration APIs belong to `@aurelia/runtime`, not necessarily the facade. |
| RC.0/.1 → RC.2 | [Let names](test/framework-versions-let.test.ts) (#2446): `order_id` writes `orderId` before the fix and `order_id` afterward. The effect, visible local, diagnostics and detached RC.2 target agree. Dashes still camelize. |
| RC.0/.1 → RC.2 | [Repeat object patterns](test/framework-versions-reactivity.test.ts) (#2448): parsing, reserved-name validation and creation of reactive row locals are separate. A name can resolve to the outer scope on older releases. Assigning a newer row local does not write back through to the item. |
| RC.0/.1 → RC.2 | [Keyboard maps](test/framework-versions-keys.test.ts) (#2445): `z`, `90` and `122` enter the default key map before application customization. This changes modifier candidates, not a promise of event dispatch. |
| RC.0/.1 → RC.2 → development | [Official Vite conventions](src/resources/README.md) (#2450, #2455): distinguish incidental `$au` text from a static definition, then require export for convention discovery. Skipping a private peer is different from rejecting a private paired component. Exports, disabled/excluded transforms and command reach have [controls](test/framework-versions-conventions.test.ts). |
| RC.2 → development | [Linked branches](test/framework-versions-linked.test.ts) (#2453): the selected adjacent controllers, not a textual search for `else`, fund the chain. Retain the remaining type after each false branch. A controller-free sibling does not necessarily break runtime adjacency. |
| RC.2 → development | [Native text](test/framework-versions-native.test.ts) (#2563): element content replaces per-hole text targets for native HTML textarea/title, preserving each expression and its [scope](test/framework-versions-native-scope.test.ts). SVG title, ordinary content, properties and a resolved custom element are controls. See the round-trip check below. |
| RC.2 → development | [Named ancestors](test/framework-versions-optional.test.ts) (#2471): a guard on the ancestor is not a guard on the call. The parser also changes [nested bare constructors](test/framework-versions-optional-constructor.test.ts) and compact array repeat declarations. Use explicit constructor parentheses or spaces around `of` for the older controls; not a bulk rewrite rule. |
| RC.2 → development | [Content refresh](test/framework-versions-reactivity.test.ts) (#2469): array results reconnect even when unchanged. Don't remove the array guard or generalize this change to every interpolation. |
| RC.2 → development | [Translation text](src/i18n/README.md) (#2424, #2562): static tags **and decodable character references** such as `&amp;` can appear literally on text targets. Explicit HTML is separate. A nonempty plain text node can be reused. No inference of locale or advice to switch to HTML. |

### A resubscribed collection count can go stale in RC.2

The runtime change in #2439 detaches the count observer when the last subscriber leaves.
That fixes the subscription lifetime but introduces an observable risk on reattachment:

```html
<output if.bind="open">${orders.length}</output>
```

Start with two orders and only this binding listening to the count. Wait for
`tasksSettled()` after each operation. Set `open = false`, push a third order, and set
`open = true`. All three releases display 3. Pop one order: .0 and .1 display 2; **.2 can
still display 3 even though the model has 2**. A further pop shows 1 in all three. Test
`Map.size` and `Set.size` the same way, and callback delivery if a watch is stopped and
recreated. Returning to the **old count** matters; if the next count is 4, the display
can look correct even when the previous value delivered to a listener is stale.

The freeze and the historical development pin refresh the comparison value on
resubscription (#2584). The freeze agrees with .0 and .1 on **delivery** in this sequence,
not on subscription lifetime: those releases kept the owner subscription. Consequently
the .0 → freeze result for this observation is not the sum of two adjacent changes.

The [template review](test/framework-versions-collection-count.test.ts) uses tracked,
checker-backed count reads in a built-in `if` view or conditional expression, including a
plain getter with a single auto-tracked `this.field.length` or `this.field.size` path. A continuously
listening sibling on the same receiver, `show.bind` alone, string length and event-only
reads are controls. [Watch review](test/framework-watch-counts.test.ts) covers recognized
service calls with eligible count reads. Neither proves that the application actually
removes the last listener, keeps the same collection or mutates it during the gap. Test
more complex getters, external subscribers and aliases separately. Do not change visibility semantics
or add a permanent subscriber merely to silence a finding.

## Release audit and remaining manual checks

The [public ledger](../../scripts/release-census.json) covers all 31 public framework and tooling
workspaces from these tags: 93 archives. The three release commits are `9316e3eb9d`, `df25c70f86`
and `4ff6090659`. Registry git heads match the tags. The packages declare 156, 157 and 157
in-family dependency edges respectively, each pinned to its release. The recognizer acquired a
kernel edge in .1. An application's physical installation can differ from this graph.

Of the 55 first-parent changes between .0 and .2, 40 touch a public package's source (12 to .1,
28 to .2). For navigation see the [router owner](src/router/README.md) and [review guide](../../docs/router-migration.md):
context and eager support, target handling, encoded residue, empty paths, containerless viewports,
history, guards, title typing, route IDs and base handling require independent routing evidence.
Do not treat `@aurelia/router-direct` as `@aurelia/router`. The source counts are an audit
denominator, not a percentage of application sites found. One change can have several effects;
one effect can cross package boundaries. The remaining 15 commits include release metadata,
documentation, CI and test changes. Read emitted declarations and dependencies even when a
package's own source tree is unchanged.

Of the 40, 12 involve the router family and 28 involve other public packages. For the latter,
**26 changes have at least one source-site rule**, not necessarily every affected site: 8 of
8 changes leading to .1 and 18 of 20 leading to .2. The toolchain compatibility change #2447
is manual-only. The remaining commit (`24c50ef00b`) is an unchanged public control.
For example, the #2421 review finds specific queue APIs and pending visibility updates; it
doesn't establish whether a user's task sequence would have tripped the previous deadlock guard.

| Area | Disposition |
| --- | --- |
| Build and HMR | #2378 also changed the webpack loader. Verify state and invalidation under the actual transport; do not infer webpack behavior from a Vite finding. #2447 changes the internal conventions compiler dependency from `typescript` to `@typescript/typescript6`; it does not extend checker-host support to TS7. Check the application compiler, loader and installed peers independently. |
| Runtime-only | #2439 subscriber lifetime, #2442 consecutive setters and dirty resets, #2377 stop/restart sequences, #2421 yielding, cancellation and pending layout writes require an actual sequence. Test queued input or title writes while detaching, not just text interpolation. No memory, timing or universal teardown claim follows. |
| Public type scope | `isInstruction` lost an internal annotation at `24c50ef00b`, but was already present in all three packages' runtime and declarations. No new availability finding. Check custom connectables and testing mocks implementing `observeExpression` after #2382. Check overloads, custom decorators, legacy emit and wrappers with the actual application compiler. |
| Mixed and dynamic apps | Manually verify duplicate DI keys, independent virtual-repeat plugin/runtime installations, inherited defaults, dynamic mode selection, computed names, wrappers, and registration or configuration that cannot be established statically. Recovery semantics or zero observed sites are not evidence of compatibility. |

### RCs ↔ the Aurelia 2.0 preview

The [2.0 candidate](../../scripts/framework-candidate.json) is a separate full target
(`candidate-5e3888dfe6`). The six changes after the freeze affect four archives:
runtime, runtime-html, fetch-client and router. The 379 declaration files match
the freeze. Neither a shared file nor the RC.2 manifest label selects a profile.
Compare the same project in each direction and check the [running application](../../docs/freeze-upgrades.md).

* **Observed writes** (#2624): distinguish a setter that runs without refreshing
  the value from a write that fails. Check explicit dependencies separately.
* **Async startup and cancellation** (#2625, #2627): a pending shutdown requested
  from `au-started` and a guard redirect overtaking a subscriber's load were
  regressions in the freeze, not failures on published RCs. Whether a restore
  overwrites a retry after a route miss (#2605) is a separate question.
* **Request replacement** (#2626): check the retry limit across cloned requests
  separately from method eligibility. Count transport calls and inspect their URLs.
* **Hydration and portals** (#2628, #2629): check the saved child and sibling,
  not just initial text. Record the callback receiver independently of any
  write to the bound override.

The counts below describe **only the earlier freeze**, not the candidate.

The [frozen inputs](../../scripts/framework-freeze.json) identify 31 archives and 157 internal
edges from `5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d`. They still advertise RC.2.
Nine packages, including `aurelia`, share their production ESM entry with RC.2.
`@aurelia/state` is one of the nine but its declarations differ. Check the actual owner of
each operation. Selecting `freeze-5ca34bb1f0` changes the interpretation, not the installed code.

Of **85** first-parent commits after RC.2, **59** touch the source of a public workspace.
Include a 60th in the behavior audit: #2618 changes production validation with build
configuration, not package source. Ten of these 60 concern routing; use the [router
review](src/router/README.md) for merged navigation behavior including the later fixes,
not either pre-merge router snapshot. The remaining 50 include changes already present
at the older development pin and changes with **no** new site rule. For example, #2539
skips unnecessary static interpolation parsing, #2475 includes optimizations partly
reversed by #2473, and #2622 preserves projection after `processContent` and first-row
`$previous` semantics. Conversely, #2623's build title hides Portal and compatibility changes.
The other 25 commits concern tests, documentation and tooling; shorthand registration
guidance (#2582) does not make a shorthand active.

#### Compiler and expression checks

These are paired checks against **each** RC, not inferred from a current package version.
Use [the parser and app fixtures](test/framework-freeze-expressions.test.ts) to distinguish
input that fails, input that changes meaning silently, and controls.

| Input | RC.0, .1, .2 | Freeze |
| --- | --- | --- |
| `${[1,2].length} of books` | AUR0170: iterator lookahead reaches outside the interpolation hole. | Renders `2 of books`. Moving “ of ” before the array is a control. |
| `[key,,value,]of[[label,0,count]]` in a repeat | Does not assign the intended locals. | Destructures the row. Check what each row actually reads. |
| `pass(new Entry)` / `new Entry instanceof Entry` | Lost delimiter (AUR0167) / unconsumed operand (AUR0156). | Preserves the following token. |
| `arity(new Entry, -n)` | One argument. | Two arguments. `new Entry()` disambiguates on both sides. A stray separator in `new Entry;` can now produce AUR0156. |
| `$parent.label` with no parent in a tracked text binding | Can fail even outside strict mode (AUR0199). | Undefined outside strict mode, AUR0114 in strict mode. Raw evaluation without observation can fail differently. |
| `$parent?.label` at the same site | The named lookup loses the receiver guard. | No name lookup when that ancestor is missing. A typo on an existing parent still matters. `$parent?.$parent.label` guards only the first step. |
| `if`, then `else if` on one sibling, then `else` | Later `else` can be orphaned (AUR0810). | Test all three paths. A plain element between branches need not reset controller adjacency. |

For #2471, also test any stored expression trees. In an `@aurelia/validation`
`Serializer.serialize` → `Deserializer.deserialize` round trip, even `run?.()` can
return as `run()` when **either** endpoint is an RC. A new reader cannot reconstruct a
guard that a writer dropped. The [codec review](test/framework-freeze-serialization.test.ts)
identifies the field policy at direct calls. It does not inspect a live payload or certify
that a second process uses a compatible parser. Compare the original syntax, the encoded
fields and the unparsed result. This concerns validation ASTs, not the detached AOT format.

For #2563, browser rendering alone can pass on every release. Preserve the server
markers, serialize, parse as HTML again and hydrate with matching packages. In the
native textarea/title controls, the RC marker inside the element became literal text
on reparse and hydration failed. The 2.0 preview targets the element instead. A textarea
was reused: changing the model updated its default value without overwriting dirty
input; resetting its form showed the new default. Ordinary text and SVG title worked
on both sides. Test **nested targets** separately: #2613 changes which view owns a
hydrated binding. Edit two nested inputs independently and inspect both model values.
These checks do not certify an SSR stack.

#### Build inputs and convention owners

* [Direct preprocessing](test/framework-versions-preprocess.test.ts) (#2452, #2468):
  `preprocess` needs a third `IFileUnitHost` instead of optional separate callbacks.
  `nodeFileUnitHost` comes from `@aurelia/plugin-conventions/node` for Node callers,
  not browser code. In contrast, the **fourth** argument to `preprocessHtmlTemplate`
  remains a callback; omission can now leave an extensionless import unresolved.
  Check emitted modules when `transformHtml(html, unit)` returns imports and a template
  expression. Direct hot-code generation reads `isDev` (defaults to true), not `NODE_ENV`.
  The setting can change when an HTML-only view calls `CustomElement.define`, even
  without a hot-update callback. Check top-level config calls too: an adapter's
  built-in host does nothing for a call you make yourself.
* [Class pairing](src/resources/resource-convention.ts) (#2455): when two plain classes
  match a component file, the last matching **export** can replace a later private
  match. No eligible export can fail the transform. Do not equate this with a private
  resource elsewhere in the file that is simply no longer discovered.
  Before exporting a peer or rolling back, check the transformed module: adding
  local dependencies can move `class Panel` below `export default Panel`, which
  reads the class immediately. An export list is a live binding instead.
  For webpack, verify the loader's own copy of plugin-conventions, not Vite's.
* [Vite](test/framework-freeze-vite.test.ts) (#2452, #2466, #2468, #2473):
  distinguish the command, fallback mode and `NODE_ENV`. With Vite 7 and no explicit
  mode, a build that selected development Aurelia code can now select production.
  Hot-code generation follows command rather than `NODE_ENV`; transport is separate.
  Check relative image URLs, source sets, fragments and missing files under the deployed
  base. A bundled file may load where a page-relative URL failed, or duplicate an
  existing copy strategy. Compare `templateAssets: false`, bound URLs and exclusions.
  Follow nested HTML imports: a missing image can stop the child transform even
  if every URL in the parent resolves. Check the actual paired extension; a
  same-stem `.haml` file sorts before `.html`. Disabling conventions is not a
  general escape: script hooks can still rewrite HTML imports and generate a
  decorator for a separately exported converter. Verify that its helper is in scope.
* **Other adapters:** verify custom loaders against emitted modules. In particular,
  the Parcel transform is outside the inferred pairing model. Test with the process
  started from the app and from its parent: resolving a relative file unit from the
  wrong working directory can miss a real view or find a different one. Neither
  a successful install nor a direct preprocessor test with an explicit pair settles that.

#### Other source reviews and manual boundaries

| Area | What to exercise |
| --- | --- |
| Events and local elements | #2616 changes fallback handling of modifier lists. Verify the selected command, key aliases including space and tab (#2614), custom registrations and real dispatch. Check local bindables for duplicate public attribute names (AUR0712, #2621); plugin instruction recognition (#2619) is not a guarantee of renderer support. |
| Inheritance and lifetime | Declare siblings in both orders. Check inherited bindables, children/slotted callbacks (#2612), inherited watches (#2577), per-instance observable field initializers (#2548) and the actual decorator overload (#2457). Retiring an uncached view is not permission to dispose a borrowed resolver (#2557). |
| Reads and updates | Check `object[key]()` and listener callbacks separately from free functions (#2472), computed options and nullable dependencies (#2456, #2476), null-prototype and special own keys (#2470, #2608), proxy-observed array method arguments (#2611), batch boundaries and index writes **through Aurelia** (#2541, #2558). Do not assume arbitrary JS assignments are observed. |
| Reopened editors | For #2610, hide an editor for row 0, prepend B while hidden, reopen and remove B. RCs can show B while a keystroke changes A. The 2.0 preview fixes the single-listener case. **Another live listener plus a new one opened on an interim B inside a nested batch can still show B and write A.** Check submitted records, not just displayed text. |
| Views | Exercise uncached disposal (#2464), repeated rows and `with` reattachment (#2570, #2603), late promise settlement (#2572), virtual row detach (#2573) and hydration start/stop (#2561). Check overlapping lifecycles (#2461), class/style removal (#2564), serialized Portal moves and callback targets (#2569, #2623) in the real host. No inferred user interaction or scheduling. |
| Services | Test whole-form validation of two rows sharing a rule, first-event triggers (#2602) and protected fallback keys in a **production** custom rule (#2618). Check a descendant's cancel event in a standard dialog (#2579), aborted and non-idempotent request retries (#2554), and form body content types under JSON defaults (#2555). Do not infer server outcomes. |
| Consumers | #2620 includes compiler result types, virtual-repeat consistency, compatibility listener exports, state and translation renderer declarations. Check declaration emission in the actual consumer: this is not a package-wide type guarantee. A renderer may have been available in JS despite a missing declaration. Fewer compatibility warnings (#2623) do not reverse deprecation. |

## Reproduce

From the repository root after installing the workspace dependencies:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime build
node scripts/run-vitest.mjs packages/semantic-runtime/test/framework-versions- packages/semantic-runtime/test/framework-report packages/semantic-runtime/test/framework-rc-observation packages/semantic-runtime/test/migration-assessment
git -C aurelia diff v2.0.0-rc.0..v2.0.0-rc.1 -- packages packages-tooling
git -C aurelia diff v2.0.0-rc.1..v2.0.0-rc.2 -- packages/template-compiler/src packages/runtime-html/src
git -C aurelia log --oneline v2.0.0-rc.2..af62886741 -- packages packages-tooling
git -C aurelia log --first-parent --oneline v2.0.0-rc.2..5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d
node scripts/run-vitest.mjs packages/semantic-runtime/test/framework-freeze- packages/semantic-runtime/test/framework-versions-preprocess.test.ts
```

The history commands require the corresponding refs, not a checkout switch. To independently
audit the public registry, run `node scripts/release-census.mjs` with Node, Git, tar and
network access. It checks SHA-512 before reading archive contents, writes no packages, and
does not execute their code. It records SHA-256 for distributed JavaScript, the exported
declaration entries and selected leaves, **not every re-exported type**. Use `--details <file>` for release dates,
channels and archive SHA-256. Use `--organization` to cross-check the public npm organization
for candidates outside the tagged workspaces. For example, neither `@aurelia/router-lite` nor
`@aurelia/http-server` published one of these RCs. Investigate extra names before assigning
framework support; this is not a discovery mechanism for arbitrary third-party plugins.

### Inspect a handoff without changing the supported versions

Run `node scripts/release-versions-intake.mjs` from the repository root to verify the two
checked-in ledgers offline. A zero exit here means **consistent evidence**, not that a new
release passed. The [admission table](../../scripts/release-versions-targets.mjs) records
the native label, version and SHA-256 of each reviewed public record. The digest includes
the tag commit, package names, tarball integrity and ordered export conditions. A new
tag or registry response cannot silently replace an earlier record.

For a **local full-stack successor**, get the packet directory and the manifest SHA-256
independently from the packager. Keep the directory intact. Use Node and tar:

```sh
node scripts/release-versions-intake.mjs --packet "$PACKET" --manifest-sha256 "$EXPECTED_SHA256" --reviewed-source "$SOURCE_ID"
```

The [reader](../../scripts/release-versions-intake.mjs) accepts the freeze handoff layout:
`manifest.json`, `preview.json`, `source.json`, `graph.json`, `resolution.json`,
`app/package.json`, `app/package-lock.json` and `packs/*.tgz`. It uses the relative
archives, not the sender's absolute paths. Supply an independent JSON file containing
`rev`, `tree`, `lockBlob` and `sourceLockSha256` from the reviewed source. Omitting
`--reviewed-source` checks internal agreement only. Inspect the package changes, ordered
exports and shared ESM entries. File deltas compare paths present in both inventories;
the public census retains fewer declaration leaves than the local archive manifest.
An identical entry is not an identical archive. Each member digest, conditional entry,
declaration inventory, local package lock, importer edge and recorded Node resolution
must agree. A changed package count can be legitimate. A missing edge paid for by a
duplicate cannot.

This checks the supplied evidence; it does not rebuild source, certify external peer
ranges, rerun TypeScript or observe a browser. Replay a clean install in another
directory, including the third-party lock and peer choices. If a changed topology or
export form is rejected, inspect it and add a real control before extending the reader.
Keep the historical freeze, the older router snapshots and published packages distinct.
Do not pass another tree to `--freeze`, even when both manifests advertise RC.2.

### Admit another RC or the stable release

1. **Discover separately.** With the tag present and network access, run
   `node scripts/release-census.mjs --candidate <new-file> --details <details-file>`.
   The first file is a review copy, not the live ledger. Inspect it offline with
   `node scripts/release-versions-intake.mjs --census <new-file>`. Check each published
   package against the retained release archives and tag commit, including the tooling
   subpaths and declaration wrappers. Resolve missing `gitHead` evidence against the
   release commit, tag and artifact integrity before admission. Missing heads remain
   visible for review and block promotion. A conflicting head is never an exception.
2. **Demonstrate the change.** Compare native behavior, public JS and declarations
   against each RC, not just the preceding one. Use the actual build tools and both
   Vite commands. Include unchanged neighbors, refusals, mixed installations and a
   restored lock, source and configuration. Rerunning the reverse comparison alone
   is not rollback. Keep the earlier freeze controls separate.
3. **Record an identity once.** After reviewing those bytes, add the new native
   label, version and reported `receipt` to the admission table. In the same change,
   put the reviewed candidate at [release-census.json](../../scripts/release-census.json).
   Alternatively `node scripts/release-census.mjs --write` rechecks the registry
   against the reviewed records before replacing the ledger. A changed package set
   needs an explicit decision. Run `node scripts/framework-build-catalog.mjs --write`
   and repeat without `--write`. It generates both the runtime entry fingerprints and
   [lightweight target identities](src/framework/target-identities.ts); don't hand-edit
   them. New releases are comparison targets, not a way to override the active installation.
4. **Review semantics independently.** Add explicit [release behavior](src/framework/release-rules.ts)
   and [native expectations](../../scripts/release-versions-browser.mjs); neither follows
   from the receipt. Run `node --test scripts/release-versions.test.mjs` and the
   [profile and entry checks](test/framework-build-identity.test.ts). Check the public
   setting schemas, editor and CLI/SDK validators, examples and supported TS lanes.
5. [Run and compare the complete native matrix](../../fixtures/release-versions/README.md#compare-the-analyzer-to-a-completed-native-run).
   Three published RCs give nine directed controls; another endpoint adds three in,
   three out and one self comparison. Behavioral agreement on local packs is not
   qualification of the eventual registry install. Repeat the affected comparisons
   on published bytes and exercise the installed editor and saved-file tools.

The [installer regression](test/framework-versions-install.test.ts) uses packages that would throw
if executed. It checks warm and cold resolution, withdrawal and restoration. The
[multiple-root test](test/framework-versions-let-importers.test.ts) distinguishes five compiler
worlds reached through the same module. The [rollover check](test/framework-versions-rules.test.ts)
selects only native text in a synthetic release. Adding one behavior must not opt in the rest of a
development profile or silently advance an existing pin.
