# Connect an Aurelia MCP client

Choose the server **before** copying tool names into project rules or permissions.
The executable and server name can be identical even when the menus differ.

| What you run | Node arguments after any Node options | What to look for |
| --- | --- | --- |
| [Published 0.3.4](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz) | Installed `au-mcp.js` | `aurelia_app_query` |
| [Current source build](../../README.md#develop-from-source), not a published release | Absolute path to `packages/mcp/out/server.js` | `aurelia_map`, `aurelia_check` |
| Task build installed from a local tarball | Installed `au-mcp.js` | Same task tools |
| Existing query integration on either new build | Append `"--expert"` **after** the script path as a separate argument | `aurelia_app_query` |

Use **one** menu per connection. The direct CLI (`au-query.js`) is not a
stdio server. Don't use `au-tasks.js` from earlier experiments. See
[switching clients](../task-comparison.md#switching-clients) for selectors
and operations that don't translate directly.

## Choose a path you trust

The server needs Node `>=22.13 <25` and a TypeScript peer `>=5.9 <7`.
[Install the published release](../../README.md#install-the-published-release)
for the older menu. For a TypeScript 7 app, use a
[separate TypeScript 6 tools install](../../README.md#if-the-app-uses-typescript-7).
For a hoisted package, run this from the app (or the separate tools folder)
and put the printed absolute path in the client's argument list:

```sh
node -p "require.resolve('@aurelia-ls/mcp/au-mcp.js')"
```

[Codex](codex.md) · [Claude Code](claude-code.md) · [Claude Desktop](claude-desktop.md) · [Cursor](cursor.md) · [VS Code](vscode.md)

- Paths must exist on the machine running Node. For remote development
  use the server's view of the workspace, not a local drive mapping.
- Review the Node executable, script, arguments and installation before
  starting a server from project configuration. A relative path may launch
  code from the checkout. Avoid sharing machine-specific paths.
- Use only a workspace whose source can be shared with the client. A local
  process can read saved files and return paths and source excerpts. A
  working directory selects where the command starts; it is **not** a
  filesystem sandbox or a substitute for `workspaceRoot`.

## Verify the checker

Reconnect, inspect the **actual tool list**, then exercise the installed menu.
If tools are missing, check for a different install, stale tool names and
client filters. Review existing permissions rather than granting all tools.
A connected indicator alone does not verify the project or the checker.

1. **Task menu:** call `aurelia_map` with
   `{"workspaceRoot":"/absolute/path/to/workspace","view":"projects"}`.
   Match the intended directory, following `nextCall` as needed. Editor
   activation settings are not inherited. For a narrower scope, supply
   [workspace hints and exclusions](../task-comparison.md#workspace-boundaries)
   explicitly and keep them on follow-up calls. Use the returned
   `projectKey` and the same workspace arguments with `aurelia_check`,
   `view: "summary"`. Omit `filePath` for the whole project. For a file
   check, relative paths start at the **workspace**, not the selected app.
   After reconnecting, start fresh rather than reusing cursors or baselines.
2. **Published 0.3.4 or expert menu instead:** call `aurelia_app_query` with
   the same absolute `workspaceRoot` and `queryKind: "typescript-diagnostic-summary"`.
   Use `aurelia_workspace_overview` to choose a project if needed.
3. Read the analyzer version, workspace version and relation. Expect
   `same-package` for a shared local compiler, not merely equal version
   strings. A TypeScript 6 analyzer beside a TypeScript 7 workspace normally
   reports `different-version`; verify version-sensitive results with the
   app's own build. A project picker, partial coverage or an empty page is
   not proof of a clean app. Save edits before rechecking.

Use the [authoring guidance](../ai-authoring.md) for your menu, including
Pattern `support.followUp` checks. Refresh saved examples and permission
lists when changing menus.
