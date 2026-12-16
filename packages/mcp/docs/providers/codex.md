# Codex MCP setup

Choose **one** example. Use the directory containing the installation
as `cwd`. If you've installed [separate tools for a TypeScript 7 app](../../README.md#if-the-app-uses-typescript-7),
that's the tools directory. Give project calls the absolute `workspaceRoot`
of the app itself.

## Connect the published server

This example is for the [published release](../../README.md#install-the-published-release).
It exposes three tools for discovery, configuration and queries.
`aurelia_app_query` supports many operations; this is **not** a
diagnostics-only permission. Keep a narrower existing list if you have one.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./node_modules/@aurelia-ls/mcp/au-mcp.js"]
cwd = "C:/absolute/path/to/your/aurelia-app"
startup_timeout_sec = 30
tool_timeout_sec = 120
enabled = true
required = true
enabled_tools = ["aurelia_workspace_overview", "aurelia_app_query", "aurelia_project_configurations"]
```

On a newer task build, append `"--expert"` **after the script** in
`args` to keep these calls. Without it this list permits **zero** task
tools, even if the server connects. Remove the flag if returning to 0.3.4.

## Use tasks to find and check saved files

This example runs the [server built from source](../../README.md#develop-from-source)
and enables just the two tools used by the [checker walkthrough](README.md#verify-the-checker).
Set `cwd` to your language tools checkout. To use a local 0.4 archive,
point `node` at that installation's `au-mcp.js` instead.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./packages/mcp/out/server.js"]
cwd = "C:/absolute/path/to/aurelia-ls"
startup_timeout_sec = 30
tool_timeout_sec = 120
enabled = true
required = true
enabled_tools = ["aurelia_map", "aurelia_check"]
```

## Check the active configuration

- Use `.codex/config.toml` in a trusted project or a private user entry.
  Codex skips project settings in untrusted folders. A broader user entry
  can still apply there. Don't rely on a project override to restrict it;
  avoid duplicate definitions or splitting one server across files.
- These examples require a live server at startup for a project that
  depends on it. Omit `required` for optional use. Startup success does not
  guarantee a usable tool list. `disabled_tools` takes precedence over
  `enabled_tools`; a deny list of old names alone blocks **none** of the
  new task names.
- Reconnect **in the intended project**. Check `/mcp`, then use an allowed
  read with the intended scope. Verify both the expected project and the
  absence of excluded projects. A server listing outside the project can
  reflect different settings.

[Codex MCP options](https://developers.openai.com/codex/mcp) ·
[Configuration precedence and trust](https://developers.openai.com/codex/config-basic/).
