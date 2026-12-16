# Cursor MCP setup

Already using `au-mcp`? [Check permissions and scope before upgrading](README.md#upgrade-an-existing-connection).

These arguments start the [published 0.3.4 server](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz)
after installation. For the new task tools, use the absolute path to the
[built server](../../README.md#develop-from-source) instead, or install a
task build locally. For TypeScript 7, point at the
[separate tools install](../../README.md#if-the-app-uses-typescript-7).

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
[Verify the checker](README.md#verify-the-checker) with `aurelia_map` then
`aurelia_check` on a task build, or `aurelia_app_query` on 0.3.4 or in
explicit expert mode.

[Client configuration reference](https://cursor.com/docs/mcp.md).
