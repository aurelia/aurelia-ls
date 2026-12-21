# Version review fixture

This is a separate, opt-in qualification input, not a change to the installed editor/MCP release workspace.
From the repository root with Node 24 and npm:

```sh
node scripts/release-versions.mjs
```

Add `--offline` to require a populated npm cache. The command keeps a new OS temporary directory
and prints its path. Run host tests on your own copy. See `installed.json` for the actual app roots,
workspace-relative package instances, dependency edges, npm origins and integrity values.
Staging alone is **not** a browser or migration pass.

## Compare the unreleased candidate

The [candidate ledger](../../scripts/framework-candidate.json) is tied to
`5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48`, not a moving branch or a
published release. Use the separately verified candidate packet with these commands:

```sh
node scripts/release-versions.mjs --offline --browser --candidate "$PACKET/preview.json"
node scripts/release-versions-compare.mjs "$RUN/browser.json" --require-candidate
node scripts/release-versions-vite.mjs --offline --candidate "$PACKET/preview.json"
node scripts/release-versions-webpack.mjs --offline --candidate "$PACKET/preview.json"
```

Set `RUN` to the new directory printed by the first command. Check
`installed.json` for the candidate revision, full manifest hash and distinct
`apps.candidate` and `apps.candidateTools`. Only the former is a comparison
endpoint. The matrix compares all three RCs and `candidate-5e3888dfe6`
in both directions, including each self-comparison. It tests the selected
fixture behaviors, not every change in the framework or every application.

Run the older `--freeze` option **separately**. The two local inputs
advertise RC.2 and share the compiler and parser. Their runtime, runtime-html,
fetch-client and router archives differ. Neither an RC.2 label nor a shared
compiler file is evidence of which runtime was installed. An assessment of a
candidate over existing RC artifacts is not an install or a rollback.

## Include the frozen preview

The published run remains RC.0, RC.1 and RC.2 only. To add the full
**unreleased** `freeze-5ca34bb1f0` endpoint use a trusted local copy of the
verified preview index and its archives:

```sh
node scripts/release-versions.mjs --offline --browser --freeze "/absolute/path/to/preview.json"
```

Use the frozen input format, not a checkout. `preview.json` must give the
identity fields from [the frozen reference](../../scripts/framework-freeze.json)
(schema 1, label, rev, tree, lockBlob), kind `local-unreleased-framework-preview`
and `notPublishedRc2: true`. For each of its 31 package names use the verified
version, integrity, SHA-256, ESM, CJS and types hashes and an absolute `file`
pointing to the matching `.tgz`. Locations can change, bytes cannot. The
runner validates the archives against the reference before installing any
of them. It does not build the framework.

- `apps.freeze` uses the same 14-package fixture set, all from local archives.
  `apps.freezeTools` uses only the frozen Vite plugin and conventions with a
  registry RC.2 runtime. Both still advertise RC.2. The latter is a deliberate
  mixed control, **not** a supported installation or a comparison target.
  The two local installs resolve the lock twice before `npm ci` to accommodate
  npm's optional Rollup peer placement. No legacy-peer override is used.
- `browser.json` adds seven directed pairs: three upgrades, three reversals
  and the frozen self-comparison. `from` and `to` use the distinct profile
  key, never the RC.2 label. The historical options below remain separate.
  The active Node plugin must load the expected `@aurelia/plugin-conventions`
  **and** `@aurelia/plugin-conventions/node` bytes on both frozen tool paths.
- The frozen and mixed builds leave the review title unstamped. But only
  the coherent frozen install fixes the stale count after the last pop and
  sends the bare Reports link to Report rather than Archive. To keep Archive,
  the test changes both links to the path `archive` and exports the private
  attribute. The identical repaired source must stamp the title and land at
  Archive via click **and** cold address on all three installs, including the
  separate published RC.2 fallback. A previously copied `/reports` bookmark
  still opens **Report** on the freeze but **Archive** on RC.2. Check existing
  addresses separately. Undo must restore the original build.

The [first-stop control](itinerary/shift.html) reverses two stops without
changing the count. Hide the summary, reverse the array, show the summary,
and reverse again. On the last reversal all three RCs can display South
while submitting North. The freeze displays North; the ticket on a separate
array stays correct on every build. The `continuous` control changes only
`if.bind` to `show.bind` so the binding stays subscribed. It keeps DOM alive
and isn't a general replacement for conditional rendering. The harness
undoes that change and repeats the interaction. Stage this input with
`start('linked')` and `save('itinerary')` on the dispatch helper below.

## Published controls and historical snapshots

