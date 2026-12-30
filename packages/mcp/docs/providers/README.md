# Connect your coding agent to Aurelia

First [install Aurelia MCP 0.5.2](../../README.md#install-the-published-release).
Choose your client, then check whether it can find your app with `aurelia_map`.

[Codex](codex.md) · [Claude Code](claude-code.md) · [Claude Desktop](claude-desktop.md) · [Cursor](cursor.md) · [VS Code](vscode.md)

## Choose a path you trust

The client needs the path to **the server**. The server needs the path to
**your code**. These paths can be on different sides of a monorepo, or
outside it altogether.

- For the server, run the command below in the app or the
  [separate tools directory](../../README.md#if-the-app-uses-typescript-7).
  Give the printed path to `node` as one argument. For a
  [source build](../../README.md#develop-from-source), use the absolute path
  to `packages/mcp/out/server.js` instead. Don't point an MCP client at the CLI.
- For project calls, give the server the absolute `workspaceRoot` of the
  code you want it to inspect. Use paths as the machine running Node sees
  them. The server reads saved files, not unsaved editor tabs.

```sh
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

Review the executable, script and arguments before trusting a project
configuration. A relative path can run code from the checkout. Avoid
committing personal paths to shared settings. The working directory isn't
a sandbox: the server can read source and return paths and excerpts to
the client. Choose a workspace you're willing to share with it.

## Verify the checker

Reconnect in the project you'll work in. Ask the client which tools it can
call. The server name alone won't tell you.

| Tools available | First check |
| --- | --- |
| `aurelia_map` and `aurelia_check` | Call `aurelia_map` with `view: "projects"`. Use the same root and the returned `projectKey` with `aurelia_check` and `view: "summary"`. Omit `filePath` to check the project. |
| `aurelia_workspace_overview` and `aurelia_app_query` | On 0.3.4 or in expert mode, find your app with the overview. Pass its `projectKey` and the same `workspaceRoot` to `aurelia_app_query` with `queryKind: "typescript-diagnostic-summary"`. |

Check the root in the reply. If a folder should stay out of the analysis,
supply `excludedWorkspaceRoots` from the **first** call and keep it on
follow-ups. On 0.3.4, pass the exclusions directly to the workspace tools:
that server's prompts can silently ignore them. The server doesn't inherit
VS Code's activation settings.
[Project hints](../task-comparison.md#workspace-boundaries) add places to
look; they don't limit the search to those places.

Compare the analyzer and workspace TypeScript versions. `same-package`
means they share an installation, not merely a version number. If you
installed the server with TypeScript 6 alongside a TypeScript 7 app,
`different-version` is expected. Check [what that can change](../../README.md#why-the-checker-matters).

To [trace a component across screens](../../../../docs/agent-workflows.md),
check that the client offers `aurelia_explain` and `aurelia_rename` too.
For 0.3.4 or expert mode, use [the query example](../../README.md#using-the-query-tools).

## Upgrade an existing connection

**From 0.5.1, 0.5.0 or 0.4.0:** Keep the same launch mode. Stop the old
server, install 0.5.2 where the client actually looks for it and reconnect.
Refresh the client's tools and schemas.

**From 0.3.4:** To keep the query names, append `--expert` after the
script as a separate argument. Otherwise [switch the instructions and permissions](../task-comparison.md#switching-clients)
to the eight tasks. A query allowlist can hide every task; denying query
names doesn't block the tasks. Don't clear restrictions to make the list
longer. Restart the connection.

**Did the client pick up the update?** The tool names haven't changed.
If your client shows `serverInfo.version` at connection time, look
for `0.5.2`. Otherwise, check the configured script path and the version
in the `package.json` beside `au-mcp.js`. An installation in the app
won't update a server launched from a separate tools directory.

Check both an included file and a file you expect to be excluded.
If you also use the Aurelia 2 extension for VS Code, update it separately
to 0.8.0. The extension doesn't replace the server your agent uses.
If you have a [rename plan from 0.5.0](../task-comparison.md#why-did-rename-stop-with-no-candidates),
ask for a new one.

Keep [version 1 of the project configuration](../../../../docs/project-configuration.md#sharing-a-configuration-and-rolling-back)
while old tools still need it. Switching tools doesn't require a new project file.

[Writing instructions for your agent](../ai-authoring.md)
