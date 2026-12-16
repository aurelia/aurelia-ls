# Aurelia MCP and CLI · Unreleased

A template already has a dozen errors. You mistype `parcel.trackingCode`
as `parcel.trackingNode`, save, and the first page of errors looks exactly
the same. Your agent can now compare checks across saves. In this example,
the two new reports, one from Aurelia and one from TypeScript, point to
the same word: `trackingNode`.

## What did my edit change?

1. Call `aurelia_map` with an absolute `workspaceRoot` and `view: "projects"`.
   Choose the project you want to check.
2. Before editing, call `aurelia_check` with the same root, the returned
   `projectKey`, `view: "baseline"` and the template’s `filePath`. If you’re
   changing a script and want to check all its consumers, omit `filePath`
   to check the project instead.
3. Save your edit and run the returned `compareCall` **on the same connection**.
   The comparison covers the whole set of findings you selected, not just
   the first page.
4. Take a second baseline **while the typo is still there**. Fix the typo
   and save. Now try both calls:

   - The first baseline shows no new errors. You’re back where you started,
     with a dozen errors.
   - The second shows which two reports disappeared with the fix.

What if you change the component to import another template instead?
The old file still contains the typo. Check `templateScope` on that file:
an unavailable comparison doesn’t mean the error went away.

## Try it from an agent or a terminal

The [eight default tools](../docs/task-comparison.md) also trace routes
to components, explain bindings, preview renames, compare framework versions
and search the bundled Aurelia docs and examples. They read saved files
without running your app or applying edits.

[Build the server and CLI from source](../README.md#develop-from-source)
to try them. The 0.3.4 download doesn't include these tools.
For [terminal comparisons](../docs/task-comparison.md#compare-saved-checks),
keep one process open with `node packages/mcp/out/query.js --jsonl`.

Use Node `>=22.13 <25`. The server and CLI now check that they load
a stable TypeScript API `>=5.9 <7`. Your app can still use TypeScript 7.
Run the server from this checkout with its own checker and point
`workspaceRoot` at your app.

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
