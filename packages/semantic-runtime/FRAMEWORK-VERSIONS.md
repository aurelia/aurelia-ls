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
controls are 2.0.0-rc.0, .1 and .2. The development column denotes only `af62886741`. See the exact
[revision catalog](src/framework/versions.ts), [native fixtures](../../fixtures/release-versions/README.md)
and [router rules](src/router/README.md). The development snapshot predates the
[#2595 merge](https://github.com/aurelia/aurelia/pull/2595). The two router snapshots
(`1f1641b78b`, then `a46dfd2565`) are earlier PR revisions, not the merged result.
The latter changes how a disabled `href` handler writes attributes (`00469d984e`).
Neither pin changes non-router behavior.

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
| RC.0/.1 → RC.2 | [Service declarations](test/framework-versions-plugins.test.ts) (#2387, #2412): `PropertyRule.email()` is deprecated and can warn in development, not a new pattern. Dialog `whenClosed()` overloads preserve result types. Watch callback typing also changed; a named callback accepted by the checker need not expect the correct runtime value. |
| RC.0/.1 → RC.2 | [Custom element types](src/observation/rc-compose-types.ts) (#2444): the obsolete `define` member disappears from the interface. It was not invoked as a lifecycle hook in any of these releases. |
| RC.0/.1 → RC.2 | [Update behavior](src/observation/rc-observation-sites.ts) (#2442, #2421): cyclic graphs can overflow older deep observation. Pending visibility writes can run during detachment. Check updates during an actual detach. Queue configuration APIs belong to `@aurelia/runtime`, not necessarily the facade. |
| RC.0/.1 → RC.2 | [Let names](test/framework-versions-let.test.ts) (#2446): `order_id` writes `orderId` before the fix and `order_id` afterward. The effect, visible local, diagnostics and detached RC.2 target agree. Dashes still camelize. |
| RC.0/.1 → RC.2 | [Repeat object patterns](test/framework-versions-reactivity.test.ts) (#2448): parsing, reserved-name validation and creation of reactive row locals are separate. A name can resolve to the outer scope on older releases. Assigning a newer row local does not write back through to the item. |
| RC.0/.1 → RC.2 | [Keyboard maps](test/framework-versions-keys.test.ts) (#2445): `z`, `90` and `122` enter the default key map before application customization. This changes modifier candidates, not a promise of event dispatch. |
| RC.0/.1 → RC.2 → development | [Official Vite conventions](src/resources/README.md) (#2450, #2455): distinguish incidental `$au` text from a static definition, then require export for convention discovery. Skipping a private peer is different from rejecting a private paired component. Exports, disabled/excluded transforms and command reach have [controls](test/framework-versions-conventions.test.ts). |
| RC.2 → development | [Linked branches](test/framework-versions-linked.test.ts) (#2453): the selected adjacent controllers, not a textual search for `else`, fund the chain. Retain the remaining type after each false branch. A controller-free sibling does not necessarily break runtime adjacency. |
| RC.2 → development | [Native text](test/framework-versions-native.test.ts) (#2563): element content replaces per-hole text targets for native HTML textarea/title, preserving each expression and its [scope](test/framework-versions-native-scope.test.ts). SVG title, ordinary content, properties and a resolved custom element are controls. This does not certify SSR or hydration. |
| RC.2 → development | [Named ancestors](test/framework-versions-optional.test.ts) (#2471): a guard on the ancestor is not a guard on the call. The parser also changes [nested bare constructors](test/framework-versions-optional-constructor.test.ts) and compact array repeat declarations. Use explicit constructor parentheses or spaces around `of` for the older controls; not a bulk rewrite rule. |
| RC.2 → development | [Content refresh](test/framework-versions-reactivity.test.ts) (#2469): array results reconnect even when unchanged. Don't remove the array guard or generalize this change to every interpolation. |
| RC.2 → development | [Translation text](src/i18n/README.md) (#2424, #2562): static tag-like catalog values can appear literally. Only admitted text targets with tag-like content are checked. Entity-only strings can also differ but are not detected. Neither locale selection nor a switch to an HTML target is inferred. |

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

### Beyond the published controls

These are not further published-version claims. Before adding an author-facing rule, pair a
changed upstream test with a concrete producer and an unchanged control.

| Area | Disposition |
| --- | --- |
| Keyed calls (#2472) | `packages/runtime/src/ast.eval.ts` at `ae44897b38` changes the keyed receiver, tracked calls and bound callbacks without introducing a different parsed call kind. Check `object[key]()` and references passed to listeners separately from free functions. A property-read or parser match alone cannot certify receiver preservation or collection observation. |
| Decorators and resources | A declaration of a watch does not prove which instance initializes it. Check inherited watches and subclass isolation (#2577, `decorator-watch.inheritance.spec.ts`), instance fields and decorator typing (#2548, #2457), nullable computed paths and getter normalization (#2476, #2456), null-prototype records (#2470) and owner-scoped resolver disposal (#2557) with actual construction, teardown or type checks. No registration or rename advice from these deltas. |
| Observation and lifecycle | Batching, sparse writes and resubscription (#2541, #2558, #2584) require update sequences. Start/stop, view reuse, detach, hydration, portal movement and pending settlements (#2461, #2464, #2561, #2569, #2570, #2572, #2573) require lifecycle traces. Class/style removal (#2564), dialog cancellation (#2579) and aborted retries (#2554) need host effects. Static coverage cannot establish them. |
| Build, performance and documentation | File-host APIs, Vite modes and relative assets (#2452, #2466, #2468, #2473) need the actual build pipeline. Static interpolation fast paths and optimizations (#2539, #2475), benchmark, CI and documentation changes are not new author syntax. In particular shorthand registration guidance (#2582) does not imply a new minimum version. |

## Reproduce

From the repository root after installing the workspace dependencies:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime build
node scripts/run-vitest.mjs packages/semantic-runtime/test/framework-versions- packages/semantic-runtime/test/framework-report packages/semantic-runtime/test/framework-rc-observation packages/semantic-runtime/test/migration-assessment
git -C aurelia diff v2.0.0-rc.0..v2.0.0-rc.1 -- packages packages-tooling
git -C aurelia diff v2.0.0-rc.1..v2.0.0-rc.2 -- packages/template-compiler/src packages/runtime-html/src
git -C aurelia log --oneline v2.0.0-rc.2..af62886741 -- packages packages-tooling
```

The history commands require the corresponding refs, not a checkout switch. To independently
audit the public registry, run `node scripts/release-census.mjs` with Node, Git, tar and
network access. It checks SHA-512 before reading archive contents, writes no packages, and
does not execute their code. It records SHA-256 for the distributed JavaScript and the main
declaration entry, **not every re-exported type**. Use `--details <file>` for release dates,
channels and archive SHA-256. Use `--organization` to cross-check the public npm organization
for candidates outside the tagged workspaces. For example, neither `@aurelia/router-lite` nor
`@aurelia/http-server` published one of these RCs. Investigate extra names before assigning
framework support; this is not a discovery mechanism for arbitrary third-party plugins.

The audit also looks for stable 2.x packages. Discovery alone doesn't add a target.
For another RC or the stable release:

1. Make its tag available locally. Review new public workspaces, redirects, missing versions,
   git heads and conditions. Generate a candidate with `--write` and review the diff. A missing
   tag, changed old digest or incomplete tuple needs investigation, not automatic promotion.
2. Compare the actual emitted signatures and native behavior to both the preceding RC and the
   oldest supported control. Check relevant build modes, the negative case and rollback.
3. Regenerate the [entry catalog](../../scripts/framework-build-catalog.mjs) with
   `node scripts/framework-build-catalog.mjs --write`, then repeat without `--write`.
4. Match the published profiles to the census, including exact revisions. Update the rule owners
   and the explicit [native expectations](../../scripts/release-versions-matrix.mjs). Run
   `node --test scripts/release-versions.test.mjs` and the [profile and entry checks](test/framework-build-identity.test.ts).
   The offline checks include packages outside the browser fixture. A package that appears or
   disappears, or an in-family dependency on another release, needs a reviewed exception.
5. [Run the browser matrix and compare the analyzer](../../fixtures/release-versions/README.md#compare-the-analyzer-to-a-completed-native-run).
   Include the new build tools, not just the app. Verify every new direction, self comparison and
   mixed installation in the editor and saved-file tools. Keep existing snapshot meanings.

The [installer regression](test/framework-versions-install.test.ts) uses packages that would throw
if executed. It checks warm and cold resolution, withdrawal and restoration. The
[multiple-root test](test/framework-versions-let-importers.test.ts) distinguishes five compiler
worlds reached through the same module. The [rollover check](test/framework-versions-rules.test.ts)
selects only native text in a synthetic release. Adding one behavior must not opt in the rest of a
development profile or silently advance an existing pin.
