# Cursor MCP setup

[Install the server](../../README.md#install-the-published-release) and
use the path to `au-mcp.js` from that installation. For a TypeScript 7
app, use the [separate tools directory](../../README.md#if-the-app-uses-typescript-7).
If you [built from source](../../README.md#develop-from-source), use the
absolute path to `packages/mcp/out/server.js` instead.

In a client using Cursor's `mcpServers` format, merge the following into
the MCP configuration. For a local project entry in `.cursor/mcp.json`,
review the launch command before enabling it. Replace the example with
your own absolute path and don't commit a personal path to a shared project.

```json
{
  "mcpServers": {
    "au-mcp": {
      "command": "node",
      "args": [
        "--max-old-space-size=8192",
        "C:/absolute/path/to/your/aurelia-app/node_modules/@aurelia-ls/mcp/au-mcp.js"
      ]
    }
  }
}
```

Reconnect after changing the command or the installed package. Check
the active tool list, not just the server name.
[Check which project the server sees](README.md#verify-the-checker).

[Changing an existing connection?](README.md#upgrade-an-existing-connection)

[Client configuration reference](https://cursor.com/docs/mcp.md).
