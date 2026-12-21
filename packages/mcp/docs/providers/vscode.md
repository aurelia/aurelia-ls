# VS Code MCP setup

[Install the server](../../README.md#install-the-published-release) and
use the path to `au-mcp.js` from that installation. For a TypeScript 7
app, use the [separate tools directory](../../README.md#if-the-app-uses-typescript-7).
If you [built from source](../../README.md#develop-from-source), use the
absolute path to `packages/mcp/out/server.js` instead.

Updating the Aurelia 2 extension doesn't update the MCP server used by
your coding agent. Check the configured script after replacing the package.

For an app opened as the workspace folder, merge this server into
`.vscode/mcp.json`. The workspace file uses `servers`, not `mcpServers`.
Check that the folder contains the expected installation before trusting
the command. Use the resolved script path for a hoisted installation.

```json
{
  "servers": {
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

Use **MCP: List Servers**, select the server and inspect its output if
startup fails. After upgrading, restart the connection and check which
tools are enabled. The MCP server reads saved files; Problems may already
reflect unsaved edits. [Check which project the server sees](README.md#verify-the-checker).

[Changing an existing connection?](README.md#upgrade-an-existing-connection)

[VS Code server management](https://code.visualstudio.com/docs/agent-customization/mcp-servers) · [configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).
