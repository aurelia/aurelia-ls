# Aurelia MCP

Which screens would change if a shared calendar started writing selections
back to its callers? Finding the tag in a template is a start. Your agent
also needs to know which component the tag selects and whether this caller
uses the default binding mode or overrides it.

The Aurelia MCP server answers questions like that from the saved files in
your project. It runs locally over stdio. It doesn't write to your project
or run your app. Your coding agent may have other tools that do both.

[Install](#install-the-published-release) · [Connect a client](docs/providers/README.md) · [Try the CLI](#try-the-cli) · [Check a rename](#check-a-rename) · [Trace an ID](#which-record-will-the-button-update) · [Compare versions](#compare-with-the-20-preview)

## Install the published release

Use Node.js `>=22.13 <25` and a stable TypeScript API `>=5.9 <7`.
[Version 0.5.1](https://github.com/aurelia/aurelia-ls/releases/tag/mcp-v0.5.1)
includes the server and CLI. If your app uses TypeScript 7,
[install the tools separately](#if-the-app-uses-typescript-7).

Otherwise, run these commands in the app directory. The first installs the
server from GitHub Releases. The second prints the script path you'll
give your client, even if npm installed it at the root of a monorepo.

```sh
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.5.1/aurelia-ls-mcp-0.5.1.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Set the client's command to `node` and pass the printed path as one
argument. For example, a client starting in the app directory with a local
install can run:

```sh
node --max-old-space-size=8192 ./node_modules/@aurelia-ls/mcp/au-mcp.js
```

**Upgrading?** Restart the server and refresh your client's tools.
If you also use VS Code, update the Aurelia 2 extension to **0.7.3**.
Each tool checks renames independently. Updating one doesn't stop the
other from [missing a use in a shared template](#check-a-rename).

See the configuration for [Codex](docs/providers/codex.md),
[Claude Code](docs/providers/claude-code.md), [Claude Desktop](docs/providers/claude-desktop.md),
[Cursor](docs/providers/cursor.md) or [VS Code](docs/providers/vscode.md).

### Ask about a binding

In your own app, ask your agent to run `aurelia_map` with
`view: "projects"` and the absolute path to your workspace as
`workspaceRoot`. If it contains several apps, choose yours by directory
and include its `projectKey` on subsequent calls. File paths are relative
to the workspace root.

In the [dispatch app](../../docs/getting-started.md#run-the-sample),
why does a date selected in the calendar reach one report but not the
other? Ask your agent to find `date-picker` with `aurelia_map`. Replace
the root with the absolute path to the saved copy:

```json
{
  "workspaceRoot": "/absolute/path/to/report-export",
  "query": "date-picker"
}
```

Two classes declare that tag. Look at the three **Use** lines in the sample:
the daily report, weekly summary and schedule all select `SharedCalendar`.

Next, give `aurelia_explain` the position of **`value`** in the opening tag.
Lines and characters start at zero.

```json
{
  "workspaceRoot": "/absolute/path/to/report-export",
  "filePath": "src/daily-report.html",
  "line": 3,
  "character": 16
}
```

Repeat for `src/weekly-report.html` at the same position. Look for
**Mode here**. In the original sample, you'll see:

```text
Daily    toView (framework-fallback)
Weekly   twoWay (explicit-command)
```

Weekly explicitly asks the picker to update the report. If you've already
fixed Daily, you'll see `twoWay (explicit-command)` there too.

Which other callers would notice a change to the default?
[Find references to `value`](../../docs/agent-workflows.md#check-the-agents-findings)
with `aurelia_rename` **without** `newName`. One takes you to the
code that applies the date in Schedule.

**Does your app choose the component at runtime?** Ask your agent to run
`aurelia_check` with the template's `filePath`. If it says **Authoring
only**, a matching declaration doesn't tell you which class the app
uses. Check the registration and try each branch before editing.
[Check the whole project](docs/task-comparison.md#compare-saved-checks)
after saving. A file check can miss warnings in other templates.

**Checking a native control?** Use `aurelia_explain` on `checked.bind`
in the saved template. Look for `formWrite` in the structured answer.
For a checkbox bound to an array, checking the box can add an item
without assigning a new array. If the setter marks the form dirty,
[the form may still say **Up to date**](../vscode/README.md#what-changes-when-i-check-the-box).
Check the getter and the list that Save actually reads.

### Try the CLI

From the sample folder with the package installed locally, run:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js map --query date-picker
node ./node_modules/@aurelia-ls/mcp/au-query.js explain --filePath src/daily-report.html --line 3 --character 16
```

For a hoisted or separate install, run the following in the directory
containing the installation and substitute the printed path for the
script above. Run the query from the app or pass `--workspaceRoot`.

```sh
node -p "require.resolve('@aurelia-ls/mcp/au-query.js')"
```

### Try the server without adding a dependency

Only the server is an npm bin. A client can launch it with:

```sh
npx -y https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.5.1/aurelia-ls-mcp-0.5.1.tgz
```

This temporary installation can resolve a different checker from the
one in your project.

### If the app uses TypeScript 7

Keep your app's compiler. In an empty directory **outside** the workspace,
install the server with its own checker:

```sh
npm init -y
npm i -D typescript@6.0.3 https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.5.1/aurelia-ls-mcp-0.5.1.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Point the client at the printed script. Keep `workspaceRoot` pointed at
**your app**. The server analyzes it with TypeScript 6. The app can still
build with 7.

### Why the checker matters

In [one test](../../scripts/release-hosts/checker.mjs), a conditional type
takes the first character of a string. With an emoji at the start, TypeScript
6.0.3 and the native compilers 7.0.2 and 7.1.1-rc select different members.
A template can report a missing member even though the app typechecks.
An ASCII first character makes the disagreement disappear.

Check version-sensitive findings with the app's own build. In a
[side-by-side installation](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/),
`typescript` can be a wrapper for a TypeScript 6 API while `tsc` runs 7.
Even `same-package` doesn't tell you which command built the app. Server
0.3.4 can report the wrapper's version rather than the API's version.

## Check a rename

In `<button disabled.bind>Approve</button>`, `disabled` names both a
property on the button and one on the view model. A rename to
`isDisabled.bind` would change the button property too. **Approve**
could stay enabled.

MCP 0.5.0 and 0.5.1 refuse that edit. If you applied a rename with an
earlier version, check whether it changed the name on the button too.

Write `disabled.bind="disabled"` first and save. Ask your agent to run
`aurelia_rename` on the name **inside the quotes** with
`newName: "isDisabled"`. Look for `disabled.bind="isDisabled"`.
[Review the other edits](docs/task-comparison.md#explain-and-rename-a-token)
before applying any of them. Then check that the button stays disabled
when `isDisabled` is true.

**Does another app use this component?** Suppose two apps share a
template that reads `${item.bay}`. If you change `bay` to `dock` in one
app and in the template, that app can still display the right value.
The other app supplies `bay`, so its column goes blank.

MCP 0.5.1 can [refuse that rename even with zero candidates](docs/task-comparison.md#why-did-rename-stop-with-no-candidates).
There's only one line in the template, but both apps read it. Choosing
a `projectKey` doesn't make the file private to that app. Check which
property each app supplies before editing, then try both apps.

## Which record will the button update?

In the [delivery example](../../docs/delivery-review.md), the heading
says **Delivery 99** but **Mark reviewed** updates delivery **42**.
Both numbers came from the same link: `items/42?itemId=99&ref=nav#details`.

Ask your agent to [inspect both reads](docs/task-comparison.md#which-record-does-this-read)
with `aurelia_explain`:

- In the heading, select `itemId` in `${routeParams.itemId}`.
- In the `loading` hook, select `itemId` in `params.itemId`.

Follow `incomingCall` in the same session when offered. Compare the
two reads for the **same link**. You can also [start at the link](docs/task-comparison.md#where-does-this-navigation-start)
by selecting the value of `load`.

With `treatQueryAsParameters: true` in this app, `getRouteParameters()`
supplies the query value to the heading. The button uses the path value
that `loading` received.
[Trace both reads](docs/task-comparison.md#when-the-hook-and-helper-disagree)
for a fresh visit, then check what the button actually saves.

## Compare with the 2.0 preview

Ask `aurelia_framework` which packages the app uses. Then ask
`aurelia_migration` to [compare the same saved files](docs/task-comparison.md#compare-with-the-20-preview)
with `compareTo: "candidate-5e3888dfe6"`. Start without filters so
you can see the cases the tool couldn't resolve.

The candidate and the earlier `freeze-5ca34bb1f0` preview are
**unreleased**. Both report RC.2. Comparing with either one leaves
your packages and active project settings alone. If your client
doesn't offer both tools, [use the CLI](#try-the-cli) from the app
directory. For example, with a local install:

```sh
node ./node_modules/@aurelia-ls/mcp/au-query.js migration --compareTo candidate-5e3888dfe6
```

This prints the first page. For [further pages](docs/task-comparison.md#read-every-page-of-a-cli-comparison),
start the comparison in a `--jsonl` session instead.

A comparison doesn't switch the [offline guides](docs/task-comparison.md#look-up-offline-guidance).
They come from the RC.2 documentation. The reader corrects some
examples, such as `callback-context` in portal markup. Keep
`callbackContext` in JavaScript.

## Develop from source

This checkout builds [MCP 0.5.2](release-notes/mcp-v0.5.2.md).
The [published install](#install-the-published-release) above is 0.5.1.

From a [prepared checkout](../../docs/development.md#build-from-source),
try the [calendar lookup](#ask-about-a-binding) without a coding client.
Replace `/work/report-export` with the path to your [installed sample](../../docs/getting-started.md#run-the-sample).

```sh
pnpm --filter @aurelia-ls/mcp build
node packages/mcp/out/query.js explain --workspaceRoot /work/report-export --filePath src/daily-report.html --line 3 --character 16
```

Look for `Mode here`. To see the other commands, run
`node packages/mcp/out/query.js list`.

To connect your MCP client, give `node` the absolute path to
`packages/mcp/out/server.js` instead. Restart the server after rebuilding.
If you prefer an installed copy, [pack a local archive](RELEASE.md) and
install the entire tarball instead of the hosted URL. For a TypeScript 7
app, make that substitution in the separate tools directory.

## Which interface do I have?

The server name is `au-mcp` in both modes. Check the names of the
tools your client offers:

- **`aurelia_map` or `aurelia_check`**: use the [task reference](docs/task-comparison.md).
  The eight tasks are the default in 0.4.0 and 0.5.x.
- **`aurelia_app_query` or `aurelia_workspace_overview`**: use the
  [query tools](#using-the-query-tools). This is the 0.3.4 interface
  or expert mode in 0.4.0 and 0.5.x.
- **Neither**: check the script path and [client permissions](docs/providers/README.md#verify-the-checker).

### Using the query tools

If you're staying on [0.3.4](release-notes/mcp-v0.3.4.md#install-after-publication), launch
`au-mcp.js` without a flag. That version has no CLI. For the query names
on 0.4.0 or 0.5.x, put `--expert` **after** the script path, then reconnect.
Check [permissions and saved instructions](docs/task-comparison.md#switching-clients)
if you change menus.

For the same calendar lookup with `aurelia_app_query`, use a nested
`cursor` rather than the top-level task arguments:

```json
{
  "workspaceRoot": "/absolute/path/to/report-export",
  "queryKind": "template-cursor-info",
  "cursor": { "filePath": "src/daily-report.html", "line": 3, "character": 16 }
}
```

Read **effective** in the `Selected bindable` line. The text names the
tag. Look for `selectedDefinition.targetName` in the structured answer
to confirm the class. See [the reference lookup](../../docs/agent-workflows.md#with-mcp-034)
or [the query reference](docs/reference-v0.3.0.md).

## Check the setup before sharing a report

- **Can't start?** Check Node, the installed package and the TypeScript
  version the server loads. npm can stop with `ERESOLVE`. Both the server
  and CLI check the TypeScript API at startup. If it's unsupported,
  use [separate tools](#if-the-app-uses-typescript-7) instead of forcing
  the installation.
- **Unexpected results?** [Verify the checker](docs/providers/README.md#verify-the-checker)
  and project. A saved template can depend on an unsaved script. VS Code
  may be reading that draft. Save the changes you want to compare and
  repeat the call.
- **Still different?** Include the launch command, tool name, versions
  and what happened when you built the app. Review logs and replies first:
  they can contain file paths, project names and source code.

[Project instructions for agents](docs/ai-authoring.md) · [Project configuration](../../docs/project-configuration.md) · [Framework versions](../../docs/framework-versions.md) · [Router migration](../../docs/router-migration.md) · [0.5.1 release notes](release-notes/mcp-v0.5.1.md) · [0.5.0 release notes](release-notes/mcp-v0.5.0.md) · [0.4.0 release notes](release-notes/mcp-v0.4.0.md)