The denominator comes from the independently collected [release census](../../scripts/release-census.json),
not from analyzer profiles, the nearest checkout, successful builds or the number of lockfile rows.
For each published fixture package the runner verifies the lock against the recorded archive URL
and SHA-512, checks entry conditions and dependency edges, and compares the installed distribution
JS (including development and CommonJS) and top-level declaration entry to the census SHA-256s.
This checks the controlled test inputs, not every file of an arbitrary install. A hash shared by
several releases does not identify a version.

- `mixed/apps/alpha` (RC.1) and `mixed/apps/beta` (RC.2) share an npm workspace and exactly the same sources.
  Hoisted and nested packages must not be interchanged. Pinning the entire framework closure avoids
  splitting the kernel within either app. The conventional companion has a private in-file attribute.
- `rc0` is a separate published control. `skew` requests RC.2 with an RC.1 router and its own nested
  runtime. The unrelated `missing` root has RC.2 requests but no installation.
- In `shadow`, direct resolution from the app finds the RC.2 compiler and conventions packages.
  The RC.1 runtime and Vite plugin load their nested RC.1 copies instead. This mixed installation
  should still render like RC.1, unlike the split runtime in `skew`.
- The bare `reports` link collides with an id on path `archive`. Change only that id to `records` in
  one app, then restore it. Check the same template location, its sibling app, and the unrelated root.
  For a same-file typo, change only `review_name.bind="message"` to `review_name.bind="messgae"`.

Optional `--master <stage.json>`, `--redesign <stage.json>` and `--corrected <stage.json>` take **trusted, locally built** npm
tarballs, not checkouts. Each input is `{rev, packages: { [name]: {file, version, sha256, esmSha256} }}`:
the full git revision, absolute tarball paths and SHA-256 of each tarball and its production
`dist/esm/index.mjs`. Build and pack all 14 entries in `versionPackages` in a disposable archive of
the selected framework tree, including router and route-recognizer. Use the framework lockfile and
rollup builds, not the distribution of a different working tree. Master is pinned at `af62886741`;
the router redesign proposal is pinned separately at `1f1641b78b` (redesign) and
`a46dfd2565` (corrected). All three still declare RC.2.
Hashes are fixture checks, **not** release detection or a reason to activate an editing profile.

## Independent browser checks

Add `--browser` with a Playwright Chromium installation available. This runs the published apps'
local TypeScript `--noEmit` checks, observes the Node-side Vite plugin → conventions import and
loaded bytes, and checks compiler and runtime owners in the browser module graph separately.
It builds only the fixture sources
in the new temporary installations with the official Vite plugin. No LS build, alias, test renderer or
AOT compilation supplies the expected result. The driver serves the actual output in memory to fresh
Chromium pages with all network requests intercepted. `browser.json` records the source and JS entry
digests, module paths, observations and a final `verified` flag. Keep it with `installed.json`.
Its `matrix` lists each selected full endpoint once and compares every ordered pair, including
self and reverse. Read `changed` as paths into the two `runs` entries. A direct comparison
uses the original endpoint observations, not the union of adjacent steps. These are native
observations on the same sources, **not** analyzer predictions, coverage of every census package,
or a promise that an upgrade or downgrade is safe. Mixed and historical controls do not
count as published endpoints. A failed or partial run cannot certify a matrix.

| Input | What the check distinguishes |
|---|---|
| Routed pair | Let target names, projected object locals vs outer scope, real two-way input and later mutation, private attribute attachment, generated link vs clicked destination and written address. |
| Edit and revert | RC.2 typo while the RC.1 sibling stays intact, route id change with unchanged HTML, export repair on master. Restored source, bundle and behavior must match the initial capture. |
| [Dispatch counter](dispatch/) | JavaScript app importing a local package on demand. Check the change badge, visible fields **and** submitted data, discard and reopen, fix each issue separately, restore and repeat. |
| Convention controls | Plain, static, instance and incidental `$au` text. The explicit peer host stays rendered when its transform is excluded or conventions are disabled. |
| Direct templates | RC.0 compose capture vs consumption, reserved repeat locals, adjacent `of`, bare constructors, linked branches, optional ancestor guard depth, native text instructions **and** visible content, same-array refresh. |
| Collection counts | Hide an `if.bind` view, grow the array, Map and Set, then reopen. Removing the new entry returns all three counts to **2**; only RC.2 still shows **3**. The separate `show.bind` count stays current. A further removal brings both views to **1**. |
| Router controls | Derived id and factory call counts before/after navigation; #2595 collision behavior is **not** master behavior. The full #2595 archive also contains master compiler changes; the editor's router-only comparison does not imply them. |
| Disabled href | In hash mode, compare the two #2595 pins with `useHref: false`. Check the literal attribute, an object binding, the unaffected `load` control and the browser's document requests, not just the page finally shown. |

These are specific input/output checks, not support promises. A mismatched router/runtime installation
is a negative startup control, not a way to exercise a coherent older release. For profile selection
and comparisons see [framework versions](../../docs/framework-versions.md).

