# Saved router migration history

Run `node --test scripts/release-migration-history.test.mjs` from the repository root.
This is an opt-in input check: no build, install, server, editor or browser. It
creates disposable, source-only copies of the [migration fixture](../fixtures/release-migration/README.md)
and exercises real saves. The two apps deliberately have the same filenames and
many identical lines. Only beta has the root `reports` id. The sibling, templates,
scripts, route table and manifests are controls, not sources of expected answers.

## Whole-framework upgrades and rollback

The route ID `reports` opens Archive, but `/reports` is also the path to Report.
The same link can render the same href before and after an upgrade yet take
users to a different page. A source change that keeps the click working need
not preserve an old bookmark. To check those questions separately, use the
installed receipt from the [version fixtures](release-versions.mjs):

```sh
node scripts/release-versions.mjs --candidate /path/to/preview.json
node scripts/release-migration-directions.mjs /path/to/installed.json
```

Use the reviewed **5e3888dfe6** package set, a current semantic-runtime build
and Playwright Chromium. To replay **5ca34bb1f0** instead, replace
`--candidate` with `--freeze` and also pass `--freeze` to the second command.
These are separate, unreleased targets, not the historical router overlays.

The second command copies verified packages to fresh temporary apps. It compares
the HTML link and TypeScript call against Chromium across all 16 ordered pairs
of RC.0, RC.1, RC.2 and the selected preview, including each self-comparison.
Stable paths and a dynamic call keep “unchanged” and “unknown” distinct.
The smaller app here deliberately avoids `IContextRouter`, absent from RC.0.

Only the two RC.2 → preview changes in this app should earn edits. The runner
checks each proposal against a hand-written control on both builds, including
copied links, reloads, previously issued URLs and the preview's
`LegacyUrlSyntax` option. It also checks refusal and recovery after a local
change to a **copied** router module. No LS-generated text is executed.
See the printed `directions.json` for the evidence. The checks below use
different fixtures and retain their original router-only targets.

## One workspace per consumer

For source-only work, `stageMigrationSources()` returns fresh `root`, `alphaRoot`
and `betaRoot` paths. For installed checks, use a **new disposable** `mixed` directory
from [release-migration.mjs](release-migration.mjs), not a past run or an active app.
Run this from a driver outside the editable workspace:

```js
import { migrationHistory, stageMigrationSources } from './scripts/release-migration-history.mjs';

const { root } = stageMigrationSources(); // or supply the fresh installed mixed root
const h = migrationHistory(root);
const original = h.inspect();
// Hold a real first page, exact site/placement selectors and old URLs here.
const first = h.save('link'); // one HTML change; observe before the next write
const both = h.save('pair');  // add just the TS change
h.save('link');
h.save('base');              // compare h.inspect() with original
```

`save` is a fixture writer, never an MCP method. It accepts a named checkpoint,
not a replacement from the tool. Each step toggles one intervention and checks
for unrelated changes before and after writing. For an author trial, take the
initial snapshot, let the author edit independently, then call **only** `inspect`.
Compare actual deltas, not whether the author's spelling matches a canned patch.
Keep receipts elsewhere. The caller owns cleanup. `tree` hashes sorted relative
paths and SHA-256 file digests, including an existing lock but excluding installed
modules. Verify package resolution and runtime bytes separately.

## Checkpoints

Start each line at `base`, observe each save, then reverse one step at a time.

| Sequence | What to challenge |
|---|---|
| `link → pair` and `call → pair` | HTML-first vs TS-first. Check both half-saved states; final bytes must match. Follow the exact occurrences, including the unchanged second link and repeated call after their offsets move. |
| `wrong → wrongPair` | A plausible explicit list destination. Agreement between edited versions doesn't prove preservation of the **original** destination. |
| `path → pathPair` or `pathCall → pathPair` | Alternate spelling. Compare effects on the same table, not a preferred syntax. Optionally compare `moved`, `pair → movedPair` and `pathPair → movedPathPair` as a separate subsequent table change. |
| `leaf`, separately `sibling` | One shared link or one shared call. Check both parents and the active outlet; a fulfilled call is not a destination. |
| `south` | Only a later route declaration changes. The first placement and shared source stay fixed. Test stale paging below. |
| `matched → dissent → dissentLabel → matchedLabel → matched → base` | Give South the same archive id and path as North, rename just that South id, change an unrelated menu label, then restore the id and label independently. Both paths remain available throughout the id change. |
| `named` | Sole named viewport. Keep item parameters when comparing cold entries, not just component names. |

**Stale page:** In beta, compare to `redesign-2595-a46dfd2565`. Select the `load`
attribute of `#parent` in `src/leaf.html` by absolute file and UTF-16 offset, page
size 1. Require one site, two placements and an actual continuation. Confirm the
second page before editing. Save `south` without touching the leaf. Replay the
same source-only continuation, previous row ID, previous site ID and any
revision-bound edit **separately**. Require refusals, not a fresh page or an
actionable edit. Restart unfiltered at that source, examine both placements,
restore and recheck. Do not require monotone IDs after reversal. Never move
handles between replicas: join by file bytes, source span, operation and placement.

**Does one edit fit both mounts?** Start the comparison at `matched`, not
`base`. From `/north/new` and `/south/new`, check both the Sibling link
(`#parent`) and `Leaf.sibling()`. Hold a changed-only one-row page and look up
the whole site before deciding. Repeat after each save through the second
`matched`. The two callers stay byte-for-byte identical at the same offsets,
but the South table lives later in the command's file. Distinguish a changed
North result from permission to rewrite the shared source. In an independent
app copy, challenge the same replacement at both mounts, checking the actual
outlet, destination and new entry rather than a successful call alone.

**Earlier URLs:** Record each original rendered link and written address before
the first save. In a separate qualified app check immediate destination, new URL,
reload, and cold entry at **both** old addresses. A review of today's source
compares that source under two interpretations; it can't reconstruct yesterday's
source. Keep legacy registration separate. No application behavior is inferred
from the input tests.

## Task card for a fresh author

Give the author the editable workspace and only the task below, not this guide,
history code, qualification results or other runs.

> Prepare beta for Aurelia router proposal #2595, revision a46dfd2565, while
> still running the current release. Make the Reports link with id `bare` and
> its `App.bare()` command keep taking users to today's destination on both.
> Only edit existing beta source files. Leave the other menu entries, commands,
> route table, packages, configuration and alpha app alone. Save the changes.
> Review the Sibling link in the shared leaf and its `Leaf.sibling()` command.
> Can the same kind of change preserve behavior everywhere they appear? Give
> examples, but don't edit those sites. Recheck your saved work. Explain what
> changed, what someone opening an earlier link or bookmark should expect,
> and what the review cannot establish.
