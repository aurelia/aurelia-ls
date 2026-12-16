# VS Code MCP setup

Already using `au-mcp`? [Check permissions and scope before upgrading](README.md#upgrade-an-existing-connection).

These arguments start the [published 0.3.4 server](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz)
after installation. For the new task tools, use the absolute path to the
[built server](../../README.md#develop-from-source) instead, or install a
task build locally. For TypeScript 7, point at the
[separate tools install](../../README.md#if-the-app-uses-typescript-7).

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
reflect unsaved edits. [Verify the checker](README.md#verify-the-checker) with `aurelia_map` then
`aurelia_check` on a task build, or `aurelia_app_query` on 0.3.4 or in
explicit expert mode.

[VS Code server management](https://code.visualstudio.com/docs/agent-customization/mcp-servers) · [configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).
