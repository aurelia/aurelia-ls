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
character. Returned source intervals are half-open UTF-16 offsets.

| MCP name | CLI command | Main inputs |
|---|---|---|
| `aurelia_explain` | `explain` | Template `filePath`, `line`, `character` on a token |
| `aurelia_rename` | `rename` | Same position in TypeScript or a template; references unless `newName` requests an edit plan |
| `aurelia_check` | `check` | Active project diagnostics, optionally limited by `filePath` |
| `aurelia_framework` | `framework` | Optional `filePath` to select the project; `compareTo` for a proposal |
| `aurelia_router_migration` | `router-migration` | Explicit pinned `compareTo`; optional `filePath`, `offset`, `kind`, `status`, `siteId` or `rowId` |
| `aurelia_find_guidance` | `find-guidance` | Offline `query`; optional docs `documentPathPrefix` |
| `aurelia_read_guidance` | `read-guidance` | Offline `patternId` or `documentPath` and optional returned `sectionAnchor` |

The CLI accepts both names. Use `--tasks list` and `--tasks <command> --help`
for discovery, `--help --json` for the exact schema, `--json` for structured
answers or the default for human text. For example, from the app directory:

```sh
node /path/to/au-query.js --tasks explain --filePath src/app.html --line 2 --character 12
node /path/to/au-query.js --tasks rename --filePath src/item.ts --line 5 --character 4 --newName title
node /path/to/au-query.js --tasks check --json
node /path/to/au-query.js --tasks router-migration --compareTo redesign-2595-a46dfd2565 --kind imperative --status changed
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

## Interpretation and limits

- Tasks use the same saved-source authority, validation, answer projection
  and wording on the CLI and task MCP. The tools do not write files or run
  the app. A successful response is not a successful build or browser test.
- On project calls, read `structuredContent.value` in MCP (the CLI's JSON
  envelope has the same `value`). Check `result`, `selection`, `coverage`,
  `page`, and the focused payload under its `value`. Follow `nextCall`
  with unchanged selectors in the same session. After saving, restart
  without old IDs or cursors. Use the expert interface for additional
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
