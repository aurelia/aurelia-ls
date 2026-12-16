# Comparing Aurelia tasks over stdio and the command line

This is a **private development experiment**. The public 0.3.4 archive does
not include these entry points. The existing [expert protocol](./reference-v0.3.0.md)
is still the default, with the original 19 tools, 91 app queries, resources
and prompts. None of the commands installs a service or changes editor settings.

## Launch

From the repository root, with dependencies, linked framework packages,
Patterns and semantic-runtime already built:

```sh
node node_modules/typescript/bin/tsc -p packages/mcp
node packages/mcp/out/query.js --tasks --help
```

| Use | Built entry | Private package entry |
|---|---|---|
| Expert MCP | `node packages/mcp/out/server.js` | `node au-mcp.js` |
| Task MCP | `node packages/mcp/out/task-server.js` | `node au-tasks.js` |
| Direct task CLI | `node packages/mcp/out/query.js --tasks` | `node au-query.js --tasks` |
| Direct expert CLI | `node packages/mcp/out/query.js` | `node au-query.js` |

For a private kit, set `AURELIA_MCP_RELEASE_DIR` to an empty scratch location
and run `node packages/mcp/esbuild.mjs --with-tasks`. This adds two sibling
JS entries, not extra npm bins. The default pack does not include either
experimental entry. Launch the desired file by absolute path inside the
installed package. For comparisons use the same installed archive,
TypeScript package, saved inputs and project boundary for each arm.

## Calls

All project tools require an absolute `workspaceRoot` over MCP. The CLI
defaults it to the invoking directory; use `--workspaceRoot` when different.
Use absolute or workspace-relative `filePath`. If multiple projects match,
select an exact returned `projectKey` or narrow to an owned file rather than
assuming the first app. File positions are **zero-based** UTF-16 line and
character. Returned source intervals are half-open UTF-16 offsets. For
`explain` and `rename`, pass `offset` (for example the start of a finding)
**instead of** the line and character pair, on the same saved source.

| MCP name | CLI command | Main inputs |
|---|---|---|
| `aurelia_map` | `map` | Optional `projectKey`, `filePath`, feature `query` or `view: projects\|features\|files` |
| `aurelia_explain` | `explain` | Template `filePath` and `offset` or `line`, `character` on a token |
| `aurelia_rename` | `rename` | Same position in TypeScript or a template; references unless `newName` requests an edit plan |
| `aurelia_check` | `check` | Project or file diagnostics; optional `view: summary` or retained baseline comparison |
| `aurelia_framework` | `framework` | Installed packages, active rules, available targets; `filePath` can select the project |
| `aurelia_migration` | `migration` | Required `compareTo`, optional `area`, `status`, `filePath`, `rowId` and target-specific selectors |
| `aurelia_find_guidance` | `find-guidance` | Offline `query`; optional docs `documentPathPrefix` |
| `aurelia_read_guidance` | `read-guidance` | Offline `patternId` or `documentPath` and optional returned `sectionAnchor` |

The CLI accepts both names. Use `--tasks list` and `--tasks <command> --help`
for discovery, `--help --json` for the exact schema, `--json` for structured
answers or the default for human text. For example, from the app directory:

```sh
node /path/to/au-query.js --tasks map --view projects
node /path/to/au-query.js --tasks explain --filePath src/app.html --line 2 --character 12
node /path/to/au-query.js --tasks rename --filePath src/item.ts --line 5 --character 4 --newName title
node /path/to/au-query.js --tasks check --json
node /path/to/au-query.js --tasks framework
node /path/to/au-query.js --tasks migration --compareTo 2.0.0-rc.2 --area templates
node /path/to/au-query.js --tasks migration --compareTo redesign-2595-a46dfd2565 --kind imperative --status changed
node /path/to/au-query.js --tasks find-guidance --query "custom element"
```

To avoid shell quoting, pass a JSON **arguments object** to `--input -` on
stdin. A one-shot command closes its session at exit. For retained queries use
`node /path/to/au-query.js --tasks --jsonl`: one complete command per line,
one JSON response per nonblank line, in order. A line can be the returned
`nextCall` object. An invalid command yields an error on that line; later
requests still run and the process reports a nonzero exit. Ordinary semantic
refusals are answers: inspect their status and coverage, not just exit code.

```json
{"name":"aurelia_check","arguments":{"page":{"size":0}}}
```

## Find the right project and file

Start with `map` or `map --view projects`. Follow `nextCall` to see additional
projects; `choices[].mapCall` selects **that** project. Don't infer the
intended app from the first item or a package name. App candidates are a
subset of all project frames. A project chooser returned by another task
means that task has **not** run. Repeat it with the chosen key.

In one project, use `map --query dispatch` or pass a known `filePath`. The
feature view ties routes, template owners, element uses and registration
evidence to source locations. Paths are not complete navigation URLs.
Inspect both declarations when two scopes select different resources with
the same spelling. A match for one consumer need not apply to a second.
A linked library template can be visible through a named consumer without
being editable or independently checkable there. An empty feature search
doesn't prove absence from source. Use `view: "files"` for admitted files,
or ordinary search for arbitrary text.

## Compare saved checks

A check without `filePath` covers the selected project. A file check
filters findings to that file; it does not follow all of its consumers.
Follow `projectCheckCall` to recheck the selected project after editing
a script a template uses.
Read `templateScope` independently of diagnostic row coverage. For example,
zero rows with an unrepresented template does **not** certify the bindings.
Inspect `unrepresentedExamples` for up to three unmatched candidates.
These are not necessarily errors or intended Aurelia templates.
Use `view: "summary"` for groups and sample locations. The totals cover
the selected scope, not just this page. Its `rowsCall` requests all scoped
findings, not only the sample or the selected group.

