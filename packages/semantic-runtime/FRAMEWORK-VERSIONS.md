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
   not a revision detector: undeclared replacements and lockfile-only overrides can be invisible.
2. **Select the owner.** [Installed packages](src/framework/installed-packages.ts) reads ordinary imports
   and re-exports from the captured app and tooling graphs. The registrar can live in another package.
   [StandardConfiguration provenance](src/framework/standard-configuration.ts) follows admitted values,
   including customized registries and browser defaults. For example, when a facade re-exports a nested
   runtime, an unrelated decorator in the entry module must not select the compiler. Follow
   `aurelia → runtime-html → template-compiler`, including the runtime's own parser and evaluator dependencies;
   don't probe all three from the entry module. A shipped JS importer does not inherit TypeScript
   `paths` from its consumer. The application checker still uses its own paths. These are static
   resolutions under captured conditions, not simulations of arbitrary bundler plugins.
3. **Choose rules, not a global era.** [Release cells](src/framework/release-rules.ts) require evidence for
   each operation's owners. An exact compiler can establish let spellings even if a compiler/runtime pair
   is unverified. A root gets its own [compiler context](src/framework/app-framework.ts); the project
   summary can be mixed when two roots have individually known answers. Router selection additionally
   checks the registered router's recognizer and shared runtime instance. No installed profile is
   selected by scanning JS for fixes. A development override records a pinned interpretation, not a
   second installation. The router proposal overlays the active non-router interpretation.
4. **Use and revalidate.** The app's pre-template computation observes resolution reads. The compiler
   family checks the context before carrying instructions forward. Parser equality, scope analysis and
   cursor reparsing use the selected service. A changed package, lost file or retargeted link may matter
   even when no template or project file changed. [Framework reports](src/api/framework-report.ts)
   compare site values on one captured source world, not instruction handles, English text or a new disk
   snapshot. A proposal alone cannot replace live diagnostics. Keep unknown sites distinct from changes;
   an absent site is not a universal proof that an app is unaffected.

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

