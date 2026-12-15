# Cursor MCP Setup

For TypeScript 7, use the [separate tools setup](../../README.md#if-the-app-uses-typescript-7)
and substitute its absolute server path below. The checker will be TypeScript 6.
For TypeScript `>=5.9 <7`, install the release tarball inside the app:

```bash
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Create `.cursor/mcp.json` in the Aurelia app:

```json
{
  "mcpServers": {
    "au-mcp": {
      "type": "stdio",
      "command": "node",
      "args": [
        "--max-old-space-size=8192",
        "${workspaceFolder}/node_modules/@aurelia-ls/mcp/au-mcp.js"
      ]
    }
  }
}
```

Cursor also supports a global `~/.cursor/mcp.json`, but project-local config is
the recommended path for diagnostics that should agree with the app's own
TypeScript install.

Restart Cursor or reload the MCP server after changing the config. Check MCP
logs from the Output panel if the server does not appear. Then verify with
`aurelia_app_overview` or `typescript-diagnostic-summary` and
[check the reported versions](README.md#verify-the-checker).

Reference: [Cursor MCP documentation](https://cursor.com/docs/mcp.md).
