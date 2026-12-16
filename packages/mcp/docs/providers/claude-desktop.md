# Claude Desktop MCP setup

Already using `au-mcp`? [Check permissions and scope before upgrading](README.md#upgrade-an-existing-connection).

These arguments start the [published 0.3.4 server](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz)
after installation. For the new task tools, use the absolute path to the
[built server](../../README.md#develop-from-source) instead, or install a
task build locally. For TypeScript 7, point at the
[separate tools install](../../README.md#if-the-app-uses-typescript-7).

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
somewhere else. [Verify the checker](README.md#verify-the-checker) with `aurelia_map` then
`aurelia_check` on a task build, or `aurelia_app_query` on 0.3.4 or in
explicit expert mode.

[Claude Desktop local configuration and troubleshooting](https://modelcontextprotocol.io/docs/develop/connect-local-servers).
