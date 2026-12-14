# Router migration qualification

The browser reference runs an authored test app, **not** an LS prediction. The
fixtures are independent of normal release and timing workloads. From the repo
root, with Node 24, npm, workspace test dependencies and Playwright Chromium:

```sh
node scripts/release-versions.mjs --master <master-stage.json> --redesign <first-stage.json> --corrected <updated-stage.json>
node scripts/release-migration.mjs <printed-path-to-installed.json> --browser
```

Supply trusted local [package manifests](../release-versions/README.md) for
`af62886741` (master), `1f1641b78b` (original #2595) and `a46dfd2565` (updated
#2595). All three still say RC.2. These flags are independent: omit them to
exercise only the published controls. Add `--offline` to both commands for a
primed npm cache. The second command reuses lockfiles, **not** node_modules,
keeps the original installs intact and prints its own temporary directory.
It disables lifecycle scripts and extra peer resolution and checks the
selected framework package integrity and production ESM hashes.

## What to inspect

- `migration.json` locates two npm workspace apps, `mixed/apps/alpha` (RC.1,
  alternate id `records`) and `mixed/apps/beta` (RC.2, id `reports`), and any
  preview installs. Alpha tests root ownership, **not** an isolated RC.1
  behavior difference. Use your own stage for edits.
- `src/main.ts` registers the application. `src/app.ts` and `src/app.html`
  include the id/path collision, repeated calls and links, a guard, alias,
  active and generation checks. `src/branches.ts` and `src/leaf.html` exercise
  the same leaf under two different parents, a local namesake and a fallback.
  `src/calls.js` includes actual JS aliases, a local cache, a caller-supplied
  receiver and shapes that fail before or during navigation.
- `browser.json` records input digests, actual module closures and observations.
  Check `verified` before using it. Chromium serves the esbuild bundle through
  intercepted requests; each trial starts in a fresh document. A thrown call
  differs from a rejected promise, a canceled guard or an unmatched path with
  recovery. Compare the rendered attribute with the clicked page, written URL,
  actual reload, copied address and cold entries at old RC.2 addresses.
- The separate [pressure app](pressure.ts) isolates startup failures, named
  viewports, duplicate ids, parameter selection, lazy factories, nested guard
  redirects and sibling instructions. Both proposal builds run with and without
  actual `LegacyUrlSyntax` registration. With `useHref: false`, check the literal
  and bound href attributes as well as document requests: the two proposal
  commits differ even when the browser opens the same page.

These are ordinary history-mode examples at a root base. An observed outcome
is conditional on this registration, placement, data and navigation. It is
not proof that an arbitrary guard will pass, that all bookmarks were tested,
or that the proposal is a release.

## Test one alternative at a time

With one or both proposal pins staged, use the directory containing the new
`migration.json` and verified `browser.json`:

```sh
node scripts/release-migration-examples.mjs <migration-directory>
```

The test bundles fixed, hand-authored variations **in memory**. It never
reads suggestions from an LS result, writes application files or evaluates
user source. `examples.json` records each variation, its source and bundle
digests and the actual click or call. It also checks changing only the
registration to `useHref: false`. In addition to testing the proposal, try
the replacement **before** upgrading (RC.2) and with the updated proposal's
`LegacyUrlSyntax` registration. Each variation reopens the original rendered
link and the address RC.2 wrote, independently of the new click and reload.

In the repeated leaf, compare `../reports` with `route: ../reports` or
`{ component: '../reports' }`. Both identity alternatives keep North on
`/north/archive` but send South to root `/archive` instead of
`/south/reports`. A working example in one placement is not a shared fix.

## Check the public inventory

After both native commands have passed and semantic-runtime is built:

```sh
node scripts/release-migration-compare.mjs <migration-directory>
```

The comparator does not run the app. It checks the source and package hashes
against the browser receipt, independently locates this fixture's template
attributes, method arguments and guard return, then reads `runtime.routerMigration`
from the shared workspace. The RC.2 app has 65 source sites and 81 placements.
Among them, two calls with the same spelling must remain two sites; each
contextual operation in the shared leaf must retain both placements.

`comparison.json` includes the collected pages, disagreements and registration
controls. Known effects are checked against the native observations, including
the previous rendered link (or written address for a call), and alternatives
against `examples.json`. A static plan to enter a guarded route is not proof
that the guard permits it. The guard return has its own check. An in-memory
registration edit also tests browser-owned href, stale selection refusal and
recovery. Re-run from fresh stages after changing the fixture or its packages.

The comparator also reconstructs every expected **site** from the checked
placement ledger. For each proposal pin, see `sites.checks` and `sites.rows`
in the receipt. The Changed filter matches 41 placements at 34 sites.
Together those sites have **46** placements; the other five are unchanged.
The same five sites appear under both statuses, so adding the per-status
site counts would overcount. In the imperative-only ledger, the two uses
of `Leaf.sibling` land on opposite sides of a 25-row page boundary. The
site index must preserve both, return that method once, and let the reader
retrieve both placements independently of the filter. Site and placement
cursors aren't interchangeable.

With the updated pin present, the same command requests a single-site
decision for **each** RC.2 site. In this fixture, 14 edits across 16
placements match independently authored controls. The test hashes the
entire file after the proposed splice and compares it to the browser
input, then checks the placements and outcomes before and after the edit
on RC.2 and on the updated proposal with and without `LegacyUrlSyntax`.
It also checks refusals (including both shared counterexamples), that
reviewing changes leaves the live inventory untouched, and that changing
only the registration makes an earlier proposal stale. See
`comparison.json` → `corrected.edits` for the decisions.
