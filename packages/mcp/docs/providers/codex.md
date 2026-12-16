# Codex MCP setup

Use **one** `[mcp_servers.au-mcp]` entry, not both examples. Review the
executable and any existing filters before [upgrading](README.md#upgrade-an-existing-connection).
Replace the sample `cwd` with the directory containing the installation.
For a [source build](../../README.md#develop-from-source), replace the script
with its absolute `packages/mcp/out/server.js` path. For a TypeScript 7 app,
use the [separate tools install](../../README.md#if-the-app-uses-typescript-7).
In either case, give project calls the app's own absolute `workspaceRoot`.

## Keep a query integration

This example is for the [published 0.3.4 server](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz).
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

For a task build, this example exposes only the two tools used by the
[checker walkthrough](README.md#verify-the-checker). It won't work on 0.3.4.
Review any additional operations individually.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./node_modules/@aurelia-ls/mcp/au-mcp.js"]
cwd = "C:/absolute/path/to/your/aurelia-app"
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