## Dispatch counter: when the edited field looks right

The [linked editor](dispatch/vendor/shift/) uses explicit component metadata and no
declaration files. In a temporary child of each published fixture, the [staging helper](../../scripts/release-versions-dispatch.mjs)
links `@dispatch/shift` to `vendor/shift`. Its Aurelia imports resolve through that
fixture's installation. The harness requires an actual split entry from the linked
source, absent on page load and requested when the editor opens.

Change the driver from Alex to Jordan and the **second** stop to West. Review the
manifest. The driver changes on all three releases. These independent outcomes
come from `runs.<label>.dispatch.original` in `browser.json`:

| Published release | Driver badge | Visible stops after typing | Fallback in payload | Second trip in payload |
|---|---|---|---|---|
| RC.0 | Driver saved | West, West | West | South |
| RC.1 | Driver changed | West, West | West | South |
| RC.2 | Driver changed | North, West | Central | South |

1. `tracking` changes only the [watch](dispatch/vendor/shift/index.js) to
   `immediate: true`. The guard ignores the initial notification. Now all three
   flag the edit. The trip is **still** wrong.
2. `explicit` also changes the [template](dispatch/vendor/shift/shift.html) to
   `repeat.for="trip of trips"` with `value.two-way="trip.destination"`.
   The manifest must have North, West and preserve Central. On RC.2 the
   displayed value alone would have passed **before** the repair.
3. Each discard and reopen restores a new shift. `restored` undoes both source
   edits; source, built assets and observed behavior must match the original.

### Separate package recognition from activation

The same browser run also exercises two **top-level** startups (`dispatch.linked`
and `dispatch.relative`). Only the import changes: `@dispatch/shift` versus
`../vendor/shift/index.js`. Require resolution to the same physical module, its
presence in the entry chunk, identical emitted assets and the same edits and
payload. Do not compare the two source hashes for equality; if those match,
the test did not switch inputs. Neither startup depends on the click listener.

The service is resolved once and never replaced. Its JS field declares that
contract with `@readonly`; the annotation does not freeze a value at runtime.
`save('mutable')` removes just that declaration on the linked startup. The
browser must still get the same code and writes, but the analyzer must mark
both readings of the watch **unknown**: a writable field could hold a different
service by the time the editor starts. `save('original')` restores the contract.
Do not treat an omitted watch as evidence of that uncertainty.

To replay the inputs with an editor or MCP, import `stageDispatch` from the
[helper](../../scripts/release-versions-dispatch.mjs) and call it in a fresh,
disposable published app root containing the pinned packages. Use its `root`
as the workspace. `start('linked')`, `start('relative')` and `start('linked')`
switch and reverse startup on disk. `save('tracking')`, `save('explicit')` and
`save('original')` change and restore the editor sources separately. Follow
`start('lazy')` to test late registration independently. Call `dispose()` after
closing clients; it removes only the generated child app.

For RC.0 → RC.2 or the reverse, select `dispatch-counter` and compare the
original repeat at `vendor/shift/shift.html` across **both** static imports.
If the site disappears with only that import change, record a recognition gap,
not two behaviorally different apps. Check the watch on the owning
`@dispatch/shift` project too; it need not be reported under the consumer.
An observed site in a review is not blanket permission to edit another project.

The payload is the app's actual JSON preview, not a server acknowledgement.
When using a host to review this case, inspect both the app and linked package
and check which templates were analyzed. An empty report is not evidence that
the dynamic component was recognized.

## Can I trust the second save?

These two opt-in checks use new npm installs, published framework packages, Node 24 and the repository's
Playwright Chromium. They run code from the installed build tools and exercise the browser. The Vite
probe starts a loopback server. Use `--offline` with a populated npm cache. Each prints a new temporary
directory; keep its `result.json` to compare the actual tools, inputs and outcomes.

```sh
node scripts/release-versions-vite.mjs
node scripts/release-versions-webpack.mjs
```

Pass `--freeze "/absolute/path/to/preview.json"` to either command to add
the verified preview to that tool's published controls. This pins the build
and runtime packages, not just `aurelia`. In the Vite cases the app runs the
TypeScript 7 checker while frozen conventions use the TypeScript 6 API. The
webpack check records the loaded CommonJS loader and both the default and
`/node` conventions modules. The new rows use a separate `freeze` label even
though their packages advertise RC.2.

Type a draft, change a visible heading in the component class, then repeat with different text and
a second heading. Check **both** the new heading and the latest draft. In these development fixtures:

