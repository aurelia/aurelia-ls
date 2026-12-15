# Codex MCP Setup

For TypeScript 7, use the [separate tools setup](../../README.md#if-the-app-uses-typescript-7)
and substitute its absolute server path below. The checker will be TypeScript 6.
For TypeScript `>=5.9 <7`, install the release tarball inside the app:

```bash
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Add a project-local server entry to Codex `config.toml`. This can live in
`.codex/config.toml` for a trusted project, or in your user-level Codex config
if you prefer to keep the server private.

```toml
[mcp_servers.au-mcp]
command = "node"
args = ["--max-old-space-size=8192", "./node_modules/@aurelia-ls/mcp/au-mcp.js"]
cwd = "C:/absolute/path/to/your/aurelia-app"
startup_timeout_sec = 30
tool_timeout_sec = 120
enabled = true
```

Restart Codex after changing MCP config. In Codex CLI, `/mcp` shows configured
servers and their connection state.

Verify with `aurelia_app_overview` or `aurelia_app_query` using
`queryKind=typescript-diagnostic-summary` and
[check the reported versions](README.md#verify-the-checker).

Some Codex tool-search surfaces can lag behind the directly registered MCP
tools. If a search-style lookup does not show the Aurelia tools after setup,
restart Codex and try calling an Aurelia MCP tool directly.

Reference: [Codex MCP documentation](https://developers.openai.com/codex/mcp).
