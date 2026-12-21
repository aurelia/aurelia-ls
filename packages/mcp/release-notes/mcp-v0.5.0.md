# Aurelia MCP 0.5.0

A dispatcher opens `items/42?itemId=99&ref=nav#details`. The heading
says **Delivery 99**. Why does **Mark reviewed** update **42**?

`aurelia_explain` can now trace the ID in the template and the one
passed to `loading` back to the same link. It can also tell you what
a form control writes. Both work on saved files without running your app.

**If you use VS Code too, update the Aurelia 2 extension to 0.7.0.**
Each tool checks renames independently. A new server can’t prevent
an older extension from changing the wrong side of a binding, or
vice versa.

## Install 0.5.0

Stop the running server first. Use Node.js `>=22.13 <25` and a stable
TypeScript API `>=5.9 <7`. For TypeScript 5.9 or 6, install in your app
directory. For a TypeScript 7 app, keep its compiler and use an empty
directory outside the workspace. Run `npm init -y` and
`npm install --save-dev typescript@6.0.3` there first.

Install the server and CLI together from GitHub Releases:

```sh
npm install --save-dev https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.5.0/aurelia-ls-mcp-0.5.0.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

**MCP client:** run `node` with the printed path to `au-mcp.js` as
one argument. Restart the server and refresh the client’s tools. Call
`aurelia_map` with `view: "projects"` and the absolute path to **your app
or monorepo** as `workspaceRoot`. Choose the project by directory and
keep its `projectKey` on later calls. See the [client guides](../docs/providers/README.md)
for configuration. The
[eight default tasks](../docs/task-comparison.md#calls) keep their names.
`--expert` selects the separate query tools.

**Terminal:** run these commands from the app. If you installed elsewhere,
use the absolute path to `au-query.js` next to the server script.

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js list
node ./node_modules/@aurelia-ls/mcp/au-query.js map --view projects
```

## Which ID gets saved?

[Set up the delivery sample](../../../docs/delivery-review.md#set-up-the-sample).
The generator uses files from the language tools repository. The
installed server and CLI don’t need a source build.

Use the generated folder as `workspaceRoot`. Ask `aurelia_explain`
about `itemId` in the heading’s `${routeParams.itemId}`. Follow
`incomingCall` in the same session to find saved links. Now inspect
`42` in the **Open delivery** link in `src/app.html`.

For the CLI, run these commands **in the generated folder**. Replace
`/path/to/au-query.js` with the absolute path to the script beside
your installed `au-mcp.js`:

```sh
node /path/to/au-query.js explain --filePath src/item.html --line 0 --character 69 --view navigation
node /path/to/au-query.js explain --filePath src/app.html --line 1 --character 26 --view navigation
```

On a fresh visit with `treatQueryAsParameters: true` in this app:

| Read | Value | Source |
| --- | --- | --- |
| `routeParams.itemId` in the heading | `"99"` | `getRouteParameters()` includes the query, which wins here. |
| `params.itemId` in `loading` | `"42"` | The route’s own path `items/:itemId` takes precedence. |

Follow `params.itemId` into `loadedId` and then `save()`. That’s where the
button gets `record:42`. These are [inputs if the code runs](../docs/task-comparison.md#when-the-hook-and-helper-disagree),
not a trace of a live session. A query-only change can leave an earlier
value on screen.

## When a rename returns no edits

In `<input disabled.bind>`, changing `disabled` to `locked` would also
rename the property on the input. The input could stay enabled even
when `locked` is `true`.
`aurelia_rename` now refuses that plan. Save `disabled.bind="disabled"`
first and request a new plan for the field. Check that the result keeps
`disabled.bind="locked"`.

- **Earlier edits:** MCP 0.4.0 could miss the string in `@computed('price')`.
  When renaming `price` to `fare`, look for `@computed('fare')` in the
  new plan. Check any renames you already applied.
- **Uncertain references:** a refused rename can still list places to
  investigate. For nine possible uses, the first answer shows five.
  Follow `candidateCall` for the rest, even if there’s no next page of
  edits. [Candidates aren’t edits](../docs/task-comparison.md#explain-and-rename-a-token).
- **Before applying:** follow `recheckCall` when offered. MCP and the CLI
  return plans; they don’t edit files. For follow-ups in the terminal,
  [start with `--jsonl`](../docs/task-comparison.md#compare-saved-checks)
  and keep the process open.

## What changes when you check a box?

Call `aurelia_explain` on `checked.bind` in a saved template. The optional
`formWrite` answer distinguishes adding an item to an existing array
from assigning a replacement. A setter that marks the form dirty can
miss the first change. Follow the getter and matcher to see which object
changes, then check whether that’s the list the form saves.

For a select that writes text to a number, `aurelia_check` can point
at the select even when the fix belongs on the option. In the
[orders example](../../vscode/README.md#five-orders-per-page-eight-on-page-two),
use `model.bind="size"` on the option. Save and check again.

## Compare without changing the app

Use `aurelia_framework` with `view: "packages"` to see which files each
import resolves to. Published RC.2 and two unreleased Aurelia 2.0 builds
all report `2.0.0-rc.2`. Choose `candidate-5e3888dfe6` or the earlier
`freeze-5ca34bb1f0` explicitly in `aurelia_migration`. To compare your
own app, run this from its directory:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js migration --compareTo candidate-5e3888dfe6
```

The comparison doesn’t install packages or change the active profile.
[Project rules and navigation sites](../docs/task-comparison.md#compare-with-the-20-preview)
are separate views. For follow-ups, use MCP or start the CLI with
`--jsonl` instead of the one-shot command above. Follow `navigationCall`
to inspect links and router calls. Select a site and follow `siteCall`
when offered to check all its placements.

The offline guides still come from Aurelia RC.2. The reader corrects
portal examples to use `callback-context` and `render-context` in HTML.
Keep `callbackContext` and `renderContext` in JavaScript.
