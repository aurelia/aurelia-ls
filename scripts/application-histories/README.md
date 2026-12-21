# When do the editor and an agent agree?

Rename the assignment form's `title` field to `topic` in TypeScript. Fix
the binding in the open template, add a preview and leave the draft unsaved.
The editor sees a missing `previewMissing` value. The agent still sees a
missing `title` on disk. Counting errors would miss the distinction. Remove
the preview and save the repair: both should now see a clean form.

With repository dependencies and the framework checkout ready, run from
the repository root:

```sh
node node_modules/typescript/bin/tsc -b packages/language-server packages/mcp
node --test scripts/application-histories/editor-and-mcp.mjs
```

This opt-in check keeps both stdio servers on **one temporary copy** of
[Projects and Milestones](../../fixtures/projects-and-milestones) through
[nine checkpoints](assignments.mjs). It holds an MCP baseline and a rename
plan across the saves. The project-label method then changes in a closed
file; repairing the list alone must leave the broken detail in view. The
review form's own title must still point at its original declaration.

The script checks explicit LSP requests and MCP SDK calls, not VS Code
refresh timing or actual form submission. It verifies the proposed edits
without applying them; only the scripted saves change the fixture.

### What did the user save?

The [browser test](../../packages/aot-assurance/test/assignment-history.mjs)
uses the seven on-disk checkpoints. The two unsaved changes should never
reach a build. Run it from the repository root with the
[AOT assurance prerequisites](../../packages/aot-assurance/README.md):

```sh
node node_modules/typescript/bin/tsc -b packages/aot packages/aot-vite packages/aot-assurance
node --test packages/aot-assurance/test/assignment-history.mjs
```

Look past the submit message. With the class saved first, both builds
create a record with an empty title. Later, renaming a project-label
helper breaks two views without breaking the link. Fixing the list
leaves the detail page blank where the project name should be. The test
also rejects a malformed template and requires the same watcher to
recover without restarting.

## Which route, which record?

A developer swaps two layouts without changing any URLs. The address
`/north/reports` still opens, but now displays South's report. A check
that compares only paths or the set of components would miss that swap.

After building both hosts as above and the RC.2 framework checkout,
run the [routing histories](navigation-hosts.mjs) from the repository root:

```sh
node --test --test-concurrency=1 scripts/application-histories/navigation-hosts.mjs
```

Each case keeps one language server and one JSONL query process on a
temporary copy. An unsaved draft should change the editor's answer
without changing the CLI's. A save that changes the answer should
invalidate the CLI's earlier page, not silently continue with new rows.

- [Branch portal](navigation.mjs): follow both placements of a shared
  dispatch link and call through the swap, removal and restoration.
- [Account desk](parameters.mjs): change an incoming record ID, then
  the policy a reader uses when two routes supply the same key.
- [Review queue](lifecycle.mjs): exchange the path and query values in
  `items/42?itemId=99`, change the router setting, then hide the stored
  parameter field behind a template local with the same name.

These checks compare static answers and their source locations. They
don't establish that the router ran a hook or a button saved a record.

## Does a warning describe what happens in the app?

With the framework checkout built, repository dependencies and local
Playwright Chromium available, run the [browser controls](everyday-browser.mjs):

```sh
node --test scripts/application-histories/orders.test.mjs scripts/application-histories/lifecycle.test.mjs
node scripts/application-histories/everyday-browser.mjs
```

The second command bundles the staged sources with esbuild, runs Aurelia
in fresh, offline Chromium pages and prints the observations. It tests app
behavior, not compiler diagnostics, VS Code or the agent's advice.

- In [Orders](orders.mjs), choose 10, choose 5, then go to page two.
  With 13 rows, the text `"5"` makes `start + pageSize` concatenate, so
  rows 6–13 appear. The same bug hides in a ten-row list. With numeric
  options, changing the option to `model.bind` keeps the number and
  returns 6–10. Inspect the component field: the DOM select reports
  `"5"` either way. Compare the intentionally text-backed preference,
  explicit conversion, and one-way control before suggesting a change.
  A bare `<option model="5">Five</option>` is different: selecting it
  writes the label `"Five"`. It needs a property binding, not just
  a different attribute name, to carry the number `5`.
- Click **Review order**. An ordinary anchor and a router-controlled
  anchor reach the same address and heading. Only the former fetches a
  new document. Registering the router but disabling `useHref` also
  leaves the click to the browser.
- In the [review queue](lifecycle.mjs), `loaded: 'collision'` uses
  `loaded` as a data field on a routed class. Check the first click's
  navigation ID: an error can be followed by a successful navigation
  **back to the list**. With the field renamed or a callable `loaded`
  method instead, the delivery opens and the button saves record 42.

`ordersFixture({ options: 'literal', binding: 'model' })` and
`lifecycleFixture({ loaded: 'collision' })` return the same
`{ root, files, cases, dispose }` shape as the other routing histories.
Both accept `language: 'js'` or `'ts'`. They don't install dependencies.
Always call `dispose()` after the last consumer has finished.