To distinguish regressions from existing noise, use one task-server
connection or start `node /path/to/au-query.js --tasks --jsonl` in the
workspace and send:

```json
{"name":"aurelia_check","arguments":{"projectKey":"shop","view":"baseline"}}
```

Substitute a real project key. Save an edit, then send the exact
`value.value.compareCall` from that reply, as one line in the **same**
process. It uses `since` with that fixed baseline, **not** the preceding
call. Repeat after further saves to compare back to the same point. Use
`nextCall` to page the differences on a single save. Take another
baseline if you want to measure a repair from the broken state.

- The task compares reported messages and locations including duplicate
  counts, not inferred causes. An absent location belongs to the old save;
  a relocated message does not establish that the same code moved.
  Ambiguous duplicate matches are explicitly marked.
- Each task session retains at most eight explicit baselines in memory,
  oldest first to expire. One-shot commands cannot share them. The
  analyzer writes no baseline files.
- The comparison uses the full selected set, not the ordinary eight-row
  page. It declines incomplete or oversized collections (1,024 rows or a
  2 MiB raw row budget; 512 KiB per retained snapshot). A changed checker,
  project scope or represented template set can also prevent comparison.
  `comparison: "unavailable"` is not a zero delta. Inspect a fresh
  ordinary check, narrow the scope or take a new baseline. A stable subset
  of represented files in a project is still only that subset.

## Assess migration

The private task `aurelia_migration` replaces `aurelia_router_migration`.
Use `framework` for current facts and supported targets; move `compareTo`
to `migration`. This does not change the default expert protocol.

- Compare a supported release, `installed`, or a named development snapshot
  without changing the project's active profile. The default rule view
  groups observations by area. Compare one rule at one source range; a
  rule gap without a source is **not another affected site**. Use
  `area`, `status`, or `filePath` to narrow the results. A file selects
  an entire project in `framework`, but filters evidence in `migration`.
  Preserve the selected consumer for an imported source. To inspect a rule
  finding, keep the target and project, set `view: "rules"`, and replace
  filters and paging with its `rowId`.
- On the two router-only proposal pins, `migration` defaults to
  `view: "navigation"`. Its inventory covers placements, not every route
  configuration change. Also follow the project-wide `rulesCall`: a lazy
  route factory can change behavior with no navigation sites. The two
  views may overlap; never add their counts. `navigationCall` returns to
  the inventory. Neither proposal is part of the pinned master snapshot.
  See [version selection](../../../docs/framework-versions.md).

## Interpretation and limits

- Tasks use the same saved-source authority, validation, answer projection
  and wording on the CLI and task MCP. The tools do not write files or run
  the app. A successful response is not a successful build or browser test.
- On project calls, read `structuredContent.value` in MCP (the CLI's JSON
  envelope has the same `value`). Check `result`, `selection`, `coverage`,
  `page`, and the focused payload under its `value`. Follow `nextCall`
  with unchanged selectors in the same session. After saving, restart
  without old result IDs or cursors. An explicit check baseline is the exception. Use the expert interface for additional
  selector, retention, diagnostic, and analysis controls.
- A reference is not necessarily an edit. Read the plan's exact edits,
  preserved alias uses, refusal reason and unproven candidates separately.
  Never apply one slice of a paged plan in isolation. Recheck after edits.
- In `aurelia_explain`, “none at this cursor” applies only to the selected
  token. A binding target can have warnings on its expression. When present,
  inspect `attributeValueSource` (UTF-16 offsets) and follow `checkCall` to
  check the same saved file. Read the finding locations and any `nextCall`;
  a file check is not a verdict about one binding or the running app.
- In the [router inventory](../../../docs/router-migration.md), placement
  counts are not site counts. Summary rows are grouped only within a page;
  related placements outside a filter or page are labeled separately and
  do not consume its cursor. Drop other filters and use `siteId` to inspect
  every placement or `rowId` for the individual outcome evidence. For an
  imported file, provide the consuming app's `projectKey`; reading a dependency
  does not grant edit scope. Follow `siteCall` when offered to request the
  [read-only change review](reference-v0.3.0.md#review-one-source-change-without-writing).
  It requires the complete site on a fresh page (task limit: eight placements,
  also subject to a byte budget). If the site won't fit, use `nextCall` to
  inspect the remaining placements manually. Joining pages cannot produce
  a verified edit. Use `rowId` to drill into a single summarized placement.
- A focused site review returns the decision first. Match each site's
  placement `id` to `editReview.placements[].rowId` for the six readings
  (before, proposed and legacy, each with and without the edit). A refusal
  can precede any trial; never infer a recommendation from an alternative.
  The compact readings preserve URL roles separately but omit declarations,
  secondary route IDs, empty parameter maps and default viewports. If the
  placement data would exceed 7 KiB, the structured preview labels its
  readings **Direct navigation only**. All mounts remain, but the other
  URL roles require the detailed response. This display allowance is not
  an edit limit or a guarantee about a client's context window. Equal
  component names do **not** establish identity. Follow `proofCall` (same
  fresh, unfiltered site with `detail: "full"`, CLI `--detail full --json`)
  for verbose structured evidence, including declaration locations.
  This rechecks the site; it cannot bypass an omitted or refused review.
  If a result is truncated or the saved source changed, do not act on a
  fragment. Re-read from the saved source and check every placement.
  Before any external change record both the rendered link and written URL.
  A fresh comparison can't recover old bookmarks. Neither proposal pin is GA.
- Offline examples are not checked against the selected app. Documentation
  is labeled by its bundled source revision when known. A returned section
  selector may distinguish repeated headings; pass it unchanged, not as a URL.
