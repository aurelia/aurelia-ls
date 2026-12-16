# Claude Desktop MCP setup

[Install the server](../../README.md#install-the-published-release) and
use the path to `au-mcp.js` from that installation. For a TypeScript 7
app, use the [separate tools directory](../../README.md#if-the-app-uses-typescript-7).
If you [built from source](../../README.md#develop-from-source), use the
absolute path to `packages/mcp/out/server.js` instead.

Open Developer settings and edit `claude_desktop_config.json`. Merge the
entry into `mcpServers`; don't overwrite other servers. Replace the sample
path with an absolute path on this machine. If Desktop cannot find Node,
use its full executable path as `command`.

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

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

Quit and restart Desktop. Supply the intended app or workspace's absolute
path as `workspaceRoot` when calling project tools, even if the script lives
somewhere else. [Check which project the server sees](README.md#verify-the-checker).

[Changing an existing connection?](README.md#upgrade-an-existing-connection)

[Claude Desktop local configuration and troubleshooting](https://modelcontextprotocol.io/docs/develop/connect-local-servers).