## Did changing the selection call the setter?

With the same local build and Chromium as above:

```sh
node --test scripts/application-histories/alerts.test.mjs
node scripts/application-histories/alerts-browser.mjs
```

In [Delivery alerts](alerts.mjs), check South, uncheck North, then check
North again. The form still says **Up to date**, yet **Save** reads
**South, North**. The first North came from saved preferences. A matcher
finds it by ID, so unchecking removes that object. Checking again appends
the current North. The array keeps its identity. Its property setter,
which marks the form dirty, never runs. Compare **Email alerts**, whose
boolean setter does run.

`alertsFixture()` returns the same stage and source positions as above.
Try `{ matcher: false }` for reference equality, `{ control: 'multiple' }`
for a multi-select, or `{ copy: true }` to bind a converter that returns
a fresh array. The copies change but **Save** still reads **North**.

The [browser check](alerts-browser.mjs) records the actual setter and
converter calls, object identities, displayed controls and saved labels.
It also tests numeric conversion on a single select and a one-way checkbox.
As a negative control, `checked.from-view` never receives the initial
array. In this example the setter receives `undefined` during startup and
a boolean when the user checks a box. A declared array type alone isn't
evidence of membership edits.

## Why does the wrong shift still answer?

The dispatch app always imports `@dispatch/shift`. Its package link can
point to the regular crew or the night crew. One shows Alex and **North**;
the other shows Noah and **Coast**. The two forms use the same component
name, and a read of `trips[0]` starts at the same offset in both templates.

Try this in one retained MCP session:

1. Ask for the first page of migration findings for the active template.
2. Point the link at the night crew. Don't edit either source file.
3. Ask for the next page using the cursor from step 1.

A **new** request about the old template can legitimately say it is no
longer part of the app. A request to **continue** the old result must
say the page is no longer valid. Both responses might have zero rows.

### Run a history

Use the repository's built RC.2 framework control and build the local
tools. No published extension, LLM or network service is involved. Run
from the repository root:

~~~sh
node node_modules/typescript/bin/tsc -b packages/semantic-runtime packages/language-server packages/mcp
node scripts/application-histories/explore.mjs --profile migration --actions hold,night,page
node scripts/application-histories/explore.mjs --profile semantic --seed 94 --steps 8 --out dispatch.json
~~~

Each trial has its own temporary workspace. The runner changes real
directory links and files. A separate Node process matters: even a
new `createRequire` in a long-lived process can remember the old target.

| Profile | What an observation checks | Additional actions |
|---|---|---|
| `semantic` | Compare a retained session with a clean process that reaches the same files by a canonical route. Check the physical reader, missing input and selected project independently. | — |
| `migration` | Follow a real SDK cursor and compare with a fresh request. | `hold`, `page` |
| `editor` | Keep an editor open across a link change. Check the original document's identity, draft and recovery through LSP. | `open`, `draft`, `close` |
| `topology` | Retire obsolete dependencies when a project changes name and starts extending a different compiler configuration. | `extend`, `undoExtend` |
| `browser` | Bundle with Vite and submit the selected app in Chromium. Check the actual module, visible values and submitted route. Requires the [browser prerequisites](../../packages/aot-assurance/README.md). | — |

The [shared moves](dispatch.mjs) are `night`, `day`, `detach`, `rename` /
`undoRename` (night controller), `repair` / `undoRepair` (night template),
`rekey` / `undoRekey` (night package name), and `preserve` / `follow`
(Vite symlink policy). A change in the inactive package needn't invalidate
an active view. `inspect` asks the observer to read the current state.
`restart` drops session state, including issued pages or editor drafts;
it doesn't undo a save. The browser profile checks fresh builds, **not**
a long-lived Vite watch process.

### Find a smaller example

The generator takes a numeric seed. `--count 3` runs that seed and the
next two. For comparisons across revisions keep the JSON report: a seed
identifies choices in a particular generator, while the report stores
the exact actions. `--out` requires a new path; without it the report goes
to stdout. For example, replay the earlier report after rebuilding the
tools:

~~~sh
node scripts/application-histories/explore.mjs --replay dispatch.json --out after.json
~~~

On failure the runner tries deleting chunks and then individual steps.
It starts each attempt from scratch. Removing `hold` can't prove that an
expired `page` works: that sequence is invalid. A different failure doesn't
count either. Use `--replay failing.json --smallest` for verified reductions
only. A **minimal** result means no one remaining action could be removed
while preserving that exact failure. It needn't be the shortest possible
sequence.

The default reduction budget is 96 replays, with two confirmations. Use
`--max-trials` to bound expensive runs or `--no-reduce` for an initial
survey. A changing outcome, missing observation, unavailable runtime or
exhausted budget does not establish a minimal failure. Inspect the trial
ledger and the actual effects before turning a finding into a regression
test. A failing or unavailable run exits nonzero; that's also true when
the reduction succeeds.
