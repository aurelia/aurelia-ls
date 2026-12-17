# Aurelia MCP and CLI · Unreleased

`aurelia_check` now compares diagnostics across saves. You can run the
same check from the new CLI without an MCP client.

## What did my edit change?

You narrow `priority` from `string | number` to `string`. Checking the
TypeScript file alone finds nothing. In this example, the project
comparison reports eight unchanged errors and one new warning on
`priority` in a template you didn’t touch:

```html
<select value.bind="priority">
  <option value="">All</option>
  <option model.bind="2">High</option>
</select>
```

The clue is `"" | 2 -> string`. **All** writes an empty string, but
**High** writes the number `2`. The checker used to miss the number
when the empty option came first.

For the string `"2"`, use `value="2"` on the **option**. Keep `value.bind`
on the **select**. Save and compare again: no new warnings, still eight
unrelated errors.

## Try it from source

[Build the server and CLI](../README.md#develop-from-source) for the
[eight default tools](../docs/task-comparison.md). They read saved files
without making edits. The 0.3.4 download doesn’t include them.

Keep `aurelia.project.json` at version 1 while anyone uses MCP 0.3.4 or
extension 0.5.5. Both reject the whole version 2 file, including exclusions.

- **MCP client:** run `node` with the absolute path to `packages/mcp/out/server.js`.
- **Terminal:** run `node packages/mcp/out/query.js --jsonl` from the checkout
  to [keep the comparison in one process](../docs/task-comparison.md#compare-saved-checks).

1. Call `aurelia_map` with `view: "projects"` and your app or monorepo’s
   absolute path as `workspaceRoot`. Choose the project by directory.
2. Before editing, call `aurelia_check` with that root, the returned
   `projectKey` and `view: "baseline"`. Omit `filePath` to check the project.
3. Save and run the returned `compareCall` **on the same connection**.
   Repeat after the repair. You’re comparing with the original check,
   not a Git revision or the previous save.

If the set of templates changes, the comparison can be unavailable.
Check `templateScope` before assuming a missing warning means a fix.

## Other changes

- Both launchers now check the TypeScript API they load (stable `>=5.9 <7`).
  Use Node `>=22.13 <25`. Your app can still use TypeScript 7 when the tools
  run from their own checkout.
- A new caller can invalidate a proposed rename even if every edit still
  matches. Use [`recheckCall` from `aurelia_rename`](../docs/task-comparison.md#explain-and-rename-a-token)
  before applying edits.
- MCP now finds a custom element’s declaration when only the HTML
  template imports its linked JavaScript package.
- If you copied `form.validation-submit` or `form.server-validation-errors`,
  use `& validate:'changeOrBlur'`. Without quotes, Aurelia looks for a
  property. In these examples correcting the value now clears the error
  without waiting for another blur.
- Fixed sibling navigation and return links in five router examples,
  including **Back to accounts** in `router.relative-context-navigation`.

## Already using 0.3.4?

To keep the previous query names, add `--expert` after the new server
script. To use the eight tasks instead, [update saved instructions and
tool permissions](../docs/task-comparison.md#switching-clients). Reconnect
and refresh the client’s tools.
