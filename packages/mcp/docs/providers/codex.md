# Codex MCP setup

Choose **one** example. Use the directory containing the installation
as `cwd`. If you've installed [separate tools for a TypeScript 7 app](../../README.md#if-the-app-uses-typescript-7),
that's the tools directory. Give project calls the absolute `workspaceRoot`
of the app itself.

## Connect the published server

With [Aurelia MCP 0.5.0](../../README.md#install-the-published-release),
this example allows the [project check](README.md#verify-the-checker)
and [binding review](../../../../docs/agent-workflows.md).
`aurelia_rename` can list references or propose edits. It doesn't apply
them. For project checks alone, use just
`enabled_tools = ["aurelia_map", "aurelia_check"]`.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./node_modules/@aurelia-ls/mcp/au-mcp.js"]
cwd = "C:/absolute/path/to/your/aurelia-app"
startup_timeout_sec = 30
tool_timeout_sec = 120
enabled = true
required = true
enabled_tools = ["aurelia_map", "aurelia_check", "aurelia_explain", "aurelia_rename"]
```

If a reply suggests a tool this list doesn't allow, leave the list as
it is. For example, a rename review may offer `packagesCall` to inspect
the compiler. With these four tools, you can still inspect the disputed
template token with `aurelia_explain` and list known references with
`aurelia_rename`. Keep the saved location and project scope; drop
`newName`, `expectedText`, `view` and `page`. Report which importer or
setting still needs verification. A reference list doesn't authorize a
rename. With only map and check, report the project and findings instead.

For [framework comparisons](../../../../docs/framework-versions.md),
review `aurelia_framework` and `aurelia_migration` separately. The
example above doesn't enable them. For a [source build](../../README.md#develop-from-source),
use the absolute path to `packages/mcp/out/server.js` instead of the
installed script.

## Keep an existing query integration

To keep query names on 0.5.0, use this **instead**. The `--expert`
argument goes after the script path. `aurelia_app_query` supports many
operations, not just diagnostics.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./node_modules/@aurelia-ls/mcp/au-mcp.js", "--expert"]
cwd = "C:/absolute/path/to/your/aurelia-app"
startup_timeout_sec = 30
tool_timeout_sec = 120
enabled = true
required = true
enabled_tools = ["aurelia_workspace_overview", "aurelia_app_query", "aurelia_project_configurations"]
```

If you're staying on [0.3.4](../../release-notes/mcp-v0.3.4.md), use
the second example **without** the `"--expert"` argument. Don't mix the
two lists: the 0.5.0 default has none of the query names.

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