| Matching runtime and build integration | Second Vite 7.3.8 save | Second webpack 5.109.2 update |
| --- | --- | --- |
| RC.0 | Reloads the page. New heading, empty draft. | Aborts the update. Old heading, latest draft. |
| RC.1 / RC.2 | New heading and latest draft. | New heading and latest draft. |
| Frozen 5ca34bb1f0 | New heading and latest draft. | New heading and latest draft. |

The webpack control applies hot updates directly, without a dev server's fallback reload. RC.2
runtime with the RC.0 loader still aborts. The Vite 7 control uses `esbuild.target: 'es2022'`.
A `tsconfig` target alone leaves a raw decorator in this setup. Inspect the served module:
conventions can add `@customElement` to a plain class that has a companion template.

The Vite probe checks the first render separately on Vite 7 and 8. With Vite 8.2.2, npm accepts all
three published installs. RC.0 and RC.1 pull in a nested Vite 7 and fail to render this screen. RC.2 and the freeze render
by default, but not with `transformStandardDecorators: false` and no replacement transform. The
probe records which TypeScript API conventions used separately from the application's `tsc`.
It also checks include **and** exclude filters under changed drive-letter case on Windows. The
fix is in RC.2. None of these probes qualifies a different bundler, optimizer or production build.

## Compare the analyzer to a completed native run

Keep the two original receipts and the temporary installations. After building
the current semantic runtime, run the opt-in [comparison](../../scripts/release-versions-compare.mjs)
with `browser.json` beside the `installed.json` printed by `release-versions.mjs --browser`:

```sh
node node_modules/typescript/bin/tsc -b packages/semantic-runtime/tsconfig.json --force
node scripts/release-versions-compare.mjs "/path/to/your/run/browser.json"
```

This reads the native receipts and pinned packages without editing them, stages
private copies of the dispatch project and checks its sources against the
browser hashes. If only analyzer code changed, rebuild it and reuse the run.
Regenerate the native evidence after changing the inputs, controls or census.
Do not pass receipts or package trees from an untrusted source.

Add `--require-freeze` when qualifying all 16 cells so accidentally supplying
an older nine-cell run fails. On a `--freeze` receipt the comparison first checks that the actual preview
does **not** activate automatically. It then writes the version-2
`frameworkProfile: "freeze-5ca34bb1f0"` setting in its private copies of
both projects. The published apps stay on `installed`. The review must still
report the RC.2 manifest and the conflict with published RC.2 on the selected
entries. That checks a deliberate interpretation, not a new way to infer one.
The installed fixture trees themselves do not receive this setting.

The printed `comparison.json` checks two sites on every ordered pair and
a third when the freeze is included. For static startup, the watch
under `@dispatch/shift` must explain the driver badge; the repeat under
`dispatch-counter` must explain which scope receives the typed stop. Each
prediction must agree with the installed target's own reading and the
independently observed outcome. Self and unchanged comparisons require
positive evidence at the same locations. A changed count alone cannot pass.

On a freeze run, `firstStop` checks the conditional `trips[0]` read, not
the entire destination expression. The first reversal after reopening
distinguishes all three RCs from the freeze. Keeping the reader mounted
must remove the conditional-site finding; restoring `if.bind` must bring it
back. This is a last-subscriber case, not a claim about a second subscriber
joining during a batch.

The published `entryChanges` controls replace one byte at a time in the disposable
package copies. Neither edit changes the version or size. A change to the
compiler's development export must withdraw confidence in the binding name
for edits, even when the selected production file still matches. A change
to the selected runtime must reopen the repeat finding. Restoring the files
must restore the original evidence without a restart.

The late startup is separate. If the editor is not statically observed, the
result must remain open and is recorded as **manual**, not as a match. Compare
the submitted second trip before and after the explicit edit: a pair of empty
reviews could hide South → West. These checks use the semantic API, not an
installed extension, MCP server or build compatibility guarantee.

## Checking the checks and adding a release

Run `node --test scripts/release-versions.test.mjs` without npm installs, browser or analyzer
builds. It checks the current ledger against the fixture set, missing cells, a reverting change
and replacements that keep the same manifest and lock. It does not run the applications.

1. Audit the published artifacts with [release-census.mjs](../../scripts/release-census.mjs)
   before updating the ledger. An offline run uses that frozen ledger, not the live registry.
   To try a separately reviewed candidate, pass `--census path/to/release-census.json`.
2. Verify that a new endpoint initially fails the denominator check. Inspect that release's package
   graph, exports, build inputs and behavior. Add its label in [the native matrix](../../scripts/release-versions-matrix.mjs),
   stage the exact release, and add explicit control expectations and checks. Do not assign new
   releases the last release's behavior by default. Keep old previews pinned.
3. Rerun the cheap checks, then `node scripts/release-versions.mjs --browser` on clean inputs.
   Confirm every new incoming/outgoing pair and its self check. Check the same sources through
   the intended hosts before claiming analyzer or migration coverage.
