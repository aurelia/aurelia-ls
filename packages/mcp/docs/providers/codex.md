# Codex MCP setup

These arguments start the [published 0.3.4 server](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz)
after installation. For the new task tools, use the absolute path to the
[built server](../../README.md#develop-from-source) instead, or install a
task build locally. For TypeScript 7, point at the
[separate tools install](../../README.md#if-the-app-uses-typescript-7).

Merge this entry into `.codex/config.toml` in a trusted project, or your
private Codex configuration. Replace the sample directory. The relative
script path below assumes an app-local install under that `cwd`.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./node_modules/@aurelia-ls/mcp/au-mcp.js"]
cwd = "C:/absolute/path/to/your/aurelia-app"
startup_timeout_sec = 30
tool_timeout_sec = 120
enabled = true
```

If you keep a query-based integration on a task build, append `"--expert"`
as the **last** item in `args`. Review `enabled_tools` and `disabled_tools`:
a list restricted to old names can hide all the new tools. Do not copy
approvals to unrelated operations.

Reconnect and check `/mcp` in Codex CLI. [Verify the checker](README.md#verify-the-checker) with `aurelia_map` then
`aurelia_check` on a task build, or `aurelia_app_query` on 0.3.4 or in
explicit expert mode.

[Codex MCP configuration and tool filters](https://developers.openai.com/codex/mcp).
