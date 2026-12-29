# Aurelia MCP 0.5.2

The server and CLI now do less repeated work when you inspect a
binding, save an edit and check the same file again in one session.
A file check can skip unrelated templates. To check other callers in
the project, run `aurelia_check` without `filePath`.

`aurelia_map` with `view: "files"` can now list project files without
first analyzing your Vite configuration. The tool names haven’t changed.

## Same binding, different component

```html
<rate-cell amount.bind="row.cost"></rate-cell>
```

[Take a baseline](../docs/task-comparison.md#compare-saved-checks)
for the saved template with `aurelia_check`, `view: "baseline"` and
the template’s `filePath`. Call `aurelia_explain` on `amount` and keep
the reply. Stay in the same MCP session or run the CLI with `--jsonl`
from the start.

On a retail invoice, `row.cost` is a number. Switch to an online pricing
component that expects text and the check can flag the mismatch.
Change the data source too, so `row.cost` is a string. Save both changes
and run the baseline’s `compareCall`. It can report no differences for
this template even though a different component gets the value.

Ask about `amount` again. In this example, **Property** points to
`src/retail.ts` before the edit and `src/online.ts` after. Both
classes are called `RateCell`. Follow
[`bindablesCall`](../docs/task-comparison.md#explain-and-rename-a-token)
when offered to check the type each one expects.

Save before asking. Unlike VS Code, MCP and the CLI don’t see unsaved
edits. If a file check says **Authoring only**, verify which component
the app registers before changing the binding.

**Renaming a bindable?** When two components share a tag,
`aurelia_rename` can now refuse to rename an attribute if neither
`Aurelia.register(...plugins)` nor local dependencies tell it which
component gets the value. Check both registrations even if you get
a plan.

## Install the server and CLI

Stop the old server. Use Node.js `>=22.13 <25` and a stable TypeScript API
`>=5.9 <7`. Install in your app directory.

**App on TypeScript 7?** Keep your compiler. Use an empty directory outside
the workspace instead. Run `npm init -y` and
`npm install --save-dev typescript@6.0.3` there first.

Put the 0.5.2 archive in the installation directory, then run:

```sh
npm install --save-dev ./aurelia-ls-mcp-0.5.2.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

**MCP client:** set the command to `node` and pass the printed path as
one argument. Restart the server and refresh the client’s tools. See
the [client guides](../docs/providers/README.md#choose-a-path-you-trust)
for settings, but use the archive above for 0.5.2.

Call `aurelia_map` with `view: "projects"` and the absolute path to the
app or monorepo as `workspaceRoot`. Choose the project by directory and
use its `projectKey` on [subsequent calls](../docs/task-comparison.md#calls).

**Terminal:** run these commands from the app or monorepo root. If
you installed elsewhere, substitute the absolute path to `au-query.js`
beside the server script.

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js list
node ./node_modules/@aurelia-ls/mcp/au-query.js map --view projects
```
