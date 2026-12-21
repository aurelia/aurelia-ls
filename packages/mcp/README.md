# Aurelia MCP

Which screens would change if a shared calendar started writing selections
back to its callers? Finding the tag in a template is a start. Your agent
also needs to know which component the tag selects and whether this caller
uses the default binding mode or overrides it.

The Aurelia MCP server answers questions like that from the saved files in
your project. It runs locally over stdio. It doesn't write to your project
or run your app. Your coding agent may have other tools that do both.

[Install the release](#install-the-published-release) · [Connect a client](docs/providers/README.md) · [Try the CLI](#try-the-cli) · [Using 0.3.4?](#using-the-query-tools)

**Trying the Aurelia 2.0 preview?** The published 0.4.0 download predates
that target. [Build from source](#develop-from-source), confirm
`aurelia_framework` lists `candidate-5e3888dfe6`, then
[compare the same saved project](docs/task-comparison.md#compare-with-the-20-preview-source-build).
The candidate and the earlier `freeze-5ca34bb1f0` preview both advertise
RC.2. That label alone doesn’t select either. The offline guides have
their own revision: a framework comparison doesn’t switch the guide text.

## Install the published release

Use Node.js `>=22.13 <25` and a stable TypeScript API `>=5.9 <7`.
[Version 0.4.0](https://github.com/aurelia/aurelia-ls/releases/tag/mcp-v0.4.0)
includes the server and CLI. If your app uses TypeScript 7,
[install the tools separately](#if-the-app-uses-typescript-7).

Otherwise, run these commands in the app directory. The first installs the
server from GitHub Releases. The second prints the script path you'll
give your client, even if npm installed it at the root of a monorepo.

```sh
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.4.0/aurelia-ls-mcp-0.4.0.tgz
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Set the client's command to `node` and pass the printed path as one
argument. For example, a client starting in the app directory with a local
install can run:

```sh
node --max-old-space-size=8192 ./node_modules/@aurelia-ls/mcp/au-mcp.js
```

See the configuration for [Codex](docs/providers/codex.md),
[Claude Code](docs/providers/claude-code.md), [Claude Desktop](docs/providers/claude-desktop.md),
[Cursor](docs/providers/cursor.md) or [VS Code](docs/providers/vscode.md).

### Ask about a binding

Why does a date selected in the calendar reach one report but not the
other? In the [dispatch app](../../docs/getting-started.md#run-the-sample),
ask your agent to find `date-picker` with `aurelia_map`. Replace the root
with the absolute path to the saved copy:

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

In a workspace with several apps, call `aurelia_map` with
`view: "projects"`. Choose the app by directory and pass the returned
`projectKey` on subsequent calls. File paths are still relative to
`workspaceRoot`, not the selected app.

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
npx -y https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.4.0/aurelia-ls-mcp-0.4.0.tgz
```

This temporary installation can resolve a different checker from the
one in your project.

### If the app uses TypeScript 7

Keep your app's compiler. In an empty directory **outside** the workspace,
install the server with its own checker:

```sh
npm init -y
npm i -D typescript@6.0.3 https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.4.0/aurelia-ls-mcp-0.4.0.tgz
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

## Develop from source

From a [prepared checkout](../../docs/development.md#build-from-source),
try the same lookup without a coding client. Replace `/work/report-export`
with the path to your [installed sample](../../docs/getting-started.md#run-the-sample).

```sh
pnpm --filter @aurelia-ls/mcp build
node packages/mcp/out/query.js explain --workspaceRoot /work/report-export --filePath src/daily-report.html --line 3 --character 16
```

To [trace a navigation](docs/task-comparison.md#where-does-this-navigation-start-source-build)
in a source build, point `explain` at the link value or the first argument
of a router call. This uses the active rules; it doesn't run the app.

For the binding above, look for `Mode here`. Use `node packages/mcp/out/query.js list` to see the
other commands. The [agent walkthrough](../../docs/agent-workflows.md)
shows how to find the other callers before changing a shared default.

Reviewing a framework upgrade? The source build can also list
[the packages each importer resolves](../../docs/framework-versions.md#when-the-compiler-matches-more-than-one-release)
and [separate the effects of two changes](../../docs/rc-upgrades.md#why-did-both-findings-disappear)
that disappear from a filtered report. These examples go beyond the
published 0.4.0 CLI.

To connect your MCP client, give `node` the absolute path to
`packages/mcp/out/server.js` instead. Restart the server after rebuilding.
If you prefer an installed copy, [pack a local archive](RELEASE.md) and
install the entire tarball instead of the hosted URL. For a TypeScript 7
app, make that substitution in the separate tools directory.

## Which interface do I have?

Inspect the tools your client actually offers. The server name is `au-mcp`
in both cases.

| If you see… | Start here |
| --- | --- |
| `aurelia_map` or `aurelia_check` | [Tasks and CLI](docs/task-comparison.md). These eight tools are the default in 0.4.0. |
| `aurelia_app_query` or `aurelia_workspace_overview` | [Query tools](#using-the-query-tools). This is the 0.3.4 interface or expert mode on 0.4.0. |
| Neither | Check the script path and [client permissions](docs/providers/README.md#verify-the-checker). |

### Using the query tools

If you're staying on [0.3.4](release-notes/mcp-v0.3.4.md#install-after-publication), launch
`au-mcp.js` without a flag. That version has no CLI. For the query names
on 0.4.0, put `--expert` **after** the script path, then reconnect.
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
  version the server loads. npm can stop with `ERESOLVE`. Both 0.4.0
  launchers check the TypeScript API at startup. If it's unsupported,
  use [separate tools](#if-the-app-uses-typescript-7) instead of forcing
  the installation.
- **Unexpected results?** [Verify the checker](docs/providers/README.md#verify-the-checker)
  and project. A saved template can depend on an unsaved script. VS Code
  may be reading that draft. Save the changes you want to compare and
  repeat the call.
- **Still different?** Include the launch command, tool name, versions
  and what happened when you built the app. Review logs and replies first:
  they can contain file paths, project names and source code.

[Project instructions for agents](docs/ai-authoring.md) · [Project configuration](../../docs/project-configuration.md) · [Framework versions](../../docs/framework-versions.md) · [Router migration](../../docs/router-migration.md) · [0.4.0 release notes](release-notes/mcp-v0.4.0.md)
