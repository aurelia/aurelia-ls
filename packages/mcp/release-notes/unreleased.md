# Aurelia MCP and CLI · Unreleased

Your agent can now compare diagnostics across saves, even in templates
it didn’t edit. You can run the same check in the new CLI.

## What did my edit change?

Your API now expects priority codes as strings. If you narrow `priority`
from `string | number` to `string` in TypeScript, what breaks in HTML?

1. Before editing, call `aurelia_map` with `view: "projects"` and the
   absolute `workspaceRoot`. In a monorepo, choose the app by directory.
2. Call `aurelia_check` with that root, the returned `projectKey` and
   `view: "baseline"`. Omit `filePath` to include the project’s templates.
3. Save the TypeScript change. Run the returned `compareCall` **on the
   same connection**. It compares all the findings in scope, not just
   the first page.

In this example, checking the TypeScript file alone finds nothing.
The project comparison shows eight unchanged errors and one new
warning on `priority` in the template:

```html
<select value.bind="priority">
  <option value="">All</option>
  <option model.bind="2">High</option>
</select>
```

Choosing **High** writes the number `2` back to the property. The empty
option used to hide this mismatch from the checker. For the string `"2"`,
use `value="2"` on the **option**. Save and run the same `compareCall`
again. No new findings. The eight original errors are still there.

If the comparison is unavailable, check `templateScope`. A template
that dropped out of the analysis hasn’t necessarily been fixed.

## Try it from an agent or a terminal

[Build the server and CLI from source](../README.md#develop-from-source)
to try the [eight default tools](../docs/task-comparison.md). They read
saved files without running your app or applying edits. The 0.3.4
download doesn’t include them.
For [terminal comparisons](../docs/task-comparison.md#compare-saved-checks),
keep one process open with `node packages/mcp/out/query.js --jsonl`.

Use Node `>=22.13 <25`. The server and CLI now check that they load
a stable TypeScript API `>=5.9 <7`. Your app can still use TypeScript 7.
Run the server from this checkout with its own checker. Point
`workspaceRoot` at your app or monorepo, not the tools checkout.

## Fixes in projects and examples

- MCP now finds a custom element’s declaration when only the HTML
  template imports its linked JavaScript package.
- If you copied `form.validation-submit` or `form.server-validation-errors`,
  use `& validate:'changeOrBlur'`. Without quotes, Aurelia looks for a
  property. In these examples a corrected value now clears the error
  without waiting for another blur.
- Fixed navigation between sibling routes and broken return links in five
  router examples. In `router.relative-context-navigation`, **Back to accounts**
  now takes you from preferences to the account list.

## Already using 0.3.4?

To use the new default, [update saved instructions and tool permissions](../docs/task-comparison.md#switching-clients),
including both allow and deny lists. To keep the previous query names,
add `--expert` after the server script in your
[client configuration](../docs/providers/README.md). This selects a
separate menu instead of the eight tasks.

Reconnect and refresh the client’s tools, prompts and resources. Try
`aurelia_map` on the default menu or `aurelia_workspace_overview` in expert mode.

Keep `aurelia.project.json` at version 1 while anyone uses MCP 0.3.4 or
extension 0.5.5. Both reject the whole version 2 file, including exclusions.