| Boundary | Author-visible behavior and proof |
| --- | --- |
| RC.0/.1 → RC.2 | [Let names](test/framework-versions-let.test.ts) (#2446): `order_id` writes `orderId` before the fix and `order_id` afterward. The effect, visible local, diagnostics and detached RC.2 target agree. Dashes still camelize. |
| RC.0/.1 → RC.2 | [Repeat object patterns](test/framework-versions-reactivity.test.ts) (#2448): parsing, reserved-name validation and creation of reactive row locals are separate. A name can resolve to the outer scope on older releases. Assigning a newer row local does not write back through to the item. |
| RC.0/.1 → RC.2 | [Keyboard maps](test/framework-versions-keys.test.ts) (#2445): `z`, `90` and `122` enter the default key map before application customization. This changes modifier candidates, not a promise of event dispatch. |
| RC.0/.1 → RC.2 → development | [Official Vite conventions](src/resources/README.md) (#2450, #2455): distinguish incidental `$au` text from a static definition, then require export for convention discovery. Skipping a private peer is different from rejecting a private paired component. Exports, disabled/excluded transforms and command reach have [controls](test/framework-versions-conventions.test.ts). |
| RC.2 → development | [Linked branches](test/framework-versions-linked.test.ts) (#2453): the selected adjacent controllers, not a textual search for `else`, fund the chain. Retain the remaining type after each false branch. A controller-free sibling does not necessarily break runtime adjacency. |
| RC.2 → development | [Native text](test/framework-versions-native.test.ts) (#2563): element content replaces per-hole text targets for native HTML textarea/title, preserving each expression and its [scope](test/framework-versions-native-scope.test.ts). SVG title, ordinary content, properties and a resolved custom element are controls. This does not certify SSR or hydration. |
| RC.2 → development | [Named ancestors](test/framework-versions-optional.test.ts) (#2471): a guard on the ancestor is not a guard on the call. The parser also changes [nested bare constructors](test/framework-versions-optional-constructor.test.ts) and compact array repeat declarations. Use explicit constructor parentheses or spaces around `of` for the older controls; not a bulk rewrite rule. |
| RC.2 → development | [Content refresh](test/framework-versions-reactivity.test.ts) (#2469): array results reconnect even when unchanged. Don't remove the array guard or generalize this change to every interpolation. |
| RC.2 → development | [Translation text](src/i18n/README.md) (#2424, #2562): static tag-like catalog values can appear literally. Only admitted text targets with tag-like content are checked. Entity-only strings can also differ but are not detected. Neither locale selection nor a switch to an HTML target is inferred. |

## Other changes checked for scope

The following are **not** versioned behavior claims. The upstream references are locators in the
Aurelia history, not dependencies on the user's git checkout. Before adding an author-facing rule,
pair a changed upstream test with a concrete producer and an unchanged control.

| Area | Disposition |
| --- | --- |
| RC.0 → .1 | Treat RC.0 as a limited control. `au-compose` flush (#2376), method tracking (#2382), computed/watch delivery (#2374, #2377), self-reference development warnings (#2361), HMR and Vite bundling (#2378, #2386) are not inferred from template reachability. Existing service catalogs are not a complete RC.0 API inventory. |
| RC.1 → .2 | Check declaration compatibility using the actual TypeScript environment (#2447, #2412). Do not remove deprecated `.email()` (#2387). Decorator transforms in Vite 8 (#2449), drive handling, development conditions and mode (#2420, #2419, #2417) require a build-host witness. DI metadata ownership and errors (#2440, #2438), task deadlock detection (#2421), computed / collection subscriptions (#2442, #2439), virtual-repeat collection and gap handling (#2410, #2409) are not certified by an editing profile. |
| Keyed calls (#2472) | `packages/runtime/src/ast.eval.ts` at `ae44897b38` changes the keyed receiver, tracked calls and bound callbacks without introducing a different parsed call kind. Check `object[key]()` and references passed to listeners separately from free functions. A property-read or parser match alone cannot certify receiver preservation or collection observation. |
| Decorators and resources | A declaration of a watch does not prove which instance initializes it. Check inherited watches and subclass isolation (#2577, `decorator-watch.inheritance.spec.ts`), instance fields and decorator typing (#2548, #2457), nullable computed paths and getter normalization (#2476, #2456), null-prototype records (#2470) and owner-scoped resolver disposal (#2557) with actual construction, teardown or type checks. No registration or rename advice from these deltas. |
| Observation and lifecycle | Batching, sparse writes and resubscription (#2541, #2558, #2584) require update sequences. Start/stop, view reuse, detach, hydration, portal movement and pending settlements (#2461, #2464, #2561, #2569, #2570, #2572, #2573) require lifecycle traces. Class/style removal (#2564), dialog cancellation (#2579) and aborted retries (#2554) need host effects. Static coverage cannot establish them. |
| Build, performance and documentation | File-host APIs, Vite modes and relative assets (#2452, #2466, #2468, #2473) need the actual build pipeline. Static interpolation fast paths and optimizations (#2539, #2475), benchmark, CI and documentation changes are not new author syntax. In particular shorthand registration guidance (#2582) does not imply a new minimum version. |

## Reproduce

From the repository root after installing the workspace dependencies:

```powershell
pnpm --filter @aurelia-ls/semantic-runtime build
node scripts/run-vitest.mjs packages/semantic-runtime/test/framework-versions- packages/semantic-runtime/test/framework-report
git -C aurelia diff v2.0.0-rc.1..v2.0.0-rc.2 -- packages/template-compiler/src packages/runtime-html/src
git -C aurelia log --oneline v2.0.0-rc.2..af62886741 -- packages packages-tooling
```

The two history commands require the corresponding refs, not a checkout switch. The
[installer regression](test/framework-versions-install.test.ts) uses packages that would throw
if executed. It checks warm and cold resolution, withdrawal and restoration. The
[multiple-root test](test/framework-versions-let-importers.test.ts) distinguishes five compiler
worlds reached through the same module. The [rollover check](test/framework-versions-rules.test.ts)
selects only native text in a synthetic release. Adding one behavior must not opt in the rest of a
development profile or silently advance an existing pin.
