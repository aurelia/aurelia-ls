# Aurelia MCP 0.4.0

The new `aurelia_check` tool compares diagnostics across saves. You can
run the same check from the command line without an MCP client.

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

## Install from the 0.4.0 archive

Use Node.js `>=22.13 <25`. Both launchers now check the TypeScript API
they load (stable `>=5.9 <7`). Stop any running server before replacing it.

Look for `aurelia-ls-mcp-0.4.0.tgz` under **Assets** on the 0.4.0
GitHub release. For an app on TypeScript 5.9 or 6, put the archive in
the app directory.

**App on TypeScript 7?** Keep your compiler. Put the archive in an empty
directory outside the workspace instead. Run `npm init -y` and
`npm install --save-dev typescript@6.0.3` there first.

In the directory with the archive, run:

```sh
npm install --save-dev ./aurelia-ls-mcp-0.4.0.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

## Compare two saves

MCP and the CLI offer the [same eight tools](https://github.com/aurelia/aurelia-ls/blob/mcp-v0.4.0/packages/mcp/docs/task-comparison.md#calls)
by default. They read saved files without editing them.

**MCP client:** run `node` with the printed path to `au-mcp.js` as one
argument. In the [client guides](https://github.com/aurelia/aurelia-ls/blob/mcp-v0.4.0/packages/mcp/docs/providers/README.md#verify-the-checker),
use the `aurelia_map` and `aurelia_check` examples with that installed
script. The guides at this tag call these the source-build tools; their
“published release” link still points to 0.3.4.

**Terminal:** start a [comparison session](https://github.com/aurelia/aurelia-ls/blob/mcp-v0.4.0/packages/mcp/docs/task-comparison.md#compare-saved-checks)
in your app or monorepo. If npm installed the package elsewhere, use the
absolute path to `au-query.js` beside the server script.

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js --jsonl
```

For MCP, include the app or monorepo’s absolute path as `workspaceRoot`
in both calls below. The CLI defaults to the current directory and takes
one request per line.

1. Find the project you want to check. Match it by directory.

   ```json
   {"name":"aurelia_map","arguments":{"view":"projects"}}
   ```

2. Before editing, take a baseline. Replace `shop` with the returned
   `projectKey`. Omit `filePath` to check the whole project.

   ```json
   {"name":"aurelia_check","arguments":{"projectKey":"shop","view":"baseline"}}
   ```

3. Save your edit. Run the returned `compareCall` **in the same session**.
   In the CLI, send `value.value.compareCall` from the reply as one line.
   Repeat after the repair. You’re comparing with the original check,
   not a Git revision or the previous save.

If the set of templates changes, the comparison can be unavailable.
Check `templateScope` before assuming a missing warning means a fix.

## Other changes

- Ask for the VS Code extension in the offline docs and you’ll now get
  the installation command for **Aurelia 2** (`AureliaEffect.aurelia-2`).
- A new caller can invalidate a proposed rename even if every edit still
  matches. Use [`recheckCall` from `aurelia_rename`](https://github.com/aurelia/aurelia-ls/blob/mcp-v0.4.0/packages/mcp/docs/task-comparison.md#explain-and-rename-a-token)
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

To keep the previous query names, including `aurelia_workspace_overview`,
add `--expert` after the `au-mcp.js` path. To use the eight tasks instead,
[update saved instructions and tool permissions](https://github.com/aurelia/aurelia-ls/blob/mcp-v0.4.0/packages/mcp/docs/task-comparison.md#switching-clients).
Restart the server and refresh the client’s tools, prompts and resources.

Keep `aurelia.project.json` at version 1 while anyone uses MCP 0.3.4 or
extension 0.5.5. Both reject the whole version 2 file, including exclusions.
